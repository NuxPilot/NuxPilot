import assert from "node:assert/strict";
import { test } from "node:test";
import { migrations } from "../release.mjs";
import { changelogSection, closeChangelog, latestRelease, migrationProblems, migrationState } from "./release.mjs";

test("updating from the last release needs no step by hand", () => {
  const { released, now, engine } = migrations();
  assert.deepEqual(migrationProblems(released, now, engine), []);
});

test("picks the newest release by number, leaving out previews and other tags", () => {
  assert.equal(latestRelease("v0.9.0\nv0.10.0\nv0.2.11\nv1.0.0-rc.1\nnightly\n"), "v0.10.0");
  assert.equal(latestRelease(""), null);
});

test("the changelog: reading a version's part, and closing one", () => {
  const log = "# Changelog\n\n## Unreleased\n\n- New thing\n\n## 0.7.0 (2026-12-01)\n\n- Old thing\n";
  assert.equal(changelogSection(log, "0.7.0"), "- Old thing");
  const closed = closeChangelog(log, "0.8.0", "2026-12-28");
  assert.equal(changelogSection(closed, "0.8.0"), "- New thing");
  assert.equal(changelogSection(closed, "Unreleased"), null);
  assert.throws(() => closeChangelog(closed, "0.9.0", "x"), /nothing under/);
  assert.throws(() => closeChangelog(log, "0.7.0", "x"), /already/);
});

test("changes that would break an update are caught", () => {
  const config = (migrations, ...classes) => ({ migrations, durable_objects: { bindings: classes.map((c) => ({ class_name: c })) } });
  const base = config([{ tag: "v1", new_sqlite_classes: ["A"] }], "A");
  const released = migrationState({ "0000_a.sql": "one\n" }, base);
  const problems = (sql, engine) => migrationProblems(released, migrationState(sql, engine), engine).join("\n");
  const sql = { "0000_a.sql": "one\r\n" }; // line endings don't count as a change

  assert.equal(problems({ ...sql, "0001_b.sql": "two" }, base), "");
  assert.match(problems({ "0000_a.sql": "uno" }, base), /has changed since/);
  assert.match(problems({}, base), /missing/);
  assert.match(problems({ ...sql, "0000_0.sql": "x" }, base), /sorts before/);

  const rename = { tag: "v2", renamed_classes: [{ from: "A", to: "B" }] };
  assert.equal(problems(sql, config([base.migrations[0], rename], "B")), "");
  // What renaming Clyde to Hub did: right for a new install, impossible for one that exists.
  assert.match(problems(sql, config([{ tag: "v2", new_sqlite_classes: ["B"] }], "B")), /changed or moved/);
  assert.match(problems(sql, config(base.migrations, "B")), /no migration that makes it/);
  assert.match(problems(sql, config([base.migrations[0], { tag: "v2", deleted_classes: ["A"] }], "A")), /lose that data/);
});
