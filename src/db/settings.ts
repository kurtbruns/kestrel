/**
 * App-level runtime settings: a singleton row holding a JSON blob (SPEC §9).
 *
 * This is the ONLY mutable, in-app configuration. It holds runtime preferences
 * the operator sets from the editor — never secrets or deploy-time infrastructure
 * (the provider, credentials, Access, origins), which live in env/secrets and are
 * documented in the setup guide (docs/reference/configuration.md). Keeping that line bright is a safety property: a
 * compromised admin session can read/write settings but can never reach a secret.
 *
 * The typed shape lives here (not in the schema) so adding a preference is a code
 * change, not a migration. Reads always merge the stored blob onto DEFAULTS, so a
 * field added here is safely absent-then-defaulted on existing rows.
 *
 * The blob keeps its own camelCase keys while the wire is snake_case (docs/API.md): the
 * route builds the view by an explicit mapping, and `applyPatch` maps a wire patch onto
 * the blob, so the stored form never changes with the API's names and a release rolled
 * back still reads every row it wrote.
 */

import { isValidEmail, normalizeEmail } from "../../shared/email";
import {
  BUILT_IN_TEMPLATES,
  builtInMatching,
  DEFAULT_TEMPLATE_NAME,
  type EmailTemplateName,
  frameLegacyTemplate,
  isBuiltInTemplateName,
  isEmailTemplateName,
} from "../../shared/email_templates";
import {
  type ConfirmationEmailCopy,
  MAX_NOTIFY_ADDRESSES,
  type NotificationPrefs,
  type SettingsPatchBody,
} from "../../shared/settings";
import { resolveTimeZone, timeZoneNameRefusal } from "../../shared/time_zone";
import {
  MAX_WEB_ADDRESS,
  parseWebAddress,
  parseWebsite,
  webAddress,
} from "../../shared/web_address";
import { HttpError } from "../lib/errors";
import { log } from "../lib/log";

/**
 * The publication's identity. It themes the reader surface and the admin, and rides
 * *inside* the email as its masthead/branding (the post template and the confirmation
 * email) — but it is never the email's authenticated *sender* (that is the `From:`
 * header, deploy-time), and never a frozen record (I3). The logo *bytes* live in R2,
 * served by the public media route: each upload under a key of its own (`newLogoKey`),
 * never overwritten or deleted, since a sent email and its archive page keep pointing at
 * it (I3). Here we keep only the version (the upload's timestamp), the key, and the
 * content type. A blank `name` falls back to the `From:` display name at render time.
 */
export interface PublicationLogo {
  version: number;
  contentType: string;
  /** Where the bytes are. Absent on a logo uploaded before each upload had its own key,
   *  whose bytes are at `BRANDING_LOGO_KEY`. */
  key?: string;
}
export interface PublicationSettings {
  name: string;
  tagline: string;
  /** The publication's own website, an `http` or `https` address the reader pages link
   *  ("" = none). Never part of an email, so changing it re-makes nothing. */
  website: string;
  /** Postal mailing address, optional; printed where the template puts `{{ .Publication.Address }}` ("" = none). */
  address: string;
  logo: PublicationLogo | null;
}

/**
 * The confirmation email's copy: the shape lives in shared/ (the settings surface reflects
 * it), the rules here. Kestrel owns the layout, inserts the confirm link, and derives BOTH
 * the HTML and plain-text bodies from these words, so editing copy can never remove the
 * link that records consent (I1). A blank required field resolves to the built-in default
 * at send time (see `resolveConfirmationEmail`), so the email is never wordless; the
 * reassurance line may be blank, which simply drops it. Transactional, so it does not use
 * the post `emailTemplate` and carries no unsubscribe link. There is no layout choice: the
 * email always leads with the publication masthead, which degrades to nothing when no
 * identity is set.
 */
export type { ConfirmationEmailCopy };

/** The confirmation copy as the blob stores it: the wire's words under the blob's keys. */
export interface StoredConfirmationEmail {
  subject: string;
  body: string;
  buttonLabel: string;
  reassurance: string;
}

/** The home page's one choice (SPEC §5): whether it lists the latest posts, or is the
 *  subscribe form alone. Never part of an email, so changing it re-makes nothing. */
