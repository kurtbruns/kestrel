import { describe, expect, it } from "vitest";
import editorCss from "../../public/dashboard/styles.css?raw";
import { BUILT_IN_TEMPLATES } from "../../shared/email_templates";
import { SANS_STACK, SERIF_STACK, serifStacksNamed } from "../../shared/fonts";
import { buildEmbed } from "./subscribe";

// The editor's half of one serif across the publication (SPEC §5, DESIGN §2): what a publisher
// starts a template from, pastes into their own site, or sees as a sample names exactly the
// stack in shared/fonts.ts, as the reader pages and the built-in template do
// (test/fonts.spec.ts).

/** Every serif stack `text` names is the app's, and it names at least one. */
function expectOnlyTheAppSerif(text: string, where: string): void {
  const stacks = serifStacksNamed(text);
  expect(stacks.length, where).toBeGreaterThan(0);
  expect(new Set(stacks), where).toEqual(new Set([SERIF_STACK]));
}

describe("the app's serif in the editor", () => {
  it("is the one each built-in template that names fonts names, and each teaches the rule it follows", () => {
    // Bare bones names no font at all: the mail app's own show.
    const styled = BUILT_IN_TEMPLATES.filter((t) => /font/.test(t.html));
    expect(styled.map((t) => t.name)).toEqual(["signed", "plain"]);
    for (const t of styled) {
      expectOnlyTheAppSerif(t.html, t.name);
      expect(t.html, t.name).toContain("Name only fonts your readers already have");
    }
  });

  it("is the one the styled subscribe embed names", () => {
    expectOnlyTheAppSerif(buildEmbed("styled", "Birds Weekly", "https://app.example"), "embed");
  });

  it("is the one the stylesheet names, as a token every serif rule reads", () => {
    expectOnlyTheAppSerif(editorCss, "public/dashboard/styles.css");
    expect(editorCss.match(/Georgia/g)).toHaveLength(1);
    // The sans token is shared/fonts.ts's too, in the stylesheet's double quotes.
    expect(editorCss).toContain(`--font: ${SANS_STACK.replaceAll("'", '"')};`);
  });
});

describe("the app's sans in the built-in templates", () => {
  it("is the only sans a built-in template names, spelled as shared/fonts.ts spells it", () => {
    // A built-in spells its fonts out, so nothing but this holds them to the stacks.
    const withoutComments = (text: string) =>
      text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
    const count = (text: string, what: string) => text.split(what).length - 1;
    for (const name of ["signed", "plain"]) {
      const html = withoutComments(BUILT_IN_TEMPLATES.find((t) => t.name === name)?.html ?? "");
      expect(count(html, SANS_STACK), name).toBe(1);
      expect(count(html, "sans-serif"), name).toBe(1);
    }
  });
});
