import { describe, expect, it } from "vitest";
import { FAKE_IMAGE, imagePath, sniffImage } from "../src/images";

describe("images", () => {
  it("knows a picture by its bytes, not its name", () => {
    expect(sniffImage(FAKE_IMAGE)).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode("GIF89a..."))).toBe("image/gif");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });

  it("names the file from the name or prompt, by day, without clashes", () => {
    const day = new Date("2026-12-24T10:00:00Z");
    expect(imagePath("Fox logo!", "image/jpeg", day, "ab12")).toBe("/workspace/images/2026-12-24/fox-logo-ab12.jpg");
    expect(imagePath("A watercolour of a red fox sitting in deep snow at dusk", "image/png", day, "x")).toBe(
      "/workspace/images/2026-12-24/a-watercolour-of-a-red-fox-x.png",
    );
    expect(imagePath("¡¿…", "image/png", day, "x")).toBe("/workspace/images/2026-12-24/image-x.png");
    expect(imagePath("../../etc/passwd", "image/png", day, "x")).toBe("/workspace/images/2026-12-24/etc-passwd-x.png");
  });
});
