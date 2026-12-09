import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANS_STACK } from "../../shared/fonts";
import { ADDRESS_NOT_PRINTED, type SettingsResponse } from "../../shared/settings";
import { appState } from "../state";
import { sendView } from "../test/send_server";
import {
  $,
  $$,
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
  typeInto,
  unmount,
} from "../test/support";
import { timeAt } from "../time_zone";
import { mountSampleEmailPreview, renderTemplate, sampleEmailHtml } from "./template";

const TEMPLATE = `<style>.email{color:#111}</style>\n<div class="email">{{ .Post.Body }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a></div>`;

const response = (over: Partial<Omit<SettingsResponse, "settings">> = {}): SettingsResponse =>
  settingsResponse({
    settings: { test_recipients: ["me@b.c", "you@b.c"], email_template: TEMPLATE },
    ...over,
  });

const bar = () => $("#savebar");
const editor = () => $<HTMLTextAreaElement>("#tplEditor");

describe("the sample email", () => {
  // The footer's address line in a filled template, or undefined when there is none.
  const addressLine = (filled: string) => {
    const doc = new DOMParser().parseFromString(filled, "text/html");
    return doc.querySelector(".footer .address")?.textContent;
  };
  const id = { name: "Birds Weekly", tagline: "", logoUrl: "", address: "" };
  const FOOTED =
    '<div>{{ .Post.Body }}<div class="footer">{{ if .IsEmail }}<a href="{{ .Email.UnsubscribeURL }}">Unsubscribe</a><div class="address">{{ .Publication.Address }}</div>{{ end }}</div></div>';

  it("prints the address once set and nothing while blank", () => {
    // A blank address previews as blank, never as a placeholder the email won't have.
    expect(addressLine(sampleEmailHtml(FOOTED, id))).toBe("");
    expect(addressLine(sampleEmailHtml(FOOTED, { ...id, address: "PO Box 1142" }))).toBe(
      "PO Box 1142",
    );
  });

  it("fills the sample with a post's plain markup, so only the template styles it", () => {
    const doc = new DOMParser().parseFromString(
      sampleEmailHtml("<div>{{ .Post.Body }}</div>", id),
      "text/html",
    );
    const prose = [...doc.querySelectorAll("h2, p, blockquote")];
    expect(prose.map((el) => el.tagName)).toEqual(["H2", "P"]);
    expect(prose.filter((el) => el.hasAttribute("style"))).toEqual([]);
  });

  it("is the email, so an email-only region shows, with no tags left", () => {
    const filled = sampleEmailHtml(FOOTED, id);
    expect(filled).toContain(">Unsubscribe</a>");
    expect(filled).not.toContain("{{");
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

  async function open(routes: FakeRoute[] = [{ path: "/api/settings", reply: () => response() }]) {
    fake = fakeApi(routes);
    await mount(renderTemplate);
    await vi.advanceTimersByTimeAsync(0);
  }

  it("renders the in-use chip, the saved template in the editor with its highlight and gutter, and the required pills", async () => {
    await open();
    expect($("#tplInUse").textContent).toContain("No posts scheduled");
    expect(editor().value).toBe(TEMPLATE);
    expect($("#tplHl code").textContent).toContain("{{ .Post.Body }}");
    expect($$("#tplHl .cx-var")).toHaveLength(2); // the two tokens, highlighted
    expect($("#tplGutter").textContent).toBe("1\n2\n");
    expect($("#reqBody").className).toBe("set-req-pill ok");
    expect($("#reqUnsub").className).toBe("set-req-pill ok");
    expect($("#tplTestLbl").textContent).toBe("Send test email");
    expect($$(".set-tpl-var code").map((c) => c.textContent)).toContain(
      "{{ .Email.UnsubscribeURL }}",
    );
    expect(bar().hidden).toBe(true);
    expect(fake.unhandled).toEqual([]);
  });

  it("an edit raises the save bar, flips the test button, and predicts a missing required variable", async () => {
    await open();
    typeInto(editor(), "<div>{{ .Post.Body }}</div>");
    expect(bar().classList.contains("show")).toBe(true);
    expect($("#reqUnsub").className).toBe("set-req-pill bad");
    expect($("#tplTestLbl").textContent).toBe("Save & send test");
    expect($("#tplGutter").textContent).toBe("1\n");
  });

  it("saves the template, shows the server's warnings, and adopts what was stored", async () => {
    const stored = `${TEMPLATE}\n`;
    await open([
      { path: "/api/settings", reply: () => response() },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () => ({
          settings: { ...response().settings, email_template: stored },
          warnings: ["No {{ .Email.ViewInBrowserURL }} link."],
          remade: [],
        }),
      },
    ]);
    typeInto(editor(), `${TEMPLATE} `);
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    const put = fake.calls.find((c) => c.method === "PUT");
    expect(put?.json()).toEqual({ email_template: `${TEMPLATE} ` });
    expect(editor().value).toBe(stored);
    expect($("#tplMsgs").hidden).toBe(false);
    expect($("#tplMsgs").textContent).toBe("No {{ .Email.ViewInBrowserURL }} link.");
    expect($("#toasts").textContent).toMatch(/Template saved with warnings/);
    expect(bar().classList.contains("show")).toBe(false);
    expect(appState.appConfig?.settings.email_template).toBe(stored);
  });

  const chipText = () => $("#tplSourceChip").textContent;
  const followingSigned = () => {
    const base = response().settings;
    return settingsResponse({
      settings: {
        email_template: base.email_template_built_ins.signed,
        email_template_is_built_in: true,
      },
    });
  };

  it("names the built-in template followed, which Kestrel's releases update, and offers no reset (SPEC §9)", async () => {
    const { signed, plain } = response().settings.email_template_built_ins;
    await open([{ path: "/api/settings", reply: followingSigned }]);
    expect(chipText()).toBe("Built-in · Signed");
    expect($("#tplSourceText").textContent).toBe("Updates with each Kestrel release.");
    expect($("#tplReset").hidden).toBe(true);

    // The line follows the editor's text: an edit is the publisher's own from the first
    // character, and the other built-in template's text is that template.
    typeInto(editor(), `${signed}<p>mine</p>`);
    expect(chipText()).toBe("Custom");
    expect($("#tplSourceText").textContent).toBe(
      "Saving makes this your own template, which Kestrel releases don’t change.",
    );
    expect($("#tplReset").hidden).toBe(false);
    expect($("#tplReset").textContent).toBe("Reset to Signed");
    typeInto(editor(), `${plain}\r\n`);
    expect(chipText()).toBe("Built-in · Plain");
    expect($("#tplReset").hidden).toBe(true);
  });

  it("says a template of the publisher's own stays as it is, and resets to the built-in one last followed through the save bar (SPEC §9)", async () => {
    const plain = response().settings.email_template_built_ins.plain;
    const own = () => settingsResponse({ settings: { email_template_built_in: "plain" } });
    await open([
      { path: "/api/settings", reply: own },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () => ({
          settings: {
            ...own().settings,
            email_template: plain,
            email_template_is_built_in: true,
          },
          warnings: [],
          remade: [],
        }),
      },
    ]);
    expect(chipText()).toBe("Custom");
    expect($("#tplSourceText").textContent).toBe(
      "Your own template. Kestrel releases don’t change it.",
    );
    expect($("#tplReset").hidden).toBe(false);
    expect($("#tplReset").textContent).toBe("Reset to Plain");

    $("#tplReset").click();
    expect(editor().value).toBe(plain);
    expect(bar().classList.contains("show")).toBe(true);
    expect($("#tplReset").hidden).toBe(true);
    expect(chipText()).toBe("Built-in · Plain");

    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.find((c) => c.method === "PUT")?.json()).toEqual({ email_template: plain });
    expect(bar().classList.contains("show")).toBe(false);
    expect(chipText()).toBe("Built-in · Plain");
    expect($("#tplSourceText").textContent).toBe("Updates with each Kestrel release.");
    expect(fake.unhandled).toEqual([]);
  });

  it("discards a reset back to the publisher's own template", async () => {
    await open();
    $("#tplReset").click();
    $("#savebarDiscard").click();
    expect(editor().value).toBe(TEMPLATE);
    expect($("#tplReset").hidden).toBe(false);
    expect(chipText()).toBe("Custom");
  });

  it("marks the built-in template in use in the menu, and none on a template of the publisher's own", async () => {
    const marked = () => {
      $("#tplExamplesBtn").click();
      const d = $$(".menu .menu-item-desc").map((n) => n.textContent ?? "");
      $(".menu-overlay").click();
      return d.map((t) => t.startsWith("In use. "));
    };
    await open([{ path: "/api/settings", reply: followingSigned }]);
    expect(marked()).toEqual([true, false]);
    await open();
    expect(marked()).toEqual([false, false]);
  });

  it("links the mailing-address warning to the docs section, in a new tab, and no other warning", async () => {
    await open([
      { path: "/api/settings", reply: () => response() },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () => ({
          settings: response().settings,
          warnings: ["No {{ .Email.ViewInBrowserURL }} link.", ADDRESS_NOT_PRINTED],
          remade: [],
        }),
      },
    ]);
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

  it("a rejected template keeps the bar up with the reason", async () => {
    await open([
      { path: "/api/settings", reply: () => response() },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () =>
          jsonResponse(
            { error: "bad_request", message: "The template has no unsubscribe link." },
            400,
          ),
      },
    ]);
    typeInto(editor(), "<div>{{ .Post.Body }}</div>");
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(bar().classList.contains("is-error")).toBe(true);
    expect($(".savebar-msg").textContent).toMatch(/no unsubscribe link/);
    expect(editor().value).toBe("<div>{{ .Post.Body }}</div>");
    expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
  });

  it("asks before a save that re-makes scheduled emails and reports what was applied", async () => {
    const sends = [
      sendView(
        sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: 1_800_000_000_000 }),
      ),
    ];
    await open([
      {
        path: "/api/settings",
        reply: () => response({ in_use: { sends, retry_after: null, identity_fields: [] } }),
      },
      {
        method: "PUT",
        path: "/api/settings",
        reply: (req) =>
          (req.json() as { remake?: string[] }).remake
            ? { settings: response().settings, warnings: [], remade: sends }
            : jsonResponse({ error: "remake_required", message: "ack", sends }, 409),
      },
    ]);
    expect($("#tplInUse").textContent).toContain("In use by 1 scheduled post");
    typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    expect($(".modal .hint").textContent).toMatch(
      /This template is used by 1 post that’s already scheduled/,
    );
    $("#rmGo").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.filter((c) => c.method === "PUT")).toHaveLength(2);
    expect($("#toasts").textContent).toMatch(/Template saved and applied to 1 scheduled email/);
  });

  it("says in the lede, not on the in-use chip, when a post about to send lets a save through (DESIGN §11)", async () => {
    const at = Date.now() + 120_000;
    const sends = [
      sendView(sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: at })),
    ];
    await open([
      {
        path: "/api/settings",
        reply: () => response({ in_use: { sends, retry_after: at, identity_fields: [] } }),
      },
    ]);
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
    await open([
      {
        path: "/api/settings",
        reply: () => response({ in_use: { sends, retry_after: at, identity_fields: [] } }),
      },
    ]);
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

  it("keeps the edit and the bar when the publisher backs out of applying it", async () => {
    const sends = [
      sendView(
        sendSummary({ id: "x1", post_id: "p1", subject: "Gulls", fire_at: 1_800_000_000_000 }),
      ),
    ];
    await open([
      {
        path: "/api/settings",
        reply: () => response({ in_use: { sends, retry_after: null, identity_fields: [] } }),
      },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () => jsonResponse({ error: "remake_required", message: "ack", sends }, 409),
      },
    ]);
    typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    $("#rmCancel").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
    expect(bar().classList.contains("show")).toBe(true);
    expect(bar().classList.contains("is-error")).toBe(false); // declined, not refused
    expect($("#toasts").textContent).toBe("");
  });

  it("shows a send about to fire as the bar's blocking error, keeping the edit", async () => {
    await open([
      { path: "/api/settings", reply: () => response() },
      {
        method: "PUT",
        path: "/api/settings",
        reply: () =>
          jsonResponse(
            {
              error: "remake_too_close",
              message: `"Gulls" sends in 3 minutes; try again once it has sent`,
              retry_after: 1,
              sends: [],
            },
            409,
          ),
      },
    ]);
    typeInto(editor(), `${TEMPLATE}<!-- v2 -->`);
    $("#savebarSave").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector(".modal")).toBeNull(); // nothing to acknowledge
    expect(bar().classList.contains("is-error")).toBe(true);
    expect($(".savebar-msg").textContent).toMatch(/sends in 3 minutes/);
    expect(editor().value).toBe(`${TEMPLATE}<!-- v2 -->`);
    expect($("#toasts").textContent).toBe(""); // the bar says it; no toast over it
  });

  it("loads a built-in template from the menu, closes it on an outside click, and discards back to the baseline", async () => {
    await open();
    const btn = $("#tplExamplesBtn");
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect($$(".menu .menu-item-name").map((n) => n.textContent)).toEqual(["Signed", "Plain"]);
    $(".menu-overlay").click(); // an outside click
    expect(document.querySelector(".menu")).toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    btn.click();
    $$<HTMLButtonElement>(".menu-item")[1]?.click();
    expect(document.querySelector(".menu")).toBeNull();
    expect(editor().value).toBe(response().settings.email_template_built_ins.plain);
    expect(bar().classList.contains("show")).toBe(true);
    $("#savebarDiscard").click();
    expect(editor().value).toBe(TEMPLATE);
    expect(bar().classList.contains("show")).toBe(false);
  });

  it("the built-in templates menu is a menu for the keyboard: first item focused, arrows move, Escape returns to the button (DESIGN §11)", async () => {
    await open();
    const btn = $("#tplExamplesBtn");
    expect(btn.getAttribute("aria-haspopup")).toBe("menu");
    btn.focus();
    btn.click();
    const key = (k: string) =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
      );
    const focused = () => document.activeElement?.querySelector(".menu-item-name")?.textContent;
    expect($(".menu").getAttribute("role")).toBe("menu");
    expect($$(".menu [role='menuitem']")).toHaveLength(2);
    expect(focused()).toBe("Signed");
    key("ArrowDown");
    expect(focused()).toBe("Plain");
    key("Home");
    expect(focused()).toBe("Signed");
    key("Escape");
    expect(document.querySelector(".menu")).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(editor().value).toBe(TEMPLATE); // nothing picked, nothing loaded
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

  it("save & send test: saves the edits first, then posts the test to the pre-filled recipients", async () => {
    await open([
      { path: "/api/settings", reply: () => response() },
      {
        method: "PUT",
        path: "/api/settings",
        reply: (req) => ({
          settings: {
            ...response().settings,
            email_template: (req.json() as { email_template: string }).email_template,
          },
          warnings: [],
          remade: [],
        }),
      },
      {
        method: "POST",
        path: "/api/settings/template/test",
        reply: (req) => ({
          sent: 2,
          total: (req.json() as { to: string[] }).to.length,
          failed: [],
        }),
      },
    ]);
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
    expect(fake.calls[2]?.json()).toEqual({ to: ["me@b.c", "you@b.c"] });
    expect($("#toasts").textContent).toMatch(/Test sent to 2 addresses/);
    expect(bar().classList.contains("show")).toBe(false); // saved on the way
    expect(document.querySelector(".modal")).toBeNull();
  });

  it("a test that misses some addresses stays open with only those, naming each and why, so Send again mails no one twice (SPEC §5)", async () => {
    await open([
      { path: "/api/settings", reply: () => response() },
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
    ]);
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

  it("copies the whole template and says so on the button, not in a toast", async () => {
    const writeText = stubClipboard();
    await open();
    $("#tplCopyAll").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledWith(editor().value);
    expect($("#tplCopyAll").getAttribute("aria-label")).toBe("Copied");
    expect($("#toasts").textContent).toBe("");
  });

  it("scrolls the line numbers, the colors, and the text as one box, which an edit leaves where it was", async () => {
    await open();
    // None of the three scrolls on its own: one box around them does, so nothing has to
    // follow the textarea's scroll a frame late.
    const box = $("#tplEditorWrap");
    const stack = $(":scope > .set-tpl-stack", box);
    expect([...stack.children].map((c) => c.className)).toEqual(["set-tpl-gutter", "set-tpl-code"]);
    expect($(".set-tpl-code", stack).contains($("#tplHl"))).toBe(true);
    expect($(".set-tpl-code", stack).contains(editor())).toBe(true);
    box.scrollTop = 40;
    box.scrollLeft = 30;
    typeInto(editor(), `${TEMPLATE}\n<p>more</p>`);
    $("#tplLineNums").click();
    expect([box.scrollTop, box.scrollLeft]).toEqual([40, 30]);
  });

  it("remembers the line-number toggle per browser", async () => {
    await open();
    expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(false);
    $("#tplLineNums").click();
    expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
    expect($("#tplLineNums").getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem("kestrel.tpl.lineNums")).toBe("1");
    await mount(renderTemplate);
    await vi.advanceTimersByTimeAsync(0);
    expect($("#tplEditorWrap").classList.contains("show-lines")).toBe(true);
  });

  it("proofs both inbox widths: the frame fills its pane, and narrows only for Phone", async () => {
    await open();
    const frame = $<HTMLIFrameElement>("#tplPreview");
    const pressed = () => $$(".wtog-btn").map((b) => b.getAttribute("aria-pressed"));
    // The names the Reader pages toggle gives the same choice.
    expect($$(".wtog-btn").map((b) => b.textContent?.trim())).toEqual(["Desktop", "Phone"]);
    // Named without the words too, since a tablet's width shows only the icons (DESIGN §11).
    expect($$(".wtog-btn").map((b) => b.getAttribute("aria-label"))).toEqual(["Desktop", "Phone"]);
    expect(pressed()).toEqual(["true", "false"]);
    expect(frame.classList.contains("phone")).toBe(false);
    $(".wtog-btn[data-width='phone']").click();
    expect(frame.classList.contains("phone")).toBe(true);
    expect(pressed()).toEqual(["false", "true"]);
    $(".wtog-btn[data-width='desktop']").click();
    expect(frame.classList.contains("phone")).toBe(false);
    expect(pressed()).toEqual(["true", "false"]);
  });

  it("stops watching the sample email's frame on leaving the page", async () => {
    const observers = stubResizeObserver();
    await open();
    const frame = $<HTMLIFrameElement>("#tplPreview");
    frame.dispatchEvent(new Event("load"));
    const body = frame.contentDocument?.body;
    expect(body).toBeInstanceOf(HTMLElement);
    expect(observers.watching()).toEqual([body]);
    unmount();
    expect(observers.watching()).toEqual([]);
  });
});

describe("sample email preview", () => {
  const SIGNOFF =
    '<div class="email">{{ .Post.Body }}<table><tr><td class="logo-cell">{{ .Publication.Logo }}</td><td>{{ .Publication.Name }}</td></tr></table></div>';
  const identity = { name: "Birds Weekly", tagline: "", address: "" };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function preview(logoUrl: string, template = SIGNOFF): HTMLElement {
    resetShell();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    mountSampleEmailPreview(
      frame,
      () => template,
      () => ({ ...identity, logoUrl }),
      new AbortController().signal,
    );
    frame.dispatchEvent(new Event("load"));
    const slot = frame.contentDocument?.querySelector<HTMLElement>(".kestrel-email");
    if (!slot) {
      throw new Error("the preview painted nothing");
    }
    return slot;
  }

  it("draws the email's frame, with its side padding at both widths", () => {
    const frame = document.createElement("iframe");
    mountSampleEmailPreview(
      frame,
      () => SIGNOFF,
      () => ({ ...identity, logoUrl: "" }),
      new AbortController().signal,
    );
    // The real email's figures (test/email_narrow_display.spec.ts holds those): 12px outer and
    // 32px inner a side, 44px in all, with the inner brought to 12px on a phone, 24px in all.
    expect(frame.srcdoc).toContain(".kestrel-email-outer{padding:8px 12px 48px}");
    expect(frame.srcdoc).toContain(
      ".kestrel-email{max-width:664px;margin:0 auto;padding:24px 32px 32px;box-sizing:border-box;",
    );
    // The shell's base font and ink, which a template that names none shows in.
    expect(frame.srcdoc).toContain(
      `font:16px/1.6 ${SANS_STACK};color:#18181b;word-break:break-word}`,
    );
    expect(frame.srcdoc).toContain(
      "@media (max-width:560px){.kestrel-email{padding-left:12px;padding-right:12px}}",
    );
  });

  it("keeps the email's margins when a template's own <style> sets the body's padding", () => {
    // As in the email, where these figures are inline on its cells and out of a template's reach.
    const slot = preview("", `<style>body{padding:0}</style>${SIGNOFF}`);
    const view = slot.ownerDocument.defaultView!;
    // The template's rule lands, and takes nothing with it.
    expect(view.getComputedStyle(slot.ownerDocument.body).padding).toBe("0px");
    expect(view.getComputedStyle(slot.parentElement!).padding).toBe("8px 12px 48px");
    expect(view.getComputedStyle(slot).padding).toBe("24px 32px 32px");
  });

  it("shows no logo, and no stand-in, when none is set: the sign-off the email will carry", () => {
    const slot = preview("");
    expect(slot.querySelector("img")).toBeNull();
    expect(slot.querySelector(".logo-cell")?.innerHTML).toBe("");
    expect(slot.textContent).toContain("Birds Weekly");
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
      expect(frame.contentDocument?.querySelector(".kestrel-email")?.innerHTML).toBe("");
    });
  });

  it("opens the template's links in a new tab, so following one never blanks the frame", () => {
    const link = preview("", '<p><a href="https://birds.example/">Visit</a></p>').querySelector(
      "a",
    );
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
