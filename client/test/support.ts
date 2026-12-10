// Support for client specs: a scripted fetch that stands in for the HTTP API, the fixtures
// several specs share, and a few DOM helpers. The seam is fetch itself, so the real api()
// runs over the script (credential attached, 401 routed, errors shaped) and a view test
// exercises the same code the browser does, with only the network replaced. The scripted
// send server over it is `send_server.ts`. Imported by specs only; never part of the bundle.

import { vi } from "vitest";
import {
  BUILT_IN_TEMPLATES,
  builtInTemplateHtml,
  DEFAULT_TEMPLATE_NAME,
  isBuiltInTemplateName,
} from "../../shared/email_templates";
import type { ProviderStatusView } from "../../shared/provider";
import type { SendActorsRow, SendSummary } from "../../shared/sends";
import type {
  DeploymentView,
  SettingsPatchBody,
  SettingsResponse,
  SettingsView,
} from "../../shared/settings";
import { unmount } from "../lifecycle";
import { appState } from "../state";

/** One request the script saw. `url` is absolute against a placeholder origin. */

/** The publication's zone in `settingsResponse`, which the specs' browser keeps too. */
export const HOME_ZONE = "America/New_York";

export interface FakeCall {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
  /** A multipart body (an upload), as sent. */
  form: FormData | null;
}

/** A request handed to a route's reply, with its JSON body parsed on demand. */
export interface FakeRequest extends FakeCall {
  json(): unknown;
}

/**
 * A scripted endpoint: method (GET by default) + path (exact, or a pattern) → what it
 * answers, as a value (sent as JSON), a Response, or a promise of either (to hold a reply
 * open while the spec does something mid-flight).
 */
export interface FakeRoute {
  method?: string;
  path: string | RegExp;
  reply: (req: FakeRequest) => unknown;
}

export interface FakeApi {
  /** Every request, in order, whether or not a route matched. */
  calls: FakeRequest[];
  /** Requests no route matched; they were answered 404. Assert this is empty. */
  unhandled: FakeRequest[];
  /** Put the real fetch back. */
  restore(): void;
}

const ORIGIN = "http://kestrel.test";

/** A JSON response with a status; what a route reply is wrapped in unless it returns a Response. */
export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Replace the global fetch with a script for the duration of a test. Routes are tried in
 * order; the first whose method and path match answers. A request carrying a signal is cut
 * off the way the real fetch cuts it off: an AbortError, at once if already aborted, or the
 * moment it aborts while the reply is pending. Call `restore()` in afterEach.
 */
export function fakeApi(routes: FakeRoute[]): FakeApi {
  const previous = globalThis.fetch;
  const calls: FakeRequest[] = [];
  const unhandled: FakeRequest[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, ORIGIN);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : null;
    const call: FakeRequest = {
      method,
      url,
      headers: new Headers(init?.headers),
      body,
      form: init?.body instanceof FormData ? init.body : null,
      json: () => (body ? JSON.parse(body) : null),
    };
    calls.push(call);
    const route = routes.find(
      (r) =>
        (r.method ?? "GET").toUpperCase() === method &&
        (typeof r.path === "string" ? r.path === url.pathname : r.path.test(url.pathname)),
    );
    if (!route) {
      unhandled.push(call);
      return jsonResponse({ error: `no fake route for ${method} ${url.pathname}` }, 404);
    }
    const signal = init?.signal ?? null;
    const aborted = () => new DOMException("The operation was aborted.", "AbortError");
    if (signal?.aborted) {
      throw aborted();
    }
    const replied = Promise.resolve(route.reply(call));
    const out = signal
      ? await Promise.race([
          replied,
          new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(aborted()), { once: true }),
          ),
        ])
      : await replied;
    return out instanceof Response ? out : jsonResponse(out);
  };
  return {
    calls,
    unhandled,
    restore() {
      globalThis.fetch = previous;
    },
  };
}

/** Let queued promises and zero-delay timers run. Needs real timers; with fake ones, advance them instead. */
export async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// The sidebar brand as the page ships it, before any spec's settings repaint it.
const BRAND = ["brandName", "brandTagline", "brandLogo"].map((id) => {
  const el = document.getElementById(id);
  return { id, html: el?.innerHTML ?? "", hidden: el?.hidden ?? false, cls: el?.className ?? "" };
});

/**
 * Tear down whatever is mounted and put the shell back as the page loads it, without
 * replacing the shell's root elements, which the shell module holds by reference: the
 * view and toast roots emptied, any dialog or stray frame a spec left on the body gone,
 * the sidebar brand as shipped, and no settings payload (a view that saves settings
 * writes it, and the brand and several views read it).
 */
export function resetShell(): void {
  unmount();
  for (const id of ["app", "toasts"]) {
    const el = document.getElementById(id);
    if (el) {
      el.innerHTML = "";
    }
  }
  for (const el of document.querySelectorAll(".modal, .modal-backdrop, dialog, body > iframe")) {
    el.remove();
  }
  for (const b of BRAND) {
    const el = document.getElementById(b.id);
    if (el) {
      el.innerHTML = b.html;
      el.hidden = b.hidden;
      el.className = b.cls;
    }
  }
  appState.appConfig = null;
}

