import { defineHandler } from "nitro/h3";
import { engine } from "../../utils/engine";
import { requireOwner } from "../../utils/session";

/** Owner-only sandbox self-test. Expect allowedStatus 200, secretInjected true, blockedStatus 403. */
export default defineHandler(async (event) => {
  await requireOwner(event);
  return engine.diagSkillSandbox();
});
