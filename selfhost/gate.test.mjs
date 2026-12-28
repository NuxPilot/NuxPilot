import assert from "node:assert/strict";
import { test } from "node:test";
import { safeHeaders, safePath } from "./gate.mjs";

test("developer addresses are refused however they are written", () => {
  for (const p of ["/cdn-cgi/", "/cdn-cgi", "/CDN-CGI/local/explorer", "//cdn-cgi/x", "/a/../cdn-cgi/x", "/a/%2e%2e/cdn-cgi/x", "/%63dn-cgi/x", "/%2563dn-cgi/x", "/cdn-cgi%2flocal", "/\\cdn-cgi\\x", "/a%2f..%2fcdn-cgi/x", "http://other/cdn-cgi/x", undefined]) {
    assert.equal(safePath(p), null, String(p));
  }
});

test("ordinary addresses pass unchanged", () => {
  for (const p of ["/", "/chat/a?x=1&y=%20", "/agents/hub/u/files?path=%2Fworkspace%2F100%25.md", "/s/abc", "/files/cdn-cgi-notes", "/x%25"]) assert.equal(safePath(p), p);
});

test("a visitor can't pose as Cloudflare or as a signed-in app", () => {
  const h = safeHeaders({ host: "h", "cf-connecting-ip": "1.1.1.1", "mf-route-override": "x", "x-nuxpilot-key": "{}", cookie: "c" }, "10.0.0.5");
  assert.deepEqual(h, { host: "h", cookie: "c", "cf-connecting-ip": "10.0.0.5" });
});
