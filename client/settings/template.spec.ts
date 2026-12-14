import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_TEMPLATES, builtInTemplateHtml } from "../../shared/email_templates";
import {
  ADDRESS_NOT_PRINTED,
  type SettingsPatchBody,
  type SettingsResponse,
  type SettingsSavedResponse,
} from "../../shared/settings";
import { appState } from "../state";
import { sendView } from "../test/send_server";
import {
  $,
  $$,
  customTemplate,
  type FakeApi,
  type FakeRoute,
  fakeApi,
  jsonResponse,
  mount,
  mounted,
  resetShell,
  sendSummary,
  settingsResponse,
  stubClipboard,
  stubEditingCommands,
  stubResizeObserver,
  templateAfterPut,
  typeInto,
  unmount,
  unstubEditingCommands,
} from "../test/support";
import { timeAt } from "../time_zone";
import { mountSampleEmailPreview, renderTemplate, sampleEmailHtml } from "./template";

// A publisher's own template: a whole document, on two lines.
const TEMPLATE = `<!doctype html><html><head><style>.email{color:#111}</style></head>\n<body><div class="email mine">{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a></div></body></html>`;
const SIGNED = builtInTemplateHtml("signed");
const PLAIN = builtInTemplateHtml("plain");
const RECIPIENTS = ["me@b.c", "you@b.c"];

type Over = Partial<Omit<SettingsResponse, "settings">>;
/** A publication whose own template is in use. */
const custom = (over: Over = {}): SettingsResponse =>
  settingsResponse({
    settings: { test_recipients: RECIPIENTS, ...customTemplate(TEMPLATE) },
    ...over,
  });
/** A publication that follows the built-in Signed and has no template of its own. */
const builtIn = (over: Over = {}): SettingsResponse =>
  settingsResponse({ settings: { test_recipients: RECIPIENTS }, ...over });

/** A write of the template answered as the server stores it, over `base`. */
function stored(base: SettingsResponse, body: unknown, warnings: string[] = []) {
  return {
    settings: { ...base.settings, ...templateAfterPut(base.settings, body as SettingsPatchBody) },
    warnings,
    remade: [],
    time_zone_readings: [],
  } satisfies SettingsSavedResponse;
}
const routes = (base: () => SettingsResponse, more: FakeRoute[] = []): FakeRoute[] => [
  { path: "/api/settings", reply: base },
  ...more,
];
const putFor = (base: () => SettingsResponse): FakeRoute => ({
  method: "PUT",
  path: "/api/settings",
  reply: (req) => stored(base(), req.json()),
});
const refusedPut = (body: object, status: number): FakeRoute => ({
  method: "PUT",
  path: "/api/settings",
  reply: () => jsonResponse(body, status),
});

const bar = () => $("#savebar");
const barShown = () => bar().classList.contains("show");
const editor = () => $<HTMLTextAreaElement>("#tplEditor");

