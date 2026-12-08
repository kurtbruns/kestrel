// Settings' Ways to subscribe section: the public subscribe page's address and a form to
// paste into the publisher's own site. Both post to the public /subscribe and start the
// double opt-in, never an auto-confirm (I1). At the card's foot, where readers land: the
// publisher's own pages in place of Kestrel's after subscribing and after confirming.

import { inlineStack, SANS_STACK, SERIF_STACK } from "../../shared/fonts";
import type { SettingsSavedResponse, SubscribeSettings } from "../../shared/settings";
import { parseWebAddress, webAddress } from "../../shared/web_address";
import { ApiError, api } from "../api";
import { connectProviderLink } from "../deployment";
import { copyButton, copyFace, wireCopy } from "../ui/copy";
import { $, $$ } from "../ui/dom";
import { escapeHtml, type Html, html, setHtml } from "../ui/html";
import { type IconName, icon } from "../ui/icons";
import { busy, fieldError, toast } from "../ui/widgets";
import { chip, message, type SectionHandle, type SettingsPage, secHead } from "./page";

type EmbedMode = "plain" | "styled";

/** The embed's heading: "Subscribe to <name>", or "Subscribe" with no name (SPEC §9). */
function embedHeading(name: string): string {
  return name ? `Subscribe to ${name}` : "Subscribe";
}

/** The snippet a publisher pastes into their own page. It is text here (shown in a code
 *  block and copied), escaped for the page it will land in. */
export function buildEmbed(mode: EmbedMode, name: string, appOrigin: string): string {
  const heading = escapeHtml(embedHeading(name));
  const action = `${escapeHtml(appOrigin)}/subscribe`;
  if (mode === "styled") {
    // The hosted subscribe page's look, carried inline: the reader pages' serif headline
    // (shared/fonts.ts, so it needs no web font) over their sans body, in the reader
    // pages' ink and muted colors. The headline inherits its color from the host page, and
    // the field's border is a step darker than the reader pages' line so it still shows on
    // a host page of any background. The apostrophe is plain ASCII, so the snippet reads
    // right whatever encoding the host page declares.
    return (
      `<form action="${action}" method="post" style="max-width:460px;font:16px/1.5 ${inlineStack(SANS_STACK)}">\n` +
      `  <div style="font:600 22px/1.2 ${inlineStack(SERIF_STACK)};letter-spacing:-0.01em;margin-bottom:12px">${heading}</div>\n` +
      `  <div style="display:flex;gap:10px;flex-wrap:wrap">\n` +
      `    <input type="email" name="email" required placeholder="you@example.com" aria-label="Email address" style="flex:1 1 220px;padding:11px 13px;border:1px solid #d6d3cc;border-radius:9px;background:#fff;color:#1b1a17;font:inherit">\n` +
      `    <button type="submit" style="padding:11px 20px;border:1px solid #1b1a17;border-radius:9px;background:#1b1a17;color:#fbfbfa;font:inherit;font-size:15px;font-weight:600;cursor:pointer;white-space:nowrap">Subscribe</button>\n` +
      `  </div>\n` +
      `  <p style="margin:12px 0 0;font-size:12.5px;color:#6b6a63">We’ll email you a link to confirm. Unsubscribe anytime.</p>\n` +
      `</form>`
    );
  }
  return (
    `<form action="${action}" method="post">\n` +
    `  <label>\n` +
    `    ${heading}\n` +
    `    <input type="email" name="email" placeholder="you@example.com" required>\n` +
    `  </label>\n` +
    `  <button type="submit">Subscribe</button>\n` +
    `</form>`
  );
}

/** The snippet as it will look on the publisher's site: a mockup, inert. The styled form
 *  wears the hosted page's look; the plain one is laid out as its markup renders, with
 *  the browser's own controls, since bare markup gets the site's styles or none. */
