// The settings surface as both clients read it: GET /api/settings (SPEC §9). Preferences
// the publisher edits, the read-only deployment reflection, and what a template or
// identity change would re-make. The Worker's route builds these shapes and the editor
// consumes them; one definition, so neither can drift.

import type { BuildInfo } from "./build";
import type { TestNotSent } from "./posts";
import type { RefusingCause } from "./provider";
import type { SendView } from "./sends";

/** The Settings page's sections in page order, each name with the title the page shows and
 *  the docs write. A name is stable: a delivered email holds it in a link, so a retitled
 *  section changes its title here and keeps its name. */
const SETTINGS_SECTION_TITLES = {
  "publication-identity": "Publication identity",
  "time-zone": "Time zone",
  "email-template": "Email preview",
  "ways-to-subscribe": "Ways to subscribe",
  "confirmation-email": "Confirmation email",
  "reader-pages": "Reader pages",
  "default-test-recipients": "Default test recipients",
  notifications: "Notifications",
  "email-sender": "Email provider",
  instance: "Deployment",
} as const;

export type SettingsSection = keyof typeof SETTINGS_SECTION_TITLES;

export const SETTINGS_SECTIONS = Object.keys(SETTINGS_SECTION_TITLES) as SettingsSection[];

/** The title a section shows. */
export function settingsSectionTitle(section: SettingsSection): string {
  return SETTINGS_SECTION_TITLES[section];
}

/** The route to a section of Settings, without its `#` (`/settings/notifications`). */
export function settingsRoute(section: SettingsSection): string {
  return `/settings/${section}`;
}

/** Whether a route's segment names a section of Settings. */
export function isSettingsSection(segment: string | undefined): segment is SettingsSection {
  return SETTINGS_SECTIONS.includes(segment as SettingsSection);
}

/** The section with exactly this title; null when none has it. */
export function settingsSectionTitled(title: string): SettingsSection | null {
  return SETTINGS_SECTIONS.find((s) => SETTINGS_SECTION_TITLES[s] === title) ?? null;
}

/** One address a template test missed, and why. */
export interface TemplateTestMiss extends TestNotSent {
  email: string;
}

/** The double opt-in confirmation email's editable copy (SPEC §7). */
export interface ConfirmationEmailCopy {
  /** The email subject. */
  subject: string;
  /** The message shown above the confirm button. */
  body: string;
  /** The confirm button's label (the link itself is app-generated, never authored). */
  button_label: string;
  /** A quiet footer for anyone who didn't sign up; "" omits the line. */
  reassurance: string;
}

/** The publication identity as the clients consume it, with the logo as a resolved URL ("" when unset). */
export interface PublicationView {
  name: string;
  tagline: string;
  /** The publication's own website, which the reader pages link ("" when unset). */
  website: string;
  address: string;
  logo_url: string;
}

/** The warning a settings save returns when it leaves a mailing address set that the
 *  template doesn't print (SPEC §9). Advice, never a refusal: whether a publication needs an
 *  address is the publisher's call, and a template may carry one written in by hand. Shared
 *  so the editor can recognize it and link the docs beside it, while the API's string stays
 *  plain text. */
export const ADDRESS_NOT_PRINTED =
  "You’ve added a mailing address in Settings, but this template doesn’t include the {{ .Publication.Address }} field. If you send promotional email, add it to the footer. If you’ve written your address into the template yourself, or don’t need to provide one, you can ignore this or remove the address in Settings.";

/** The built-in email templates, by the name a publication follows one under (SPEC §9):
 *  `signed` ends each post with the publication's sign-off, `plain` has the post and footer. */
export const BUILT_IN_TEMPLATE_NAMES = ["signed", "plain"] as const;
export type BuiltInTemplate = (typeof BUILT_IN_TEMPLATE_NAMES)[number];

/**
 * Whether a template is a built-in one's text (SPEC §9), so saving it follows that built-in
 * template rather than freezing a copy. The same text, ignoring only line endings and
 * whitespace at either end, which a paste or a text box can change unseen; any other
 * difference is an edit of the publisher's own.
 */
