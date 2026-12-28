import { defineHandler } from "nitro/h3";
import { engine } from "../utils/engine";

/** Public uptime check: is the web app up, and does the engine answer? Nothing about the setup. */
export default defineHandler(async () => {
  const { ok } = await engine.health();
  return { web: "ok", engine: { ok } };
});
