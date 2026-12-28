// `pnpm release 0.9.0` gets a release ready. `pnpm release check v0.9.0` is what GitHub runs on its
// tag: it writes the release's notes and latest.json into release/. See docs/RELEASING.md.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { changelogSection, closeChangelog, migrationProblems, migrationState } from "./lib/release.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const text = (path) => readFileSync(join(root, path), "utf8");
const LOCK = "scripts/released.json";

/** The migrations as they are now, and as they were at the last release. */
export function migrations() {
  const ts = createRequire(join(root, "apps/web/package.json"))("typescript"); // its parser reads JSONC
  const engine = ts.parseConfigFileTextToJson("wrangler.jsonc", text("workers/engine/wrangler.jsonc")).config;
  const dir = "packages/db/migrations";
  const files = Object.fromEntries(readdirSync(join(root, dir)).filter((f) => f.endsWith(".sql")).map((f) => [f, text(`${dir}/${f}`)]));
  return { released: JSON.parse(text(LOCK)), now: migrationState(files, engine), engine };
}

function stopOnProblems({ released, now, engine }) {
  const problems = migrationProblems(released, now, engine);
  if (problems.length) throw new Error(problems.join("\n"));
}

function prepare(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Give the new version, such as: pnpm release 0.9.0");
  const state = migrations();
  stopOnProblems(state);
  const changelog = closeChangelog(text("CHANGELOG.md"), version, new Date().toISOString().slice(0, 10));
  writeFileSync(join(root, "CHANGELOG.md"), changelog);
  writeFileSync(join(root, "package.json"), text("package.json").replace(/("version": ")[^"]+/, `$1${version}`));
  writeFileSync(join(root, LOCK), `${JSON.stringify({ version, ...state.now }, null, 2)}\n`);
  console.log(`Ready to release ${version}. Commit and push, wait for GitHub's checks to pass, then:\n  git tag v${version}\n  git push origin v${version}`);
}

function check(tag) {
  const version = JSON.parse(text("package.json")).version;
  if (tag !== `v${version}`) throw new Error(`The tag is ${tag}, but package.json says ${version}.`);
  const notes = changelogSection(text("CHANGELOG.md"), version);
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}.`);
  const state = migrations();
  stopOnProblems(state);
  const { version: lockVersion, ...lock } = state.released;
  if (lockVersion !== version || JSON.stringify(lock) !== JSON.stringify(state.now)) throw new Error(`${LOCK} isn't for ${version}. Run: pnpm release ${version}`);
  mkdirSync(join(root, "release"), { recursive: true });
  writeFileSync(join(root, "release/notes.md"), `${notes}\n`);
  // What "Update available" reads (apps/web/server/api/version.get.ts).
  const plain = notes.replace(/^#+ /gm, "").replace(/\*\*|`/g, "");
  const latest = { version, url: `https://github.com/NuxPilot/NuxPilot/releases/tag/${tag}`, notes: plain.length > 500 ? `${plain.slice(0, 499).trimEnd()}…` : plain };
  writeFileSync(join(root, "release/latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
  console.log(`${tag} is fine to publish.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [first = "", tag = ""] = process.argv.slice(2);
    if (first === "check") check(tag);
    else prepare(first);
  } catch (err) {
    console.error(`✖ ${err.message}`);
    process.exitCode = 1;
  }
}
