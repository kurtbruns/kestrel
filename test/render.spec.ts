import { describe, expect, it } from "vitest";
import { BUILT_IN_TEMPLATES, frameLegacyTemplate } from "../shared/email_templates";
import type { ImageRow } from "../src/db/images";
import type { PostRow, RevisionRow } from "../src/db/posts";
import { DEFAULT_SETTINGS } from "../src/db/settings";
import type { Config } from "../src/env";
import {
  ARCHIVE_BAR_ANCHOR,
  ARCHIVE_HEAD_ANCHOR,
  ARCHIVE_MASTHEAD_ANCHOR,
  EMAIL_ONLY_OPEN,
  omitEmailOnly,
  render,
  SENTTO_SENTINEL,
  substituteRecipient,
  UNSUB_SENTINEL,
} from "../src/render/render";
import { emailOnlyRegionsWhole, finishDocument } from "../src/render/template";
import {
  DEFAULT_EMAIL_TEMPLATE,
  defaultBranding,
  NO_HTML_ELEMENT,
  resolveBranding,
} from "../src/render/template_engine";

const config: Config = {
  provider: "fake",
  appOrigin: "https://app.example",
  archiveOrigin: "https://arc.example",
  archiveBasePath: "/archive",
  mediaPublicBase: "https://media.example",
  sendingDomain: "send.example",
  fromAddress: "News <news@send.example>",
  awsRegion: "us-east-1",
  sesMaxSendRate: 14,
  sesMaxSendRateSetting: null,
  devMode: false,
  devShaped: false,
  simulation: null,
  notConnectedPreview: false,
  subrequestBudget: 50,
  minLeadMs: 5 * 60 * 1000,
};

function post(over: Partial<PostRow> = {}): PostRow {
  return {
    id: "p1",
    slug: "weekly-news",
    slug_auto: false,
    unlisted_token: "01234567-89abcdef-01234567-89abcdef",
    subject: "This week in cats",
    status: "draft",
    email_only: false,
    current_revision: "r1",
    created_at: 0,
    updated_at: 0,
    ...over,
  };
}

function revision(markdown: string, metaOver: Record<string, string> = {}): RevisionRow {
  return {
    id: "r1",
    post_id: "p1",
    markdown,
    metadata: JSON.stringify({
      subject: "This week in cats",
      slug: "weekly-news",
      ...metaOver,
    }),
    author: "service",
    client: null,
    created_at: 0,
  };
}

function image(over: Partial<ImageRow> = {}): ImageRow {
  return {
    id: "i1",
    post_id: "p1",
    filename: "cat.png",
    storage_key: "posts/p1/cat.png",
    content_type: "image/png",
    width: 1200,
    height: 600,
    created_at: 0,
    ...over,
  };
}

