import type { MessengerAttachment, MessengerEvent } from "@cloudflare/think/messengers";
import { describe, expect, it, vi } from "vitest";
import { fileName, ingestInboundMedia, MAX_ATTACHMENTS_PER_MESSAGE, messengerImageLinks, sniffType, type InboundMediaDeps } from "../src/channels/inbound-media";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const OGG = new TextEncoder().encode("OggS\0\0voice");
const PDF = new TextEncoder().encode("%PDF-1.7 hello");

const att = (bytes: Uint8Array, extra: Partial<MessengerAttachment> = {}): MessengerAttachment => ({
  fetch: async () => bytes.slice().buffer,
  fetchMetadata: { fileId: "f1" },
  ...extra,
});

const event = (attachments: MessengerAttachment[], text = "", userId = "owner"): MessengerEvent =>
  ({
    kind: "direct-message",
    messengerId: "telegram",
    provider: "telegram",
    capabilities: {},
    thread: { id: "t", providerThreadId: "t", isDirectMessage: true },
    message: { id: "m1", providerMessageId: "m1", text, author: { userId }, attachments },
  }) as MessengerEvent;

function deps(over: Partial<InboundMediaDeps> = {}): InboundMediaDeps {
  return {
    isOwner: async (_p, id) => id === "owner",
    saveImage: vi.fn(async () => "r2:c/main/abc"),
    saveFile: vi.fn(async (platform, name) => `/workspace/uploads/${platform}/2026-12-24/${name}`),
    transcribe: vi.fn(async () => "buy milk on the way home"),
    ...over,
  };
}

describe("inbound media from messaging apps", () => {
  it("knows common files by their first bytes", () => {
    expect(sniffType(JPEG)).toBe("image/jpeg");
    expect(sniffType(OGG)).toBe("audio/ogg");
    expect(sniffType(PDF)).toBe("application/pdf");
    expect(sniffType(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it("stores an untyped photo as a chat image and keeps its link on the attachment", async () => {
    const d = deps();
    const e = await ingestInboundMedia(event([att(JPEG)], "what is this?"), d);
    expect(d.saveImage).toHaveBeenCalledWith(expect.any(Uint8Array), "image/jpeg");
    expect(e.message!.attachments).toEqual([expect.objectContaining({ url: "r2:c/main/abc", mediaType: "image/jpeg", name: "photo" })]);
    expect(e.message!.text).toBe("what is this?");
    // What the chat reads back from the stored message's metadata.
    expect(messengerImageLinks({ messenger: { message: e.message } })).toEqual([{ url: "r2:c/main/abc", mediaType: "image/jpeg" }]);
  });

  it("transcribes a voice note into the text and keeps no attachment for it", async () => {
    const d = deps();
    const e = await ingestInboundMedia(event([att(OGG, { mediaType: "audio/ogg; codecs=opus" })]), d);
    expect(d.transcribe).toHaveBeenCalledWith(expect.any(Uint8Array), "audio/ogg");
    expect(e.message!.text).toBe("[Voice note, transcribed] buy milk on the way home");
    expect(e.message!.attachments).toEqual([]);
  });

  it("saves other files to the workspace and says where", async () => {
    const d = deps();
    const e = await ingestInboundMedia(event([att(PDF, { name: "../../invoice.pdf", mediaType: "application/pdf" })], "file this"), d);
    expect(d.saveFile).toHaveBeenCalledWith("telegram", "invoice.pdf", expect.any(Uint8Array));
    expect(e.message!.text).toContain("file this");
    expect(e.message!.text).toContain("[File saved to /workspace/uploads/telegram/2026-12-24/invoice.pdf. Open it with open_file.]");
  });

  it("never downloads a stranger's attachments", async () => {
    const fetch = vi.fn(async () => JPEG.buffer);
    const d = deps();
    const e = await ingestInboundMedia(event([{ fetch }], "hi", "stranger"), d);
    expect(fetch).not.toHaveBeenCalled();
    expect(e.message!.attachments).toEqual([]);
    expect(d.saveImage).not.toHaveBeenCalled();
  });

  it("explains failures and limits instead of dropping them silently", async () => {
    const many = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 2 }, () => att(JPEG));
    const e = await ingestInboundMedia(event(many), deps());
    expect(e.message!.attachments).toHaveLength(MAX_ATTACHMENTS_PER_MESSAGE);
    expect(e.message!.text).toContain("[2 more attachments skipped");

    const broken = await ingestInboundMedia(event([att(OGG, { mediaType: "audio/ogg" })]), deps({ transcribe: async () => { throw new Error("model busy"); } }));
    expect(broken.message!.text).toContain("could not be processed: model busy");
  });

  it("names files safely", () => {
    expect(fileName({ name: "report.pdf" }, "application/pdf", 0)).toBe("report.pdf");
    expect(fileName({}, "image/jpeg", 1)).toMatch(/^file-\d{6}-2\.jpg$/);
    expect(fileName({ name: "../.hidden/evil<>.sh" }, "text/plain", 0)).toBe("evil_.sh");
  });
});
