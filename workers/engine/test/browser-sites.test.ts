import { describe, expect, it } from "vitest";
import { cleanBrowserSites, cleanSite, guardrailsFor } from "../src/browser-sites";

describe("browser site limits", () => {
  it("reads sites the way people write them", () => {
    expect(cleanSite("https://www.bbc.co.uk/news?x=1")).toBe("bbc.co.uk");
    expect(cleanSite("GitHub.com:443")).toBe("github.com");
    expect(cleanSite("*.example.org")).toBe("*.example.org");
    expect(cleanSite("localhost")).toBeNull();
    expect(cleanSite("*example.com")).toBeNull();
    expect(cleanSite("not a site")).toBeNull();
  });

  it("checks the setting", () => {
    expect(cleanBrowserSites({ mode: "only", sites: "bbc.co.uk, github.com\nbbc.co.uk" })).toEqual({ mode: "only", sites: ["bbc.co.uk", "github.com"], cdns: true });
    expect(cleanBrowserSites({ mode: "only", sites: [] })).toEqual({ error: expect.stringMatching(/at least one/) });
    expect(cleanBrowserSites({ mode: "only", sites: ["bad site"] })).toEqual({ error: expect.stringMatching(/Not a website: bad site/) });
    expect(cleanBrowserSites({ mode: "only", sites: Array.from({ length: 26 }, (_, i) => `s${i}.com`) })).toEqual({ error: expect.stringMatching(/At most 25/) });
    expect(cleanBrowserSites({ mode: "any", sites: ["bad site", "a.com"] })).toEqual({ mode: "any", sites: ["a.com"], cdns: true });
    expect(cleanBrowserSites({})).toEqual({ mode: "any", sites: [], cdns: true });
  });

  it("becomes Browser Run guardrails: apex and subdomains, plus CDNs when asked", () => {
    expect(guardrailsFor({ mode: "any", sites: ["x.com"], cdns: true })).toBeUndefined();
    expect(guardrailsFor({ mode: "only", sites: ["bbc.co.uk", "*.github.io"], cdns: true })).toEqual({
      allowedDomains: ["bbc.co.uk", "*.bbc.co.uk", "*.github.io"],
      allowedDomainSets: ["common-cdns"],
    });
    expect(guardrailsFor({ mode: "only", sites: ["a.com"], cdns: false })).toEqual({ allowedDomains: ["a.com", "*.a.com"] });
  });
});