export function isBuiltInText(template: string, builtIn: string): boolean {
  const plain = (t: string) => t.replace(/\r\n?/g, "\n").trim();
  return plain(template) === plain(builtIn);
}

/** The identity fields an email template can carry, named as the settings surface names them. */
export type IdentityField = "name" | "tagline" | "logo_url" | "address";

/** The most addresses notifications go to (SPEC §8): enough for the publisher and whoever
 *  runs the instance, and few enough that each notification stays a handful of requests. */
export const MAX_NOTIFY_ADDRESSES = 5;

/**
 * Where the notifications that tell the publisher about their sends go (SPEC §8).
 * Addresses only, never a credential: the channel and its sender are deploy config.
 */
export interface NotificationPrefs {
  /** Every address a notification goes to, in the order saved; empty for no notifications. */
  to: string[];
}

/**
 * Where a reader is sent in place of Kestrel's own page (SPEC §7): after their signup is
 * accepted, and after they confirm. Each is a web address on the publisher's own site, or
 * null to keep Kestrel's page for that step. They apply to every signup, from the subscribe
 * page and an embedded form alike, and nothing about the reader is added to either.
 */
export interface SubscribeSettings {
  /** In place of "Check your inbox"; null keeps Kestrel's page. */
  after_subscribe_url: string | null;
  /** In place of "You're subscribed"; null keeps Kestrel's page. */
  after_confirm_url: string | null;
}

/** The editable preferences, resolved: a concrete template and confirmation copy, never a blank. */
/** What the home page shows (SPEC §5). */
export interface HomeView {
  /** Whether the home page lists the latest posts. False makes it the subscribe form alone,
   *  for a publication whose posts are read on its own website. True until turned off. */
  show_posts: boolean;
}

export interface SettingsView {
  test_recipients: string[];
  publication: PublicationView;
  /** The template in effect: the publisher's own, or the built-in one they follow. */
  email_template: string;
  /**
   * Whether the template follows a built-in one (SPEC §9), which changes as Kestrel is
   * upgraded; false once a template of the publisher's own is saved, which never does.
   */
  email_template_is_built_in: boolean;
  /** The built-in template followed, or, on a template of the publisher's own, the one they
   *  last followed, which a reset goes back to. */
  email_template_built_in: BuiltInTemplate;
  /** Each built-in template's text, as this release ships it. */
  email_template_built_ins: Record<BuiltInTemplate, string>;
  confirmation_email: ConfirmationEmailCopy;
  confirmation_email_default: ConfirmationEmailCopy;
  notifications: NotificationPrefs;
  home: HomeView;
  subscribe: SubscribeSettings;
  /**
   * The publication's time zone (SPEC §9), an IANA name such as `America/New_York`: the clock
   * its readers keep. Null until someone sets it, and while it is null nothing can be
   * scheduled or sent.
   */
  time_zone: string | null;
  /** The zone's name for people, "Eastern Time", from the runtime's locale data; null with no zone. */
  time_zone_label: string | null;
}

/**
 * The providers the local send simulation can model (SPEC §10): `ses` takes its traits and
 * failures from the real adapter, and `generic` is a small-batch provider paced to be watched,
 * the one profile whose provider refuses a reader once and takes them on the retry.
 */
export const SIMULATION_PROFILES = ["generic", "ses"] as const;
export type SimulationProfile = (typeof SIMULATION_PROFILES)[number];

/** Which of a provider's failures the simulation injects: a real provider's mix, or none for a clean demo. */
export const SIMULATION_FAULTS = ["realistic", "none"] as const;
export type SimulationFaults = (typeof SIMULATION_FAULTS)[number];

/** The SES account states a local server can stand in for, from `SIMULATE_ACCOUNT`. */
export const SIMULATED_ACCOUNTS = [
  "sandbox",
  "pending",
  "denied",
  "production",
  "permission",
] as const;
export type SimulatedAccount = (typeof SIMULATED_ACCOUNTS)[number];

/**
 * The refusals of one send's own email a local server's simulated SES can answer with
 * (`SIMULATE_SENDS=ses:bad_request` or `ses:rejected`), each an SES error response the real
 * adapter reads (SPEC §10, §12): a list request refused as invalid in words that name no one,
 * or the message rejected for its content. Neither is the account's, so no other send waits.
 */
