import { describe, expect, it } from "vitest";
import { BUILT_IN_TEMPLATES } from "../shared/email_templates";
import { SET_CONDITIONS } from "../shared/template_regions";
import { EMAIL_ONLY_CLOSE, EMAIL_ONLY_OPEN, omitEmailOnly } from "../src/render/template";
import {
  DEFAULT_EMAIL_TEMPLATE,
  type DeliveryContext,
  EMAIL_TEMPLATE_VARIABLES,
  fillDeliveryTokens,
  fillEmailTemplate,
  identityFieldsInUse,
  inlineEmailCss,
  NO_HTML_ELEMENT,
  onceUntilRejected,
  type RenderContext,
  SENTTO_SENTINEL,
  UNSUB_SENTINEL,
  validateEmailTemplate,
} from "../src/render/template_engine";

// Render-phase context only — the delivery-phase tokens (unsubscribe URL, sent-to) carry
// no value here; fillEmailTemplate freezes them to their sentinels for the delivery pass.
const ctx: RenderContext = {
  ".Post.Body": "<h1>Hi</h1><p>body & more</p>",
  ".Post.Subject": "Subject",
  ".Post.Permalink": "https://app.example/email/token",
  ".Publication.Name": 'Ben & "Co"',
  ".Publication.Tagline": "tag",
  ".Publication.LogoURL": "https://media.example/logo?v=1",
  ".Publication.Logo": '<img class="logo" src="https://media.example/logo?v=1" alt="" />',
  ".Publication.Address": "1 Main St",
  ".Publication.BaseURL": "https://app.example/",
  ".Email.ViewInBrowserURL": "https://arc.example/archive/x",
};

// A template's content with every variable an email needs and the link to its page, and the
// same as a whole document: a template with no <html> element carries a warning of its own.
const base =
  '{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Email.ViewInBrowserURL }}">v</a>';
const doc = (content: string) => `<html><body>${content}</body></html>`;

describe("fillEmailTemplate (render pass)", () => {
  it("inserts post.body raw and escapes every other render-phase value", () => {
    const out = fillEmailTemplate(
      '<a href="{{ .Email.ViewInBrowserURL }}">{{ .Publication.Name }}</a>{{ .Post.Body }}',
      ctx,
    );
    // Body HTML is inserted verbatim…
    expect(out).toContain("<h1>Hi</h1>");
    // …but a name with quotes/ampersand is attribute-safe-escaped…
    expect(out).toContain("Ben &amp; &quot;Co&quot;");
    // …and a render-phase URL is filled with its resolved value.
    expect(out).toContain('href="https://arc.example/archive/x"');
  });

  it("freezes a delivery-phase token to its sentinel, not to a render value", () => {
    // The author writes {{ .Email.UnsubscribeURL }}, but it resolves at DELIVERY — so the
    // render pass leaves the frozen sentinel behind, whatever the render context holds.
    const out = fillEmailTemplate(
      '<a href="{{ .Email.UnsubscribeURL }}">u</a>Sent to {{ .Email.SentTo }}',
      ctx,
    );
    expect(out).toContain(`href="${UNSUB_SENTINEL}"`);
    expect(out).toContain(`Sent to ${SENTTO_SENTINEL}`);
  });

  it("renders an unknown token as empty", () => {
    expect(fillEmailTemplate("[{{ nope.here }}]", ctx)).toBe("[]");
  });
});

