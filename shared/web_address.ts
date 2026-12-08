// The rule for a web address a publisher saves and a reader's browser is given: the
// publication's website, linked from every reader page (SPEC §9), and the pages on it that
// take the place of Kestrel's after a reader subscribes and after they confirm (SPEC §7).
// One rule for both, and for the Worker, which stores an address by it, and the editor, which
// says the same words under a field before anything is sent.

/** The longest address taken, as a mailing address's cap: room for any real page, and a
 *  bound on what one field can grow the settings by. */
export const MAX_WEB_ADDRESS = 300;

/** An address the rule takes, as it is stored: the whole address in the URL parser's
 *  spelling, the origin a page's policy names to let a form's redirect through, and the host
 *  a person reads. */
export interface WebAddress {
  href: string;
  origin: string;
  host: string;
}

/**
 * Read `input` as a web address: `http` or `https`, with a host, and no sign-in part. The
 * address is written into a link or a forward on a public page, so nothing a browser would run
 * (`javascript:`), open elsewhere (`mailto:`), or sign in with is ever taken. Returns the
 * address, or the sentence saying why it isn't one, worded for the person who typed it.
 */
export function parseWebAddress(input: string): WebAddress | { problem: string } {
  const text = input.trim();
  if (text.length > MAX_WEB_ADDRESS) {
    return { problem: `Use an address of ${MAX_WEB_ADDRESS} characters or fewer.` };
  }
  // The scheme spelled out with its slashes: `https:example.com` parses, and reads as a typo.
  if (!/^https?:\/\//i.test(text)) {
    return { problem: "Enter a full web address, starting with https:// or http://." };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { problem: "This isn’t a web address. Check it for spaces or a missing part." };
  }
  if (!url.hostname) {
    return { problem: "This address has no site name, such as example.com." };
  }
  if (url.username || url.password) {
    return { problem: "Remove the sign-in part before the @, which every reader would see." };
  }
  // The parser's spelling can run longer than what was typed (an encoded character).
  if (url.href.length > MAX_WEB_ADDRESS) {
    return { problem: `Use an address of ${MAX_WEB_ADDRESS} characters or fewer.` };
  }
  return { href: url.href, origin: url.origin, host: url.host };
}

/** The address when the rule takes it, else null: for a stored value, which was checked
 *  when it was saved. */
export function webAddress(input: string | null): WebAddress | null {
  if (input === null) {
    return null;
  }
  const parsed = parseWebAddress(input);
  return "problem" in parsed ? null : parsed;
}

/** A website address as the setting stores it, or null when it isn't one (SPEC §9). */
export function parseWebsite(value: string): string | null {
  return webAddress(value)?.href ?? null;
}

/** What a reader page calls the website: its host (`getkestrel.dev`), so there is no label
 *  to write or to go stale. "" for an address that isn't one. */
export function websiteHost(website: string): string {
  return webAddress(website)?.host ?? "";
}

/** A typed address with `https://` put before a bare host (`getkestrel.dev`), as a person
 *  writes one in the website field. `parseWebAddress` still judges the result, so a
 *  `javascript:` or `mailto:` address gains nothing by it: neither parses as a host. */
export function withScheme(typed: string): string {
  const text = typed.trim();
  return !text || /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}
