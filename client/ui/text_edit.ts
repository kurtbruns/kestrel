// Edits a textarea the way typing does, so the browser keeps the edit in its undo history.
// Writing a textarea's `.value` replaces its contents wholesale and wipes that history, so a
// toolbar button, an inserted image, or an indent could not be undone with ⌘Z and took
// everything typed before it out of reach too. Going through the editing command records one
// undo step and fires `input`, which is what the textarea's view already follows: the post
// editor repaints, marks the draft dirty, and autosaves, and the Template page repaints its
// sample.

/**
 * Replaces `start`–`end` of the textarea with `text` as one undoable edit, then selects
 * `select` (offsets in the new text), and fires `input` either way. Where the browser can't
 * run the editing command on this textarea (no support, the field can't take focus while
 * hidden, or the publisher is typing in another field), it falls back to `setRangeText`, which still fires `input` but isn't undoable.
 */
export function replaceRange(
  ta: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
  select: { start: number; end: number },
): void {
  const doc = ta.ownerDocument;
  // An image can land in a post's body while the publisher types elsewhere (the subject).
  // Taking the body's focus for the edit would blur that field, and its blur saves, so a
  // half-typed subject would be saved; the edit lands without the focus instead, as the
  // fallback, with no undo step.
  const prior = doc.activeElement;
  const typingElsewhere =
    prior !== ta &&
    (prior instanceof HTMLInputElement ||
      prior instanceof HTMLTextAreaElement ||
      (prior instanceof HTMLElement && prior.isContentEditable));
  if (!typingElsewhere) {
    ta.focus({ preventScroll: true }); // the edit is where the publisher is looking; never scroll
  }
  ta.setSelectionRange(start, end);
  // The command acts on whatever has focus, so it runs only once the textarea really has it:
  // a hidden one (the post editor's, under its Preview tab) refuses focus, and the command
  // would land elsewhere.
  const focused = doc.activeElement === ta;
  const done =
    focused &&
    typeof doc.execCommand === "function" && // absent outside browsers (the spec's happy-dom)
    // execCommand is deprecated with no replacement for an undoable textarea edit; every
    // current browser still runs insertText on a focused textarea.
    (text === ""
      ? start === end || doc.execCommand("delete", false)
      : doc.execCommand("insertText", false, text));
  if (!done) {
    ta.setRangeText(text, start, end, "end");
    ta.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: text === "" ? "deleteContent" : "insertText",
        data: text === "" ? null : text,
      }),
    );
  }
  ta.setSelectionRange(select.start, select.end);
}
