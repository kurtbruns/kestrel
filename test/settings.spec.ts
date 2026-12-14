import { createExecutionContext, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_TEMPLATES, frameLegacyTemplate } from "../shared/email_templates";
import {
  BRANDING_LOGO_KEY,
  DEFAULT_CONFIRMATION_EMAIL,
  setPublicationLogo,
  updateSettings,
} from "../src/db/settings";
import { confirmationEmail } from "../src/emails/system";
import { type AppEnv, getConfig } from "../src/env";
import { NO_HTML_ELEMENT } from "../src/render/template_engine";
import type { RequestContext } from "../src/router";
import * as settingsRoutes from "../src/routes/settings";
import { SES_DEPLOY } from "./support/deploy";
import {
  clearLogos,
  dueSend,
  frozenSend,
  logoKeys,
  resetDatabase,
  sendingWorks,
  tick,
} from "./support/fixtures";
import { AUTH, base, JPEG_1x1, JSON_AUTH, PNG_1x1 } from "./support/http";
import { allowErrorLogs, logged } from "./support/log";
import { fetchWith } from "./support/worker_env";

// Each test starts from no settings row, so none sees a name, logo, or address another left.
beforeEach(async () => {
  await resetDatabase();
  await sendingWorks();
  await clearLogos();
});

async function getSettings() {
  const res = await SELF.fetch(`${base}/api/settings`, { headers: AUTH });
  return {
    res,
    body: (await res.json()) as {
      settings: {
        test_recipients: string[];
        publication: {
          name: string;
          tagline: string;
          website: string;
          address: string;
          logo_url: string;
        };
        home: { show_posts: boolean };
        email_template: string;
        email_template_name: string;
        confirmation_email: {
          subject: string;
          body: string;
          button_label: string;
          reassurance: string;
        };
        confirmation_email_default: {
          subject: string;
          body: string;
          button_label: string;
          reassurance: string;
        };
      };
      in_use: { identity_fields: string[]; address_printed: boolean };
      deployment: Record<string, unknown>;
    },
  };
}

async function putLogo(bytes: Uint8Array, type: string, name = "logo") {
  const fd = new FormData();
  fd.append("file", new File([bytes], name, { type }));
  return SELF.fetch(`${base}/api/settings/logo`, {
    method: "POST",
    headers: AUTH,
    body: fd,
  });
}

async function putSettings(patch: unknown) {
  return SELF.fetch(`${base}/api/settings`, {
    method: "PUT",
    headers: JSON_AUTH,
    body: JSON.stringify(patch),
  });
}

/** Subscribe a fresh address (public double opt-in) and return the confirmation email
 *  the fake transport recorded for it. */
