// The email template's regions, `{{ if <condition> }} … {{ end }}` (SPEC §9), read once for
// the render path and the Template page's sample, so the sample keeps or drops a region
// exactly as the email will.

/** A region tag: `{{ if <condition> }}` (the condition in group 1) or `{{ end }}` (no
 *  group 1). Read before placeholders, which would take `{{ end }}` for one. */
export const REGION_TAG = /\{\{\s*(?:if\b\s*([^}]*?)|end)\s*\}\}/g;

/** The condition of an email-only region: kept in every email, left out of the post's page. */
export const IS_EMAIL = ".IsEmail";

/** The conditions of a set-value region, kept when the variable's value is not empty and
 *  left out when it is, as Hugo's `if` reads an empty string: the publication's variables
 *  a publisher may leave unset. `.Publication.BaseURL` is never empty, so it is not one. */
export const SET_CONDITIONS = [
  ".Publication.Name",
  ".Publication.Tagline",
  ".Publication.LogoURL",
  ".Publication.Logo",
  ".Publication.Address",
] as const;

export type SetCondition = (typeof SET_CONDITIONS)[number];

export function isSetCondition(condition: string): condition is SetCondition {
  return (SET_CONDITIONS as readonly string[]).includes(condition);
}

/** What kind of region a condition opens; `other` is one validation refuses. */
export function regionKind(condition: string): "email" | "set" | "other" {
  if (condition === IS_EMAIL) {
    return "email";
  }
  return isSetCondition(condition) ? "set" : "other";
}

/**
 * The template with every region tag resolved. A set-value region is decided here: its
 * content stays when `isSet` says its variable has a value and goes, tags included, when
 * not. An email-only region's content always stays, between `emailOnly`'s two strings
 * (the render's inert markers; nothing for the sample, which is the email). A tag
 * validation refuses (another condition, an `{{ end }}` with nothing to close) renders
 * empty, as an unknown placeholder does.
 */
export function resolveRegions(
  template: string,
  isSet: (variable: SetCondition) => boolean,
  emailOnly: { open: string; close: string } = { open: "", close: "" },
): string {
  let out = "";
  let at = 0;
  // Each open region, innermost last, and how many of them are being left out.
  const open: { email: boolean; kept: boolean }[] = [];
  let dropping = 0;
  for (const tag of template.matchAll(REGION_TAG)) {
    if (dropping === 0) {
      out += template.slice(at, tag.index);
    }
    at = tag.index + tag[0].length;
    const condition = tag[1];
    if (condition === undefined) {
      const closed = open.pop();
      if (closed && !closed.kept) {
        dropping--;
      } else if (closed?.email && dropping === 0) {
        out += emailOnly.close;
      }
      continue;
    }
    const email = condition === IS_EMAIL;
    const kept = !isSetCondition(condition) || isSet(condition);
    open.push({ email, kept });
    if (!kept) {
      dropping++;
    } else if (email && dropping === 0) {
      out += emailOnly.open;
    }
  }
  return dropping === 0 ? out + template.slice(at) : out;
}

/**
 * Whether `template` carries the mailing address's placeholder, `{{ .Publication.Address }}`.
 * A region that tests the address is not the placeholder, so a template that only tests it
 * doesn't carry it. Asked of the template as written, it is what the warning that an address
 * is left out reads (SPEC §9); asked of one whose regions are resolved, it is whether that
 * email prints the address.
 */
export function carriesAddressPlaceholder(template: string): boolean {
  return /\{\{\s*\.Publication\.Address\s*\}\}/.test(template);
}

/** The set-value conditions a template tests, whether or not it also prints the variable. */
export function templateConditions(template: string): Set<SetCondition> {
  const conditions = new Set<SetCondition>();
  for (const tag of template.matchAll(REGION_TAG)) {
    if (tag[1] !== undefined && isSetCondition(tag[1])) {
      conditions.add(tag[1]);
    }
  }
  return conditions;
}
