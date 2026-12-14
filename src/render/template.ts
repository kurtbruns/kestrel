/** What the render adds to a template, and what the post's page adds to the frozen email.
 *  The template is the whole email (SPEC §9), so the render adds only the hidden preview
 *  text, a doctype, charset and title where the template has none, and two inert anchor
 *  comments (`finishDocument`). The post's page fills those anchors with browser-only
 *  chrome, a bar above the email (`archiveBar`), which is invisible in every email and
 *  present only on the hosted page (I3). An email frozen before templates were whole
 *  documents carries the older masthead anchor instead, inside its column, and its page
 *  keeps the masthead there (`archiveMasthead`). */
import { inlineStack, SANS_STACK, SERIF_STACK } from "../../shared/fonts";
import { escapeHtml, escapeHtmlAttr } from "../lib/html";

// The per-recipient delivery sentinels (UNSUB_SENTINEL / SENTTO_SENTINEL) live with the
// token engine that freezes and fills them — see render/template_engine.ts.

/** Inert marker at the start of the body. Emails render it as nothing (an HTML comment);
 *  the archive route replaces it with `archiveBar`, so the bar is browser-only and the sent
 *  bytes carry none of it (I3, I5). */
export const ARCHIVE_BAR_ANCHOR = "<!--kestrel:bar-->";

/** The marker an email frozen before the bar carries at the top of its content column,
 *  which the archive route replaces with `archiveMasthead`. No new render writes it. */
export const ARCHIVE_MASTHEAD_ANCHOR = "<!--kestrel:masthead-->";

/** Inert marker in the <head>. Emails render it as nothing; the archive route
 *  replaces it with the hosted page's own styles (`ARCHIVE_BAR_HEAD` in lib/page.ts, or
 *  `ARCHIVE_POST_HEAD` for an email frozen with the masthead anchor),
 *  so they reach only the hosted page, never a sent email (I3). */
export const ARCHIVE_HEAD_ANCHOR = "<!--kestrel:head-->";

/** Inert markers around an email-only region, which the template marks with
 *  `{{ if .IsEmail }} … {{ end }}`. The frozen render keeps the region's content between
 *  them, so the sent email carries it (mail clients ignore the comments); the archive
 *  route removes each marked span with `omitEmailOnly`, so the public page leaves out
 *  inbox furniture (an unsubscribe link, the mailing address) and nothing else (I3). */
export const EMAIL_ONLY_OPEN = "<!--kestrel:email-->";
export const EMAIL_ONLY_CLOSE = "<!--/kestrel:email-->";

/** The frozen render as the public page shows it: every email-only region removed,
 *  markers included. A render without markers (a template with no region, or a send
 *  frozen before regions existed) comes back unchanged. */
export function omitEmailOnly(html: string): string {
  return html.replace(EMAIL_ONLY_REGION, "");
}

const EMAIL_ONLY_REGION = /<!--kestrel:email-->([\s\S]*?)<!--\/kestrel:email-->/g;

/** Elements with no closing tag, which a region may hold without closing. */
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/**
 * Whether every email-only region in a parsed (CSS-inlined) render is whole elements,
 * so `omitEmailOnly` leaves well-formed markup and removes nothing outside the region.
 * Validation checks the template's text, but the HTML parser can still rearrange it: a
 * region tag inside an attribute, a region opened in one element and closed in another,
 * or content a table pushes out ahead of itself (foster-parenting), which can carry the
 * post into a region. A region passes when its tags balance and no tag is cut in half:
 * the serializer escapes `<` and `>` in text, so a bare one left after removing whole
 * tags means a marker sat inside a tag.
 */
export function emailOnlyRegionsWhole(html: string): boolean {
  for (const m of html.matchAll(EMAIL_ONLY_REGION)) {
    const span = (m[1] ?? "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
    const open: string[] = [];
    for (const t of span.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b[^<>]*>/g)) {
      const name = (t[2] ?? "").toLowerCase();
      if (t[1]) {
        if (open.pop() !== name) {
          return false;
        }
      } else if (!VOID_ELEMENTS.has(name) && !t[0].endsWith("/>")) {
        open.push(name);
      }
    }
    if (open.length > 0 || /[<>]/.test(span.replace(/<\/?[a-zA-Z][\w-]*\b[^<>]*>/g, ""))) {
      return false;
    }
  }
  return true;
}

/** The serif for the masthead's publication name: the one the reader pages and the
 *  built-in template name (shared/fonts.ts), so the masthead, the frozen post beneath
 *  it, and the pages around it read as one publication. */
const HEADING_FONT = SERIF_STACK;

/**
 * The inbox preview text, hidden in the email's body. `mso-hide:all` is Outlook for Windows'
 * own hide rule, for its Word engine, and the space before `!important` is for it too: it is
 * reported to drop a declaration written without one.
 */
function preheaderHtml(preheader: string): string {
  return preheader
    ? `<span style="display:none !important;mso-hide:all;opacity:0;color:transparent;height:0;width:0;overflow:hidden;">${escapeHtml(
        preheader,
      )}</span>`
    : "";
}

export interface DocumentAdditions {
  subject: string;
  preheader: string;
}

