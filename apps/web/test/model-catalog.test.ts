import { describe, expect, it, test } from "vitest";
import { contextSizes, describeProfile, knownPrice, providerLabel } from "../app/utils/model-catalog";

test("known prices are found for a maker's own ids, dated ids and gateway ids", () => {
  expect(knownPrice("deepseek", "direct_byok", "deepseek-flash")).toEqual({ input: 0.3, output: 1.2 });
  expect(knownPrice("anthropic", "direct_byok", "claude-sonnet-5-6-20261101")).toEqual({ input: 2, output: 10 });
  expect(knownPrice("anthropic", "gateway_catalog", "anthropic/claude-sonnet-5.6")).toEqual({ input: 2, output: 10 });
  expect(knownPrice("openai", "direct_byok", "gpt-6.2-sol")).toEqual({ input: 2, output: 10 });
  expect(knownPrice("openai", "direct_byok", "gpt-unknown")).toBeNull();
  expect(knownPrice("cloudflare", "direct_byok", "@cf/x")).toBeNull();
});

test("a saved profile opens on its maker and way to pay", () => {
  expect(describeProfile({ provider: "workers_ai", vendor: "deepseek", model: "@cf/x" })).toEqual({ maker: "cloudflare", route: "direct_byok" });
  expect(describeProfile({ provider: "direct_byok", vendor: "deepseek", model: "deepseek-flash" })).toEqual({ maker: "deepseek", route: "direct_byok" });
  expect(describeProfile({ provider: "gateway_catalog", vendor: null, model: "google/gemini-3.8-flash" })).toEqual({ maker: "google", route: "gateway_catalog" });
  expect(describeProfile({ provider: "gateway_byok", vendor: null, model: "groq/some-model" })).toEqual({ maker: "other", route: "gateway_byok" });
});

describe("an own server", () => {
  it("is its own choice, without a price", () => {
    expect(describeProfile({ provider: "own_server", vendor: null, model: "google/gemma-4" })).toEqual({ maker: "own", route: "own_server" });
    expect(providerLabel("own_server", null, "google/gemma-4")).toBe("Your own server");
    expect(knownPrice("own", "own_server", "google/gemma-4")).toBeNull();
  });
  it("offers the sizes its model can take, and keeps the one chosen", () => {
    expect(contextSizes(131_072)).toEqual([24_576, 32_768, 65_536, 131_072]);
    expect(contextSizes(40_960)).toEqual([24_576, 32_768, 40_960]);
    expect(contextSizes(undefined, 20_000)[0]).toBe(20_000);
  });
});
