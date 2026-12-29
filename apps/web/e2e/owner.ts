import { readFileSync } from "node:fs";
import { AUTH_DIR } from "./slot.mjs";

/** The owner the setup project created (e2e/.auth/owner.json is gitignored). */
export type Owner = { email: string; password: string; userId: string };
export const OWNER_FILE = `${AUTH_DIR}/owner-credentials.json`;
export const owner = (): Owner => JSON.parse(readFileSync(OWNER_FILE, "utf8"));
