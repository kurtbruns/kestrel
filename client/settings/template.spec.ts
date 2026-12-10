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
/** A publication that follows Signed with a template of its own kept beside it. */
const keptCustom = (over: Over = {}): SettingsResponse =>
  settingsResponse({
    settings: { test_recipients: RECIPIENTS, email_template_custom: TEMPLATE },
    ...over,
  });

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
const modalTitle = () => document.querySelector(".modal h3")?.textContent ?? null;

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

  /** The Template page as it opens: the sample email. */
  async function open(list: FakeRoute[] = routes(custom)) {
    fake = fakeApi(list);
    await mount(renderTemplate);
    await vi.advanceTimersByTimeAsync(0);
  }
  /** The Template page with the editor opened on the template in use. */
  async function openEditor(list: FakeRoute[] = routes(custom)) {
    await open(list);
    $("#tplEdit").click();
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
  /** Open the menu on `button` and click the item called `label`. */
  function choose(button: string, label: string) {
    $(button).click();
    const item = $$<HTMLButtonElement>(".menu-item").find(
      (b) => b.querySelector(".menu-item-name")?.textContent === label,
    );
    if (!item) {
      throw new Error(`no ${label} in the menu on ${button}`);
    }
    item.click();
  }
  const puts = () => fake.calls.filter((c) => c.method === "PUT").map((c) => c.json());
  const scheduled = () => [
    sendView(
      sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: Date.now() + 86_400_000 }),
    ),
  ];

  describe("the sample, with the template picked by name", () => {
    it("opens on the sample email of the template in use, with no editor", async () => {
      await open(routes(builtIn));
      expect($("#tplInUse").textContent).toContain("No posts scheduled");
      expect($("#tplNameLbl").textContent).toBe("Signed");
      expect($("#tplName").getAttribute("aria-label")).toBe("Choose a template");
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect($(".tpl-under #tplEdit span").textContent).toBe("Edit template");
      expect(editorOpen()).toBe(false);
      // The name stands in for the sample's label, and the page carries one note, not two.
      expect(document.querySelector(".set-preview-lbl")).toBeNull();
      expect($$(".tpl-under .field-hint")).toHaveLength(1);
      expect(document.querySelector("#tplBody .set-note")).toBeNull();
      expect(document.querySelector(".set-tpl-var")).toBeNull();
      const doc = loadSample();
      expect(doc.querySelector("table.signoff .name")?.textContent).toBe("Birds Weekly");
      expect(barShown()).toBe(false);
      expect(fake.unhandled).toEqual([]);
    });

    it("lists the built-in templates, marking the one in use, each with what it looks like", async () => {
      await open(routes(builtIn));
      const btn = $("#tplName");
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
      expect(barShown()).toBe(false);
    });

    it("lists the custom template first once there is one, in use or kept beside a built-in", async () => {
      await open();
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Custom · in use", "Signed", "Plain", "Bare bones"]);
      expect($(".menu .menu-item-desc").textContent).toBe("Your own HTML.");
      $(".menu-overlay").click();
      await open(routes(keptCustom));
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Custom", "Signed · in use", "Plain", "Bare bones"]);
    });

    it("the name menu is a menu for the keyboard: first item focused, arrows move, Escape returns to the button (DESIGN §11)", async () => {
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
      expect($("#tplNameLbl").textContent).toBe("Signed"); // nothing picked
    });

    it("says where the template in use stands: a built-in kept current, a custom one left alone, a pick not saved yet", async () => {
      await open(routes(builtIn));
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
      choose("#tplName", "Bare bones");
      expect($("#tplStatus").textContent).toBe("Not saved yet. Signed is in use.");
      await open();
      expect($("#tplStatus").textContent).toBe("In use. Kestrel releases don’t change it.");
      choose("#tplName", "Plain");
      expect($("#tplStatus").textContent).toBe("Not saved yet. Custom is in use.");
    });

    it("picking a name shows that template in the sample as an unsaved change", async () => {
      await open(routes(builtIn));
      const doc = loadSample();
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      choose("#tplName", "Plain");
      expect(document.querySelector(".menu")).toBeNull();
      expect($("#tplNameLbl").textContent).toBe("Plain");
      expect(doc.querySelector("table.signoff")).toBeNull();
      expect(doc.querySelector("td.email .footer")).not.toBeNull();
      expect(barShown()).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Save & send test");
      expect(puts()).toEqual([]); // nothing is saved by picking
    });

    it("Save puts the picked name in use, by name, and the page reads as saved", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      choose("#tplName", "Plain");
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect(barShown()).toBe(false);
      expect($("#tplNameLbl").textContent).toBe("Plain");
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect($("#toasts").textContent).toMatch(/Template saved/);
      expect(appState.appConfig?.settings.email_template_name).toBe("plain");
      expect(appState.appConfig?.settings.email_template).toBe(PLAIN);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Signed", "Plain · in use", "Bare bones"]);
      expect(fake.unhandled).toEqual([]);
    });

    it("picking a built-in over a custom template keeps the custom one in the menu after the save", async () => {
      await open(routes(custom, [putFor(custom)]));
      choose("#tplName", "Signed");
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template_name: "signed" }]);
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Custom", "Signed · in use", "Plain", "Bare bones"]);
    });

    it("Discard returns to the template in use, in the name, the status, and the sample", async () => {
      await open(routes(builtIn));
      const doc = loadSample();
      choose("#tplName", "Plain");
      expect(doc.querySelector("table.signoff")).toBeNull();
      $("#savebarDiscard").click();
      expect($("#tplNameLbl").textContent).toBe("Signed");
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
      expect(doc.querySelector("table.signoff")).not.toBeNull();
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      expect(puts()).toEqual([]);
    });

    it("picking the name in use again is no change", async () => {
      await open(routes(builtIn));
      choose("#tplName", "Plain");
      choose("#tplName", "Signed · in use");
      expect(barShown()).toBe(false);
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
    });

    it("asks before a picked template is applied to scheduled emails, and keeps the pick when the publisher backs out", async () => {
      const sends = scheduled();
      const inUse = { in_use: { sends, retry_after: null, identity_fields: [] } };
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
      choose("#tplName", "Plain");
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      $("#rmCancel").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template_name: "plain" }]);
      expect($("#tplNameLbl").textContent).toBe("Plain");
      expect($("#tplStatus").textContent).toBe("Not saved yet. Signed is in use.");
      expect(barShown()).toBe(true);
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      $("#rmGo").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()[2]).toEqual({ email_template_name: "plain", remake: ["x1"] });
      expect($("#toasts").textContent).toMatch(/Template saved and applied to 1 scheduled email/);
      expect($("#tplStatus").textContent).toBe("In use. Kept current by Kestrel.");
    });

    it("save & send test with a pick: saves the name first, then posts the test", async () => {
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
      choose("#tplName", "Plain");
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

  describe("Edit template", () => {
    it("opens the editor directly on a built-in while there is no custom template to replace", async () => {
      await open(routes(builtIn));
      $("#tplEdit").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(SIGNED);
      expect($("#tplEditTitle").textContent).toBe("Signed");
      expect($("#tplEditSub").textContent).toBe(
        "A built-in template, kept current by Kestrel. Saving a change makes it your custom template.",
      );
      expect($("#tplBack").textContent).toBe("← Template");
      expect(document.querySelector("#tplName")).toBeNull(); // in place of the page
      expect(document.querySelector("#tplEdit")).toBeNull();
      expect(barShown()).toBe(false);
    });

    it("opens the editor directly on the custom template in use", async () => {
      await openEditor();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
      expect($("#tplEditTitle").textContent).toBe("Custom template");
      expect($("#tplEditSub").textContent).toBe("Your own HTML. Kestrel releases don’t change it.");
    });

    it("opens on the picked template, not only the one in use", async () => {
      await open(routes(builtIn));
      choose("#tplName", "Plain");
      $("#tplEdit").click();
      expect(editor().value).toBe(PLAIN);
      expect($("#tplEditTitle").textContent).toBe("Plain");
    });

    it("says first that editing a built-in would replace the custom template, and Cancel stays on the sample", async () => {
      await open(routes(keptCustom));
      $("#tplEdit").click();
      expect(modalTitle()).toBe("Replace your custom template?");
      expect($(".modal .hint").textContent).toBe(
        "Editing the built-in “Signed” template and saving replaces the custom template you have.",
      );
      expect($("#trGo").textContent).toBe("Edit Signed");
      expect(editorOpen()).toBe(false);
      $("#trCancel").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editorOpen()).toBe(false);
      expect($("#tplNameLbl").textContent).toBe("Signed");
      expect(document.querySelector("#tplEdit")).not.toBeNull();
    });

    it("goes on to the editor on the built-in once the publisher says so, the replacement said under its title", async () => {
      await open(routes(keptCustom));
      $("#tplEdit").click();
      $("#trGo").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(SIGNED);
      expect($("#tplEditTitle").textContent).toBe("Signed");
      expect($("#tplEditSub").textContent).toBe(
        "A built-in template, kept current by Kestrel. Saving a change makes it your custom template, replacing the one you have.",
      );
      expect(puts()).toEqual([]);
    });

    it("asks the same of a built-in picked over the custom template in use, and nothing of the custom one", async () => {
      await open();
      choose("#tplName", "Plain");
      $("#tplEdit").click();
      expect(modalTitle()).toBe("Replace your custom template?");
      expect($("#trGo").textContent).toBe("Edit Plain");
      $("#trCancel").click();
      choose("#tplName", "Custom · in use");
      $("#tplEdit").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(TEMPLATE);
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
      expect($(".tpl-split .set-preview-lbl").textContent).toBe("Sample email");
      expect($("#tplHl code").textContent).toContain("{{ .Post.Body }}");
      expect($$("#tplHl .cx-var")).toHaveLength(2); // the two tokens, highlighted
      expect($("#tplGutter").textContent).toBe("1\n2\n");
      expect($("#reqBody").className).toBe("set-req-pill ok");
      expect($("#reqUnsub").className).toBe("set-req-pill ok");
      expect($("#tplMsgs").hidden).toBe(true);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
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

    it("saving an edit to a built-in makes it the custom template, and the editor says so", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      $("#tplEdit").click();
      expect($("#tplEditTitle").textContent).toBe("Signed");
      const edited = `${SIGNED}<!-- mine -->`;
      typeInto(editor(), edited);
      expect($("#tplEditTitle").textContent).toBe("Signed"); // a built-in until it is saved
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template: edited }]);
      expect($("#tplEditTitle").textContent).toBe("Custom template");
      expect($("#tplEditSub").textContent).toBe("Your own HTML. Kestrel releases don’t change it.");
      expect(editor().value).toBe(edited);
      expect(barShown()).toBe(false);
      expect(appState.appConfig?.settings.email_template_name).toBe("custom");
      expect(appState.appConfig?.settings.email_template_custom).toBe(edited);
      expect(fake.unhandled).toEqual([]);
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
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

    it("drops the last save's warnings once the text is discarded back or started over", async () => {
      await openEditor(
        routes(custom, [
          {
            method: "PUT",
            path: "/api/settings",
            reply: (req) =>
              stored(custom(), req.json(), ["No {{ .Email.ViewInBrowserURL }} link."]),
          },
        ]),
      );
      typeInto(editor(), `${TEMPLATE} `);
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect($("#tplMsgs").hidden).toBe(false);
      choose("#tplExamplesBtn", "Plain");
      expect($("#tplMsgs").hidden).toBe(true);
      expect($("#tplMsgs").textContent).toBe("");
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(bar().classList.contains("is-error")).toBe(true);
      expect($(".savebar-msg").textContent).toMatch(/no unsubscribe link/);
      expect(editor().value).toBe("<div>{{ .Post.Body }}</div>");
      expect($("#tplEditTitle").textContent).toBe("Custom template");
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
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
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull(); // nothing to acknowledge
      expect(bar().classList.contains("is-error")).toBe(true);
      expect($(".savebar-msg").textContent).toMatch(/sends in 3 minutes/);
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
    });

    it("Start over from lists the built-ins and loads one as an unsaved change, which Discard undoes", async () => {
      await openEditor();
      const doc = loadSample();
      const btn = $("#tplExamplesBtn");
      expect(btn.textContent).toBe("Start over from");
      expect(btn.getAttribute("aria-haspopup")).toBe("menu");
      btn.click();
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      // Nothing here is "in use": these are texts to start from, not the template to use.
      expect(menuLabels()).toEqual(["Signed", "Plain", "Bare bones"]);
      $(".menu-overlay").click(); // an outside click
      expect(document.querySelector(".menu")).toBeNull();
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect(editor().value).toBe(TEMPLATE);
      choose("#tplExamplesBtn", "Plain");
      expect(document.querySelector(".menu")).toBeNull();
      expect(editor().value).toBe(PLAIN);
      expect(doc.querySelector("td.email .footer")).not.toBeNull();
      expect($("#tplEditTitle").textContent).toBe("Custom template"); // still what is saved
      expect(barShown()).toBe(true);
      expect(puts()).toEqual([]);
      $("#savebarDiscard").click();
      expect(editor().value).toBe(TEMPLATE);
      expect(doc.querySelector("td.email")).toBeNull();
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(barShown()).toBe(false);
    });

    it("saves a template started over from a built-in as the custom template, as text", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      choose("#tplExamplesBtn", "Bare bones");
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template: builtInTemplateHtml("bare") }]);
      expect($("#tplEditTitle").textContent).toBe("Custom template");
    });

    it("copies the whole template and says so on the button, not in a toast", async () => {
      const writeText = stubClipboard();
      await openEditor();
      $("#tplCopyAll").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(writeText).toHaveBeenCalledWith(TEMPLATE);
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

    it("remembers the line-number toggle per browser", async () => {
      await openEditor();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(false);
      $("#tplLineNums").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
      expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
      expect(localStorage.getItem("kestrel.tpl.lineNums")).toBe("1");
      await mount(renderTemplate);
      await vi.advanceTimersByTimeAsync(0);
      $("#tplEdit").click();
      expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
    });
  });

  describe("back to the sample", () => {
    it("returns directly when nothing is unsaved", async () => {
      await openEditor();
      $("#tplBack").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editorOpen()).toBe(false);
      expect($("#tplNameLbl").textContent).toBe("Custom");
      expect($("#tplStatus").textContent).toBe("In use. Kestrel releases don’t change it.");
      expect(barShown()).toBe(false);
    });

    it("asks before leaving unsaved text, and Keep editing stays with it", async () => {
      await openEditor();
      typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
      $("#tplBack").click();
      expect(modalTitle()).toBe("Leave without saving?");
      expect($$(".modal .actions button").map((b) => b.textContent)).toEqual([
        "Discard changes",
        "Keep editing",
        "Save changes",
      ]);
      $("#tlKeep").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
      expect(barShown()).toBe(true);
    });

    it("Discard changes returns to the sample showing the saved template, with nothing written", async () => {
      await openEditor();
      typeInto(editor(), '<html><body><p class="typed">{{ .Post.Body }}</p></body></html>');
      $("#tplBack").click();
      $("#tlDiscard").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect(editorOpen()).toBe(false);
      expect($("#tplNameLbl").textContent).toBe("Custom");
      expect($("#tplStatus").textContent).toBe("In use. Kestrel releases don’t change it.");
      expect(barShown()).toBe(false);
      expect($("#tplTestLbl").textContent).toBe("Send test email");
      const doc = loadSample();
      expect(doc.querySelector(".email.mine")).not.toBeNull();
      expect(doc.querySelector("p.typed")).toBeNull();
      expect(puts()).toEqual([]);
      // The editor opens on the saved text again, not on what was discarded.
      $("#tplEdit").click();
      expect(editor().value).toBe(TEMPLATE);
    });

    it("Save changes saves the text and then returns to the sample of it", async () => {
      await openEditor(routes(custom, [putFor(custom)]));
      const edited = TEMPLATE.replace("email mine", "email saved");
      typeInto(editor(), edited);
      $("#tplBack").click();
      $("#tlSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toEqual([{ email_template: edited }]);
      expect(document.querySelector(".modal")).toBeNull();
      expect(editorOpen()).toBe(false);
      expect($("#tplNameLbl").textContent).toBe("Custom");
      expect(barShown()).toBe(false);
      expect(loadSample().querySelector(".email.saved")).not.toBeNull();
    });

    it("stays in the editor when that save is refused, the bar saying why", async () => {
      await openEditor(
        routes(custom, [
          refusedPut(
            { error: "bad_request", message: "The template has no unsubscribe link." },
            400,
          ),
        ]),
      );
      typeInto(editor(), "<div>{{ .Post.Body }}</div>");
      $("#tplBack").click();
      $("#tlSave").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector(".modal")).toBeNull();
      expect(editor().value).toBe("<div>{{ .Post.Body }}</div>");
      expect(bar().classList.contains("is-error")).toBe(true);
      expect($(".savebar-msg").textContent).toMatch(/no unsubscribe link/);
    });

    it("comes back to a built-in's edit saved as Custom, in use and first in the menu", async () => {
      await open(routes(builtIn, [putFor(builtIn)]));
      $("#tplEdit").click();
      typeInto(editor(), `${SIGNED}<!-- mine -->`);
      $("#savebarSave").click();
      await vi.advanceTimersByTimeAsync(0);
      $("#tplBack").click();
      expect(document.querySelector(".modal")).toBeNull();
      expect($("#tplNameLbl").textContent).toBe("Custom");
      $("#tplName").click();
      expect(menuLabels()).toEqual(["Custom · in use", "Signed", "Plain", "Bare bones"]);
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
      // The editor is the same page: the chip and the lede stay over it.
      $("#tplEdit").click();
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
    it("proofs both inbox widths, on the sample and beside the editor: the frame fills its pane, and narrows only for Phone", async () => {
      await open();
      const pressed = () => $$(".wtog-btn").map((b) => b.getAttribute("aria-pressed"));
      const proof = () => {
        const frame = $<HTMLIFrameElement>("#tplPreview");
        // The names the Reader pages toggle gives the same choice.
        expect($$(".wtog-btn").map((b) => b.textContent?.trim())).toEqual(["Desktop", "Phone"]);
        // Named without the words too, since a tablet's width shows only the icons (DESIGN §11).
        expect($$(".wtog-btn").map((b) => b.getAttribute("aria-label"))).toEqual([
          "Desktop",
          "Phone",
        ]);
        expect(pressed()).toEqual(["true", "false"]);
        expect(frame.classList.contains("phone")).toBe(false);
        $(".wtog-btn[data-width='phone']").click();
        expect(frame.classList.contains("phone")).toBe(true);
        expect(pressed()).toEqual(["false", "true"]);
        $(".wtog-btn[data-width='desktop']").click();
        expect(frame.classList.contains("phone")).toBe(false);
        expect(pressed()).toEqual(["true", "false"]);
      };
      proof();
      $("#tplEdit").click();
      proof();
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

    it("watches only the frame on the page: opening the editor and coming back each end the last one's", async () => {
      const observers = stubResizeObserver();
      await open();
      loadSample();
      $("#tplEdit").click();
      const editing = loadSample().body;
      expect(observers.watching()).toEqual([editing]);
      $("#tplBack").click();
      const browsing = loadSample().body;
      expect(browsing).not.toBe(editing);
      expect(observers.watching()).toEqual([browsing]);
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
