import { env } from "cloudflare:workers";
import type { EngineApi } from "@nuxpilot/engine/types";

/**
 * Typed handle to the engine's RPC entrypoint. Types come from the engine's emitted
 * declarations (pnpm --filter @nuxpilot/engine build:types), so the web app never
 * type-checks engine source against its own Env.
 */
export const engine = env.ENGINE as unknown as Service<EngineApi>;

/** h3 v2's request is the runtime's Request; only the DOM vs workers-types typings differ. */
export const workerRequest = (req: unknown) => req as Request;