describe("fillDeliveryTokens (delivery pass)", () => {
  const recipient: DeliveryContext = {
    ".Email.UnsubscribeURL": "https://app.example/unsubscribe?token=abc&uid=42",
    ".Email.SentTo": "reader+<x>@example.com",
  };

  it("fills the unsubscribe URL raw and the sent-to address attribute-safe in HTML", () => {
    const frozen = `<a href="${UNSUB_SENTINEL}">u</a> Sent to ${SENTTO_SENTINEL}`;
    const out = fillDeliveryTokens(frozen, recipient, "html");
    // Unsubscribe URL is raw — the `&` is NOT escaped (flavor-2: escaping unchanged).
    expect(out).toContain('href="https://app.example/unsubscribe?token=abc&uid=42"');
    // Sent-to is attribute-safe-escaped so it can't break markup.
    expect(out).toContain("Sent to reader+&lt;x&gt;@example.com");
    expect(out).not.toContain(UNSUB_SENTINEL);
    expect(out).not.toContain(SENTTO_SENTINEL);
  });

  it("fills both values raw in the text surface (no markup to protect)", () => {
    const frozen = `Unsubscribe: ${UNSUB_SENTINEL}\nSent to ${SENTTO_SENTINEL}`;
    const out = fillDeliveryTokens(frozen, recipient, "text");
    expect(out).toContain("Unsubscribe: https://app.example/unsubscribe?token=abc&uid=42");
    expect(out).toContain("Sent to reader+<x>@example.com");
  });

  it("redacts to a generic/empty value on recipient-agnostic surfaces", () => {
    const frozen = `<a href="${UNSUB_SENTINEL}">u</a><span>${SENTTO_SENTINEL}</span>`;
    const out = fillDeliveryTokens(
      frozen,
      { ".Email.UnsubscribeURL": "https://app.example/unsubscribe", ".Email.SentTo": "" },
      "html",
    );
    expect(out).toBe('<a href="https://app.example/unsubscribe">u</a><span></span>');
  });
});

