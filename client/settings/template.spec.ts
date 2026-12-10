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
  stubResizeObserver,
  templateAfterPut,
  typeInto,
  unmount,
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
const editorOpen = () => document.querySelector("#tplEditor") !== null;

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
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** The Template page as the router mounts it: Preview, or Edit when `start` is "edit". */
  async function open(list: FakeRoute[] = routes(custom), start?: string) {
    fake = fakeApi(list);
    await mount((root, signal) => renderTemplate(root, signal, start));
    await vi.advanceTimersByTimeAsync(0);
  }
  /** The Template page flipped to Edit, on the template in use. */
  async function openEditor(list: FakeRoute[] = routes(custom)) {
    await open(list);
    $("#tplModeEdit").click();
  }
  /** Which of the view toggle's two buttons is pressed: [Preview, Edit]. */
  const pressed = () => [
    $("#tplModePreview").getAttribute("aria-pressed"),
    $("#tplModeEdit").getAttribute("aria-pressed"),
  ];
  /** The name of the working copy and where it stands, as the view on the page says them. */
  const readings = () => [$("#tplNameLbl").textContent, $("#tplStatus").textContent];
  /** From Edit: the same name and status line there, in Preview, and back in Edit. */
  function readsInBothViews(name: string, status: string) {
    expect(editorOpen()).toBe(true);
    expect(readings()).toEqual([name, status]);
    $("#tplModePreview").click();
    expect(editorOpen()).toBe(false);
    expect(readings()).toEqual([name, status]);
    $("#tplModeEdit").click();
    expect(readings()).toEqual([name, status]);
  }
  /** Load the sample's frame, which happy-dom leaves to the test, and return its document. */
  function loadSample(): Document {
    const frame = $<HTMLIFrameElement>("#tplPreview");
    frame.dispatchEvent(new Event("load"));
    return sampleDoc();
  }
  function sampleDoc(): Document {
    const doc = $<HTMLIFrameElement>("#tplPreview").contentDocument;
    if (!doc) {
      throw new Error("the sample's frame has no document");
    }
    return doc;
  }
  const menuLabels = () => $$(".menu .menu-item-name").map((n) => n.textContent);
  /** Open Edit's template menu and click the item called `label`. */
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
  // Signed with a paragraph of the publisher's own: no template word for word.
  const SIGNED_EDITED = SIGNED.replace("</body>", '<p class="typed">Mine</p></body>');

  describe("Preview", () => {
    it("opens on the sample email of the template in use: its name as plain text, no menu, no editor", async () => {
      await open(routes(builtIn));
      expect($("#tplInUse").textContent).toContain("No posts scheduled");
      expect(location.hash).toBe("#/template");
      // The view toggle sits in the page head, outside the card; the card's header holds
      // the name and where it stands.
      const actions = $(".page-head-row").lastElementChild as HTMLElement;
      expect(actions.className).toBe("tpl-head-actions");
      expect(actions.hidden).toBe(false);
      expect([...actions.children].map((el) => el.id || el.className)).toEqual([
        "tplTest",
        "set-wtog tpl-mode",
      ]);
      const header = $(".set-tpl-sample .set-preview-bar");
      expect(header.contains($("#tplModePreview"))).toBe(false);
      expect(header.contains($("#tplNameLbl"))).toBe(true);
      expect(header.contains($("#tplStatus"))).toBe(true);
      expect(pressed()).toEqual(["true", "false"]);
      expect($("#tplNameLbl").textContent).toBe("Signed");
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
      // The name is text here, not a menu: templates are loaded in Edit.
      expect($("#tplNameLbl").tagName).toBe("SPAN");
      expect(document.querySelector("#tplName")).toBeNull();
      expect($$("#tplBody [aria-haspopup]")).toHaveLength(0);
      $("#tplNameLbl").click();
      expect(document.querySelector(".menu")).toBeNull();
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      // The test button is in the page head, clear of the save bar, not under the card.
      expect($(".tpl-head-actions").contains($("#tplTest"))).toBe(true);
      expect($(".tpl-under").children).toHaveLength(1);
      expect(editorOpen()).toBe(false);
      // The name stands in for the sample's label, and the page carries one note, not two.
      expect(document.querySelector(".set-preview-lbl")).toBeNull();
      expect($$(".tpl-under .field-hint")).toHaveLength(1);
      expect($(".tpl-under .field-hint").id).toBe("");
      expect(document.querySelector("#tplBody .set-note")).toBeNull();
      expect(document.querySelector(".set-tpl-var")).toBeNull();
      expect(document.querySelector("#tplBody .set-card")).toBeNull();
      const doc = loadSample();
      expect(doc.querySelector("table.signoff .name")?.textContent).toBe("Birds Weekly");
      expect(barShown()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("reads a custom template in use as Custom, which Kestrel releases leave alone", async () => {
      await open();
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(loadSample().querySelector(".email.mine a")?.textContent).toBe("Unsubscribe");
      expect(barShown()).toBe(false);
    });

    it("opens in Preview for a route argument that is not edit", async () => {
      await open(routes(builtIn), "nope");
      expect(pressed()).toEqual(["true", "false"]);
      expect(editorOpen()).toBe(false);
    });
  });

  describe("Preview and Edit, two views of one working copy", () => {
    it("keeps one toggle in the page head across both views, pressed for the one shown, each at its own address", async () => {
      await open();
      const names = () => $$(".page-head .tpl-mode .wtog-btn").map((b) => b.textContent);
      const toggle = $(".page-head .tpl-mode");
      expect(toggle.getAttribute("aria-label")).toBe("View");
      expect(names()).toEqual(["Preview", "Edit"]);
      expect(pressed()).toEqual(["true", "false"]);
      $("#tplModeEdit").click();
      expect(location.hash).toBe("#/template/edit");
      expect(editorOpen()).toBe(true);
      expect(names()).toEqual(["Preview", "Edit"]);
      expect(pressed()).toEqual(["false", "true"]);
      // The same element, not a second one painted with the view; the code pane's tools
      // start with the template menu.
      expect($(".page-head .tpl-mode")).toBe(toggle);
      expect($$(".tpl-mode")).toHaveLength(1);
      expect($(".tpl-pane-code .set-tpl-tools").firstElementChild?.id).toBe("tplName");
      $("#tplModePreview").click();
      expect(location.hash).toBe("#/template");
      expect(editorOpen()).toBe(false);
      expect(pressed()).toEqual(["true", "false"]);
      expect(document.querySelector(".modal")).toBeNull(); // a flip asks nothing
      expect(puts()).toEqual([]);
      expect(fake.calls).toHaveLength(1); // and reads nothing again
    });

    it("leaves the page as it is when the view already shown is clicked", async () => {
      await open();
      const frame = $("#tplPreview");
      $("#tplModePreview").click();
      expect($("#tplPreview")).toBe(frame);
      expect(location.hash).toBe("#/template");
      $("#tplModeEdit").click();
      const editing = editor();
      $("#tplModeEdit").click();
      expect(editor()).toBe(editing);
      expect(location.hash).toBe("#/template/edit");
    });

    it("opens in Edit when the route says edit, on the template in use", async () => {
      location.hash = "#/template/edit";
      await open(routes(custom), "edit");
      expect(pressed()).toEqual(["false", "true"]);
      expect(editor().value).toBe(TEMPLATE);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(location.hash).toBe("#/template/edit");
      expect(barShown()).toBe(false);
      $("#tplModePreview").click();
      expect(location.hash).toBe("#/template");
      expect(editorOpen()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("a Retry after a failed read opens the view the route asked for", async () => {
      let reads = 0;
      await open(
        [
          {
            path: "/api/settings",
            reply: () =>
              ++reads === 1
                ? jsonResponse({ error: "internal_error", message: "Database unavailable" }, 500)
                : custom(),
          },
        ],
        "edit",
      );
      expect($("#tplBody .error span").textContent).toMatch(/Database unavailable/);
      expect(editorOpen()).toBe(false);
      $("#tplBody [data-retry]").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(2);
      expect(pressed()).toEqual(["false", "true"]);
      expect(editor().value).toBe(TEMPLATE);
    });

    it("keeps an unsaved edit across a flip: the text, the name, the status, the save bar, and the sample", async () => {
      await openEditor();
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      $("#tplModePreview").click();
      expect(editorOpen()).toBe(false);
      expect(document.querySelector(".modal")).toBeNull();
      expect(readings()).toEqual([
        "Signed, edited",
        "Not saved yet. Saving replaces your custom template with this one.",
      ]);
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      const doc = loadSample();
      expect(doc.querySelector("p.typed")?.textContent).toBe("Mine");
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      $("#tplModeEdit").click();
      expect(editor().value).toBe(SIGNED_EDITED);
      expect($("#tplHl code").textContent).toBe(`${SIGNED_EDITED}\n`);
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect(puts()).toEqual([]);
    });

    it("saves from Preview what was typed in Edit, and Discard there returns the sample to the saved template", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      const edited = TEMPLATE.replace("email mine", "email saved");
      typeInto(editor(), edited);
      $("#tplModePreview").click();
      const doc = loadSample();
      expect(doc.querySelector(".email.saved")).not.toBeNull();
      $("#savebarDiscard").click();
      expect(doc.querySelector(".email.saved")).toBeNull();
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(barShown()).toBe(false);
      expect(puts()).toEqual([]);
      $("#tplModeEdit").click();
      expect(editor().value).toBe(TEMPLATE); // not what was discarded
      typeInto(editor(), edited);
      $("#tplModePreview").click();
      await save();
      expect(puts()).toEqual([{ email_template: edited }]);
      expect(barShown()).toBe(false);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(loadSample().querySelector(".email.saved")).not.toBeNull();
      expect(fake.unhandled).toEqual([]);
    });

    it("shows either view's address itself, keeping the unsaved text, with no remount", async () => {
      await open();
      const handle = mounted();
      expect(handle?.navigate?.("#/template/edit")).toBe(true);
      expect(pressed()).toEqual(["false", "true"]);
      expect(location.hash).toBe("#/template/edit");
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      expect(handle?.navigate?.("#/template")).toBe(true);
      expect(editorOpen()).toBe(false);
      expect(pressed()).toEqual(["true", "false"]);
      expect(location.hash).toBe("#/template");
      expect(readings()).toEqual(["Custom", "Not saved yet."]);
      expect(barShown()).toBe(true);
      expect(handle?.navigate?.("#/template/edit")).toBe(true);
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect(mounted()).toBe(handle);
      expect(fake.calls).toHaveLength(1); // the one read the page opened with
    });

    it("answers no to an address that is not its own, and stays as it was", async () => {
      await openEditor();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      const handle = mounted();
      for (const hash of ["#/settings", "#/template/other", "#/templates", "#/template/edit/x"]) {
        expect(handle?.navigate?.(hash), hash).toBe(false);
      }
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect(pressed()).toEqual(["false", "true"]);
      expect(location.hash).toBe("#/template/edit");
    });

    it("closes an open template menu when the view flips under it", async () => {
      await openEditor();
      $("#tplName").click();
      expect(document.querySelector(".menu")).not.toBeNull();
      expect(mounted()?.navigate?.("#/template")).toBe(true);
      expect(document.querySelector(".menu")).toBeNull();
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
    });
  });

  describe("the template menu, in Edit", () => {
    it("lists the built-in templates, marking the one in use, each with what it looks like", async () => {
      await openEditor(routes(builtIn));
      const btn = $("#tplName");
      expect(btn.getAttribute("aria-label")).toBe("Choose a template");
      expect(btn.contains($("#tplNameLbl"))).toBe(true);
      btn.click();
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      expect(menuLabels()).toEqual(["Signed · in use", "Plain", "Bare bones"]);
      expect($$(".menu .menu-item-desc").map((n) => n.textContent)).toEqual(
        BUILT_IN_TEMPLATES.map((t) => t.description),
      );
      $(".menu-overlay").click(); // an outside click
      expect(document.querySelector(".menu")).toBeNull();
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect($("#tplNameLbl").textContent).toBe("Signed"); // nothing picked
      expect(editor().value).toBe(SIGNED);
      expect(barShown()).toBe(false);
    });

    it("lists only the built-ins while the publisher's own template is in use: no Custom entry, none marked in use", async () => {
      await openEditor();
      expect($("#tplNameLbl").textContent).toBe("Custom"); // the button names it; the menu doesn't
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      expect($$(".menu [role='menuitem']")).toHaveLength(3);
      expect($$(".menu .menu-item-desc").map((n) => n.textContent)).toEqual(
        BUILT_IN_TEMPLATES.map((t) => t.description),
      );
    });

    it("lists only the built-ins while the publisher's own template is being edited, and after a built-in is loaded over it", async () => {
      await openEditor();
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
      await openEditor(routes(builtIn));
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
      expect($("#tplNameLbl").textContent).toBe("Signed"); // nothing picked
    });

    it("picking one loads its HTML into the editor and the sample as an unsaved change, with nothing written", async () => {
      await openEditor(routes(builtIn));
      const doc = loadSample();
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      choose("Plain");
      expect(document.querySelector(".menu")).toBeNull();
      expect(editor().value).toBe(PLAIN);
      expect($("#tplHl code").textContent).toBe(`${PLAIN}\n`);
      expect(readings()).toEqual(["Plain", "Not saved yet. Signed is in use."]);
      expect(doc.querySelector("table.signoff")).toBeNull();
      expect(doc.querySelector("td.email .footer")).not.toBeNull();
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect(puts()).toEqual([]); // nothing is saved by picking
      expect(fake.unhandled).toEqual([]);
    });

    it("Save puts the picked template in use, by name, and the page reads as saved", async () => {
      await openEditor(routes(builtIn, [putFor(builtIn)]));
      choose("Plain");
      await save();
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect(barShown()).toBe(false);
      expect(readings()).toEqual(["Plain", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(PLAIN);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect($("#toasts").textContent).toMatch(/Template saved/);
      expect(appState.appConfig?.settings.email_template_name).toBe("plain");
      expect(appState.appConfig?.settings.email_template).toBe(PLAIN);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain · in use", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("saving a built-in loaded over the publisher's own template puts it in use by name, with no dialog, and theirs is gone (SPEC §9)", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      choose("Signed");
      // The status line is where they are told; nothing asks.
      expect(readings()).toEqual([
        "Signed",
        "Not saved yet. Saving replaces your custom template with Signed.",
      ]);
      $("#savebarSave").click();
      expect(document.querySelector(".modal")).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull();
      expect(puts()).toEqual([{ email_template_name: "signed" }]);
      expect(readings()).toEqual(["Signed", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(appState.appConfig?.settings.email_template_name).toBe("signed");
      expect(appState.appConfig?.settings.email_template).toBe(SIGNED);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed · in use", "Plain", "Bare bones"]);
      $(".menu-overlay").click();
      // Theirs is not what an edit goes back to: one made now is Signed's.
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual([
        "Signed, edited",
        "Not saved yet. Saving makes this your custom template, which Kestrel releases don’t change.",
      ]);
      $("#savebarDiscard").click();
      expect(editor().value).toBe(SIGNED);
      expect(fake.unhandled).toEqual([]);
    });

    it("Discard after loading a built-in over the publisher's own template returns to their text, with nothing written", async () => {
      await openEditor();
      const doc = loadSample();
      choose("Signed");
      expect(editor().value).toBe(SIGNED);
      expect(doc.querySelector(".email.mine")).toBeNull();
      expect(barShown()).toBe(true);
      $("#savebarDiscard").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(puts()).toEqual([]);
      expect(fake.calls).toHaveLength(1); // the one read the page opened with
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
    });

    it("Discard returns to the template in use, in the name, the status, the editor, and the sample", async () => {
      await openEditor(routes(builtIn));
      const doc = loadSample();
      choose("Plain");
      expect(doc.querySelector("table.signoff")).toBeNull();
      $("#savebarDiscard").click();
      expect(readings()).toEqual(["Signed", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(puts()).toEqual([]);
    });

    it("picking the template in use again is no change", async () => {
      await openEditor(routes(builtIn));
      choose("Plain");
      expect(barShown()).toBe(true);
      choose("Signed · in use");
      expect(barShown()).toBe(false);
      expect(readings()).toEqual(["Signed", "In use. Kept current by Kestrel."]);
      expect(editor().value).toBe(SIGNED);
    });

    it("asks before a picked template is applied to scheduled emails, and keeps the pick when the publisher backs out", async () => {
      const sends = scheduled();
      const inUse = { in_use: { sends, retry_after: null, identity_fields: [] } };
      await openEditor(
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
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect(readings()).toEqual(["Plain", "Not saved yet. Signed is in use."]);
      expect(editor().value).toBe(PLAIN);
      expect(barShown()).toBe(true);
      await save();
      $("#rmGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()[2]).toEqual({ email_template_name: "plain", remake: ["x1"] });
      expect($("#toasts").textContent).toMatch(/Template saved and applied to 1 scheduled email/);
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
    });

    it("save & send test with a pick: saves the name first, then posts the test", async () => {
      await openEditor(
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
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect($("#toasts").textContent).toMatch(/Test sent to 2 addresses/);
      expect(barShown()).toBe(false);
    });
  });

  describe("the name and the status line, in both views", () => {
    it("a built-in in use, untouched: its name, kept current by Kestrel", async () => {
      await openEditor(routes(builtIn));
      readsInBothViews("Signed", "In use. Kept current by Kestrel.");
    });

    it("a custom template in use, untouched: Custom, left alone by releases", async () => {
      await openEditor();
      readsInBothViews("Custom", "In use. Kestrel releases don’t change it.");
    });

    it("another template loaded over a built-in: that template's name, and the built-in still in use", async () => {
      await openEditor(routes(builtIn));
      choose("Bare bones");
      readsInBothViews("Bare bones", "Not saved yet. Signed is in use.");
    });

    it("a built-in loaded over the custom template in use: its name, and that saving replaces the custom one with it", async () => {
      await openEditor();
      choose("Plain");
      readsInBothViews("Plain", "Not saved yet. Saving replaces your custom template with Plain.");
    });

    it("names the built-in a save would replace the custom template with, whichever is loaded", async () => {
      await openEditor();
      choose("Bare bones");
      readsInBothViews(
        "Bare bones",
        "Not saved yet. Saving replaces your custom template with Bare bones.",
      );
    });

    it("the custom template, edited: Custom, not saved yet", async () => {
      await openEditor();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      readsInBothViews("Custom", "Not saved yet.");
    });

    it("a built-in in use, edited: its name with “edited”, and saving makes it the custom template releases don’t change", async () => {
      await openEditor(routes(builtIn));
      typeInto(editor(), SIGNED_EDITED);
      readsInBothViews(
        "Signed, edited",
        "Not saved yet. Saving makes this your custom template, which Kestrel releases don’t change.",
      );
    });

    it("a built-in loaded over the custom template in use and then edited: saving replaces the custom one with this one", async () => {
      await openEditor();
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      readsInBothViews(
        "Signed, edited",
        "Not saved yet. Saving replaces your custom template with this one.",
      );
    });

    it("names an edit after the template it was loaded from, not the one in use", async () => {
      await openEditor(routes(builtIn));
      choose("Plain");
      typeInto(editor(), `${PLAIN}<!-- mine -->`);
      readsInBothViews(
        "Plain, edited",
        "Not saved yet. Saving makes this your custom template, which Kestrel releases don’t change.",
      );
    });

    it("the publisher's own text typed over with a built-in's, word for word: that built-in, not an edit", async () => {
      await openEditor();
      typeInto(editor(), PLAIN);
      readsInBothViews("Plain", "Not saved yet. Saving replaces your custom template with Plain.");
    });

    it("reads as in use again once an edit is typed back to the saved text", async () => {
      await openEditor(routes(builtIn));
      typeInto(editor(), SIGNED_EDITED);
      expect($("#tplNameLbl").textContent).toBe("Signed, edited");
      typeInto(editor(), SIGNED);
      readsInBothViews("Signed", "In use. Kept current by Kestrel.");
      expect(barShown()).toBe(false);
    });
  });

  describe("what a save writes, read from the text", () => {
    it("text that is a built-in word for word puts that built-in in use by name, however it got there, in place of the custom template", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      typeInto(editor(), PLAIN); // typed or pasted, not picked
      expect(readings()).toEqual([
        "Plain",
        "Not saved yet. Saving replaces your custom template with Plain.",
      ]);
      await save();
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect(document.querySelector(".modal")).toBeNull();
      expect(readings()).toEqual(["Plain", "In use. Kept current by Kestrel."]);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("plain");
      expect(appState.appConfig?.settings.email_template).toBe(PLAIN);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain · in use", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("a built-in edited and typed back to another built-in's text is saved as that one, by name", async () => {
      await openEditor(routes(builtIn, [putFor(builtIn)]));
      typeInto(editor(), SIGNED_EDITED);
      typeInto(editor(), PLAIN);
      expect(readings()).toEqual(["Plain", "Not saved yet. Signed is in use."]);
      await save();
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect(readings()).toEqual(["Plain", "In use. Kept current by Kestrel."]);
      expect(fake.unhandled).toEqual([]);
    });

    it("any other text is written as text and becomes the custom template, in use, which the menu still does not list", async () => {
      await openEditor(routes(builtIn, [putFor(builtIn)]));
      const edited = `${SIGNED}<!-- mine -->`;
      typeInto(editor(), edited);
      expect($("#tplNameLbl").textContent).toBe("Signed, edited"); // a built-in's until it is saved
      await save();
      expect(puts()).toEqual([{ email_template: edited }]);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(editor().value).toBe(edited);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("custom");
      expect(appState.appConfig?.settings.email_template).toBe(edited);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("a built-in loaded over the custom template and then changed saves as text, replacing the custom one, with no dialog", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      choose("Signed");
      expect(readings()).toEqual([
        "Signed",
        "Not saved yet. Saving replaces your custom template with Signed.",
      ]);
      typeInto(editor(), SIGNED_EDITED);
      expect(readings()).toEqual([
        "Signed, edited",
        "Not saved yet. Saving replaces your custom template with this one.",
      ]);
      $("#savebarSave").click();
      expect(document.querySelector(".modal")).toBeNull(); // the status line said it; nothing asks
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull();
      expect(puts()).toEqual([{ email_template: SIGNED_EDITED }]);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(editor().value).toBe(SIGNED_EDITED);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("custom");
      expect(appState.appConfig?.settings.email_template).toBe(SIGNED_EDITED);
      expect(fake.unhandled).toEqual([]);
    });

    it("Discard on that path returns to the custom template's text, with nothing written", async () => {
      await openEditor();
      const doc = loadSample();
      choose("Signed");
      typeInto(editor(), SIGNED_EDITED);
      expect(doc.querySelector("p.typed")).not.toBeNull();
      $("#savebarDiscard").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
      expect(readings()).toEqual(["Custom", "In use. Kestrel releases don’t change it."]);
      expect(doc.querySelector("p.typed")).toBeNull();
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect(puts()).toEqual([]);
      // An edit made now is the custom template's again, not Signed's.
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      expect(readings()).toEqual(["Custom", "Not saved yet."]);
    });
  });

  describe("the editor", () => {
    it("renders the template with its highlight and gutter, the required pills, the variables, and a live sample", async () => {
      await openEditor();
      expect($("#tplInUse").textContent).toContain("No posts scheduled");
      expect($(".tpl-split").contains(editor())).toBe(true);
      expect($(".tpl-split").contains($("#tplPreview"))).toBe(true);
      // One card holds both panes, with the required pills at the code pane's foot.
      expect($$("#tplBody .tpl-split.set-card")).toHaveLength(1);
      expect(document.querySelector(".tpl-split .set-card")).toBeNull();
      expect($(".tpl-pane-code").lastElementChild?.className).toBe("set-tpl-required");
      expect($(".tpl-pane-code").contains($("#tplMsgs"))).toBe(true);
      expect($(".tpl-split .set-preview-lbl").textContent).toBe("Sample email");
      // Under the card: where the working copy stands, and the test button. No note here.
      expect($$(".tpl-under .field-hint").map((el) => el.id)).toEqual(["tplStatus"]);
      // The test button is in the page head, clear of the save bar, not under the card.
      expect($(".tpl-head-actions").contains($("#tplTest"))).toBe(true);
      expect($(".tpl-under").children).toHaveLength(1);
      expect(document.querySelector("#tplBody .set-note")).toBeNull();
      expect($("#tplHl code").textContent).toContain("{{ .Post.Body }}");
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
      expect(loadSample().querySelector(".email.mine a")?.textContent).toBe("Unsubscribe");
      expect(barShown()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("an edit raises the save bar, flips the test button, predicts a missing required variable, and shows in the sample", async () => {
      await openEditor();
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

    it("saves the editor's text as the template, shows the server's warnings, and adopts what was stored", async () => {
      const kept = `${TEMPLATE}\n`;
      await openEditor(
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
      await openEditor(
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
      /** Edit, just after a save that came back with a warning. */
      async function savedWithWarning() {
        await openEditor(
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

      it("are Edit's to show: Preview has no place for them, and they are there on flipping back", async () => {
        await savedWithWarning();
        $("#tplModePreview").click();
        expect(document.querySelector("#tplMsgs")).toBeNull();
        $("#tplModeEdit").click();
        expect($("#tplMsgs").hidden).toBe(false);
        expect($("#tplMsgs").textContent).toBe(WARNING);
      });
    });

    it("a rejected template keeps the bar up with the reason", async () => {
      await openEditor(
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
      expect(readings()).toEqual(["Custom", "Not saved yet."]);
      expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
    });

    it("asks before a save that re-makes scheduled emails and reports what was applied", async () => {
      const sends = scheduled();
      await openEditor(
        routes(
          () => custom({ in_use: { sends, retry_after: null, identity_fields: [] } }),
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
      await openEditor(
        routes(
          () => custom({ in_use: { sends, retry_after: null, identity_fields: [] } }),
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
      await openEditor(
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
      await openEditor();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplCopyAll").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(writeText).toHaveBeenCalledWith(`${TEMPLATE}<!-- v2 -->`);
      expect($("#tplCopyAll").getAttribute("aria-label")).toBe("Copied");
      expect($("#toasts").textContent).toBe("");
    });

    it("scrolls the line numbers, the colors, and the text as one box, which an edit leaves where it was", async () => {
      await openEditor();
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

    it("remembers the line-number toggle per browser, across a flip and a fresh page", async () => {
      await openEditor();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(false);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("false");
      $("#tplLineNums").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
      expect(localStorage.getItem("kestrel.tpl.lineNums")).toBe("1");
      $("#tplModePreview").click();
      $("#tplModeEdit").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      await mount((root, signal) => renderTemplate(root, signal, "edit"));
      await vi.advanceTimersByTimeAsync(0);
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
    });
  });

  describe("standing and the test email", () => {
    it("says in the lede, not on the in-use chip, when a post about to send lets a save through (DESIGN §11)", async () => {
      const at = Date.now() + 120_000;
      const sends = [
        sendView(sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: at })),
      ];
      await open(routes(() => custom({ in_use: { sends, retry_after: at, identity_fields: [] } })));
      expect($(".set-chip.inuse").textContent).toBe("In use by 1 scheduled post");
      expect($(".set-chip.inuse").hasAttribute("title")).toBe(false);
      expect($(".set-page-lede").contains($("#tplWait"))).toBe(true);
      expect($("#tplWait").textContent).toBe(
        ` A scheduled post sends at ${timeAt(at)}. You can save once it has sent.`,
      );
      // Edit is the same page: the chip and the lede stay over it.
      $("#tplModeEdit").click();
      expect(editorOpen()).toBe(true);
      expect($(".set-chip.inuse").textContent).toBe("In use by 1 scheduled post");
      expect($("#tplWait").textContent).toMatch(/You can save once it has sent\.$/);
    });

    it("drops the word that saving has to wait once that time has passed", async () => {
      const at = Date.now() + 120_000;
      const sends = [
        sendView(sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: at })),
      ];
      await open(routes(() => custom({ in_use: { sends, retry_after: at, identity_fields: [] } })));
      await vi.advanceTimersByTimeAsync(119_000);
      expect($("#tplWait").textContent).toMatch(/You can save once it has sent\.$/);
      await vi.advanceTimersByTimeAsync(1_000);
      expect($("#tplWait").textContent).toBe("");
      expect($(".set-page-lede").textContent).toContain("rendered into {{ .Post.Body }}.");
    });

    it("leaves the lede to the template while no post is about to send", async () => {
      await open();
      expect($(".set-page-lede").textContent).toContain("rendered into {{ .Post.Body }}.");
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
      await openEditor();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplTest").click();
      expect($(".modal").textContent).not.toMatch(/Unsaved changes/);
      expect($("#ttGo").textContent).toBe("Send test");
      expect($<HTMLButtonElement>("#ttGo").disabled).toBe(true);
    });

    it("save & send test: saves the edits first, then posts the test to the pre-filled recipients", async () => {
      await openEditor(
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
      expect(document.querySelector(".modal")).toBeNull();
    });

    it("save & send test from Preview: the button says so there too, and the unsaved text is saved first", async () => {
      await openEditor(
        routes(custom, [
          putFor(custom),
          {
            method: "POST",
            path: "/api/settings/template/test",
            reply: () => ({ sent: 2, total: 2, failed: [] }),
          },
        ]),
      );
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplModePreview").click();
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      $("#tplTest").click();
      expect($("#ttGo").textContent).toBe("Save & send test");
      $("#ttGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template: `${TEMPLATE}<!-- v2 -->` }]);
      expect(fake.calls.at(-1)?.url.pathname).toBe("/api/settings/template/test");
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(barShown()).toBe(false);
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
    it("proofs both inbox widths, in Preview and beside the editor: the frame fills its pane, and narrows only for Phone", async () => {
      await open();
      const widths = () => $$(".wtog-btn[data-width]");
      const widthsPressed = () => widths().map((b) => b.getAttribute("aria-pressed"));
      const proof = () => {
        const frame = $<HTMLIFrameElement>("#tplPreview");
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
      };
      proof();
      // The width is the frame's, not the view's: choosing one leaves the view toggle alone.
      expect(pressed()).toEqual(["true", "false"]);
      $("#tplModeEdit").click();
      proof();
      expect(pressed()).toEqual(["false", "true"]);
    });

    it("stops watching the sample email's frame on leaving the page", async () => {
      const observers = stubResizeObserver();
      await open();
      const body = loadSample().body;
      expect(body).toBeInstanceOf(HTMLElement);
      expect(observers.watching()).toEqual([body]);
      unmount();
      expect(observers.watching()).toEqual([]);
    });

    it("watches only the frame on the page: each flip of the view ends the last one's", async () => {
      const observers = stubResizeObserver();
      await open();
      const first = loadSample().body;
      expect(observers.watching()).toEqual([first]);
      $("#tplModeEdit").click();
      expect(observers.watching()).toEqual([]); // the old frame's, ended before the new one loads
      const editing = loadSample().body;
      expect(editing).not.toBe(first);
      expect(observers.watching()).toEqual([editing]);
      $("#tplModePreview").click();
      expect(observers.watching()).toEqual([]);
      const previewing = loadSample().body;
      expect(previewing).not.toBe(editing);
      expect(observers.watching()).toEqual([previewing]);
      unmount();
      expect(observers.watching()).toEqual([]);
    });

    it("ends the last view's watch on a flip that arrives by address, too", async () => {
      const observers = stubResizeObserver();
      await open();
      loadSample();
      expect(mounted()?.navigate?.("#/template/edit")).toBe(true);
      expect(observers.watching()).toEqual([]);
      const editing = loadSample().body;
      expect(observers.watching()).toEqual([editing]);
      expect(mounted()?.navigate?.("#/template")).toBe(true);
      expect(observers.watching()).toEqual([]);
    });

    it("starts no watch for a frame that loads after its view was flipped away", async () => {
      const observers = stubResizeObserver();
      await open();
      const stale = $<HTMLIFrameElement>("#tplPreview");
      $("#tplModeEdit").click();
      stale.dispatchEvent(new Event("load"));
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
    expect(shown.head.querySelector("style")?.textContent).toContain("max-width: 664px;");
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