export interface HomeSettings {
  showPosts: boolean;
}

/**
 * Where a reader is sent in place of Kestrel's own page (SPEC §7): after their signup is
 * accepted and after they confirm, each a web address as `parseWebAddress` spells it, or null
 * to keep Kestrel's page for that step.
 */
export interface StoredSubscribe {
  afterSubscribeUrl: string | null;
  afterConfirmUrl: string | null;
}

/** Editable, non-secret preferences. Extend here (not the schema) to add one. */
/**
 * The email template as settings hold it (SPEC §9). There is one: a built-in, held by name
 * and never as text, so a release's change to it reaches every publication following it, or
 * the publisher's own text in `custom`, which is "" while a built-in is in use.
 */
export interface StoredEmailTemplate {
  inUse: EmailTemplateName;
  custom: string;
}

export interface AppSettings {
  /** Default recipients pre-filled into the Send-test flow. */
  testRecipients: string[];
  /** Publication identity for the reader surface + admin. */
  publication: PublicationSettings;
  /** The email template every post is sent as (SPEC §9). */
  emailTemplate: StoredEmailTemplate;
  /** Editable wording of the double opt-in confirmation email (SPEC §7). */
  confirmationEmail: StoredConfirmationEmail;
  /**
   * Where notifications about the publisher's sends go (SPEC §8): addresses, which are a
   * preference because they hold no secret. The channel that carries them, and its
   * sender, are deploy config (SPEC §9).
   */
  notifications: NotificationPrefs;
  /** What the home page shows (SPEC §5). */
  home: HomeSettings;
  /** The publisher's own pages a reader lands on after subscribing and after confirming. */
  subscribe: StoredSubscribe;
  /**
   * The publication's time zone (SPEC §9): an IANA name as the runtime resolves it, or null
   * until someone sets it. Required before anything is scheduled or sent, and never set
   * without a deliberate act, so there is no default.
   */
  timeZone: string | null;
}

/** The R2 key a logo uploaded before each upload had its own key is stored under, and the
 *  prefix every logo key starts with (served by /media). Nothing writes or deletes it now. */
export const BRANDING_LOGO_KEY = "branding/logo";

/** A new upload's R2 key: its own, so no later upload or removal changes what an email
 *  already sent with it shows (I3, SPEC §9). The random part keeps two uploads in the same
 *  millisecond (two tabs, or the publisher and Claude) from sharing one. */
export function newLogoKey(version: number): string {
  return `${BRANDING_LOGO_KEY}/${version}-${crypto.randomUUID().slice(0, 8)}`;
}

// The shape newLogoKey makes, and the only key a stored logo is read with, so the setting
// can never point the logo at some other object.
const LOGO_KEY = /^branding\/logo\/\d+-[0-9a-f]{8}$/;

/** The logo's public URL, or "" with none. A logo from before per-upload keys keeps the
 *  URL its sends already carry, its version a cache-buster on the shared key. */
export function publicationLogoUrl(mediaBase: string, logo: PublicationLogo | null): string {
  if (!logo) {
    return "";
  }
  return logo.key
    ? `${mediaBase}/${logo.key}`
    : `${mediaBase}/${BRANDING_LOGO_KEY}?v=${logo.version}`;
}

/** The built-in confirmation copy — what ships until the operator edits it, and the
 *  fallback each required field resolves to when left blank (`resolveConfirmationEmail`).
 *  Kept as the single source of truth: the settings API reflects it so no client
 *  hardcodes it. */
export const DEFAULT_CONFIRMATION_EMAIL: ConfirmationEmailCopy = {
  subject: "Confirm your subscription",
  body: "Please confirm your email address to start receiving the newsletter.",
  button_label: "Confirm subscription",
  reassurance: "If you didn't request this, you can safely ignore this email.",
};

