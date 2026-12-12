import { describe, expect, it } from "vitest";
import { resolveRegions, templateConditions } from "./template_regions";

describe("resolveRegions (SPEC §9)", () => {
  const set =
    (...variables: string[]) =>
    (variable: string) =>
      variables.includes(variable);
  const marks = { open: "[", close: "]" };

  it("keeps a set-value region whose variable is set and leaves out one whose variable is empty, tags gone either way", () => {
    const template = "a{{ if .Publication.Logo }}L{{ end }}b{{if .Publication.Tagline}}T{{end}}c";
    expect(resolveRegions(template, set(".Publication.Logo"))).toBe("aLbc");
    expect(resolveRegions(template, set(".Publication.Tagline"))).toBe("abTc");
    expect(resolveRegions(template, set())).toBe("abc");
  });

  it("keeps an email-only region between the caller's marks, or with none for the sample, and never asks whether it is set", () => {
    const template = "a{{ if .IsEmail }}E{{ end }}b";
    expect(resolveRegions(template, set(), marks)).toBe("a[E]b");
    expect(resolveRegions(template, set())).toBe("aEb");
  });

  it("decides a set-value region inside an email-only one and leaves the outer region whole", () => {
    const template = "{{ if .IsEmail }}u{{ if .Publication.Address }}A{{ end }}v{{ end }}z";
    expect(resolveRegions(template, set(".Publication.Address"), marks)).toBe("[uAv]z");
    expect(resolveRegions(template, set(), marks)).toBe("[uv]z");
  });

  it("leaves out everything a dropped region holds, a region inside it included", () => {
    const template = "a{{ if .Publication.Name }}N{{ if .IsEmail }}E{{ end }}M{{ end }}b";
    expect(resolveRegions(template, set(), marks)).toBe("ab");
    expect(resolveRegions(template, set(".Publication.Name"), marks)).toBe("aN[E]Mb");
  });

  it("renders a tag validation refuses as nothing and keeps what it wraps", () => {
    expect(resolveRegions("a{{ if .Post.Subject }}S{{ end }}b{{ end }}c", set(), marks)).toBe(
      "aSbc",
    );
  });
});

describe("templateConditions", () => {
  it("lists the publication variables a template tests, and no other condition", () => {
    expect([
      ...templateConditions(
        "{{ if .IsEmail }}{{ if .Publication.Address }}{{ .Publication.Name }}{{ end }}{{ end }}{{ if .Nope }}{{ end }}",
      ),
    ]).toEqual([".Publication.Address"]);
  });
});