export const SIMULATED_SEND_REFUSALS = ["bad_request", "rejected"] as const;
export type SimulatedSendRefusal = (typeof SIMULATED_SEND_REFUSALS)[number];

/**
 * The refusals of the account a local server's simulated SES can answer every email with
 * (`SIMULATE_SENDS=ses:refuse=<cause>`), each one an SES error response the real adapter
 * reads as that cause (SPEC §10, §13). Every refusing cause but a missing sending pool, which
 * SES reports only in a bulk entry's result, not as an error.
 */
export const SIMULATED_REFUSALS = [
  "credentials",
  "opt_in",
  "configuration",
  "sender",
  "mail_from",
  "paused",
  "set_paused",
  "suspended",
  "unsupported",
] as const satisfies readonly RefusingCause[];

/** The account problems a local server can stand in for, each one the account check finds (SPEC §13). */
export const SIMULATED_ACCOUNT_PROBLEMS = [
  "set_missing",
  "set_paused",
  "key_rejected",
  "sending_disabled",
  "shutdown",
  "sender_unverified",
  "probation",
] as const;
export type SimulatedAccountProblem = (typeof SIMULATED_ACCOUNT_PROBLEMS)[number];

/**
 * Whether a simulated account's reports reach the app (SPEC §13): `reported` as a working
 * return path does, `unreported` never (`:unreported`, as a path broken anywhere from the
 * configuration set to the webhook), or `wrong_topic` from a topic other than `SNS_TOPIC_ARN`
 * (`:wrong_topic`), which the webhook refuses.
 */
export const SIMULATED_RECEIPTS = ["reported", "unreported", "wrong_topic"] as const;
export type SimulatedReceipts = (typeof SIMULATED_RECEIPTS)[number];

/** The SES account a local server stands in for: its state, whether bounces reach the app, and any problem it has. */
export interface SimulatedAccountView {
  state: SimulatedAccount;
  bounces_routed: boolean;
  /** Whether its reports reach the app (`SimulatedReceipts`). */
  receipts: SimulatedReceipts;
  problem: SimulatedAccountProblem | null;
}

/**
 * The one answer a local server's simulated SES gives every email it would otherwise take, from
 * `SIMULATE_SENDS` (SPEC §10), each an SES error response the real adapter reads: a refusal of
 * the account and its cause (`ses:refuse=<cause>`, or a `SIMULATE_ACCOUNT` problem that stops
 * every email), an outage (`ses:outage`), or a refusal of each send's own email (`ses:bad_request`,
 * every list request invalid in words that name no one, or `ses:rejected`, every post's email
 * rejected for its content). Each kind is spelled as it is after `ses:`, and one field holds it,
 * so two can't be set at once.
 */
export type SimulatedAnswer =
  | { kind: "refuse"; cause: RefusingCause }
  | { kind: "outage" }
  | { kind: SimulatedSendRefusal };

/** The local send simulation a dev server runs, from `SIMULATE_SENDS`; only ever set in local dev. */
export interface SimulationView {
  profile: SimulationProfile;
  faults: SimulationFaults;
  /** What SES answers in place of taking an email (`SimulatedAnswer`); null when it takes them as a working account does. */
  answer: SimulatedAnswer | null;
  /** The SES account it stands in for, from `SIMULATE_ACCOUNT`; null leaves the account unread. */
  account: SimulatedAccountView | null;
}

/**
 * What a local dev server simulates now (`GET` and `POST /api/dev/simulation`, SPEC §10), as
 * the two variables' own values. `off` is a variable left unset.
 */
export interface DevSimulationResponse {
  /** `SIMULATE_SENDS` as the server reads it now. */
  sends: string;
  /** `SIMULATE_ACCOUNT` as the server reads it now. */
  account: string;
  /** Where each value is from: the server's start, or a switch made since. */
  source: { sends: "startup" | "switch"; account: "startup" | "switch" };
  /** The two as the server started with them, which a restart or a reload of the Worker returns to. */
  startup: { sends: string; account: string };
  /** When the switch in force was made, or null while nothing is switched. Anything the app worked out before it (email refusing, a held send) is from the profile before. */
  switched_at: string | null;
  /** The send simulation those values make, as `deployment.simulation` gives it; null for `off` and `not-connected`. */
  simulation: SimulationView | null;
  /** True while the server runs as a deployment with no provider (`not-connected`). */
  not_connected: boolean;
}

