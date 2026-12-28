import { defineHandler } from "nitro/h3";
import { forwardWithKey } from "../../utils/access";

/** The OpenAI-compatible API (engine src/api). The key is checked here. */
export default defineHandler((event) => forwardWithKey(event, false));
