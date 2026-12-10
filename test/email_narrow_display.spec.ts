import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { frameLegacyTemplate } from "../shared/email_templates";
import * as sends from "../src/db/sends";
import { DEFAULT_CONFIRMATION_EMAIL } from "../src/db/settings";
import { confirmationEmail } from "../src/emails/system";
import type { Config } from "../src/env";
import { clearFakeOutbox, fakeOutbox } from "../src/providers/fake";
import { render } from "../src/render/render";
import { defaultBranding } from "../src/render/template_engine";
import { sweep } from "../src/send/sweep";
import { dueSend, frozenSend, resetDatabase, seedConfirmed } from "./support/fixtures";
import { AUTH, base, JSON_AUTH, readJson } from "./support/http";

// An email's side padding on a narrow display: what the render of the built-in template
// produces, every path that carries it, what it leaves alone, and the confirmation email's
// frame, which has a post's figures. Each string is written out rather than imported from the
// template, so moving a number or dropping the rule here fails.

/** The built-in template's rule as the final HTML must carry it, outside any inlined style. */
const NARROW_RULE =
  /@media \(max-width: 560px\) \{\s*\.email \{\s*padding-left: 12px !important;\s*padding-right: 12px !important;\s*\}\s*\}/;
/** The outer cell, whose inline side padding (12px) stays at every width. */
const OUTER_CELL = '<td class="k-outer" align="center" style="padding: 8px 12px 48px;">';
/** The inner cell whole: the rule's target, its inline side padding 32px. */
const INNER_CELL =
  '<td class="email" style="padding: 24px 32px 32px;font: 16px/1.6 -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, Helvetica, Arial, sans-serif;color: #18181b;word-break: break-word;">';

/** The same three in the frame a template saved as a fragment is given (SPEC §9), spelled as
 *  every email sent inside that frame spelled them. */
const LEGACY_NARROW_RULE =
  /@media \(max-width:560px\) \{\s*\.k-pad \{\s*padding-left:12px !important;\s*padding-right:12px !important;\s*\}\s*\}/;
const LEGACY_OUTER_CELL = '<td align="center" style="padding:8px 12px 48px;">';
const LEGACY_INNER_CELL =
  '<td class="k-pad" style="padding:24px 32px 32px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#18181b;word-break:break-word;">';

const config = { mediaPublicBase: "https://media.example" } as Config;

const renderPost = (template?: string) =>
  render(
    {
      post: { subject: "Subject", unlisted_token: "tok" } as never,
      revision: { markdown: "# Hi\n\nbody", metadata: "{}" } as never,
      images: [],
    },
    config,
    { ...defaultBranding(), ...(template ? { template } : {}) },
  );

/** A copy as a release before the rule froze it. */
const beforeTheRule = (html: string): string => {
  const older = html.replace(NARROW_RULE, "");
  expect(older).not.toBe(html);
  return older;
};

async function makeDraft(): Promise<string> {
  const created = await readJson(
    await SELF.fetch(`${base}/api/posts`, {
      method: "POST",
      headers: JSON_AUTH,
      body: JSON.stringify({ subject: "Narrow", markdown: "# Hi\n\nbody" }),
    }),
  );
  return created.post.id;
}

async function postTest(id: string, to: string): Promise<string> {
  const res = await SELF.fetch(`${base}/api/posts/${id}/test`, {
    method: "POST",
    headers: JSON_AUTH,
    body: JSON.stringify({ to }),
  });
  expect(res.status).toBe(200);
  const sent = fakeOutbox().find((m) => m.to === to);
  // A 200 can still mean it wasn't sent, and an empty string contains no rule either.
  expect(sent).toBeDefined();
  return sent!.html;
}

beforeEach(async () => {
  await resetDatabase();
  clearFakeOutbox();
});

