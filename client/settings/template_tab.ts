// What Tab and Shift+Tab do to the template's HTML, as a code editor has them: given the text
// and the selection, the one span to replace and what to select after. Tab at a caret types an
// indent; with a selection it indents every line the selection touches, and Shift+Tab takes one
// indent off the caret's line or each selected line. Pure, so the view only applies the edit
// (ui/text_edit.ts), as one step the browser can undo, and decides when Tab is the browser's
// instead.

/** One indent: two spaces, as the built-in templates are written. */
export const INDENT = "  ";

/** The template as Tab reads it: its text and the selection in it. */
export interface TextSelection {
  text: string;
  start: number;
  end: number;
}

/** Replace `start`–`end` with `insert`, then select `select` (offsets in the new text). */
export interface TabEdit {
  start: number;
  end: number;
  insert: string;
  select: { start: number; end: number };
}

/**
 * The edit Tab makes, or Shift+Tab with `outdent`, or null when there is nothing to change (an
 * outdent where no line is indented). A selection keeps hold of the same text, so Tab and
 * Shift+Tab can be pressed again, and one that starts at a line's start still does after.
 */
export function tabEdit(at: TextSelection, outdent: boolean): TabEdit | null {
  const { text, start, end } = at;
  if (!outdent && start === end) {
    const caret = start + INDENT.length;
    return { start, end, insert: INDENT, select: { start: caret, end: caret } };
  }
  // The lines the selection touches. One that ends right after a line break stops on the line
  // before: the line below it holds none of the selected text.
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const lineEnd = text.indexOf("\n", last);
  const to = lineEnd === -1 ? text.length : lineEnd;
  const lines = text.slice(from, to).split("\n");
  // How many characters each line gains (an indent) or loses (an outdent) at its start. An
  // empty line is never indented, which would leave it trailing spaces.
  const changes = lines.map((line) =>
    outdent ? -leadingIndent(line) : line === "" ? 0 : INDENT.length,
  );
  if (changes.every((change) => change === 0)) {
    return null;
  }
  const select = { start: moved(start, true), end: moved(end, false) };
  if (lines.length === 1) {
    // One line: only its indent is replaced, so undo restores two spaces, not the line.
    const change = changes[0] ?? 0;
    return change > 0
      ? { start: from, end: from, insert: INDENT, select }
      : { start: from, end: from - change, insert: "", select };
  }
  const insert = lines
    .map((line, i) => {
      const change = changes[i] ?? 0;
      return change > 0 ? INDENT + line : line.slice(-change);
    })
    .join("\n");
  return { start: from, end: to, insert, select };

  /** Where an offset in the old text is in the new. */
  function moved(offset: number, isStart: boolean): number {
    let lineStart = from;
    let shift = 0;
    for (const [i, line] of lines.entries()) {
      const change = changes[i] ?? 0;
      if (offset <= lineStart + line.length) {
        const column = offset - lineStart;
        // A selection that starts at a line's start goes on taking whole lines.
        const keepsLineStart = isStart && column === 0 && start !== end;
        return lineStart + shift + (keepsLineStart ? 0 : Math.max(0, column + change));
      }
      shift += change;
      lineStart += line.length + 1;
    }
    return offset + shift;
  }
}

/** The length of the one indent a line opens with: a tab, or up to two spaces. */
function leadingIndent(line: string): number {
  if (line.startsWith("\t")) {
    return 1;
  }
  return line.startsWith(INDENT) ? INDENT.length : line.startsWith(" ") ? 1 : 0;
}
