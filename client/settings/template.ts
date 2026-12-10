// The email template page: the sample email with the template picked by name, and the
// template editor behind Edit template.

import { emailLogoHtml } from "../../shared/email_logo";
import {
  type BuiltInTemplate,
  CUSTOM_TEMPLATE_LABEL,
  type EmailTemplateName,
  templateLabel,
} from "../../shared/email_templates";
import {
  ADDRESS_NOT_PRINTED,
  type SettingsPatchBody,
  type SettingsResponse,
  type SettingsSavedResponse,
  type TemplateTestResponse,
} from "../../shared/settings";
import { api, describeError } from "../api";
import { notConnectedTestLine, providerNotConnected, withNoProviderNote } from "../deployment";
import { mount, onAbort, setTitle, type ViewHandle } from "../lifecycle";
import { appState } from "../state";
import { copyFace, copyWith } from "../ui/copy";
import { $, $$ } from "../ui/dom";
import { EMAIL_FRAME_SANDBOX, openLinksInNewTab } from "../ui/email_frame";
import { invalidAddressesMessage, notSentMessage, parseAddresses } from "../ui/format";
import { highlightTemplate } from "../ui/highlight";
import { escapeHtml, type Html, html, parseHtmlDocument, setHtml, unsafeHtml } from "../ui/html";
import { icon } from "../ui/icons";
import { savebar } from "../ui/savebar";
import { busy, modal, openMenu, renderError, toast } from "../ui/widgets";
import { addressDocsLink } from "./identity";
import {
  expireRemakeWait,
  inUseChip,
  REMAKE_TEMPLATE,
  remakeWaitHtml,
  savedToast,
  withRemakeConfirm,
} from "./remake";
import { guardUnsaved } from "./unsaved";

const message = describeError;

// The one template every post is sent as: a whole HTML document, authored with
// logic-less {{ }} placeholders over a fixed variable context. Logic-less means a
// token is only ever swapped for its value — nothing executes — which is why this
// is a template editor, not a WYSIWYG. Edits commit through the shared save bar. A
// send renders the saved template through the single render path (SPEC §5, I5) and
// freezes the result at schedule (I3); the sample here only fills the placeholders
// with sample values in the browser, so it shows the layout, and a test email is the
// real render.

interface TemplateVar {
  token: string;
  desc: string;
}
interface TemplateVarGroup {
  group: string;
  vars: TemplateVar[];
}
// The variables a template can drop in, grouped for the reference panel.
const EMAIL_TEMPLATE_VARS: TemplateVarGroup[] = [
  {
    group: "Post",
    vars: [
      {
        token: "{{ .Post.Body }}",
        desc: "Your post’s Markdown, rendered to HTML.",
      },
      { token: "{{ .Post.Subject }}", desc: "The post’s subject line." },
      { token: "{{ .Post.Permalink }}", desc: "The address of the post’s web version." },
    ],
  },
  {
    group: "Publication",
    vars: [
      { token: "{{ .Publication.Name }}", desc: "Publication name (from Identity, above)." },
      { token: "{{ .Publication.Tagline }}", desc: "Your tagline." },
      {
        token: "{{ .Publication.Logo }}",
        desc: "Your logo as an image, or nothing when no logo is set.",
      },
      { token: "{{ .Publication.LogoURL }}", desc: "Absolute URL of your logo, or empty." },
      {
        token: "{{ .Publication.Address }}",
        desc: "Your mailing address, if you’ve added one in Settings; empty otherwise. Keep it in the footer if you send promotional email.",
      },
      {
        token: "{{ .Publication.BaseURL }}",
        desc: "Your publication’s address: its home page, where readers find every post.",
      },
    ],
  },
  {
    group: "Email",
    vars: [
      { token: "{{ .Email.SentTo }}", desc: "The recipient’s address (filled per send)." },
      { token: "{{ .Email.UnsubscribeURL }}", desc: "Their unsubscribe link." },
      {
        token: "{{ .Email.ViewInBrowserURL }}",
        desc: "The same address as {{ .Post.Permalink }}, under its earlier name.",
      },
    ],
  },
  {
    group: "Email only",
    vars: [
      {
        token: "{{ if .IsEmail }} … {{ end }}",
        desc: "Reports whether this is the email or the web version. Put your unsubscribe link and address inside; the web version leaves them out.",
      },
    ],
  },
];

