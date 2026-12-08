/**
 * What every reader page needs from this instance before it can render (SPEC §5): the
 * publication identity, the public archive home, the dev-only dashboard shortcut, and
 * the message-page wrapper built from them. Shared by the archive routes and the
 * token-scoped subscribe, confirm, and unsubscribe routes, so each reader page resolves
 * them the same way.
 */

import { type WebAddress, webAddress } from "../../shared/web_address";
import {
  type AppSettings,
  getSettingsForDisplay,
  onOwnOrigin,
  publicationLogoUrl,
} from "../db/settings";
import type { Config } from "../env";
import {
  forwardingPage,
  type MessagePageOptions,
  messagePage,
  type ReaderIdentity,
} from "../lib/page";
import type { RequestContext } from "../router";

/** The resolved publication identity for a reader page: the publisher's settings, the
 *  name "" while they have set none, so a page words itself without one rather than
 *  carrying a name they didn't choose (SPEC §9; shape in `lib/page.ts`). A corrupt
 *  settings row reads as the defaults, so a reader page never fails on it. */
export async function readerIdentity(c: RequestContext, config: Config): Promise<ReaderIdentity> {
  return identityOf(await getSettingsForDisplay(c.env.DB), config);
}

/** The reader identity in settings already read, for a page that needs more of them. */
export function identityOf(
  { publication: p, timeZone }: Pick<AppSettings, "publication" | "timeZone">,
  config: Config,
): ReaderIdentity {
  return {
    name: p.name,
    tagline: p.tagline,
    website: p.website || undefined,
    logoUrl: publicationLogoUrl(config.mediaPublicBase, p.logo),
    timeZone,
  };
}

/** Where a reader is sent in place of Kestrel's page at each step (SPEC §7). */
export interface ReaderLanding {
  /** After a signup is accepted; null keeps "Check your inbox". */
  afterSubscribe: WebAddress | null;
  /** After a reader is confirmed; null keeps "You're subscribed". */
  afterConfirm: WebAddress | null;
}

/** The landing addresses as saved. One on the app's own origin reads as none: a save refuses
 *  it, and the origin, which is deploy config, can still change under a saved address. */
export function readerLanding(settings: AppSettings, config: Config): ReaderLanding {
  const at = (address: string | null) =>
    onOwnOrigin(address, config) ? null : webAddress(address);
  return {
    afterSubscribe: at(settings.subscribe.afterSubscribeUrl),
    afterConfirm: at(settings.subscribe.afterConfirmUrl),
  };
}

/** What answering a signup or a confirmation reads: the identity a page wears and where the
 *  reader is sent in place of one, from one read of the settings. */
export async function readerSetup(
  c: RequestContext,
): Promise<{ identity: ReaderIdentity; landing: ReaderLanding }> {
  const settings = await getSettingsForDisplay(c.env.DB);
  return { identity: identityOf(settings, c.config), landing: readerLanding(settings, c.config) };
}

/**
 * The answer that takes a reader to the publisher's own page (SPEC §7): the forwarding page,
 * for the address as saved, with nothing about the reader added.
 */
export function landingForward(address: WebAddress): Response {
  return forwardingPage(address.href, address.host);
}

/** The full archive URL (origin + base path): the home of the post list and the target
 *  of every "Browse the archive" link. Built from the same config the route registers at. */
export function archiveHomeUrl(config: Config): string {
  return `${config.archiveOrigin}${config.archiveBasePath}`;
}

/** Where the name on a post's page leads (SPEC §5): the home page, or, when the archive is
 *  served on another origin, the archive list, so a post read inside the publisher's own
 *  site never sends its reader off to the app's address. */
export function postHomeUrl(config: Config): string {
  return config.archiveOrigin === config.appOrigin
    ? `${config.appOrigin}/`
    : archiveHomeUrl(config);
}

/** The dev-only "Open dashboard" target for the reader surface, or `undefined` when
 *  not a dev-shaped instance. Only local dev (no Access edge) surfaces this link, so
 *  a deployed public page never points at the Access-gated editor (SPEC §5, §11). */
export function devDashboardUrl(config: Config): string | undefined {
  return config.devMode ? `${config.appOrigin}/dashboard/` : undefined;
}

/** A message page (confirm, unsubscribe, not found) in this instance's reader shell:
 *  the publication identity, the public home link, and, in local dev only, the
 *  dashboard shortcut, around the page's own copy. A caller whose copy names the
 *  publication passes the identity it already read. */
export async function readerMessage(
  c: RequestContext,
  page: Omit<MessagePageOptions, "identity" | "homeUrl" | "devDashboardUrl">,
  identity?: ReaderIdentity,
): Promise<Response> {
  return messagePage({
    ...page,
    identity: identity ?? (await readerIdentity(c, c.config)),
    homeUrl: `${c.config.appOrigin}/`,
    devDashboardUrl: devDashboardUrl(c.config),
  });
}
