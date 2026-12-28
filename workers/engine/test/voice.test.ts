import { describe, expect, it } from "vitest";
import { audioBytes, MAX_SPOKEN_CHARS, speakable, voiceSettings, VOICE_NOTE_MARK, wantsVoice } from "../src/channels/voice";

describe("voice replies", () => {
  it("speaks only when the owner's setting asks for it", () => {
    expect(wantsVoice("off", `${VOICE_NOTE_MARK} hi`)).toBe(false);
    expect(wantsVoice("voice-notes", "typed hello")).toBe(false);
    expect(wantsVoice("voice-notes", `${VOICE_NOTE_MARK} hello`)).toBe(true);
    expect(wantsVoice("always", "typed hello")).toBe(true);
  });

  it("falls back to safe defaults for unknown settings", () => {
    expect(voiceSettings(undefined)).toEqual({ mode: "off", voice: "luna" });
    expect(voiceSettings({ mode: "loud", voice: "robot" })).toEqual({ mode: "off", voice: "luna" });
    expect(voiceSettings({ mode: "always", voice: "orion" })).toEqual({ mode: "always", voice: "orion" });
  });

  it("reads Markdown as plain speech, without code or URLs", () => {
    const md = "# Plan\n\n**Tomorrow** you have:\n- a call at *10*\n- see [the doc](https://x.test/doc)\n\n```js\nconsole.log(1)\n```\nMore at https://example.com/page";
    const s = speakable(md);
    expect(s).toContain("Plan");
    expect(s).toContain("Tomorrow you have:");
    expect(s).toContain("a call at 10");
    expect(s).toContain("see the doc");
    expect(s).toContain("(code is in the text message)");
    expect(s).toContain("(link in the text message)");
    expect(s).not.toMatch(/[*#`[\]]|https?:/);
  });

  it("cuts long replies at a sentence and says so; nothing speakable gives nothing", () => {
    const long = "This is one sentence. ".repeat(200);
    const s = speakable(long);
    expect(s.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARS + 40);
    expect(s).toMatch(/sentence\. The rest is in the text message\.$/);
    expect(speakable("```\nonly code\n```".replace("only code", "---"))).toBe("(code is in the text message)");
    expect(speakable("---")).toBe("");
  });

  it("gets audio bytes from every shape the model may return", async () => {
    const bytes = new Uint8Array([79, 103, 103, 83]);
    expect(await audioBytes(bytes)).toEqual(bytes);
    expect(await audioBytes(bytes.buffer)).toEqual(bytes);
    expect(await audioBytes(new Response(bytes).body)).toEqual(bytes);
    expect(await audioBytes(btoa("OggS"))).toEqual(bytes);
    expect(await audioBytes({ audio: btoa("OggS") })).toEqual(bytes);
    await expect(audioBytes(null)).rejects.toThrow(/no audio/);
  });
});
