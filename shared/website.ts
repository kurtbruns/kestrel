// The publication's website (SPEC §9): the one rule for what address the setting takes and
// how a reader page names it. Shared so the Worker, which stores and links it, and the
// editor, which previews what a save will keep, read an address the same way.

/** The longest website address the setting keeps. */
export const MAX_WEBSITE = 300;

/**
 * A website address as the setting stores it, or null when it isn't one. Only an `http` or
 * `https` address with a host and no sign-in part passes: the address is written into a link
 * on every public page, so nothing a browser would run (`javascript:`), open elsewhere
 * (`mailto:`), or sign in with is ever stored.
 */
export function parseWebsite(value: string): string | null {
  const text = value.trim();
  if (!text || text.length > MAX_WEBSITE) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  return url.href.length > MAX_WEBSITE ? null : url.href;
}

/** What a reader page calls the website: its host (`getkestrel.dev`), so there is no label
 *  to write or to go stale. "" for an address that isn't one. */
export function websiteHost(website: string): string {
  const href = parseWebsite(website);
  return href ? new URL(href).host : "";
}

/** A typed address with `https://` put before a bare host (`getkestrel.dev`), as a person
 *  writes one. `parseWebsite` still judges the result, so a `javascript:` or `mailto:`
 *  address gains nothing by it: neither parses as a host. */
export function withScheme(typed: string): string {
  const text = typed.trim();
  return !text || /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}