function storedConfirmation(c: ConfirmationEmailCopy): StoredConfirmationEmail {
  return {
    subject: c.subject,
    body: c.body,
    buttonLabel: c.button_label,
    reassurance: c.reassurance,
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  testRecipients: [],
  publication: { name: "", tagline: "", website: "", address: "", logo: null },
  emailTemplate: { inUse: DEFAULT_TEMPLATE_NAME, custom: "" },
  confirmationEmail: storedConfirmation(DEFAULT_CONFIRMATION_EMAIL),
  notifications: { to: [] },
  home: { showPosts: true },
  subscribe: { afterSubscribeUrl: null, afterConfirmUrl: null },
  timeZone: null,
};

/** Caps so a mistake (or a compromised session) can't grow a field unboundedly. */
const MAX_TEST_RECIPIENTS = 20;
const MAX_NAME = 120;
const MAX_TAGLINE = 200;
const MAX_ADDRESS = 300;
const MAX_TEMPLATE = 40_000;
const MAX_CE_SUBJECT = 200;
const MAX_CE_BODY = 1000;
const MAX_CE_BUTTON = 80;
const MAX_CE_REASSURANCE = 400;

/**
 * A patch the API accepts: the editable fields of a save, as the wire body carries them
 * (shared/settings.ts) minus the acknowledgement, which the route consumes before the
 * patch reaches the store. The logo is set through the dedicated upload route, not here.
 */
export type SettingsPatch = Omit<SettingsPatchBody, "remake">;

function coercePublication(raw: unknown): PublicationSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const lr = o.logo as Record<string, unknown> | null | undefined;
  const key = lr && typeof lr.key === "string" && LOGO_KEY.test(lr.key);
  const logo =
    lr && typeof lr === "object" && typeof lr.version === "number"
      ? {
          version: lr.version,
          contentType: str(lr.contentType) || "image/png",
          ...(key ? { key: lr.key as string } : {}),
        }
      : null;
  return {
    name: str(o.name).slice(0, MAX_NAME),
    tagline: str(o.tagline).slice(0, MAX_TAGLINE),
    // Read back through the rule that saved it, so a row holding anything else links nothing.
    website: parseWebsite(str(o.website)) ?? "",
    address: str(o.address).slice(0, MAX_ADDRESS),
    logo,
  };
}

/** The body line the built-in copy first shipped with. It thanked the reader for subscribing
 *  before they had, so a row still holding it, saved by any settings save that didn't edit the
 *  copy, reads as today's default rather than keeping the old line. */
const FORMER_DEFAULT_BODY =
  "Thanks for subscribing. Please confirm your email address to start receiving the newsletter.";

/** Coerce a stored (possibly partial / legacy) confirmation blob. Stores the raw
 *  strings, blanks and all; `resolveConfirmationEmail` fills blanks at send time. */
function coerceConfirmation(raw: unknown): StoredConfirmationEmail {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    subject: str(o.subject).slice(0, MAX_CE_SUBJECT),
    body:
      str(o.body) === FORMER_DEFAULT_BODY
        ? DEFAULT_CONFIRMATION_EMAIL.body
        : str(o.body).slice(0, MAX_CE_BODY),
    buttonLabel: str(o.buttonLabel).slice(0, MAX_CE_BUTTON),
    reassurance: str(o.reassurance).slice(0, MAX_CE_REASSURANCE),
  };
}

/**
 * The stored template, whichever shape the row holds. A row written before templates were
 * whole documents holds the template as one string: "" for the built-in, or a fragment that
 * every render put inside a fixed frame. That fragment becomes the custom template with the
 * frame written around it (`frameLegacyTemplate`), so the publication goes on sending the
 * email it sent. Read this way on every load until a save writes the new shape, and the
 * same text each time, so nothing depends on when that save happens.
 */
function coerceEmailTemplate(raw: unknown): StoredEmailTemplate {
  if (typeof raw === "string") {
    return raw.trim()
      ? { inUse: "custom", custom: frameLegacyTemplate(raw.slice(0, MAX_TEMPLATE)) }
      : { inUse: DEFAULT_TEMPLATE_NAME, custom: "" };
  }
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const custom = typeof o.custom === "string" ? o.custom : "";
  const inUse = isEmailTemplateName(o.inUse) ? o.inUse : DEFAULT_TEMPLATE_NAME;
  // There is one template: text is held only while it is the one in use, and "custom" with
  // no text names nothing to send.
  if (inUse !== "custom") {
    return { inUse, custom: "" };
  }
  return custom.trim() ? { inUse, custom } : { inUse: DEFAULT_TEMPLATE_NAME, custom: "" };
}

