/**
 * App settings surface (authed admin). Three parts:
 *
 *   GET    /api/settings      → { settings, deployment, in_use, notification_status }
 *   PUT    /api/settings      → update editable settings (merge), returns { settings, warnings, remade }
 *   POST   /api/settings/logo → upload the publication logo (multipart `file`)
 *   DELETE /api/settings/logo → remove the publication logo
 *   POST   /api/settings/notifications/test → a sample notification to the saved address
 *   POST   /api/settings/notifications/alert-test → log a test `alert.sending` line, nothing else
 *
 * `settings` are the mutable, in-app preferences (src/db/settings.ts) — including
 * the publication identity: name, tagline, address, and logo.
 * `deployment` is a READ-ONLY reflection of the env-resolved Config — which
 * provider is live, the From address, the origins, whether Access is configured —
 * so the editor can show what was set at deploy time and link to the setup docs
 * for how to change it. It deliberately exposes NO secrets (SPEC §9/§11): the
 * provider credentials, the Access AUD, and the dev secret never appear here.
 * `in_use` is the scheduled sends a template or identity change would re-make, and
 * the identity fields the template renders (SPEC §9): the pre-flight a client reads
 * before saving. Every write goes through the re-make (send/remake.ts): a change
 * that reaches the email is refused until the client acknowledges those sends by id
 * (`remake`), and the response says what was re-made.
 * `notification_status` is how the notifications to the publisher have gone lately (SPEC
 * §8): the last delivered and any newer failure, so notifications that stopped arriving show
 * where their destination is set.
 */

import { fromHeader } from "../../shared/publication";
import {
  ADDRESS_NOT_PRINTED,
  type AlertTestResponse,
  BUILT_IN_TEMPLATE_NAMES,
  type DeploymentView,
  type InUseView,
  type LogoResponse,
  missedAddresses,
  type NotificationTestMiss,
  type NotificationTestResponse,
  type PublicationView,
  type SettingsResponse,
  type SettingsSavedResponse,
  type SettingsView,
  type TimeZoneReading,
} from "../../shared/settings";
import { sameTimeZone, scheduledSendReading, timeZoneLabel } from "../../shared/time_zone";
import { buildInfo } from "../build";
import { notificationStatus, recordNotificationTest } from "../db/notifications";
import { listScheduledSends } from "../db/sends";
import {
  type AppSettings,
  applyPatch,
  DEFAULT_CONFIRMATION_EMAIL,
  getSettings,
  newLogoKey,
  onOwnOrigin,
  publicationLogoUrl,
  resolveConfirmationEmail,
  SettingsFieldError,
  type SettingsPatch,
  withPublicationLogo,
} from "../db/settings";
import { type AppEnv, type Config, onFreePlanLimits } from "../env";
import {
  fieldError,
  type JsonObject,
  oneOf,
  optBoolean,
  optObject,
  optString,
  optStringList,
  optStringOrNull,
  readForm,
  readJsonObject,
} from "../lib/body";
import { badRequest, HttpError, json } from "../lib/errors";
import { stripImageMetadata, unreadableImageMessage } from "../lib/image_metadata";
import { imageLabelConflict, imageTypeOf } from "../lib/image_types";
import { errorText, log } from "../lib/log";
import { unwrap } from "../lib/unwrap";
import { getNotifier, notifiesFake } from "../notify/channel";
import { sampleNotification } from "../notify/compose";
import { requireConnectedProvider } from "../providers";
import {
  BUILT_IN_EMAIL_TEMPLATES,
  builtInTemplateMatching,
  followedBuiltInTemplate,
  type IdentityField,
  identityFieldsInUse,
  resolveBranding,
  resolveEmailTemplate,
  validateEmailTemplate,
} from "../render/template_engine";
import type { Principal, RequestContext } from "../router";
import { viewSendsInOrder } from "../send/describe";
import { insideLead, saveSettingsRemaking } from "../send/remake";
import { notificationSenderFrom } from "../services/sender";
import { Contacts } from "../services/sending";

