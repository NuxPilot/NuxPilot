// Releases, and the promise that updating never needs a step by hand. See docs/RELEASING.md.
import { createHash } from "node:crypto";

const NUMBER = /^(\d+)\.(\d+)\.(\d+)$/;

/** The newest release among git's tags ("v1.10.0" is after "v1.9.0"). Previews ("v2.0.0-rc.1") don't count. */
export function latestRelease(tags) {
  const parts = (t) => t.slice(1).split(".").map(Number);
  return (
    tags
      .split(/\s+/)
      .filter((t) => t.startsWith("v") && NUMBER.test(t.slice(1)))
      .sort((a, b) => {
        const [x, y] = [parts(a), parts(b)];
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
      })
      .at(-1) ?? null
  );
}

/** One version's part of CHANGELOG.md, without its heading. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${version} `) || l === `## ${version}`);
  if (start < 0) return null;
  const next = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, next < 0 ? undefined : next).join("\n").trim() || null;
}

/** "## Unreleased" becomes this version, and a new empty one opens above it. */
export function closeChangelog(text, version, date) {
  if (changelogSection(text, version)) throw new Error(`CHANGELOG.md already has a section for ${version}.`);
  if (!changelogSection(text, "Unreleased")) throw new Error('CHANGELOG.md has nothing under "## Unreleased". Say there what changed for the people who use NuxPilot.');
  return text.replace(/^## Unreleased[ \t]*$/m, `## Unreleased\n\n## ${version} (${date})`);
}

/** What installs already ran: each database file's fingerprint, and the engine's Durable Object migrations. */
export function migrationState(sqlFiles, engine) {
  const database = Object.fromEntries(
    Object.entries(sqlFiles)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, sql]) => [name, createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex")]),
  );
  return { database, durableObjects: engine.migrations };
}

/**
 * What would break an update from the last release. Cloudflare and D1 run only the migrations that
 * come after the ones an install already has, so released ones can't change, move or go.
 */
export function migrationProblems(released, now, engine) {
  const problems = [];
  for (const [name, hash] of Object.entries(released.database)) {
    if (!now.database[name]) problems.push(`Database migration ${name} was released and is now missing.`);
    else if (now.database[name] !== hash) problems.push(`Database migration ${name} was released and has changed since. Put it back and add a new one.`);
  }
  const last = Object.keys(released.database).sort().at(-1) ?? "";
  for (const name of Object.keys(now.database)) {
    if (!(name in released.database) && name <= last) problems.push(`Database migration ${name} sorts before a released one (${last}).`);
  }
  released.durableObjects.forEach((m, i) => {
    if (JSON.stringify(now.durableObjects[i]) !== JSON.stringify(m)) problems.push(`Durable Object migration "${m.tag}" was released, and has changed or moved in workers/engine/wrangler.jsonc. Put it back and add a new one after it.`);
  });

  const tags = now.durableObjects.map((m) => m.tag);
  if (new Set(tags).size !== tags.length) problems.push("Two Durable Object migrations have the same tag.");
  const classes = new Set();
  for (const m of now.durableObjects) {
    for (const c of m.new_sqlite_classes ?? []) classes.add(c);
    for (const { from, to } of m.renamed_classes ?? []) {
      if (!classes.delete(from)) problems.push(`Durable Object migration "${m.tag}" renames ${from}, which doesn't exist.`);
      classes.add(to);
    }
    for (const c of m.deleted_classes ?? []) problems.push(`Durable Object migration "${m.tag}" deletes ${c}: every install would lose that data.`);
  }
  for (const { class_name: used } of engine.durable_objects.bindings) {
    if (!classes.has(used)) problems.push(`The Durable Object class ${used} has no migration that makes it. A renamed class needs "renamed_classes".`);
  }
  return problems;
}
