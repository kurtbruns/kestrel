/**
 * The in-app docs: two sets, one per reader. **Publishing** (`docs/publishing/README.md` and
 * its pages) is for the publisher who writes and sends the newsletter; **Self-hosting**
 * (`docs/README.md` and the section folders it lists) is for whoever deploys and runs the
 * instance. The Markdown is bundled into the Worker as Text modules (the `rules` entry in
 * wrangler.jsonc) and served read-only through the authed docs API. The Markdown in `docs/` is
 * the single source of truth, and the pages are NOT editable in the app.
 *
 * Each set's index file is its landing page and its table of contents both: its H1 and
 * intro, then a `##` heading per section with a blurb and a list of the section's pages,
 * numbered when they are steps taken in order. The same files are what GitHub shows and what
 * getkestrel.dev builds its docs from, so the order and the sections are written once. The
 * imports below only make each page's Markdown available by its path.
 *
 * Two projections of the same Markdown: a sanitized HTML *fragment* per doc (no page wrapper)
 * that the SPA injects into its own DOM, and the Markdown itself for an agent to read, with
 * its links pointed at the other pages' Markdown routes. The HTML reuses the low-level
 * `markdownToHtml` util plus the HTML hygiene pass. The content is trusted (the repo's own
 * Markdown, hygiene-passed), so injecting the fragments is safe. This is a Markdown→web-page
 * path, deliberately separate from the single Markdown→email render path (I5, see
 * render/render.ts). See docs/SPEC.md §5 / §11.
 */

import { Lexer, type Token, type Tokens } from "marked";
import access from "../../docs/get-started/access.md";
import awsAccount from "../../docs/get-started/aws-account.md";
import deploy from "../../docs/get-started/deploy.md";
import goLive from "../../docs/get-started/go-live.md";
import productionAccess from "../../docs/get-started/production-access.md";
import receiveReplies from "../../docs/get-started/receive-replies.md";
import ses from "../../docs/get-started/ses.md";
import verify from "../../docs/get-started/verify.md";
import alerts from "../../docs/guides/alerts.md";
import allowClaude from "../../docs/guides/allow-claude.md";
import listGrows from "../../docs/guides/as-your-list-grows.md";
import automate from "../../docs/guides/automate.md";
import rateLimit from "../../docs/guides/rate-limit.md";
import upgrade from "../../docs/guides/upgrade.md";
import connectClaude from "../../docs/publishing/connect-claude.md";
import emailTemplate from "../../docs/publishing/email-template.md";
import getNotified from "../../docs/publishing/get-notified.md";
import nameYourPublication from "../../docs/publishing/name-your-publication.md";
import publishingIndex from "../../docs/publishing/README.md";
import sendingRules from "../../docs/publishing/sending-rules.md";
import shareYourSubscribeLink from "../../docs/publishing/share-your-subscribe-link.md";
import troubleshooting from "../../docs/publishing/troubleshooting.md";
import writeAPost from "../../docs/publishing/write-a-post.md";
import yourList from "../../docs/publishing/your-list.md";
import yourWebsitesMailingList from "../../docs/publishing/your-websites-mailing-list.md";
import selfHostingIndex from "../../docs/README.md";
import configuration from "../../docs/reference/configuration.md";
import sendingDomain from "../../docs/reference/sending-domain-dns.md";
import {
  type DocFragment,
  type DocSection,
  type DocSet,
  type DocsResponse,
  headingAnchor,
} from "../../shared/docs";
import { settingsRoute, settingsSectionTitled } from "../../shared/settings";
import { markdownToHtml } from "../render/markdown";
import { sanitizeEmailHtml } from "../render/sanitize";

