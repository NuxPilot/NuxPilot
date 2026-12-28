import { defineHandler } from "nitro/h3";
import { engine } from "../../../utils/engine";
import { requireOwner } from "../../../utils/session";

/** Disconnect: forget the account id and delete the sealed token. */
export default defineHandler(async (event) => {
  const { userId } = await requireOwner(event);
  await engine.disconnectCloudflareUsage(userId);
  return { ok: true };
});