/** Logos are small brand assets; keep them well under any provider's object limits. */
export const MAX_LOGO_BYTES = 512 * 1024;

/** The non-secret, deploy-time facts the editor shows read-only, and how the reader of
 *  them signed in (`auth_mode`, from the principal: a per-request fact, never config). */
function deploymentView(
  cfg: Config,
  settings: Pick<AppSettings, "publication">,
  principal: Principal,
): DeploymentView {
  return {
    provider: cfg.provider,
    from_address: cfg.fromAddress,
    sending_domain: cfg.sendingDomain,
    app_origin: cfg.appOrigin,
    archive_origin: cfg.archiveOrigin,
    archive_base_path: cfg.archiveBasePath,
    media_public_base: cfg.mediaPublicBase,
    aws_region: cfg.awsRegion,
    // Booleans only — never the values.
    access_configured: Boolean(cfg.accessTeamDomain && cfg.accessAud),
    auth_mode: principal.via,
    // The running build (SPEC §9), so the editor can show/link it. Build metadata,
    // resolved at build (src/build.ts) — not deploy config, and never a secret.
    build: buildInfo(),
    // The `From:` a notification carries: Kestrel, on the publication's behalf, over the
    // deploy-time address (SPEC §8). Derived from the settings with the deploy config, so it
    // follows a rename at once, with no deploy.
    notify_from: fromHeader(notificationSenderFrom(settings, cfg)),
    // The minimum lead (SPEC §6): deploy config, so the editor floors its pickers and words
    // its copy by the value this deployment enforces instead of a number of its own.
    min_lead_ms: cfg.minLeadMs,
    // Which provider the local send simulation models, so a dev tool can check it before a
    // demo; null in every deployed env.
    simulation: cfg.simulation,
    // Whether `provider: "none"` is local dev's preview of not connected, so the editor
    // words its way out as a restart rather than a deploy; false in every deployed env.
    not_connected_preview: cfg.notConnectedPreview,
    // Whether the deployment runs on Workers Free's limits, so the Schedule dialog can warn
    // before a send D1's daily writes may not cover, in the words the send's condition uses.
    free_plan_limits: onFreePlanLimits(cfg),
  };
}

/** The publication identity as the clients consume it: the stored fields plus a
 *  resolved absolute `logo_url` (the current upload's own address). The raw logo
 *  metadata (its version and R2 key) is an implementation detail. */
function publicationView(settings: AppSettings, cfg: Config): PublicationView {
  const p = settings.publication;
  return {
    name: p.name,
    tagline: p.tagline,
    website: p.website,
    address: p.address,
    logo_url: publicationLogoUrl(cfg.mediaPublicBase, p.logo),
  };
}

function settingsView(settings: AppSettings, cfg: Config): SettingsView {
  const followed = followedBuiltInTemplate(settings);
  return {
    test_recipients: settings.testRecipients,
    publication: publicationView(settings, cfg),
    // Reflect the RESOLVED template, so a client always receives a concrete template to show
    // and edit, plus whether it follows a built-in one, which, and each one's text, so a
    // client can say which it is and offer the way back (SPEC §9).
    email_template: resolveEmailTemplate(settings),
    email_template_is_built_in: followed !== null,
    email_template_built_in: followed ?? settings.emailTemplateBuiltIn,
    email_template_built_ins: BUILT_IN_EMAIL_TEMPLATES,
    // The confirmation email: the resolved (effective) copy a client shows and edits,
    // plus the built-in default so "Reset to default" needs no hardcoded copy client-side.
    confirmation_email: resolveConfirmationEmail(settings),
    confirmation_email_default: DEFAULT_CONFIRMATION_EMAIL,
    notifications: settings.notifications,
    home: { show_posts: settings.home.showPosts },
    subscribe: {
      after_subscribe_url: settings.subscribe.afterSubscribeUrl,
      after_confirm_url: settings.subscribe.afterConfirmUrl,
    },
    time_zone: settings.timeZone,
    time_zone_label: settings.timeZone === null ? null : timeZoneLabel(settings.timeZone),
  };
}

