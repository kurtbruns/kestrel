/** Public, token-scoped reader routes: subscribe, confirm, unsubscribe. The subscribe page
 *  takes signups only while email is working (SPEC §7, §13): with no provider connected, or
 *  before the provider has taken an email, it says signups aren't open yet, and while the
 *  provider refuses the account it says they're paused, the same way for every address. */

import { isValidEmail, normalizeEmail } from "../../shared/email";
import type { SignupsState } from "../../shared/provider";
import type { PublicSubscribeResponse } from "../../shared/subscribers";
import * as subscribers from "../db/subscribers";
import type { Config } from "../env";
import { mediaTypeOf, optString, readForm, readJsonObject } from "../lib/body";
import {
  CLEAR_CONFIRM_BROWSER_COOKIE,
  newConfirmBrowserValue,
  readConfirmBrowserCookie,
  setConfirmBrowserCookie,
} from "../lib/confirm_browser";
import { json } from "../lib/errors";
import { escapeHtml, escapeHtmlAttr } from "../lib/html";
import { log } from "../lib/log";
import {
  archiveLink,
  asksForHtml,
  pageTitle,
  type ReaderBanner,
  type ReaderIdentity,
  readerPage,
  signupsClosedHtml,
  siteDescription,
  subscribeFormHtml,
} from "../lib/page";
import type { RequestContext } from "../router";
import { readSignups } from "../services/sending";
import {
  type ConfirmLinkState,
  confirmLinkState,
  confirmSubscription,
  isAskingBrowser,
  requestSubscription,
} from "../services/subscriptions";
import {
  archiveHomeUrl,
  devDashboardUrl,
  landingForward,
  readerIdentity,
  readerMessage,
  readerSetup,
} from "./reader";

function wantsHtml(c: RequestContext): boolean {
  const ct = c.req.headers.get("content-type") ?? "";
  return (
    asksForHtml(c.req) ||
    ct.includes("application/x-www-form-urlencoded") ||
    ct.includes("multipart/form-data")
  );
}

/**
 * The address a subscribe request carries, read only from its body: a JSON object's `email`,
 * or the form's `email` field. Never from the query string, since a URL is recorded by the
 * edge, sent on as a Referer, and kept by caches, and a reader's address belongs in none of
 * them. `null` when the body carries none; a JSON body of the wrong shape is a 400 naming
 * what is wrong, the same for every address.
 */
async function readEmail(c: RequestContext): Promise<string | null> {
  const type = mediaTypeOf(c.req);
  if (type === "application/json") {
    return optString(await readJsonObject(c, { optional: true }), "email") ?? null;
  }
  if (type === "application/x-www-form-urlencoded" || type === "multipart/form-data") {
    const v = (await readForm(c.req)).get("email");
    return typeof v === "string" ? v : null;
  }
  return null;
}

async function readToken(c: RequestContext): Promise<string> {
  const q = c.url.searchParams.get("token");
  if (q) {
    return q;
  }
  const ct = c.req.headers.get("content-type") ?? "";
  if (ct.includes("form")) {
    try {
      const f = await c.req.formData();
      const v = f.get("token");
      if (typeof v === "string") {
        return v;
      }
    } catch {
      /* ignore */
    }
  }
  return "";
}

/** `res` setting or clearing the confirm cookie (SPEC §7), and so never kept by a cache, which
 *  could hand one browser's value to another. */
function withConfirmCookie(res: Response, cookie: string): Response {
  res.headers.append("set-cookie", cookie);
  res.headers.set("cache-control", "no-store");
  return res;
}

/** A headline that names the publication when it has a name ("Subscribe to Birds") and
 *  reads whole without one ("Subscribe"), so no page shows a name the publisher didn't
 *  choose (SPEC §9). */
function toPublication(action: string, name: string): string {
  return name ? `${action} to ${name}` : action;
}

/** Wrap a subscribe-flow body in the branded reader shell (no masthead CTA — the
 *  reader is already here). Never served stale, since whether it takes signups can change
 *  at any moment (SPEC §7). */