describe("validateEmailTemplate", () => {
  it("passes the built-in default with no errors or warnings", () => {
    expect(validateEmailTemplate(DEFAULT_EMAIL_TEMPLATE)).toEqual({ errors: [], warnings: [] });
  });

  it.each(BUILT_IN_TEMPLATES.map((t) => [t.name, t.html] as const))(
    "passes the built-in %s template with no errors or warnings",
    (_name, html) => {
      expect(validateEmailTemplate(html)).toEqual({ errors: [], warnings: [] });
    },
  );

  it("has Signed as the default template", () => {
    expect(DEFAULT_EMAIL_TEMPLATE).toBe(BUILT_IN_TEMPLATES.find((t) => t.name === "signed")?.html);
  });

  it("errors when the unsubscribe link or the body is missing", () => {
    expect(validateEmailTemplate("<div>{{ .Post.Body }}</div>").errors.join(" ")).toMatch(
      /unsubscribe/i,
    );
    expect(
      validateEmailTemplate('<a href="{{ .Email.UnsubscribeURL }}">x</a>').errors.join(" "),
    ).toMatch(/\.Post\.Body/);
  });

  it("warns on a missing link to the post's page, unknown variables, and <script>", () => {
    const v = validateEmailTemplate(
      doc(
        '{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a>{{ mystery }}<script>x</script>',
      ),
    );
    expect(v).toEqual({
      errors: [],
      warnings: [
        "Add {{ .Post.Permalink }} so readers can open the post in a browser.",
        "{{ mystery }} is not a known variable and will render empty.",
        "A <script> tag won’t run in email and may get the message filtered.",
      ],
    });
  });

  it("takes either name of the link to the post's page, and fills both with the same address (SPEC §9)", () => {
    const linked = (variable: string) =>
      doc(
        `{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ ${variable} }}">v</a>`,
      );
    expect(validateEmailTemplate(linked(".Post.Permalink"))).toEqual({ errors: [], warnings: [] });
    expect(validateEmailTemplate(linked(".Email.ViewInBrowserURL"))).toEqual({
      errors: [],
      warnings: [],
    });
    expect(
      validateEmailTemplate(doc(`${base}<a href="{{ .Publication.BaseURL }}">home</a>`)),
    ).toEqual({ errors: [], warnings: [] });
    expect(
      fillEmailTemplate(
        '<a href="{{ .Post.Permalink }}">p</a><a href="{{ .Publication.BaseURL }}">h</a>',
        ctx,
      ),
    ).toBe('<a href="https://app.example/email/token">p</a><a href="https://app.example/">h</a>');
  });

  it("refuses a <head> that is never closed, which would hide everything after it (I2)", () => {
    const body =
      '<body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Post.Permalink }}">v</a></body></html>';
    expect(validateEmailTemplate(`<html><head><title>T</title>${body}`).errors).toEqual([
      "The template’s <head> is never closed, so a mail app would show nothing after it. Add </head> before <body>.",
    ]);
    expect(validateEmailTemplate(`<html><head><title>T</title></head>${body}`).errors).toEqual([]);
    // A <header> is not a <head>, and a template with no <head> at all has none to close.
    expect(validateEmailTemplate(`<html><header>H</header>${body}`).errors).toEqual([]);
  });

  it("refuses a required variable that is only in the <head>, where no reader sees it (I2)", () => {
    const unsubInHead = validateEmailTemplate(
      '<html><head><meta name="u" content="{{ .Email.UnsubscribeURL }}"></head><body>{{ .Post.Body }}<a href="{{ .Post.Permalink }}">v</a></body></html>',
    );
    expect(unsubInHead.errors).toEqual([
      "The unsubscribe link must be in the template’s <body>, not its <head>. Move {{ .Email.UnsubscribeURL }} there.",
    ]);
    const bodyInHead = validateEmailTemplate(
      '<html><head><title>{{ .Post.Body }}</title></head><body><a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Post.Permalink }}">v</a></body></html>',
    );
    expect(bodyInHead.errors).toEqual([
      "{{ .Post.Body }} must be in the template’s <body>, not its <head>.",
    ]);
    // In the head and in the body too is fine.
    expect(
      validateEmailTemplate(
        '<html><head><meta name="u" content="{{ .Email.UnsubscribeURL }}"></head><body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Post.Permalink }}">v</a></body></html>',
      ),
    ).toEqual({ errors: [], warnings: [] });
  });

  it("warns that a template with no <html> element is sent as written, and allows it (SPEC §9)", () => {
    expect(validateEmailTemplate(base)).toEqual({ errors: [], warnings: [NO_HTML_ELEMENT] });
    expect(validateEmailTemplate(doc(base))).toEqual({ errors: [], warnings: [] });
  });

  it("treats a pre-rename placeholder as an unknown variable, with no alias", () => {
    const v = validateEmailTemplate(
      '{{ post.body }}<a href="{{ email.unsubscribeUrl }}">u</a><a href="{{ .Email.ViewInBrowserURL }}">v</a>',
    );
    expect(v.errors.join(" ")).toMatch(/\{\{ \.Post\.Body \}\}/);
    expect(v.errors.join(" ")).toMatch(/\{\{ \.Email\.UnsubscribeURL \}\}/);
    expect(v.warnings.join(" ")).toMatch(/\{\{ post\.body \}\} is not a known variable/);
    expect(fillEmailTemplate("<p>{{ publication.name }}</p>", ctx)).toBe("<p></p>");
  });

  it("warns that a linked stylesheet is left out, whatever its rel's case or quoting", () => {
    const warning =
      'A <link rel="stylesheet"> is left out of the email: put its CSS in the template’s <style> block instead.';
    expect(
      validateEmailTemplate(doc(`<link rel="stylesheet" href="https://f.example/a.css">${base}`))
        .warnings,
    ).toEqual([warning]);
    expect(validateEmailTemplate(doc(`<LINK href=/a.css REL=Stylesheet>${base}`)).warnings).toEqual(
      [warning],
    );
    expect(validateEmailTemplate(doc(`<link rel="icon" href="/i.png">${base}`)).warnings).toEqual(
      [],
    );
  });

  it("warns on an <img> whose src is the bare logo URL, which is broken while no logo is set", () => {
    const warned = validateEmailTemplate(
      doc(`${base}<img alt="" src="{{ .Publication.LogoURL }}">`),
    );
    expect(warned.warnings).toEqual([
      "An <img> whose src is {{ .Publication.LogoURL }} shows as a broken image while no logo is set. Use {{ .Publication.Logo }}, which renders the image only when there is one.",
    ]);
    // The logo URL used elsewhere, and the logo token itself, are fine.
    expect(
      validateEmailTemplate(doc(`${base}<a href="{{ .Publication.LogoURL }}">logo</a>`)).warnings,
    ).toEqual([]);
    expect(validateEmailTemplate(doc(`${base}{{ .Publication.Logo }}`)).warnings).toEqual([]);
  });
});