describe("built-in templates in the sample", () => {
  // The footer's address line in a filled template, or undefined when there is none.
  const addressLine = (filled: string) => {
    const doc = new DOMParser().parseFromString(filled, "text/html");
    return doc.querySelector(".footer .address")?.textContent;
  };
  const id = { name: "Birds Weekly", tagline: "", logoUrl: "", address: "" };
  const styled = BUILT_IN_TEMPLATES.filter((t) => t.name !== "bare");

  it("Signed and Plain print the address once set and nothing while blank", () => {
    expect(styled.map((t) => t.label)).toEqual(["Signed", "Plain"]);
    for (const t of styled) {
      // A blank address previews as blank, never as a placeholder the email won't have.
      expect(addressLine(sampleEmailHtml(t.html, id)), t.name).toBe("");
      expect(addressLine(sampleEmailHtml(t.html, { ...id, address: "PO Box 1142" })), t.name).toBe(
        "PO Box 1142",
      );
    }
  });

  it("Bare bones prints the address in its footer line, with no rule of its own", () => {
    const bare = builtInTemplateHtml("bare");
    expect(bare).not.toContain("<style");
    const doc = new DOMParser().parseFromString(
      sampleEmailHtml(bare, { ...id, address: "PO Box 1142" }),
      "text/html",
    );
    expect(doc.body.lastElementChild?.textContent).toContain("PO Box 1142");
  });

  it("sets a quote off with a grey bar, light and dark, in Signed and Plain", () => {
    for (const t of styled) {
      expect(t.html).toMatch(/\.email blockquote \{[^}]*border-left: 3px solid #d4d4d8;/);
      expect(t.html).toMatch(/\.email blockquote \{[^}]*border-left-color: #52525b !important;/);
    }
  });

  it("marks each one's inbox links as email-only, and the sample (the email) shows them with no tags", () => {
    expect(BUILT_IN_TEMPLATES.map((t) => t.name)).toEqual(["signed", "plain", "bare"]);
    for (const t of BUILT_IN_TEMPLATES) {
      expect(t.html, t.name).toContain("{{ if .IsEmail }}");
      const filled = sampleEmailHtml(t.html, id);
      expect(filled, t.name).toContain(">Unsubscribe</a>");
      expect(filled, t.name).not.toContain("{{");
    }
  });

  it("keeps a set-value region when the sample has the value and leaves it out when not, as the email will", () => {
    const template =
      '<div id="sign">{{ if .Publication.Logo }}<a id="logo" href="{{ .Publication.BaseURL }}">{{ .Publication.Logo }}</a>{{ end }}</div>{{ if .IsEmail }}<p id="foot">Unsubscribe{{ if .Publication.Address }}<span id="mail">{{ .Publication.Address }}</span>{{ end }}</p>{{ end }}';
    const parse = (filled: string) => new DOMParser().parseFromString(filled, "text/html");
    const none = sampleEmailHtml(template, id);
    expect(none).not.toContain("{{");
    expect(parse(none).querySelector("#sign")?.innerHTML).toBe("");
    expect(parse(none).querySelector("#foot")?.textContent).toBe("Unsubscribe");

    const set = parse(
      sampleEmailHtml(template, {
        ...id,
        logoUrl: "https://m.example/logo.png",
        address: "PO Box 1142",
      }),
    );
    expect(set.querySelector("#logo img")?.getAttribute("src")).toBe("https://m.example/logo.png");
    expect(set.querySelector("#mail")?.textContent).toBe("PO Box 1142");
  });

  it("follows the stand-in a blank name or tagline previews as, so the region shows where the value will go", () => {
    const template = "{{ if .Publication.Tagline }}<i>{{ .Publication.Tagline }}</i>{{ end }}";
    expect(sampleEmailHtml(template, id)).toBe("<i>Your tagline</i>");
    expect(sampleEmailHtml(template, { ...id, tagline: "Weekly" })).toBe("<i>Weekly</i>");
  });

  it("fills the post's and the publication's addresses with links that go nowhere", () => {
    const filled = sampleEmailHtml(
      '<a id="post" href="{{ .Post.Permalink }}">Post</a><a id="home" href="{{ .Publication.BaseURL }}">Home</a><a id="old" href="{{ .Email.ViewInBrowserURL }}">Old</a>',
      id,
    );
    const doc = new DOMParser().parseFromString(filled, "text/html");
    const href = (sel: string) => doc.querySelector(sel)?.getAttribute("href");
    expect(href("#post")).toBe("#view-in-browser");
    expect(href("#home")).toBe("#home");
    expect(href("#old")).toBe("#view-in-browser");
  });
});

describe("template view", () => {
  let fake: FakeApi;
  beforeEach(() => {
    resetShell();
    localStorage.clear();
    vi.useFakeTimers();
    location.hash = "#/template";
  });
  afterEach(() => {
    fake?.restore();
    unstubEditingCommands();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** The Template page as the router mounts it, on the template in use. */
  async function open(list: FakeRoute[] = routes(custom)) {
    fake = fakeApi(list);
    await mount(renderTemplate);
    await vi.advanceTimersByTimeAsync(0);
  }
  /** The name of the working copy and where it stands, as the code pane's header says them. */
  const readings = () => [$("#tplNameLbl").textContent, $("#tplStatus").textContent];
  /** The save bar's message, which says a change is unsaved and what an unusual save will do. */
  const barMsg = () => $(".savebar-msg").textContent;
  /** Load the sample's frame, which happy-dom leaves to the test, and return its document. */
  function loadSample(): Document {
    const frame = $<HTMLIFrameElement>("#tplPreview");
    frame.dispatchEvent(new Event("load"));
    const doc = frame.contentDocument;
    if (!doc) {
      throw new Error("the sample's frame has no document");
    }
    return doc;
  }
  const menuLabels = () => $$(".menu .menu-item-name").map((n) => n.textContent);
  /** Open the template menu and click the item called `label`. */
  function choose(label: string) {
    $("#tplName").click();
    const item = $$<HTMLButtonElement>(".menu-item").find(
      (b) => b.querySelector(".menu-item-name")?.textContent === label,
    );
    if (!item) {
      throw new Error(`no ${label} in the template menu`);
    }
    item.click();
  }
  const puts = () => fake.calls.filter((c) => c.method === "PUT").map((c) => c.json());
  const save = async () => {
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
  };
  const scheduled = () => [
    sendView(
      sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: Date.now() + 86_400_000 }),
    ),
  ];
  const classes = (els: Iterable<Element>) => [...els].map((el) => el.className);
  // Signed with a paragraph of the publisher's own: no template word for word.
  const SIGNED_EDITED = SIGNED.replace("</body>", '<p class="typed">Mine</p></body>');

  describe("the page", () => {
    it("is one view, the editor beside its sample in one card, with the test button at the sample's foot", async () => {
      await open(routes(builtIn));
      expect(location.hash).toBe("#/template");
      expect($("#tplInUse").textContent).toContain("No posts scheduled");
      // The page head is the title and the standing chip; the test button is the foot of the
      // sample pane, the email it sends.
      expect([...$(".page-head-row").children].map((el) => el.id || el.tagName)).toEqual([
        "H1",
        "tplInUse",
      ]);
      expect(classes($(".set-tpl-sample").children)).toEqual([
        "set-preview-bar",
        "set-email-stage",
        "tpl-sample-foot",
      ]);
      expect([...$(".tpl-sample-foot").children].map((el) => el.id)).toEqual(["tplTest"]);
      expect($<HTMLButtonElement>("#tplTest").className).toBe("secondary");
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      // The body: one card with both panes, one note, then the variables.
      expect(classes($("#tplBody").children)).toEqual([
        "set-card tpl-split",
        "field-hint tpl-under",
        "set-card set-tpl-varcard",
      ]);
      // Exactly the two panes; which side each is on is the stylesheet's and the markup's to say.
      expect(classes($(".tpl-split").children).sort()).toEqual([
        "set-preview set-tpl-sample",
        "tpl-pane-code",
      ]);
      expect(document.querySelector(".tpl-split .set-card")).toBeNull();
      // The code pane: its header (its title over where the copy stands, then the tools), the editor, the
      // last save's warnings, and the required pills at its foot.
      expect(classes($(".tpl-pane-code").children)).toEqual([
        "set-tpl-editor-head",
        "set-tpl-editor-wrap",
        "set-tpl-msgs",
        "set-tpl-required",
      ]);
      expect(classes($(".set-tpl-editor-head").children)).toEqual([
        "set-preview-titles",
        "set-tpl-tools",
      ]);
      const titles = $(".set-tpl-editor-head .set-preview-titles");
      // The template's name over where the copy stands heads the pane, and both are the menu's trigger.
      expect([...titles.children].map((el) => el.id)).toEqual(["tplName"]);
      expect($("#tplName").contains($("#tplNameLbl"))).toBe(true);
      expect($("#tplName").contains($("#tplStatus"))).toBe(true);
      expect(document.querySelector(".set-tpl-editor-head .set-preview-lbl")).toBeNull();
      expect([...$(".set-tpl-tools").children].map((el) => el.id)).toEqual([
        "tplLineNums",
        "tplCopyAll",
      ]);
      expect($("#tplStatus").tagName).toBe("SPAN");
      expect($("#tplEditorWrap").contains(editor())).toBe(true);
      expect([...$(".set-tpl-required").children].map((el) => el.id)).toEqual([
        "",
        "reqBody",
        "reqUnsub",
      ]);
      // The sample pane, labelled as what it is.
      expect($(".set-tpl-sample .set-preview-lbl").textContent).toBe("Sample email");
      expect($(".set-tpl-sample").contains($("#tplPreview"))).toBe(true);
      // One note under the card, fixed text, and no other.
      const note = $("#tplBody > p");
      expect($$("#tplBody .tpl-under")).toHaveLength(1);
      expect(note.id).toBe("");
      expect(note.children).toHaveLength(0);
      expect(note.textContent).toBe(
        "Every post is sent in this template, so a change reaches scheduled posts too, after you confirm. Sent emails never change. Mail apps each draw an email their own way, so send yourself a test.",
      );
      expect(document.querySelector("#tplBody .set-note")).toBeNull();
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
      expect(loadSample().querySelector("table.signoff .name")?.textContent).toBe("Birds Weekly");
      expect(barShown()).toBe(false);
      expect(fake.calls).toHaveLength(1);
      expect(fake.unhandled).toEqual([]);
    });

    it("keeps the test button hidden until the settings load, and a Retry after a failed read opens the editor", async () => {
      let reads = 0;
      await open([
        {
          path: "/api/settings",
          reply: () =>
            ++reads === 1
              ? jsonResponse({ error: "internal_error", message: "Database unavailable" }, 500)
              : custom(),
        },
      ]);
      expect($("#tplBody .error span").textContent).toMatch(/Database unavailable/);
      expect(document.querySelector("#tplTest")).toBeNull();
      expect(document.querySelector("#tplEditor")).toBeNull();
      $("#tplBody [data-retry]").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(2);
      expect($(".tpl-sample-foot").contains($("#tplTest"))).toBe(true);
      expect(editor().value).toBe(TEMPLATE);
    });

    it("opens a custom template in use as Custom, in the editor and the sample", async () => {
      await open();
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
      expect(editor().value).toBe(TEMPLATE);
      expect(loadSample().querySelector(".email.mine a")?.textContent).toBe("Unsubscribe");
      expect(barShown()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("offers the router the leave guard and ⌘S", async () => {
      await open();
      const handle = mounted();
      expect(typeof handle?.manualSave).toBe("function");
      expect(handle?.dirty?.()).toBe(false);
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      expect(handle?.dirty?.()).toBe(true);
    });
  });

  describe("the template menu", () => {
    it("lists exactly the three built-in templates, marking the one in use, each with what it looks like", async () => {
      await open(routes(builtIn));
      const btn = $("#tplName");
      // Named by the name alone and described by the standing line, though it holds both, so
      // a screen reader says which template it is, that it opens a menu, then where it stands.
      expect(btn.getAttribute("aria-label")).toBeNull();
      expect(btn.getAttribute("aria-labelledby")).toBe("tplNameLbl");
      expect($("#tplNameLbl").textContent).toBe("Signed template");
      expect(btn.getAttribute("aria-describedby")).toBe("tplStatus");
      btn.click();
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      expect(menuLabels()).toEqual(["Signed · in use", "Plain", "Bare bones"]);
      expect($$(".menu [role='menuitem']")).toHaveLength(3);
      expect($$(".menu .menu-item-desc").map((n) => n.textContent)).toEqual(
        BUILT_IN_TEMPLATES.map((t) => t.description),
      );
      $(".menu-overlay").click(); // an outside click
      expect(document.querySelector(".menu")).toBeNull();
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect($("#tplNameLbl").textContent).toBe("Signed template"); // nothing picked
      expect(editor().value).toBe(SIGNED);
      expect(barShown()).toBe(false);
    });

    it("lists only the built-ins while the publisher's own template is in use: no Custom entry, none marked in use", async () => {
      await open();
      expect($("#tplNameLbl").textContent).toBe("Custom template"); // the button names it; the menu doesn't
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      expect($$(".menu [role='menuitem']")).toHaveLength(3);
      expect($$(".menu .menu-item-desc").map((n) => n.textContent)).toEqual(
        BUILT_IN_TEMPLATES.map((t) => t.description),
      );
    });

    it("lists only the built-ins while the publisher's own template is being edited, and after a built-in is loaded over it", async () => {
      await open();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      $(".menu-overlay").click();
      choose("Plain");
      $("#tplName").click();
      // Loaded is not in use: the publisher's own still is, and it is not in the menu.
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
    });

    it("is a menu for the keyboard: first item focused, arrows move, Escape returns to the button (DESIGN §11)", async () => {
      await open(routes(builtIn));
      const btn = $("#tplName");
      expect(btn.getAttribute("aria-haspopup")).toBe("menu");
      btn.focus();
      btn.click();
      const key = (k: string) =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
        );
      const focused = () => document.activeElement?.querySelector(".menu-item-name")?.textContent;
      expect($(".menu").getAttribute("role")).toBe("menu");
      expect($$(".menu [role='menuitem']")).toHaveLength(3);
      expect(focused()).toBe("Signed · in use");
      key("ArrowDown");
      expect(focused()).toBe("Plain");
      key("Home");
      expect(focused()).toBe("Signed · in use");
      key("Escape");
      expect(document.querySelector(".menu")).toBeNull();
      expect(document.activeElement).toBe(btn);
      expect($("#tplNameLbl").textContent).toBe("Signed template"); // nothing picked
    });

    it("picking one loads its HTML into the editor and the sample as an unsaved change, with nothing written", async () => {
      await open(routes(builtIn));
      const doc = loadSample();
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      choose("Plain");
      expect(document.querySelector(".menu")).toBeNull();
      expect(editor().value).toBe(PLAIN);
      expect($("#tplHl code").textContent).toBe(`${PLAIN}\n`);
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      expect(doc.querySelector("table.signoff")).toBeNull();
      expect(doc.querySelector("td.email .footer")).not.toBeNull();
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect(puts()).toEqual([]); // nothing is saved by picking
      expect(fake.unhandled).toEqual([]);
    });

    it("Save writes the picked template's HTML as the template, never its name, and the page reads as saved", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      choose("Plain");
      await save();
      expect(puts()).toEqual([{ email_template: PLAIN }]);
      expect(barShown()).toBe(false);
      expect(readings()).toEqual(["Plain template", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(PLAIN);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect($("#toasts").textContent).toMatch(/Template saved/);
      expect(appState.appConfig?.settings.email_template_name).toBe("plain");
      expect(appState.appConfig?.settings.email_template).toBe(PLAIN);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain · in use", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("says in the save bar only that a change is unsaved when the save loses nothing", async () => {
      await open(routes(builtIn));
      // A built-in over a built-in, and a built-in made the publisher's own: nothing is lost.
      choose("Plain");
      expect(barMsg()).toBe("You have unsaved changes.");
      typeInto(editor(), `${PLAIN}<!-- mine -->`);
      expect(barMsg()).toBe("You have unsaved changes.");
    });

    it("says in the save bar that a built-in loaded over a custom template replaces it, and names which", async () => {
      await open(routes(custom));
      // An edit to the publisher's own keeps it theirs.
      typeInto(editor(), `${editor().value}<!-- more -->`);
      expect(barMsg()).toBe("You have unsaved changes.");
      // A built-in loaded over it replaces it, and the bar names which.
      choose("Bare bones");
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Bare bones.",
      );
      // Changed again, it is the publisher's own once more.
      typeInto(editor(), `${editor().value}<!-- mine -->`);
      expect(barMsg()).toBe("You have unsaved changes.");
    });

    it("names text that is a built-in but for a final newline as that built-in, as the server will (SPEC §9)", async () => {
      await open(routes(custom));
      // What pasting a file's contents leaves in the editor.
      typeInto(editor(), `${SIGNED}\n`);
      expect(readings()).toEqual(["Signed template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Signed.",
      );
      expect(fake.unhandled).toEqual([]);
    });

    it("saving Signed loaded over the publisher's own template writes Signed's HTML, with no dialog, and theirs is gone (SPEC §9)", async () => {
      await open(routes(custom, [putFor(custom)]));
      choose("Signed");
      // The status line is where they are told; nothing asks.
      expect(readings()).toEqual(["Signed template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Signed.",
      );
      $("#savebarSave").click();
      expect(document.querySelector(".modal")).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull();
      expect(puts()).toEqual([{ email_template: SIGNED }]);
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(appState.appConfig?.settings.email_template_name).toBe("signed");
      expect(appState.appConfig?.settings.email_template).toBe(SIGNED);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed · in use", "Plain", "Bare bones"]);
      $(".menu-overlay").click();
      // Theirs is not what an edit goes back to: one made now is over Signed.
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
      $("#savebarDiscard").click();
      expect(editor().value).toBe(SIGNED);
      expect(fake.unhandled).toEqual([]);
    });

    it("Discard after loading a built-in over the publisher's own template returns to their text, with nothing written", async () => {
      await open();
      const doc = loadSample();
      choose("Signed");
      expect(editor().value).toBe(SIGNED);
      expect(doc.querySelector(".email.mine")).toBeNull();
      expect(barShown()).toBe(true);
      $("#savebarDiscard").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
      expect($("#tplHl code").textContent).toBe(`${TEMPLATE}\n`);
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(puts()).toEqual([]);
      expect(fake.calls).toHaveLength(1); // the one read the page opened with
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
    });

    it("Discard returns to the template in use, in the name, the status, the editor, and the sample", async () => {
      await open(routes(builtIn));
      const doc = loadSample();
      choose("Plain");
      expect(doc.querySelector("table.signoff")).toBeNull();
      $("#savebarDiscard").click();
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(puts()).toEqual([]);
    });

    it("picking the template in use again is no change", async () => {
      await open(routes(builtIn));
      choose("Plain");
      expect(barShown()).toBe(true);
      choose("Signed · in use");
      expect(barShown()).toBe(false);
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
    });

    it("asks before a picked template is applied to scheduled emails, and keeps the pick when the publisher backs out", async () => {
      const sends = scheduled();
      const inUse = {
        in_use: { sends, retry_after: null, identity_fields: [], address_printed: false },
      };
      await open(
        routes(
          () => builtIn(inUse),
          [
            {
              method: "PUT",
              path: "/api/settings",
              reply: (req) =>
                (req.json() as { remake?: string[] }).remake
                  ? { ...stored(builtIn(), req.json()), remade: sends }
                  : jsonResponse({ error: "remake_required", message: "ack", sends }, 409),
            },
          ],
        ),
      );
      choose("Plain");
      await save();
      $("#rmCancel").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template: PLAIN }]);
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      expect(editor().value).toBe(PLAIN);
      expect(barShown()).toBe(true);
      await save();
      $("#rmGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([
        { email_template: PLAIN },
        { email_template: PLAIN },
        { email_template: PLAIN, remake: ["x1"] },
      ]);
      expect($("#toasts").textContent).toMatch(/Template saved and applied to 1 scheduled email/);
      expect(readings()).toEqual(["Plain template", "In use. Kept current by Kestrel."]);
    });

    it("save & send test with a pick: saves its HTML first, then posts the test", async () => {
      await open(
        routes(builtIn, [
          putFor(builtIn),
          {
            method: "POST",
            path: "/api/settings/template/test",
            reply: () => ({ sent: 2, total: 2, failed: [] }),
          },
        ]),
      );
      choose("Plain");
      $("#tplTest").click();
      expect($(".modal").textContent).toMatch(/Unsaved changes/);
      expect($("#ttGo").textContent).toBe("Save & send test");
      $("#ttGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
        "GET /api/settings",
        "PUT /api/settings",
        "POST /api/settings/template/test",
      ]);
      expect(puts()).toEqual([{ email_template: PLAIN }]);
      expect($("#toasts").textContent).toMatch(/Test sent to 2 addresses/);
      expect(barShown()).toBe(false);
    });
  });

  describe("the name and the status line", () => {
    it("a built-in in use, untouched: its name, kept current by Kestrel", async () => {
      await open(routes(builtIn));
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
    });

    it("a custom template in use, untouched: Custom, left alone by releases", async () => {
      await open();
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
    });

    it('another built-in loaded over a built-in in use: its name, kept current, and no longer "In use"', async () => {
      await open(routes(builtIn));
      choose("Bare bones");
      expect(readings()).toEqual(["Bare bones template", "Kept current by Kestrel."]);
    });

    it('says "In use" only of the saved built-in, whichever it is', async () => {
      const plain = () =>
        settingsResponse({ settings: { email_template: PLAIN, email_template_name: "plain" } });
      await open(routes(plain));
      expect(readings()).toEqual(["Plain template", "In use. Kept current by Kestrel."]);
      choose("Signed");
      expect(readings()).toEqual(["Signed template", "Kept current by Kestrel."]);
    });

    it("a built-in loaded over the custom template in use: its name, kept current, and the save bar says it replaces the custom one", async () => {
      await open();
      choose("Plain");
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Plain.",
      );
    });

    it("names the built-in a save would replace the custom template with, whichever is loaded", async () => {
      await open();
      choose("Bare bones");
      expect(readings()).toEqual(["Bare bones template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Bare bones.",
      );
    });

    it("the custom template, edited: Custom, which releases don't change", async () => {
      await open();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
    });

    it("a built-in in use, edited: Custom, and saving makes it the custom template releases don’t change", async () => {
      await open(routes(builtIn));
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
    });

    it("a built-in loaded over the custom template in use and then edited is Custom: no name of where it came from", async () => {
      await open();
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
    });

    it("another built-in loaded over a built-in in use and then edited is Custom, whichever it was loaded from", async () => {
      await open(routes(builtIn));
      choose("Plain");
      typeInto(editor(), `${PLAIN}<!-- mine -->`);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
    });

    it("the publisher's own text typed over with a built-in's, word for word: that built-in, not an edit", async () => {
      await open();
      typeInto(editor(), PLAIN);
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Plain.",
      );
    });

    it("reads as in use again once an edit is typed back to the saved text", async () => {
      await open(routes(builtIn));
      typeInto(editor(), SIGNED_EDITED);
      expect($("#tplNameLbl").textContent).toBe("Custom template");
      expect(barShown()).toBe(true);
      typeInto(editor(), SIGNED);
      expect(readings()).toEqual(["Signed template", "In use. Kept current by Kestrel."]);
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
    });
  });

  describe("what a save writes: the text, always", () => {
    it("text that is a built-in word for word is written as text, however it got there, and read back as that built-in in place of the custom template", async () => {
      await open(routes(custom, [putFor(custom)]));
      typeInto(editor(), PLAIN); // typed or pasted, not picked
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      expect(barMsg()).toBe(
        "You have unsaved changes. Saving replaces your custom template with Plain.",
      );
      await save();
      expect(puts()).toEqual([{ email_template: PLAIN }]);
      expect(document.querySelector(".modal")).toBeNull();
      expect(readings()).toEqual(["Plain template", "In use. Kept current by Kestrel."]);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("plain");
      expect(appState.appConfig?.settings.email_template).toBe(PLAIN);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain · in use", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it.each(BUILT_IN_TEMPLATES)(
      "never sends a template's name: $label loaded and saved is written as its HTML",
      async (t) => {
        await open(routes(custom, [putFor(custom)]));
        choose(t.label);
        await save();
        expect(puts()).toEqual([{ email_template: t.html }]);
        expect(readings()).toEqual([`${t.label} template`, "In use. Kept current by Kestrel."]);
        expect(appState.appConfig?.settings.email_template_name).toBe(t.name);
        expect(fake.unhandled).toEqual([]);
      },
    );

    it("a built-in edited and typed back to another built-in's text is saved as that text", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      typeInto(editor(), SIGNED_EDITED);
      typeInto(editor(), PLAIN);
      expect(readings()).toEqual(["Plain template", "Kept current by Kestrel."]);
      await save();
      expect(puts()).toEqual([{ email_template: PLAIN }]);
      expect(readings()).toEqual(["Plain template", "In use. Kept current by Kestrel."]);
      expect(fake.unhandled).toEqual([]);
    });

    it("any other text becomes the custom template, in use, which the menu still does not list", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      const edited = `${SIGNED}<!-- mine -->`;
      typeInto(editor(), edited);
      await save();
      expect(puts()).toEqual([{ email_template: edited }]);
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
      expect(editor().value).toBe(edited);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("custom");
      expect(appState.appConfig?.settings.email_template).toBe(edited);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("a built-in loaded over the custom template and then changed saves as text, replacing the custom one, with no dialog", async () => {
      await open(routes(custom, [putFor(custom)]));
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
      $("#savebarSave").click();
      expect(document.querySelector(".modal")).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull();
      expect(puts()).toEqual([{ email_template: SIGNED_EDITED }]);
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
      expect(editor().value).toBe(SIGNED_EDITED);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("custom");
      expect(appState.appConfig?.settings.email_template).toBe(SIGNED_EDITED);
      expect(fake.unhandled).toEqual([]);
    });

    it("Discard on that path returns to the custom template's text, with nothing written", async () => {
      await open();
      const doc = loadSample();
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      expect(doc.querySelector("p.typed")).not.toBeNull();
      $("#savebarDiscard").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
      expect(readings()).toEqual(["Custom template", "In use. Kestrel releases don’t change it."]);
      expect(doc.querySelector("p.typed")).toBeNull();
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect(puts()).toEqual([]);
    });
  });

  describe("the editor", () => {
    it("renders the template with its highlight and gutter, the required pills, the variables, and a live sample", async () => {
      await open();
      expect($("#tplInUse").textContent).toContain("No posts scheduled");
      expect(editor().value).toBe(TEMPLATE);
      expect($("#tplHl code").textContent).toBe(`${TEMPLATE}\n`);
      expect($$("#tplHl .cx-var")).toHaveLength(2); // the two tokens, highlighted
      expect($("#tplGutter").textContent).toBe("1\n2\n");
      expect($("#reqBody").className).toBe("set-req-pill ok");
      expect($("#reqUnsub").className).toBe("set-req-pill ok");
      expect($("#tplMsgs").hidden).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect($(".set-tpl-varcard .set-tpl-vartitle").textContent).toBe("Variables");
      expect($$(".set-tpl-var code").map((c) => c.textContent)).toContain(
        "{{ .Email.UnsubscribeURL }}",
      );
      // The two kinds of region are listed together, after the variables.
      expect(
        $$(".set-tpl-vargroup:last-child .set-tpl-var code").map((c) => c.textContent),
      ).toEqual(["{{ if .IsEmail }} … {{ end }}", "{{ if .Publication.Logo }} … {{ end }}"]);
      expect(loadSample().querySelector(".email.mine a")?.textContent).toBe("Unsubscribe");
      expect(barShown()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("an edit raises the save bar, flips the test button, predicts a missing required variable, and shows in the sample", async () => {
      await open();
      const doc = loadSample();
      typeInto(editor(), '<html><body><p class="typed">{{ .Post.Body }}</p></body></html>');
      expect(barShown()).toBe(true);
      expect($("#reqBody").className).toBe("set-req-pill ok");
      expect($("#reqUnsub").className).toBe("set-req-pill bad");
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect($("#tplGutter").textContent).toBe("1\n");
      expect(doc.querySelector("p.typed")).not.toBeNull();
      expect(doc.querySelector(".email.mine")).toBeNull();
    });

    it("marks each required variable missing on its own", async () => {
      await open();
      typeInto(editor(), '<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a>');
      expect($("#reqBody").className).toBe("set-req-pill bad");
      expect($("#reqUnsub").className).toBe("set-req-pill ok");
    });

    it("saves the editor's text as the template, shows the server's warnings, and adopts what was stored", async () => {
      const kept = `${TEMPLATE}\n`;
      await open(
        routes(custom, [
          {
            method: "PUT",
            path: "/api/settings",
            reply: () => ({
              settings: { ...custom().settings, ...customTemplate(kept) },
              warnings: ["No {{ .Email.ViewInBrowserURL }} link."],
              remade: [],
            }),
          },
        ]),
      );
      typeInto(editor(), `${TEMPLATE} `);
      await save();
      expect(puts()).toEqual([{ email_template: `${TEMPLATE} ` }]);
      expect(editor().value).toBe(kept);
      expect($("#tplMsgs").hidden).toBe(false);
      expect($("#tplMsgs").textContent).toBe("No {{ .Email.ViewInBrowserURL }} link.");
      expect($("#toasts").textContent).toMatch(/Template saved with warnings/);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template).toBe(kept);
      // What was stored is the baseline: the same text typed again is no change.
      typeInto(editor(), `${TEMPLATE} `);
      expect(barShown()).toBe(true);
      typeInto(editor(), kept);
      expect(barShown()).toBe(false);
    });

    it("links the mailing-address warning to the docs section, in a new tab, and no other warning", async () => {
      await open(
        routes(custom, [
          {
            method: "PUT",
            path: "/api/settings",
            reply: (req) =>
              stored(custom(), req.json(), [
                "No {{ .Email.ViewInBrowserURL }} link.",
                ADDRESS_NOT_PRINTED,
              ]),
          },
        ]),
      );
      typeInto(editor(), `${TEMPLATE} `);
      await save();
      const [plain, address] = [...$("#tplMsgs").children] as HTMLElement[];
      expect(plain!.querySelector("a")).toBeNull();
      expect(address!.textContent).toMatch(
        /^You’ve added a mailing address.*remove the address in Settings\. When to provide a mailing address/,
      );
      const link = address!.querySelector("a")!;
      expect(link.getAttribute("href")).toBe(
        "#/docs/name-your-publication/when-to-provide-a-mailing-address",
      );
      expect(link.target).toBe("_blank");
    });

    describe("the last save's warnings", () => {
      const WARNING = "No {{ .Email.ViewInBrowserURL }} link.";
      /** The page just after a save that came back with a warning. */
      async function savedWithWarning() {
        await open(
          routes(custom, [
            {
              method: "PUT",
              path: "/api/settings",
              reply: (req) => stored(custom(), req.json(), [WARNING]),
            },
          ]),
        );
        typeInto(editor(), `${TEMPLATE} `);
        await save();
        expect($("#tplMsgs").hidden).toBe(false);
        expect($("#tplMsgs").textContent).toBe(WARNING);
      }

      it("stay under the editor through a further edit", async () => {
        await savedWithWarning();
        typeInto(editor(), `${TEMPLATE}<!-- v3 -->`);
        expect($("#tplMsgs").hidden).toBe(false);
        expect($("#tplMsgs").textContent).toBe(WARNING);
      });

      it("go once another template is loaded", async () => {
        await savedWithWarning();
        choose("Plain");
        expect($("#tplMsgs").hidden).toBe(true);
        expect($("#tplMsgs").textContent).toBe("");
      });

      it("go on Discard", async () => {
        await savedWithWarning();
        typeInto(editor(), `${TEMPLATE}<!-- v3 -->`);
        $("#savebarDiscard").click();
        expect($("#tplMsgs").hidden).toBe(true);
        expect($("#tplMsgs").textContent).toBe("");
      });
    });

    it("a rejected template keeps the bar up with the reason", async () => {
      await open(
        routes(custom, [
          refusedPut(
            { error: "bad_request", message: "The template has no unsubscribe link." },
            400,
          ),
        ]),
      );
      typeInto(editor(), "<div>{{ .Post.Body }}</div>");
      await save();
      expect(bar().classList.contains("is-error")).toBe(true);
      expect($(".savebar-msg").textContent).toMatch(/no unsubscribe link/);
      expect(editor().value).toBe("<div>{{ .Post.Body }}</div>");
      expect(readings()).toEqual(["Custom template", "Kestrel releases don’t change it."]);
      expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
    });

    it("asks before a save that re-makes scheduled emails and reports what was applied", async () => {
      const sends = scheduled();
      await open(
        routes(
          () =>
            custom({
              in_use: { sends, retry_after: null, identity_fields: [], address_printed: false },
            }),
          [
            {
              method: "PUT",
              path: "/api/settings",
              reply: (req) =>
                (req.json() as { remake?: string[] }).remake
                  ? { ...stored(custom(), req.json()), remade: sends }
                  : jsonResponse({ error: "remake_required", message: "ack", sends }, 409),
            },
          ],
        ),
      );
      expect($("#tplInUse").textContent).toContain("In use by 1 scheduled post");
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      await save();
      expect($(".modal .hint").textContent).toMatch(
        /This template is used by 1 post that’s already scheduled/,
      );
      $("#rmGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([
        { email_template: `${TEMPLATE}<!-- v2 -->` },
        { email_template: `${TEMPLATE}<!-- v2 -->`, remake: ["x1"] },
      ]);
      expect($("#toasts").textContent).toMatch(/Template saved and applied to 1 scheduled email/);
    });

    it("keeps the edit and the bar when the publisher backs out of applying it", async () => {
      const sends = scheduled();
      await open(
        routes(
          () =>
            custom({
              in_use: { sends, retry_after: null, identity_fields: [], address_printed: false },
            }),
          [refusedPut({ error: "remake_required", message: "ack", sends }, 409)],
        ),
      );
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      await save();
      $("#rmCancel").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toHaveLength(1);
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect(barShown()).toBe(true);
      expect(bar().classList.contains("is-error")).toBe(false); // declined, not refused
      expect($("#toasts").textContent).toBe("");
    });

    it("shows a send about to fire as the bar's blocking error, keeping the edit", async () => {
      await open(
        routes(custom, [
          refusedPut(
            {
              error: "remake_too_close",
              message: `"Gulls" sends in 3 minutes; try again once it has sent`,
              retry_after: 1,
              sends: [],
            },
            409,
          ),
        ]),
      );
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      await save();
      expect(document.querySelector(".modal")).toBeNull(); // nothing to acknowledge
      expect(bar().classList.contains("is-error")).toBe(true);
      expect($(".savebar-msg").textContent).toMatch(/sends in 3 minutes/);
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
    });

    it("copies the whole working copy and says so on the button, not in a toast", async () => {
      const writeText = stubClipboard();
      await open();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplCopyAll").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(writeText).toHaveBeenCalledWith(`${TEMPLATE}<!-- v2 -->`);
      expect($("#tplCopyAll").getAttribute("aria-label")).toBe("Copied");
      expect($("#toasts").textContent).toBe("");
    });

    it("scrolls the line numbers, the colors, and the text as one box, which an edit leaves where it was", async () => {
      await open();
      // None of the three scrolls on its own: one box around them does, so nothing has to
      // follow the textarea's scroll a frame late.
      const box = $("#tplEditorWrap");
      const stack = $(":scope > .set-tpl-stack", box);
      expect([...stack.children].map((c) => c.className)).toEqual([
        "set-tpl-gutter",
        "set-tpl-code",
      ]);
      expect($(".set-tpl-code", stack).contains($("#tplHl"))).toBe(true);
      expect($(".set-tpl-code", stack).contains(editor())).toBe(true);
      box.scrollTop = 40;
      box.scrollLeft = 30;
      typeInto(editor(), `${TEMPLATE}\n<p>more</p>`);
      $("#tplLineNums").click();
      expect([box.scrollTop, box.scrollLeft]).toEqual([40, 30]);
    });

    it("remembers the line-number toggle per browser, on a fresh page", async () => {
      await open();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(false);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("false");
      $("#tplLineNums").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
      expect(localStorage.getItem("kestrel.tpl.lineNums")).toBe("1");
      await mount(renderTemplate);
      await vi.advanceTimersByTimeAsync(0);
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
      $("#tplLineNums").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(false);
      expect(localStorage.getItem("kestrel.tpl.lineNums")).toBe("0");
    });
  });

  describe("Tab in the editor", () => {
    // TEMPLATE is two lines, and its second starts here.
    const LINE_2 = TEMPLATE.indexOf("\n") + 1;
    /** Press a key in the editor; true when the editor took it from the browser. */
    function key(init: KeyboardEventInit): boolean {
      const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      editor().dispatchEvent(e);
      return e.defaultPrevented;
    }
    /** The editor's text with the selection between « and ». */
    function marked(): string {
      const { value, selectionStart: a, selectionEnd: b } = editor();
      return `${value.slice(0, a)}«${value.slice(a, b)}»${value.slice(b)}`;
    }
    const indented = (text: string) =>
      text
        .split("\n")
        .map((l) => `  ${l}`)
        .join("\n");

    it("types two spaces at the caret as one edit the browser can undo, and the page follows as it does typing", async () => {
      const ran = stubEditingCommands();
      await open();
      const doc = loadSample();
      editor().focus();
      editor().setSelectionRange(LINE_2, LINE_2);
      expect(key({ key: "Tab" })).toBe(true); // focus stays: the browser never sees the Tab
      expect(ran).toEqual([["insertText", "  "]]);
      expect(marked()).toBe(`${TEMPLATE.slice(0, LINE_2)}  «»${TEMPLATE.slice(LINE_2)}`);
      expect(document.activeElement).toBe(editor());
      // The edit's input event is what the highlight, the sample, and the save bar follow.
      expect($("#tplHl code").textContent).toBe(`${editor().value}\n`);
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect($("#tplNameLbl").textContent).toBe("Custom template");
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect(fake.unhandled).toEqual([]);
    });

    it("indents every selected line, and Shift+Tab takes the indent off again, leaving nothing unsaved", async () => {
      const ran = stubEditingCommands();
      await open();
      editor().focus();
      editor().setSelectionRange(0, TEMPLATE.length);
      expect(key({ key: "Tab" })).toBe(true);
      expect(marked()).toBe(`«${indented(TEMPLATE)}»`);
      expect(barShown()).toBe(true);
      expect(key({ key: "Tab", shiftKey: true })).toBe(true);
      expect(marked()).toBe(`«${TEMPLATE}»`);
      expect(barShown()).toBe(false);
      expect(ran).toEqual([
        ["insertText", indented(TEMPLATE)],
        ["insertText", TEMPLATE],
      ]);
      // With no indent to take, Shift+Tab still stays in the editor, and edits nothing.
      expect(key({ key: "Tab", shiftKey: true })).toBe(true);
      expect(ran).toHaveLength(2);
      expect(fake.unhandled).toEqual([]);
    });

    it("Shift+Tab at a caret outdents its line by deleting only the indent", async () => {
      const ran = stubEditingCommands();
      await open();
      editor().focus();
      typeInto(editor(), "<div>\n  <p>x</p>\n</div>");
      editor().setSelectionRange(11, 11); // inside <p>
      expect(key({ key: "Tab", shiftKey: true })).toBe(true);
      expect(ran).toEqual([["delete", undefined]]);
      expect(marked()).toBe("<div>\n<p>«»x</p>\n</div>");
      expect(fake.unhandled).toEqual([]);
    });

    it("is never a trap: after Escape, Tab and Shift+Tab are the browser's, until the editor is typed in or clicked", async () => {
      const ran = stubEditingCommands();
      await open();
      editor().focus();
      editor().setSelectionRange(0, 0);
      expect(key({ key: "Escape" })).toBe(false);
      expect(key({ key: "Tab" })).toBe(false); // the browser moves focus on
      expect(key({ key: "Tab", shiftKey: true })).toBe(false);
      expect(editor().value).toBe(TEMPLATE);
      expect(ran).toEqual([]);

      // Typing takes Tab back for the editor.
      typeInto(editor(), `${TEMPLATE} `);
      editor().setSelectionRange(0, 0);
      expect(key({ key: "Tab" })).toBe(true);
      expect(editor().value).toBe(`  ${TEMPLATE} `);

      // So does a click.
      key({ key: "Escape" });
      editor().dispatchEvent(new Event("pointerdown", { bubbles: true }));
      expect(key({ key: "Tab" })).toBe(true);
      expect(editor().value).toBe(`    ${TEMPLATE} `);
      expect(fake.unhandled).toEqual([]);
    });

    it("leaves Tab alone during an IME's composition and with any modifier but Shift", async () => {
      const ran = stubEditingCommands();
      await open();
      editor().focus();
      editor().setSelectionRange(0, 0);
      expect(key({ key: "Tab", isComposing: true })).toBe(false);
      expect(key({ key: "Tab", keyCode: 229 })).toBe(false); // Safari's composition key
      expect(key({ key: "Tab", ctrlKey: true })).toBe(false);
      expect(key({ key: "Tab", ctrlKey: true, shiftKey: true })).toBe(false);
      expect(key({ key: "Tab", metaKey: true })).toBe(false);
      expect(key({ key: "Tab", altKey: true })).toBe(false);
      // An Escape that closes the IME's candidates is the composition's, and releases nothing.
      expect(key({ key: "Escape", isComposing: true })).toBe(false);
      expect(ran).toEqual([]);
      expect(editor().value).toBe(TEMPLATE);
      expect(key({ key: "Tab" })).toBe(true);
      expect(fake.unhandled).toEqual([]);
    });

    it("says in the editor's description what Tab does and how to leave, for a screen reader", async () => {
      await open();
      const id = editor().getAttribute("aria-describedby");
      expect(id).toBe("tplEditorKeys");
      expect($(`#${id}`).textContent).toBe(
        "Tab indents and Shift+Tab outdents. To leave the editor, press Escape, then Tab or Shift+Tab.",
      );
      expect($(`#${id}`).className).toBe("visually-hidden");
      expect(fake.unhandled).toEqual([]);
    });
  });

  describe("standing and the test email", () => {
    it("says in the lede, not on the in-use chip, when a post about to send lets a save through (DESIGN §11)", async () => {
      const at = Date.now() + 120_000;
      const sends = [
        sendView(sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: at })),
      ];
      await open(
        routes(() =>
          custom({
            in_use: { sends, retry_after: at, identity_fields: [], address_printed: false },
          }),
        ),
      );
      expect($(".set-chip.inuse").textContent).toBe("In use by 1 scheduled post");
      expect($(".set-chip.inuse").hasAttribute("title")).toBe(false);
      expect($(".set-page-lede").contains($("#tplWait"))).toBe(true);
      expect($("#tplWait").textContent).toBe(
        ` A scheduled post sends at ${timeAt(at)}. You can save once it has sent.`,
      );
    });

    it("drops the word that saving has to wait once that time has passed", async () => {
      const at = Date.now() + 120_000;
      const sends = [
        sendView(sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: at })),
      ];
      await open(
        routes(() =>
          custom({
            in_use: { sends, retry_after: at, identity_fields: [], address_printed: false },
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(119_000);
      expect($("#tplWait").textContent).toMatch(/You can save once it has sent\.$/);
      await vi.advanceTimersByTimeAsync(1_000);
      expect($("#tplWait").textContent).toBe("");
      expect($(".set-page-lede").textContent).toContain(
        "puts each post where {{ .Post.Body }} is.",
      );
    });

    it("leaves the lede to the template while no post is about to send", async () => {
      await open();
      expect($(".set-page-lede").textContent).toBe(
        "This is the whole email, as HTML. Kestrel fills in the {{ variables }} when it sends, and puts each post where {{ .Post.Body }} is. Start from a built-in template, or edit the HTML to make your own.",
      );
      expect($("#tplWait").textContent).toBe("");
    });

    it("the test dialog carries a standing line to connect a provider while no provider is connected (DESIGN §4)", async () => {
      appState.appConfig = settingsResponse({ deployment: { provider: "none" } });
      await open();
      $("#tplTest").click();
      const line = $(".modal .not-connected");
      expect(line.textContent).toMatch(/^No email provider connected/);
      expect($<HTMLAnchorElement>("a", line).getAttribute("href")).toBe("#/docs/ses");
      expect($<HTMLButtonElement>("#ttGo").disabled).toBe(true);
      expect(document.querySelector(".modal #tplTestTo")).toBeNull();
      $("#ttCancel").click();
      appState.appConfig = settingsResponse({ deployment: { provider: "ses" } });
      $("#tplTest").click();
      expect(document.querySelector(".modal .not-connected")).toBeNull();
      expect($<HTMLButtonElement>("#ttGo").disabled).toBe(false);
      expect(document.querySelector(".modal #tplTestTo")).not.toBeNull();
    });

    it("says nothing of saving first while no provider is connected, since nothing will be sent", async () => {
      appState.appConfig = settingsResponse({ deployment: { provider: "none" } });
      await open();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplTest").click();
      expect($(".modal").textContent).not.toMatch(/Unsaved changes/);
      expect($("#ttGo").textContent).toBe("Send test");
      expect($<HTMLButtonElement>("#ttGo").disabled).toBe(true);
    });

    it("sends a test of the saved template, with no save, while nothing is unsaved", async () => {
      await open(
        routes(custom, [
          {
            method: "POST",
            path: "/api/settings/template/test",
            reply: () => ({ sent: 2, total: 2, failed: [] }),
          },
        ]),
      );
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      $("#tplTest").click();
      expect($(".modal").textContent).not.toMatch(/Unsaved changes/);
      expect($("#ttGo").textContent).toBe("Send test");
      expect($<HTMLTextAreaElement>("#tplTestTo").value).toBe("me@b.c\nyou@b.c");
      $("#ttGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(fake.calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
        "GET /api/settings",
        "POST /api/settings/template/test",
      ]);
      expect(fake.calls[1]?.json()).toEqual({ to: ["me@b.c", "you@b.c"] });
      expect($("#toasts").textContent).toMatch(/Test sent to 2 addresses/);
      expect(document.querySelector(".modal")).toBeNull();
    });

    it("save & send test: saves the edits first, then posts the test to the pre-filled recipients", async () => {
      await open(
        routes(custom, [
          putFor(custom),
          {
            method: "POST",
            path: "/api/settings/template/test",
            reply: (req) => ({
              sent: 2,
              total: (req.json() as { to: string[] }).to.length,
              failed: [],
            }),
          },
        ]),
      );
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      $("#tplTest").click();
      expect($("#ttGo").textContent).toBe("Save & send test");
      expect($<HTMLTextAreaElement>("#tplTestTo").value).toBe("me@b.c\nyou@b.c");
      $("#ttGo").click();
      await vi.advanceTimersByTimeAsync(0);
      const order = fake.calls.map((c) => `${c.method} ${c.url.pathname}`);
      expect(order).toEqual([
        "GET /api/settings",
        "PUT /api/settings",
        "POST /api/settings/template/test",
      ]);
      expect(fake.calls[1]?.json()).toEqual({ email_template: `${TEMPLATE}<!-- v2 -->` });
      expect(fake.calls[2]?.json()).toEqual({ to: ["me@b.c", "you@b.c"] });
      expect($("#toasts").textContent).toMatch(/Test sent to 2 addresses/);
      expect(barShown()).toBe(false); // saved on the way
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(document.querySelector(".modal")).toBeNull();
    });

    it("a test that misses some addresses stays open with only those, naming each and why, so Send again mails no one twice (SPEC §5)", async () => {
      await open(
        routes(custom, [
          {
            method: "POST",
            path: "/api/settings/template/test",
            reply: () => ({
              sent: 1,
              total: 2,
              failed: ["you@b.c"],
              not_sent: [
                {
                  email: "you@b.c",
                  may_have_arrived: false,
                  error: "ses 400 MessageRejected: Email address is not verified.",
                  message:
                    "The provider refused it: ses 400 MessageRejected: Email address is not verified. Sending to this address again gets the same answer until what the provider names is fixed.",
                },
              ],
            }),
          },
        ]),
      );
      $("#tplTest").click();
      $("#ttGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).not.toBeNull();
      expect($<HTMLTextAreaElement>("#tplTestTo").value).toBe("you@b.c");
      expect($(".modal .dialog-error").textContent).toBe(
        "!Sent to 1 of 2. you@b.c: The provider refused it: ses 400 MessageRejected: Email address is not verified. Sending to this address again gets the same answer until what the provider names is fixed. Send again goes only to those.",
      );
      expect($("#toasts").textContent).toBe("");
      expect(fake.unhandled).toEqual([]);
    });
  });

  describe("the sample's frame", () => {
    it("proofs both inbox widths: the frame fills its pane, and narrows only for Phone", async () => {
      await open();
      const widths = () => $$(".wtog-btn[data-width]");
      const widthsPressed = () => widths().map((b) => b.getAttribute("aria-pressed"));
      const frame = $<HTMLIFrameElement>("#tplPreview");
      // The width toggle is the page's only one, in the sample pane's header.
      expect($$(".wtog-btn")).toHaveLength(2);
      expect($(".set-tpl-sample .set-preview-bar").contains(widths()[0]!)).toBe(true);
      // The names the Reader pages toggle gives the same choice.
      expect(widths().map((b) => b.textContent?.trim())).toEqual(["Desktop", "Phone"]);
      // Named without the words too, since a tablet's width shows only the icons (DESIGN §11).
      expect(widths().map((b) => b.getAttribute("aria-label"))).toEqual(["Desktop", "Phone"]);
      expect(widthsPressed()).toEqual(["true", "false"]);
      expect(frame.classList.contains("phone")).toBe(false);
      $(".wtog-btn[data-width='phone']").click();
      expect(frame.classList.contains("phone")).toBe(true);
      expect(widthsPressed()).toEqual(["false", "true"]);
      $(".wtog-btn[data-width='desktop']").click();
      expect(frame.classList.contains("phone")).toBe(false);
      expect(widthsPressed()).toEqual(["true", "false"]);
      // The width is the frame's alone: nothing is unsaved by choosing one.
      expect(barShown()).toBe(false);
    });

    it("follows the editor as it is typed in, in the one frame the page keeps", async () => {
      await open();
      const frame = $("#tplPreview");
      const doc = loadSample();
      typeInto(editor(), TEMPLATE.replace("email mine", "email typed"));
      expect(doc.querySelector(".email.typed")).not.toBeNull();
      expect(doc.querySelector(".email.mine")).toBeNull();
      choose("Signed");
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      expect($("#tplPreview")).toBe(frame);
    });

    it("stops watching the sample email's frame on leaving the page", async () => {
      const observers = stubResizeObserver();
      await open();
      const body = loadSample().body;
      expect(body).toBeInstanceOf(HTMLElement);
      expect(observers.watching()).toEqual([body]);
      choose("Plain"); // a repaint keeps the one watch
      expect(observers.watching()).toEqual([body]);
      unmount();
      expect(observers.watching()).toEqual([]);
    });
  });
});

describe("sample email preview", () => {
  const doc = (head: string, body: string, attrs = "") =>
    `<!doctype html><html><head>${head}</head><body${attrs}>${body}</body></html>`;
  const SIGNOFF = doc(
    "",
    '<div class="email">{{ .Post.Body }}<table><tr><td class="logo-cell">{{ .Publication.Logo }}</td><td>{{ .Publication.Name }}</td></tr></table></div>',
  );
  const identity = { name: "Birds Weekly", tagline: "", address: "" };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A loaded preview of whatever `template()` returns, with its frame and a repaint. */
  function previewOf(template: () => string, logoUrl = "") {
    resetShell();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const mounted = mountSampleEmailPreview(
      frame,
      template,
      () => ({ ...identity, logoUrl }),
      new AbortController().signal,
    );
    frame.dispatchEvent(new Event("load"));
    const shown = frame.contentDocument;
    if (!shown) {
      throw new Error("the preview's frame has no document");
    }
    return { frame, shown, repaint: mounted.repaint };
  }
  const preview = (logoUrl: string, template = SIGNOFF): Document =>
    previewOf(() => template, logoUrl).shown;

  it("starts the frame on an empty document, which the template's own replaces", () => {
    const frame = document.createElement("iframe");
    mountSampleEmailPreview(
      frame,
      () => SIGNOFF,
      () => ({ ...identity, logoUrl: "" }),
      new AbortController().signal,
    );
    // Nothing of Kestrel's around the email: no page, column, or padding but the template's.
    expect(frame.srcdoc).toBe("<!doctype html><html><head></head><body></body></html>");
  });

  it("shows the template's own document: its <html> and <body> attributes, and its <style> in the head", () => {
    const { shown } = previewOf(
      () =>
        `<!doctype html><html lang="fr"><head><title>{{ .Post.Subject }}</title><style>body{padding:7px}</style></head><body class="k-bg wide" bgcolor="#fafafa"><p id="p">{{ .Publication.Name }}</p></body></html>`,
    );
    expect(shown.documentElement.getAttribute("lang")).toBe("fr");
    expect(shown.body.className).toBe("k-bg wide");
    expect(shown.body.getAttribute("bgcolor")).toBe("#fafafa");
    expect([...shown.head.children].map((el) => el.tagName)).toEqual(["TITLE", "STYLE"]);
    expect(shown.head.querySelector("title")?.textContent).toBe("How your posts will look");
    expect(shown.head.querySelector("style")?.textContent).toBe("body{padding:7px}");
    expect(shown.body.querySelector("style")).toBeNull();
    expect([...shown.body.children].map((el) => el.id)).toEqual(["p"]);
    expect(shown.body.textContent).toBe("Birds Weekly");
    // The template's rule is the page's: nothing of the preview's sits over it.
    expect(shown.defaultView?.getComputedStyle(shown.body).padding).toBe("7px");
  });

  it("a repaint replaces the document rather than adding to it, and keeps what the template still says", () => {
    const { shown, repaint } = previewOf(() =>
      doc("<style>.a{color:red}</style>", '<p class="a">One</p>', ' class="k-bg"'),
    );
    repaint();
    repaint();
    expect(shown.head.querySelectorAll("style")).toHaveLength(1);
    expect(shown.body.querySelectorAll("p")).toHaveLength(1);
    expect(shown.body.className).toBe("k-bg");
  });

  it("a repaint follows the template: what it dropped is gone, attributes included", () => {
    let template = doc(
      "<style>.a{color:red}</style>",
      '<p class="a">One</p>',
      ' class="k-bg" bgcolor="#fff"',
    );
    const { shown, repaint } = previewOf(() => template);
    expect(shown.body.getAttribute("bgcolor")).toBe("#fff");
    template = `<!doctype html><html dir="rtl"><head></head><body id="b"><h1>Two</h1></body></html>`;
    repaint();
    expect(shown.documentElement.getAttribute("dir")).toBe("rtl");
    expect(shown.body.getAttributeNames()).toEqual(["id"]);
    expect(shown.head.children).toHaveLength(0);
    expect(shown.body.innerHTML).toBe("<h1>Two</h1>");
  });

  it("shows the built-in Signed as the email: its page, its column, and the sample post in the post's place", () => {
    const shown = preview("", builtInTemplateHtml("signed"));
    expect(shown.body.className).toBe("k-bg");
    expect(shown.head.querySelector("style")?.textContent).toContain("max-width: 600px;");
    const column = shown.querySelectorAll("td.email");
    expect(column).toHaveLength(1);
    expect(column[0]?.closest("table")?.className).toBe("k-bg column");
    // The slot that marks where a post's Markdown lands, then the sign-off and the footer.
    expect(column[0]?.firstElementChild?.textContent).toMatch(
      /^Your post’s Markdown renders hereLorem ipsum,/,
    );
    expect(column[0]?.querySelector(".signoff .name")?.textContent).toBe("Birds Weekly");
    expect(column[0]?.querySelector(".footer a")?.getAttribute("href")).toBe("#unsubscribe");
  });

  it("sizes the frame to the body and the margins the template gave it", () => {
    const { frame, shown, repaint } = previewOf(() =>
      doc("", "<p>Tall</p>", ' style="margin:10px 0 30px"'),
    );
    Object.defineProperty(shown.body, "scrollHeight", { configurable: true, value: 300 });
    repaint();
    expect(frame.style.height).toBe("340px");
  });

  it("shows no logo, and no stand-in, when none is set: the sign-off the email will carry", () => {
    const shown = preview("");
    expect(shown.querySelector("img")).toBeNull();
    expect(shown.querySelector(".logo-cell")?.innerHTML).toBe("");
    expect(shown.body.textContent).toContain("Birds Weekly");
  });

  it("shows the real logo when one is set", () => {
    const img = preview("https://app.birds.example/media/branding/logo?v=1").querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://app.birds.example/media/branding/logo?v=1");
    expect(img?.getAttribute("alt")).toBe("Birds Weekly");
  });

  it("runs nothing the template carries: the frame has the Preview tab's sandbox, with no script or form (SPEC §5)", () => {
    resetShell();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    mountSampleEmailPreview(
      frame,
      () => SIGNOFF,
      () => ({ ...identity, logoUrl: "" }),
      new AbortController().signal,
    );
    expect(frame.getAttribute("sandbox")?.split(" ")).toEqual([
      "allow-same-origin",
      "allow-popups",
      "allow-popups-to-escape-sandbox",
    ]);
  });

  describe("what it watches", () => {
    function mountFrame(signal: AbortSignal): HTMLIFrameElement {
      resetShell();
      const frame = document.createElement("iframe");
      document.body.append(frame);
      mountSampleEmailPreview(
        frame,
        () => SIGNOFF,
        () => ({ ...identity, logoUrl: "" }),
        signal,
      );
      return frame;
    }

    it("watches the frame's body until the signal aborts, then nothing", () => {
      const observers = stubResizeObserver();
      const view = new AbortController();
      const frame = mountFrame(view.signal);
      frame.dispatchEvent(new Event("load"));
      expect(observers.watching()).toEqual([frame.contentDocument?.body]);
      view.abort();
      expect(observers.watching()).toEqual([]);
    });

    it("keeps one observer through a second load of the frame, which the signal still ends", () => {
      const observers = stubResizeObserver();
      const view = new AbortController();
      const frame = mountFrame(view.signal);
      frame.dispatchEvent(new Event("load"));
      frame.dispatchEvent(new Event("load"));
      expect(observers.watching()).toEqual([frame.contentDocument?.body]);
      view.abort();
      expect(observers.watching()).toEqual([]);
    });

    it("starts nothing when the frame loads after the view has gone", () => {
      const observers = stubResizeObserver();
      const view = new AbortController();
      const frame = mountFrame(view.signal);
      view.abort();
      frame.dispatchEvent(new Event("load"));
      expect(observers.watching()).toEqual([]);
      expect(frame.contentDocument?.body.innerHTML).toBe("");
    });
  });

  it("opens the template's links in a new tab, so following one never blanks the frame", () => {
    const link = preview(
      "",
      doc("", '<p><a href="https://birds.example/">Visit</a></p>'),
    ).querySelector("a");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