function subscribePage(
  c: RequestContext,
  identity: ReaderIdentity,
  mainHtml: string,
  status = 200,
): Response {
  return readerPage({
    identity,
    homeUrl: `${c.config.appOrigin}/`,
    title: pageTitle("Subscribe", identity.name),
    mainHtml,
    devDashboardUrl: devDashboardUrl(c.config),
    status,
    fresh: true,
    // A subscribe link is shared to win readers, so it previews as the publication.
    describe: siteDescription(identity, `${c.config.appOrigin}/subscribe`),
  });
}

/** The subscribe form, in the identity given (Settings' preview passes its own read). */
export function subscribeFormPage(c: RequestContext, identity: ReaderIdentity): Response {
  const lede = identity.tagline
    ? escapeHtml(identity.tagline)
    : "Get the next post delivered to your inbox.";
  const main =
    `<h1 class="r-h1">${escapeHtml(toPublication("Subscribe", identity.name))}</h1>` +
    `<p class="r-lead">${lede}</p>` +
    subscribeFormHtml();
  return subscribePage(c, identity, main);
}

/** The form again, for an address that doesn't parse. */
export function subscribeNotAnEmailPage(c: RequestContext, identity: ReaderIdentity): Response {
  const main =
    `<h1 class="r-h1">That doesn’t look like an email</h1>` +
    `<p class="r-lead">Please check the address and try again.</p>` +
    subscribeFormHtml();
  return subscribePage(c, identity, main, 400);
}

/**
 * The subscribe page before email is working (SPEC §7, §13): no provider connected, or none
 * proven yet. No form, since an address taken now might never be sent its confirmation.
 * Every request gets it alike, so it says nothing about the list.
 */
export function subscribeNotOpenPage(
  c: RequestContext,
  identity: ReaderIdentity,
  status = 200,
): Response {
  return subscribePage(c, identity, signupsClosedHtml("not_open"), status);
}

/**
 * The subscribe page while the provider refuses the account (SPEC §7): no form, since no
 * confirmation can go. Every request gets it alike, so it says nothing about the list.
 */
export function subscribePausedPage(
  c: RequestContext,
  identity: ReaderIdentity,
  status = 200,
): Response {
  return subscribePage(c, identity, signupsClosedHtml("paused"), status);
}

/** The closed subscribe page for a signups state other than open. */
function closedPage(
  c: RequestContext,
  identity: ReaderIdentity,
  signups: Exclude<SignupsState, "open">,
  status = 200,
): Response {
  return signups === "paused"
    ? subscribePausedPage(c, identity, status)
    : subscribeNotOpenPage(c, identity, status);
}

/**
 * The one answer every subscribe request gets, whatever the address's state (SPEC §7). It
 * shows the reader the address they typed, so a typo shows; that address came with the
 * request, so the page says nothing about the list.
 */
export function subscribeCheckInboxPage(
  c: RequestContext,
  identity: ReaderIdentity,
  email: string,
): Response {
  const main =
    `<h1 class="r-h1">Check your inbox to finish subscribing</h1>` +
    `<p class="r-lead">Please click the link in the email we just sent to <strong>${escapeHtml(email)}</strong>.</p>`;
  return subscribePage(c, identity, main);
}

export async function subscribeForm(c: RequestContext): Promise<Response> {
  const [identity, signups] = await Promise.all([
    readerIdentity(c, c.config),
    readSignups(c.env.DB, c.config),
  ]);
  return signups === "open" ? subscribeFormPage(c, identity) : closedPage(c, identity, signups);
}