/** The identity fields the template in effect renders: `in_use.identity_fields`, and what
 *  the mailing-address warning reads. */
function renderedIdentityFields(settings: AppSettings, cfg: Config): IdentityField[] {
  return identityFieldsInUse(resolveBranding(settings, cfg).template);
}

/** The scheduled sends a template or identity change would re-make (SPEC §9), the
 *  moment after which a save stops being refused for the lead, and the identity fields
 *  the current template renders: what a client reads before it saves. */
async function inUseView(env: AppEnv, settings: AppSettings, cfg: Config): Promise<InUseView> {
  const scheduled = await listScheduledSends(env.DB);
  return {
    sends: await viewSendsInOrder(
      env,
      scheduled.map((s) => s.id),
    ),
    retry_after: insideLead(scheduled, cfg.minLeadMs, Date.now()).retryAfter,
    identity_fields: renderedIdentityFields(settings, cfg),
  };
}

/**
 * Run an act that writes the settings, or reads them to freeze a send. A refusal about the
 * settings' state, written at the same moment by another writer (`conflict`) or changed
 * under a freeze (`settings_changed`), carries the settings as they now stand
 * (docs/API.md, principle 5), so a client redraws them before it tries again.
 */
export async function carryingSettings<T>(c: RequestContext, act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (err) {
    if (err instanceof HttpError && (err.code === "conflict" || err.code === "settings_changed")) {
      throw new HttpError(err.code, err.message, {
        ...err.details,
        settings: settingsView(await getSettings(c.env.DB), c.config),
      });
    }
    throw err;
  }
}

export async function get(c: RequestContext): Promise<Response> {
  const settings = await getSettings(c.env.DB);
  const body: SettingsResponse = {
    settings: settingsView(settings, c.config),
    deployment: deploymentView(c.config, settings, unwrap(c.principal, "principal")),
    in_use: await inUseView(c.env, settings, c.config),
    notification_status: await notificationStatus(c.env.DB),
  };
  return json(body);
}

/**
 * Send a sample notification to each saved address through the provider, so the
 * publisher proves notifications reach them before a send runs into a problem. It goes to the saved addresses only, never one named in the
 * request, so this cannot become a way to mail an arbitrary inbox. Each address is its
 * own try, so one the provider refuses doesn't keep the test from the others, and the
 * answer names the ones it missed. Its outcome is recorded as the latest test, so a test
 * that gets through after a failure clears "Not delivered" on the status line. A provider
 * that refuses every address is a 502 carrying its words.
 */
export async function notificationTest(c: RequestContext): Promise<Response> {
  const settings = await getSettings(c.env.DB);
  const { to } = settings.notifications;
  if (to.length === 0) {
    throw badRequest("Add a notifications address first, then send a test.", {
      field: "notifications.to",
    });
  }
  if (!notifiesFake(c.config)) {
    // Through the newsletter's provider, which is not there yet: refused like any test.
    requireConnectedProvider(c.config);
  }
  const notifier = getNotifier(c.config, c.env, notificationSenderFrom(settings, c.config));
  const email = sampleNotification(c.config);
  const key = `test-${Date.now()}`;
  const failed: NotificationTestMiss[] = [];
  const contacts = new Contacts();
  for (const address of to) {
    try {
      await notifier.send(address, email, key, contacts);
    } catch (err) {
      failed.push({ email: address, error: errorText(err) });
    }
  }
  await contacts.record(c.env.DB, c.config);
  const error = failed.length > 0 ? missedAddresses(to, failed) : null;
  await recordNotificationTest(c.env.DB, error, Date.now());
  if (error !== null && failed.length === to.length) {
    throw new HttpError("notify_failed", error);
  }
  const body: NotificationTestResponse = { to, failed };
  return json(body);
}