/** Merge a stored (possibly partial / legacy) blob onto the defaults. */
function coerce(raw: unknown): AppSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(o.testRecipients) ? o.testRecipients : [];
  return {
    testRecipients: list.filter((e): e is string => typeof e === "string"),
    publication: coercePublication(o.publication),
    emailTemplate: coerceEmailTemplate(o.emailTemplate),
    // A row that predates this feature has no `confirmationEmail` key at all — that's
    // "never configured", so it gets the full built-in copy (reassurance included), NOT
    // a blank-reassurance row. Only once the key exists (the operator saved copy) does a
    // blank reassurance mean "deliberately omit the footer".
    confirmationEmail:
      "confirmationEmail" in o
        ? coerceConfirmation(o.confirmationEmail)
        : storedConfirmation(DEFAULT_CONFIRMATION_EMAIL),
    notifications: coerceNotifications(o.notifications),
    home: coerceHome(o.home),
    subscribe: coerceSubscribe(o.subscribe),
    // A name the runtime no longer knows reads as unset, which refuses sending loudly rather
    // than dating and scheduling by a zone that can't be read.
    timeZone: typeof o.timeZone === "string" ? resolveTimeZone(o.timeZone) : null,
  };
}

/** The home page's choice as stored. Only a stored `false` turns the posts off, so a row
 *  saved before the choice existed, or holding anything else, lists them as it always did. */
function coerceHome(raw: unknown): HomeSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { showPosts: o.showPosts !== false };
}

/** Coerce a stored subscribe blob. A value the rule no longer takes reads as none, so a
 *  reader is never sent to an address that isn't one. */
function coerceSubscribe(raw: unknown): StoredSubscribe {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const url = (v: unknown) => webAddress(typeof v === "string" ? v : null)?.href ?? null;
  return { afterSubscribeUrl: url(o.afterSubscribeUrl), afterConfirmUrl: url(o.afterConfirmUrl) };
}

/** Coerce a stored notifications blob to its list of addresses. A single address, as a row
 *  saved before notifications went to several holds it, reads as a list of that one ("" as
 *  none), so an instance keeps notifying where it did; the next save stores the list. */
function coerceNotifications(raw: unknown): NotificationPrefs {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = typeof o.to === "string" ? [o.to] : Array.isArray(o.to) ? o.to : [];
  return { to: list.filter((e): e is string => typeof e === "string" && e !== "") };
}

/**
 * Resolve stored confirmation copy to what the email actually uses: a blank required
 * field (subject, body, button) falls back to the built-in default so the message is
 * never wordless; the reassurance line is used as stored (blank drops it). This is the
 * confirmation analogue of a blank `emailTemplate` resolving to the built-in default.
 */
export function resolveConfirmationEmail(settings: AppSettings): ConfirmationEmailCopy {
  const c = settings.confirmationEmail;
  const d = DEFAULT_CONFIRMATION_EMAIL;
  return {
    subject: c.subject.trim() || d.subject,
    body: c.body.trim() || d.body,
    button_label: c.buttonLabel.trim() || d.button_label,
    reassurance: c.reassurance,
  };
}

/**
 * The blob plus its version: the row's `updated_at`, or null when no row exists yet.
 * Every write is a read-merge-write of the whole blob, and two writers can overlap
 * (the dashboard's identity save and its logo upload; the editor and Claude), so a
 * writer hands the version it read back to `persistSettingsStmt`, which writes only
 * while the row is still at that version. A lost update becomes a retry instead of a
 * silently dropped field.
 */
export interface SettingsSnapshot {
  settings: AppSettings;
  version: number | null;
}

/** The settings row. */
function settingsStatement(db: D1Database): D1PreparedStatement {
  return db.prepare("SELECT data, updated_at FROM settings WHERE id = 1");
}

export async function readSettings(db: D1Database): Promise<SettingsSnapshot> {
  const row = await settingsStatement(db).first<{ data: string; updated_at: number }>();
  if (!row) {
    return { settings: structuredClone(DEFAULT_SETTINGS), version: null };
  }
  return { settings: coerce(parseStored(row.data)), version: row.updated_at };
}

/**
 * The stored blob, which must be a JSON object. Anything else is corruption, and it
 * fails loud instead of reading as the defaults: every write is a read-merge-write, so
 * defaults read here would be saved over the publisher's template and identity by the
 * next save of any field. Throwing fails every read and so every write, which leaves the
 * row untouched for a person to repair by hand.
 */
