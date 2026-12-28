import { afterEach, describe, expect, it, vi } from "vitest";
import { sendDocument } from "../src/channels/telegram";

const TOKEN = "123456789:AAEXAMPLEexampleEXAMPLEexample_1234";

afterEach(() => vi.unstubAllGlobals());

describe("telegram sendDocument", () => {
  it("uploads the file as multipart with the chat id and caption", async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true, result: {} }));
    vi.stubGlobal("fetch", fetch);
    await sendDocument(TOKEN, "4242", { bytes: new TextEncoder().encode("# Report"), fileName: "report.md", type: "text/markdown" }, "x".repeat(2000));

    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendDocument`);
    const form = init.body as FormData;
    expect(form.get("chat_id")).toBe("4242");
    expect(String(form.get("caption"))).toHaveLength(1024);
    const doc = form.get("document") as File;
    expect(doc.name).toBe("report.md");
    expect(doc.type).toBe("text/markdown");
    expect(await doc.text()).toBe("# Report");
  });

  it("reports Telegram's reason without the token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, description: "Bad Request: chat not found" }, { status: 400 })));
    const err = await sendDocument(TOKEN, "1", { bytes: new Uint8Array([1]), fileName: "a.pdf", type: "application/pdf" }).catch((e: Error) => e);
    expect(String(err)).toBe("Error: Telegram: Bad Request: chat not found");
    expect(String(err)).not.toContain(TOKEN);
  });
});
