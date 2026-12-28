import { isFakeModel } from "../../models/fake";
import { sendPhoto, telegramChatId } from "../../channels/telegram";
import { WHISPER_MODEL } from "../../channels/voice";
import { convertToText, isConvertible, SCANNED_PDF } from "../../doc-index";
import { safePath } from "../../files";
import { FAKE_IMAGE, IMAGE_MODEL, IMAGE_STEPS, IMAGE_TILES, imagePath, sniffImage, workersAiImage } from "../../images";
import { CHAT_IMAGE_SCHEME, CHAT_IMAGE_TYPES, chatImageKey, MAX_CHAT_IMAGE_BYTES, mimeOf, toBase64 } from "../../stored-files";
import { recordWorkersAi } from "../../usage";
import type { OpenedFile } from "./types";
import { HubService } from "./service";

/** The most a file opened for the model (`open_file`) may be: Workers AI conversion's comfortable size. */
const MAX_OPEN_FILE_BYTES = 10 * 1024 * 1024;

const MAX_OPEN_TEXT_CHARS = 60_000;

/** The web chat's mic: about 10 minutes of compressed speech. */
const MAX_RECORDING_BYTES = 20 * 1024 * 1024;

/** Files opened for the model, images attached in chats, speech to text and generate_image. */
export class Media extends HubService {
  /**
   * RPC for chats (the `open_file` tool): a workspace file for the model, wherever it is kept.
   * Always text, so any model can use it: a PDF's text layer (pdf.js, Workers AI as backup), an
   * Office document's text and an image's description (Workers AI). Images also come back as
   * bytes, for models that see.
   * PDFs don't: most providers drop a PDF inside a tool result, and the text is what they read.
   */
  async openStoredFile(input: string): Promise<OpenedFile> {
    const path = safePath(input);
    const stat = await this.hub.files.stat(path);
    if (!stat?.isFile) return { error: `No such file: ${path}` };
    const mediaType = stat.pointer?.type ?? mimeOf(path);
    const name = path.split("/").pop() ?? "file";
    const base = { path, name, mediaType, size: stat.size };
    const image = CHAT_IMAGE_TYPES.has(mediaType);
    if (!image && !isConvertible(path)) {
      if (!stat.pointer) return { error: `${path} is in the workspace itself: use \`read\`.` };
      return { error: `${path} is a ${mediaType} file, which can't be opened for you. The owner can download it from Files.` };
    }
    if (stat.size > MAX_OPEN_FILE_BYTES) {
      return { error: `${path} is ${(stat.size / 1024 / 1024).toFixed(1)} MB, too large to open (max ${MAX_OPEN_FILE_BYTES / 1024 / 1024} MB). search_files finds text inside it.` };
    }
    const bytes = await this.hub.files.read(path);
    const converted = await convertToText(this.env.AI, path, bytes, image ? mediaType : undefined).catch((err) => ({ error: String(err) }));
    if (image) {
      const text = "text" in converted && converted.text.trim() ? converted.text.trim() : undefined;
      return { ...base, data: toBase64(bytes), ...(text ? { text: `Description (by an image model; look at the image itself if you can):\n${text}` } : {}) };
    }
    if ("error" in converted) {
      if ("scanned" in converted) return { error: `${path} ${SCANNED_PDF}. A model that can see could read it; the owner can choose one in Settings → Models.` };
      return { error: `Could not read ${path}: ${converted.error}` };
    }
    const body = converted.text.trim();
    if (!body) return { error: `${path} has no text to read.` };
    const text = body.length > MAX_OPEN_TEXT_CHARS ? `${body.slice(0, MAX_OPEN_TEXT_CHARS)}\n\n[Cut at ${MAX_OPEN_TEXT_CHARS} characters of ${body.length}]` : body;
    return { ...base, text };
  }

