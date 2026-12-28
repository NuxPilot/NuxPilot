import { expect, test } from "vitest";
import { describeProfile, knownPrice } from "../app/utils/model-catalog";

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