describe("render (the single render path)", async () => {
  it("resolves images to absolute URLs, caps size, keeps the sentinel, sets subject", async () => {
    const result = await render(
      {
        post: post(),
        revision: revision("# Hello\n\n![A cat](cat.png)\n\n[link](https://x.com)"),
        images: [image()],
      },
      config,
    );
    expect(result.subject).toBe("This week in cats");
    expect(result.html).toContain("https://media.example/posts/p1/cat.png");
    expect(result.html).toContain('width="600" height="300"'); // 1200x600 capped to 600 wide
    expect(result.html).toContain(UNSUB_SENTINEL);
    expect(result.warnings).toEqual([]);
  });

  it("flags missing alt text", async () => {
    const result = await render(
      { post: post(), revision: revision("![](cat.png)"), images: [image()] },
      config,
    );
    expect(result.warnings).toEqual([
      "The image “cat.png” has no alt text. Describe it between the square brackets.",
    ]);
  });

  it("warns on an empty or whitespace-only subject and falls back to (no subject)", async () => {
    for (const subject of ["", "   "]) {
      const result = await render(
        { post: post({ subject }), revision: revision("body", { subject }), images: [] },
        config,
      );
      expect(result.subject).toBe("(no subject)");
      expect(result.warnings).toEqual([
        "There’s no subject, so the email will show “(no subject)”. Add one before you schedule.",
      ]);
    }
  });

  it("flags an unresolved image reference", async () => {
    const result = await render(
      { post: post(), revision: revision("![x](ghost.png)"), images: [] },
      config,
    );
    expect(result.warnings).toEqual([
      "The image “ghost.png” isn’t on this post. Upload it, or check the file name.",
    ]);
  });

  it("checks an image referenced by its full address on this instance like a name, and says to use the name (SPEC §4)", async () => {
    const result = await render(
      {
        post: post(),
        revision: revision("![A cat](https://media.example/posts/p1/cat.png)"),
        images: [image()],
      },
      config,
    );
    expect(result.html).toContain('src="https://media.example/posts/p1/cat.png"');
    expect(result.html).toContain('width="600" height="300"');
    expect(result.warnings).toEqual([
      "The image “https://media.example/posts/p1/cat.png” should be referenced as “cat.png”. Use its file name, not its address.",
    ]);
  });

  it("flags an image addressed on this instance that isn't this post's: deleted, or another post's (SPEC §4)", async () => {
    for (const href of [
      "https://media.example/posts/p1/gone.png",
      "https://media.example/posts/p2/cat.png",
    ]) {
      const result = await render(
        { post: post(), revision: revision(`![A cat](${href})`), images: [image()] },
        config,
      );
      expect(result.html).toContain(`src="${href}"`);
      expect(result.warnings).toEqual([
        `The image “${href}” isn’t on this post. Upload it to this post and reference it by its file name.`,
      ]);
    }
  });

  describe("a reference that didn't become an image (SPEC §4)", () => {
    const warningFor = (written: string) =>
      `“${written}” won’t show as an image, so readers will see it as typed. Check it for a space or a stray bracket, and reference an uploaded image by its file name.`;
    const warningsOf = async (markdown: string) =>
      (await render({ post: post(), revision: revision(markdown), images: [] }, config)).warnings;

    it("warns on one the parser left as text, wherever it sits", async () => {
      const broken = "![A cat](my cat.png)";
      for (const markdown of [
        broken,
        `Before ${broken} after`,
        `# ${broken}`,
        `> ${broken}`,
        `- ${broken}`,
        `**${broken}**`,
        `| a |\n| - |\n| ${broken} |`,
      ]) {
        expect(await warningsOf(markdown), markdown).toEqual([warningFor(broken)]);
      }
    });

    it("warns on the name a macOS screenshot gets, narrow no-break space included", async () => {
      const broken = "![Shot 9.41 AM.png](Shot 9.41 AM.png)";
      expect(await warningsOf(broken)).toEqual([warningFor(broken)]);
    });

    it("warns on each one, and on one with no closing parenthesis", async () => {
      expect(await warningsOf("![a](b c)\n\n![d](e f)")).toEqual([
        warningFor("![a](b c)"),
        warningFor("![d](e f)"),
      ]);
      expect(await warningsOf("![a](b c")).toEqual([warningFor("![a](b c")]);
    });

    it("says nothing of a reference shown as code or escaped on purpose", async () => {
      for (const markdown of [
        "Write `![A cat](my cat.png)` to add an image.",
        "```\n![A cat](my cat.png)\n```",
        "\\![A cat](my cat.png)",
      ]) {
        expect(await warningsOf(markdown), markdown).toEqual([]);
      }
    });

    it("says nothing of text with the same punctuation that reads as no reference", async () => {
      expect(await warningsOf("Wow! [This](https://x.com) and hey![that] (there)")).toEqual([]);
    });

    it("doesn't change the email", async () => {
      const input = { post: post(), revision: revision("![a](b c)"), images: [] };
      const result = await render(input, config);
      expect(result.warnings).toHaveLength(1);
      expect(result.html).toContain("![a](b c)");
      expect(result.html).not.toContain("<img");
    });
  });

  it("says nothing of an image uploaded to the post that it doesn't use (SPEC §4)", async () => {
    const result = await render(
      { post: post(), revision: revision("Just words"), images: [image()] },
      config,
    );
    expect(result.warnings).toEqual([]);
  });

  it("passes an image on another host through untouched, with no warning of its own", async () => {
    const href = "https://elsewhere.example/posts/p1/cat.png";
    const result = await render(
      { post: post(), revision: revision(`![A cat](${href})`), images: [image()] },
      config,
    );
    expect(result.html).toContain(`src="${href}"`);
    expect(result.html).toContain(`src="${href}" alt="A cat" style=`); // no size: not ours
    expect(result.warnings).toEqual([]);
  });

  it("prints the mailing address in the built-in template's footer only when one is set (SPEC §9)", async () => {
    const input = { post: post(), revision: revision("body"), images: [] };
    const addressLine = (html: string) =>
      /<div class="address"[^>]*>([^<]*)<\/div>/.exec(html)?.[1];
    const blank = await render(input, config);
    expect(addressLine(blank.html)).toBe("");
    const set = await render(input, config, {
      ...defaultBranding(),
      address: "PO Box 1142, Portland, OR 97207",
    });
    expect(addressLine(set.html)).toBe("PO Box 1142, Portland, OR 97207");
  });

  it("shows readers nothing of an upload placeholder left in the post, and warns of nothing", async () => {
    // The editor's placeholder, left behind by a tab closed while the image was uploading.
    const placeholder = '<!-- Uploading "cat.png"… -->';
    const result = await render(
      { post: post(), revision: revision(`Before.\n\n${placeholder}\n\nAfter.`), images: [] },
      config,
    );
    expect(result.html).toContain(placeholder); // still a comment, not escaped into text
    expect(result.text).not.toContain("Uploading");
    expect(result.warnings).toEqual([]);
  });

  it("is deterministic (same input → same bytes)", async () => {
    const input = { post: post(), revision: revision("# Same\n\ntext"), images: [] };
    expect((await render(input, config)).html).toBe((await render(input, config)).html);
  });

  it("runs the hygiene pass over author HTML", async () => {
    const result = await render(
      {
        post: post(),
        revision: revision("Hi\n\n<script>alert(1)</script>"),
        images: [],
      },
      config,
    );
    expect(result.html).not.toContain("<script");
  });

  it("keeps a post's words about script URLs as written, in the HTML and the text part (I5)", async () => {
    const markdown = [
      "## JavaScript: the good parts",
      "",
      "A link like `javascript:void(0)` does nothing, and [the book](https://en.wikipedia.org/wiki/JavaScript:_The_Good_Parts) says why.",
      "",
      "```html",
      '<a href="javascript:void(0)">Close</a>',
      "```",
    ].join("\n");
    const result = await render({ post: post(), revision: revision(markdown), images: [] }, config);
    expect(result.html).toContain("JavaScript: the good parts</h2>");
    expect(result.html).toContain("<code>javascript:void(0)</code>");
    expect(result.html).toContain(
      'href="https://en.wikipedia.org/wiki/JavaScript:_The_Good_Parts"',
    );
    expect(result.html).toContain('&lt;a href="javascript:void(0)"&gt;Close&lt;/a&gt;');
    expect(result.html).not.toContain("unsafe:");
    expect(result.text).toContain(
      [
        "JavaScript: the good parts",
        "",
        "A link like javascript:void(0) does nothing, and the book (https://en.wikipedia.org/wiki/JavaScript:_The_Good_Parts) says why.",
        "",
        '<a href="javascript:void(0)">Close</a>',
      ].join("\n"),
    );
  });

  it("links every email's web version through the post's unlisted link on the app's origin, never its archive address (SPEC §5)", async () => {
    const result = await render(
      { post: post({ slug: "weekly-news" }), revision: revision("body"), images: [] },
      config,
    );
    const link = "https://app.example/email/01234567-89abcdef-01234567-89abcdef";
    expect(result.text).toContain(`View in browser: ${link}`);
    expect(result.html).not.toContain("weekly-news");
  });

  it("produces a text part with links and the unsubscribe sentinel", async () => {
    const result = await render(
      { post: post(), revision: revision("Read [here](https://x.com) now"), images: [] },
      config,
    );
    expect(result.text).toContain("here (https://x.com)");
    expect(result.text).toContain(`Unsubscribe: ${UNSUB_SENTINEL}`);
    expect(result.text).toContain(
      "View in browser: https://app.example/email/01234567-89abcdef-01234567-89abcdef",
    );
  });

  it("ends the text part's footer with the mailing address only when one is set (SPEC §9)", async () => {
    const input = { post: post(), revision: revision("body"), images: [] };
    const footer = [
      "body",
      "",
      "—",
      "Powered by Kestrel",
      "View in browser: https://app.example/email/01234567-89abcdef-01234567-89abcdef",
      `Unsubscribe: ${UNSUB_SENTINEL}`,
    ];
    const blank = await render(input, config);
    expect(blank.text).toBe([...footer, ""].join("\n"));
    const set = await render(input, config, {
      ...defaultBranding(),
      address: "PO Box 1142, Portland, OR 97207",
    });
    expect(set.text).toBe([...footer, "PO Box 1142, Portland, OR 97207", ""].join("\n"));
  });

  it("leaves the address out of the text part while the template leaves out its placeholder, so the parts agree (SPEC §9)", async () => {
    const input = { post: post(), revision: revision("body"), images: [] };
    const address = "PO Box 1142, Portland, OR 97207";
    const without = await render(input, config, {
      ...defaultBranding(),
      template: '{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>',
      address,
    });
    expect(without.html).not.toContain(address);
    expect(without.text).not.toContain(address);
    expect(without.text.endsWith(`Unsubscribe: ${UNSUB_SENTINEL}\n`)).toBe(true);
    const withIt = await render(input, config, {
      ...defaultBranding(),
      template:
        '{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a><p>{{ .Publication.Address }}</p>',
      address,
    });
    expect(withIt.html).toContain(address);
    expect(withIt.text.endsWith(`Unsubscribe: ${UNSUB_SENTINEL}\n${address}\n`)).toBe(true);
  });

  it("substituteRecipient replaces the per-recipient sentinels", async () => {
    const result = await render({ post: post(), revision: revision("hi"), images: [] }, config);
    const sub = substituteRecipient(result, {
      ".Email.UnsubscribeURL": "https://app.example/u/abc",
      ".Email.SentTo": "reader@example.com",
    });
    expect(sub.subject).toBe(result.subject);
    expect(sub.html).not.toContain(UNSUB_SENTINEL);
    expect(sub.html).toContain("https://app.example/u/abc");
    expect(sub.text).not.toContain(UNSUB_SENTINEL);
  });

  it("fills {{ .Email.SentTo }} with the recipient's address at delivery", async () => {
    const branding = {
      template:
        '<div class="email">{{ .Post.Body }}<footer>Sent to {{ .Email.SentTo }} · ' +
        '<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a></footer></div>',
      name: "N",
      tagline: "t",
      logoUrl: "",
      address: "",
      senderName: "",
    };
    const result = await render(
      { post: post(), revision: revision("hi"), images: [] },
      config,
      branding,
    );
    // Frozen with the sentinel, not any recipient address (I3).
    expect(result.html).toContain(SENTTO_SENTINEL);
    const sub = substituteRecipient(result, {
      ".Email.UnsubscribeURL": "https://app.example/u/abc",
      ".Email.SentTo": "reader@example.com",
    });
    expect(sub.html).not.toContain(SENTTO_SENTINEL);
    expect(sub.html).toContain("reader@example.com");
  });

  it("delivery substitution is byte-identical to a raw sentinel replacement (flavor 2, I5)", async () => {
    // The unified delivery pass must emit the exact bytes the pre-unification split/join
    // did, for a fixed (post, template, recipient) — the unification changes no wire byte.
    const branding = {
      template:
        '<div class="email">{{ .Post.Body }}<footer>Sent to {{ .Email.SentTo }} · ' +
        '<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a></footer></div>',
      name: "N",
      tagline: "t",
      logoUrl: "",
      address: "",
      senderName: "",
    };
    const result = await render(
      { post: post(), revision: revision("# Hi\n\nbody"), images: [] },
      config,
      branding,
    );
    // A multi-param URL (with `&`) proves the unsubscribe URL is inserted RAW, not
    // attribute-escaped — the property flavor 2 preserves. `sentTo` here has no special
    // characters, so its attribute-safe form equals its raw form and a plain join matches.
    const url = "https://app.example/unsubscribe?token=abc&uid=42";
    const sentTo = "reader@example.com";
    const sub = substituteRecipient(result, {
      ".Email.UnsubscribeURL": url,
      ".Email.SentTo": sentTo,
    });
    expect(sub.html).toBe(
      result.html.split(UNSUB_SENTINEL).join(url).split(SENTTO_SENTINEL).join(sentTo),
    );
    expect(sub.text).toBe(
      result.text.split(UNSUB_SENTINEL).join(url).split(SENTTO_SENTINEL).join(sentTo),
    );
    expect(sub.html).toContain(`href="${url}"`); // the `&` survives unescaped
  });

  it("fills the template with the publication identity + a custom template's markup", async () => {
    const branding = {
      template:
        '<html><body><div class="email">{{ .Post.Body }}<footer>{{ .Publication.Name }} · ' +
        '<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a> · ' +
        '<a href="{{ .Email.ViewInBrowserURL }}">View in browser</a></footer></div></body></html>',
      name: "Field Notes",
      tagline: "Notes on keeping a small newsletter",
      logoUrl: "https://media.example/branding/logo?v=1",
      address: "123 Marsh Lane",
      senderName: "",
    };
    const result = await render(
      { post: post(), revision: revision("# Hi\n\nbody"), images: [] },
      config,
      branding,
    );
    expect(result.html).toContain("Field Notes");
    expect(result.html).toContain(UNSUB_SENTINEL);
    // The view-in-browser variable is filled with the archive URL.
    expect(result.html).toContain("https://app.example/email/01234567-89abcdef-01234567-89abcdef");
    expect(result.warnings).toEqual([]);
  });

  it("renders the built-in sign-off without an image when no logo is set, and with it when one is", async () => {
    const input = { post: post(), revision: revision("# Hi\n\nbody"), images: [] };
    const bare = await render(input, config, { ...defaultBranding(), name: "Field Notes" });
    // No <img src=""> in the email, and so none on the permanent archive page (I3).
    expect(bare.html).not.toMatch(/<img[^>]*class="logo"/);
    expect(bare.html).not.toMatch(/src=""/);
    expect(bare.html).toContain("Field Notes");

    const logoUrl = "https://media.example/branding/logo?v=1";
    const signed = await render(input, config, {
      ...defaultBranding(),
      name: "Field Notes",
      logoUrl,
    });
    expect(signed.html).toMatch(
      /<img[^>]*class="logo"[^>]*src="https:\/\/media\.example\/branding\/logo\?v=1"/,
    );
    expect(signed.html).toMatch(/<img[^>]*alt="Field Notes"/);
  });

  it("ships light+dark support: advertises the color-scheme and keeps a dark @media block", async () => {
    const result = await render(
      { post: post(), revision: revision("# Hi\n\nbody"), images: [] },
      config,
    );
    // color-scheme opts the email into client dark handling…
    expect(result.html).toContain('content="light dark"');
    // …and the dark rules survive inlining as an @media block (they can't be inlined).
    expect(result.html).toContain("prefers-color-scheme: dark");
    expect(result.html).toContain("#ededed"); // light body text in dark mode
  });

  it("sets a quote off with a grey bar and muted text, inline so mail clients keep it, and a dark variant", async () => {
    const result = await render(
      {
        post: post(),
        revision: revision("Before.\n\n> A line worth quoting.\n\nAfter."),
        images: [],
      },
      config,
    );
    const quote = result.html.match(/<blockquote\b[^>]*>/)?.[0] ?? "";
    expect(quote).toMatch(/style="[^"]*border-left: 3px solid #d4d4d8/);
    expect(quote).toMatch(/style="[^"]*padding: 0 0 0 16px/);
    expect(quote).toMatch(/style="[^"]*color: #52525b/);
    // The dark palette can't be inlined, so it rides the kept @media block.
    const dark = result.html.slice(result.html.indexOf("prefers-color-scheme: dark"));
    expect(dark).toMatch(/\.email blockquote\s*\{[^}]*border-left-color: #52525b !important/);
    // Only the quote takes the bar: the paragraphs around it stay plain.
    expect(result.html).not.toMatch(/<p\b[^>]*border-left/);
  });

  it("falls back to the default template (with a warning) when the active one is invalid", async () => {
    const branding = {
      template: "<div>{{ .Post.Body }}</div>", // no unsubscribe → invalid
      name: "",
      tagline: "",
      logoUrl: "",
      address: "",
      senderName: "",
    };
    const result = await render(
      { post: post(), revision: revision("hi"), images: [] },
      config,
      branding,
    );
    // Defense in depth: an unsubscribe-less template can never ship (I2).
    expect(result.html).toContain(UNSUB_SENTINEL);
    expect(result.warnings.join(" ")).toMatch(
      /^The email template can’t be used, so this shows the default template\. Every email must carry an unsubscribe link\./,
    );
  });
});

