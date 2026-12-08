import { describe, expect, it } from "vitest";
import { MAX_WEBSITE, parseWebsite, websiteHost, withScheme } from "./website";

describe("the publication's website (SPEC §9)", () => {
  it("keeps an http or https address, as the address it parses to", () => {
    expect(parseWebsite("https://getkestrel.dev")).toBe("https://getkestrel.dev/");
    expect(parseWebsite("  http://example.com/news?ref=1  ")).toBe("http://example.com/news?ref=1");
  });

  it("refuses anything a link on a public page shouldn't carry", () => {
    for (const bad of [
      "",
      "getkestrel.dev",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "mailto:me@example.com",
      "ftp://example.com",
      "https://",
      "https://user:secret@example.com",
      `https://example.com/${"a".repeat(MAX_WEBSITE)}`,
    ]) {
      expect(parseWebsite(bad), bad).toBeNull();
    }
  });

  it("names a website by its host, port included, and nothing by one that isn't an address", () => {
    expect(websiteHost("https://getkestrel.dev/about")).toBe("getkestrel.dev");
    expect(websiteHost("http://localhost:1313/")).toBe("localhost:1313");
    expect(websiteHost("javascript:alert(1)")).toBe("");
  });

  it("puts https:// before a bare host as typed, which never rescues another scheme", () => {
    expect(withScheme(" getkestrel.dev ")).toBe("https://getkestrel.dev");
    expect(withScheme("http://example.com")).toBe("http://example.com");
    expect(withScheme("")).toBe("");
    for (const bad of ["javascript:alert(1)", "mailto:me@example.com"]) {
      expect(parseWebsite(withScheme(bad)), bad).toBeNull();
    }
  });
});
