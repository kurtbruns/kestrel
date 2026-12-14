import { describe, expect, it } from "vitest";
import {
  BUILT_IN_TEMPLATES,
  builtInMatching,
  builtInTemplateHtml,
  CUSTOM_TEMPLATE_LABEL,
  DEFAULT_TEMPLATE_NAME,
  frameLegacyTemplate,
  isBuiltInTemplateName,
  isEmailTemplateName,
  templateLabel,
} from "./email_templates";

const html = (name: "signed" | "plain" | "bare") => builtInTemplateHtml(name);
const count = (text: string, what: string) => text.split(what).length - 1;

describe("the built-in email templates (SPEC §9)", () => {
  it("are Signed, Plain, and Bare bones, in the order a menu lists them, Signed the default", () => {
    expect(BUILT_IN_TEMPLATES.map((t) => [t.name, t.label])).toEqual([
      ["signed", "Signed"],
      ["plain", "Plain"],
      ["bare", "Bare bones"],
    ]);
    expect(DEFAULT_TEMPLATE_NAME).toBe("signed");
    for (const t of BUILT_IN_TEMPLATES) {
      expect(builtInTemplateHtml(t.name)).toBe(t.html);
      expect(t.description).not.toBe("");
    }
  });

  it.each(BUILT_IN_TEMPLATES.map((t) => [t.name, t.html] as const))(
    "%s is a whole document: one html, head, title, and body, with the post in the body",
    (_name, template) => {
      expect(template.startsWith("<!doctype html>\n<html")).toBe(true);
      expect(template.endsWith("</body>\n</html>")).toBe(true);
      for (const once of [
        "<html",
        "<head>",
        "</head>",
        "<body",
        "</body>",
        '<meta charset="utf-8">',
      ]) {
        expect(count(template, once), once).toBe(1);
      }
      expect(template).toContain("<title>{{ .Post.Subject }}</title>");
      const body = template.slice(template.indexOf("<body"));
      expect(count(body, "{{ .Post.Body }}")).toBe(1);
    },
  );

  it.each(BUILT_IN_TEMPLATES.map((t) => [t.name, t.html] as const))(
    "%s keeps its unsubscribe link, the link to the post's page, and the address in one email-only region",
    (_name, template) => {
      expect(count(template, "{{ if .IsEmail }}")).toBe(1);
      // The region ends at the first {{ end }} after it opens: Signed has another region
      // before it, around its logo's link.
      const from = template.indexOf("{{ if .IsEmail }}");
      const to = template.indexOf("{{ end }}", from);
      expect(to).toBeGreaterThan(from);
      const region = template.slice(from, to);
      expect(region).toContain('<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>');
      expect(region).toContain('<a href="{{ .Post.Permalink }}">View in browser</a>');
      expect(region).toContain("{{ .Publication.Address }}");
      expect(region).not.toContain("{{ .Post.Body }}");
    },
  );

  it("hold Signed's and Plain's post in a 600px column with 24px beside it at every width", () => {
    for (const template of [html("signed"), html("plain")]) {
      // The figures are written out, so moving one here fails.
      expect(template).toMatch(/\.k-outer \{\s*padding: 8px 24px 48px;\s*\}/);
      expect(template).toMatch(/\.column \{\s*width: 100%;\s*max-width: 600px;\s*\}/);
      expect(template).toMatch(/\.email \{\s*padding: 24px 0 32px;/);
      // The side space is those inline figures alone: no rule changes it by width.
      expect(template).not.toMatch(/@media \(max-width/);
      expect(template).toContain('<body class="k-bg">');
      expect(template).toContain('<td class="k-outer" align="center">');
      expect(template).toContain(
        '<table class="k-bg column" role="presentation" width="600" cellpadding="0" cellspacing="0">',
      );
      expect(template).toContain('<td class="email">');
    }
  });

  it("open each built-in with a comment naming it and saying an edit stops its updates (SPEC §9)", () => {
    for (const [name, label] of [
      ["signed", "Signed"],
      ["plain", "Plain"],
      ["bare", "Bare bones"],
    ] as const) {
      expect(html(name).split("\n").slice(0, 4)).toEqual([
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        `  <!-- Kestrel's ${label} template. Updates automatically with Kestrel until you edit it. -->`,
      ]);
    }
  });

  it("link Signed's logo and name to the home page, each with its own link, the logo's cell there only while there is a logo, the name keeping its color", () => {
    const signed = html("signed");
    expect(signed).toContain(
      '{{ if .Publication.Logo }}<td><a href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a></td>{{ end }}',
    );
    expect(signed).toContain(
      '<div class="name"><a href="{{ .Publication.BaseURL }}">{{ .Publication.Name }}</a></div>',
    );
    expect(signed).toContain('<div class="tagline">{{ .Publication.Tagline }}</div>');
    // Without a rule of its own the name's link takes `.email a`'s color, light and dark.
    expect(signed).toMatch(/\.signoff \.name a \{\s*color: #18181b;\s*text-decoration: none;\s*\}/);
    expect(signed).toMatch(/\.signoff \.name a \{\s*color: #ededed !important;\s*\}/);
    // The footer sits as far under the sign-off as the rule sits above it.
    expect(signed).toMatch(/\.email \.rule \{[^}]*margin: 28px 0;/);
    expect(signed).toMatch(/\.footer \{\s*margin-top: 28px;/);
  });

  it("make Plain Signed without the sign-off, and nothing else", () => {
    const signed = html("signed");
    const plain = html("plain");
    for (const signOff of [
      'class="signoff"',
      "{{ .Publication.Logo }}",
      "{{ .Publication.Name }}",
      "{{ .Publication.Tagline }}",
    ]) {
      expect(signed, signOff).toContain(signOff);
      expect(plain, signOff).not.toContain(signOff);
    }
    // Every line of Plain is a line of Signed, in the same order: Signed only adds. The one
    // line that differs is the comment naming which template it is.
    const lines = (template: string) =>
      template
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("<!-- Kestrel's "));
    const signedLines = lines(signed);
    let at = 0;
    const missing = lines(plain).filter((line) => {
      const found = signedLines.indexOf(line, at);
      at = found < 0 ? at : found + 1;
      return found < 0;
    });
    expect(missing).toEqual([]);
    expect(signedLines.length).toBeGreaterThan(lines(plain).length);
  });

  it("give Bare bones no styling: no style block, class, table, or inline style", () => {
    const bare = html("bare");
    for (const none of ["<style", "class=", "<table", "style="]) {
      expect(bare, none).not.toContain(none);
    }
  });
});

describe("a template's name", () => {
  it("is a built-in's or custom, and nothing else", () => {
    for (const name of ["signed", "plain", "bare"]) {
      expect([isBuiltInTemplateName(name), isEmailTemplateName(name)], name).toEqual([true, true]);
    }
    expect([isBuiltInTemplateName("custom"), isEmailTemplateName("custom")]).toEqual([false, true]);
    for (const not of ["", "Signed", "fancy", null, undefined, 1]) {
      expect([isBuiltInTemplateName(not), isEmailTemplateName(not)], String(not)).toEqual([
        false,
        false,
      ]);
    }
  });

  it("is shown by its label", () => {
    expect(templateLabel("signed")).toBe("Signed");
    expect(templateLabel("bare")).toBe("Bare bones");
    expect(templateLabel("custom")).toBe(CUSTOM_TEMPLATE_LABEL);
    expect(CUSTOM_TEMPLATE_LABEL).toBe("Custom");
  });

  it("names no built-in's HTML when it isn't one", () => {
    expect(() => builtInTemplateHtml("custom" as never)).toThrow(
      "no built-in template named custom",
    );
  });
});

describe("the frame around a template saved as a fragment (SPEC §9)", () => {
  const fragment =
    '<style>.email a { color: #3355cc; }</style>\n<div class="email">{{ .Post.Body }}{{ if .IsEmail }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>{{ end }}</div>';

  it("is the frame every fragment was sent inside, spelled as it was, with the fragment whole in its column", () => {
    // Written out: a publication's emails must not move with the upgrade, so a change to
    // any byte of the frame fails here.
    expect(frameLegacyTemplate(fragment)).toBe(
      [
        "<!doctype html>",
        '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
        '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">',
        "<title>{{ .Post.Subject }}</title>",
        "<style>@media (prefers-color-scheme: dark) { .k-bg { background: #18181b !important; } }",
        "@media (max-width:560px) { .k-pad { padding-left:12px !important; padding-right:12px !important; } }</style>",
        "</head>",
        '<body class="k-bg" style="margin:0;padding:0;background:#ffffff;">',
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="k-bg" style="background:#ffffff;"><tr><td align="center" style="padding:8px 12px 48px;">',
        '<table role="presentation" width="664" cellpadding="0" cellspacing="0" class="k-bg" style="max-width:664px;width:100%;background:#ffffff;">',
        '<tr><td class="k-pad" style="padding:24px 32px 32px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#18181b;word-break:break-word;">',
        fragment,
        "</td></tr>",
        "</table>",
        "</td></tr></table>",
        "</body></html>",
      ].join("\n"),
    );
  });

  it("writes no masthead anchor: the page of an email rendered from it gets the bar", () => {
    expect(frameLegacyTemplate(fragment)).not.toContain("kestrel:");
  });

  it("gives the same text for the same fragment, so a row read twice is one template", () => {
    expect(frameLegacyTemplate(fragment)).toBe(frameLegacyTemplate(fragment));
    expect(frameLegacyTemplate("a")).not.toBe(frameLegacyTemplate("b"));
  });
});

describe("which built-in a template's text is (SPEC §9)", () => {
  it("is the built-in it reads the same as, each by its own name", () => {
    for (const t of BUILT_IN_TEMPLATES) {
      expect(builtInMatching(t.html)?.name, t.name).toBe(t.name);
    }
  });

  it("sets aside line endings and whitespace at the text's ends, which a file adds", () => {
    const signed = html("signed");
    expect(builtInMatching(`${signed}\n`)?.name).toBe("signed");
    expect(builtInMatching(`\n  ${signed}\n\n`)?.name).toBe("signed");
    expect(builtInMatching(signed.replace(/\n/g, "\r\n"))?.name).toBe("signed");
    expect(builtInMatching(signed.replace(/\n/g, "\r"))?.name).toBe("signed");
  });

  it("is the publisher's own for any other difference, a space inside the text included", () => {
    const signed = html("signed");
    expect(builtInMatching(signed.replace("</body>", " </body>"))).toBeUndefined();
    expect(builtInMatching(signed.replace("#3355cc", "#3355cd"))).toBeUndefined();
    expect(builtInMatching("")).toBeUndefined();
  });
});