// The template is the whole email (SPEC §9): the render adds the hidden preview text, the
// page's two inert anchors, and a doctype, charset and title only where there is none.
describe("the template is the whole email (SPEC §9)", () => {
  const input = { post: post(), revision: revision("# Hi\n\nbody"), images: [] };
  const withTemplate = (template: string) =>
    render(input, config, { ...defaultBranding(), template });
  const PREHEADER =
    '<span style="display:none!important;opacity:0;color:transparent;height:0;width:0;overflow:hidden;">Hi body</span>';
  const count = (html: string, what: RegExp) => [...html.matchAll(what)].length;

  it.each(BUILT_IN_TEMPLATES.map((t) => [t.name, t.html] as const))(
    "renders the built-in %s template as itself, warning of nothing, its email-only regions whole",
    async (name, html) => {
      const result = await withTemplate(html);
      expect(result.warnings).toEqual([]);
      expect(emailOnlyRegionsWhole(result.html)).toBe(true);
      expect(result.html).toContain(`${EMAIL_ONLY_OPEN}`);
      expect(result.html).toContain(`href="${UNSUB_SENTINEL}"`);
      expect(omitEmailOnly(result.html)).toContain("body</p>");
      expect(omitEmailOnly(result.html)).not.toContain(UNSUB_SENTINEL);
      // Its own markup, not the default's: only Signed signs off, and Bare has no column.
      expect(result.html.includes('class="signoff"')).toBe(name === "signed");
      expect(result.html.includes('width="600"')).toBe(name !== "bare");
      expect(count(result.html, /<title>This week in cats<\/title>/g)).toBe(1);
    },
  );

  it("sends a template saved as a fragment as the email it was, once the old frame is written around it", async () => {
    const fragment = [
      "<style>",
      "  .email a { color: #3355cc; }",
      "  @media (prefers-color-scheme: dark) { .email { color: #ededed !important; } }",
      "</style>",
      '<div class="email">',
      "  {{ .Post.Body }}",
      '  <div class="footer">Powered by Kestrel{{ if .IsEmail }} · <a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>{{ end }}</div>',
      "</div>",
    ].join("\n");
    const result = await withTemplate(frameLegacyTemplate(fragment));
    expect(result.warnings).toEqual([
      "Add {{ .Post.Permalink }} so readers can open the post in a browser.",
    ]);
    // The frame every fragment was sent inside, spelled as it was.
    expect(result.html).toContain(
      '<body class="k-bg" style="margin:0;padding:0;background:#ffffff;">',
    );
    expect(result.html).toMatch(
      /<table [^>]*width="664"[^>]*style="max-width:664px;width:100%;background:#ffffff;">/,
    );
    expect(result.html).toMatch(/<td class="k-pad" style="padding:24px 32px 32px;font-family:/);
    expect(result.html).toMatch(/@media \(max-width:560px\) \{\s*\.k-pad \{/);
    expect(count(result.html, /<title>This week in cats<\/title>/g)).toBe(1);
    expect(count(result.html, /<title/g)).toBe(1);
    expect(result.html).toContain(`<!--kestrel:bar-->${PREHEADER}`);
    // The fragment's own content and styles, inside the frame.
    expect(result.html).toMatch(/<div class="email">\s*<h1>Hi<\/h1>/);
    expect(result.html).toMatch(
      /<a href="%%UNSUBSCRIBE_URL%%" style="color: #3355cc;?">Unsubscribe<\/a>/,
    );
    expect(emailOnlyRegionsWhole(result.html)).toBe(true);
    // No new render writes the masthead anchor: the page gets the bar instead.
    expect(result.html).not.toContain(ARCHIVE_MASTHEAD_ANCHOR);
  });

  it("fills {{ .Post.Permalink }} with the post's unlisted link and {{ .Publication.BaseURL }} with the app's address", async () => {
    const result = await withTemplate(
      '<html><body>{{ .Post.Body }}<a id="u" href="{{ .Email.UnsubscribeURL }}">u</a>' +
        '<a id="p" href="{{ .Post.Permalink }}">p</a><a id="v" href="{{ .Email.ViewInBrowserURL }}">v</a>' +
        '<a id="h" href="{{ .Publication.BaseURL }}">h</a></body></html>',
    );
    expect(result.warnings).toEqual([]);
    const link = "https://app.example/email/01234567-89abcdef-01234567-89abcdef";
    expect(result.html).toContain(`<a id="p" href="${link}">p</a>`);
    expect(result.html).toContain(`<a id="v" href="${link}">v</a>`);
    expect(result.html).toContain('<a id="h" href="https://app.example/">h</a>');
  });

  it("gives a template with no title and no charset both, and the two anchors", async () => {
    const result = await withTemplate(
      '<html><head><style>p { color: #111111; }</style></head><body><main>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Post.Permalink }}">v</a></main></body></html>',
    );
    expect(result.warnings).toEqual([]);
    expect(result.html).toMatch(/^<!doctype html><html><head><meta charset="utf-8">/);
    expect(result.html).toContain(
      `<title>This week in cats</title>${ARCHIVE_HEAD_ANCHOR}</head><body>${ARCHIVE_BAR_ANCHOR}${PREHEADER}<main>`,
    );
    expect(count(result.html, /<!doctype/gi)).toBe(1);
    expect(count(result.html, /kestrel:head/g)).toBe(1);
    expect(count(result.html, /kestrel:bar/g)).toBe(1);
  });

  it("gives a template that has a doctype, a charset and a title no second one", async () => {
    const result = await withTemplate(
      '<!doctype html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><title>Mine</title></head><body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a><a href="{{ .Post.Permalink }}">v</a></body></html>',
    );
    expect(result.warnings).toEqual([]);
    expect(count(result.html, /<!doctype/gi)).toBe(1);
    expect(count(result.html, /charset/g)).toBe(1);
    expect(count(result.html, /<title/g)).toBe(1);
    expect(result.html).toContain("<title>Mine</title>");
    expect(result.html).toContain(
      `${ARCHIVE_HEAD_ANCHOR}</head><body>${ARCHIVE_BAR_ANCHOR}${PREHEADER}`,
    );
  });

  it("escapes the subject into the title it adds", async () => {
    const subject = "Cats & <dogs>";
    const result = await render(
      { post: post({ subject }), revision: revision("body", { subject }), images: [] },
      config,
      {
        ...defaultBranding(),
        template:
          '<html><body>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">u</a></body></html>',
      },
    );
    expect(result.html).toContain("<title>Cats &amp; &lt;dogs&gt;</title>");
  });

  it("renders a template with no <html> element to a document, preview text first in its body, and warns (SPEC §9)", async () => {
    const result = await withTemplate(
      '<div>{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">x</a></div>',
    );
    expect(result.warnings).toEqual([
      "Add {{ .Post.Permalink }} so readers can open the post in a browser.",
      NO_HTML_ELEMENT,
    ]);
    // The template as written, with nothing around it: no column, padding, or font.
    expect(result.html).toBe(
      `<!doctype html><html><head><meta charset="utf-8"><title>This week in cats</title>${ARCHIVE_HEAD_ANCHOR}</head>` +
        `<body>${ARCHIVE_BAR_ANCHOR}${PREHEADER}<div><h1>Hi</h1>\n<p>body</p>\n<a href="${UNSUB_SENTINEL}">x</a></div></body></html>`,
    );
  });
});

describe("email-only regions the HTML parser rearranges", () => {
  const input = { post: post(), revision: revision("POSTBODY"), images: [] };
  const withTemplate = (template: string) =>
    render(input, config, { ...defaultBranding(), template });

  it("falls back to the default when a table pushes the post into a region, so the archive keeps the post", async () => {
    // Valid as text, but the parser moves the post ahead of the <table>, inside the region.
    const result = await withTemplate(
      '{{ if .IsEmail }}<table><tr><td><a href="{{ .Email.UnsubscribeURL }}">u</a></td></tr>{{ end }}{{ .Post.Body }}</table>',
    );
    expect(result.warnings.join(" ")).toMatch(
      /doesn’t wrap whole elements, so this shows the default template\./,
    );
    expect(result.html).toBe((await withTemplate(DEFAULT_EMAIL_TEMPLATE)).html);
    expect(omitEmailOnly(result.html)).toContain("POSTBODY");
  });

  it("falls back to the default when a region tag sits inside an attribute", async () => {
    const result = await withTemplate(
      '{{ .Post.Body }}<a title="{{ if .IsEmail }}">x</a><a href="{{ .Email.UnsubscribeURL }}">u</a>{{ end }}',
    );
    expect(result.warnings.join(" ")).toMatch(/shows the default template/);
  });

  it("renders the built-in template's own region whole, since the fallback trusts it", async () => {
    expect(emailOnlyRegionsWhole((await withTemplate(DEFAULT_EMAIL_TEMPLATE)).html)).toBe(true);
  });

  it("keeps a region that wraps whole elements, even inside a table cell", async () => {
    const result = await withTemplate(
      '{{ .Post.Body }}<table><tr><td>{{ if .IsEmail }}<a href="{{ .Email.UnsubscribeURL }}">u</a><br>{{ end }}</td></tr></table>',
    );
    expect(result.warnings.join(" ")).not.toMatch(/shows the default template/);
    expect(omitEmailOnly(result.html)).toContain("POSTBODY");
    expect(omitEmailOnly(result.html)).not.toContain(">u</a>");
  });
});

// A template's text can hold the post and the unsubscribe link while the email a parser
// makes of it shows neither, so the render reads the email, not the text.
describe("what a parser leaves out of a template's email (I2)", () => {
  const input = { post: post(), revision: revision("POSTBODY"), images: [] };
  const withTemplate = (template: string) =>
    render(input, config, { ...defaultBranding(), template });
  const LINK = '<a href="{{ .Email.UnsubscribeURL }}">u</a>';

  it.each([
    [
      "the unsubscribe link in a <title> with no <head> around it",
      "<html><title>{{ .Email.UnsubscribeURL }}</title><body>{{ .Post.Body }}</body></html>",
    ],
    [
      "the post and the link in a <head> that is never closed",
      "<html><head><title>{{ .Email.UnsubscribeURL }}{{ .Post.Body }}</title><body>x</body></html>",
    ],
    ["the link inside a comment", `<html><body>{{ .Post.Body }}<!-- ${LINK} --></body></html>`],
    [
      "the link inside a <template> element",
      `<html><body>{{ .Post.Body }}<template>${LINK}</template></body></html>`,
    ],
    [
      "the post inside a <textarea>",
      `<html><body><textarea>{{ .Post.Body }}</textarea>${LINK}</body></html>`,
    ],
  ])("falls back to the default template with %s", async (_what, template) => {
    const result = await withTemplate(template);
    expect(result.warnings.join(" ")).toMatch(
      /The email template can’t be used, so this shows the default template\. .* doesn’t reach the email’s body/,
    );
    expect(result.html).toContain(`href="${UNSUB_SENTINEL}"`);
    expect(result.html).toMatch(/<p>POSTBODY<\/p>/);
    expect(result.html).toContain('class="k-outer"');
  });

  it("keeps a template whose post and link a reader is shown, and freezes no trace of the check", async () => {
    const result = await withTemplate(`<html><body>{{ .Post.Body }}${LINK}</body></html>`);
    expect(result.warnings.join(" ")).not.toMatch(/shows the default template/);
    expect(result.html).toContain(`<p>POSTBODY</p>\n<a href="${UNSUB_SENTINEL}">u</a>`);
    expect(result.html).not.toContain("kestrel:post");
  });

  it("puts the preview text after a <body> tag whose attribute holds a >, never inside it", () => {
    const out = finishDocument('<html><head></head><body data-x="a>b"><p>x</p></body></html>', {
      subject: "S",
      preheader: "P",
    });
    expect(out).toContain(`<body data-x="a>b">${ARCHIVE_BAR_ANCHOR}<span style=`);
    expect(out).toContain("P</span><p>x</p>");
  });

  it("ends the head at its own </head>, not one written in a comment or a <style>", () => {
    const out = finishDocument(
      '<html><head><!-- </head> --><style>a::after{content:"</head><body>"}</style></head><body>x</body></html>',
      { subject: "S", preheader: "" },
    );
    expect(out).toContain(
      '<!-- </head> --><style>a::after{content:"</head><body>"}</style><title>S</title><!--kestrel:head--></head><body><!--kestrel:bar-->',
    );
  });
});

// The email names the publication as the reader pages do: the publisher's name, else none
// at all, never a made-up one, and never the sending address's name, which is the sender's.
describe("the publication name in the email (SPEC §9)", () => {
  const input = () => ({ post: post(), revision: revision("# Hi\n\nbody"), images: [] });
  const signOffName = (html: string) => /<div class="name"[^>]*>([^<]*)<\/div>/.exec(html)?.[1];

  function brandingFrom(fromAddress: string, name = "") {
    const cfg = { ...config, fromAddress };
    const settings = {
      ...DEFAULT_SETTINGS,
      publication: { ...DEFAULT_SETTINGS.publication, name },
    };
    return { cfg, branding: resolveBranding(settings, cfg) };
  }

  async function emailFrom(fromAddress: string, name = ""): Promise<string> {
    const { cfg, branding } = brandingFrom(fromAddress, name);
    return (await render(input(), cfg, branding)).html;
  }

  it("signs off with no name while the publisher has set none, whatever the sending address carries", async () => {
    for (const from of [
      "news@send.example",
      "<news@send.example>",
      '"Birds Weekly" <news@send.example>',
    ]) {
      const html = await emailFrom(from);
      expect(signOffName(html), from).toBe("");
      expect(html, from).not.toContain("Birds Weekly");
    }
  });

  it("signs off with the publisher's name", async () => {
    expect(signOffName(await emailFrom("Other <news@send.example>", "Field Notes"))).toBe(
      "Field Notes",
    );
  });

  it("carries the sender's display name beside the render: the publication's name over a bare address, a name in the address over it, and none with neither", () => {
    expect(brandingFrom("news@send.example", "Field Notes").branding.senderName).toBe(
      "Field Notes",
    );
    expect(brandingFrom("Other <news@send.example>", "Field Notes").branding.senderName).toBe(
      "Other",
    );
    expect(brandingFrom("news@send.example").branding.senderName).toBe("");
  });
});

// The text part is read from the content HTML, where the renderer escaped what the
// publisher wrote, so undoing that escaping has to give back exactly what they wrote.
describe("the text part shows what the post says (SPEC §10)", () => {
  async function textOf(markdown: string): Promise<string> {
    return (await render({ post: post(), revision: revision(markdown), images: [] }, config)).text;
  }

  it("shows a literal HTML entity as written, as the HTML part does", async () => {
    const text = await textOf("Write `&lt;div&gt;` to show a tag.");
    expect(text).toContain("Write &lt;div&gt; to show a tag.");
  });

  it("shows each literal entity it knows as written, not as its character", async () => {
    const text = await textOf("`&quot;` and `&#39;` and `&nbsp;` and `&amp;`");
    expect(text).toContain("&quot; and &#39; and &nbsp; and &amp;");
  });

  it("shows the characters the renderer escapes as themselves", async () => {
    const text = await textOf(`a < b, a > b, AT&T, "quoted" and it's`);
    expect(text).toContain(`a < b, a > b, AT&T, "quoted" and it's`);
  });
});