// Each page's Markdown by its path under docs/, the path an index links it by.
const PAGES: Record<string, string> = {
  "publishing/your-list.md": yourList,
  "publishing/sending-rules.md": sendingRules,
  "publishing/name-your-publication.md": nameYourPublication,
  "publishing/write-a-post.md": writeAPost,
  "publishing/troubleshooting.md": troubleshooting,
  "publishing/connect-claude.md": connectClaude,
  "publishing/email-template.md": emailTemplate,
  "publishing/share-your-subscribe-link.md": shareYourSubscribeLink,
  "publishing/get-notified.md": getNotified,
  "publishing/your-websites-mailing-list.md": yourWebsitesMailingList,
  "get-started/deploy.md": deploy,
  "get-started/access.md": access,
  "get-started/ses.md": ses,
  "get-started/production-access.md": productionAccess,
  "get-started/receive-replies.md": receiveReplies,
  "get-started/verify.md": verify,
  "get-started/go-live.md": goLive,
  "guides/allow-claude.md": allowClaude,
  "guides/automate.md": automate,
  "guides/alerts.md": alerts,
  "get-started/aws-account.md": awsAccount,
  "guides/rate-limit.md": rateLimit,
  "guides/upgrade.md": upgrade,
  "guides/as-your-list-grows.md": listGrows,
  "reference/configuration.md": configuration,
  "reference/sending-domain-dns.md": sendingDomain,
};

// The sets, Publishing first: the editor's Docs tab is read once Kestrel is running, mostly
// by the publisher. Each index's links resolve against the folder it sits in.
const SET_SOURCES: { id: string; name: string; index: string; path: string }[] = [
  { id: "publishing", name: "Publishing", index: publishingIndex, path: "publishing/README.md" },
  { id: "self-hosting", name: "Self-hosting", index: selfHostingIndex, path: "README.md" },
];

// A page's path under docs/: its folder, then the file. The slug is the file's name, so a
// link to a page never names its folder. File names carry no number, since the index sets the
// order, so a name that starts with a digit is no page and a spec fails on it.
const PAGE_PATH = /^([a-z0-9-]+)\/([a-z][a-z0-9-]*)\.md$/;

/** `href` resolved against the folder of the file at `from` (both relative to docs/), or
 *  null when it climbs out of docs/. */
function resolvePath(from: string, href: string): string | null {
  const parts = from.split("/").slice(0, -1);
  for (const seg of href.split("/")) {
    if (seg === "..") {
      if (!parts.length) {
        return null;
      }
      parts.pop();
    } else if (seg && seg !== ".") {
      parts.push(seg);
    }
  }
  return parts.join("/");
}

/** Every link in a token tree, in document order. */
function linksIn(tokens: Token[] | undefined): string[] {
  const out: string[] = [];
  for (const t of tokens ?? []) {
    if (t.type === "link") {
      out.push((t as Tokens.Link).href);
    }
    const nested = t as { tokens?: Token[]; items?: Token[] };
    out.push(...linksIn(nested.tokens), ...linksIn(nested.items));
  }
  return out;
}

interface IndexSection extends Omit<DocSection, "blurb"> {
  blurb: string;
  pages: string[];
}

/** Read an index: the landing's title and intro, its sections, and the pages each one lists,
 *  as paths under docs/, in order. A link to a path no import provides is skipped here; a
 *  spec fails on it. */
function readIndex(
  index: string,
  path: string,
): { title: string; intro: string; sections: IndexSection[] } {
  let title = "";
  let intro = "";
  const sections: IndexSection[] = [];
  for (const t of Lexer.lex(index)) {
    const current = sections[sections.length - 1];
    if (t.type === "heading" && (t as Tokens.Heading).depth === 1) {
      title = (t as Tokens.Heading).text;
    } else if (t.type === "heading" && (t as Tokens.Heading).depth === 2) {
      const text = (t as Tokens.Heading).text;
      sections.push({
        id: headingAnchor(text),
        title: text,
        blurb: "",
        numbered: false,
        pages: [],
      });
    } else if (t.type === "paragraph" && !current) {
      intro += t.raw;
    } else if (t.type === "paragraph" && current && !current.blurb) {
      current.blurb = t.raw;
    } else if (t.type === "list" && current) {
      current.numbered = (t as Tokens.List).ordered;
      for (const href of linksIn([t])) {
        const page = resolvePath(path, href);
        if (page && page in PAGES) {
          current.pages.push(page);
        }
      }
    }
  }
  return { title, intro, sections };
}

