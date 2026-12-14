/**
 * The email template engine: a publisher-authored HTML document with a `<style>` block
 * and logic-less `{{ .Variables }}`, filled and CSS-inlined at render time (SPEC §9). One
 * construct goes beyond a placeholder, a region, `{{ if <condition> }} … {{ end }}`, of two
 * kinds: `{{ if .IsEmail }}` marks it email-only, which the render keeps between inert
 * markers and the archive page omits; `{{ if .Publication.Logo }}`, or another publication
 * variable, keeps it only while that value is set, decided at the render, so the frozen
 * email and its page agree (shared/template_regions.ts reads both).
 *
 * One token registry (`TOKENS`) is the single source of truth for every variable — the
 * pass that fills it (`render` vs `delivery`) and how its value is escaped. Two resolvers
 * read that registry, so "which token resolves when, and how" lives in exactly one place:
 *  - `fillEmailTemplate` — the RENDER pass. Substitutes `{{ }}` render-phase tokens from
 *    a fixed context (logic-less: a token is only ever replaced by a value, so nothing
 *    executes) and freezes each delivery-phase token to an internal sentinel.
 *  - `fillDeliveryTokens` — the DELIVERY pass. Fills those frozen sentinels per recipient
 *    (send/test) or with generic/empty values (archive/preview): the same registry, a
 *    later phase, instead of a separate side-channel.
 *  - `validateEmailTemplate` reports errors (which the route rejects) and warnings —
 *    above all, every email MUST keep an unsubscribe link, so a template without one
 *    is an error (§7/§10, I2).
 *  - `inlineEmailCss` inlines the `<style>` rules onto elements, because mail clients
 *    strip/ignore `<style>` (Outlook especially); `@media` rules can't be inlined and
 *    are kept in a `<style>` block. Backed by css-inline (WASM), initialized once.
 *
 * The built-in templates (shared/email_templates.ts) ship so a fresh install sends a
 * sensible post out of the box; `resolveTemplate` picks the one in use.
 */

import { initWasm, inline } from "@css-inline/css-inline-wasm";
import wasmModule from "@css-inline/css-inline-wasm/index_bg.wasm";
import { builtInTemplateHtml, DEFAULT_TEMPLATE_NAME } from "../../shared/email_templates";
import { senderName } from "../../shared/publication";
import type { IdentityField } from "../../shared/settings";
import {
  IS_EMAIL,
  REGION_TAG,
  regionKind,
  resolveRegions,
  SET_CONDITIONS,
  type SetCondition,
  templateConditions,
} from "../../shared/template_regions";
import type { AppSettings } from "../db/settings";
import { publicationLogoUrl } from "../db/settings";
import type { Config } from "../env";
import { escapeHtmlAttr } from "../lib/html";
import { EMAIL_ONLY_CLOSE, EMAIL_ONLY_OPEN } from "./template";

// --- the token registry -----------------------------------------------------------
// One place declares every {{ variable }} a template may use: which pass fills it and
// how its value is escaped. The two resolvers below both read this, so nothing else
// needs to know "which token resolves when, and how it's escaped."

/** How a value is escaped into the HTML surface. `raw` inserts it verbatim — for the
 *  already-sanitized body HTML, the logo markup (built with its own escaping), and for
 *  the app-generated unsubscribe URL (kept raw to
 *  preserve the pre-unification wire bytes; see that token). `attr` HTML-escapes it so a
 *  stray `<`, `"`, or `&` can't break markup. The plain-text surface never escapes. */
type Escaping = "raw" | "attr";

/** One variable's contract. `phase` is when it's filled:
 *  - `render`: at freeze time, from values known then (post / publication / view-in-
 *    browser); `fillEmailTemplate` writes these into the frozen bytes.
 *  - `delivery`: per recipient, after freezing. The frozen bytes hold an internal
 *    `sentinel`; the send fills it with the recipient's value, and the recipient-agnostic
 *    archive/preview surfaces fill it with a generic/empty one. Keeping these OUT of the
 *    frozen render is what upholds I3 (recipient-agnostic bytes) and I4 (delivery is a
 *    pure function of frozen bytes + recipient). A delivery token's `sentinel` is an
 *    internal placeholder an author can't type in a `{{ }}` token, so authored body
 *    content can never collide with it. */
type TokenSpec =
  | { phase: "render"; escaping: Escaping }
  | { phase: "delivery"; escaping: Escaping; sentinel: string };