/**
 * Log one `alert.sending` line with cause `test`, and do nothing else: no state changes and
 * no email goes out (SPEC §12). It proves the operator's Cloudflare Monitor end to end, from
 * this Worker's log to the alert email, which Cloudflare's own Test button cannot, since it
 * sends sample data.
 */
export function alertTest(_c: RequestContext): Response {
  const at = Date.now();
  log.warn("alert.sending", { cause: "test" });
  const body: AlertTestResponse = { event: "alert.sending", cause: "test", at };
  return json(body);
}

/** The acknowledged send ids from a JSON body's `remake` (a list of strings), or null. */
function readAck(o: JsonObject): string[] | null {
  return optStringList(o, "remake") ?? null;
}

/** The acknowledged send ids from the `remake` query parameter (comma-separated), for
 *  the logo routes, which carry no JSON body; null when absent. */
function readAckQuery(c: RequestContext): string[] | null {
  const raw = c.url.searchParams.get("remake");
  if (raw === null) {
    return null;
  }
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export async function update(c: RequestContext): Promise<Response> {
  const body = await readJsonObject(c);
  const patch = readPatch(body);
  const ack = readAck(body);
  // A template that is a built-in one's text follows that built-in template, as naming it
  // does, rather than freezing a copy that no upgrade would reach (SPEC §9).
  if (patch.email_template !== undefined && patch.email_template_built_in === undefined) {
    const builtIn = builtInTemplateMatching(patch.email_template);
    if (builtIn) {
      delete patch.email_template;
      patch.email_template_built_in = builtIn;
    }
  }
  // Structural template validation: a missing unsubscribe (or body) is an error and
  // rejects the write — no email may ship without a way to leave (I2). Other issues
  // are warnings, returned so the client can surface them without blocking. An empty
  // template is rejected like any other invalid one (it's missing both required
  // variables), so clearing the editor and saving reports the error rather than
  // silently resetting: a built-in template is followed by name.
  let warnings: string[] = [];
  if (patch.email_template !== undefined && patch.email_template_built_in === undefined) {
    const v = validateEmailTemplate(patch.email_template);
    if (v.errors.length > 0) {
      throw fieldError("email_template", v.errors.join(" "));
    }
    warnings = v.warnings;
  }
  // Validate the patch against the current settings up front, so a bad field is a 400
  // before any refusal about scheduled sends (applyPatch throws SettingsFieldError, naming
  // the field; any other Error is still a 400 rather than a 500). The read
  // stays outside the catch: a database failure is a 500, never reported as a bad request.
  const current = await getSettings(c.env.DB);
  // A saved copy of a built-in template's text, from before one could be followed by name,
  // is stored by name on the next save of anything, so a later release's change to that
  // template reaches it (SPEC §9). The email is the same, so this re-makes nothing.
  if (patch.email_template === undefined && patch.email_template_built_in === undefined) {
    const copyOf = current.emailTemplate.trim() ? followedBuiltInTemplate(current) : null;
    if (copyOf) {
      patch.email_template_built_in = copyOf;
    }
  }
  try {
    refuseOwnOrigin(applyPatch(current, patch), patch, c.config);
  } catch (e) {
    if (e instanceof SettingsFieldError) {
      throw fieldError(e.field, e.message);
    }
    throw badRequest(e instanceof Error ? e.message : "invalid settings");
  }
  const { settings, remade } = await carryingSettings(c, () =>
    saveSettingsRemaking(c.env, c.config, (current) => applyPatch(current, patch), ack),
  );
  // A template or identity save that leaves an address the template doesn't print says
  // so, whichever half of that pair the save changed.
  if (
    (patch.email_template !== undefined || patch.publication !== undefined) &&
    settings.publication.address.trim() &&
    !renderedIdentityFields(settings, c.config).includes("address")
  ) {
    warnings = [...warnings, ADDRESS_NOT_PRINTED];
  }
  const saved: SettingsSavedResponse = {
    settings: settingsView(settings, c.config),
    warnings,
    remade,
    time_zone_readings: await timeZoneReadings(c, current.timeZone, settings.timeZone),
  };
  return json(saved);
}

/**
 * Refuse a landing address this save sets on the app's own origin (SPEC §7). The two
 * addresses send readers to the publisher's own site, and Kestrel's pages are already what an
 * empty field keeps. On this origin an address could be a confirm link, which would send a
 * confirmed reader round and round; the subscribe page, which hands them back the step they
 * just finished; or the editor, where no public page may send a reader (SPEC §11). One rule
 * covers all three without a list of paths that would have to follow the router.
 */
function refuseOwnOrigin(next: AppSettings, patch: SettingsPatch, cfg: Config): void {
  const fields = [
    ["after_subscribe_url", next.subscribe.afterSubscribeUrl],
    ["after_confirm_url", next.subscribe.afterConfirmUrl],
  ] as const;
  for (const [key, value] of fields) {
    if (patch.subscribe?.[key] != null && onOwnOrigin(value, cfg)) {
      throw new SettingsFieldError(
        `subscribe.${key}`,
        "This is your newsletter’s own address, where readers already get Kestrel’s page. Enter a page on your website, or leave this empty.",
      );
    }
  }
}

/**
 * What a zone change says about the scheduled sends (SPEC §9): none moves, since an automatic
 * shift could put one earlier than the publisher reviewed it or inside the review window (I6),
 * so each gets a sentence, beside its id, saying how its moment now reads. Nothing when the zone is set for the
 * first time, when it is the same zone under another name, or when nothing is scheduled. The
 * editor shows the same before the save; this is for a client with no preview, such as Claude.
 */
async function timeZoneReadings(
  c: RequestContext,
  from: string | null,
  to: string | null,
): Promise<TimeZoneReading[]> {
  // A first zone moves nothing that was ever read on a publication clock, so it says nothing.
  if (from === null || to === null || sameTimeZone(from, to)) {
    return [];
  }
  const now = Date.now();
  // Only the sends still to go out, and named by subject only when there are several of them.
  const upcoming = (await listScheduledSends(c.env.DB)).filter((s) => s.fire_at > now);
  return upcoming.map((s) => ({
    send_id: s.id,
    message: scheduledSendReading(s, from, to, upcoming.length > 1, now),
  }));
}

/** Store the uploaded logo's bytes under a key of their own, and make it the logo. */
export async function uploadLogo(c: RequestContext): Promise<Response> {
  const ct = c.req.headers.get("content-type") ?? "";
  if (!ct.includes("multipart/form-data")) {
    throw fieldError("file", "a multipart form with a 'file' field is required");
  }
  const form = await readForm(c.req);
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw fieldError("file", "missing 'file' field");
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) {
    throw fieldError("file", "The logo file is empty.");
  }
  // The post images' allowlist, read from the bytes: the logo rides in every email's sign-off,
  // and most email apps don't show an SVG. A logo stored before this rule was set keeps serving.
  const type = imageTypeOf(new Uint8Array(bytes));
  if (!type) {
    throw fieldError(
      "file",
      "The logo must be a PNG, JPEG, WebP, or GIF. Most email apps don’t show SVG.",
    );
  }
  const conflict = imageLabelConflict(type, { name: file.name, declared: file.type });
  if (conflict) {
    throw fieldError("file", conflict);
  }
  if (bytes.byteLength > MAX_LOGO_BYTES) {
    throw fieldError("file", `The logo must be ${MAX_LOGO_BYTES / 1024} KB or smaller.`);
  }
  // Stored without its location, camera, and other identifying metadata, as a post image is
  // (SPEC §9).
  const stored = stripImageMetadata(new Uint8Array(bytes), type);
  if (!stored) {
    throw fieldError("file", unreadableImageMessage(type));
  }
  // A timestamp names the upload's key, so a new upload never lands on an old key, even
  // after a removal, and nothing already sent changes what it shows (I3).
  const version = Date.now();
  const key = newLogoKey(version);
  // The logo is part of the identity, so the same re-make rule applies (SPEC §9); the
  // bytes are written only once the refusals are ruled out, so a refused upload never
  // leaves a new logo behind the old version.
  const ack = readAckQuery(c);
  const { settings, remade } = await carryingSettings(c, () =>
    saveSettingsRemaking(
      c.env,
      c.config,
      (current) => withPublicationLogo(current, { version, contentType: type, key }),
      ack,
      async () => {
        await c.env.MEDIA.put(key, stored, { httpMetadata: { contentType: type } });
      },
    ),
  );
  const body: LogoResponse = { settings: settingsView(settings, c.config), remade };
  return json(body);
}

