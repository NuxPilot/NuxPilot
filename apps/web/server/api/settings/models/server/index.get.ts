import { defineHandler } from "nitro/h3";
import { engine } from "../../../../utils/engine";
import { requireOwner } from "../../../../utils/session";

/** The owner's own model server, or null. Never its key. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  return { server: await engine.ownServer(userId) };
});