// Sample post body for the preview — representative prose inside a called-out slot,
// so it's unmistakable where a real post's rendered Markdown lands. Its typography
// comes from the template's own rules (the callout frame + label are a
// preview device, not part of the email). In a real send {{ .Post.Body }} is the
// rendered Markdown.
const EMAIL_TEMPLATE_SAMPLE_BODY =
  '<div style="position:relative;border:1px dashed #93a7e6;border-radius:8px;padding:20px 14px 8px;margin:0 0 6px">' +
  "<span style=\"position:absolute;top:-8px;left:10px;font:650 10px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;letter-spacing:.04em;text-transform:uppercase;color:#3355cc;background:#fff;padding:0 6px\">Your post’s Markdown renders here</span>" +
  '<h2 style="margin:0 0 10px">Lorem ipsum,</h2>' +
  '<p style="margin:0">Dolor sit amet, consectetur adipiscing elit. Proin sed ex ipsum. Suspendisse vulputate nisi et odio dapibus, quis pellentesque felis sollicitudin. Proin vel cursus enim. Phasellus sollicitudin malesuada elementum. Suspendisse euismod eros turpis, ut mollis est imperdiet ut. Sed luctus accumsan erat, at eleifend purus eleifend quis.</p>' +
  '<blockquote><p style="margin:0">Quisque vitae nibh at lorem pulvinar tincidunt, ut fringilla magna.</p></blockquote>' +
  "</div>";

// Fill logic-less {{ token }} placeholders from a flat context. {{ .Post.Body }} (the
// rendered Markdown) and {{ .Publication.Logo }} (built with its own escaping) are raw
// HTML; every other value is escaped, so a stray < or "
// in a name can't break the surrounding markup. An unknown token renders empty, and the
// region tags ({{ if .IsEmail }}, {{ end }}) render nothing: the sample is the email, which
// carries the region's content. A string
// builder by nature: the template is the publisher's own HTML, filled in and vouched for
// at the preview's boundary (mountSampleEmailPreview).
const RAW_TOKENS = new Set([".Post.Body", ".Publication.Logo"]);
function fillEmailTemplate(template: string, ctx: Record<string, string>): string {
  const unmarked = String(template).replace(/\{\{\s*(?:if\b[^}]*|end)\s*\}\}/g, "");
  return unmarked.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) =>
    RAW_TOKENS.has(key) ? ctx[key] || "" : escapeHtml(ctx[key] ?? ""),
  );
}

/** The identity a sample preview binds: the live or loaded publication fields. */
export interface TemplateIdentity {
  name: string;
  tagline: string;
  logoUrl: string;
  address: string;
}

// Sample values the template preview binds — mirrors the render path's context, with
// .Email.* standing in for per-recipient values. The logo is the real one or none, never
// a stand-in: the preview shows the sign-off the email will carry.
function templateSampleCtx(id: TemplateIdentity): Record<string, string> {
  const name = id.name || "Your publication";
  return {
    ".Post.Body": EMAIL_TEMPLATE_SAMPLE_BODY,
    ".Post.Subject": "How your posts will look",
    ".Post.Permalink": "#view-in-browser",
    ".Publication.Name": name,
    ".Publication.Tagline": id.tagline || "Your tagline",
    ".Publication.LogoURL": id.logoUrl,
    ".Publication.Logo": emailLogoHtml(id.logoUrl, name),
    ".Publication.Address": id.address,
    ".Publication.BaseURL": "#home",
    ".Email.SentTo": "you@example.com",
    ".Email.UnsubscribeURL": "#unsubscribe",
    ".Email.ViewInBrowserURL": "#view-in-browser",
  };
}

/** A template filled with the preview's sample values: what the sample email shows. */
export function sampleEmailHtml(template: string, id: TemplateIdentity): string {
  return fillEmailTemplate(template, templateSampleCtx(id));
}

// The frame's first document. A template is the whole email, so each repaint puts the
// template's own document in its place; this one only gives the frame a document to hold it.
const SAMPLE_FRAME_DOC = "<!doctype html><html><head></head><body></body></html>";

/** `to`'s attributes made the same as `from`'s. */
function copyAttributes(from: Element, to: Element): void {
  for (const name of to.getAttributeNames()) {
    to.removeAttribute(name);
  }
  for (const name of from.getAttributeNames()) {
    to.setAttribute(name, from.getAttribute(name) ?? "");
  }
}

/** A mounted sample-email preview; call `repaint` after the template or identity changes. */
export interface SampleEmailPreview {
  repaint(): void;
}

/**
 * Mount a sample-email preview into an <iframe>, kept sized to its content. getTemplate()
 * returns the current template HTML, a whole document, which the frame shows as a browser
 * would open it; getIdentity() the live identity. Shared by the
 * Template page (live editor preview) and Settings (a read-only one). The frame takes the
 * Preview tab's sandbox: the template is HTML Claude may write too (`PUT /api/settings`),
 * and markup set into a same-origin frame runs an inline handler (`onerror`) though it
 * leaves a `<script>` inert, so without the sandbox a template could act as the
 * publisher (SPEC §5). The signal is the mount's: nothing here outlives the view.
 */
