import { defineHandler } from "nitro/h3";
import { engine } from "../../../../utils/engine";
import { requireOwner } from "../../../../utils/session";

/** Forget the owner's model server and its key. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  await engine.forgetOwnServer(userId);
  return { ok: true };
});
