import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { READER_JOURNEYS } from "../../shared/reader_pages";
import {
  $,
  $$,
  type FakeApi,
  type FakeRoute,
  fakeApi,
  jsonResponse,
  mount,
  resetShell,
  settingsResponse,
  settle,
  unmount,
} from "../test/support";
import { html, setHtml } from "../ui/html";
import { mountReaderPages, readerPageAddress, readerPagesSection } from "./reader_pages";

const page = (name: string) => new Response(`<html><head></head><body>${name}</body></html>`);
const deployment = settingsResponse().deployment;

describe("reader pages section (SPEC §5)", () => {
  let fake: FakeApi;
  beforeEach(() => {
    resetShell();
  });
  afterEach(() => {
    unmount();
    fake?.restore();
  });

  /** What the switch asked to save, in order. */
  let saves: boolean[] = [];

  /** The section alone, mounted the way Settings mounts it. `save` stands in for the
   *  page's write of the home page's choice. */
  async function open(
    routes: FakeRoute[] = [],
    home: { showPosts?: boolean; save?: (next: boolean) => Promise<boolean> } = {},
  ) {
    saves = [];
    fake = fakeApi([
      ...routes,
      { path: /^\/api\/reader-pages\//, reply: (req) => page(req.url.pathname) },
    ]);
    const showPosts = home.showPosts ?? true;
    await mount((root, signal) => {
      setHtml(root, readerPagesSection(html`<h2>Reader pages</h2>`, showPosts));
      mountReaderPages(root, deployment, signal, {
        showPosts,
        save: (next) => {
          saves.push(next);
          return home.save ? home.save(next) : Promise.resolve(next);
        },
      });
    });
    await settle();
  }

  describe("the home page's switch (SPEC §5, §9)", () => {
    const sw = () => $<HTMLButtonElement>("#homePosts");
    const lines = () => $$(".set-sw-desc").map((p) => p.textContent);
    const toasts = () => $$("#toasts .toast").map((t) => t.textContent);
    const DESC =
      "Turn off to make the home page the subscribe form alone. Each public post keeps its address, and the archive still lists them.";

    it("is on until turned off, under one description that holds either way", async () => {
      await open();
      expect(sw().getAttribute("role")).toBe("switch");
      expect(sw().getAttribute("aria-checked")).toBe("true");
      expect($(`#${sw().getAttribute("aria-labelledby")}`).textContent).toBe(
        "Show latest posts on the home page",
      );
      expect(lines()).toEqual([DESC]);
      expect(sw().getAttribute("aria-describedby")).toBe($(".set-sw-desc").id);
    });

    it("opens off when that is what is saved", async () => {
      await open([], { showPosts: false });
      expect(sw().getAttribute("aria-checked")).toBe("false");
      expect(lines()).toEqual([DESC]);
    });

    it("saves at once, says so, and reads the framed page again", async () => {
      await open();
      row("reading", "Home page").click();
      await settle();
      const before = reads().length;
      sw().click();
      await settle();
      expect(saves).toEqual([false]);
      expect(sw().getAttribute("aria-checked")).toBe("false");
      expect(lines()).toEqual([DESC]);
      expect(toasts()).toEqual(["Your home page is the subscribe form alone"]);
      // The home page on show follows the switch, and its line says what it now is.
      expect(reads().slice(before)).toEqual(["/api/reader-pages/reading/landing"]);
      expect($("#rpNote").textContent).toContain("the subscribe form alone");
      expect($("#rpNote").textContent).not.toContain("samples");
      sw().click();
      await settle();
      expect(saves).toEqual([false, true]);
      expect(sw().getAttribute("aria-checked")).toBe("true");
      expect(toasts()).toContain("Your home page shows your latest posts");
      expect($("#rpNote").textContent).toContain("The posts are samples.");
    });

    const selectOptions = () => [...$<HTMLSelectElement>("#rpSelect").options].map((o) => o.value);
    const emptyHomeRow = () =>
      $<HTMLButtonElement>('.set-rp-item[data-state="landing-empty"]').parentElement as HTMLElement;

    it("shows the home page when turned either way, whichever page was framed, at the width chosen", async () => {
      await open();
      row("confirm", "Expired").click();
      $<HTMLButtonElement>('button[data-width="phone"]').click();
      await settle();
      const before = reads().length;
      sw().click();
      await settle();
      expect(current()).toEqual(["reading/landing"]);
      expect($<HTMLSelectElement>("#rpSelect").value).toBe("reading/landing");
      expect($("#rpState").textContent).toBe("Home page");
      expect(reads().slice(before)).toEqual(["/api/reader-pages/reading/landing"]);
      expect($("#rpStage").classList.contains("phone")).toBe(true);
      row("unsubscribe", "Ask").click();
      await settle();
      sw().click();
      await settle();
      expect(current()).toEqual(["reading/landing"]);
      expect($("#rpNote").textContent).toContain("The posts are samples.");
    });

    it("opens on the subscribe form whatever is saved, since only a turn of the switch moves the page", async () => {
      await open([], { showPosts: false });
      expect(current()).toEqual(["subscribe/form"]);
    });

    it("lists “Home, no posts yet” only while the home page lists posts, and no other row follows the switch", async () => {
      await open();
      const rows = $$(".set-rp-item").length;
      const options = selectOptions();
      expect(emptyHomeRow().hidden).toBe(false);
      expect(options).toContain("reading/landing-empty");
      sw().click();
      await settle();
      expect(emptyHomeRow().hidden).toBe(true);
      expect($$(".set-rp-item").filter((b) => !b.parentElement?.hidden).length).toBe(rows - 1);
      expect(selectOptions()).toEqual(options.filter((o) => o !== "reading/landing-empty"));
      // The home page's row says what it is now, as its tooltip too.
      expect(row("reading", "Home page").title).toContain("the subscribe form alone");
      sw().click();
      await settle();
      expect(emptyHomeRow().hidden).toBe(false);
      // Back where it was, not at the end of its group.
      expect(selectOptions()).toEqual(options);
    });

    it("leaves “Home, no posts yet” off the list from the start when the posts are saved off", async () => {
      await open([], { showPosts: false });
      expect(emptyHomeRow().hidden).toBe(true);
      expect(selectOptions()).not.toContain("reading/landing-empty");
      expect(selectOptions()).toContain("reading/archive-empty");
    });

    it("keeps the page framed and every row when the save is refused", async () => {
      await open([], { save: () => Promise.reject(new Error("The server is busy.")) });
      row("confirm", "Expired").click();
      await settle();
      const before = reads().length;
      const options = selectOptions();
      sw().click();
      await settle();
      expect(current()).toEqual(["confirm/expired"]);
      expect(reads().length).toBe(before);
      expect(emptyHomeRow().hidden).toBe(false);
      expect(selectOptions()).toEqual(options);
    });

    it("stays where it was when the save is refused, and says why", async () => {
      await open([], { save: () => Promise.reject(new Error("The server is busy.")) });
      sw().click();
      await settle();
      expect(sw().getAttribute("aria-checked")).toBe("true");
      expect(lines()).toEqual([DESC]);
      expect(toasts()).toEqual(["Not saved: The server is busy."]);
    });

    it("drops a second press while the first is saving", async () => {
      let land: (v: boolean) => void = () => {};
      await open([], {
        save: () =>
          new Promise<boolean>((resolve) => {
            land = resolve;
          }),
      });
      sw().click();
      sw().click();
      await settle();
      expect(saves).toEqual([false]);
      land(false);
      await settle();
      expect(sw().getAttribute("aria-checked")).toBe("false");
    });
  });

  const reads = () => fake.calls.map((c) => c.url.pathname);
  const frame = () => $<HTMLIFrameElement>("#rpFrame");
  const row = (journey: string, label: string) => {
    const b = $$<HTMLButtonElement>(`.set-rp-item[data-journey="${journey}"]`).find((x) =>
      x.textContent?.trim().endsWith(label),
    );
    if (!b) {
      throw new Error(`no row ${journey} / ${label}`);
    }
    return b;
  };
  const current = () =>
    $$<HTMLButtonElement>('.set-rp-item[aria-current="true"]').map(
      (b) => `${b.dataset.journey}/${b.dataset.state}`,
    );

  it("lists every journey as a heading over its pages, steps numbered and off-path pages branched", async () => {
    await open();
    expect($$(".set-rp-jhead").map((h) => h.textContent?.trim())).toEqual([
      "Subscribe",
      "Confirm",
      "Unsubscribe",
      "Reading",
    ]);
    // A heading is a label, never a control.
    expect($$(".set-rp-jhead button")).toEqual([]);
    // Every page in the shared list has one row.
    expect($$(".set-rp-item")).toHaveLength(
      READER_JOURNEYS.reduce((n, j) => n + j.states.length, 0),
    );
    const marks = (journey: string) =>
      $$(`.set-rp-journey[data-journey="${journey}"] .set-rp-item`).map((b) => ({
        mark: $(".set-rp-mark", b).querySelector(".set-rp-dot")
          ? "dot"
          : $(".set-rp-mark", b).textContent?.trim(),
        off: b.classList.contains("off"),
      }));
    expect(marks("confirm")).toEqual([
      { mark: "1", off: false },
      { mark: "2", off: false },
      { mark: "", off: true },
      { mark: "", off: true },
    ]);
    // Reading's pages are peers, so they carry no numbers.
    expect(marks("reading")).toEqual([
      { mark: "dot", off: false },
      { mark: "dot", off: false },
      { mark: "dot", off: false },
      { mark: "", off: true },
      { mark: "", off: true },
      { mark: "", off: true },
      { mark: "", off: true },
    ]);
    // The thread joins only a journey's steps: never Reading's peers, never an off-path page.
    const threaded = (journey: string) =>
      $$(`.set-rp-journey[data-journey="${journey}"] .set-rp-list.steps .set-rp-item`).map(
        (b) => b.dataset.state,
      );
    expect(threaded("confirm")).toEqual(["ready", "confirmed"]);
    expect(threaded("reading")).toEqual([]);
  });

  it("marks a Reading peer with a drawn dot, not a text glyph", async () => {
    await open();
    const peers = $$('.set-rp-journey[data-journey="reading"] .set-rp-item:not(.off) .set-rp-mark');
    expect(peers.length).toBeGreaterThan(0);
    for (const mark of peers) {
      // An empty element the circle centers exactly; a "·" sits wherever the font puts it.
      expect(mark.children).toHaveLength(1);
      expect(mark.firstElementChild?.classList.contains("set-rp-dot")).toBe(true);
      expect(mark.textContent).toBe("");
    }
  });

  it("says how a reader comes to each page, in the note and as its row's tooltip", async () => {
    await open();
    // Every row has its own line, and the note shows the chosen page's.
    for (const b of $$(".set-rp-item")) {
      expect(b.getAttribute("title")).toBeTruthy();
    }
    expect(row("subscribe", "Paused").getAttribute("title")).toMatch(
      /^Shown in place of the form while/,
    );
    row("subscribe", "Not open yet").click();
    await settle();
    expect($("#rpNote").textContent).toBe(
      "Shown in place of the form until your email provider accepts your first email, such as a test.",
    );
    expect($("#rpNote").textContent).toBe(row("subscribe", "Not open yet").getAttribute("title"));
    // The Reading pages that invite readers to subscribe say they're shown with signups open.
    row("reading", "Archive").click();
    await settle();
    expect($("#rpNote").textContent).toMatch(/Shown with signups open/);
    // A post page and the two not-found pages carry no Subscribe link or form, so say nothing of signups.
    for (const label of ["Post page", "Nothing here yet", "No page here"]) {
      row("reading", label).click();
      await settle();
      expect($("#rpNote").textContent).not.toMatch(/signups/);
    }
  });

  it("opens on the subscribe form, framed so no form on it submits", async () => {
    await open();
    expect(current()).toEqual(["subscribe/form"]);
    expect($("#rpJourney").textContent).toBe("Subscribe");
    expect($("#rpState").textContent).toBe("Form");
    expect($("#rpNote").textContent).toBe(
      "Your subscribe page, where a reader enters their email address.",
    );
    expect($("#rpAt").textContent).toBe("app.birds.example/subscribe");
    expect(reads()).toEqual(["/api/reader-pages/subscribe/form"]);
    expect(frame().srcdoc).toContain("/api/reader-pages/subscribe/form");
    expect(frame().srcdoc).toContain("form-action 'none'");
    // The sandbox leaves out forms and scripts.
    expect(frame().getAttribute("sandbox")).toBe("allow-same-origin");
    expect(fake.unhandled).toEqual([]);
  });

  it("shows the page a row names, with its note and where a reader meets it", async () => {
    await open();
    row("confirm", "Expired").click();
    await settle();
    expect(current()).toEqual(["confirm/expired"]);
    expect($(".set-rp-journey.current").dataset.journey).toBe("confirm");
    expect($("#rpJourney").textContent).toBe("Confirm");
    expect($("#rpState").textContent).toBe("Expired");
    expect($("#rpNote").textContent).toMatch(/confirmation link that’s too old/);
    expect($("#rpAt").textContent).toBe("app.birds.example/confirm?token=…");
    expect($<HTMLSelectElement>("#rpSelect").value).toBe("confirm/expired");
    row("reading", "Post page").click();
    await settle();
    expect($("#rpAt").textContent).toBe("app.birds.example/archive/sample-post");
    expect($("#rpNote").textContent).toMatch(/^The web version of a post/);
    // The row already shown reads nothing again.
    row("reading", "Post page").click();
    await settle();
    expect(reads()).toEqual([
      "/api/reader-pages/subscribe/form",
      "/api/reader-pages/confirm/expired",
      "/api/reader-pages/reading/post",
    ]);
    expect(frame().srcdoc).toContain("/api/reader-pages/reading/post");
  });

  it("makes the frame as tall as the whole page, the room above the body for a post's bar included", async () => {
    await open();
    row("reading", "Post page").click();
    await settle();
    // happy-dom loads no srcdoc, so the page is written in as the browser would load it.
    const doc = frame().contentDocument!;
    doc.open();
    doc.write(
      '<html style="padding-top:60px"><body style="margin:0"><div class="k-bar"></div><p>Post</p></body></html>',
    );
    doc.close();
    Object.defineProperty(doc.body, "scrollHeight", { configurable: true, value: 537 });
    frame().dispatchEvent(new Event("load"));
    expect(frame().style.height).toBe("597px");
  });

  it("offers the same pages as one grouped select, numbering a journey's steps", async () => {
    await open();
    const select = $<HTMLSelectElement>("#rpSelect");
    expect($$("optgroup", select).map((g) => g.getAttribute("label"))).toEqual([
      "Subscribe",
      "Confirm",
      "Unsubscribe",
      "Reading",
    ]);
    const options = (journey: string) =>
      $$(`optgroup[label='${journey}'] option`, select).map((o) => o.textContent);
    expect(options("Unsubscribe")).toEqual(["1. Ask", "2. Unsubscribed", "Invalid link"]);
    // Reading's pages are peers, so none is numbered.
    expect(options("Reading")).toEqual([
      "Home page",
      "Archive",
      "Post page",
      "Home, no posts yet",
      "Archive, no posts yet",
      "Nothing here yet",
      "No page here",
    ]);
    select.value = "unsubscribe/invalid";
    select.dispatchEvent(new Event("change"));
    await settle();
    expect(current()).toEqual(["unsubscribe/invalid"]);
    expect(reads().at(-1)).toBe("/api/reader-pages/unsubscribe/invalid");
  });

  it("frames the page at a phone's width on Phone, without reading it again", async () => {
    await open();
    $<HTMLButtonElement>("#rpWidth button[data-width='phone']").click();
    expect($("#rpWidth button[aria-pressed='true']").textContent?.trim()).toBe("Phone");
    expect($("#rpStage").classList.contains("phone")).toBe(true);
    $<HTMLButtonElement>("#rpWidth button[data-width='desktop']").click();
    expect($("#rpStage").classList.contains("phone")).toBe(false);
    expect(reads()).toHaveLength(1);
  });

  it("paints only the latest read when an earlier one answers late", async () => {
    let release: (r: Response) => void = () => {};
    await open([
      {
        path: "/api/reader-pages/subscribe/check-inbox",
        reply: () => new Promise<Response>((r) => (release = r)),
      },
    ]);
    row("subscribe", "Check your inbox").click();
    row("subscribe", "Not an email").click();
    await settle();
    release(page("late"));
    await settle();
    expect(frame().srcdoc).toContain("/api/reader-pages/subscribe/not-an-email");
    expect(frame().srcdoc).not.toContain("late");
  });

  it("says when a page can't be read", async () => {
    await open([
      {
        path: "/api/reader-pages/subscribe/form",
        reply: () => jsonResponse({ error: "boom", message: "down" }, 500),
      },
    ]);
    expect($("#rpError").hidden).toBe(false);
    expect($("#rpError").textContent).toMatch(/Couldn’t load this page/);
  });

  it("empties the frame when a page can't be read, rather than show the last one under the new name", async () => {
    await open([
      {
        path: "/api/reader-pages/confirm/expired",
        reply: () => jsonResponse({ error: "boom", message: "down" }, 500),
      },
    ]);
    expect(frame().srcdoc).toContain("/api/reader-pages/subscribe/form");
    row("confirm", "Expired").click();
    await settle();
    expect($("#rpState").textContent).toBe("Expired");
    expect(frame().srcdoc).toBe("");
    expect($("#rpStage").hidden).toBe(true);
    expect($("#rpError").hidden).toBe(false);
    // The next page that reads comes back in the frame, and the error goes.
    row("confirm", "Finish").click();
    await settle();
    expect(frame().srcdoc).toContain("/api/reader-pages/confirm/ready");
    expect($("#rpStage").hidden).toBe(false);
    expect($("#rpError").hidden).toBe(true);
  });

  it("names each journey's lists by its heading, and keeps the marks out of the rows' names", async () => {
    await open();
    const heading = $("#rpJourney-confirm");
    expect(heading.tagName).toBe("H3");
    const lists = $$(".set-rp-journey[data-journey='confirm'] ul");
    expect(lists[0]?.getAttribute("aria-labelledby")).toBe("rpJourney-confirm");
    expect(lists[1]?.getAttribute("aria-label")).toBe("Confirm, off the main path");
    expect($$(".set-rp-mark").every((m) => m.getAttribute("aria-hidden") === "true")).toBe(true);
  });
});

describe("a reader page's address", () => {
  it("is under the app or the archive as the deployment places them, without a scheme", () => {
    const d = {
      ...deployment,
      app_origin: "https://app.birds.example",
      archive_origin: "https://birds.example",
      archive_base_path: "/letters",
    };
    expect(readerPageAddress({ base: "app", path: "/" }, d)).toBe("app.birds.example/");
    expect(readerPageAddress({ base: "archive", path: "" }, d)).toBe("birds.example/letters");
    expect(readerPageAddress({ base: "archive", path: "/sample-post" }, d)).toBe(
      "birds.example/letters/sample-post",
    );
  });
});