export function mountSampleEmailPreview(
  iframe: HTMLIFrameElement,
  getTemplate: () => string,
  getIdentity: () => TemplateIdentity,
  signal: AbortSignal,
): SampleEmailPreview {
  // Before the srcdoc below: a sandbox applies from the frame's next navigation.
  iframe.setAttribute("sandbox", EMAIL_FRAME_SANDBOX);
  let ready = false;
  // Left observing, it holds the removed frame's document and raises a ResizeObserver
  // loop error on the window every frame until it happens to be collected.
  let watch: ResizeObserver | null = null;
  onAbort(signal, () => watch?.disconnect());
  const size = () => {
    try {
      // Measure the BODY, which is content-sized. documentElement.scrollHeight is floored
      // at the iframe's own height, so it can grow but never shrink — which is what left
      // the frame too tall after widening it and clipped the footer after narrowing it.
      // The body's own margins are the template's and sit outside that measure.
      const body = iframe.contentDocument?.body;
      const view = iframe.contentWindow;
      if (body?.scrollHeight && view) {
        const style = view.getComputedStyle(body);
        const margins = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
        iframe.style.height = `${Math.max(200, Math.ceil(body.scrollHeight + margins))}px`;
      }
    } catch {}
  };
  const repaint = () => {
    const doc = iframe.contentDocument;
    if (!ready || !doc?.body) {
      return;
    }
    // The template's document, parsed as a browser parses it, moved into the frame's own
    // (not srcdoc per keystroke): flicker-free, and the <html> and <body> keep the
    // attributes the template gave them. A <script> stays inert and the frame's sandbox
    // stops an inline handler. The publisher's own template, filled with sample values, in
    // its own frame.
    const parsed = parseHtmlDocument(unsafeHtml(sampleEmailHtml(getTemplate(), getIdentity())));
    copyAttributes(parsed.documentElement, doc.documentElement);
    copyAttributes(parsed.body, doc.body);
    doc.head.replaceChildren(...Array.from(parsed.head.childNodes, (n) => doc.importNode(n, true)));
    doc.body.replaceChildren(...Array.from(parsed.body.childNodes, (n) => doc.importNode(n, true)));
    openLinksInNewTab(doc);
    size();
  };
  iframe.addEventListener("load", () => {
    if (signal.aborted) {
      return;
    }
    ready = true;
    repaint();
    // Keep the frame fitted to its content through every change: an edit, the width
    // toggle's animated reflow, or a logo/font finishing loading. The body is
    // content-sized and size() only touches the outer iframe, so this can't loop.
    try {
      const doc = iframe.contentDocument;
      if (doc?.body && typeof ResizeObserver !== "undefined") {
        watch?.disconnect();
        watch = new ResizeObserver(size);
        watch.observe(doc.body);
      }
    } catch {}
  });
  iframe.srcdoc = SAMPLE_FRAME_DOC;
  return { repaint };
}

// The grouped variable reference (a <details> body), shared by both surfaces.
function templateVarsHtml(): Html {
  return html`${EMAIL_TEMPLATE_VARS.map(
    (g) =>
      html`<div class="set-tpl-vargroup"><h4>${g.group}</h4>${g.vars.map(
        (v) =>
          html`<div class="set-tpl-var"><code>${v.token}</code><span class="set-tpl-var-desc">${v.desc}</span></div>`,
      )}</div>`,
  )}`;
}

/** What a save of the template reports: the advisory warnings and the sends it re-made. */
interface TemplateSaved {
  warnings: string[];
  remade: SettingsSavedResponse["remade"];
}

/** The sample's header strip: its label, an optional template picker, the width toggle, and the test button. */
function sampleHtml(picker: Html | null): Html {
  return html`
    <div class="set-preview set-tpl-sample">
      <div class="set-preview-bar">
        <span class="set-preview-titles">
          <span class="set-preview-lbl">Sample email</span>
          ${picker ?? html`<span class="set-preview-dot">Follows the editor as you type, with sample content</span>`}
        </span>
        <span class="set-preview-actions">
          <span class="set-wtog" role="group" aria-label="Preview width">
            <button type="button" class="wtog-btn" data-width="desktop" aria-label="Desktop" aria-pressed="true">${icon("desktop")}<span class="wtog-lbl">Desktop</span></button>
            <button type="button" class="wtog-btn" data-width="phone" aria-label="Phone" aria-pressed="false">${icon("phone")}<span class="wtog-lbl">Phone</span></button>
          </span>
          <button type="button" class="secondary" id="tplTest">${icon("send")}<span id="tplTestLbl">Send test email</span></button>
        </span>
      </div>
      <div class="set-email-stage" id="tplStage">
        <iframe class="set-email-frame" id="tplPreview" title="Sample email preview" scrolling="no"></iframe>
      </div>
    </div>`;
}

/**
 * The Email template page (top-level "Template" nav item). The page is the sample email:
 * the template's name on it is a menu of the built-in templates and the publisher's custom
 * one, and picking a name shows that template and is an unsaved change, saved or discarded
 * in the shared save bar. Edit template opens the editor beside a live sample in place of
 * the page; saving a change there makes it the custom template (DESIGN §8).
 */