describe("the confirmation email's frame", () => {
  /** An element's inline style as its declarations, spacing aside, in a fixed order: the
   *  built-in template's are written by the inliner and the confirmation email's by hand. */
  const declarations = (html: string, openTag: RegExp): string[] => {
    const style = /\bstyle="([^"]*)"/.exec(openTag.exec(html)?.[0] ?? "")?.[1] ?? "";
    return style
      .split(";")
      .map((d) => d.trim().replace(/\s*:\s*/, ":"))
      .filter((d) => d !== "")
      .sort();
  };
  /** The frame's four elements, in a post under the built-in template and in the confirmation
   *  email, and the figures both must carry: a change to a post's frame fails here until the
   *  confirmation email follows it. */
  const FRAME: { post: RegExp; confirmation: RegExp; figures: string[] }[] = [
    {
      post: /<body class="k-bg"[^>]*>/,
      confirmation: /<body class="k-sys-bg"[^>]*>/,
      figures: ["background:#ffffff", "margin:0", "padding:0"],
    },
    {
      post: /<td class="k-outer" align="center"[^>]*>/,
      confirmation: /<td align="center"[^>]*>/,
      figures: ["padding:8px 12px 48px"],
    },
    {
      post: /<table class="k-bg column"[^>]*\bwidth="664"[^>]*>/,
      confirmation: /<table class="k-sys-bg"[^>]*\bwidth="664"[^>]*>/,
      figures: ["background:#ffffff", "max-width:664px", "width:100%"],
    },
    {
      post: /<td class="email"[^>]*>/,
      confirmation: /<td class="k-sys-body"[^>]*>/,
      figures: ["color:#18181b", "padding:24px 32px 32px", "word-break:break-word"],
    },
  ];
  const CONFIRMATION_NARROW_RULE =
    "@media (max-width:560px) { .k-sys-body { padding-left:12px !important; padding-right:12px !important; } }";
  const confirmation = () =>
    confirmationEmail(`${base}/confirm?token=abc123`, DEFAULT_CONFIRMATION_EMAIL, {
      name: "",
      tagline: "",
      logoUrl: "",
    }).html;

  it("has a post's page, column, padding, and narrow rule, with no card", async () => {
    const html = confirmation();
    const post = (await renderPost()).html;
    for (const { post: inPost, confirmation: inConfirmation, figures } of FRAME) {
      expect(declarations(post, inPost), String(inPost)).toEqual(expect.arrayContaining(figures));
      expect(declarations(html, inConfirmation), String(inConfirmation)).toEqual(
        expect.arrayContaining(figures),
      );
    }
    expect(post).toMatch(NARROW_RULE);
    expect(html).toContain(CONFIRMATION_NARROW_RULE);
    // The page's one color in dark, as a post has.
    expect(post).toMatch(/\.k-bg \{\s*background: #18181b !important;\s*\}/);
    expect(html).toContain(".k-sys-bg { background:#18181b !important; }");
    // None of the card or its gray page is left.
    for (const gone of ["k-sys-card", "#f4f4f5", "#232327", "border-radius:8px"]) {
      expect(html).not.toContain(gone);
    }
  });

  it("carries the narrow rule in its head, on one cell", () => {
    const html = confirmation();
    // The rule lands in the head, where a client that keeps <style> reads it.
    expect(html.indexOf(CONFIRMATION_NARROW_RULE)).toBeGreaterThan(html.indexOf("<head>"));
    expect(html.indexOf(CONFIRMATION_NARROW_RULE)).toBeLessThan(html.indexOf("</head>"));
    // The class that takes the rule is on that one cell. The masthead's name and the body
    // copy take other classes, so nothing else moves.
    expect(html.split('class="k-sys-body"').length - 1).toBe(1);
  });
});