/**
 * The email provider a deployment sends through (SPEC §9): `none` while none is connected,
 * when every send is refused; `fake`, named for local development, the tests, or a demo,
 * which records a send and delivers nothing; or a real provider.
 */
export type DeploymentProvider = "none" | "fake" | "ses";

/** The deploy-time configuration, reflected read-only: origins, provider, and whether Access gates the surface. Never a secret. */
export interface DeploymentView {
  provider: DeploymentProvider;
  from_address: string;
  sending_domain: string;
  app_origin: string;
  archive_origin: string;
  archive_base_path: string;
  media_public_base: string;
  aws_region: string;
  access_configured: boolean;
  /** How the reader of this reflection signed in: through Access, or with the local dev token. */
  auth_mode: "access" | "dev";
  build: BuildInfo;
  /** The `From:` a notification to the publisher carries (SPEC §8): `Kestrel` until the publication has a name, then `<publication name> via Kestrel`, over the address of `from_address`. Follows the saved publication name. */
  notify_from: string;
  /** The minimum lead (SPEC §6): every schedule, send now, and reschedule fires at least this long after the request. Never under `MIN_LEAD_FLOOR_MS` or over `MIN_LEAD_CEILING_MS`. */
  min_lead_ms: number;
  /** The local send simulation standing in for a provider, or null: always null once deployed. */
  simulation: SimulationView | null;
  /** True when `provider` is `none` because local dev previews the not-connected state (`SIMULATE_SENDS=not-connected`), whose way out is a restart, not a deploy: always false once deployed. */
  not_connected_preview: boolean;
  /** True on the Workers Free plan's limits (`SUBREQUEST_BUDGET` unset): the import limit, the export's page, and the advice to move to Workers Paid follow it. */
  free_plan_limits: boolean;
}

/** What a notification about a send is about (SPEC §8): it finished, or one of the conditions that need the publisher. */
export type SendNotificationKind =
  | "finished"
  | "refused"
  | "unavailable"
  | "stuck"
  | "wedged"
  | "missed"
  | "no_receipts";

/** What a notification is about (SPEC §8): a send, a signup's confirmation the SES sandbox
 *  refused (`sandbox`, at most one a UTC day), or email not going out (`not_sending`, once an
 *  outage, and `not_sending_held`, the one further when a post is first held after it). */
export type NotificationKind =
  | SendNotificationKind
  | "sandbox"
  | "not_sending"
  | "not_sending_held";

/** What a line of the notification status is about: an event, a test from the settings surface (whose subject is ""), or an import told of before the publisher stopped being told of them, whose subject is its file's name. */
export type NotificationStatusKind = NotificationKind | "test" | "import";

/** How notifications have gone lately, so a channel that stopped working is visible where the destination is set. */
export interface NotificationStatusView {
  /** The last notification delivered (a test counts), or null if none has been. */
  last_sent: { kind: NotificationStatusKind; subject: string; at: number } | null;
  /** The last failed try, when newer than the last delivered one; null otherwise. */
  last_failure: {
    kind: NotificationStatusKind;
    subject: string;
    at: number;
    error: string;
  } | null;
}

/** What a save of the template or identity would touch, read before saving. */
export interface InUseView {
  /** Every scheduled send, soonest first, each as its own view: what the save would re-make (SPEC §9). */
  sends: SendView[];
  /** When a save stops being refused for the lead (ms since epoch), or null when it isn't. */
  retry_after: number | null;
  identity_fields: IdentityField[];
}

export interface SettingsResponse {
  settings: SettingsView;
  deployment: DeploymentView;
  in_use: InUseView;
  notification_status: NotificationStatusView;
}

/**
 * PUT /api/settings: any subset of the editable preferences, plus `remake`, the ids of the
 * scheduled sends the client acknowledges the save will re-make (SPEC §9).
 */
