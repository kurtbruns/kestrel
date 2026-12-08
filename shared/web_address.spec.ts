import { describe, expect, it } from "vitest";
import {
  MAX_WEB_ADDRESS,
  parseWebAddress,
  parseWebsite,
  webAddress,
  websiteHost,
  withScheme,
} from "./web_address";

describe("the address readers are sent to (SPEC §7)", () => {
  it("takes an http or https address with a host, in the parser's spelling", () => {
    expect(parseWebAddress("  https://Example.com/welcome?from=list#top ")).toEqual({
      href: "https://example.com/welcome?from=list#top",
      origin: "https://example.com",
      host: "example.com",
    });
    expect(parseWebAddress("http://localhost:4000")).toEqual({
      href: "http://localhost:4000/",
      origin: "http://localhost:4000",
      host: "localhost:4000",
    });
  });

  it("refuses anything else, saying what is wrong", () => {
    const problem = (input: string) => {
      const parsed = parseWebAddress(input);
      return "problem" in parsed ? parsed.problem : null;
    };
    const scheme = "Enter a full web address, starting with https:// or http://.";
    expect(problem("")).toBe(scheme);
    expect(problem("example.com/welcome")).toBe(scheme);
    expect(problem("https:example.com")).toBe(scheme);
    expect(problem("javascript:alert(1)")).toBe(scheme);
    expect(problem("mailto:me@example.com")).toBe(scheme);
    expect(problem("//example.com")).toBe(scheme);
    expect(problem("https://exa mple.com")).toBe(
      "This isn’t a web address. Check it for spaces or a missing part.",
    );
    expect(problem("https://")).toBe(
      "This isn’t a web address. Check it for spaces or a missing part.",
    );
    expect(problem("https://me:secret@example.com/")).toBe(
      "Remove the sign-in part before the @, which every reader would see.",
    );
    expect(problem("https://me@example.com/")).toBe(
      "Remove the sign-in part before the @, which every reader would see.",
    );
    expect(problem(`https://example.com/${"a".repeat(MAX_WEB_ADDRESS)}`)).toBe(
      "Use an address of 300 characters or fewer.",
    );
  });

  it("reads a stored value as an address or as none", () => {
    expect(webAddress(null)).toBeNull();
    expect(webAddress("not an address")).toBeNull();
    expect(webAddress("https://example.com/welcome")?.origin).toBe("https://example.com");
  });
});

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
      `https://example.com/${"a".repeat(MAX_WEB_ADDRESS)}`,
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