/** Internal delivery sentinels. Not `{{ }}` (an author can't produce them) and escape-
 *  inert, so they survive `fillEmailTemplate`'s escaping and CSS inlining untouched,
 *  frozen into the render verbatim until the delivery pass fills them.
 *
 *  They carry no `{{ }}` meaning for any provider either: the fake fills them in
 *  app before the wire, and the SES adapter turns each into a tag of its own inline template
 *  (providers/ses_template.ts), whose value this module's delivery pass computes, so the
 *  only constraints a sentinel must meet are the two above. */
export const UNSUB_SENTINEL = "%%UNSUBSCRIBE_URL%%";
export const SENTTO_SENTINEL = "%%SENT_TO%%";

/** THE token registry — the one place each variable's phase + escaping is declared.
 *  Order is cosmetic (it drives `EMAIL_TEMPLATE_VARIABLES`); resolution is keyed. */
const TOKENS = {
  ".Post.Body": { phase: "render", escaping: "raw" },
  ".Post.Subject": { phase: "render", escaping: "attr" },
  // The post's page, by its unlisted link (SPEC §5): named as Hugo names a page's address.
  ".Post.Permalink": { phase: "render", escaping: "attr" },
  ".Publication.Name": { phase: "render", escaping: "attr" },
  ".Publication.Tagline": { phase: "render", escaping: "attr" },
  ".Publication.LogoURL": { phase: "render", escaping: "attr" },
  // The whole logo `<img>`, or nothing when no logo is set (shared/email_logo.ts builds
  // it, escaping its attributes), so a template never ships `<img src="">`.
  ".Publication.Logo": { phase: "render", escaping: "raw" },
  ".Publication.Address": { phase: "render", escaping: "attr" },
  // The publication's public address, its home page: Hugo's `.Site.BaseURL`.
  ".Publication.BaseURL": { phase: "render", escaping: "attr" },
  // The same link as `.Post.Permalink`, under the name templates saved before it use.
  ".Email.ViewInBrowserURL": { phase: "render", escaping: "attr" },
  // Delivery-phase (per recipient). Unsubscribe stays `raw` so the delivered bytes are
  // byte-for-byte the pre-unification output (I5); the URL is app-generated (origin +
  // token), not user content, so raw is safe. Routing it through `attr` would &-escape a
  // multi-param URL — a deliberate, separately-tracked change. The sent-to address is
  // `attr`: it lands in markup, so it's attribute-safe-escaped.
  ".Email.UnsubscribeURL": { phase: "delivery", escaping: "raw", sentinel: UNSUB_SENTINEL },
  ".Email.SentTo": { phase: "delivery", escaping: "attr", sentinel: SENTTO_SENTINEL },
} as const satisfies Record<string, TokenSpec>;

type TokenKey = keyof typeof TOKENS;
type RenderKey = {
  [K in TokenKey]: (typeof TOKENS)[K]["phase"] extends "render" ? K : never;
}[TokenKey];
type DeliveryKey = {
  [K in TokenKey]: (typeof TOKENS)[K]["phase"] extends "delivery" ? K : never;
}[TokenKey];

/** The variables a template may reference (the registry keys). */
export const EMAIL_TEMPLATE_VARIABLES = Object.keys(TOKENS) as TokenKey[];

const KNOWN_VARS = new Set<string>(EMAIL_TEMPLATE_VARIABLES);

/** Values the RENDER pass binds — render-phase tokens only. Delivery-phase tokens carry
 *  no value here; `fillEmailTemplate` freezes them to their sentinels for the later pass. */
export type RenderContext = Record<RenderKey, string>;

/** Per-recipient values the DELIVERY pass binds — the delivery-phase tokens, by key. */
export type DeliveryContext = Record<DeliveryKey, string>;

/** The delivery-phase tokens, precomputed from the registry (drives `fillDeliveryTokens`). */
const DELIVERY_TOKENS: { key: DeliveryKey; escaping: Escaping; sentinel: string }[] =
  Object.entries(TOKENS).flatMap(([key, spec]) =>
    spec.phase === "delivery"
      ? [{ key: key as DeliveryKey, escaping: spec.escaping, sentinel: spec.sentinel }]
      : [],
  );

/** The delivery-phase tokens and the sentinel each is frozen to, for a transport that fills
 *  them itself from per-recipient data (SES's bulk send), with values from
 *  `fillDeliveryTokens`, so the escaping stays this registry's. */
