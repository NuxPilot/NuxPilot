import { env, runInDurableObject } from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { Hub } from "../../src/agents/hub";
import { FAKE_IMAGE } from "../../src/images";

// generate_image: the hub makes the picture, saves it in the workspace, and serves it inline.
const NAME = "owner-images";
const inHub = async <R>(fn: (hub: Hub) => Promise<R> | R) => runInDurableObject(await getAgentByName(env.Hub, NAME), (hub: Hub) => fn(hub));
const get = (hub: Hub, path: string, view: boolean) =>
  hub.onRequest(new Request(`https://x/agents/hub/${NAME}/files?path=${encodeURIComponent(path)}${view ? "&view=1" : ""}`));

describe("generate_image", () => {
  it("saves the picture under /workspace/images and shows it inline only because it is one", async () => {
    await inHub(async (hub) => {
      const prompts: string[] = [];
      hub.imageMaker = async (p) => (prompts.push(p), FAKE_IMAGE);
      const out = await hub.generateImage({ prompt: "  A red fox in snow  ", name: "Fox", fromChat: "main", telegramThread: null });
      expect(prompts).toEqual(["A red fox in snow"]);
      expect(out.path).toMatch(/^\/workspace\/images\/\d{4}-\d{2}-\d{2}\/fox-[a-z0-9]+\.png$/);
      expect(out.sentTo).toBeUndefined();

      const view = await get(hub, out.path, true);
      expect(view.headers.get("content-type")).toBe("image/png");
      expect(view.headers.get("content-security-policy")).toContain("sandbox");
      expect(new Uint8Array(await view.arrayBuffer())).toEqual(FAKE_IMAGE);
      expect((await get(hub, out.path, false)).headers.get("content-disposition")).toContain("attachment");

      // Something that isn't a picture stays a download, even with view=1.
      await hub.codeWriteFile("/workspace/images/trick.png", "<svg onload=alert(1)>");
      const trick = await get(hub, "/workspace/images/trick.png", true);
      expect(trick.headers.get("content-type")).toBe("application/octet-stream");
      expect(trick.headers.get("content-disposition")).toContain("attachment");
    });
  });

  it("refuses output that isn't a picture, and explains a model failure", async () => {
    await inHub(async (hub) => {
      hub.imageMaker = async () => new TextEncoder().encode("not an image");
      await expect(hub.generateImage({ prompt: "a cat", name: null, fromChat: "main", telegramThread: null })).rejects.toThrow("isn't a picture");
      hub.imageMaker = async () => {
        throw new Error("3040: capacity exceeded");
      };
      await expect(hub.generateImage({ prompt: "a cat", name: null, fromChat: "main", telegramThread: null })).rejects.toThrow("The image model failed: 3040");
    });
  });
});
