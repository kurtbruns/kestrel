import { describe, expect, it } from "vitest";
import { framedPageHeight, openLinksInNewTab } from "./email_frame";

describe("openLinksInNewTab", () => {
  it("sends every link to a new tab with no opener and no referrer, whatever it said", () => {
    const doc = document.implementation.createHTMLDocument("email");
    doc.body.innerHTML =
      '<a href="https://a.example/">a</a>' +
      '<a href="https://b.example/" target="_self" rel="opener">b</a>' +
      '<map><area href="https://c.example/"></map>' +
      "<a>no href</a>";
    openLinksInNewTab(doc);
    for (const link of doc.querySelectorAll("[href]")) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(doc.querySelector("a:not([href])")?.hasAttribute("target")).toBe(false);
  });

  it("leaves a fragment-only link in place and refuses its click, since it names the editor's URL", () => {
    const doc = document.implementation.createHTMLDocument("email");
    doc.body.innerHTML = '<a href="#unsubscribe">Unsubscribe</a>';
    openLinksInNewTab(doc);
    openLinksInNewTab(doc); // a repaint runs it again on the same link
    const link = doc.querySelector("a")!;
    expect(link.hasAttribute("target")).toBe(false);
    expect(link.hasAttribute("rel")).toBe(false);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });
});

describe("framedPageHeight", () => {
  /** A frame's document, written in as the browser would load it, its body `tall` px. */
  const framed = (markup: string, tall: number): Document => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(markup);
    doc.close();
    Object.defineProperty(doc.body, "scrollHeight", { configurable: true, value: tall });
    return doc;
  };

  it("is the body's height for a page with nothing around its body", () => {
    const doc = framed('<body style="margin:0"><p>Post</p></body>', 1518);
    expect(framedPageHeight(doc)).toBe(1518);
  });

  it("counts the room a post's page leaves above the body for its bar, so the foot of the page shows", () => {
    const doc = framed(
      '<html style="padding-top:60px"><body style="margin:0"><div class="k-bar"></div><p>Post</p></body></html>',
      1518,
    );
    expect(framedPageHeight(doc)).toBe(1578);
  });

  it("counts the margins a template gave its body", () => {
    const doc = framed('<body style="margin:10px 0 30px"><p>Post</p></body>', 300);
    expect(framedPageHeight(doc)).toBe(340);
  });

  it("is nothing while the page has no height", () => {
    expect(framedPageHeight(framed('<body style="margin:0"></body>', 0))).toBeNull();
  });
});