function parseStored(data: string): Record<string, unknown> {
  let parsed: unknown;
  let problem = "is not a JSON object";
  try {
    parsed = JSON.parse(data);
  } catch (err) {
    problem = `is not valid JSON (${err instanceof Error ? err.message : String(err)})`;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  // Not the stored text itself: it holds the notification addresses.
  log.error("settings.corrupt", {
    message: `the settings row (settings.id = 1) ${problem}; reads and writes of settings fail until it is repaired by hand`,
    length: data.length,
  });
  throw new HttpError(
    "settings_corrupt",
    "The stored settings can’t be read, so they are left as they are and nothing will save over them. The server log (settings.corrupt) says what’s wrong.",
  );
}

export async function getSettings(db: D1Database): Promise<AppSettings> {
  return (await readSettings(db)).settings;
}

/**
 * The settings for a surface that only shows them, never saves them: the reader pages.
 * A corrupt row reads as the defaults here, so the public site stays up while the
 * editor and the API fail loud. It is safe only because nothing read here is ever
 * written back; the loss `parseStored` guards against is a default saved over the row.
 */
export async function getSettingsForDisplay(db: D1Database): Promise<AppSettings> {
  try {
    return await getSettings(db);
  } catch (err) {
    if (err instanceof HttpError && err.code === "settings_corrupt") {
      return structuredClone(DEFAULT_SETTINGS); // parseStored has already logged it
    }
    throw err;
  }
}

/**
 * The stored time zone alone, for a caller that needs only whether one is set (every send
 * view and every posts list): the zone, not the whole row with its template. A row that isn't
 * valid JSON reads as no zone rather than failing the statement; the reads that parse the
 * whole row say it is corrupt, so this one doesn't say it again on every poll.
 */
export function timeZoneStatement(db: D1Database): D1PreparedStatement {
  return db.prepare(
    "SELECT CASE WHEN json_valid(data) THEN json_extract(data, '$.timeZone') END AS time_zone FROM settings WHERE id = 1",
  );
}

/** The zone `timeZoneStatement` read, as the settings read it: a name the runtime no longer
 *  knows, or anything not a name, is no zone. */
export function storedTimeZone(row: { time_zone: unknown } | undefined | null): string | null {
  return typeof row?.time_zone === "string" ? resolveTimeZone(row.time_zone) : null;
}

/** Whether the publication has a time zone, read alone (`timeZoneStatement`). */
export async function readTimeZone(db: D1Database): Promise<string | null> {
  return storedTimeZone(await timeZoneStatement(db).first<{ time_zone: unknown }>());
}

/**
 * Make sure the singleton row exists, so every write is an UPDATE with one shape
 * (a compare-and-swap on `updated_at`, plus any guard the caller adds). A fresh
 * install has no row; a blank blob at version 0 reads exactly as no row does.
 */
export async function ensureSettingsRow(db: D1Database): Promise<void> {
  await db
    .prepare("INSERT OR IGNORE INTO settings (id, data, updated_at) VALUES (1, '{}', 0)")
    .run();
}

/** An extra WHERE fragment (with its binds) a caller appends to a settings write, so
 *  the write lands only while the fragment holds: the send re-make's guards. */
export interface WriteGuard {
  sql: string;
  binds: unknown[];
}

/**
 * The compare-and-swap write of the whole blob, as a statement so a caller can batch
 * it with writes it must land together with (the re-make pairs it with one re-freeze
 * per scheduled send). `expected` is the version the caller read (`readSettings`,
 * after `ensureSettingsRow`): the update applies only while the row is still at it,
 * so `meta.changes === 0` means another writer got there first, or a `guard` failed.
 * The new version is strictly greater than the old one even within one millisecond,
 * so a version never repeats.
 */
export function persistSettingsStmt(
  db: D1Database,
  next: AppSettings,
  expected: number,
  guard?: WriteGuard,
): D1PreparedStatement {
  const extra = guard ? ` AND ${guard.sql}` : "";
  return db
    .prepare(
      `UPDATE settings SET data = ?, updated_at = MAX(?, updated_at + 1)
        WHERE id = 1 AND updated_at = ?${extra}`,
    )
    .bind(JSON.stringify(next), Date.now(), expected, ...(guard?.binds ?? []));
}

/** How many times a writer re-reads and retries when another writer wins the CAS.
 *  Contention is two clients on one row; a handful of retries settles it. */
export const WRITE_RETRIES = 5;

/** The retries are spent: another writer is hammering the row. A 409, so the client
 *  retries the write rather than reading it as its own bad input (400) or a server
 *  fault (500). */
export class SettingsContention extends HttpError {
  constructor() {
    super("conflict", "The settings were changed at the same moment. Try again.");
  }
}

/**
 * Read the blob, derive the next one, and persist it under the CAS; on a lost race,
 * re-read and derive again. `derive` must be pure over its input (it runs once per
 * attempt). Throws after the retries are spent, which in practice means a writer is
 * hammering the row.
 */
export async function updateSettingsWith(
  db: D1Database,
  derive: (current: AppSettings) => AppSettings,
): Promise<AppSettings> {
  await ensureSettingsRow(db);
  for (let attempt = 0; attempt < WRITE_RETRIES; attempt++) {
    const { settings, version } = await readSettings(db);
    const next = derive(settings);
    const res = await persistSettingsStmt(db, next, version ?? 0).run();
    if ((res.meta.changes ?? 0) > 0) {
      return next;
    }
  }
  throw new SettingsContention();
}

/**
 * Validate + normalize a patch, merge it onto current settings, and persist.
 * Returns the resulting settings. Throws `Error` with a human message on invalid
 * input, which the route maps to a 400.
 */
export async function updateSettings(db: D1Database, patch: SettingsPatch): Promise<AppSettings> {
  return updateSettingsWith(db, (current) => applyPatch(current, patch));
}

/** A value applyPatch refuses, naming the request field it came from (dotted, as the API
 *  names it), so the route's 400 carries `field` and a client can mark that input. */
export class SettingsFieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "SettingsFieldError";
  }
}

