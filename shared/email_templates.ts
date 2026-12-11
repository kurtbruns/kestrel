// The built-in email templates and the names a publication's template goes by (SPEC §9).
// A template is the whole email, a full HTML document, so each built-in is one: nothing is
// added around it at render but the hidden preview text (src/render/template.ts). The Worker
// renders and serves these, and specs in both runtimes read them, so they live here.

import { inlineStack, SANS_STACK, SERIF_STACK } from "./fonts";

/** A built-in template's name: what settings store while a publication follows it. */
export type BuiltInTemplateName = "signed" | "plain" | "bare";

/** The template in use: a built-in, followed by name so a release's change to it reaches
 *  the publication, or `custom`, the publisher's own HTML, which no release changes. */
export type EmailTemplateName = BuiltInTemplateName | "custom";

/** One built-in template, as the Template page's menu lists it. */
export interface BuiltInTemplate {
  name: BuiltInTemplateName;
  label: string;
  /** One line on what the email looks like, for the Template page's menu. */
  description: string;
  html: string;
}

/** What a custom template is called wherever a built-in's label would show. */
export const CUSTOM_TEMPLATE_LABEL = "Custom";

// The rules Signed and Plain share: the page, the centered column, and the post's type.
const PAGE_CSS = `    /* Name only fonts your readers already have, with a generic family (serif,
       sans-serif) last: mail clients ignore web fonts, and a sent email keeps its
       font names for good. */
    body {
      margin: 0;
      padding: 0;
    }
    /* The page behind the post. On the post's web page, whatever carries this class
       takes the reader pages' background. */
    .k-bg {
      background: #ffffff;
    }
    /* The space around the post: 24px a side at every width, set here and nowhere else, so
       a mail app that drops this style block still shows it. On the post's web page,
       whatever carries this class loses its top and bottom padding, since the page has
       its own bar above the post. */
    .k-outer {
      padding: 8px 24px 48px;
    }
    .column {
      width: 100%;
      max-width: 600px;
    }
    .email {
      padding: 24px 0 32px;
      font: 16px/1.6 ${SANS_STACK};
      color: #18181b;
      word-break: break-word;
    }
    .email h1,
    .email h2,
    .email h3 {
      font-family: ${SERIF_STACK};
      line-height: 1.2;
    }
    .email a {
      color: #3355cc;
    }
    .email blockquote {
      margin: 20px 0;
      padding: 0 0 0 16px;
      border-left: 3px solid #d4d4d8;
      color: #52525b;
    }
    .email .rule {
      border: 0;
      border-top: 1px solid #e4e4e7;
      margin: 28px 0;
    }`;

const SIGNOFF_CSS = `
    .signoff td {
      vertical-align: middle;
    }
    .signoff .logo {
      display: block;
      border-radius: 9px;
      margin-right: 14px;
    }
    .signoff .name {
      font: 600 17px/1.2 ${SERIF_STACK};
    }
    .signoff .name a {
      color: #18181b;
      text-decoration: none;
    }
    .signoff .tagline {
      font-size: 13px;
      color: #52525b;
      margin-top: 2px;
    }`;

const SIGNOFF_DARK_CSS = `
      .signoff .name {
        color: #ededed !important;
      }
      .signoff .name a {
        color: #ededed !important;
      }
      .signoff .tagline {
        color: #a1a1aa !important;
      }`;

// The logo and the name each link the publication's home page with a link of their own: one
// link around the table is dropped by Outlook and some other mail apps. The template
// language has no condition on the logo, so with none set its link is there and empty,
// which shows as nothing.
const SIGNOFF_HTML = `
        <table class="signoff" role="presentation" cellpadding="0" cellspacing="0">
          <tr>
            <td><a href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a></td>
            <td>
              <div class="name"><a href="{{ .Publication.BaseURL }}">{{ .Publication.Name }}</a></div>
              <div class="tagline">{{ .Publication.Tagline }}</div>
            </td>
          </tr>
        </table>
`;

/**
 * The comment that opens each built-in: which one it is, and that it stops updating once
 * edited (SPEC §9). It is the one place a client reading the HTML through the API
 * learns that, and it stays in an edited copy as the record of where that copy came from,
 * so it states the rule, which is true before an edit and after.
 */
function provenance(label: string): string {
  return `<!-- Kestrel's ${label} template. Updates automatically with Kestrel until you edit it. -->`;
}