export function deliverySentinels(): readonly { key: DeliveryKey; sentinel: string }[] {
  return DELIVERY_TOKENS.map(({ key, sentinel }) => ({ key, sentinel }));
}

const TOKEN = /\{\{\s*([\w.]+)\s*\}\}/g;

// A set-value condition reads its value from the render context, so each is a render-phase
// token: a delivery-phase one has no value until a recipient does, after the freeze (I3).
SET_CONDITIONS satisfies readonly RenderKey[];

/** RENDER pass. Resolve the regions, then substitute `{{ token }}` for each render-phase
 *  token (escaped per the registry; `.Post.Body` raw) and freeze each delivery-phase
 *  token to its sentinel, so the per-recipient pass can fill it later. Nothing executes:
 *  a token is only ever replaced by a value, an email-only region is kept whole between
 *  its markers, and a set-value region is kept or left out by whether its variable's
 *  value in `ctx` is empty, so the frozen bytes already hold the outcome. An unknown
 *  token renders empty (validation warns). */
export function fillEmailTemplate(html: string, ctx: RenderContext): string {
  const resolved = resolveRegions(html, (variable) => ctx[variable] !== "", {
    open: EMAIL_ONLY_OPEN,
    close: EMAIL_ONLY_CLOSE,
  });
  return resolved.replace(TOKEN, (_m, key: string) => {
    const spec = (TOKENS as Record<string, TokenSpec>)[key];
    if (!spec) {
      return "";
    }
    if (spec.phase === "delivery") {
      return spec.sentinel;
    }
    const value = (ctx as Record<string, string | undefined>)[key];
    if (value === undefined) {
      return "";
    }
    return spec.escaping === "raw" ? value : escapeHtmlAttr(value);
  });
}

/** DELIVERY pass. Fill the frozen render's delivery-phase sentinels for one surface —
 *  the per-recipient send/test, or a recipient-agnostic archive/preview (generic
 *  unsubscribe URL, empty sent-to). `surface` selects escaping: the HTML surface escapes
 *  per the token's rule (unsubscribe URL raw, sent-to attribute-safe); the plain-text
 *  surface inserts every value raw (no markup to protect). A pure function of (frozen
 *  bytes, context) and byte-for-byte a direct sentinel replacement — so a retry re-mails
 *  no one (I4). */
export function fillDeliveryTokens(
  input: string,
  ctx: DeliveryContext,
  surface: "html" | "text",
): string {
  let out = input;
  for (const t of DELIVERY_TOKENS) {
    const value = ctx[t.key];
    const filled = surface === "html" && t.escaping === "attr" ? escapeHtmlAttr(value) : value;
    out = out.split(t.sentinel).join(filled);
  }
  return out;
}

/** Every `{{ token }}` name a template references, known or not. */
export function templateTokens(html: string): Set<string> {
  const tokens = new Set<string>();
  for (const m of html.replace(REGION_TAG, "").matchAll(TOKEN)) {
    if (m[1]) {
      tokens.add(m[1]);
    }
  }
  return tokens;
}

export type { IdentityField };

const IDENTITY_TOKENS: ReadonlyArray<[token: SetCondition, fields: IdentityField[]]> = [
  [".Publication.Name", ["name"]],
  [".Publication.Tagline", ["tagline"]],
  [".Publication.LogoURL", ["logo_url"]],
  // The logo image carries the name as its alt text.
  [".Publication.Logo", ["logo_url", "name"]],
  [".Publication.Address", ["address"]],
];

/**
 * The identity fields `template` renders. The identity reaches the frozen bytes only
 * through the `.Publication.*` tokens, printed or tested as a region's condition, so a
 * field the template does not reference is not an input to the email: changing it alters
 * no scheduled send, and the re-make guard (SPEC §9) leaves it alone. A variable used only
 * as a condition counts, since setting or clearing it adds or removes the region. The
 * built-in template renders all four.
 */
export function identityFieldsInUse(template: string): IdentityField[] {
  const tokens = templateTokens(template);
  const conditions = templateConditions(template);
  const fields = IDENTITY_TOKENS.flatMap(([token, printed]) => [
    ...(tokens.has(token) ? printed : []),
    // As a condition the logo is only there or not, which its alt text never decides.
    ...(conditions.has(token) ? printed.filter((f) => token !== LOGO || f !== "name") : []),
  ]);
  return [...new Set(fields)];
}

const LOGO: SetCondition = ".Publication.Logo";