/** Merge a validated patch onto the current settings (pure; throws on invalid input). The
 *  patch carries the wire's names, and an error names the wire field; the result is the
 *  blob's shape. */
export function applyPatch(current: AppSettings, patch: SettingsPatch): AppSettings {
  const next: AppSettings = {
    ...current,
    publication: { ...current.publication },
    confirmationEmail: { ...current.confirmationEmail },
    notifications: { to: [...current.notifications.to] },
    home: { ...current.home },
    subscribe: { ...current.subscribe },
  };

  if (patch.test_recipients !== undefined) {
    next.testRecipients = normalizeRecipients(patch.test_recipients);
  }
  if (patch.publication !== undefined) {
    const p = patch.publication;
    if (p.name !== undefined) {
      next.publication.name = normalizeText(
        p.name,
        "The publication name",
        MAX_NAME,
        "publication.name",
      );
    }
    if (p.tagline !== undefined) {
      next.publication.tagline = normalizeText(
        p.tagline,
        "The tagline",
        MAX_TAGLINE,
        "publication.tagline",
      );
    }
    if (p.website !== undefined) {
      next.publication.website = normalizeWebsite(p.website);
    }
    if (p.address !== undefined) {
      next.publication.address = normalizeText(
        p.address,
        "The mailing address",
        MAX_ADDRESS,
        "publication.address",
      );
    }
  }
  if (patch.email_template_name !== undefined) {
    // A name switches to a built-in, and the publisher's own template, if they had one, goes:
    // there is one template (SPEC §9). Their own is saved as text, never switched to by name.
    if (!isBuiltInTemplateName(patch.email_template_name)) {
      throw new SettingsFieldError(
        "email_template_name",
        `The template’s name must be one of ${BUILT_IN_TEMPLATES.map((t) => t.name).join(", ")}. To use a template of your own, save its HTML in \`email_template\`.`,
      );
    }
    if (patch.email_template !== undefined) {
      throw new SettingsFieldError(
        "email_template_name",
        "Send `email_template_name` to use a built-in template or `email_template` to save your own, not both.",
      );
    }
    next.emailTemplate = { inUse: patch.email_template_name, custom: "" };
  }
  if (patch.email_template !== undefined) {
    // Structural validation (required variables, warnings) is the route's job; here
    // we only enforce the type + storage cap.
    if (typeof patch.email_template !== "string") {
      throw new SettingsFieldError("email_template", "The email template must be text.");
    }
    // The template in use is exempt: one saved as a fragment reads back with its old frame
    // written around it, which can carry it past the cap, and saving it back unchanged
    // changes nothing.
    if (
      patch.email_template.length > MAX_TEMPLATE &&
      patch.email_template !== current.emailTemplate.custom
    ) {
      throw new SettingsFieldError(
        "email_template",
        `The email template must be ${MAX_TEMPLATE.toLocaleString("en-US")} characters or fewer. Shorten it, then save.`,
      );
    }
    // Text that is a built-in word for word is that built-in, so a client that reads the
    // template and writes it back unchanged keeps following it and its later fixes, a
    // final newline or other line endings from the file it passed through aside. Any
    // other text is the publisher's own; blank is the default.
    const text = patch.email_template;
    const builtIn = builtInMatching(text);
    if (builtIn) {
      next.emailTemplate = { inUse: builtIn.name, custom: "" };
    } else if (text.trim()) {
      next.emailTemplate = { inUse: "custom", custom: text };
    } else {
      next.emailTemplate = { inUse: DEFAULT_TEMPLATE_NAME, custom: "" };
    }
  }
  if (patch.confirmation_email !== undefined) {
    // Words only: trim + cap each field. A blank stays blank here and resolves to the
    // built-in default at send time (resolveConfirmationEmail), so there is no invalid
    // value to reject — the confirm link and layout are never the operator's to break.
    const c = patch.confirmation_email;
    if (c.subject !== undefined) {
      next.confirmationEmail.subject = normalizeText(
        c.subject,
        "The confirmation subject",
        MAX_CE_SUBJECT,
        "confirmation_email.subject",
      );
    }
    if (c.body !== undefined) {
      next.confirmationEmail.body = normalizeText(
        c.body,
        "The confirmation message",
        MAX_CE_BODY,
        "confirmation_email.body",
      );
    }
    if (c.button_label !== undefined) {
      next.confirmationEmail.buttonLabel = normalizeText(
        c.button_label,
        "The button label",
        MAX_CE_BUTTON,
        "confirmation_email.button_label",
      );
    }
    if (c.reassurance !== undefined) {
      next.confirmationEmail.reassurance = normalizeText(
        c.reassurance,
        "The reassurance line",
        MAX_CE_REASSURANCE,
        "confirmation_email.reassurance",
      );
    }
  }
  if (patch.notifications?.to !== undefined) {
    next.notifications.to = normalizeNotifyTo(patch.notifications.to);
  }
  if (patch.home?.show_posts !== undefined) {
    if (typeof patch.home.show_posts !== "boolean") {
      throw new SettingsFieldError("home.show_posts", "home.show_posts must be true or false.");
    }
    next.home.showPosts = patch.home.show_posts;
  }
  if (patch.subscribe !== undefined) {
    const s = patch.subscribe;
    if (s.after_subscribe_url !== undefined) {
      next.subscribe.afterSubscribeUrl = normalizeLanding(
        s.after_subscribe_url,
        "subscribe.after_subscribe_url",
      );
    }
    if (s.after_confirm_url !== undefined) {
      next.subscribe.afterConfirmUrl = normalizeLanding(
        s.after_confirm_url,
        "subscribe.after_confirm_url",
      );
    }
  }
  if (patch.time_zone !== undefined) {
    next.timeZone = normalizeTimeZone(patch.time_zone);
  }
  return next;
}