/** Signed, or Plain without the sign-off: the same document either way. */
function columnTemplate(signed: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
  ${provenance(signed ? "Signed" : "Plain")}
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>{{ .Post.Subject }}</title>
  <style>
    /* Two tables hold the post in a centered column, which Outlook needs. */
${PAGE_CSS}${signed ? SIGNOFF_CSS : ""}
    .footer {${signed ? "\n      margin-top: 28px;" : ""}
      font-size: 12px;
      line-height: 1.7;
      color: #8a8a93;
    }
    .footer a {
      color: #8a8a93;
      text-decoration: underline;
    }
    .footer .address {
      margin-top: 6px;
    }
    @media (prefers-color-scheme: dark) {
      .k-bg {
        background: #18181b !important;
      }
      .email {
        color: #ededed !important;
      }
      .email a {
        color: #93c5fd !important;
      }
      .email blockquote {
        border-left-color: #52525b !important;
        color: #a1a1aa !important;
      }
      .email .rule {
        border-color: #2e2e33 !important;
      }${signed ? SIGNOFF_DARK_CSS : ""}
      .footer {
        color: #a1a1aa !important;
      }
      .footer a {
        color: #a1a1aa !important;
      }
    }
  </style>
</head>
<body class="k-bg">
  <table class="k-bg" role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td class="k-outer" align="center">
    <table class="k-bg column" role="presentation" width="600" cellpadding="0" cellspacing="0">
      <tr><td class="email">
        {{ .Post.Body }}

        <hr class="rule" />
${signed ? SIGNOFF_HTML : ""}
        <div class="footer">
          Powered by Kestrel{{ if .IsEmail }} ·
          <a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> ·
          <a href="{{ .Post.Permalink }}">View in browser</a>
          <div class="address">{{ .Publication.Address }}</div>{{ end }}
        </div>
      </td></tr>
    </table>
    </td></tr>
  </table>
</body>
</html>`;
}

const BARE = `<!doctype html>
<html lang="en">
<head>
  ${provenance("Bare bones")}
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>{{ .Post.Subject }}</title>
</head>
<body>
  {{ .Post.Body }}
  {{ if .IsEmail }}<p>
    <a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> ·
    <a href="{{ .Post.Permalink }}">View in browser</a><br>
    {{ .Publication.Address }}
  </p>{{ end }}
</body>
</html>`;

/** The built-ins, in the order a menu lists them. */
export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  {
    name: "signed",
    label: "Signed",
    description: "Your post, then your logo, name, and tagline as a sign-off.",
    html: columnTemplate(true),
  },
  {
    name: "plain",
    label: "Plain",
    description: "Your post and the footer links, with no sign-off.",
    html: columnTemplate(false),
  },
  {
    name: "bare",
    label: "Bare bones",
    description: "No styling at all: the mail app’s own fonts and colors.",
    html: BARE,
  },
];

/** The template a publication follows until it picks another. */
export const DEFAULT_TEMPLATE_NAME: BuiltInTemplateName = "signed";

export function isBuiltInTemplateName(v: unknown): v is BuiltInTemplateName {
  return BUILT_IN_TEMPLATES.some((t) => t.name === v);
}

export function isEmailTemplateName(v: unknown): v is EmailTemplateName {
  return v === "custom" || isBuiltInTemplateName(v);
}

/** A built-in's HTML by name. */
export function builtInTemplateHtml(name: BuiltInTemplateName): string {
  const found = BUILT_IN_TEMPLATES.find((t) => t.name === name);
  if (!found) {
    throw new Error(`no built-in template named ${name}`);
  }
  return found.html;
}

/** Text as the built-in match reads it: line endings as one kind, nothing at its ends. */
function settled(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/**
 * The built-in a template's text is, or undefined for the publisher's own (SPEC §9). The
 * text is a built-in when it reads the same apart from line endings and whitespace at its
 * ends: a template saved to a file and written back gains a final newline, or CRLF on
 * Windows, and that must not quietly stop a publication following its built-in. The editor
 * and the Worker both ask here, so they name a template the same way.
 */
export function builtInMatching(text: string): BuiltInTemplate | undefined {
  const wanted = settled(text);
  return BUILT_IN_TEMPLATES.find((t) => settled(t.html) === wanted);
}

/** What a template is called on the Template page and in its messages. */
export function templateLabel(name: EmailTemplateName): string {
  return BUILT_IN_TEMPLATES.find((t) => t.name === name)?.label ?? CUSTOM_TEMPLATE_LABEL;
}

const FRAME_FONT = inlineStack(SANS_STACK);

/**
 * A template saved before templates were whole documents, as the document it was sent as.
 * Those were fragments that every render put inside one fixed frame (a head, a centered
 * 664px column, its padding and base font), so writing that frame around the saved text
 * gives a template that sends the same email. The frame is spelled as it was, since a
 * publication's emails must not move with the upgrade; only the title, which the frame
 * filled itself, becomes the variable. Settings apply it on reading a stored fragment
 * (src/db/settings.ts).
 */
export function frameLegacyTemplate(fragment: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>{{ .Post.Subject }}</title>
<style>@media (prefers-color-scheme: dark) { .k-bg { background: #18181b !important; } }
@media (max-width:560px) { .k-pad { padding-left:12px !important; padding-right:12px !important; } }</style>
</head>
<body class="k-bg" style="margin:0;padding:0;background:#ffffff;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="k-bg" style="background:#ffffff;"><tr><td align="center" style="padding:8px 12px 48px;">
<table role="presentation" width="664" cellpadding="0" cellspacing="0" class="k-bg" style="max-width:664px;width:100%;background:#ffffff;">
<tr><td class="k-pad" style="padding:24px 32px 32px;font-family:${FRAME_FONT};font-size:16px;line-height:1.6;color:#18181b;word-break:break-word;">
${fragment}
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
