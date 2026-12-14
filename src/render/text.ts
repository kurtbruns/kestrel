/** Derive a readable plain-text alternative from the content HTML. */

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "");
}

/**
 * Undo the renderer's escaping. `&amp;` goes last: a literal entity the post shows, such as
 * `&lt;`, is `&amp;lt;` here, and decoding `&amp;` first would hand `&lt;` to the next step,
 * which would turn it into `<`. No step may read another step's output.
 */
function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

export function htmlToText(html: string): string {
  let t = html;
  // Images → "[alt]", before links: a linked image's alt is its link's only text, and the
  // link step keeps only the text inside it.
  t = t.replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/gi, "[$1]");
  t = t.replace(/<img\b[^>]*>/gi, "");
  // Links → "text (href)"
  t = t.replace(
    /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => `${stripTags(inner).trim()} (${href})`,
  );
  // Block boundaries → blank lines; list items → bullets; <br> → newline
  t = t.replace(/<li\b[^>]*>/gi, "\n- ");
  t = t.replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote|pre)>/gi, "\n\n");
  t = stripTags(t);
  t = decodeEntities(t);
  return t
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