function embedPreview(mode: EmbedMode, name: string): Html {
  const heading = embedHeading(name);
  if (mode === "styled") {
    return html`<form class="set-pf-styled"><span class="l">${heading}</span><div class="rowf"><input type="email" placeholder="you@example.com" disabled><button type="button" class="sub-btn" tabindex="-1">Subscribe</button></div><p class="set-pf-fine">We’ll email you a link to confirm. Unsubscribe anytime.</p></form>`;
  }
  return html`<form class="set-pf-plain"><label>${heading} <input type="email" placeholder="you@example.com" disabled></label> <button type="button" tabindex="-1">Subscribe</button></form>`;
}

function appOriginOf(page: SettingsPage): string {
  return page.data.deployment.app_origin || location.origin;
}

/** The page's line names the publication only when it has a name, since the page then
 *  reads "Subscribe" (SPEC §9). */
function pageLine(name: string): string {
  return name
    ? "A public page with your publication’s name and a sign-up form ready to go."
    : "A public page with a sign-up form ready to go.";
}

/** One way to subscribe, a band of the section's card: its glyph and title, its line,
 *  and any control at the head's right end, then what it offers. The two ways share
 *  this head so they read as parallel options. */
function way(
  glyph: IconName,
  title: string,
  line: Html,
  body: Html,
  control: Html | null = null,
): Html {
  return html`<div class="set-way"><div class="set-way-head"><div class="set-way-name"><h3 class="set-way-title">${icon(glyph)}${title}</h3><p class="set-way-line">${line}</p></div>${control}</div>${body}</div>`;
}

export function subscribeSection(page: SettingsPage): Html {
  const subscribeUrl = `${appOriginOf(page)}/subscribe`;
  return html`
    <section class="set-sec set-sec-subscribe">
      ${secHead("ways-to-subscribe", chip("copyout", "Copy-out"))}
      <p class="set-lede">Two ways for readers to join your list. Either way, a reader is added only once they confirm by email.</p>
      ${
        // Signups are closed while no provider is connected (SPEC §13): the page says so and
        // a form takes no address. The address and the code stay, ready for when they open.
        page.data.deployment.provider === "none"
          ? html`<div class="health amber set-sub-not-connected" role="status"><span class="health-dot">⚠️</span><div><span>No email provider connected, so signups aren’t open yet: the page below says so, and the form takes no address. ${connectProviderLink()} to open signups.</span></div></div>`
          : null
      }
      <div class="set-card">
      ${way(
        "link",
        "Share the page",
        html`<span id="subscribePageLine"></span>`,
        html`<div class="set-way-body set-way-addr"><code class="set-addr">${subscribeUrl}</code>${copyButton(subscribeUrl, "Copy the subscribe page’s address")}<a class="ghost-link" href="${subscribeUrl}" target="_blank" rel="noopener">Open&nbsp;↗</a></div>`,
      )}
      ${way(
        "code",
        "Embed a form",
        html`Put a sign-up form on another site you own.`,
        html`<div class="set-embed">
            <div class="set-embed-preview" id="embedPreview"></div>
            <pre class="set-embed-code"><code id="embedCode"></code></pre>
          </div>
          <div class="set-embed-foot" id="embedCopy"></div>`,
        html`<span class="set-wtog" role="group" aria-label="Snippet style">
            <button type="button" class="wtog-btn" data-embed="styled" aria-pressed="true">Styled</button>
            <button type="button" class="wtog-btn" data-embed="plain" aria-pressed="false">Plain</button>
          </span>`,
      )}
      ${landingRow()}
      </div>
    </section>`;
}

/** The two steps a reader can be sent on from, each with the Kestrel page it replaces. */
const LANDINGS = [
  {
    key: "after_subscribe_url",
    input: "landSubscribe",
    label: "After a reader subscribes",
    example: "https://example.com/check-your-inbox",
    page: "Check your inbox",
  },
  {
    key: "after_confirm_url",
    input: "landConfirm",
    label: "After a reader confirms",
    example: "https://example.com/welcome",
    page: "You’re subscribed",
  },
] as const satisfies readonly { key: keyof SubscribeSettings; [k: string]: string }[];

