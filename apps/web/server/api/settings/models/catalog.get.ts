import { defineHandler } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

/** Model ids to suggest on the Model settings page. Workers AI's come live from the catalog. */
export default defineHandler(async (event) => {
  await requireOwner(event);
  const workersAi = await engine.workersAiModels().catch(() => []);
  return { workersAi };
});
