/**
 * Public reader pages: the home page at `/` (§5 front door — identity + a
 * subscribe CTA, never a bounce to admin), the archive index at the archive base
 * path (every published post listed in the archive), and each post page — a started Send's frozen rendered_html,
 * the reviewed, delivered copy (I3), with edits that leave the content untouched and
 * only fill reserved anchors: the per-recipient unsubscribe sentinel becomes a generic
 * manage-subscription link (a public page has no single recipient), the inert
 * anchors become browser-only chrome (the bar above the email and the reader ground)
 * that never ships in an email, and the template's email-only regions are left out.
 */

import { formatPublicationDate } from "../../shared/time_zone";
import { getBySlug, getByUnlistedToken, type PostRow } from "../db/posts";
import { listPublishedPosts, publishedSendForPost, type SendRow } from "../db/sends";
import { getSettingsForDisplay } from "../db/settings";
import type { Config } from "../env";
import { archiveAnswers } from "../lib/archive_address";
import { describeHead, type PageDescription, postDescription } from "../lib/describe";
import {
  ARCHIVE_BAR_HEAD,
  ARCHIVE_POST_HEAD,
  archiveDevDashboardChrome,
  archiveIndexPage,
  archiveLink,
  landingPage,
  type ReaderIdentity,
  readerIconLink,
} from "../lib/page";
import { POST_PAGE_SECURITY_HEADERS } from "../lib/page_headers";
import {
  ARCHIVE_BAR_ANCHOR,
  ARCHIVE_HEAD_ANCHOR,
  ARCHIVE_MASTHEAD_ANCHOR,
  archiveBar,
  archiveMasthead,
  archiveUrl,
  omitEmailOnly,
} from "../render/render";
import { fillDeliveryTokens } from "../render/template_engine";
import type { RequestContext } from "../router";
import { param } from "../router";
import { readSignups } from "../services/sending";
import {
  archiveHomeUrl,
  devDashboardUrl,
  identityOf,
  postHomeUrl,
  readerIdentity,
  readerMessage,
} from "./reader";

/** A post's date as the reader surface shows it: the publication's day, from its time zone
 *  (SPEC §9), with no zone named; the day in UTC while none is set. Computed when the page is
 *  served, so a zone change can move the date of a post sent near midnight. */
export function formatPublishedDate(
  ms: number,
  identity: Pick<ReaderIdentity, "timeZone">,
): string {
  return formatPublicationDate(ms, identity.timeZone ?? null);
}

/** The public front door (§5): a home page featuring the latest post over a few
 *  recent ones, with the publication identity and a subscribe call to action, or the
 *  subscribe form alone when the publisher has turned the posts off (§9). Never
 *  bounces a visitor toward an admin path (§11). */
export async function landing(c: RequestContext): Promise<Response> {
  const [settings, signups] = await Promise.all([
    getSettingsForDisplay(c.env.DB),
    readSignups(c.env.DB, c.config),
  ]);
  const identity = identityOf(settings, c.config);
  const showPosts = settings.home.showPosts;
  // The form-only page lists nothing, so it reads no posts.
  const posts = showPosts ? await listPublishedPosts(c.env.DB, 6) : [];
  const mapped = posts.map((i) => ({
    title: i.subject,
    url: archiveUrl(c.config, i.slug),
    dateLabel: formatPublishedDate(i.published_at, identity),
  }));
  const [featured, ...recent] = mapped;
  return landingPage({
    identity,
    subscribeUrl: `${c.config.appOrigin}/subscribe`,
    homeUrl: `${c.config.appOrigin}/`,
    archiveUrl: archiveHomeUrl(c.config),
    showPosts,
    featured,
    recent,
    signups,
    devDashboardUrl: devDashboardUrl(c.config),
  });
}

/** The full public archive index: every published post (its send has started) listed in the
 *  archive, an email-only post left out (SPEC §5), newest first, linking to their permanent (canonical) archive URLs. */
