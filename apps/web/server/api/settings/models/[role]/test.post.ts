import { defineHandler } from "nitro/h3";
import { engine } from "../../../../utils/engine";
import { modelRole } from "../../../../utils/models";
import { requireOwner } from "../../../../utils/session";

/** One-line round trip through what the role would use right now (saved profile or default). */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  const role = modelRole(event);
  return engine.testModel(userId, { role });
});