export async function renderTemplate(
  root: HTMLElement,
  signal: AbortSignal,
): Promise<ViewHandle | undefined> {
  setTitle(signal, "Template");
  setHtml(
    root,
    html`<div class="tpl-page"><div class="page-head"><div class="page-head-row"><h1>Email template</h1><span id="tplInUse"></span></div><p class="set-lede set-page-lede">The template is the whole email: an HTML document with a <code>&lt;style&gt;</code> block and <code>{{ variables }}</code> Kestrel fills in. Your post’s Markdown is rendered into <code>{{ .Post.Body }}</code>.<span id="tplWait"></span></p></div><div id="tplBody" class="muted">Loading…</div></div>`,
  );
  const bodyEl = $("#tplBody", root);
  let data: SettingsResponse;
  try {
    data = await api<SettingsResponse>("/api/settings", { signal });
  } catch (e) {
    renderError(bodyEl, message(e), () => mount(renderTemplate));
    return;
  }
  const s = data.settings;
  const p = s.publication;
  const identity: TemplateIdentity = {
    name: p.name || "",
    tagline: p.tagline || "",
    logoUrl: p.logo_url || "",
    address: p.address || "",
  };
  const builtIns: readonly BuiltInTemplate[] = s.email_template_built_ins;
  const defaultRecipients = Array.isArray(s.test_recipients) ? s.test_recipients : [];
  // Standing: whether scheduled posts are using this template (SPEC §9, DESIGN §8).
  setHtml($("#tplInUse"), inUseChip(data.in_use));
  // While one is about to send, the lede says saving has to wait for it (DESIGN §11: not
  // on the chip), until it no longer does.
  setHtml($("#tplWait"), html`${remakeWaitHtml(data.in_use)}`);
  expireRemakeWait(root, data.in_use, signal);

  // What is saved: the template in use and the custom one kept beside the built-ins.
  let saved = { name: s.email_template_name, custom: s.email_template_custom };
  // The page's two states. Browsing, the unsaved change is a picked name; editing, it is
  // the editor's text against what it opened with.
  let editing = false;
  let picked: EmailTemplateName = saved.name;
  let editBaseline = "";
  let editText = "";
  // Warnings from the last save of the editor's text, which stay under it until it changes.
  let warnings: string[] = [];

  const hasCustom = () => saved.custom.trim() !== "";
  const textOf = (name: EmailTemplateName): string =>
    name === "custom" ? saved.custom : (builtIns.find((b) => b.name === name)?.html ?? "");
  const isDirty = () => (editing ? editText !== editBaseline : picked !== saved.name);
  const currentTemplate = () => (editing ? editText : textOf(picked));

  const guard = guardUnsaved(isDirty, signal);
  const bar = savebar.attach({ onSave: onSaveTemplate, onDiscard: discard }, signal);

  // Each paint owns what it mounts (the preview's observer, a menu), ended by the next.
  let scope = new AbortController();
  onAbort(signal, () => scope.abort());
  let preview: SampleEmailPreview = { repaint() {} };
  // What the painted state repaints after a change; set by each paint.
  let refresh = () => {};

  function wireSample() {
    preview = mountSampleEmailPreview(
      $<HTMLIFrameElement>("#tplPreview", bodyEl),
      currentTemplate,
      () => identity,
      scope.signal,
    );
    // Preview width toggle — proof both inbox measures; Desktop is the default. At Desktop the
    // frame fills its pane and the email's own layout caps what's in it; Phone narrows the
    // frame itself to a phone's width.
    const frameEl = $<HTMLIFrameElement>("#tplPreview", bodyEl);
    for (const wb of $$<HTMLButtonElement>(".wtog-btn", bodyEl)) {
      wb.onclick = () => {
        for (const o of $$<HTMLButtonElement>(".wtog-btn", bodyEl)) {
          o.setAttribute("aria-pressed", String(o === wb));
        }
        frameEl.classList.toggle("phone", wb.dataset.width === "phone");
        preview.repaint();
      };
    }
    $<HTMLButtonElement>("#tplTest", bodyEl).onclick = openTestDialog;
  }

  // A test always sends the SAVED template (what will ship, I5). When there is an unsaved
  // change the button says so plainly: it saves first, then sends.
  function paintTestButton() {
    $("#tplTestLbl", bodyEl).textContent = isDirty() ? "Save & send test" : "Send test email";
    $<HTMLButtonElement>("#tplTest", bodyEl).title = isDirty()
      ? "Saves your changes first, then sends: a test always reflects the saved template that will ship."
      : "Sends a sample post through the saved template so you can see it in a real inbox.";
  }

  // --- browsing: the sample email, with the template picked by name ---

  function paintBrowse() {
    scope.abort();
    scope = new AbortController();
    editing = false;
    setHtml(
      bodyEl,
      html`${sampleHtml(
        html`<span class="tpl-pick"><button type="button" class="ghost set-menu-btn tpl-name" id="tplName" aria-haspopup="menu" aria-expanded="false" aria-label="Choose a template"><span id="tplNameLbl"></span><span class="set-menu-caret"></span></button><span class="set-preview-dot" id="tplStatus"></span></span>`,
      )}
      <div class="tpl-under">
        <p class="field-hint">Kestrel uses one template for every post. Your post’s Markdown fills the body, and email clients render differently, so send yourself a test to see it in a real inbox.</p>
        <button type="button" class="secondary" id="tplEdit">${icon("editable")}<span>Edit template</span></button>
      </div>
      <div class="set-note">${icon("info")}<span>Saving a change while posts are scheduled applies it to their emails too, after you confirm, so nothing scheduled goes out on an older look; their content stays as it was. Sent emails are archived exactly as they went out and never change.</span></div>`,
    );
    wireSample();
    const nameBtn = $<HTMLButtonElement>("#tplName", bodyEl);
    refresh = () => {
      $("#tplNameLbl", bodyEl).textContent = templateLabel(picked);
      $("#tplStatus", bodyEl).textContent = statusLine();
      paintTestButton();
      bar.setDirty(isDirty());
    };
    nameBtn.onclick = () =>
      openMenu(
        nameBtn,
        menuNames().map((name) => ({
          label: `${templateLabel(name)}${name === saved.name ? " · in use" : ""}`,
          description:
            name === "custom"
              ? "Your own HTML."
              : (builtIns.find((b) => b.name === name)?.description ?? ""),
          onClick: () => pick(name),
        })),
        scope.signal,
        { align: "start" },
      );
    $<HTMLButtonElement>("#tplEdit", bodyEl).onclick = startEditing;
    preview.repaint();
    refresh();
  }

  /** The names the menu offers: the custom template first once there is one, then the built-ins. */
  function menuNames(): EmailTemplateName[] {
    const names: EmailTemplateName[] = builtIns.map((b) => b.name);
    return hasCustom() ? ["custom", ...names] : names;
  }

  function statusLine(): string {
    if (picked !== saved.name) {
      return `Not saved yet. ${templateLabel(saved.name)} is in use.`;
    }
    return picked === "custom"
      ? "In use. Kestrel releases don’t change it."
      : "In use. Kept current by Kestrel.";
  }

  function pick(name: EmailTemplateName) {
    picked = name;
    preview.repaint();
    refresh();
  }

  // --- editing: the editor beside a live sample, in place of the page ---

  /** Open the editor on the picked template. Saving a change to a built-in makes it the
   *  custom template, so when one exists already the publisher is told first that the save
   *  would replace it; to edit the custom one instead they pick it from the menu. */
  function startEditing() {
    if (picked === "custom" || !hasCustom()) {
      openEditor();
      return;
    }
    const label = templateLabel(picked);
    const m = modal(
      html`<h3>Replace your custom template?</h3><p class="hint">Editing the built-in “${label}” template and saving replaces the custom template you have.</p><div class="actions"><button type="button" id="trCancel">Cancel</button><button type="button" class="primary" id="trGo">Edit ${label}</button></div>`,
      scope.signal,
    );
    $("#trCancel", m.el).onclick = m.close;
    $("#trGo", m.el).onclick = () => {
      m.close();
      openEditor();
    };
  }

  function openEditor() {
    editBaseline = textOf(picked);
    editText = editBaseline;
    warnings = [];
    paintEdit();
  }

  function paintEdit() {
    scope.abort();
    scope = new AbortController();
    editing = true;
    setHtml(
      bodyEl,
      html`
      <div class="tpl-edit-head">
        <button type="button" class="ghost" id="tplBack"><span aria-hidden="true">←</span> Template</button>
        <div class="tpl-edit-titles"><h2 id="tplEditTitle"></h2><p class="field-hint" id="tplEditSub"></p></div>
      </div>
      <div class="tpl-split">
        <div class="set-card tpl-split-code">
          <div class="set-card-pad">
            <div class="set-tpl-block">
              <div class="set-tpl-editor-head">
                <div class="set-tpl-tools">
                  <button type="button" class="ghost set-menu-btn" id="tplExamplesBtn" aria-haspopup="menu" aria-expanded="false"><span>Start over from</span><span class="set-menu-caret"></span></button>
                  <button type="button" class="set-icon-btn" id="tplLineNums" aria-pressed="false" title="Show line numbers" aria-label="Show line numbers">${icon("lines")}</button>
                  <button type="button" class="ghost" id="tplCopyAll" title="Copy the whole template to the clipboard" aria-label="Copy the whole template">${copyFace()}</button>
                </div>
                <div class="set-tpl-required" aria-label="Required variables">
                  <span class="set-req-lbl">Required</span>
                  <span class="set-req-pill" id="reqBody"><span class="dot"></span>{{ .Post.Body }}</span>
                  <span class="set-req-pill" id="reqUnsub"><span class="dot"></span>{{ .Email.UnsubscribeURL }}</span>
                </div>
              </div>
              <div class="set-tpl-editor-wrap" id="tplEditorWrap">
                <div class="set-tpl-stack">
                  <div class="set-tpl-gutter" id="tplGutter" aria-hidden="true">1</div>
                  <div class="set-tpl-code">
                    <pre class="set-tpl-hl" id="tplHl" aria-hidden="true"><code></code></pre>
                    <textarea id="tplEditor" class="set-tpl-editor" spellcheck="false" wrap="off" aria-label="Email template HTML"></textarea>
                  </div>
                </div>
              </div>
              <div class="set-tpl-msgs" id="tplMsgs" hidden></div>
            </div>
          </div>
          <div class="set-note">${icon("info")}<span>This is the whole email, sent as written: Kestrel adds only the hidden preview text. Save and Discard are in the bar at the bottom of the page.</span></div>
        </div>
        ${sampleHtml(null)}
      </div>
      <div class="set-card set-tpl-varcard">
        <div class="set-card-pad">
          <div class="set-tpl-varhead">
            <h3 class="set-tpl-vartitle">Variables</h3>
            <p class="field-hint">Kestrel replaces these variables with real values when you send an email. Type a variable exactly as shown, or it renders as empty.</p>
          </div>
          <div class="set-tpl-vars-body">${templateVarsHtml()}</div>
        </div>
      </div>`,
    );
    wireSample();
    const tplEditor = $<HTMLTextAreaElement>("#tplEditor", bodyEl);
    tplEditor.value = editText;

    // Syntax-highlight overlay: a transparent <textarea> over a highlighted <pre>, plus a
    // line-number gutter. Vanilla, no dependency. None of the three scrolls: the <pre> is as
    // large as the text, the textarea is stretched over it, and the box around them is the one
    // scroller, with the gutter held at its left edge (CSS). A textarea scrolled on its own, with
    // the others following from its scroll event, is a frame or more ahead of them, since the
    // browser moves it off the main thread before the event runs.
    const tplHlCode = $("#tplHl code", bodyEl);
    const tplGutter = $("#tplGutter", bodyEl);
    const paintEditor = () => {
      // Trailing newline so the last line renders and the overlay height matches the textarea.
      setHtml(tplHlCode, html`${highlightTemplate(editText)}\n`);
      let g = "";
      const lines = editText.split("\n").length;
      for (let i = 1; i <= lines; i++) {
        g += `${i}\n`;
      }
      tplGutter.textContent = g;
    };
    // The two blocking-required tokens, predicted live in the toolbar pills: green when
    // present, red when missing — so a rejected save is visible before you press Save.
    const paintReq = () => {
      $("#reqBody", bodyEl).className =
        `set-req-pill ${/\{\{\s*\.Post\.Body\s*\}\}/.test(editText) ? "ok" : "bad"}`;
      $("#reqUnsub", bodyEl).className =
        `set-req-pill ${/\{\{\s*\.Email\.UnsubscribeURL\s*\}\}/.test(editText) ? "ok" : "bad"}`;
    };
    // Advisory warnings for the template that was just saved; blocking errors go to the
    // save bar instead (bar.showError), so the bar owns the blocking state and this owns
    // the post-save advisory state.
    const paintWarnings = () => {
      const el = $("#tplMsgs", bodyEl);
      if (!warnings.length) {
        el.hidden = true;
        setHtml(el, html``);
        return;
      }
      el.hidden = false;
      el.className = "set-tpl-msgs warn";
      // The mailing-address warning is the API's plain text; the editor links the docs after it.
      setHtml(
        el,
        html`${warnings.map((m) => html`<div>${m}${m === ADDRESS_NOT_PRINTED ? html` ${addressDocsLink()}` : null}</div>`)}`,
      );
    };
    refresh = () => {
      // Whatever is saved under the editor's text: the custom template once a save has made
      // it so, the built-in it started from until then.
      const custom = picked === "custom";
      $("#tplEditTitle", bodyEl).textContent = custom
        ? `${CUSTOM_TEMPLATE_LABEL} template`
        : templateLabel(picked);
      $("#tplEditSub", bodyEl).textContent = custom
        ? "Your own HTML. Kestrel releases don’t change it."
        : `A built-in template, kept current by Kestrel. Saving a change makes it your custom template${hasCustom() ? ", replacing the one you have" : ""}.`;
      if (tplEditor.value !== editText) {
        tplEditor.value = editText;
      }
      paintEditor();
      paintReq();
      paintWarnings();
      paintTestButton();
      bar.setDirty(isDirty());
    };
    tplEditor.addEventListener("input", () => {
      editText = tplEditor.value;
      preview.repaint();
      refresh();
    });
    // "Start over from": a compact, secondary menu, since loading a built-in replaces what
    // is in the editor. It is an unsaved change like any other, so Discard undoes it.
    const exBtn = $<HTMLButtonElement>("#tplExamplesBtn", bodyEl);
    exBtn.onclick = () =>
      openMenu(
        exBtn,
        builtIns.map((b) => ({
          label: b.label,
          description: b.description,
          onClick: () => {
            editText = b.html;
            warnings = [];
            preview.repaint();
            refresh();
          },
        })),
        scope.signal,
        { align: "start" },
      );
    // Line numbers: hidden by default; the toolbar toggle shows them and the choice is
    // remembered per browser (a lightweight convenience — safe to lose).
    const editorWrap = $("#tplEditorWrap", bodyEl);
    const lineNumsBtn = $<HTMLButtonElement>("#tplLineNums", bodyEl);
    const setLineNums = (on: boolean) => {
      editorWrap.classList.toggle("show-lines", on);
      lineNumsBtn.setAttribute("aria-pressed", String(on));
    };
    let lineNumsOn = false;
    try {
      lineNumsOn = localStorage.getItem("kestrel.tpl.lineNums") === "1";
    } catch {}
    setLineNums(lineNumsOn);
    lineNumsBtn.onclick = () => {
      lineNumsOn = !lineNumsOn;
      setLineNums(lineNumsOn);
      try {
        localStorage.setItem("kestrel.tpl.lineNums", lineNumsOn ? "1" : "0");
      } catch {}
    };
    // Copy the whole template to the clipboard, said on the button (ui/copy.ts).
    const copyAllBtn = $<HTMLButtonElement>("#tplCopyAll", bodyEl);
    copyAllBtn.onclick = () => copyWith(copyAllBtn, editText);
    $<HTMLButtonElement>("#tplBack", bodyEl).onclick = leaveEditor;
    preview.repaint();
    refresh();
  }

  /** Back to the sample. Unsaved text exists only in the editor, so leaving with some asks
   *  first: the sample page always shows a saved template. */
  function leaveEditor() {
    if (!isDirty()) {
      paintBrowse();
      return;
    }
    const m = modal(
      html`<h3>Leave without saving?</h3><p class="hint">Your changes to the template haven’t been saved. Readers keep getting the saved one.</p><div class="actions"><button type="button" id="tlDiscard">Discard changes</button><button type="button" id="tlKeep">Keep editing</button><button type="button" class="primary" id="tlSave">Save changes</button></div>`,
      scope.signal,
    );
    $("#tlKeep", m.el).onclick = m.close;
    $("#tlDiscard", m.el).onclick = () => {
      m.close();
      editText = editBaseline;
      paintBrowse();
    };
    const save = $<HTMLButtonElement>("#tlSave", m.el);
    save.onclick = () =>
      busy(save, "Saving…", async () => {
        await onSaveTemplate();
        m.close();
        // A refused or declined save leaves the edit, and the bar says why.
        if (!isDirty()) {
          paintBrowse();
        }
      });
  }

  function discard() {
    if (editing) {
      editText = editBaseline;
      warnings = [];
    } else {
      picked = saved.name;
    }
    preview.repaint();
    refresh();
  }

  // Persist the unsaved change, confirming first when the save would apply to scheduled
  // emails (withRemakeConfirm). Returns the warnings and what was re-made, or null when the
  // publisher declined the confirmation (nothing was saved; the page stays dirty). THROWS on
  // a rejected template (no unsubscribe link → 400) or a send about to fire (409
  // remake_too_close), so callers decide what to do. Shared by the save bar's Save and
  // Save-&-send-test.
  // `follow` false for a save the test dialog goes on to send after: a leave asked while it
  // saved is dropped, so the page and its dialog stay for the test (unsaved.ts).
  function saveTemplate(follow = true): Promise<TemplateSaved | null> {
    return guard.saving(writeTemplate, follow);
  }
  async function writeTemplate(): Promise<TemplateSaved | null> {
    // The editor's text becomes the custom template, in use; a picked name is used as it is.
    const change: SettingsPatchBody = editing
      ? { email_template: editText }
      : { email_template_name: picked };
    const wasEditing = editing;
    const r = await withRemakeConfirm(
      (ack) =>
        api<SettingsSavedResponse>("/api/settings", {
          method: "PUT",
          json: ack ? { ...change, remake: ack } : change,
        }),
      REMAKE_TEMPLATE,
      signal,
    );
    if (!r) {
      return null;
    }
    saved = { name: r.settings.email_template_name, custom: r.settings.email_template_custom };
    picked = saved.name;
    const saidWarnings = Array.isArray(r.warnings) ? r.warnings : [];
    if (wasEditing) {
      // Reflect what was actually stored.
      editBaseline = r.settings.email_template;
      editText = editBaseline;
      warnings = saidWarnings;
    }
    // The cached config the sidebar reads: this page's own response, with the saved half.
    appState.appConfig = { ...data, settings: r.settings };
    preview.repaint();
    refresh(); // clean now — slides the bar away
    return { warnings: saidWarnings, remade: r.remade || [] };
  }
  // The shared save bar's Save button (run inside busy() by the controller). Persists,
  // surfaces warnings; a rejected save keeps the bar up and shows why in it.
  async function onSaveTemplate() {
    try {
      const done = await saveTemplate();
      if (!done) {
        return; // declined: the change stays, the bar stays up
      }
      toast(
        savedToast(
          done.warnings.length ? "Template saved with warnings" : "Template saved",
          done.remade,
        ),
      );
    } catch (err) {
      // The bar owns the blocking error (it stays up and says why). No toast — a
      // bottom-center toast would sit on top of the bar and hide the very message.
      bar.showError(message(err));
    }
  }

  // --- send a test of the saved template (edit → test → iterate) ---
  // A test renders a sample post through the SAVED template — what will actually
  // ship (I5). So with an unsaved change we save first (a "Save & send test" flow);
  // a rejected save (e.g. missing unsubscribe) stops the send, honestly. We never
  // render unsaved editor content, which would test something that won't ship.
  function openTestDialog() {
    // While no provider is connected the server would refuse a test, so the dialog leaves
    // out the recipients and keeps only the standing line (DESIGN §4), and says nothing of
    // saving first, since nothing will be sent.
    const notConnected = providerNotConnected();
    const dirty = !notConnected && isDirty();
    const m = modal(
      html`<h3>Send a test email</h3><p class="hint">Delivers a sample post rendered through your <strong>saved</strong> template, so you can see it in a real inbox. One address per line.</p>${notConnectedTestLine()}${
        dirty
          ? html`<p class="hint" style="color:var(--warn-fg)"><strong>Unsaved changes:</strong> sending will save your template first, so the test reflects what will actually ship.</p>`
          : null
      }${notConnected ? null : html`<label for="tplTestTo">Recipients</label><textarea id="tplTestTo" rows="3" placeholder="you@example.com"></textarea><p class="hint" id="tplTestHint" hidden></p>`}<div class="actions"><button type="button" id="ttCancel">Cancel</button><button type="button" class="primary" id="ttGo">${
        dirty ? "Save & send test" : "Send test"
      }</button></div>`,
      signal,
    );
    const go = $<HTMLButtonElement>("#ttGo", m.el);
    $("#ttCancel", m.el).onclick = m.close;
    go.disabled = notConnected;
    if (notConnected) {
      $("#ttCancel", m.el).focus();
      return;
    }
    const to = $<HTMLTextAreaElement>("#tplTestTo", m.el);
    to.focus();
    // Pre-fill from the saved default test recipients (don't clobber typed input).
    if (defaultRecipients.length && !to.value.trim()) {
      to.value = defaultRecipients.join("\n");
      const hint = $("#tplTestHint", m.el);
      hint.textContent = "Pre-filled from your default test recipients (Settings).";
      hint.hidden = false;
    }
    go.onclick = () =>
      busy(go, isDirty() ? "Saving…" : "Sending…", async () => {
        m.clearError();
        const { valid: addrs, invalid } = parseAddresses(to.value);
        const notAddresses = invalidAddressesMessage(invalid);
        if (notAddresses) {
          m.error(notAddresses, to);
          return;
        }
        if (!addrs.length) {
          m.error("Enter at least one email address", to);
          return;
        }
        // Honest unsaved-changes handling: persist first so the test renders what ships.
        // A rejected save shows in the bar and stops the send.
        if (isDirty()) {
          try {
            const done = await saveTemplate(false);
            if (!done) {
              m.close(); // declined the re-make: nothing saved, so nothing to test yet
              return;
            }
          } catch (err) {
            // The save failed, so the test can't send what would ship. The bar shows
            // why (and stays up); closing the dialog returns you to it. No toast — it
            // would overlay the bar and hide the reason.
            bar.showError(message(err));
            m.close();
            return;
          }
        }
        try {
          const r = await api<TemplateTestResponse>("/api/settings/template/test", {
            method: "POST",
            json: { to: addrs },
          });
          if (r.failed.length) {
            // The dialog stays open with only the addresses that didn't get it, so Send again
            // tries those and no one gets a second copy.
            to.value = r.failed.join("\n");
            m.error(notSentMessage(r.sent, r.total, r.not_sent));
            return;
          }
          m.close();
          toast(withNoProviderNote(`Test sent to ${r.sent} address${r.sent === 1 ? "" : "es"}`));
        } catch (e) {
          m.error(message(e));
        }
      });
  }

  paintBrowse();
  // ⌘S is Save changes itself, refusals and the re-make confirmation included.
  return { ...guard.handle, manualSave: bar.save };
}