/** An address a reader is sent to, stored as the shared rule spells it (SPEC §7); null, or
 *  nothing but spaces, clears it. Anything else is refused naming the field. */
function normalizeLanding(input: unknown, field: string): string | null {
  if (input === null || (typeof input === "string" && input.trim() === "")) {
    return null;
  }
  if (typeof input !== "string") {
    throw new SettingsFieldError(field, `${field} must be a web address or null.`);
  }
  const parsed = parseWebAddress(input);
  if ("problem" in parsed) {
    throw new SettingsFieldError(field, parsed.problem);
  }
  return parsed.href;
}

/** A zone name the runtime knows, stored as it resolves there, so an alias and its zone are
 *  stored alike (SPEC §9). Anything else is refused naming the field, and an abbreviation
 *  that never changes for daylight saving time, such as EST, is told why. */
function normalizeTimeZone(input: unknown): string {
  const zone = typeof input === "string" ? resolveTimeZone(input) : null;
  if (zone === null) {
    throw new SettingsFieldError("time_zone", timeZoneNameRefusal(input));
  }
  return zone;
}

/** The addresses, each trimmed and lowercased, blanks dropped and repeats kept once; an
 *  empty list turns notifications off. */
function normalizeNotifyTo(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new SettingsFieldError(
      "notifications.to",
      "The notifications addresses must be a list of email addresses.",
    );
  }
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") {
      throw new SettingsFieldError(
        "notifications.to",
        "Each notifications address must be an email address.",
      );
    }
    const email = normalizeEmail(raw);
    if (!email || out.includes(email)) {
      continue;
    }
    if (!isValidEmail(email)) {
      throw new SettingsFieldError(
        "notifications.to",
        `“${raw.trim()}” isn’t a valid email address. Fix or remove it, then save.`,
      );
    }
    out.push(email);
  }
  if (out.length > MAX_NOTIFY_ADDRESSES) {
    throw new SettingsFieldError(
      "notifications.to",
      `Notifications can go to at most ${MAX_NOTIFY_ADDRESSES} addresses. Remove some, then save.`,
    );
  }
  return out;
}

