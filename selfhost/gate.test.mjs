import assert from "node:assert/strict";
import { test } from "node:test";
import { safeHeaders, safePath, visitor } from "./gate.mjs";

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

test("behind a proxy each visitor is told apart, by the address the proxy added", () => {
  const from = (forwarded, proxy = true) => visitor({ headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded }, socket: { remoteAddress: "172.18.0.1" } }, proxy);
  assert.equal(from("203.0.113.7"), "203.0.113.7");
  assert.equal(from("6.6.6.6, 203.0.113.7"), "203.0.113.7"); // the first is the visitor's own claim
  assert.equal(from("2001:db8::1"), "2001:db8::1");
  for (const none of [undefined, "", "nonsense", "1.2.3.4, "]) assert.equal(from(none), "172.18.0.1");
  assert.equal(from("203.0.113.7", false), "172.18.0.1"); // no proxy: anyone could write it
});
