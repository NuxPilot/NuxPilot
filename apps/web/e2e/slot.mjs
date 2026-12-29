// Several parts of the browser tests can run at once, each with its own E2E_SLOT (0 to 9) and
// --shard: every slot has its own ports, data and sign-in. Without it, all is as slot 0.
const slot = Number(process.env.E2E_SLOT || 0);
const suffix = slot ? `-${slot}` : "";

export const ENGINE_PORT = 8797 + slot * 10;
export const WEB_PORT = 8798 + slot * 10;
export const INSPECTOR_PORT = 9337 + slot * 10;
export const WEB = `http://localhost:${WEB_PORT}`;
export const STATE_DIR = `.wrangler/e2e${suffix}`;
export const AUTH_DIR = `e2e/.auth${slot ? `/${slot}` : ""}`;
export const RESULTS_DIR = `test-results${slot ? `/${slot}` : ""}`;