async function subscribeAndGetConfirmation() {
  const email = `ce-${crypto.randomUUID()}@example.com`;
  const sub = await SELF.fetch(`${base}/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  expect(sub.ok).toBe(true);
  const outbox = (await (await SELF.fetch(`${base}/api/dev/outbox`, { headers: AUTH })).json()) as {
    messages: { to: string; subject: string; html: string; text: string }[];
  };
  return outbox.messages.find((m) => m.to === email);
}

describe("settings API is gated like the rest of the authoring API", () => {
  it("401s GET without a token", async () => {
    const res = await SELF.fetch(`${base}/api/settings`);
    expect(res.status).toBe(401);
  });
  it("401s PUT without a token", async () => {
    const res = await SELF.fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ test_recipients: ["x@example.com"] }),
    });
    expect(res.status).toBe(401);
  });
});

describe("settings surface", () => {
  it("returns defaults + a read-only deployment reflection (no secrets)", async () => {
    const { res, body } = await getSettings();
    expect(res.status).toBe(200);
    expect(body.settings.test_recipients).toEqual([]);
    // Publication identity starts empty: unnamed until the publisher names it (SPEC §9).
    expect(body.settings.publication).toMatchObject({
      name: "",
      tagline: "",
      logo_url: "",
    });
    // Reflects the env-resolved config (fake transport in tests)…
    expect(body.deployment.provider).toBe("fake");
    expect(typeof body.deployment.from_address).toBe("string");
    expect(body.deployment.access_configured).toBe(false);
    // The build stamp rides the same reflection (SPEC §9): present, and no secret.
    const build = body.deployment.build as { version?: unknown } | undefined;
    expect(typeof build?.version).toBe("string");
    // …but never leaks a secret or credential.
    const keys = Object.keys(body.deployment);
    for (const leaked of [
      "awsAccessKeyId",
      "awsSecretAccessKey",
      "resendApiKey",
      "devAuthSecret",
      "accessAud",
    ]) {
      expect(keys).not.toContain(leaked);
    }
    // A key renamed would slip past the list above, so look for the values themselves too.
    expect(JSON.stringify(body)).not.toContain("test-dev-secret");
  });

  // The suite's own env carries no provider credential, so a deployed env's secrets are
  // put in front of the handler directly: no value may surface under any key. Not through
  // the router, because the Access vars make the env non-dev, where the suite's dev token
  // no longer authenticates.
  it("reflects no secret value of a deployed env", async () => {
    const ACCESS = { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-tag-7f3e" };
    for (const deploy of [SES_DEPLOY]) {
      const e = { ...env, ...deploy, ...ACCESS } as unknown as AppEnv;
      const req = new Request(`${base}/api/settings`);
      const res = await settingsRoutes.get({
        req,
        env: e,
        ctx: createExecutionContext(),
        url: new URL(req.url),
        params: {},
        config: getConfig(e),
        principal: { kind: "human", email: "you@example.com", via: "access" },
      } as unknown as RequestContext);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain(`"provider":"${deploy.PROVIDER}"`);
      for (const secret of [
        "test-dev-secret",
        SES_DEPLOY.AWS_ACCESS_KEY_ID,
        SES_DEPLOY.AWS_SECRET_ACCESS_KEY,
        ACCESS.ACCESS_AUD,
      ]) {
        expect(text, deploy.PROVIDER).not.toContain(secret);
      }
    }
  });

  it("persists test recipients (normalized + deduped) and reflects them back", async () => {
    const put = await putSettings({
      test_recipients: ["You@Example.com", "you@example.com", "team@example.com"],
    });
    expect(put.status).toBe(200);
    const { body } = await getSettings();
    expect(body.settings.test_recipients).toEqual(["you@example.com", "team@example.com"]);
  });

  it("rejects an invalid address with a 400 that names the field, so a client can mark it", async () => {
    const res = await putSettings({ test_recipients: ["not-an-email"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "bad_request",
      message: "“not-an-email” isn’t a valid email address. Fix or remove it, then save.",
      field: "test_recipients",
    });
  });

  it("names the nested field of a refused value, as the API names it", async () => {
    const res = await putSettings({ notifications: { to: ["nope"] } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "bad_request",
      message: "“nope” isn’t a valid email address. Fix or remove it, then save.",
      field: "notifications.to",
    });
  });

  it("rejects a non-list test_recipients with 400", async () => {
    const res = await putSettings({ test_recipients: "you@example.com" });
    expect(res.status).toBe(400);
  });

  it("refuses a field it doesn't take, naming it, and saves nothing, so an old name is never a silent no-op", async () => {
    for (const [patch, field] of [
      [{ testRecipients: ["me@example.com"] }, "testRecipients"],
      [{ confirmation_email: { buttonLabel: "Go" } }, "confirmation_email.buttonLabel"],
      [{ publication: { logo_url: "https://x.example/l.png" } }, "publication.logo_url"],
      [{ notifications: { to: ["me@example.com"], channel: "x" } }, "notifications.channel"],
    ] as const) {
      const res = await putSettings(patch);
      expect([res.status, ((await res.json()) as { field: string }).field]).toEqual([400, field]);
    }
    expect((await getSettings()).body.settings.test_recipients).toEqual([]);
  });
});

describe("publication identity", () => {
  it("persists and normalizes name + tagline", async () => {
    const put = await putSettings({
      publication: { name: "  Field Notes  ", tagline: "Birding, weekly" },
    });
    expect(put.status).toBe(200);
    const { body } = await getSettings();
    expect(body.settings.publication.name).toBe("Field Notes");
    expect(body.settings.publication.tagline).toBe("Birding, weekly");
  });

  it("keeps a website as an http or https address, and clears it when saved blank (SPEC §9)", async () => {
    const put = await putSettings({ publication: { website: "  https://getkestrel.dev  " } });
    expect(put.status).toBe(200);
    expect((await getSettings()).body.settings.publication.website).toBe("https://getkestrel.dev/");
    // A save that names other fields leaves it be.
    await putSettings({ publication: { tagline: "Birding, weekly" } });
    expect((await getSettings()).body.settings.publication.website).toBe("https://getkestrel.dev/");
    expect((await putSettings({ publication: { website: "" } })).status).toBe(200);
    expect((await getSettings()).body.settings.publication.website).toBe("");
  });

  it("refuses a website that isn't an http or https address, naming the field (SPEC §9)", async () => {
    await putSettings({ publication: { website: "https://getkestrel.dev" } });
    for (const bad of [
      "getkestrel.dev",
      "javascript:alert(1)",
      "mailto:me@example.com",
      "https://user:secret@example.com",
      7,
    ]) {
      const res = await putSettings({ publication: { website: bad } });
      const body = (await res.json()) as { field: string };
      expect([res.status, body.field], String(bad)).toEqual([400, "publication.website"]);
    }
    expect((await getSettings()).body.settings.publication.website).toBe("https://getkestrel.dev/");
  });

  it("lists posts on the home page until told otherwise, and keeps the choice (SPEC §5, §9)", async () => {
    expect((await getSettings()).body.settings.home).toEqual({ show_posts: true });
    const put = await putSettings({ home: { show_posts: false } });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { settings: { home: unknown } }).settings.home).toEqual({
      show_posts: false,
    });
    // A save that names other fields, or `home` with nothing in it, leaves it be.
    await putSettings({ publication: { tagline: "Birding, weekly" } });
    await putSettings({ home: {} });
    expect((await getSettings()).body.settings.home).toEqual({ show_posts: false });
    await putSettings({ home: { show_posts: true } });
    expect((await getSettings()).body.settings.home).toEqual({ show_posts: true });
  });

  it("refuses a home page choice that isn't true or false, or a field it doesn't take", async () => {
    await putSettings({ home: { show_posts: false } });
    for (const bad of ["false", 0, null]) {
      const res = await putSettings({ home: { show_posts: bad } });
      const body = (await res.json()) as { field: string };
      expect([res.status, body.field], String(bad)).toEqual([400, "home.show_posts"]);
    }
    expect((await putSettings({ home: { posts: 3 } })).status).toBe(400);
    expect((await putSettings({ home: false })).status).toBe(400);
    expect((await getSettings()).body.settings.home).toEqual({ show_posts: false });
  });

  it("reads a stored choice that isn't a boolean as listing the posts", async () => {
    await putSettings({ publication: { name: "Field Notes" } });
    await env.DB.prepare(
      "UPDATE settings SET data = json_set(data, '$.home', json('{\"showPosts\":\"no\"}')) WHERE id = 1",
    ).run();
    expect((await getSettings()).body.settings.home).toEqual({ show_posts: true });
  });

  it("saves the home page choice without asking about scheduled sends, since no email carries it (SPEC §9)", async () => {
    await frozenSend(Date.now() + 3_600_000);
    const res = await putSettings({ home: { show_posts: false } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { remade: unknown[] }).remade).toEqual([]);
  });

  it("saves a website without asking about scheduled sends, since no email carries it (SPEC §9)", async () => {
    await frozenSend(Date.now() + 3_600_000);
    const res = await putSettings({ publication: { website: "https://getkestrel.dev" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { remade: unknown[] }).remade).toEqual([]);
    // The tagline, which the built-in template prints, does ask.
    const tagline = await putSettings({ publication: { tagline: "Birding, weekly" } });
    expect(((await tagline.json()) as { error: string }).error).toBe("remake_required");
  });

  it("themes the public archive index with the name + tagline (a blank name leaves it unnamed)", async () => {
    await putSettings({
      publication: { name: "The Hovering Hunter", tagline: "Notes from the field" },
    });
    const html = await (await SELF.fetch(`${base}/`)).text();
    expect(html).toContain("The Hovering Hunter");
    expect(html).toContain("Notes from the field");

    // A name saved blank leaves the page unnamed, titled for what it is (SPEC §9): no name
    // the publisher didn't choose, the sending address's included.
    expect((await putSettings({ publication: { name: "   " } })).status).toBe(200);
    const unnamed = await (
      await fetchWith({ FROM_ADDRESS: "Newsletter <newsletter@send.example.com>" }, "/")
    ).text();
    expect(unnamed).not.toContain("The Hovering Hunter");
    expect(unnamed).toMatch(/<title>Home<\/title>/);
  });
});

describe("email template (wired to the render path)", () => {
  const withUnsub = (extra = "") =>
    `<html><body><div>{{ .Post.Body }}${extra}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a></div></body></html>`;

  const SIGNED = BUILT_IN_TEMPLATES.find((t) => t.name === "signed")!.html;
  const PLAIN = BUILT_IN_TEMPLATES.find((t) => t.name === "plain")!.html;
  /** The template as the API reads it: which one, and its HTML. */
  const templateOf = async () => {
    const s = (await getSettings()).body.settings;
    return [s.email_template_name, s.email_template];
  };
  /** The template as the settings row holds it. */
  const storedTemplate = async () => {
    const row = await env.DB.prepare("SELECT data FROM settings WHERE id = 1").first<{
      data: string;
    }>();
    return JSON.parse(row?.data ?? "{}").emailTemplate;
  };
  const errorOf = async (res: Response) => {
    const body = (await res.json()) as { error: string; field?: string };
    return [res.status, body.error, body.field];
  };

  it("returns the Signed built-in as the template in use when none is stored (SPEC §9)", async () => {
    const { body } = await getSettings();
    expect(body.settings.email_template).toBe(SIGNED);
    expect(body.settings.email_template_name).toBe("signed");
  });

  it("reads one template and nothing beside it: its HTML and its name, whichever is in use (SPEC §9)", async () => {
    const templateKeys = async () =>
      Object.keys((await getSettings()).body.settings)
        .filter((k) => k.startsWith("email_template"))
        .sort();
    const keys = ["email_template", "email_template_name"];
    expect(await templateKeys()).toEqual(keys);
    const put = await putSettings({ email_template: withUnsub() });
    expect(put.status).toBe(200);
    // The save's own answer carries the same view.
    const saved = ((await put.json()) as { settings: Record<string, unknown> }).settings;
    expect(
      Object.keys(saved)
        .filter((k) => k.startsWith("email_template"))
        .sort(),
    ).toEqual(keys);
    expect(saved.email_template_name).toBe("custom");
    expect(await templateKeys()).toEqual(keys);
  });

  it("persists a valid template as the publisher's own, in use, and reflects it back", async () => {
    const tpl = withUnsub(`<a href="{{ .Email.ViewInBrowserURL }}">View</a>`);
    const put = await putSettings({ email_template: tpl });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { warnings: string[] }).warnings).toEqual([]);
    expect(await templateOf()).toEqual(["custom", tpl]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom: tpl });
  });

  it("switching to a built-in by name discards the publisher's own template, which only its text brings back (SPEC §9)", async () => {
    const custom = withUnsub(`<a href="{{ .Post.Permalink }}">View</a>`);
    expect((await putSettings({ email_template: custom })).status).toBe(200);
    expect(await templateOf()).toEqual(["custom", custom]);

    const put = await putSettings({ email_template_name: "plain" });
    expect(put.status).toBe(200);
    const saved = ((await put.json()) as { settings: Record<string, unknown> }).settings;
    expect([saved.email_template_name, saved.email_template]).toEqual(["plain", PLAIN]);
    expect(await templateOf()).toEqual(["plain", PLAIN]);
    // A built-in is stored by name, never as text, so a release's change to it reaches
    // the publication; and the publisher's own text is gone from the row.
    expect(await storedTemplate()).toEqual({ inUse: "plain", custom: "" });

    // No name reaches it again: there is nothing to switch back to.
    expect(await errorOf(await putSettings({ email_template_name: "custom" }))).toEqual([
      400,
      "bad_request",
      "email_template_name",
    ]);
    expect(await templateOf()).toEqual(["plain", PLAIN]);

    expect((await putSettings({ email_template: custom })).status).toBe(200);
    expect(await templateOf()).toEqual(["custom", custom]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom });
  });

  it("stores text that is a built-in word for word as following that built-in, holding no text (SPEC §9)", async () => {
    // From the publisher's own, so the write has something to replace.
    expect((await putSettings({ email_template: withUnsub() })).status).toBe(200);
    const put = await putSettings({ email_template: PLAIN });
    expect(put.status).toBe(200);
    expect(await templateOf()).toEqual(["plain", PLAIN]);
    expect(await storedTemplate()).toEqual({ inUse: "plain", custom: "" });

    // One character off is the publisher's own.
    const near = PLAIN.replace("</body>", " </body>");
    expect(near).not.toBe(PLAIN);
    expect((await putSettings({ email_template: near })).status).toBe(200);
    expect(await templateOf()).toEqual(["custom", near]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom: near });
  });

  it("still follows a built-in written back from a file: a final newline and CRLF line endings aside (SPEC §9)", async () => {
    expect((await putSettings({ email_template: withUnsub() })).status).toBe(200);
    // What `jq -r … > template.html` or an editor on Windows hands back, unedited.
    const fromFile = `${PLAIN.replace(/\n/g, "\r\n")}\r\n`;
    const put = await putSettings({ email_template: fromFile });
    expect(put.status).toBe(200);
    expect(await templateOf()).toEqual(["plain", PLAIN]);
    expect(await storedTemplate()).toEqual({ inUse: "plain", custom: "" });
  });

  it("lists the built-ins in menu order, each as the Template page has it, without switching to any (SPEC §9)", async () => {
    expect((await putSettings({ email_template: withUnsub() })).status).toBe(200);
    const res = await SELF.fetch(`${base}/api/settings/template/built-ins`, { headers: AUTH });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ templates: BUILT_IN_TEMPLATES });
    expect(BUILT_IN_TEMPLATES.map((t) => t.name)).toEqual(["signed", "plain", "bare"]);
    // A read: the custom template is still the one in use.
    expect(await templateOf()).toEqual(["custom", withUnsub()]);
  });

  it("gates the built-in templates as the rest of the admin surface", async () => {
    expect((await SELF.fetch(`${base}/api/settings/template/built-ins`)).status).toBe(401);
  });

  it("matches text against every built-in, each stored by its own name", async () => {
    for (const t of BUILT_IN_TEMPLATES) {
      expect((await putSettings({ email_template: t.html })).status, t.name).toBe(200);
      expect(await templateOf(), t.name).toEqual([t.name, t.html]);
      expect(await storedTemplate(), t.name).toEqual({ inUse: t.name, custom: "" });
    }
  });

  it("stores blank template text as the default, Signed, in place of the publisher's own", async () => {
    // Through the settings module: the route refuses a blank template before it gets here
    // (the next test), so this is what a write that skips the route's validation stores.
    for (const blank of ["", "  \n\t "]) {
      expect((await putSettings({ email_template: withUnsub() })).status).toBe(200);
      expect((await templateOf())[0]).toBe("custom");
      const next = await updateSettings(env.DB, { email_template: blank });
      expect(next.emailTemplate, JSON.stringify(blank)).toEqual({ inUse: "signed", custom: "" });
      expect(await templateOf()).toEqual(["signed", SIGNED]);
      expect(await storedTemplate()).toEqual({ inUse: "signed", custom: "" });
    }
  });

  it("refuses a template whose <head> is never closed, keeping the one in use (I2)", async () => {
    const before = await templateOf();
    const res = await putSettings({
      email_template:
        '<html><head><title>T</title><body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a></body></html>',
    });
    const body = (await res.json()) as { error: string; field?: string; message: string };
    expect([res.status, body.error, body.field]).toEqual([400, "bad_request", "email_template"]);
    expect(body.message).toContain("The template’s <head> is never closed");
    expect(await templateOf()).toEqual(before);
  });

  it("refuses blank template text through the API, as a template missing its required variables, keeping the one in use", async () => {
    const custom = withUnsub();
    expect((await putSettings({ email_template: custom })).status).toBe(200);
    for (const blank of ["", "  \n\t "]) {
      expect(
        await errorOf(await putSettings({ email_template: blank })),
        JSON.stringify(blank),
      ).toEqual([400, "bad_request", "email_template"]);
    }
    expect(await templateOf()).toEqual(["custom", custom]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom });
  });

  it("reads a stored row with a built-in in use and leftover custom text as that built-in, with no custom text", async () => {
    const leftover = withUnsub("<p>leftover</p>");
    await updateSettings(env.DB, { test_recipients: ["me@example.com"] }); // the row exists
    const row = await env.DB.prepare("SELECT data FROM settings WHERE id = 1").first<{
      data: string;
    }>();
    const data = JSON.parse(row?.data ?? "{}");
    await env.DB.prepare("UPDATE settings SET data = ? WHERE id = 1")
      .bind(JSON.stringify({ ...data, emailTemplate: { inUse: "plain", custom: leftover } }))
      .run();
    expect(await storedTemplate()).toEqual({ inUse: "plain", custom: leftover });

    const { body } = await getSettings();
    expect([body.settings.email_template_name, body.settings.email_template]).toEqual([
      "plain",
      PLAIN,
    ]);
    expect(JSON.stringify(body)).not.toContain("leftover");
    // A send is made as Plain, never as the leftover text.
    const send = await frozenSend(Date.now() + 3_600_000);
    expect(send.rendered_html).not.toContain("leftover");
    // And the next save of anything writes the row without it.
    expect((await putSettings({ test_recipients: ["you@example.com"] })).status).toBe(200);
    expect(await storedTemplate()).toEqual({ inUse: "plain", custom: "" });
    expect(await templateOf()).toEqual(["plain", PLAIN]);
  });

  it("sends a post as the built-in the publication switched to", async () => {
    expect((await putSettings({ email_template_name: "bare" })).status).toBe(200);
    const send = await frozenSend(Date.now() + 3_600_000);
    // Bare bones has no column and no sign-off; the default has both.
    expect(send.rendered_html).not.toContain('width="600"');
    expect(send.rendered_html).not.toContain('class="signoff"');
    expect(send.rendered_html).toContain(">Unsubscribe</a>");
  });

  it("refuses a name sent together with template text, whatever the name, naming the field, and changes nothing", async () => {
    const custom = withUnsub(`<a href="{{ .Post.Permalink }}">View</a>`);
    expect((await putSettings({ email_template: custom })).status).toBe(200);

    const other = withUnsub(`<a href="{{ .Post.Permalink }}">Other</a>`);
    for (const name of ["plain", "signed", "custom"]) {
      expect(
        await errorOf(await putSettings({ email_template: other, email_template_name: name })),
        name,
      ).toEqual([400, "bad_request", "email_template_name"]);
    }
    // A built-in's own text beside its own name is refused the same way.
    expect(
      await errorOf(await putSettings({ email_template: PLAIN, email_template_name: "plain" })),
    ).toEqual([400, "bad_request", "email_template_name"]);
    expect(await templateOf()).toEqual(["custom", custom]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom });
  });

  it("refuses the name custom, with or without a template of the publisher's own in use, and a name that is no template's", async () => {
    for (const name of ["custom", "fancy", "", "Signed"]) {
      expect(await errorOf(await putSettings({ email_template_name: name })), name).toEqual([
        400,
        "bad_request",
        "email_template_name",
      ]);
    }
    expect(await templateOf()).toEqual(["signed", SIGNED]);

    const custom = withUnsub();
    expect((await putSettings({ email_template: custom })).status).toBe(200);
    const refused = await putSettings({ email_template_name: "custom" });
    expect(refused.status).toBe(400);
    const body = (await refused.json()) as { error: string; field?: string; message: string };
    expect([body.error, body.field]).toEqual(["bad_request", "email_template_name"]);
    // It says which names there are and how a template of one's own is saved.
    expect(body.message).toContain("signed, plain, bare");
    expect(body.message).toContain("`email_template`");
    expect(await templateOf()).toEqual(["custom", custom]);
  });

  it("asks about scheduled sends before switching templates, as a template save does (SPEC §6)", async () => {
    const send = await frozenSend(Date.now() + 3_600_000);
    const asked = await putSettings({ email_template_name: "plain" });
    expect(await errorOf(asked)).toEqual([409, "remake_required", undefined]);
    expect(await templateOf()).toEqual(["signed", SIGNED]);
    const ok = await putSettings({ email_template_name: "plain", remake: [send.id] });
    expect(ok.status).toBe(200);
    expect(await templateOf()).toEqual(["plain", PLAIN]);
  });

  it("keeps the publisher's own template when a switch by name is refused for its scheduled sends (SPEC §6)", async () => {
    const custom = withUnsub("<p>mine</p>");
    expect((await putSettings({ email_template: custom })).status).toBe(200);
    const send = await frozenSend(Date.now() + 3_600_000);
    expect(send.rendered_html).toContain("<p>mine</p>");
    expect(await errorOf(await putSettings({ email_template_name: "bare" }))).toEqual([
      409,
      "remake_required",
      undefined,
    ]);
    // Nothing is discarded until the save goes through.
    expect(await templateOf()).toEqual(["custom", custom]);
    expect(await storedTemplate()).toEqual({ inUse: "custom", custom });
    expect((await putSettings({ email_template_name: "bare", remake: [send.id] })).status).toBe(
      200,
    );
    expect(await storedTemplate()).toEqual({ inUse: "bare", custom: "" });
  });

  it("rejects a template with no unsubscribe link (400) — every email must be leavable", async () => {
    const res = await putSettings({ email_template: "<div>{{ .Post.Body }}</div>" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message?: string }).message ?? "").toMatch(/unsubscribe/i);
  });

  it("rejects a template with no post body (400)", async () => {
    const res = await putSettings({
      email_template: '<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>',
    });
    expect(res.status).toBe(400);
  });

  it("renders a template that links a remote stylesheet, leaving the link out and saying so (SPEC §9, I5)", async () => {
    const font = "https://fonts.googleapis.com/css2?family=Pacifico&display=swap";
    const tpl = withUnsub(
      `<link rel="stylesheet" href="${font}"><a href="{{ .Email.ViewInBrowserURL }}">View</a>`,
    );
    const put = await putSettings({ email_template: tpl });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { warnings: string[] }).warnings).toEqual([
      'A <link rel="stylesheet"> is left out of the email: put its CSS in the template’s <style> block instead.',
    ]);
    const created = (await (
      await SELF.fetch(`${base}/api/posts`, {
        method: "POST",
        headers: JSON_AUTH,
        body: JSON.stringify({ subject: "Fonts", markdown: "Hello" }),
      })
    ).json()) as { post: { id: string } };
    const preview = await SELF.fetch(`${base}/api/posts/${created.post.id}/preview`, {
      headers: AUTH,
    });
    expect(preview.status).toBe(200);
    const html = await preview.text();
    expect(html).toContain("Hello");
    expect(html).not.toContain(font);
  });

  it("warns (but allows) a missing link to the post's page and unknown variables", async () => {
    const res = await putSettings({ email_template: withUnsub("{{ made.up }}") });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { warnings: string[] }).warnings).toEqual([
      "Add {{ .Post.Permalink }} so readers can open the post in a browser.",
      "{{ made.up }} is not a known variable and will render empty.",
    ]);
  });

  it("warns (but allows) a template with no <html> element, which is sent as written (SPEC §9)", async () => {
    const fragment =
      '<div>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a><a href="{{ .Post.Permalink }}">View</a></div>';
    const res = await putSettings({ email_template: fragment });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { warnings: string[] }).warnings).toEqual([NO_HTML_ELEMENT]);
    // Saved as written: only a row from before templates were whole documents is framed.
    expect(await templateOf()).toEqual(["custom", fragment]);
  });

  it("rejects a template whose unsubscribe link is only in its <head> (400, I2)", async () => {
    const res = await putSettings({
      email_template:
        '<html><head><meta name="u" content="{{ .Email.UnsubscribeURL }}"></head><body>{{ .Post.Body }}</body></html>',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message?: string }).message ?? "").toContain(
      "The unsubscribe link must be in the template’s <body>, not its <head>.",
    );
    expect(await templateOf()).toEqual(["signed", SIGNED]);
  });

  it("rejects an empty template (400) instead of silently resetting to the default", async () => {
    await putSettings({ email_template: withUnsub() });
    const res = await putSettings({ email_template: "" });
    expect(res.status).toBe(400);
    // The previously saved template is untouched — no silent reset to the default.
    const stored = (await getSettings()).body.settings.email_template;
    expect(stored).toContain("{{ .Email.UnsubscribeURL }}");
    expect(stored).not.toContain("Powered by Kestrel");
  });

  it("persists the publication mailing address", async () => {
    await putSettings({ publication: { address: "123 Marsh Lane, Duluth, MN 55802" } });
    expect((await getSettings()).body.settings.publication.address).toBe(
      "123 Marsh Lane, Duluth, MN 55802",
    );
  });

  describe("a mailing address the template doesn't print (SPEC §9)", () => {
    const ADDRESS = "PO Box 1142, Portland, OR 97207";
    const notPrinted =
      /mailing address in Settings, but this template doesn’t include the \{\{ \.Publication\.Address \}\} field/;
    const warningsOf = async (res: Response) =>
      ((await res.json()) as { warnings: string[] }).warnings;
    const printsAddress = withUnsub(
      '<a href="{{ .Email.ViewInBrowserURL }}">View</a><div>{{ .Publication.Address }}</div>',
    );
    const dropsAddress = withUnsub('<a href="{{ .Email.ViewInBrowserURL }}">View</a>');

    it("warns, and saves, a template that leaves out an address that is set", async () => {
      await putSettings({ publication: { address: ADDRESS } });
      const res = await putSettings({ email_template: dropsAddress });
      expect(res.status).toBe(200);
      expect(await warningsOf(res)).toEqual([expect.stringMatching(notPrinted)]);
      expect((await getSettings()).body.settings.email_template).toBe(dropsAddress);
    });

    it("warns, and saves, an address the template in effect doesn't print", async () => {
      await putSettings({ email_template: dropsAddress });
      const res = await putSettings({ publication: { address: ADDRESS } });
      expect(res.status).toBe(200);
      expect(await warningsOf(res)).toEqual([expect.stringMatching(notPrinted)]);
      expect((await getSettings()).body.settings.publication.address).toBe(ADDRESS);
    });

    it("warns when the template only tests the address in a region, and reads as not printing it", async () => {
      await putSettings({ publication: { address: ADDRESS } });
      const testsAddress = withUnsub(
        '<a href="{{ .Email.ViewInBrowserURL }}">View</a>{{ if .Publication.Address }}<p>By post too</p>{{ end }}',
      );
      const res = await putSettings({ email_template: testsAddress });
      expect(res.status).toBe(200);
      expect(await warningsOf(res)).toEqual([expect.stringMatching(notPrinted)]);
      const inUse = (await getSettings()).body.in_use;
      // A change to the address still re-makes, since it adds or removes the region.
      expect(inUse.identity_fields).toEqual(["address"]);
      expect(inUse.address_printed).toBe(false);
    });

    it("reads a template that prints the address inside the address's own region as printing it, set or not", async () => {
      const guarded = withUnsub(
        '<a href="{{ .Email.ViewInBrowserURL }}">View</a>{{ if .Publication.Address }}<p>{{ .Publication.Address }}</p>{{ end }}',
      );
      expect(await warningsOf(await putSettings({ email_template: guarded }))).toEqual([]);
      expect((await getSettings()).body.in_use.address_printed).toBe(true);
      expect(await warningsOf(await putSettings({ publication: { address: ADDRESS } }))).toEqual(
        [],
      );
    });

    it("says nothing when the address is blank or the template prints it", async () => {
      await env.DB.prepare("DELETE FROM settings").run();
      expect(await warningsOf(await putSettings({ email_template: dropsAddress }))).toEqual([]);
      expect(await warningsOf(await putSettings({ publication: { name: "Marsh" } }))).toEqual([]);
      // The built-in default prints it.
      await env.DB.prepare("DELETE FROM settings").run();
      expect(await warningsOf(await putSettings({ publication: { address: ADDRESS } }))).toEqual(
        [],
      );
      expect(await warningsOf(await putSettings({ email_template: printsAddress }))).toEqual([]);
    });
  });
});

describe("confirmation email copy (SPEC §7)", () => {
  it("returns the built-in default copy (effective + a default sibling) when none is stored", async () => {
    const { body } = await getSettings();
    const ce = body.settings.confirmation_email;
    expect(ce.subject).toBe("Confirm your subscription");
    expect(ce.button_label).toBe("Confirm subscription");
    expect(ce.body).toMatch(/confirm your email/i);
    // The default sibling lets a client offer "Reset to default" without hardcoding copy.
    expect(body.settings.confirmation_email_default).toEqual(ce);
  });

  it("opens by asking the reader to confirm, never thanking them before they have", async () => {
    const { body } = await getSettings();
    expect(body.settings.confirmation_email.body).toBe(
      "Please confirm your email address to start receiving the newsletter.",
    );
  });

  it("reads a row holding the former built-in line as today's default", async () => {
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(
        JSON.stringify({
          confirmationEmail: {
            subject: "Confirm your subscription",
            body: "Thanks for subscribing. Please confirm your email address to start receiving the newsletter.",
            buttonLabel: "Confirm subscription",
            reassurance: "",
          },
        }),
      )
      .run();
    const ce = (await getSettings()).body.settings.confirmation_email;
    expect([ce.body, ce.reassurance]).toEqual([
      "Please confirm your email address to start receiving the newsletter.",
      "",
    ]);
  });

  it("persists edited copy (trimmed) and reflects it back", async () => {
    const put = await putSettings({
      confirmation_email: {
        subject: "  Confirm your Field Notes subscription  ",
        body: "One tap and you're in.",
        button_label: "Yes, confirm",
        reassurance: "",
      },
    });
    expect(put.status).toBe(200);
    const ce = (await getSettings()).body.settings.confirmation_email;
    expect(ce.subject).toBe("Confirm your Field Notes subscription");
    expect(ce.body).toBe("One tap and you're in.");
    expect(ce.button_label).toBe("Yes, confirm");
    // A blank reassurance line is allowed (it simply drops the footer).
    expect(ce.reassurance).toBe("");
  });

  it("resolves a blank required field back to the built-in default (never wordless)", async () => {
    await putSettings({ confirmation_email: { subject: "Keep me", body: "Body here" } });
    await putSettings({ confirmation_email: { subject: "", body: "", button_label: "" } });
    const ce = (await getSettings()).body.settings.confirmation_email;
    expect(ce.subject).toBe("Confirm your subscription");
    expect(ce.button_label).toBe("Confirm subscription");
    expect(ce.body).toMatch(/confirm your email/i);
  });

  it("rejects a non-string field with 400", async () => {
    const res = await putSettings({ confirmation_email: { subject: 42 } });
    expect(res.status).toBe(400);
  });

  it("the sent confirmation email reflects the edited copy (subject + body + button)", async () => {
    await putSettings({
      confirmation_email: {
        subject: "Please confirm — Marsh Notes",
        body: "Tap below to start receiving Marsh Notes.",
        button_label: "Confirm my email",
        reassurance: "Not you? Ignore this.",
      },
    });
    const msg = await subscribeAndGetConfirmation();
    expect(msg?.subject).toBe("Please confirm — Marsh Notes");
    expect(msg?.html).toContain("Tap below to start receiving Marsh Notes.");
    expect(msg?.html).toContain("Confirm my email");
    expect(msg?.html).toContain("Not you? Ignore this.");
    expect(msg?.text).toContain("Tap below to start receiving Marsh Notes.");
  });

  it("the sent confirmation email is headed with the publication identity", async () => {
    // A distinctive name that appears only in the masthead — never in the subject/body.
    await putSettings({
      publication: { name: "Heron Digest", tagline: "Wetland field notes" },
      confirmation_email: {
        subject: "Confirm please",
        body: "Tap to finish signing up.",
        button_label: "Confirm",
        reassurance: "",
      },
    });
    const msg = await subscribeAndGetConfirmation();
    expect(msg?.html).toContain("Heron Digest");
    expect(msg?.html).toContain("Wetland field notes");
  });
});

// The masthead renders directly (a pure function of copy + identity), so its
// degrade-to-plain behavior is unit-tested without the subscribe round-trip.
describe("confirmation email masthead (SPEC §7)", () => {
  const link = `${base}/confirm?token=abc123`;

  it("degrades to no masthead when there is no identity, keeping the confirm link", () => {
    const r = confirmationEmail(link, DEFAULT_CONFIRMATION_EMAIL, {
      name: "",
      tagline: "",
      logoUrl: "",
    });
    expect(r.html).not.toContain("<hr");
    expect(r.html).toContain("Confirm subscription");
    expect(r.html).toContain(link);
  });

  it("renders the masthead (name + tagline + rule) when an identity is present", () => {
    const r = confirmationEmail(link, DEFAULT_CONFIRMATION_EMAIL, {
      name: "Heron Digest",
      tagline: "Wetland field notes",
      logoUrl: "",
    });
    expect(r.html).toContain("<hr");
    expect(r.html).toContain("Heron Digest");
    expect(r.html).toContain("Wetland field notes");
  });

  it("ships light+dark support like the newsletter shell", () => {
    const r = confirmationEmail(link, DEFAULT_CONFIRMATION_EMAIL, {
      name: "Heron Digest",
      tagline: "Wetland field notes",
      logoUrl: "",
    });
    // color-scheme opts the email into client dark handling…
    expect(r.html).toContain('content="light dark"');
    // …and a dark @media block darkens the frame + ink (it can't be inlined here anyway).
    expect(r.html).toContain("prefers-color-scheme: dark");
    expect(r.html).toContain("#ededed"); // ink in dark mode
    expect(r.html).toContain(".k-sys-bg { background:#18181b !important; }"); // the page, as a post's
  });

  it("escapes operator copy and identity into the HTML (no injection)", () => {
    const r = confirmationEmail(
      link,
      {
        subject: "Confirm",
        body: "<script>alert(1)</script>",
        button_label: "Go",
        reassurance: "a <b> c",
      },
      { name: '"><img src=x onerror=alert(1)>', tagline: "notes & more", logoUrl: "" },
    );
    // Operator copy is escaped as text, not injected as markup.
    expect(r.html).not.toContain("<script>alert(1)</script>");
    expect(r.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(r.html).not.toContain("a <b> c");
    // The identity name can't break out of the masthead's alt attribute or its <div>.
    expect(r.html).not.toContain('"><img src=x onerror=alert(1)>');
    expect(r.html).toContain("notes &amp; more");
  });
});

describe("publication logo", () => {
  it("gates the logo routes like the rest of admin", async () => {
    const post = await SELF.fetch(`${base}/api/settings/logo`, { method: "POST" });
    expect(post.status).toBe(401);
    const del = await SELF.fetch(`${base}/api/settings/logo`, { method: "DELETE" });
    expect(del.status).toBe(401);
  });

  it("uploads a logo under a key of its own, serves it hardened, and keeps the bytes when it is removed (I3)", async () => {
    expect((await putLogo(PNG_1x1, "image/png")).status).toBe(200);
    const logoUrl = (await getSettings()).body.settings.publication.logo_url;
    expect(logoUrl).toMatch(/\/media\/branding\/logo\/\d+-[0-9a-f]{8}$/);

    // Served publicly, and hardened so a hostile SVG can't run script on direct nav.
    const served = await SELF.fetch(logoUrl);
    expect(served.status).toBe(200);
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toBe("sandbox");

    const del = await SELF.fetch(`${base}/api/settings/logo`, {
      method: "DELETE",
      headers: AUTH,
    });
    expect(del.status).toBe(200);
    expect((await getSettings()).body.settings.publication.logo_url).toBe("");
    // Gone from what renders from now on; still there for what was already sent.
    expect((await SELF.fetch(logoUrl)).status).toBe(200);
  });

  it("keeps showing a sent email the logo it was sent with, after a new upload and a removal (I3, SPEC §9)", async () => {
    const logoA = new Uint8Array([...PNG_1x1]);
    const logoB = new Uint8Array([...JPEG_1x1]); // other bytes, so the two can be told apart
    expect((await putLogo(logoA, "image/png")).status).toBe(200);
    const send = await dueSend();
    await tick();
    const row = await env.DB.prepare("SELECT status, rendered_html FROM sends WHERE id = ?")
      .bind(send.id)
      .first<{ status: string; rendered_html: string }>();
    const sentUrl = /src="([^"]*\/media\/branding\/logo\/\d+-[0-9a-f]{8})"/.exec(
      row?.rendered_html ?? "",
    )?.[1];
    expect(sentUrl).toBeDefined();
    const bytesAt = async (url: string) =>
      new Uint8Array(await (await SELF.fetch(url)).arrayBuffer());

    expect((await putLogo(logoB, "image/jpeg")).status).toBe(200);
    const newUrl = (await getSettings()).body.settings.publication.logo_url;
    expect(newUrl).not.toBe(sentUrl);
    expect(await bytesAt(newUrl)).toEqual(logoB); // a new render shows the new logo
    expect(await bytesAt(sentUrl ?? "")).toEqual(logoA); // the sent copy still shows its own

    await SELF.fetch(`${base}/api/settings/logo`, { method: "DELETE", headers: AUTH });
    expect(await bytesAt(sentUrl ?? "")).toEqual(logoA);
  });

  it("reads a stored logo key only in the shape an upload makes, so it can't point the logo at another object", async () => {
    await setPublicationLogo(env.DB, {
      version: 7,
      contentType: "image/png",
      key: "branding/logo/../posts/p1/photo.png",
    });
    expect((await getSettings()).body.settings.publication.logo_url).toMatch(
      /\/media\/branding\/logo\?v=7$/,
    );
  });

  it("serves a logo from before per-upload keys where its sends point, and never writes or deletes that key again", async () => {
    await env.MEDIA.put(BRANDING_LOGO_KEY, PNG_1x1, { httpMetadata: { contentType: "image/png" } });
    await setPublicationLogo(env.DB, { version: 7, contentType: "image/png" }); // no key: the old shape
    expect((await getSettings()).body.settings.publication.logo_url).toMatch(
      /\/media\/branding\/logo\?v=7$/,
    );
    expect((await putLogo(new Uint8Array([...PNG_1x1, 0]), "image/png")).status).toBe(200);
    await SELF.fetch(`${base}/api/settings/logo`, { method: "DELETE", headers: AUTH });
    const legacy = await env.MEDIA.get(BRANDING_LOGO_KEY);
    expect(new Uint8Array(await (legacy as R2ObjectBody).arrayBuffer())).toEqual(
      new Uint8Array([...PNG_1x1]),
    );
  });

  it("refuses anything but a raster image with a 400 naming the formats, SVG included", async () => {
    for (const type of ["application/pdf", "image/svg+xml"]) {
      const res = await putLogo(new TextEncoder().encode("<svg onload=alert(1)/>"), type);
      expect(res.status, type).toBe(400);
      expect(((await res.json()) as { message: string }).message, type).toMatch(
        /PNG, JPEG, WebP, or GIF/,
      );
    }
    // Nothing was stored: no logo is set and no bytes were written.
    expect((await getSettings()).body.settings.publication.logo_url).toBe("");
    expect(await logoKeys()).toEqual([]);
    // A PNG still uploads.
    expect((await putLogo(PNG_1x1, "image/png")).status).toBe(200);
  });

  it("refuses bytes that aren't an image, whatever they are declared to be (SPEC §4)", async () => {
    const res = await putLogo(new TextEncoder().encode("not an image at all"), "image/png");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { field: string }).field).toBe("file");
    expect(await logoKeys()).toEqual([]);
  });

  it("stores a logo with no useful declared type as what its bytes show (SPEC §4)", async () => {
    expect((await putLogo(JPEG_1x1, "application/octet-stream")).status).toBe(200);
    const [key] = await logoKeys();
    const stored = await env.MEDIA.head(key!);
    expect(stored?.httpMetadata?.contentType).toBe("image/jpeg");
  });

  it("refuses a logo declared as a format its bytes aren't, reading the type's bare form (SPEC §4)", async () => {
    const res = await putLogo(JPEG_1x1, "Image/PNG; x=y");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      field: "file",
      message:
        "This file is a JPEG, but its declared type says PNG, which a client may have read from the file's own name. Rename the file or send its real type, or convert it.",
    });
    expect(await logoKeys()).toEqual([]);
    expect((await putLogo(PNG_1x1, "Image/PNG; x=y")).status).toBe(200);
  });

  it("refuses a logo named as a format its bytes aren't (SPEC §4)", async () => {
    const res = await putLogo(JPEG_1x1, "application/octet-stream", "logo.png");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      field: "file",
      message: "This file is a JPEG, but its name says PNG. Rename it to match, or convert it.",
    });
    expect(await logoKeys()).toEqual([]);
    expect((await putLogo(JPEG_1x1, "application/octet-stream", "logo.jpg")).status).toBe(200);
  });
});

describe("two writers on the one settings row", () => {
  it("both land: neither clobbers the other's field (a CAS with retry, not last-write-wins)", async () => {
    // Every settings write is a read-merge-write of the whole blob. Three writers in
    // one isolate interleave at their awaits (each reads before any of them writes),
    // so without the compare-and-swap on `updated_at` the last write would carry the
    // first reader's stale copy and silently drop the others' fields.
    const marker = `race-${crypto.randomUUID().slice(0, 8)}`;
    await Promise.all([
      updateSettings(env.DB, { publication: { name: `name-${marker}` } }),
      updateSettings(env.DB, { publication: { tagline: `tagline-${marker}` } }),
      setPublicationLogo(env.DB, { version: 42, contentType: "image/png" }),
    ]);
    const { body } = await getSettings();
    expect(body.settings.publication.name).toBe(`name-${marker}`);
    expect(body.settings.publication.tagline).toBe(`tagline-${marker}`);
    expect(body.settings.publication.logo_url).toContain("/media/branding/logo?v=42");
  });
});

describe("a corrupt settings row", () => {
  const readRow = () =>
    env.DB.prepare("SELECT data, updated_at FROM settings WHERE id = 1").first<{
      data: string;
      updated_at: number;
    }>();

  for (const [what, data] of [
    ["unparseable JSON", '{"publication": {"name": "Birds'],
    ["JSON that is not an object", "null"],
  ] as const) {
    it(`fails the API's reads and writes, keeps the reader pages up, and leaves the row as it is: ${what}`, async () => {
      allowErrorLogs("settings.corrupt");
      await putSettings({ publication: { name: "Before" } });
      await env.DB.prepare("UPDATE settings SET data = ? WHERE id = 1").bind(data).run();
      await clearLogos();
      const before = await readRow();
      const errors = vi.spyOn(console, "error");
      try {
        const got = await SELF.fetch(`${base}/api/settings`, { headers: AUTH });
        expect(got.status).toBe(500);
        expect(((await got.json()) as { error: string }).error).toBe("settings_corrupt");
        expect((await putSettings({ publication: { name: "After" } })).status).toBe(500);
        expect((await putLogo(PNG_1x1, "image/png")).status).toBe(500);
        // The refused upload stored no bytes: no logo object the row doesn't name.
        expect(await logoKeys()).toEqual([]);
        // The reader pages only show the identity, so they stay up on the defaults.
        for (const path of ["/", "/archive", "/subscribe"]) {
          const page = await SELF.fetch(`${base}${path}`, { headers: { accept: "text/html" } });
          expect(page.status, path).toBe(200);
          expect(await page.text(), path).not.toContain("Before");
        }
        // Nothing saved over it: the defaults never reach the row (byte for byte).
        expect(await readRow()).toEqual(before);
        expect(logged(errors).some((line) => line.event === "settings.corrupt")).toBe(true);
      } finally {
        errors.mockRestore();
        await env.DB.prepare("UPDATE settings SET data = '{}' WHERE id = 1").run();
      }
    });
  }
});