describe("email-only regions ({{ if .IsEmail }} … {{ end }})", () => {
  const errorsOf = (tpl: string) => validateEmailTemplate(tpl).errors.join(" ");

  it("keeps the region's content between inert markers, filled like the rest", () => {
    const out = fillEmailTemplate(
      "<p>{{ .Post.Subject }}</p>{{ if .IsEmail }}<p>{{ .Publication.Address }}</p>{{end}}",
      ctx,
    );
    expect(out).toBe(`<p>Subject</p>${EMAIL_ONLY_OPEN}<p>1 Main St</p>${EMAIL_ONLY_CLOSE}`);
  });

  it("drops the whole region, markers included, for the public page", () => {
    const frozen = `<p>a</p>${EMAIL_ONLY_OPEN}<p>b</p>${EMAIL_ONLY_CLOSE}<p>c</p>${EMAIL_ONLY_OPEN}d${EMAIL_ONLY_CLOSE}`;
    expect(omitEmailOnly(frozen)).toBe("<p>a</p><p>c</p>");
    expect(omitEmailOnly("<p>no region</p>")).toBe("<p>no region</p>");
  });

  it("accepts a region, even one holding the only unsubscribe link, and doesn't read {{ end }} as a variable", () => {
    expect(
      validateEmailTemplate(
        doc(
          '{{ .Post.Body }}{{ if .IsEmail }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Email.ViewInBrowserURL }}">v</a>{{ end }}',
        ),
      ),
    ).toEqual({ errors: [], warnings: [] });
  });

  it("refuses an unclosed region, a stray {{ end }}, and a nested region", () => {
    expect(errorsOf(`${base}{{ if .IsEmail }}x`)).toMatch(/never closed/);
    expect(errorsOf(`${base}x{{ end }}`)).toMatch(/\{\{ end \}\} has no/);
    expect(errorsOf(`${base}{{ if .IsEmail }}a{{ if .IsEmail }}b{{ end }}{{ end }}`)).toMatch(
      /can’t contain another/,
    );
  });

  it("refuses the post body inside a region, since the archived post would be empty", () => {
    expect(
      errorsOf(
        '{{ if .IsEmail }}{{ .Post.Body }}{{ end }}<a href="{{ .Email.UnsubscribeURL }}">u</a>',
      ),
    ).toMatch(/\{\{ \.Post\.Body \}\} can’t be inside/);
  });

  it("refuses {{ else }}, names an empty {{ if }} cleanly, and warns on braces it doesn't fill", () => {
    expect(errorsOf(`${base}{{ if .IsEmail }}a{{ else }}b{{ end }}`)).toMatch(
      /\{\{ else \}\} isn’t supported/,
    );
    expect(errorsOf(`${base}{{ if }}a{{ end }}`)).toMatch(/^\{\{ if \}\} isn’t supported/);
    const trimmed = validateEmailTemplate(`${base}{{- if .IsEmail -}}a{{- end -}}`);
    expect(trimmed.warnings.join(" ")).toMatch(
      /\{\{- if \.IsEmail -\}\} isn’t something Kestrel fills/,
    );
  });

  it("refuses a condition it doesn't support, once, naming the ones it does, without a second error for its {{ end }}", () => {
    for (const cond of [
      ".Post.Subject",
      ".Email.SentTo",
      // Never empty, so a region on it would always be kept.
      ".Publication.BaseURL",
      "not .Publication.Logo",
      ".Nope",
    ]) {
      expect(validateEmailTemplate(`${base}{{ if ${cond} }}a{{ end }}`).errors, cond).toEqual([
        `{{ if ${cond} }} isn’t supported. The conditions are .IsEmail, .Publication.Name, .Publication.Tagline, .Publication.LogoURL, .Publication.Logo, .Publication.Address.`,
      ]);
    }
  });
});