describe("the email's side padding on a narrow display", () => {
  it("carries a rule through the inliner that brings the padding to 24px a side, over today's inline values", async () => {
    const { html } = await renderPost();
    // The rule lands in the head, where a client that keeps <style> reads it…
    expect(html.search(NARROW_RULE)).toBeGreaterThan(html.indexOf("<head>"));
    expect(html.search(NARROW_RULE)).toBeLessThan(html.indexOf("</head>"));
    // …and a client that drops <style> shows the inline values as they were: 44px a side.
    expect(html).toContain(OUTER_CELL);
    expect(html).toContain(INNER_CELL);
    // The rule's class is on that one cell and nothing else.
    expect(html.split('class="email"').length - 1).toBe(1);
    // The dark rule sits beside it, unchanged.
    expect(html).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*\.k-bg \{/);
  });

  it("is the built-in template's own: a custom template is sent as written, with nothing put around it (SPEC §9)", async () => {
    const saved =
      '<div style="padding:0 5px">{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Leave</a></div>';
    const { html } = await renderPost(saved);
    // No column, padding, font, or rule: only the head a document needs, the page's two
    // inert anchors, and the hidden preview text.
    expect(html).toBe(
      '<!doctype html><html><head><meta charset="utf-8"><title>Subject</title><!--kestrel:head--></head>' +
        '<body><!--kestrel:bar--><span style="display:none!important;opacity:0;color:transparent;height:0;width:0;overflow:hidden;">Hi body</span>' +
        '<div style="padding:0 5px"><h1>Hi</h1>\n<p>body</p>\n<a href="%%UNSUBSCRIBE_URL%%">Leave</a></div></body></html>',
    );
  });

  it("still reaches a template saved as a fragment, inside the frame it was always sent in (SPEC §9)", async () => {
    const saved =
      '<div style="padding:0 5px">{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Leave</a></div>';
    const { html } = await renderPost(frameLegacyTemplate(saved));
    expect(html.search(LEGACY_NARROW_RULE)).toBeGreaterThan(html.indexOf("<head>"));
    expect(html.search(LEGACY_NARROW_RULE)).toBeLessThan(html.indexOf("</head>"));
    expect(html).toContain(LEGACY_OUTER_CELL);
    expect(html).toContain(LEGACY_INNER_CELL);
    // The template's own spacing is the publisher's, and stays.
    expect(html).toContain('<div style="padding:0 5px">');
  });

  it("is on the preview, the web version, a post test, and a template test (I5)", async () => {
    const id = await makeDraft();
    for (const path of [`/api/posts/${id}/preview`, `/api/posts/${id}/web`]) {
      const page = await SELF.fetch(`${base}${path}`, { headers: AUTH });
      expect(page.status).toBe(200);
      expect(await page.text()).toMatch(NARROW_RULE);
    }
    expect(await postTest(id, "post-test@example.com")).toMatch(NARROW_RULE);

    const res = await SELF.fetch(`${base}/api/settings/template/test`, {
      method: "POST",
      headers: JSON_AUTH,
      body: JSON.stringify({ to: "template-test@example.com" }),
    });
    expect(res.status).toBe(200);
    const sample = fakeOutbox().find((m) => m.to === "template-test@example.com");
    expect(sample?.html).toMatch(NARROW_RULE);
  });

  it("is frozen with a send and delivered as frozen (I3)", async () => {
    await seedConfirmed("reader@example.com");
    const send = await dueSend();
    expect(send.rendered_html).toMatch(NARROW_RULE);
    await sweep(env);
    const delivered = fakeOutbox().find((m) => m.to === "reader@example.com");
    expect(delivered?.html).toMatch(NARROW_RULE);
    expect(delivered?.html).toContain(INNER_CELL);
  });

  it("leaves a send frozen before it alone, until the publisher re-makes it (SPEC §6)", async () => {
    const send = await frozenSend(Date.now() + 60 * 60 * 1000);
    const older = beforeTheRule(send.rendered_html);
    await env.DB.prepare("UPDATE sends SET rendered_html = ? WHERE id = ?")
      .bind(older, send.id)
      .run();

    // Nothing but a freeze moves it: a preview and a test of the scheduled post are the
    // frozen copy, not what this code would render today.
    const preview = await SELF.fetch(`${base}/api/posts/${send.post_id}/preview`, {
      headers: AUTH,
    });
    expect(preview.status).toBe(200);
    const previewed = await preview.text();
    expect(previewed).toContain(INNER_CELL);
    expect(previewed).not.toMatch(NARROW_RULE);
    const tested = await postTest(send.post_id, "frozen-test@example.com");
    expect(tested).toContain(INNER_CELL);
    expect(tested).not.toMatch(NARROW_RULE);
    const stillFrozen = await sends.getSend(env.DB, send.id);
    expect(stillFrozen?.rendered_html).toBe(older);

    // A confirmed template change is the deliberate act that re-makes it.
    const saved = await SELF.fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: JSON_AUTH,
      body: JSON.stringify({ email_template_name: "plain", remake: [send.id] }),
    });
    expect(saved.status).toBe(200);
    const remade = await sends.getSend(env.DB, send.id);
    expect(remade?.rendered_html).toMatch(NARROW_RULE);
  });

  it("leaves a send frozen before it alone when it fires, and on its page (I3)", async () => {
    await seedConfirmed("reader@example.com");
    const send = await dueSend();
    const older = beforeTheRule(send.rendered_html);
    await env.DB.prepare("UPDATE sends SET rendered_html = ? WHERE id = ?")
      .bind(older, send.id)
      .run();

    await sweep(env);

    const delivered = fakeOutbox().find((m) => m.to === "reader@example.com");
    expect(delivered?.html).toContain(INNER_CELL);
    expect(delivered?.html).not.toMatch(NARROW_RULE);
    const page = await SELF.fetch(`${base}/api/posts/${send.post_id}/web`, { headers: AUTH });
    expect(page.status).toBe(200);
    const served = await page.text();
    expect(served).toContain(INNER_CELL);
    expect(served).not.toMatch(NARROW_RULE);
  });
});
