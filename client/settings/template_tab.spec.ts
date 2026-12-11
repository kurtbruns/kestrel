import { describe, expect, it } from "vitest";
import { tabEdit } from "./template_tab";

// The template and its selection written as one string, the selection between « and », so a
// case reads as the text before and after a key. A bare caret is «».
function press(key: "Tab" | "Shift+Tab", marked: string): string | null {
  const start = marked.indexOf("«");
  const end = marked.indexOf("»") - 1;
  const text = marked.replace("«", "").replace("»", "");
  const edit = tabEdit({ text, start, end }, key === "Shift+Tab");
  if (!edit) {
    return null;
  }
  const next = text.slice(0, edit.start) + edit.insert + text.slice(edit.end);
  return `${next.slice(0, edit.select.start)}«${next.slice(edit.select.start, edit.select.end)}»${next.slice(edit.select.end)}`;
}

describe("Tab in the template editor", () => {
  it.each([
    ["«»", "  «»"],
    ["<p>«»</p>", "<p>  «»</p>"],
    ["<div>\n«»<p>x</p>\n</div>", "<div>\n  «»<p>x</p>\n</div>"],
    // On an empty line the caret still types an indent: that is where the next tag is going.
    ["<div>\n«»\n</div>", "<div>\n  «»\n</div>"],
  ])("types two spaces at the caret: %j", (before, after) => {
    expect(press("Tab", before)).toBe(after);
  });

  it.each([
    ["<div>\n«<p>a</p>\n<p>b</p>»\n</div>", "<div>\n«  <p>a</p>\n  <p>b</p>»\n</div>"],
    // The selection keeps hold of the same text, so a second Tab indents the same lines.
    ["<div>\n<p«>a</p>\n<p>»b</p>\n</div>", "<div>\n  <p«>a</p>\n  <p>»b</p>\n</div>"],
    // A selection that ends right after a line break doesn't take the line below it.
    ["«<p>a</p>\n»<p>b</p>", "«  <p>a</p>\n»<p>b</p>"],
    // An empty line gains no trailing spaces.
    ["«<p>a</p>\n\n<p>b</p>»", "«  <p>a</p>\n\n  <p>b</p>»"],
    // Selected words on one line: the line is indented, and the words are never replaced.
    ["<p>«Owls»</p>", "  <p>«Owls»</p>"],
  ])("indents each line the selection touches: %j", (before, after) => {
    expect(press("Tab", before)).toBe(after);
  });

  it.each([
    ["  <p>«»x</p>", "<p>«»x</p>"],
    ["    <p>x</p>«»", "  <p>x</p>«»"],
    // One space is all there is to take; a tab character is one indent.
    [" <p>«»</p>", "<p>«»</p>"],
    ["\t\t<p>«»</p>", "\t<p>«»</p>"],
    // A caret inside the indent that goes stays on its line.
    ["<div>\n «» <p>x</p>", "<div>\n«»<p>x</p>"],
    ["«  <p>a</p>\n    <p>b</p>»\n</div>", "«<p>a</p>\n  <p>b</p>»\n</div>"],
    // Each line loses what it has, up to one indent.
    ["«<p>a</p>\n <p>b</p>\n    <p>c</p>»", "«<p>a</p>\n<p>b</p>\n  <p>c</p>»"],
    ["  <p«>a</p>\n  <p>»b</p>", "<p«>a</p>\n<p>»b</p>"],
    ["«  <p>a</p>\n»  <p>b</p>", "«<p>a</p>\n»  <p>b</p>"],
  ])(
    "Shift+Tab takes one indent off the caret's line or each selected line: %j",
    (before, after) => {
      expect(press("Shift+Tab", before)).toBe(after);
    },
  );

  it.each([["<p>«»x</p>"], ["«<p>a</p>\n<p>b</p>»"], ["«»"]])(
    "Shift+Tab changes nothing where no line is indented: %j",
    (before) => {
      expect(press("Shift+Tab", before)).toBeNull();
    },
  );

  it("replaces only a single line's indent, so undo puts back two spaces and not the line", () => {
    const text = "<div>\n  <p>a long line</p>\n</div>";
    expect(tabEdit({ text, start: 12, end: 12 }, true)).toEqual({
      start: 6,
      end: 8,
      insert: "",
      select: { start: 10, end: 10 },
    });
    expect(tabEdit({ text, start: 10, end: 14 }, false)).toEqual({
      start: 6,
      end: 6,
      insert: "  ",
      select: { start: 12, end: 16 },
    });
  });

  it("Tab then Shift+Tab over a selection gives back the text and the selection", () => {
    const before = "<div>\n  <p«>a</p>\n\n<p>b»</p>\n</div>";
    const indented = press("Tab", before);
    expect(indented).toBe("<div>\n    <p«>a</p>\n\n  <p>b»</p>\n</div>");
    expect(press("Shift+Tab", indented ?? "")).toBe(before);
  });
});