describe("set-value regions ({{ if .Publication.Logo }} … {{ end }}, SPEC §9)", () => {
  const errorsOf = (tpl: string) => validateEmailTemplate(tpl).errors;
  const LOGO_LINK =
    '{{ if .Publication.Logo }}<a href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a>{{ end }}';

  it("takes every publication variable that can be empty as a condition, each one the render fills before the freeze", () => {
    expect([...SET_CONDITIONS]).toEqual(
      EMAIL_TEMPLATE_VARIABLES.filter(
        (v) => v.startsWith(".Publication.") && v !== ".Publication.BaseURL",
      ),
    );
    for (const cond of SET_CONDITIONS) {
      expect(validateEmailTemplate(doc(`${base}{{ if ${cond} }}a{{ end }}`)), cond).toEqual({
        errors: [],
        warnings: [],
      });
    }
  });

  it("keeps the region, its tags gone, when the value is set", () => {
    expect(fillEmailTemplate(`<p>a</p>${LOGO_LINK}<p>b</p>`, ctx)).toBe(
      `<p>a</p><a href="https://app.example/">${ctx[".Publication.Logo"]}</a><p>b</p>`,
    );
  });

  it("leaves the whole region out when the value is empty, and only that region", () => {
    const none = { ...ctx, ".Publication.Logo": "", ".Publication.Tagline": "" };
    expect(fillEmailTemplate(`<p>a</p>${LOGO_LINK}<p>b</p>`, none)).toBe("<p>a</p><p>b</p>");
    expect(
      fillEmailTemplate(
        "{{if .Publication.Tagline}}<i>{{ .Publication.Tagline }}</i>{{end}}{{ if .Publication.Name }}<b>{{ .Publication.Name }}</b>{{ end }}",
        none,
      ),
    ).toBe("<b>Ben &amp; &quot;Co&quot;</b>");
  });

  it("decides a region inside an email-only one, which stays between its markers either way", () => {
    const footer =
      "{{ if .IsEmail }}<p>u</p>{{ if .Publication.Address }}<p>{{ .Publication.Address }}</p>{{ end }}{{ end }}";
    expect(validateEmailTemplate(doc(base + footer))).toEqual({ errors: [], warnings: [] });
    expect(fillEmailTemplate(footer, ctx)).toBe(
      `${EMAIL_ONLY_OPEN}<p>u</p><p>1 Main St</p>${EMAIL_ONLY_CLOSE}`,
    );
    expect(fillEmailTemplate(footer, { ...ctx, ".Publication.Address": "" })).toBe(
      `${EMAIL_ONLY_OPEN}<p>u</p>${EMAIL_ONLY_CLOSE}`,
    );
  });

  it("refuses any other nesting, naming the two regions", () => {
    const nested =
      "A region can’t contain another, except a publication variable’s inside {{ if .IsEmail }}. Close the first with {{ end }}.";
    expect(
      errorsOf(
        `${base}{{ if .Publication.Name }}a{{ if .Publication.Tagline }}b{{ end }}{{ end }}`,
      ),
    ).toEqual([
      `{{ if .Publication.Tagline }} can’t be inside {{ if .Publication.Name }}. ${nested}`,
    ]);
    expect(
      errorsOf(`${base}{{ if .Publication.Name }}a{{ if .IsEmail }}b{{ end }}{{ end }}`),
    ).toEqual([`{{ if .IsEmail }} can’t be inside {{ if .Publication.Name }}. ${nested}`]);
    // One level only: a third region has no place even inside the allowed pair.
    expect(
      errorsOf(
        `${base}{{ if .IsEmail }}{{ if .Publication.Name }}{{ if .Publication.Logo }}x{{ end }}{{ end }}{{ end }}`,
      ),
    ).toEqual([`{{ if .Publication.Logo }} can’t be inside {{ if .Publication.Name }}. ${nested}`]);
  });

  it("refuses the post body or the unsubscribe link inside one, which an empty value would drop (I2)", () => {
    expect(
      errorsOf(
        '{{ if .Publication.Name }}{{ .Post.Body }}{{ end }}<a href="{{ .Email.UnsubscribeURL }}">u</a>',
      ),
    ).toEqual([
      "{{ .Post.Body }} can’t be inside {{ if .Publication.Name }}: an email sent while that value is empty would have no post.",
    ]);
    const unsub =
      "{{ .Email.UnsubscribeURL }} can’t be inside {{ if .Publication.Address }}: an email sent while that value is empty would have no unsubscribe link.";
    expect(
      errorsOf(
        '{{ .Post.Body }}{{ if .Publication.Address }}<a href="{{ .Email.UnsubscribeURL }}">u</a>{{ end }}',
      ),
    ).toEqual([unsub]);
    // Inside an email-only region too, and with a second link outside it.
    expect(
      errorsOf(
        '{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a>{{ if .IsEmail }}{{ if .Publication.Address }}<a href="{{ .Email.UnsubscribeURL }}">u</a>{{ end }}{{ end }}',
      ),
    ).toEqual([unsub]);
  });

  it("names the region left open", () => {
    expect(errorsOf(`${base}{{ if .Publication.Logo }}x`)).toEqual([
      "{{ if .Publication.Logo }} is never closed. Add {{ end }} after the part it wraps.",
    ]);
  });
});