export async function deleteLogo(c: RequestContext): Promise<Response> {
  const ack = readAckQuery(c);
  const { settings, remade } = await carryingSettings(c, () =>
    saveSettingsRemaking(
      c.env,
      c.config,
      (current) => withPublicationLogo(current, null),
      ack,
      // The bytes stay: emails already sent, and their archive pages, still show them (I3).
      // Removing the logo takes it out of what renders from now on, nothing more.
      async () => {},
    ),
  );
  const body: LogoResponse = { settings: settingsView(settings, c.config), remade };
  return json(body);
}

/**
 * Pick the editable keys off the request body. A present key with the wrong type is a 400
 * naming it (`publication.name`); one the route doesn't declare never reaches here, since the
 * router refuses it first (`src/lib/strict.ts`). The value rules (lengths, valid addresses)
 * are applyPatch's.
 */
function readPatch(o: JsonObject): SettingsPatch {
  const patch: SettingsPatch = {};
  const testRecipients = optStringList(o, "test_recipients");
  if (testRecipients !== undefined) {
    patch.test_recipients = testRecipients;
  }
  const p = optObject(o, "publication");
  if (p !== undefined) {
    const pub: NonNullable<SettingsPatch["publication"]> = {};
    for (const k of ["name", "tagline", "website", "address"] as const) {
      const v = optString(p, k, "publication");
      if (v !== undefined) {
        pub[k] = v;
      }
    }
    patch.publication = pub;
  }
  const emailTemplate = optString(o, "email_template");
  if (emailTemplate !== undefined) {
    patch.email_template = emailTemplate;
  }
  if (o.email_template_built_in !== undefined) {
    patch.email_template_built_in = oneOf(o, "email_template_built_in", BUILT_IN_TEMPLATE_NAMES);
  }
  const ceBody = optObject(o, "confirmation_email");
  if (ceBody !== undefined) {
    const ce: NonNullable<SettingsPatch["confirmation_email"]> = {};
    for (const k of ["subject", "body", "button_label", "reassurance"] as const) {
      const v = optString(ceBody, k, "confirmation_email");
      if (v !== undefined) {
        ce[k] = v;
      }
    }
    patch.confirmation_email = ce;
  }
  const timeZone = optString(o, "time_zone");
  if (timeZone !== undefined) {
    patch.time_zone = timeZone;
  }
  const hBody = optObject(o, "home");
  if (hBody !== undefined) {
    const showPosts = optBoolean(hBody, "show_posts", "home");
    patch.home = showPosts === undefined ? {} : { show_posts: showPosts };
  }
  const sBody = optObject(o, "subscribe");
  if (sBody !== undefined) {
    const sub: NonNullable<SettingsPatch["subscribe"]> = {};
    for (const k of ["after_subscribe_url", "after_confirm_url"] as const) {
      const v = optStringOrNull(sBody, k, "subscribe");
      if (v !== undefined) {
        sub[k] = v;
      }
    }
    patch.subscribe = sub;
  }
  const nBody = optObject(o, "notifications");
  if (nBody !== undefined) {
    const to = optStringList(nBody, "to", "notifications");
    patch.notifications = to === undefined ? {} : { to };
  }
  return patch;
}