/**
 * Whether an email made from `template` prints the mailing address when one is set: the
 * address placeholder stands outside every region these values leave out. Narrower than
 * `identityFieldsInUse`, which also counts an address the template only tests: what the
 * text part's footer, the save's warning, and Settings ask is whether a reader sees the
 * address in the HTML part (SPEC §9).
 */
export function printsAddress(
  template: string,
  values: Pick<EmailBranding, "name" | "tagline" | "logoUrl">,
): boolean {
  const set: Record<SetCondition, boolean> = {
    ".Publication.Name": values.name !== "",
    ".Publication.Tagline": values.tagline !== "",
    ".Publication.LogoURL": values.logoUrl !== "",
    ".Publication.Logo": values.logoUrl !== "",
    ".Publication.Address": true,
  };
  return templateTokens(resolveRegions(template, (variable) => set[variable])).has(
    ".Publication.Address",
  );
}

/**
 * Whether a settings save changes what an email would go out as: the template's text, an
 * identity field the template renders (`identityFieldsInUse`, taken from `next`, the
 * template the save leaves in place), or the sender's display name, which the publication
 * name reaches every email as whether or not the template prints it (SPEC §9). Compared on
 * the resolved branding, not the stored strings, so saving the built-in default's text over
 * a blank template is no change, and a rename under a name written into the deploy-time
 * From address reaches no email the template doesn't print it in.
 */
export function brandingDiffers(current: EmailBranding, next: EmailBranding): boolean {
  if (current.template !== next.template || current.senderName !== next.senderName) {
    return true;
  }
  return identityFieldsInUse(next.template).some(
    (field) => current[BRANDING_KEY[field]] !== next[BRANDING_KEY[field]],
  );
}

// Where each identity field, named as the settings surface names it, sits in the branding.
const BRANDING_KEY: Record<IdentityField, keyof EmailBranding> = {
  name: "name",
  tagline: "tagline",
  logo_url: "logoUrl",
  address: "address",
};

export interface TemplateValidation {
  errors: string[];
  warnings: string[];
}