export async function archiveIndex(c: RequestContext): Promise<Response> {
  const [posts, identity, signups] = await Promise.all([
    listPublishedPosts(c.env.DB),
    readerIdentity(c, c.config),
    readSignups(c.env.DB, c.config),
  ]);
  return archiveIndexPage({
    identity,
    subscribeUrl: signups === "open" ? `${c.config.appOrigin}/subscribe` : undefined,
    homeUrl: `${c.config.appOrigin}/`,
    archiveUrl: archiveHomeUrl(c.config),
    posts: posts.map((i) => ({
      title: i.subject,
      url: archiveUrl(c.config, i.slug),
      dateLabel: formatPublishedDate(i.published_at, identity),
    })),
    devDashboardUrl: devDashboardUrl(c.config),
  });
}

/** A frozen email as its post page shows it (SPEC §5, I3). Four edits, all at reserved
 *  markers, none touching the reviewed content: the per-recipient slots filled for no one
 *  (the generic unsubscribe link, and an empty sent-to address so none leaks), the
 *  template's email-only regions left out, the browser-only bar above the email (plus, in
 *  local dev only, the "Open dashboard" pill), and the hosted-page <head> chrome (the bar's
 *  styles, the reader ground, the logo as the tab icon, and the description and
 *  link-preview tags), which never ships in an email. An email frozen before the bar carries
 *  the masthead anchor inside its column, and keeps its masthead there. The public post
 *  page and the publisher's web version both build from this, so the web version is the
 *  page. */
export function webVersion(
  html: string,
  opts: {
    config: Config;
    identity: ReaderIdentity;
    /** The date the masthead carries: when the post went out, or will. */
    dateMs: number;
    devDashboardUrl?: string;
    /** What the page says about itself to search engines and link previews
     *  (`postPageDescription`). */
    describe?: PageDescription;
  },
): string {
  const chrome = {
    name: opts.identity.name,
    dateLabel: formatPublishedDate(opts.dateMs, opts.identity),
    // The home page, or the archive list when the archive is on another origin, so an
    // apex-hosted post stays on the apex instead of jumping to the app subdomain.
    homeUrl: postHomeUrl(opts.config),
    leadsHome: opts.config.archiveOrigin === opts.config.appOrigin,
  };
  // Which anchor the email was frozen with says which page it gets: no later render can
  // change a sent email's bytes, so its page keeps the chrome those bytes were made for.
  const inColumn = html.includes(ARCHIVE_MASTHEAD_ANCHOR);
  const dev = archiveDevDashboardChrome(opts.devDashboardUrl);
  // Same delivery resolver as a real send, one phase later — then swap the inert anchors.
  return fillDeliveryTokens(
    omitEmailOnly(html),
    { ".Email.UnsubscribeURL": `${opts.config.appOrigin}/unsubscribe`, ".Email.SentTo": "" },
    "html",
  )
    .split(inColumn ? ARCHIVE_MASTHEAD_ANCHOR : ARCHIVE_BAR_ANCHOR)
    .join((inColumn ? archiveMasthead(chrome) : archiveBar(chrome)) + dev.masthead)
    .split(ARCHIVE_HEAD_ANCHOR)
    .join(
      (inColumn ? ARCHIVE_POST_HEAD : ARCHIVE_BAR_HEAD) +
        (opts.describe ? describeHead(opts.describe) : "") +
        readerIconLink(opts.identity.logoUrl) +
        dev.head,
    );
}

/**
 * What a post page says about itself (SPEC §5): the subject as the title, the post's opening
 * text as readers received it (the frozen plain-text part, `postDescription`), or the tagline
 * when the post opens with no prose, and the logo as the image. The address is the post's
 * archive address, and only while the post is listed: an email-only post's page is reached
 * by its unlisted link, a secret no tag repeats, so its preview names no address.
 */
export function postPageDescription(
  config: Config,
  identity: ReaderIdentity,
  post: { slug: string; emailOnly: boolean },
  frozen: { subject: string; text: string },
): PageDescription {
  return {
    type: "article",
    title: frozen.subject,
    description: postDescription(frozen.text, frozen.subject) || (identity.tagline ?? ""),
    url: post.emailOnly ? undefined : archiveUrl(config, post.slug),
    image: identity.logoUrl,
  };
}