/**
 * The filled, CSS-inlined template made into the email that is sent. The template is the
 * whole document, so this adds only what no template can carry or may leave out: a doctype,
 * charset and title when it has none, the hidden preview text at the start of the body, and
 * the two inert anchors the post's page fills. Nothing visible, and no viewport or
 * color-scheme declaration: a fixed-width email relies on having no viewport tag, and
 * declaring dark support for a template with no dark colors stops mail apps adapting it.
 *
 * It reads the inliner's output, not the template's text: the inliner parses as a browser
 * does and writes back one `<head>` and one `<body>`, whatever the template spelled.
 */
export function finishDocument(inlined: string, add: DocumentAdditions): string {
  const headOpen = /<head\b[^>]*>/i.exec(inlined);
  const headClose = headOpen ? inlined.indexOf("</head>", headOpen.index) : -1;
  const bodyOpen = headClose < 0 ? null : /<body\b[^>]*>/i.exec(inlined.slice(headClose));
  if (!headOpen || headClose < 0 || !bodyOpen) {
    // Not a document the inliner wrote. Send it whole inside one, so the preview text and
    // the page's anchors still have a place.
    return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(
      add.subject,
    )}</title>${ARCHIVE_HEAD_ANCHOR}</head><body>${ARCHIVE_BAR_ANCHOR}${preheaderHtml(
      add.preheader,
    )}${inlined}</body></html>`;
  }
  const headStart = headOpen.index + headOpen[0].length;
  const head = inlined.slice(headStart, headClose);
  const bodyStart = headClose + bodyOpen.index + bodyOpen[0].length;
  const charset = /<meta\b[^>]*\bcharset\b/i.test(head) ? "" : '<meta charset="utf-8">';
  const title = /<title[\s>]/i.test(head) ? "" : `<title>${escapeHtml(add.subject)}</title>`;
  const doctype = /^\s*<!doctype/i.test(inlined) ? "" : "<!doctype html>";
  return (
    doctype +
    inlined.slice(0, headStart) +
    charset +
    head +
    title +
    ARCHIVE_HEAD_ANCHOR +
    inlined.slice(headClose, bodyStart) +
    ARCHIVE_BAR_ANCHOR +
    preheaderHtml(add.preheader) +
    inlined.slice(bodyStart)
  );
}

/** The masthead's sans, spelled as every email already sent spells it (I3). */
const FONT = inlineStack(SANS_STACK);

/** Browser-only masthead for the hosted page of an email frozen with
 *  `ARCHIVE_MASTHEAD_ANCHOR`: the publication name (linked back to the post index) and the
 *  publish date, sitting above the frozen content inside its column. Never appears in an email — the archive route injects it in
 *  place of `ARCHIVE_MASTHEAD_ANCHOR`. Because it's browser-only (not email
 *  content), its colors are a plain stylesheet rule keyed off `.k-mast`, themed
 *  light/dark in `ARCHIVE_POST_HEAD` (lib/page.ts) — no inline color, so no
 *  `!important` to retheme it. Only layout/type stays inline here, where the font
 *  constants live and nothing needs a media query. */
export function archiveMasthead(opts: {
  name: string;
  dateLabel: string;
  /** Where the name leads: the home page, or the archive list (`leadsHome` says which). */
  homeUrl: string;
  leadsHome: boolean;
}): string {
  // The way back is the publication's name, or, with none, what it leads to, so the
  // arrow never points at nothing.
  const name = escapeHtml(opts.name || (opts.leadsHome ? "Home" : "Archive"));
  const date = escapeHtml(opts.dateLabel);
  const url = escapeHtmlAttr(opts.homeUrl);
  return (
    `<div class="k-mast" style="display:flex;justify-content:space-between;align-items:baseline;gap:16px;` +
    `font-family:${FONT};font-size:13px;line-height:1.5;padding-bottom:14px;margin-bottom:28px;">` +
    `<a href="${url}" style="text-decoration:none;font-weight:600;font-size:15px;font-family:${HEADING_FONT};"><span style="font-family:${FONT};font-weight:500;">&larr;</span>&nbsp;${name}</a>` +
    `<span style="white-space:nowrap;">${date}</span>` +
    `</div>`
  );
}

/** The bar above an email on its hosted page: the publication's name, leading back, and the
 *  date. It is the page's, not the email's, so it takes nothing from the template: its
 *  colors, position and height are all `ARCHIVE_BAR_HEAD`'s (lib/page.ts), and its contents
 *  sit on the measure the built-in templates' column has. */
export function archiveBar(opts: {
  name: string;
  dateLabel: string;
  /** Where the name leads: the home page, or the archive list (`leadsHome` says which). */
  homeUrl: string;
  leadsHome: boolean;
}): string {
  const name = escapeHtml(opts.name || (opts.leadsHome ? "Home" : "Archive"));
  return (
    `<div class="k-bar"><div class="k-bar-in">` +
    `<a class="k-bar-home" href="${escapeHtmlAttr(opts.homeUrl)}"><span class="k-bar-arrow">&larr;</span>&nbsp;${name}</a>` +
    `<span class="k-bar-date">${escapeHtml(opts.dateLabel)}</span>` +
    `</div></div>`
  );
}