/** The settings with the logo metadata set (or cleared, with `null`); pure. */
export function withPublicationLogo(
  current: AppSettings,
  logo: PublicationLogo | null,
): AppSettings {
  return { ...current, publication: { ...current.publication, logo } };
}

/** Set (or clear, with `null`) the publication logo metadata, preserving the rest. */
export async function setPublicationLogo(
  db: D1Database,
  logo: PublicationLogo | null,
): Promise<AppSettings> {
  return updateSettingsWith(db, (current) => withPublicationLogo(current, logo));
}

function normalizeText(v: unknown, what: string, max: number, field: string): string {
  if (typeof v !== "string") {
    throw new SettingsFieldError(field, `${what} must be text.`);
  }
  return v.trim().slice(0, max);
}

/** The website as stored: "" clears it, and anything but an `http` or `https` address is
 *  refused, since it becomes a link on every public page (SPEC §9). */
function normalizeWebsite(v: unknown): string {
  if (typeof v !== "string") {
    throw new SettingsFieldError("publication.website", "The website must be text.");
  }
  if (!v.trim()) {
    return "";
  }
  const href = parseWebsite(v);
  if (href === null) {
    throw new SettingsFieldError(
      "publication.website",
      `The website must be a web address of ${MAX_WEB_ADDRESS} characters or fewer that starts with https:// or http://, such as https://example.com.`,
    );
  }
  return href;
}

/** Trim, lowercase, validate, dedupe (order-preserving), and cap the list. */
function normalizeRecipients(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new SettingsFieldError(
      "test_recipients",
      "Test recipients must be a list of email addresses.",
    );
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") {
      throw new SettingsFieldError(
        "test_recipients",
        "Each test recipient must be an email address.",
      );
    }
    const email = normalizeEmail(raw);
    if (!email) {
      continue;
    }
    if (!isValidEmail(email)) {
      throw new SettingsFieldError(
        "test_recipients",
        `“${raw.trim()}” isn’t a valid email address. Fix or remove it, then save.`,
      );
    }
    if (seen.has(email)) {
      continue;
    }
    seen.add(email);
    out.push(email);
  }
  if (out.length > MAX_TEST_RECIPIENTS) {
    throw new SettingsFieldError(
      "test_recipients",
      `There can be at most ${MAX_TEST_RECIPIENTS} test recipients. Remove some, then save.`,
    );
  }
  return out;
}

/** Whether an address is on the app's own origin, where neither landing address may point
 *  (SPEC §7). Asked when one is saved, and again before a reader is sent, since the origin is
 *  deploy config and can change under a saved address. */
export function onOwnOrigin(address: string | null, config: { appOrigin: string }): boolean {
  return address !== null && webAddress(address)?.origin === webAddress(config.appOrigin)?.origin;
}
