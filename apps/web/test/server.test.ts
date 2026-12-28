import { describe, expect, test } from "vitest";
import { limiterFor } from "../server/middleware/rate-limit";
import { publicOrigin } from "../server/utils/auth";
import { manifestRequestUrl, newerVersion } from "../server/utils/version";

test("newerVersion compares numbers, not text, and puts a pre-release before its release", () => {
  expect(newerVersion("1.2.10", "1.2.9")).toBe(true);
  expect(newerVersion("v1.2.0", "1.2")).toBe(false);
  expect(newerVersion("1.0.0", "1.0.0-rc.1")).toBe(true);
  expect(newerVersion("1.0.0-rc.1", "1.0.0")).toBe(false);
});

test("the update check adds only the version", () => {
  expect(manifestRequestUrl("https://example.com/m.json?a=1", "0.7.0")).toBe("https://example.com/m.json?a=1&v=0.7.0");
});

describe("rate limits", () => {
  test.each([
    ["POST", "/api/auth/sign-in/email", "AUTH_LIMITER"],
    ["GET", "/api/auth/get-session", "API_LIMITER"],
    ["POST", "/oauth/token", "AUTH_LIMITER"],
    ["POST", "/messengers/telegram/webhook", "WEBHOOK_LIMITER"],
    ["POST", "/v1/chat/completions", "API_LIMITER"],
    ["GET", "/chat/main", undefined],
  ])("%s %s", (method, path, name) => expect(limiterFor(method, path)?.name).toBe(name));
});

test("publicOrigin is https unless local, and a configured address wins", () => {
  expect(publicOrigin(new URL("http://app.example.com/api/me")).origin).toBe("https://app.example.com");
  expect(publicOrigin(new URL("http://localhost:3000/x")).origin).toBe("http://localhost:3000");
  expect(publicOrigin(new URL("http://a.example"), "https://b.example").origin).toBe("https://b.example");
});