export interface SettingsPatchBody {
  test_recipients?: string[];
  publication?: Partial<Pick<PublicationView, "name" | "tagline" | "website" | "address">>;
  /** The template's HTML. A built-in template's own text follows that one (SPEC §9). */
  email_template?: string;
  /** Follow this built-in template, in place of any template saved (SPEC §9). Not with `email_template`. */
  email_template_built_in?: BuiltInTemplate;
  confirmation_email?: Partial<ConfirmationEmailCopy>;
  notifications?: Partial<NotificationPrefs>;
  home?: Partial<HomeView>;
  /** Each address a web address, or null (or "") to keep Kestrel's page for that step. */
  subscribe?: Partial<SubscribeSettings>;
  /** An IANA zone name the runtime knows. It can be changed but not cleared. */
  time_zone?: string;
  remake?: string[];
}

/** PUT /api/settings: the settings as stored, the template's advisory warnings, and the scheduled sends the save re-made. */
export interface SettingsSavedResponse {
  settings: SettingsView;
  warnings: string[];
  remade: SendView[];
  /**
   * When the save changed the time zone, one entry per scheduled send, by id, saying it keeps
   * its moment and how that moment now reads (SPEC §9); empty otherwise. Information to show
   * or relay as it stands, never a question.
   */
  time_zone_readings: TimeZoneReading[];
}

/** What a zone change says about one scheduled send: which send, and the sentence. */
export interface TimeZoneReading {
  send_id: string;
  /** "Your scheduled post stays at the same moment, now Fri Nov 13, 8:00 AM Central Time.
   *  Move it if you meant 9:00 AM." Text to show or relay, never to parse. */
  message: string;
}

/** POST and DELETE /api/settings/logo: the settings as stored and the scheduled sends the change re-made. */
export interface LogoResponse {
  settings: SettingsView;
  remade: SendView[];
}

/** POST /api/settings/template/test: a sample post through the saved template, to each recipient. */
export interface TemplateTestResponse {
  sent: number;
  total: number;
  /** The recipients the provider didn't accept, in the order asked; empty when all were sent. */
  failed: string[];
  /** Why each address in `failed` wasn't sent, in the same order. */
  not_sent: TemplateTestMiss[];
  provider: string;
  recipients: string[];
  subject: string;
  warnings: string[];
}

/** One saved address a notification or a test didn't reach, with the channel's words. */
export interface NotificationTestMiss {
  email: string;
  error: string;
}

/**
 * The channel's words for the addresses a notification or a test missed, as the settings
 * surface shows them: the words alone when notifications go to one address, and each led by
 * its address when they go to several, so the publisher can tell which to fix. One
 * definition, so the status line the editor paints after a test reads as the one the server
 * records.
 */
export function missedAddresses(
  to: readonly string[],
  missed: readonly NotificationTestMiss[],
): string {
  if (to.length === 1 && missed.length === 1) {
    return missed[0]?.error ?? "";
  }
  return missed.map((m) => `${m.email}: ${m.error}`).join("; ");
}

/** POST /api/settings/notifications/test: a sample notification to every saved address, through the provider. */
export interface NotificationTestResponse {
  /** Every saved address it was sent to, in the order saved. */
  to: string[];
  /** The addresses the provider refused, each with its words; empty when every one got it. */
  failed: NotificationTestMiss[];
}

/** POST /api/settings/notifications/alert-test: one `alert.sending` log line with cause `test` (SPEC §12), so the operator can prove a Cloudflare Monitor on it end to end. Nothing else happens: no state changes and no email goes out. */
export interface AlertTestResponse {
  /** The event logged. */
  event: "alert.sending";
  /** The cause it carries. */
  cause: "test";
  /** When it was logged (ms since epoch). */
  at: number;
}

/** The 409 a template or identity save gets until the client acknowledges the sends it re-makes (SPEC §9). */
export interface RemakeRequiredError {
  error: "remake_required";
  message: string;
  sends: SendView[];
}

/** The 409 a template or identity save gets while a scheduled send is about to fire (SPEC §9). */
export interface RemakeTooCloseError {
  error: "remake_too_close";
  message: string;
  /** When a save stops being refused (ms since epoch). */
  retry_after: number;
  sends: SendView[];
}
