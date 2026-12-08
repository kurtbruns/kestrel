// Where readers land (SPEC §7): the publisher's own pages in place of Kestrel's after a
// signup is accepted and after a reader confirms, the settings that hold them, and the
// page that forwards a reader there.

import { createExecutionContext, SELF, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createRouter } from "../src/app";
import { updateSettings } from "../src/db/settings";
import * as subs from "../src/db/subscribers";
import { type AppEnv, getConfig } from "../src/env";
import { CONFIRM_LINK_TTL_MS } from "../src/lib/time";
import { resetDatabase, seedConfirmed, sendingWorks } from "./support/fixtures";
import { AUTH, base, JSON_AUTH, readJson } from "./support/http";

const CHECK = "https://example.com/check-your-inbox";
const WELCOME = "https://www.example.org/welcome?from=newsletter";

/** The app's own origin, as this environment is deployed (`APP_ORIGIN`). */
const OWN = getConfig(env as AppEnv).appOrigin;

let seq = 0;
const uniqueEmail = () => `lander-${Date.now()}-${seq++}@example.com`;

beforeEach(async () => {
  await resetDatabase();
  // A live instance: email works, so the public form takes signups.
  await sendingWorks();
});

/** Dispatch through the real router and wait for its background work, since the public
 *  form answers before it subscribes anyone. */
async function route(req: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const e = env as AppEnv;
  const res = await createRouter(getConfig(e)).handle(req, e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function save(subscribe: Record<string, unknown>): Promise<Response> {
  return SELF.fetch(`${base}/api/settings`, {
    method: "PUT",
    headers: JSON_AUTH,
    body: JSON.stringify({ subscribe }),
  });
}

async function saved(): Promise<unknown> {
  const body = await readJson(await SELF.fetch(`${base}/api/settings`, { headers: AUTH }));
  return body.settings.subscribe;
}

/** The public form's own submission: urlencoded, answered as a browser is. */
function formSubscribe(email: string): Promise<Response> {
  return route(
    new Request(`${base}/subscribe`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email }).toString(),
    }),
  );
}

function jsonSubscribe(email: string): Promise<Response> {
  return route(
    new Request(`${base}/subscribe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }),
  );
}

function cookieValue(res: Response): string {
  const match = /^kestrel_confirm=([0-9a-f]{64});/.exec(res.headers.get("set-cookie") ?? "");
  expect(match, "the answer sets the confirm cookie").not.toBeNull();
  return match![1]!;
}

async function tokenFor(email: string): Promise<string> {
  return (await subs.getByEmail(env.DB, email))!.confirm_token!;
}

function openLink(token: string, cookie: string | null): Promise<Response> {
  return route(
    new Request(`${base}/confirm?token=${token}`, {
      headers: cookie ? { cookie: `kestrel_confirm=${cookie}` } : {},
    }),
  );
}

function pressConfirm(token: string): Promise<Response> {
  return route(
    new Request(`${base}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    }),
  );
}

const formAction = (res: Response) =>
  /form-action ([^;]*)/.exec(res.headers.get("content-security-policy") ?? "")?.[1];

const REFRESH = 'http-equiv="refresh"';

/** Asserts `res` is the forwarding page for `address` (as it reads in an attribute), and
 *  returns its body. */
async function expectForwards(res: Response, address: string, host: string): Promise<string> {
  expect(res.status).toBe(200);
  expect(res.headers.get("location")).toBeNull();
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-robots-tag")).toBe("noindex");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(formAction(res)).toBe("'self'");
  const body = await res.text();
  // The address exactly as saved: nothing about the reader is added.
  expect(body).toContain(`<meta http-equiv="refresh" content="0;url=${address}">`);
  expect(body).toContain(`<a href="${address}" rel="noreferrer">Continue to ${host}</a>`);
  expect(body).toContain('<meta name="referrer" content="no-referrer">');
  return body;
}

