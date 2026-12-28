import { readFileSync } from "node:fs";

/** The owner the setup project created (e2e/.auth/owner.json is gitignored). */
export type Owner = { email: string; password: string; userId: string };
export const OWNER_FILE = "e2e/.auth/owner-credentials.json";
export const owner = (): Owner => JSON.parse(readFileSync(OWNER_FILE, "utf8"));