/** Where readers land (SPEC §7): a row at the card's foot that opens on the two addresses.
 *  Closed, its right end says what opening it offers, or where readers go once set. */
function landingRow(): Html {
  return html`<div class="set-land">
        <button type="button" class="set-land-head" id="landToggle" aria-expanded="false" aria-controls="landPanel"><span class="set-land-chev" aria-hidden="true"></span><span>Where readers land</span><span class="set-land-now" id="landNow"></span></button>
        <div class="set-land-panel" id="landPanel" hidden>
          <p class="set-way-line">Send readers to pages on your website after they sign up. This applies to every signup, from the page or an embedded form.</p>
          ${LANDINGS.map(
            (l) =>
              html`<div class="set-field"><label for="${l.input}">${l.label}</label><input id="${l.input}" type="url" inputmode="url" placeholder="${l.example}" maxlength="300" autocomplete="off" spellcheck="false" aria-describedby="${l.input}Hint"><p class="field-hint" id="${l.input}Hint"></p></div>`,
          )}
          <p class="set-way-line" id="landFoot"></p>
          <div class="field-error" id="landError" role="alert" hidden><span class="field-error-ico" aria-hidden="true">!</span><span></span></div>
          <div><button type="button" class="primary" id="landSave" disabled>Save</button></div>
        </div>
      </div>`;
}

/** The sites the saved addresses are on, as the closed row names them: "example.com", or
 *  both when the two steps go to different sites; "" with neither set. */
export function landingSites(saved: SubscribeSettings): string {
  const hosts = LANDINGS.flatMap((l) => {
    const host = webAddress(saved[l.key])?.host;
    return host ? [host] : [];
  });
  return [...new Set(hosts)].join(" and ");
}

/** The landing row: its disclosure, the two fields against what is saved, and a Save of its
 *  own, since the addresses change where readers go the moment they are saved. */
function mountLanding(root: HTMLElement, page: SettingsPage): () => boolean {
  const toggle = $<HTMLButtonElement>("#landToggle", root);
  const panel = $("#landPanel", root);
  const save = $<HTMLButtonElement>("#landSave", root);
  const errorEl = $("#landError", root);
  const inputs = LANDINGS.map((l) => ({ ...l, el: $<HTMLInputElement>(`#${l.input}`, root) }));
  let saved: SubscribeSettings = { ...page.data.settings.subscribe };
  const typed = (): SubscribeSettings => {
    const now: SubscribeSettings = { after_subscribe_url: null, after_confirm_url: null };
    for (const l of inputs) {
      now[l.key] = l.el.value.trim() || null;
    }
    return now;
  };
  const changed = () => {
    const now = typed();
    return LANDINGS.some((l) => now[l.key] !== saved[l.key]);
  };
  const setOpen = (open: boolean) => {
    toggle.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
  };
  const paint = () => {
    const sites = landingSites(saved);
    $("#landNow", root).textContent = sites
      ? `${sites} after signing up`
      : "Make sign-up part of your website";
    const now = typed();
    for (const l of inputs) {
      $(`#${l.input}Hint`, root).textContent = now[l.key]
        ? `In place of Kestrel’s “${l.page}” page.`
        : `Empty, so readers see Kestrel’s “${l.page}” page.`;
    }
    const any = LANDINGS.some((l) => now[l.key]);
    $("#landFoot", root).textContent =
      `${any ? "Leave one empty to keep Kestrel’s page for that step." : "Fill in either one, or both."} Kestrel redirects a reader only when the step succeeds, and adds nothing about them to the address.`;
    save.disabled = !changed();
  };
  const fill = () => {
    for (const l of inputs) {
      l.el.value = saved[l.key] ?? "";
    }
  };
  const fail = (text: string) => {
    $("span:last-child", errorEl).textContent = text;
    errorEl.hidden = false;
  };

  toggle.onclick = () => setOpen(toggle.getAttribute("aria-expanded") !== "true");
  for (const l of inputs) {
    l.el.addEventListener("input", () => {
      errorEl.hidden = true;
      paint();
    });
  }
  save.onclick = () => {
    errorEl.hidden = true;
    const now = typed();
    // The server's own rule, said under the field before anything is sent.
    for (const l of inputs) {
      const value = now[l.key];
      const parsed = value === null ? null : parseWebAddress(value);
      if (parsed && "problem" in parsed) {
        fieldError(l.el, parsed.problem);
        l.el.focus();
        return;
      }
    }
    void busy(save, "Saving…", async () => {
      try {
        const r = await api<SettingsSavedResponse>("/api/settings", {
          method: "PUT",
          json: { subscribe: now },
        });
        saved = { ...r.settings.subscribe };
        // The addresses as stored, so the fields match what a reload would show.
        fill();
        page.applySaved(r.settings);
        toast(landingSites(saved) ? "Saved. Readers now land on your website." : "Saved");
      } catch (err) {
        const at =
          err instanceof ApiError
            ? inputs.find((l) => err.field === `subscribe.${l.key}`)
            : undefined;
        if (at) {
          fieldError(at.el, message(err));
          at.el.focus();
        } else {
          fail(message(err));
        }
      }
    }).then(paint);
  };

  fill();
  // Open once an address is saved, so what readers are sent to is never a click away.
  setOpen(landingSites(saved) !== "");
  paint();
  return changed;
}