// The same DOM and lifecycle helpers the modules use, re-exported so a spec reads like the
// code it tests: a view is mounted the way the router mounts it.
export { mount, mounted, unmount } from "../lifecycle";
export { $, $$ } from "../ui/dom";

/** Hide or show the tab the way the browser does: `document.hidden`, then the event. */
export function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Drop what `setHidden` set, quietly (no event), so the document reads as it loaded. */
export function restoreHidden(): void {
  delete (document as { hidden?: boolean }).hidden;
}

/** A clipboard that records what is copied; `vi.unstubAllGlobals()` in afterEach puts it back. */
export function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  return writeText;
}

/**
 * The browser's editing commands, which happy-dom lacks: `insertText` and `delete` edit the
 * focused textarea's selection and fire `input`, as a browser does when it records an undo
 * step. Returns each command run, by name and text; `unstubEditingCommands()` in afterEach
 * takes it away again.
 */
export function stubEditingCommands(): [string, string | undefined][] {
  const ran: [string, string | undefined][] = [];
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value(command: string, _ui: boolean, text?: string): boolean {
      const ta = document.activeElement;
      if (
        !(ta instanceof HTMLTextAreaElement) ||
        (command !== "insertText" && command !== "delete")
      ) {
        return false;
      }
      ran.push([command, text]);
      ta.setRangeText(
        command === "insertText" ? (text ?? "") : "",
        ta.selectionStart,
        ta.selectionEnd,
        "end",
      );
      ta.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: command, data: text ?? null }),
      );
      return true;
    },
  });
  return ran;
}

export function unstubEditingCommands(): void {
  Reflect.deleteProperty(document, "execCommand");
}

/** A ResizeObserver that never fires and reports what is still being watched, since
 *  happy-dom has none; `vi.unstubAllGlobals()` in afterEach puts it back. */
export function stubResizeObserver(): { watching(): Element[] } {
  const watched = new Set<{ el: Element }>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entries: { el: Element }[] = [];
      observe(el: Element) {
        const entry = { el };
        this.entries.push(entry);
        watched.add(entry);
      }
      unobserve() {}
      disconnect() {
        for (const entry of this.entries) {
          watched.delete(entry);
        }
      }
    },
  );
  return { watching: () => [...watched].map((entry) => entry.el) };
}

/**
 * What `GET /api/settings` answers, for a view that reads it: a publication on the dev fake
 * transport, with a template the server would take and nothing scheduled. `settings` and
 * `deployment` merge field by field over those defaults; the rest replaces.
 */
/** GET /api/provider for SES, as an account that hasn't answered yet unless `over` says otherwise. */
export function providerStatus(over: Partial<ProviderStatusView> = {}): ProviderStatusView {
  return {
    provider: "ses",
    state: "unknown",
    unknown_reason: "not_checked",
    review: null,
    review_case: null,
    send_rate: { value: 14, source: "default" },
    account: null,
    configuration_set: null,
    warnings: [],
    checked_at: null,
    sending: { state: "working", since: 0, last_accepted: null, refusal: null },
    receipts: { last_at: null, waiting_since: null, refused_topic: null },
    signups: "open",
    ...over,
  };
}

/** A whole-document template the server would take, for a publication with its own. */
export const CUSTOM_TEMPLATE =
  '<!doctype html><html><head><title>{{ .Post.Subject }}</title></head><body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">out</a></body></html>';

/** The settings fields of a publication whose own template, `html`, is the one in use. */
export function customTemplate(
  html: string = CUSTOM_TEMPLATE,
): Pick<SettingsView, "email_template" | "email_template_name"> {
  return { email_template: html, email_template_name: "custom" };
}

/**
 * PUT /api/settings' answer on the template, as the server stores it. There is one template:
 * `email_template_name` puts that built-in in use; `email_template` text that is a built-in
 * word for word follows that built-in, blank text is the default, and any other text is the
 * publisher's own. The server refuses the name `custom`, any other name, and a name sent with
 * text, so a view that sends one of those fails here.
 */
export function templateAfterPut(
  s: SettingsView,
  body: SettingsPatchBody,
): Pick<SettingsView, "email_template" | "email_template_name"> {
  const name = body.email_template_name;
  const text = body.email_template;
  if (name !== undefined) {
    if (!isBuiltInTemplateName(name)) {
      throw new Error(`templateAfterPut: ${name} is no built-in template's name`);
    }
    if (text !== undefined) {
      throw new Error("templateAfterPut: email_template_name sent together with email_template");
    }
    return { email_template: builtInTemplateHtml(name), email_template_name: name };
  }
  if (text === undefined) {
    return { email_template: s.email_template, email_template_name: s.email_template_name };
  }
  const builtIn = BUILT_IN_TEMPLATES.find((t) => t.html === text);
  if (builtIn) {
    return { email_template: builtIn.html, email_template_name: builtIn.name };
  }
  if (!text.trim()) {
    return {
      email_template: builtInTemplateHtml(DEFAULT_TEMPLATE_NAME),
      email_template_name: DEFAULT_TEMPLATE_NAME,
    };
  }
  return customTemplate(text);
}