export async function subscribe(c: RequestContext): Promise<Response> {
  const signups = await readSignups(c.env.DB, c.config);
  if (signups !== "open") {
    // Refused before the address is read, so no address is stored or even looked at, and
    // every request gets the same answer (SPEC §7, §13). Logged, so the operator can see
    // readers arriving while signups are closed.
    const connected = c.config.provider !== "none";
    if (connected) {
      log.warn("subscribe.closed", { signups });
    } else {
      log.warn("subscribe.not_connected");
    }
    if (!wantsHtml(c)) {
      return json(
        connected
          ? {
              error: "signups_closed",
              message:
                signups === "paused"
                  ? "This newsletter can't send confirmation emails right now. Please try again later."
                  : "This newsletter isn't taking subscribers yet.",
            }
          : {
              error: "provider_not_connected",
              message: "This newsletter isn't taking subscribers yet.",
            },
        503,
      );
    }
    return closedPage(c, await readerIdentity(c, c.config), signups, 503);
  }
  const raw = await readEmail(c);
  const email = raw ? normalizeEmail(raw) : "";
  if (!email || !isValidEmail(email)) {
    if (!wantsHtml(c)) {
      return json({ error: "bad_request", message: "a valid email is required" }, 400);
    }
    return subscribeNotAnEmailPage(c, await readerIdentity(c, c.config));
  }
  // Every submission gives its browser a fresh value, whatever the address's state, so the
  // answer stays the same for every address; the link that goes out, if one does, is bound to
  // it, and opening that link in this browser confirms at once (SPEC §7).
  const browserValue = newConfirmBrowserValue();
  const cookie = setConfirmBrowserCookie(browserValue);
  // Subscribing, and any confirmation, happen after the answer has gone: the answer, and
  // how long it takes, must not depend on the address's state (SPEC §7). A refusal is
  // logged and changes nothing, so the reader can simply submit again.
  c.ctx.waitUntil(
    requestSubscription(c, email, true, browserValue).catch((err: unknown) => {
      // The error's kind, not its text, which may carry the address being subscribed.
      log.error("subscribe.failed", { name: err instanceof Error ? err.name : typeof err });
    }),
  );
  // One answer for every address, so a request can't learn whether it is subscribed,
  // pending, suppressed, or new.
  if (!wantsHtml(c)) {
    const body: PublicSubscribeResponse = { status: "check_inbox" };
    return withConfirmCookie(json(body), cookie);
  }
  // The publisher's own page in place of "Check your inbox", when they set one (SPEC §7): the
  // same forwarding page for every address, to the address as saved, carrying the cookie as
  // the page would. Only this branch forwards: a request that asked for JSON got JSON above.
  const { identity, landing } = await readerSetup(c);
  return withConfirmCookie(
    landing.afterSubscribe
      ? landingForward(landing.afterSubscribe)
      : subscribeCheckInboxPage(c, identity, email),
    cookie,
  );
}

/**
 * Opening a confirm link (I1, SPEC §7). In the browser that asked for it, the one holding the
 * cookie whose hash the link was armed with, that is consent: it confirms at once and clears
 * the cookie. Anywhere else it shows the Confirm button and changes nothing, since mail
 * scanners open every link in a message and only the owner's act is consent.
 */
export async function confirmLanding(c: RequestContext): Promise<Response> {
  const token = c.url.searchParams.get("token") ?? "";
  const state = await confirmLinkState(c.env.DB, token);
  if (state.kind !== "ready") {
    return confirmAnswer(c, state, token);
  }
  const browserValue = readConfirmBrowserCookie(c.req);
  if (browserValue && (await isAskingBrowser(state.subscriber, browserValue))) {
    const ip = c.req.headers.get("cf-connecting-ip");
    const after = await confirmSubscription(c.env.DB, token, ip, "link");
    return withConfirmCookie(await confirmAnswer(c, after, token), CLEAR_CONFIRM_BROWSER_COOKIE);
  }
  log.info("subscribe.confirm_page", { reason: browserValue ? "mismatch" : "no_cookie" });
  return confirmAnswer(c, state, token);
}

/** The Confirm button's POST: the owner's deliberate press records consent. */
export async function confirm(c: RequestContext): Promise<Response> {
  const token = await readToken(c);
  const ip = c.req.headers.get("cf-connecting-ip");
  return confirmAnswer(c, await confirmSubscription(c.env.DB, token, ip, "button"), token);
}

/**
 * What a reader gets for a confirm link's state (SPEC §7). Confirmed, and with the publisher's
 * own page set, they are sent there in place of "You're subscribed", whichever way they
 * confirmed and whether just now or on an earlier visit. Every other state keeps its page,
 * since each says something the publisher's page can't know.
 */
async function confirmAnswer(
  c: RequestContext,
  state: ConfirmLinkState,
  token: string,
): Promise<Response> {
  const setup = await readerSetup(c);
  if (state.kind === "confirmed" && setup.landing.afterConfirm) {
    return landingForward(setup.landing.afterConfirm);
  }
  return confirmStatePage(c, state, token, setup.identity);
}

