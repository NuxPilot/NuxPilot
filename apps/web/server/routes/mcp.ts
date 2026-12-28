import { defineHandler } from "nitro/h3";
import { forwardWithKey } from "../utils/access";

/** NuxPilot's MCP server (engine src/api). The key is checked here. */
export default defineHandler((event) => forwardWithKey(event, true));