describe("identityFieldsInUse", () => {
  it("counts a variable used only as a condition, the logo without its alt text's name (SPEC §9)", () => {
    expect(identityFieldsInUse("{{ if .Publication.Address }}x{{ end }}")).toEqual(["address"]);
    expect(identityFieldsInUse("{{ if .Publication.Tagline }}x{{ end }}")).toEqual(["tagline"]);
    expect(identityFieldsInUse("{{ if .Publication.LogoURL }}x{{ end }}")).toEqual(["logo_url"]);
    expect(identityFieldsInUse("{{ if .Publication.Logo }}x{{ end }}")).toEqual(["logo_url"]);
  });

  it("reads the logo token as rendering the logo and, as its alt text, the name", () => {
    expect(identityFieldsInUse("{{ .Publication.Logo }}")).toEqual(["logo_url", "name"]);
    expect(identityFieldsInUse(DEFAULT_EMAIL_TEMPLATE).sort()).toEqual([
      "address",
      "logo_url",
      "name",
      "tagline",
    ]);
  });
});

describe("inlineEmailCss", () => {
  it("inlines <style> onto elements, keeps @media, and preserves comments + the sentinel", async () => {
    const html =
      "<html><head><style>.x a{color:#111}@media (max-width:1px){.x{padding:0}}</style></head>" +
      `<body><div class="x"><!--kestrel:masthead--><a href="${UNSUB_SENTINEL}">u</a></div></body></html>`;
    const out = await inlineEmailCss(html);
    expect(out).toMatch(/<a[^>]*style="[^"]*color: #111/);
    expect(out).toContain("@media");
    expect(out).toContain("<!--kestrel:masthead-->");
    expect(out).toContain(UNSUB_SENTINEL);
  });
});

describe("inlineEmailCss and linked stylesheets", () => {
  it("leaves a linked stylesheet out rather than fetching it, local or remote", async () => {
    const html =
      '<html><head><link rel="stylesheet" href="https://fonts.example/a.css">' +
      '<link rel="stylesheet" href="/b.css"><style>p{color:#111}</style></head>' +
      "<body><p>x</p></body></html>";
    const out = await inlineEmailCss(html);
    expect(out).not.toContain("<link");
    expect(out).toMatch(/<p style="color: #111;?">x<\/p>/);
  });
});

describe("onceUntilRejected (the inliner's WASM init)", () => {
  it("runs a successful init once and shares it", async () => {
    let runs = 0;
    const ready = onceUntilRejected(async () => {
      runs += 1;
    });
    await Promise.all([ready(), ready()]);
    await ready();
    expect(runs).toBe(1);
  });

  it("retries after a rejected init instead of caching the failure", async () => {
    let runs = 0;
    const ready = onceUntilRejected(async () => {
      runs += 1;
      if (runs === 1) {
        throw new Error("transient load failure");
      }
    });
    await expect(ready()).rejects.toThrow("transient load failure");
    await expect(ready()).resolves.toBeUndefined();
    await ready();
    expect(runs).toBe(2);
  });
});