/** A confirm page's state: a link's state, or a preview's sample of one. */
export type ConfirmPageState =
  | { kind: "ready" | "confirmed" | "expired"; subscriber: { email: string } }
  | Extract<ConfirmLinkState, { kind: "invalid" }>;

/** The page a confirm link's state shows. Settings' preview passes a sample state. */
export async function confirmStatePage(
  c: RequestContext,
  state: ConfirmPageState,
  token: string,
  known?: ReaderIdentity,
): Promise<Response> {
  const identity = known ?? (await readerIdentity(c, c.config));
  switch (state.kind) {
    case "ready": {
      // The masthead names whose list the reader is joining, so a link that opens from an
      // email can't read as anyone's; the heading says only what is left to do.
      return readerMessage(
        c,
        {
          title: "Confirm your subscription",
          // The last step, said plainly, so a reader who just pressed the email's button
          // doesn't take this page for the end (SPEC §7).
          headline: "Finish subscribing",
          ledeHtml: `Click the button below to finish subscribing <strong>${escapeHtml(state.subscriber.email)}</strong>.`,
          afterHtml:
            `<form class="r-form" method="post" action="/confirm">` +
            `<input type="hidden" name="token" value="${escapeHtmlAttr(token)}">` +
            `<button class="r-btn" type="submit">Confirm subscription</button></form>`,
        },
        identity,
      );
    }
    case "confirmed":
      return readerMessage(
        c,
        {
          title: "Subscribed",
          headline: "You’re subscribed",
          ledeHtml: `Thanks for confirming <strong>${escapeHtml(state.subscriber.email)}</strong>. The next post will land in your inbox.`,
          afterHtml: archiveLink(archiveHomeUrl(c.config), "Browse the archive"),
        },
        identity,
      );
    case "expired":
      // A fresh link goes through the ordinary subscribe path, cooldown and all.
      return readerMessage(
        c,
        {
          title: "Link expired",
          headline: "This link has expired",
          ledeHtml: `Confirmation links only work for a limited time. We can send a new one to <strong>${escapeHtml(state.subscriber.email)}</strong>.`,
          afterHtml:
            `<form class="r-form" method="post" action="/subscribe">` +
            `<input type="hidden" name="email" value="${escapeHtmlAttr(state.subscriber.email)}">` +
            `<button class="r-btn" type="submit">Send a new link</button></form>`,
          status: 410,
        },
        identity,
      );
    case "invalid":
      return readerMessage(
        c,
        {
          title: "Invalid link",
          headline: "This link is invalid",
          ledeHtml: `<a href="/subscribe">Subscribe again</a> to get a new one.`,
          status: 400,
        },
        identity,
      );
  }
}

/** An unsubscribe link that matches no subscriber: most often one cut short when it
 *  was copied, so the page points at a link that works. */
export function unsubscribeInvalidPage(c: RequestContext): Promise<Response> {
  return readerMessage(c, {
    title: "Invalid link",
    eyebrow: "Unsubscribe",
    headline: "This link is invalid",
    ledeHtml:
      "It may be incomplete. The unsubscribe link at the bottom of any email from the newsletter will work.",
    status: 400,
  });
}

/** The page once an address is off the list, whether it just left or already had. A
 *  test walks through it too, with a sample address under the test banner. */
export function unsubscribedPage(
  c: RequestContext,
  email: string,
  banner?: ReaderBanner,
): Promise<Response> {
  return readerMessage(c, {
    title: "Unsubscribed",
    eyebrow: "Unsubscribe",
    headline: "You’re unsubscribed",
    ledeHtml: `<strong>${escapeHtml(email)}</strong> won’t receive further emails.`,
    banner,
  });
}

/** The page that asks before unsubscribing, its button posting to `action`. A test
 *  shows the same page with a sample address under the test banner. */