const INDEXES = SET_SOURCES.map((s) => ({ ...s, ...readIndex(s.index, s.path) }));

/** Each set's id, the name its index is served under, and its index's title, in order. */
export function docSets(): { id: string; title: string }[] {
  return INDEXES.map((s) => ({ id: s.id, title: s.title }));
}

/** The path of every bundled page, for a spec to hold against what the indexes list. */
export function bundledPages(): string[] {
  return Object.keys(PAGES);
}

/** Title = the doc's first `# H1`, so titles live in the source markdown. */
function extractTitle(markdown: string, slug: string): string {
  const m = markdown.match(/^#\s+(.+?)\s*$/m);
  return m?.[1]?.trim() || slug;
}

const DOCS = INDEXES.flatMap((set) =>
  set.sections.flatMap((sec) =>
    sec.pages.flatMap((path) => {
      const slug = path.match(PAGE_PATH)?.[2];
      const markdown = PAGES[path];
      return slug && markdown
        ? [
            {
              slug,
              path,
              set: set.id,
              section: sec.id,
              markdown,
              title: extractTitle(markdown, slug),
            },
          ]
        : [];
    }),
  ),
);

// Where a link between docs lands, by the target's path under docs/: a page by its slug, an
// index by its set's id. Both name a route of the same shape, `#/docs/<name>` in the editor
// and `/api/docs/<name>.md` for an agent, so a set's id never collides with a slug (a spec
// holds that).
const TARGETS = new Map<string, string>([
  ...DOCS.map((d): [string, string] => [d.path, d.slug]),
  ...SET_SOURCES.map((s): [string, string] => [s.path, s.id]),
]);

// The fragment shape lives in shared/ so the editor reads the same definition; re-exported
// here as the guide's own.
export type { DocFragment };

// A relative link to a Markdown file, as the HTML carries it, with its anchor. Written
// relative to the file it sits in so the same file works on GitHub.
const MD_HREF = /href="([^"#:]+\.md)(?:#([^"]*))?"/g;
// A link to a heading on the same page: `[Check it](#check-it)`.
const SAME_PAGE_LINK = /href="#([^"/][^"]*)"/g;
// A page naming a section of Settings by the dashboard's own words: **Settings → Notifications**,
// or a place inside one, **Settings → Ways to subscribe → Embed a form**. An existing link is
// matched first, whole, so a name inside one is passed over: an anchor can't hold an anchor.
const SETTINGS_NAME =
  /<a\b[^>]*>[\s\S]*?<\/a>|<strong>Settings → ([^<→]+?)(?: → [^<]*)?<\/strong>/g;

/** Link each section of Settings a page names to that section. This is done here, not in the
 *  Markdown, because only the Docs tab has a dashboard to open: the same words on GitHub, on
 *  getkestrel.dev, and in an agent's copy stay plain rather than becoming links to nowhere. */
export function linkSettingsNames(html: string): string {
  return html.replace(SETTINGS_NAME, (whole, title: string | undefined) => {
    const section = title ? settingsSectionTitled(title) : null;
    return section ? `<a href="#${settingsRoute(section)}">${whole}</a>` : whole;
  });
}

/** Point each link between docs at its in-app route, `#/docs/<slug>`, with its anchor as one
 *  more segment. The room gives each heading GitHub's id for it, so an anchor that works on
 *  GitHub lands on the same heading in the app. A link to a file that is not a doc is left as
 *  written, and a spec catches it. `from` is the linking file's path; `slug` names the page a
 *  same-page link resolves against (a set's index passes the set's id). */
function rewriteDocLinks(html: string, from: string, slug: string): string {
  return html
    .replace(MD_HREF, (whole, href: string, anchor: string | undefined) => {
      const target = TARGETS.get(resolvePath(from, href) ?? "");
      return target ? `href="#/docs/${target}${anchor ? `/${anchor}` : ""}"` : whole;
    })
    .replace(SAME_PAGE_LINK, (_whole, anchor: string) => `href="#/docs/${slug}/${anchor}"`);
}

/** Render Markdown to a sanitized HTML fragment (no page wrapper). Docs carry no post images,
 *  so the image map is empty and the media base is unused. */
function renderFragment(markdown: string, from: string, slug: string): string {
  const warnings: string[] = [];
  const html = markdownToHtml(markdown, {
    images: new Map(),
    mediaBase: "",
    maxWidth: 720,
    warnings,
  });
  return linkSettingsNames(rewriteDocLinks(sanitizeEmailHtml(html), from, slug));
}

/** Each set's landing, from its index: its title, intro, and sections. */
function renderSets(): DocSet[] {
  return INDEXES.map((set) => ({
    id: set.id,
    name: set.name,
    title: set.title,
    // A same-page link in an index resolves against the set's own route, `#/docs/<set>`.
    intro: renderFragment(set.intro, set.path, set.id),
    sections: set.sections.map((sec) => ({
      id: sec.id,
      title: sec.title,
      blurb: sec.blurb ? renderFragment(sec.blurb, set.path, set.id) : "",
      numbered: sec.numbered,
    })),
  }));
}

/** The sets, and every doc in reading order: slug, title, set, section, and rendered
 *  fragment. */
export function renderDocs(): DocsResponse {
  return {
    sets: renderSets(),
    docs: DOCS.map((d) => ({
      slug: d.slug,
      title: d.title,
      set: d.set,
      section: d.section,
      html: renderFragment(d.markdown, d.path, d.slug),
    })),
  };
}

// A relative Markdown link to a Markdown file, `[text](../guides/allow-claude.md#x)`.
const MD_LINK = /\]\(([^)\s#:]+\.md)(#[^)\s]*)?\)/g;
// Code, which shows link syntax as written and is never rewritten: a fenced block, or an
// inline span.
const MD_CODE = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$|`[^`\n]+`/gm;

// Slugs a released page had before it merged into another, so an agent that still names the
// old one, such as an instance's operator context written by an earlier release, reads the
// page that now holds its content.
const FORMER_SLUGS = new Map([
  ["import-format", "your-list"],
  ["scheduling-and-sending", "write-a-post"],
  ["after-a-send", "troubleshooting"],
  ["try-locally", "deploy"],
  ["working-with-claude", "connect-claude"],
]);

/** A doc's Markdown for an agent to read (SPEC §11): a page by its slug or a former slug, or a
 *  set's index by its id, with its links pointed at the other docs' Markdown routes. Null for
 *  a name that is none of these. */
export function docMarkdown(name: string): string | null {
  const slug = FORMER_SLUGS.get(name) ?? name;
  const doc = DOCS.find((d) => d.slug === slug);
  const set = SET_SOURCES.find((s) => s.id === name);
  const from = doc?.path ?? set?.path;
  const markdown = doc?.markdown ?? set?.index;
  return from === undefined || markdown === undefined
    ? null
    : markdownLinksForAgents(markdown, from);
}

/** Point each link to another doc at that doc's own Markdown route, which resolves beside
 *  this one (`allow-claude.md`), so an agent can follow it. `from` is the file's path under
 *  docs/. Code blocks and spans show link syntax as written, so they're left alone. */
export function markdownLinksForAgents(markdown: string, from: string): string {
  const rewrite = (prose: string): string =>
    prose.replace(MD_LINK, (whole, href: string, anchor: string | undefined) => {
      const target = TARGETS.get(resolvePath(from, href) ?? "");
      return target ? `](${target}.md${anchor ?? ""})` : whole;
    });
  let out = "";
  let at = 0;
  for (const m of markdown.matchAll(MD_CODE)) {
    out += rewrite(markdown.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + rewrite(markdown.slice(at));
}
