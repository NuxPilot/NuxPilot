// NuxPilot's installer: `pnpm nuxpilot setup | deploy | update`. See docs/user/01-install.md.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [command = "help", ...rest] = process.argv.slice(2);

const HELP = `
pnpm nuxpilot setup     Install NuxPilot on your Cloudflare account (safe to run again)
pnpm nuxpilot deploy    Build and deploy the code in this folder
pnpm nuxpilot update    Get the latest release, then deploy it

setup options:
  --domain pilot.example.com   Use your own domain (it must be on the same Cloudflare account)
  --account <id>               Pick the Cloudflare account
  --yes                        Don't ask questions

With any of them:
  --name pilot-test            Work on a separate copy with this name (default: nuxpilot)

With update:
  --unreleased                 Get the newest code instead of the latest release
`;

/** Runs a fixed command line, shown to the user. pnpm is a .cmd file on Windows, hence the shell. */
function run(line) {
  const r = spawnSync(line, { cwd: root, shell: true, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`"${line}" failed. The reason is above.`);
}

function output(line) {
  const r = spawnSync(line, { cwd: root, shell: true, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`"${line}" failed:\n${r.stderr}`);
  return r.stdout;
}

function flags(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--yes") out.yes = true;
    else if (args[i] === "--unreleased" && command === "update") out.unreleased = true;
    else if (["--domain", "--account", "--name"].includes(args[i]) && args[i + 1]) out[args[i].slice(2)] = args[++i];
    else if (args[i] !== "--") throw new Error(`Unknown option: ${args[i]}\n${HELP}`);
  }
  return out;
}

try {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error(`NuxPilot needs Node.js 24 or newer. This is ${process.versions.node}. Get it from https://nodejs.org`);
  }
  if (command === "setup" || command === "deploy") {
    const options = flags(rest);
    if (!existsSync(join(root, "workers/engine/node_modules/wrangler"))) run("pnpm install --frozen-lockfile");
    const { setup, deploy, realContext } = await import("./lib/install.mjs");
    const ctx = realContext(root, options);
    await (command === "setup" ? setup(ctx) : deploy(ctx));
  } else if (command === "update") {
    const options = flags(rest);
    const { cleanName } = await import("./lib/install.mjs");
    const { latestRelease } = await import("./lib/release.mjs");
    const name = cleanName(options.name);
    if (!existsSync(join(root, ".git"))) throw new Error("This folder isn't a git clone, so it can't update itself. Clone the repository, copy your .nuxpilot folder into it, and run: pnpm nuxpilot deploy");
    // A release is a tag, and the newest code is master, whichever branch was cloned. Moving the
    // branch forward keeps a normal clone, and git refuses rather than overwrite changes of the
    // owner's own.
    run("git fetch --tags --force origin");
    const tag = options.unreleased ? null : latestRelease(output("git tag --list"));
    run(`git merge --ff-only ${tag ?? "origin/master"}`);
    run("pnpm install --frozen-lockfile");
    // A new process, so the version just downloaded does the deploying.
    run(`node scripts/nuxpilot.mjs deploy --name ${name}`);
  } else {
    console.log(HELP);
    if (command !== "help" && command !== "--help") process.exitCode = 1;
  }
} catch (err) {
  console.error(`\n✖ ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
}