  /**
   * Images attached in chats, in R2 under u/<owner>/c/<chat>/<id>:
   *   PUT …/blob?chat=<chat id>   body = image bytes, content-type image/* → { url: "r2:c/…" }
   *   GET …/blob?key=c/<chat>/<id> → the image
   */
  async chatImageResponse(request: Request, url: URL): Promise<Response> {
    const bucket = this.env.FILES;
    if (!bucket) return Response.json({ error: "This instance has no file storage (R2) for images." }, { status: 503 });
    if (request.method === "PUT") {
      const chatId = url.searchParams.get("chat") ?? "";
      if (!this.hub.reflection.chatIds().has(chatId)) return Response.json({ error: "That chat no longer exists." }, { status: 404 });
      const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!CHAT_IMAGE_TYPES.has(type)) return Response.json({ error: "Attach PNG, JPEG, GIF or WebP images." }, { status: 415 });
      const tooLarge = () => Response.json({ error: "That image is too large (max 10 MB)." }, { status: 413 });
      if (Number(request.headers.get("content-length") ?? 0) > MAX_CHAT_IMAGE_BYTES) return tooLarge();
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength > MAX_CHAT_IMAGE_BYTES) return tooLarge();
      const rel = `c/${chatId}/${crypto.randomUUID()}`;
      await bucket.put(this.hub.files.objectKey(rel), bytes, { httpMetadata: { contentType: type } });
      return Response.json({ url: `${CHAT_IMAGE_SCHEME}${rel}`, mediaType: type });
    }
    if (request.method === "GET") {
      const rel = chatImageKey(`${CHAT_IMAGE_SCHEME}${url.searchParams.get("key") ?? ""}`);
      if (!rel) return Response.json({ error: "Bad image key" }, { status: 400 });
      const obj = await bucket.get(this.hub.files.objectKey(rel));
      if (!obj) return Response.json({ error: "That image is no longer stored." }, { status: 404 });
      const type = obj.httpMetadata?.contentType ?? "";
      return new Response(obj.body, {
        headers: {
          "content-type": CHAT_IMAGE_TYPES.has(type) ? type : "application/octet-stream",
          "content-length": String(obj.size),
          // A key is never reused: the browser can keep it.
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  /** A deleted chat's images. Failures are left for the sweep. */
  async deleteChatImages(chatId: string) {
    const bucket = this.env.FILES;
    if (!bucket) return;
    try {
      const prefix = this.hub.files.objectKey(`c/${chatId}/`);
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor, limit: 1000 });
        if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    } catch (err) {
      console.error("[files] chat image cleanup", JSON.stringify({ chatId, error: String(err) }));
    }
  }

  async transcribeResponse(request: Request): Promise<Response> {
    const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!type.startsWith("audio/") && type !== "video/webm") return Response.json({ error: "Send a recording (audio)." }, { status: 415 });
    const tooLarge = () => Response.json({ error: "That recording is too long. Keep it under about 10 minutes." }, { status: 413 });
    if (Number(request.headers.get("content-length") ?? 0) > MAX_RECORDING_BYTES) return tooLarge();
    const audio = new Uint8Array(await request.arrayBuffer());
    if (audio.byteLength > MAX_RECORDING_BYTES) return tooLarge();
    if (!audio.byteLength) return Response.json({ error: "The recording was empty." }, { status: 400 });
    try {
      let text: string;
      if (this.hub.transcriber) text = await this.hub.transcriber(audio);
      else if (isFakeModel(this.env)) text = "Fake transcript";
      else if (!this.env.AI) return Response.json({ error: "Speech to text needs the Workers AI binding." }, { status: 503 });
      else text = await this.whisper(audio, "voice-input");
      return Response.json({ text: text.trim() });
    } catch (err) {
      console.warn("[transcribe] failed", String(err).slice(0, 300));
      return Response.json({ error: "Couldn't turn that recording into text. Try again, or type it." }, { status: 502 });
    }
  }

  #makeImage(prompt: string): Promise<Uint8Array> {
    if (this.hub.imageMaker) return this.hub.imageMaker(prompt);
    if (isFakeModel(this.env)) return Promise.resolve(FAKE_IMAGE);
    if (!this.env.AI) throw new Error("Image generation needs the Workers AI binding.");
    return workersAiImage(this.env.AI, prompt).then((bytes) => {
      void recordWorkersAi(this.env, { userId: this.hub.name, agent: "image", model: IMAGE_MODEL, units: { tiles: IMAGE_TILES, steps: IMAGE_STEPS } });
      return bytes;
    });
  }

  /**
   * Speech to text with Whisper on Workers AI, recorded in the usage ledger. It is billed per audio
   * minute; the model reports the clip's length, and a size-based guess stands in if it doesn't.
   */
  async whisper(audio: Uint8Array, agent: string): Promise<string> {
    const r = (await this.env.AI.run(WHISPER_MODEL as never, { audio: toBase64(audio) } as never)) as {
      text?: string;
      transcription_info?: { duration?: number };
    };
    const reported = Number(r?.transcription_info?.duration);
    const audioSeconds = Number.isFinite(reported) && reported > 0 ? reported : audio.byteLength / 2000; // ~16 kbit/s voice
    void recordWorkersAi(this.env, { userId: this.hub.name, agent, model: WHISPER_MODEL, units: { audioSeconds } });
    return r?.text ?? "";
  }

  /**
   * RPC from a chat's generate_image tool: make the picture, save it under /workspace/images, and
   * when the owner asked from Telegram, send it there too.
   */
  async generateImage(input: { prompt: string; name: string | null; fromChat: string; telegramThread: string | null }): Promise<{ path: string; sentTo?: string; sendError?: string }> {
    const prompt = input.prompt.trim().slice(0, 2000);
    if (prompt.length < 3) throw new Error("Describe the picture in a few words.");
    let bytes: Uint8Array;
    try {
      bytes = await this.#makeImage(prompt);
    } catch (err) {
      throw new Error(`The image model failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    const type = sniffImage(bytes);
    if (!type) throw new Error("The image model returned something that isn't a picture.");
    const path = imagePath(input.name?.trim() || prompt, type, new Date());
    await this.hub.files.write(path, bytes);

    if (!input.telegramThread) return { path };
    try {
      const telegram = this.hub.channelStore.telegramSettings();
      const chatId = telegramChatId(input.telegramThread);
      if (!telegram || !chatId) throw new Error("Telegram isn't connected.");
      await sendPhoto(telegram.token, chatId, { bytes, fileName: path.split("/").pop()!, type });
      return { path, sentTo: "Telegram" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.hub.channelStore.noteSendError("telegram", `Picture: ${message}`);
      return { path, sendError: message };
    }
  }
}