/** The embed's one act, copying the snippet, as a Secondary button rather than the quiet
 *  Copy a code block wears, since here copying is what the band is for (DESIGN §7). */
function embedCopy(mode: EmbedMode, code: string): Html {
  const variant = mode === "styled" ? "Styled" : "Plain";
  return html`<button type="button" class="secondary set-embed-copy" data-copy="${code}" data-copy-word="Copy HTML" aria-label="Copy HTML, ${variant} form">${copyFace(false, "Copy HTML")}</button>`;
}

/** The Plain/Styled toggle drives the code, the rendered preview, and the Copy payload;
 *  the name follows the live identity field. */
export function mountSubscribe(root: HTMLElement, page: SettingsPage): SectionHandle {
  const appOrigin = appOriginOf(page);
  const codeEl = $("#embedCode", root);
  const copyEl = $("#embedCopy", root);
  const previewEl = $("#embedPreview", root);
  const lineEl = $("#subscribePageLine", root);
  // Styled first: it pastes in looking like the hosted page anywhere, so the first form a
  // publisher sees is their publication's, and Plain is the choice for one who'll style it.
  let mode: EmbedMode = "styled";
  const name = () => page.state.name;
  const rebuild = () => {
    const code = buildEmbed(mode, name(), appOrigin);
    codeEl.textContent = code;
    setHtml(copyEl, embedCopy(mode, code));
    setHtml(previewEl, embedPreview(mode, name()));
    lineEl.textContent = pageLine(name());
  };
  const modeButtons = $$("[data-embed]", root);
  for (const b of modeButtons) {
    b.onclick = () => {
      mode = b.dataset.embed === "styled" ? "styled" : "plain";
      for (const o of modeButtons) {
        o.setAttribute("aria-pressed", String(o.dataset.embed === mode));
      }
      rebuild();
    };
  }
  wireCopy($(".set-sec-subscribe", root));
  rebuild();
  const landingUnsaved = mountLanding(root, page);
  // The page repaints every section on any change, but the section shows only the name:
  // rebuilt for anything else, its Copy would lose a check it had just shown.
  let shownName = name();
  return {
    // The landing row saves with a button of its own, so a leave still asks about it.
    unsaved: landingUnsaved,
    repaint() {
      if (name() !== shownName) {
        shownName = name();
        rebuild();
      }
    },
  };
}