describe("the stored settings keep their own shape while the wire is snake_case (docs/API.md)", () => {
  // A row as 1.12.0 wrote it, before the wire's names changed. Live instances hold rows like
  // this, so a refactor that moved the blob's keys would lose their template and recipients.
  const STORED_1_12 = {
    testRecipients: ["me@example.com"],
    publication: { name: "Field Notes", tagline: "Birding", address: "1 Marsh Lane", logo: null },
    emailTemplate:
      '<div>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> stored</div>',
    confirmationEmail: {
      subject: "Please confirm",
      body: "Tap below.",
      buttonLabel: "Go",
      reassurance: "",
    },
    notifications: { to: ["me@example.com"] },
  };

  it("reads a row in the 1.12.0 shape back through GET /api/settings, every field intact", async () => {
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(JSON.stringify(STORED_1_12))
      .run();
    const { res, body } = await getSettings();
    expect(res.status).toBe(200);
    // The template was a fragment every render put inside one fixed frame, so it reads back
    // as the custom template with that frame written around it: the email it always sent.
    const framed = frameLegacyTemplate(STORED_1_12.emailTemplate);
    expect(framed).toContain(`\n${STORED_1_12.emailTemplate}\n</td></tr>`);
    expect(body.settings).toMatchObject({
      test_recipients: ["me@example.com"],
      publication: { name: "Field Notes", tagline: "Birding", address: "1 Marsh Lane" },
      email_template: framed,
      email_template_name: "custom",
      confirmation_email: {
        subject: "Please confirm",
        body: "Tap below.",
        button_label: "Go",
        reassurance: "",
      },
    });
    // Read the same way every time, and a save that touches something else keeps it.
    expect((await putSettings({ test_recipients: ["you@example.com"] })).status).toBe(200);
    const after = (await getSettings()).body.settings;
    expect([after.email_template_name, after.email_template]).toEqual(["custom", framed]);
  });

  it("reads a row whose template was blank, the built-in then, as following Signed (SPEC §9)", async () => {
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(JSON.stringify({ ...STORED_1_12, emailTemplate: "" }))
      .run();
    const { res, body } = await getSettings();
    expect(res.status).toBe(200);
    expect(body.settings).toMatchObject({
      publication: { name: "Field Notes" },
      email_template: BUILT_IN_TEMPLATES.find((t) => t.name === "signed")!.html,
      email_template_name: "signed",
    });
  });

  it("sends a post under a legacy row's template inside the frame it was always sent in", async () => {
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(JSON.stringify(STORED_1_12))
      .run();
    const send = await frozenSend(Date.now() + 3_600_000);
    expect(send.rendered_html).toMatch(
      /<td class="k-pad" style="padding:24px 32px 32px;[^"]*">\s*<div>/,
    );
    expect(send.rendered_html).toContain("</a> stored</div>");
  });

  it("leaves a scheduled send as frozen when a legacy row is saved, its template written back unchanged included (I3)", async () => {
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(JSON.stringify(STORED_1_12))
      .run();
    const send = await frozenSend(Date.now() + 3_600_000);
    // Neither save asks for the send to be re-made: the template in effect is the same.
    expect((await putSettings({ test_recipients: ["you@example.com"] })).status).toBe(200);
    const framed = (await getSettings()).body.settings.email_template;
    expect((await putSettings({ email_template: framed })).status).toBe(200);
    const row = await env.DB.prepare("SELECT rendered_html FROM sends WHERE id = ?")
      .bind(send.id)
      .first<{ rendered_html: string }>();
    expect(row?.rendered_html).toBe(send.rendered_html);
  });

  it("saves a legacy template back unchanged though its old frame carries it past the size cap", async () => {
    const fragment = `${STORED_1_12.emailTemplate}<!-- ${"x".repeat(39_800)} -->`;
    expect(fragment.length).toBeLessThan(40_000);
    await env.DB.prepare("UPDATE settings SET data = ?, updated_at = 1 WHERE id = 1")
      .bind(JSON.stringify({ ...STORED_1_12, emailTemplate: fragment }))
      .run();
    const framed = (await getSettings()).body.settings.email_template;
    expect(framed.length).toBeGreaterThan(40_000);
    expect((await putSettings({ email_template: framed })).status).toBe(200);
    // Any other text over the cap is still refused.
    expect((await putSettings({ email_template: `${framed} ` })).status).toBe(400);
    expect((await getSettings()).body.settings.email_template).toBe(framed);
  });

  it("writes a save under the stored keys, so a release rolled back still reads it", async () => {
    const put = await SELF.fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: JSON_AUTH,
      body: JSON.stringify({
        test_recipients: ["you@example.com"],
        confirmation_email: { button_label: "Yes" },
      }),
    });
    expect(put.status).toBe(200);
    const row = await env.DB.prepare("SELECT data FROM settings WHERE id = 1").first<{
      data: string;
    }>();
    const stored = JSON.parse(row?.data ?? "{}");
    expect([stored.testRecipients, stored.confirmationEmail?.buttonLabel]).toEqual([
      ["you@example.com"],
      "Yes",
    ]);
    expect(Object.keys(stored)).not.toContain("test_recipients");
  });
});