describe("the landing addresses in the settings (SPEC §7, §9)", () => {
  it("are null until set, saved as the address parses, and cleared by null or an empty string", async () => {
    expect(await saved()).toEqual({ after_subscribe_url: null, after_confirm_url: null });

    const res = await save({
      after_subscribe_url: "  https://Example.com ",
      after_confirm_url: WELCOME,
    });
    expect(res.status).toBe(200);
    const stored = { after_subscribe_url: "https://example.com/", after_confirm_url: WELCOME };
    expect((await readJson(res)).settings.subscribe).toEqual(stored);
    expect(await saved()).toEqual(stored);

    // One field alone leaves the other as it was.
    expect((await save({ after_subscribe_url: null })).status).toBe(200);
    expect(await saved()).toEqual({ after_subscribe_url: null, after_confirm_url: WELCOME });
    expect((await save({ after_confirm_url: "  " })).status).toBe(200);
    expect(await saved()).toEqual({ after_subscribe_url: null, after_confirm_url: null });
  });

  it("refuse anything but an http or https address with a host and no sign-in part, naming the field", async () => {
    const refused = async (subscribe: Record<string, unknown>) => {
      const res = await save(subscribe);
      const body = await readJson(res);
      return [res.status, body.error, body.field, body.message];
    };
    expect(await refused({ after_subscribe_url: "example.com/thanks" })).toEqual([
      400,
      "bad_request",
      "subscribe.after_subscribe_url",
      "Enter a full web address, starting with https:// or http://.",
    ]);
    expect(await refused({ after_confirm_url: "javascript:alert(1)" })).toEqual([
      400,
      "bad_request",
      "subscribe.after_confirm_url",
      "Enter a full web address, starting with https:// or http://.",
    ]);
    expect(await refused({ after_confirm_url: "https://me:pw@example.com/" })).toEqual([
      400,
      "bad_request",
      "subscribe.after_confirm_url",
      "Remove the sign-in part before the @, which every reader would see.",
    ]);
    expect((await refused({ after_confirm_url: 7 })).slice(0, 3)).toEqual([
      400,
      "bad_request",
      "subscribe.after_confirm_url",
    ]);
    expect((await refused({ after_unsubscribe_url: CHECK })).slice(0, 3)).toEqual([
      400,
      "bad_request",
      "subscribe.after_unsubscribe_url",
    ]);
    expect(await saved()).toEqual({ after_subscribe_url: null, after_confirm_url: null });
  });

  it("refuse an address on the app's own origin, where a confirm link would loop", async () => {
    for (const own of [`${OWN}/confirm?token=abc`, `${OWN}/subscribe`, `${OWN}/dashboard/`]) {
      const res = await save({ after_confirm_url: own });
      expect(res.status, own).toBe(400);
      expect(await readJson(res)).toMatchObject({
        field: "subscribe.after_confirm_url",
        message:
          "This is your newsletter’s own address, where readers already get Kestrel’s page. Enter a page on your website, or leave this empty.",
      });
    }
    expect(await saved()).toEqual({ after_subscribe_url: null, after_confirm_url: null });
  });
});

describe("after a signup is accepted (SPEC §7)", () => {
  it("a form's reader is sent to the publisher's page, by a forwarding page that keeps the cookie and is never cached", async () => {
    await save({ after_subscribe_url: CHECK });
    const email = uniqueEmail();
    const res = await formSubscribe(email);
    expect(res.headers.get("set-cookie")).toBe(
      `kestrel_confirm=${cookieValue(res)}; Max-Age=${CONFIRM_LINK_TTL_MS / 1000}; Path=/confirm; HttpOnly; Secure; SameSite=Lax`,
    );
    const body = await expectForwards(res, CHECK, new URL(CHECK).host);
    expect(body).not.toContain(email);
    // The signup itself went ahead as it does behind Kestrel's page.
    expect((await subs.getByEmail(env.DB, email))?.status).toBe("pending");
  });

  it("the forwarding page is the same for every address, so it never says who is subscribed", async () => {
    await save({ after_subscribe_url: CHECK });
    const confirmed = uniqueEmail();
    await seedConfirmed(confirmed);
    const answers = new Set<string>();
    for (const email of [uniqueEmail(), confirmed]) {
      const res = await formSubscribe(email);
      const headers = [...res.headers].map(([k, v]) => [
        k,
        k === "set-cookie" ? v.replace(/=[0-9a-f]{64};/, "=VALUE;") : v,
      ]);
      answers.add(`${res.status} ${JSON.stringify(headers)} ${await res.text()}`);
    }
    expect(answers.size).toBe(1);
  });

  it("a request that asks for JSON is answered in JSON, never redirected", async () => {
    await save({ after_subscribe_url: CHECK, after_confirm_url: WELCOME });
    const res = await jsonSubscribe(uniqueEmail());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await readJson(res)).toEqual({ status: "check_inbox" });
  });

  it("every other outcome keeps Kestrel's page: no address set, a bad address, signups closed", async () => {
    // Only the confirm step has a page of the publisher's: subscribing keeps Kestrel's.
    await save({ after_confirm_url: WELCOME });
    const kept = await formSubscribe(uniqueEmail());
    expect(kept.status).toBe(200);
    const keptBody = await kept.text();
    expect(keptBody).toContain("Check your inbox to finish subscribing");
    expect(keptBody).not.toContain(REFRESH);

    await save({ after_subscribe_url: CHECK });
    const bad = await formSubscribe("not-an-email");
    expect(bad.status).toBe(400);
    const badBody = await bad.text();
    expect(badBody).toContain("That doesn’t look like an email");
    expect(badBody).not.toContain(REFRESH);

    // No email has gone out yet, so signups aren't open.
    await resetDatabase();
    await updateSettings(env.DB, { subscribe: { after_subscribe_url: CHECK } });
    const closed = await formSubscribe(uniqueEmail());
    expect(closed.status).toBe(503);
    const closedBody = await closed.text();
    expect(closedBody).toContain("Signups aren’t open yet");
    expect(closedBody).not.toContain(REFRESH);
  });
});