/** An `<img>` whose `src` is the bare logo URL: empty, so broken, while no logo is set. */
const LOGO_URL_AS_IMG_SRC = /<img\b[^>]*\bsrc\s*=\s*["']?\s*\{\{\s*\.Publication\.LogoURL\s*\}\}/i;

/** A `<link>` naming a stylesheet, which the inliner leaves out (`inlineEmailCss`). */
const LINKED_STYLESHEET = /<link\b[^>]*\brel\s*=\s*["']?\s*stylesheet\b/i;

/** A document's `<head>`, opening tag to closing tag. */
const DOCUMENT_HEAD = /<head\b[^>]*>[\s\S]*?<\/head\s*>/i;

/** A `<head>` opened and never closed: a parser then reads the rest of the template as the
 *  head, so nothing after it is shown, the post and the unsubscribe link included. */
const HEAD_NEVER_CLOSED = /<head[\s>](?![\s\S]*<\/head\s*>)/i;

/** A template's own `<html>` element: what makes it read as a whole document. */
const HTML_ELEMENT = /<html[\s>]/i;

/** The warning for a template with no `<html>` element. It is still the whole email: nothing
 *  is put around it, so a pasted snippet of a layout goes out with no page of its own. */
export const NO_HTML_ELEMENT =
  "This template has no <html> element. It is sent as written, with no column, padding, or font around it. Start from a built-in template if you want those.";

/** `{{ .Post.Body }}` and the unsubscribe link, looked for inside a region. */
const POST_BODY = /\{\{\s*\.Post\.Body\s*\}\}/;
const UNSUBSCRIBE_URL = /\{\{\s*\.Email\.UnsubscribeURL\s*\}\}/;

/** The conditions a region may take, as the error for any other names them. */
const CONDITIONS = [IS_EMAIL, ...SET_CONDITIONS].join(", ");

/** What is wrong with a template's regions: a condition that isn't supported, a region
 *  inside another (but a set-value region may sit in an email-only one, as a mailing
 *  address in the footer does), an `{{ end }}` with nothing to close, a region never
 *  closed, the post body inside an email-only region (the public page would have no post),
 *  or the post body or the unsubscribe link inside a set-value region (an email sent while
 *  the value is empty would have none, I2). An unsupported condition still opens a region,
 *  so its own `{{ end }}` isn't reported too. */
function regionErrors(html: string): string[] {
  const errors: string[] = [];
  const open: { tag: string; kind: ReturnType<typeof regionKind>; from: number }[] = [];
  for (const m of html.matchAll(REGION_TAG)) {
    const cond = m[1];
    if (cond === undefined) {
      const closed = open.pop();
      if (!closed) {
        errors.push("{{ end }} has no {{ if … }} to close.");
        continue;
      }
      const inside = html.slice(closed.from, m.index);
      if (closed.kind === "email" && POST_BODY.test(inside)) {
        errors.push(
          "{{ .Post.Body }} can’t be inside {{ if .IsEmail }}: the archived post would have no content.",
        );
      }
      if (closed.kind === "set" && POST_BODY.test(inside)) {
        errors.push(
          `{{ .Post.Body }} can’t be inside ${closed.tag}: an email sent while that value is empty would have no post.`,
        );
      }
      if (closed.kind === "set" && UNSUBSCRIBE_URL.test(inside)) {
        errors.push(
          `{{ .Email.UnsubscribeURL }} can’t be inside ${closed.tag}: an email sent while that value is empty would have no unsubscribe link.`,
        );
      }
      continue;
    }
    const tag = cond ? `{{ if ${cond} }}` : "{{ if }}";
    const kind = regionKind(cond);
    if (kind === "other") {
      errors.push(`${tag} isn’t supported. The conditions are ${CONDITIONS}.`);
    }
    const outer = open.at(-1);
    if (outer && !(open.length === 1 && outer.kind === "email" && kind === "set")) {
      errors.push(
        `${tag} can’t be inside ${outer.tag}. A region can’t contain another, except a publication variable’s inside {{ if .IsEmail }}. Close the first with {{ end }}.`,
      );
    }
    open.push({ tag, kind, from: m.index + m[0].length });
  }
  for (const unclosed of open) {
    errors.push(`${unclosed.tag} is never closed. Add {{ end }} after the part it wraps.`);
  }
  if (/\{\{\s*else\s*\}\}/.test(html)) {
    errors.push(
      "{{ else }} isn’t supported. A region is kept or left out; there is no alternative.",
    );
  }
  return errors;
}

/** Check a template for the variables an email can't do without (errors) and for
 *  likely mistakes (warnings). Errors block the send; warnings are surfaced but
 *  allowed. The unsubscribe error is load-bearing: no email may ship without a way
 *  to leave (I2, §10). */
export function validateEmailTemplate(html: string): TemplateValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const tokens = templateTokens(html);
  // What a reader can see: the document without its <head>. A required variable that sits
  // only in the head (a <title>, a <meta>) is in the template and in no email.
  const shown = templateTokens(html.replace(DOCUMENT_HEAD, ""));

  errors.push(...regionErrors(html));
  if (HEAD_NEVER_CLOSED.test(html)) {
    errors.push(
      "The template’s <head> is never closed, so a mail app would show nothing after it. Add </head> before <body>.",
    );
  }
  if (!tokens.has(".Post.Body")) {
    errors.push("Every email must include {{ .Post.Body }} to render the content of the post.");
  } else if (!shown.has(".Post.Body")) {
    errors.push("{{ .Post.Body }} must be in the template’s <body>, not its <head>.");
  }
  if (!tokens.has(".Email.UnsubscribeURL")) {
    errors.push(
      "Every email must carry an unsubscribe link. Add {{ .Email.UnsubscribeURL }} to the template.",
    );
  } else if (!shown.has(".Email.UnsubscribeURL")) {
    errors.push(
      "The unsubscribe link must be in the template’s <body>, not its <head>. Move {{ .Email.UnsubscribeURL }} there.",
    );
  }
  if (!tokens.has(".Post.Permalink") && !tokens.has(".Email.ViewInBrowserURL")) {
    warnings.push("Add {{ .Post.Permalink }} so readers can open the post in a browser.");
  }
  if (!HTML_ELEMENT.test(html)) {
    warnings.push(NO_HTML_ELEMENT);
  }
  for (const t of tokens) {
    if (!KNOWN_VARS.has(t)) {
      warnings.push(`{{ ${t} }} is not a known variable and will render empty.`);
    }
  }
  // Anything else in braces (Hugo's `{{- -}}` trim, a function call) is neither a
  // placeholder nor a region tag, so it would ship as written.
  for (const m of html
    .replace(REGION_TAG, "")
    .replace(TOKEN, "")
    .matchAll(/\{\{[^}]*\}\}/g)) {
    if (!/^\{\{\s*else\s*\}\}$/.test(m[0])) {
      warnings.push(`${m[0]} isn’t something Kestrel fills, so it will show as written.`);
    }
  }
  if (LOGO_URL_AS_IMG_SRC.test(html)) {
    warnings.push(
      "An <img> whose src is {{ .Publication.LogoURL }} shows as a broken image while no logo is set. Use {{ .Publication.Logo }}, which renders the image only when there is one.",
    );
  }
  if (LINKED_STYLESHEET.test(html)) {
    warnings.push(
      'A <link rel="stylesheet"> is left out of the email: put its CSS in the template’s <style> block instead.',
    );
  }
  if (/<script[\s/>]/i.test(html)) {
    warnings.push("A <script> tag won’t run in email and may get the message filtered.");
  }
  return { errors, warnings };
}

