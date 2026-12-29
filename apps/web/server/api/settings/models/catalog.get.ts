import { defineHandler } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

/** Model ids to suggest on the Model settings page. Workers AI's come live from the catalog.
 * `cloudflare`: false on a self-hosted copy, which can use no model through Cloudflare. */
export default defineHandler(async (event) => {
  await requireOwner(event);
  const [workersAi, cloudflare] = await Promise.all([
    engine.workersAiModels().catch(() => []),
    engine.hasCloudflareModels().catch(() => true),
  ]);
  return { workersAi, cloudflare };
});