describe("after a reader confirms (SPEC §7)", () => {
  it("the link, opened in the browser that subscribed, confirms and sends them on, clearing the cookie", async () => {
    await save({ after_confirm_url: WELCOME });
    const email = uniqueEmail();
    const cookie = cookieValue(await formSubscribe(email));
    const res = await openLink(await tokenFor(email), cookie);
    await expectForwards(res, WELCOME, new URL(WELCOME).host);
    expect(res.headers.get("set-cookie")).toMatch(/^kestrel_confirm=; Max-Age=0;/);
    expect((await subs.getByEmail(env.DB, email))?.status).toBe("confirmed");
  });

  it("anywhere else the link keeps Finish subscribing, and its button sends them on", async () => {
    await save({ after_confirm_url: WELCOME });
    const email = uniqueEmail();
    await formSubscribe(email);
    const token = await tokenFor(email);

    const page = await openLink(token, null);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Finish subscribing");
    expect((await subs.getByEmail(env.DB, email))?.status).toBe("pending");

    const pressed = await pressConfirm(token);
    await expectForwards(pressed, WELCOME, new URL(WELCOME).host);
    expect((await subs.getByEmail(env.DB, email))?.status).toBe("confirmed");

    // The link opened again is still in place of "You're subscribed".
    const again = await openLink(token, null);
    await expectForwards(again, WELCOME, new URL(WELCOME).host);
  });

  it("an expired or invalid link, and a publication with no address set, keep Kestrel's pages", async () => {
    await save({ after_confirm_url: WELCOME });
    const email = uniqueEmail();
    await formSubscribe(email);
    const token = await tokenFor(email);
    await env.DB.prepare("UPDATE subscribers SET confirm_sent_at = ? WHERE email = ?")
      .bind(Date.now() - CONFIRM_LINK_TTL_MS - 1000, email)
      .run();
    for (const res of [await openLink(token, null), await pressConfirm(token)]) {
      expect(res.status).toBe(410);
      const body = await res.text();
      expect(body).toContain("This link has expired");
      expect(body).not.toContain(REFRESH);
    }
    for (const res of [await openLink("nope", null), await pressConfirm("nope")]) {
      expect(res.status).toBe(400);
      const body = await res.text();
      expect(body).toContain("This link is invalid");
      expect(body).not.toContain(REFRESH);
    }

    // Only the subscribe step has a page of the publisher's: confirming keeps Kestrel's.
    await save({ after_subscribe_url: CHECK, after_confirm_url: null });
    const other = uniqueEmail();
    await formSubscribe(other);
    const done = await pressConfirm(await tokenFor(other));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("You’re subscribed");
  });

  it("an address on the app's own origin, however it came to be stored, sends no one anywhere", async () => {
    // Past the save's refusal, as an origin changed at deploy would leave it.
    await updateSettings(env.DB, {
      subscribe: { after_subscribe_url: `${OWN}/subscribe`, after_confirm_url: `${OWN}/confirm` },
    });
    const email = uniqueEmail();
    const accepted = await formSubscribe(email);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain("Check your inbox to finish subscribing");
    const done = await pressConfirm(await tokenFor(email));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("You’re subscribed");
  });
});

describe("the forwarding page asks nothing of the page the form was on (SPEC §5)", () => {
  const page = (path: string) => SELF.fetch(`${base}${path}`, { headers: { accept: "text/html" } });

  it("leaves every reader page's forms posting only to the app, with addresses saved", async () => {
    await save({ after_subscribe_url: CHECK, after_confirm_url: WELCOME });
    const email = uniqueEmail();
    await formSubscribe(email);
    const token = await tokenFor(email);
    expect(formAction(await openLink(token, null))).toBe("'self'");
    for (const path of ["/subscribe", "/", "/archive", "/confirm?token=nope"]) {
      expect(formAction(await page(path)), path).toBe("'self'");
    }
  });

  it("writes the address into the page escaped, so no address can end the attribute it is in", async () => {
    await save({ after_subscribe_url: 'https://example.com/a?x=1&y="><b>' });
    const res = await formSubscribe(uniqueEmail());
    await expectForwards(res, "https://example.com/a?x=1&amp;y=%22%3E%3Cb%3E", "example.com");
  });
});