export function settingsResponse(
  over: {
    settings?: Partial<SettingsView>;
    deployment?: Partial<DeploymentView>;
  } & Partial<Omit<SettingsResponse, "settings" | "deployment">> = {},
): SettingsResponse {
  const { settings, deployment, ...rest } = over;
  return {
    settings: {
      test_recipients: [],
      publication: { name: "Birds Weekly", tagline: "", website: "", address: "", logo_url: "" },
      home: { show_posts: true },
      // A publication that has picked nothing: it follows the built-in Signed
      // (customTemplate() for one whose own template is in use).
      email_template: builtInTemplateHtml("signed"),
      email_template_name: "signed",
      email_template_built_ins: BUILT_IN_TEMPLATES,
      confirmation_email: { subject: "", body: "", button_label: "", reassurance: "" },
      confirmation_email_default: {
        subject: "Confirm your subscription",
        body: "Click below to confirm.",
        button_label: "Confirm",
        reassurance: "If this wasn't you, ignore this email.",
      },
      notifications: { to: [] },
      subscribe: { after_subscribe_url: null, after_confirm_url: null },
      // A publication that can send: its time zone is set (SPEC §9), and the clock the specs'
      // browser keeps too (client/test/setup.ts), so times read as they do at home.
      time_zone: HOME_ZONE,
      time_zone_label: "Eastern Time",
      ...settings,
    },
    deployment: {
      provider: "fake",
      from_address: "Birds <hello@birds.example>",
      sending_domain: "birds.example",
      app_origin: "https://app.birds.example",
      archive_origin: "https://app.birds.example",
      archive_base_path: "/archive",
      media_public_base: "https://app.birds.example/media",
      aws_region: "",
      access_configured: false,
      auth_mode: "dev",
      notify_from: "Kestrel <hello@birds.example>",
      min_lead_ms: 5 * 60 * 1000,
      simulation: null,
      not_connected_preview: false,
      free_plan_limits: false,
      build: {
        version: "",
        sha: "dev",
        tag: "",
        commit_time: "",
        source_url: "",
      },
      ...deployment,
    },
    notification_status: { last_sent: null, last_failure: null },
    in_use: { sends: [], retry_after: null, identity_fields: ["name"] },
    ...rest,
  };
}

/**
 * A stored send row as a view is built from it (`SendSummary`, and who last took each act on
 * it), for a spec's scripted sends: scheduled an hour from now,
 * to ten recipients, nothing handed off or counted yet. A spec sets in `over` whatever it
 * asserts on, so the value reads where the assertion is.
 */
export type SendRowFixture = SendSummary & Partial<SendActorsRow>;

export function sendSummary(over: Partial<SendRowFixture> = {}): SendRowFixture {
  return {
    id: "x1",
    post_id: "p1",
    status: "scheduled",
    fire_at: Date.now() + 3_600_000,
    subject: "Owls",
    from_name: null,
    recipient_count: 10,
    locked_until: null,
    scheduled_at: Date.now(),
    started_at: null,
    completed_at: null,
    audience_resolved_at: null,
    remade_at: null,
    tested_at: null,
    halt_reason: null,
    halt_cause: null,
    halt_error: null,
    halted_at: null,
    halt_retries: 0,
    halt_retry_at: null,
    progress_at: null,
    c_pending: 0,
    c_in_flight: 0,
    c_accepted: 0,
    c_delivered: 0,
    c_bounced: 0,
    c_complained: 0,
    c_skipped: 0,
    c_unsent: 0,
    scheduled_by: null,
    rescheduled_by: null,
    canceled_by: null,
    resolved_by: null,
    rev: 1,
    ...over,
  };
}

/** A file the page handed the reader: its name and contents. */
export interface SavedFile {
  name: string;
  blob: Blob;
}

/**
 * Record each file the page saves (an object URL clicked through an anchor, `ui/download`)
 * instead of letting that click run. Each object URL is unique and maps to its own blob, so
 * a click is matched to the file it names; a click on any other anchor runs as it would.
 * `vi.restoreAllMocks()` in afterEach puts it back.
 */
export function captureDownloads(): SavedFile[] {
  const saved: SavedFile[] = [];
  const blobs = new Map<string, Blob>();
  let seq = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
    const url = `blob:http://kestrel.test/download-${++seq}`;
    blobs.set(url, b as Blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    blobs.delete(url);
  });
  const click = HTMLAnchorElement.prototype.click;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobs.get(this.href);
    if (blob) {
      saved.push({ name: this.download, blob });
    } else {
      click.call(this);
    }
  });
  return saved;
}

/** Set a field's value the way typing would be seen by the app: value, then an input event. */
export function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