// --- CSS inlining (css-inline, WASM) ---------------------------------------------

/**
 * Run `init` once and share its promise, but forget a rejection so the next call tries
 * again. A cached rejection would outlive its cause: one transient failure to load the
 * inliner would fail every render (preview, test, and send) until the isolate recycled.
 */
export function onceUntilRejected(init: () => Promise<void>): () => Promise<void> {
  let ready: Promise<void> | null = null;
  return () => {
    if (!ready) {
      ready = init().catch((err: unknown) => {
        ready = null;
        throw err;
      });
    }
    return ready;
  };
}

// initWasm is async (it instantiates the module), so it runs once per isolate, or again
// after a failure, and callers just await inlineEmailCss. Its bindings take the module
// wrapped in `{ module_or_path }` and warn on a bare one, but the package's declaration
// still names only the bare form, hence the cast.
const inlinerReady = onceUntilRejected(() =>
  initWasm({ module_or_path: wasmModule } as unknown as Parameters<typeof initWasm>[0]),
);

/** Inline the `<style>` rules onto elements and keep un-inlinable `@media` rules in a
 *  `<style>` block. Deterministic: same input → same output (holds I5). A linked
 *  stylesheet is left out, never fetched: the WASM build can't load one and throws, which
 *  would fail every render of the template, and a render that read a remote file could
 *  differ between preview and send. Validation warns about it (`validateEmailTemplate`). */
export async function inlineEmailCss(html: string): Promise<string> {
  await inlinerReady();
  return inline(html, { keepAtRules: true, loadRemoteStylesheets: false });
}

// --- branding resolution ---------------------------------------------------------

/** Everything a freeze takes from settings and deploy config to make an email: the
 *  template, the publication identity a template may show inside it, and the display
 *  name it goes out under, which is frozen beside the render (SPEC §9). */
export interface EmailBranding {
  template: string;
  name: string;
  tagline: string;
  logoUrl: string;
  address: string;
  /** The `From:` display name the sender rule gives (`senderName`): "" sends with none. */
  senderName: string;
}

/** The template in use: the built-in a publication follows, as this release ships it, or
 *  its custom template's text (SPEC §9). */
export function resolveTemplate(settings: Pick<AppSettings, "emailTemplate">): string {
  const t = settings.emailTemplate;
  return t.inUse === "custom" ? t.custom : builtInTemplateHtml(t.inUse);
}

/** Resolve the branding the email carries from stored settings + deploy config. A blank
 *  name is no name, inside the email and on the `From:` alike, never a made-up one
 *  (SPEC §9). */
export function resolveBranding(settings: AppSettings, config: Config): EmailBranding {
  const p = settings.publication;
  return {
    template: resolveTemplate(settings),
    name: p.name,
    tagline: p.tagline,
    logoUrl: publicationLogoUrl(config.mediaPublicBase, p.logo),
    address: p.address,
    senderName: senderName(p.name, config.fromAddress),
  };
}

/** Neutral branding (the default template, empty identity) — for tests and the dev
 *  seed, which don't need real settings to exercise the render path. */
export function defaultBranding(): EmailBranding {
  return {
    template: DEFAULT_EMAIL_TEMPLATE,
    name: "",
    tagline: "",
    logoUrl: "",
    address: "",
    senderName: "",
  };
}

/** The built-in template a publication follows by default, and the one a render falls back
 *  to when the template in use can't be sent. */
export const DEFAULT_EMAIL_TEMPLATE = builtInTemplateHtml(DEFAULT_TEMPLATE_NAME);