/** One page for every archive address with no published post (see `archivePage`). */
export function nothingHereYetPage(c: RequestContext): Promise<Response> {
  return readerMessage(c, {
    title: "Nothing here yet",
    eyebrow: "Archive",
    headline: "Nothing here yet",
    ledeHtml: "A post appears here as soon as it’s sent.",
    afterHtml: archiveLink(archiveHomeUrl(c.config), "Browse the archive"),
    status: 404,
  });
}

/** What a browser gets at any other public address that names no page (the router's fallback,
 *  SPEC §5). It could be anything a reader was after, not a post on its way, so it says only
 *  that nothing is here, in the same shell with the same way onward. */
export function noPageHerePage(c: RequestContext): Promise<Response> {
  return readerMessage(c, {
    title: "No page here",
    eyebrow: "Not found",
    headline: "No page here",
    ledeHtml: "There’s no page at this address.",
    afterHtml: archiveLink(archiveHomeUrl(c.config), "Browse the archive"),
    status: 404,
  });
}

/** A published post's page, from its send's frozen copy (`webVersion`). `noindex` for an
 *  email-only post: anyone with its link can open it, but no list or search engine is
 *  offered it (SPEC §5). A header, not a meta tag, so the frozen copy is served unchanged (I3). */
async function postPage(c: RequestContext, post: PostRow, send: SendRow): Promise<Response> {
  const identity = await readerIdentity(c, c.config);
  const html = webVersion(send.rendered_html, {
    config: c.config,
    identity,
    dateMs: send.started_at ?? send.fire_at,
    devDashboardUrl: devDashboardUrl(c.config),
    describe: postPageDescription(
      c.config,
      identity,
      { slug: post.slug, emailOnly: post.email_only },
      { subject: send.subject, text: send.rendered_text },
    ),
  });
  return new Response(html, {
    headers: {
      ...POST_PAGE_SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      // Checked with the app on every view, since the listing can change at any time: a page
      // taken out of the archive must stop answering at once, and an unlisted link must start
      // forwarding once its post is added (SPEC §5).
      "cache-control": "no-cache",
      ...(post.email_only ? { "x-robots-tag": "noindex" } : {}),
    },
  });
}

/**
 * A post's archive address. It answers only for a published post whose address it is and
 * while the post is listed (`archiveAnswers`); an email-only post's address answers "Nothing
 * here yet" though it stays the post's, unless its email carries this address, as one sent
 * before unlisted links does.
 */
export async function archivePage(c: RequestContext): Promise<Response> {
  const post = await getBySlug(c.env.DB, param(c, "slug"));
  const send = post ? await publishedSendForPost(c.env.DB, post.id) : null;
  if (!post || !send || !archiveAnswers({ emailOnly: post.email_only, webLink: send.web_link })) {
    // One page for every address with no published post, a draft, a scheduled post, an
    // email-only one, or none at all, so it never reveals that a post is on its way or was
    // taken down.
    return nothingHereYetPage(c);
  }
  return postPage(c, post, send);
}

/**
 * A post's unlisted link, the "view in browser" every email of it carries (SPEC §5). Before
 * the post's send starts it answers "Nothing here yet", as any unknown token does. Once it
 * has, a listed post's link forwards to its archive address, temporarily since the listing
 * can change, and an email-only post's link is its page.
 */
export async function unlistedPage(c: RequestContext): Promise<Response> {
  const post = await getByUnlistedToken(c.env.DB, param(c, "token"));
  const send = post ? await publishedSendForPost(c.env.DB, post.id) : null;
  if (!post || !send) {
    return nothingHereYetPage(c);
  }
  // Mail clients' link scanners fetch this on delivery, so the request only reads. The target
  // is the post's own archive address, never anything the request names, so the link can't be
  // used as an open redirect. Not cached, so a listing change takes effect at once, and not
  // indexed, as the unlisted link itself never is.
  if (!post.email_only) {
    return new Response(null, {
      status: 302,
      headers: {
        location: archiveUrl(c.config, post.slug),
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }
  return postPage(c, post, send);
}