export async function unsubscribeAskPage(
  c: RequestContext,
  email: string,
  action: string,
  banner?: ReaderBanner,
): Promise<Response> {
  const identity = await readerIdentity(c, c.config);
  // The button wears the reader ink, not a danger red: leaving is what the reader came
  // here to do, and the reader palette has no alarm color.
  return readerMessage(
    c,
    {
      title: "Unsubscribe",
      eyebrow: "Unsubscribe",
      headline: identity.name ? `Unsubscribe from ${identity.name}?` : "Unsubscribe?",
      ledeHtml: `We’ll stop sending the newsletter to <strong>${escapeHtml(email)}</strong>.`,
      afterHtml:
        `<form class="r-form" method="post" action="${escapeHtmlAttr(action)}">` +
        `<button class="r-btn" type="submit">Unsubscribe</button></form>`,
      banner,
    },
    identity,
  );
}

/** The query the unsubscribe link of a test email or a preview carries in place of a
 *  subscriber's token: neither is a list send, so the link carries no subscriber's token
 *  and has no one to unsubscribe, even when a test goes to a subscribed address. Built
 *  here, beside the route that answers it, so the link they carry and the page it opens
 *  can't drift apart. */
const TEST_UNSUBSCRIBE_PARAM = "test";

/** The unsubscribe link a test email (post and template tests alike) and the editor's
 *  preview carry. */
export function testUnsubscribeUrl(config: Config): string {
  return `${config.appOrigin}/unsubscribe?${TEST_UNSUBSCRIBE_PARAM}=1`;
}

/** A request that carries the test marker and no token. A real token always wins, so
 *  the marker can never stand between a subscriber and leaving. */
function isTestUnsubscribe(c: RequestContext, token: string): boolean {
  return token === "" && c.url.searchParams.get(TEST_UNSUBSCRIBE_PARAM) === "1";
}

/** What a test shows in place of the recipient's address. Never the address the test
 *  went to: the link carries none, and putting one in a URL would leak it. */
const TEST_UNSUBSCRIBE_EMAIL = "reader@example.com";

/** The strip over every page a test's unsubscribe link walks through, so the real
 *  pages can be shown without anyone mistaking them for a real unsubscribe. */
const TEST_UNSUBSCRIBE_BANNER: ReaderBanner = {
  tag: "Test",
  text: "This is the page a subscriber sees. Nothing here changes anyone’s subscription.",
};

export async function unsubscribeLanding(c: RequestContext): Promise<Response> {
  const token = c.url.searchParams.get("token") ?? "";
  // A test or a preview opens the page a subscriber sees, so the publisher proofs the
  // real thing (SPEC §7), with a sample address and its button posting back as a test.
  if (isTestUnsubscribe(c, token)) {
    return unsubscribeAskPage(
      c,
      TEST_UNSUBSCRIBE_EMAIL,
      `/unsubscribe?${TEST_UNSUBSCRIBE_PARAM}=1`,
      TEST_UNSUBSCRIBE_BANNER,
    );
  }
  const row = await subscribers.getByUnsubToken(c.env.DB, token);
  if (!row) {
    return unsubscribeInvalidPage(c);
  }
  if (row.status === "unsubscribed") {
    return unsubscribedPage(c, row.email);
  }
  return unsubscribeAskPage(c, row.email, `/unsubscribe?token=${encodeURIComponent(token)}`);
}

export async function unsubscribe(c: RequestContext): Promise<Response> {
  const token = await readToken(c);
  // The test page's button, or a mail client's own Unsubscribe button on a test email
  // (RFC 8058). It changes nothing and answers as a success would: a person gets the
  // page a subscriber would, under the test banner, and a client reports no error.
  if (isTestUnsubscribe(c, token)) {
    return wantsHtml(c)
      ? unsubscribedPage(c, TEST_UNSUBSCRIBE_EMAIL, TEST_UNSUBSCRIBE_BANNER)
      : new Response("test email", { status: 200 });
  }
  const row = await subscribers.unsubscribeByToken(c.env.DB, token);
  if (!row) {
    return wantsHtml(c)
      ? unsubscribeInvalidPage(c)
      : new Response("invalid token", { status: 400 });
  }
  // A mail client's one-click POST (RFC 8058) is form-encoded, so it gets the page as a
  // person does, a 200 either way; only a request that is neither a form nor asks for HTML
  // gets the plain text.
  return wantsHtml(c)
    ? unsubscribedPage(c, row.email)
    : new Response("unsubscribed", { status: 200 });
}
