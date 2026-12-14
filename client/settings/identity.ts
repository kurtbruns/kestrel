// Settings' Publication identity section (SPEC §9): the name, tagline, website, and mailing
// address, which commit through the save bar, and the logo, which saves the moment it changes.

import type { InUseView, LogoResponse } from "../../shared/settings";
import { carriesAddressPlaceholder } from "../../shared/template_regions";
import { MAX_WEB_ADDRESS } from "../../shared/web_address";
import { api } from "../api";
import { $ } from "../ui/dom";
import { type Html, html } from "../ui/html";
import { icon } from "../ui/icons";
import { squareImage } from "../ui/square_image";
import { busy, toast } from "../ui/widgets";
import { chip, HIDDEN, message, type SectionHandle, type SettingsPage, secHead } from "./page";
import { remakeIdentity, remakeWaitHtml, savedToast, withRemakeConfirm } from "./remake";

/** The note under the card: where the identity shows up (the sample email shows which
 *  fields, and the name is every email's sender unless one was set at deploy), only while
 *  posts are scheduled that a save reaches them too, and only while one is about to send
 *  that a save has to wait for it (SPEC §9). The confirmation dialog carries the rest, at
 *  the moment it matters, so the standing note stays short. */
function identityNote(inUse: InUseView, nameIsSender: boolean): Html {
  if (!(inUse.identity_fields || []).length && !nameIsSender) {
    return html`Your email template doesn’t show any of these.`;
  }
  const shown = "Shown in every email.";
  const n = inUse.sends.length;
  if (!n) {
    return html`${shown}`;
  }
  const reach = `Saving a change updates ${n} scheduled email${n === 1 ? "" : "s"} too; you’ll confirm first.`;
  return html`${shown} ${reach}${remakeWaitHtml(inUse)}`;
}

/** The docs section that says when a publication needs a mailing address (SPEC §9), on the
 *  docs page for this section of Settings, linked beside each place the address shows. It
 *  opens in a new tab, so a half-edited form stays as it was. */
const ADDRESS_DOCS_HREF = "#/docs/name-your-publication/when-to-provide-a-mailing-address";

export function addressDocsLink(): Html {
  return html`<a class="set-link" href="${ADDRESS_DOCS_HREF}" target="_blank" rel="noopener">When to provide a mailing address <span aria-hidden="true">↗</span><span class="visually-hidden"> (opens in a new tab)</span></a>`;
}

/** The side of the square PNG a logo uploads as: sharp at 3× the largest place it shows
 *  (the reader pages' 64 px), and small for any inbox. */
const LOGO_SIZE = 256;

// The logo tile's background image is set from the DOM (applyLogoUi), not written into
// the markup: a URL has no place inside a style attribute the tag would escape as text.
export function identitySection(page: SettingsPage): Html {
  const { state, fromOverride } = page;
  // The mailing address is optional (SPEC §9): with none saved it is an "Add" row, not an
  // empty field that reads as a missing required value.
  const addressOpen = Boolean(state.address);
  return html`
    <section class="set-sec">
      ${secHead("publication-identity", chip("editable", "Editable"))}
      <div class="set-card">
        <div class="set-id-grid">
          <div class="set-logo-slot">
            <div class="set-logo-tile${state.logoUrl ? " has-img" : ""}" id="logoTile" role="button" tabindex="0" aria-label="Upload logo">
              <span class="set-logo-ph" id="logoPh"${state.logoUrl ? HIDDEN : null}>${icon("upload")}Upload</span>
            </div>
            <input type="file" id="logoInput" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <div class="set-logo-actions">
              <button type="button" id="logoReplace">${state.logoUrl ? "Replace" : "Upload"}</button>
              <button type="button" class="danger-subtle" id="logoRemove"${state.logoUrl ? null : HIDDEN}>Remove</button>
            </div>
            <div class="set-logo-notes">
              <p class="field-hint">Shown as a square. Pick or drop an image at least ${String(LOGO_SIZE)}&nbsp;×&nbsp;${String(LOGO_SIZE)}&nbsp;px; a wider or taller one is cropped to its center square.</p>
              <p class="set-field-warn" id="logoShape" hidden>Your logo isn’t square, so emails show it stretched. Replace it to have it cropped square.</p>
              <div class="field-error" id="logoError" role="alert" hidden><span class="field-error-ico" aria-hidden="true">!</span><span></span></div>
            </div>
          </div>
          <div class="set-id-fields">
            <div class="set-field">
              <label for="setName">Name</label>
              <input id="setName" value="${state.name}" placeholder="Your publication’s name" maxlength="120" autocomplete="off">
              <p class="field-hint">${
                fromOverride
                  ? html`Your emails come from “${fromOverride}”, a name set at deploy, whatever you put here.`
                  : "Also the name your emails come from. Blank sends them with no name."
              }</p>
            </div>
            <div class="set-field">
              <label for="setTagline">Tagline</label>
              <input id="setTagline" value="${state.tagline}" placeholder="A one-line description" maxlength="200" autocomplete="off">
              <p class="field-hint">A short line under the name on your public pages.</p>
            </div>
            <div class="set-field">
              <label for="setWebsite">Website</label>
              <input id="setWebsite" inputmode="url" value="${state.website}" placeholder="https://example.com" maxlength="${String(MAX_WEB_ADDRESS)}" autocomplete="off" spellcheck="false">
              <p class="field-hint">Optional. Your public pages link to it from their top corner, by its address. It isn’t part of your emails.</p>
            </div>
            <div class="set-field set-addr-add" id="addrAdd"${addressOpen ? HIDDEN : null}>
              <button type="button" class="ghost" id="addrAddBtn" aria-describedby="addrAddHint">${icon("plus")}Add a mailing address</button>
              <p class="field-hint" id="addrAddHint">For promotional email, US law (CAN-SPAM) requires a postal address in the footer. A P.O. box works. ${addressDocsLink()}</p>
            </div>
            <div class="set-field" id="addrField"${addressOpen ? null : HIDDEN}>
              <div class="set-field-head">
                <label for="setAddress">Mailing address</label>
                <button type="button" class="danger-subtle set-field-remove" id="addrRemove">Remove</button>
              </div>
              <input id="setAddress" value="${state.address}" placeholder="PO Box 123, City, ST 00000" maxlength="300" autocomplete="off">
              <p class="field-hint">${addressDocsLink()}</p>
              <p class="set-field-warn" id="addrWarn" hidden>Your email template currently doesn’t include this field. If you send promotional email, add it to the template. ${addressDocsLink()}</p>
            </div>
          </div>
        </div>
        <div class="set-note">${icon("info")}<span>${identityNote(page.data.in_use, !fromOverride)}</span></div>
      </div>
    </section>`;
}

export function mountIdentity(
  root: HTMLElement,
  page: SettingsPage,
  signal: AbortSignal,
): SectionHandle {
  const { state } = page;
  const nameEl = $<HTMLInputElement>("#setName", root);
  const taglineEl = $<HTMLInputElement>("#setTagline", root);
  const websiteEl = $<HTMLInputElement>("#setWebsite", root);
  const addressEl = $<HTMLInputElement>("#setAddress", root);

  // --- live fields: the state follows every keystroke, and the page repaints what shows it.
  const onInput = () => {
    state.name = nameEl.value.trim();
    state.tagline = taglineEl.value.trim();
    state.website = websiteEl.value.trim();
    state.address = addressEl.value.trim();
    page.changed();
  };
  nameEl.addEventListener("input", onInput);
  taglineEl.addEventListener("input", onInput);
  websiteEl.addEventListener("input", onInput);
  addressEl.addEventListener("input", onInput);

  // --- the optional address: the Add row or the open field, and the field's warning,
  // shown while an address is set and the template leaves it out.
  let addressOpen = Boolean(state.address);
  const templatePrintsAddress = carriesAddressPlaceholder(page.data.settings.email_template);
  const addrAdd = $("#addrAdd", root);
  const addrField = $("#addrField", root);
  const addrWarn = $("#addrWarn", root);
  const applyAddressUi = () => {
    addrAdd.hidden = addressOpen;
    addrField.hidden = !addressOpen;
    addrWarn.hidden = !(addressOpen && state.address && !templatePrintsAddress);
    // Described by the warning only while it shows: a hidden element named by
    // aria-describedby is still read out.
    if (addrWarn.hidden) {
      addressEl.removeAttribute("aria-describedby");
    } else {
      addressEl.setAttribute("aria-describedby", "addrWarn");
    }
  };
  addressEl.addEventListener("input", applyAddressUi);
  $("#addrAddBtn", root).onclick = () => {
    addressOpen = true;
    applyAddressUi();
    addressEl.focus();
  };
  $("#addrRemove", root).onclick = () => {
    addressEl.value = "";
    addressOpen = false;
    onInput();
    applyAddressUi();
    $("#addrAddBtn", root).focus();
  };

  // --- logo: immediate upload / remove (their own endpoints), updated in place.
  const logoInput = $<HTMLInputElement>("#logoInput", root);
  const logoTile = $("#logoTile", root);
  const logoPh = $("#logoPh", root);
  const logoReplace = $<HTMLButtonElement>("#logoReplace", root);
  const logoRemove = $<HTMLButtonElement>("#logoRemove", root);
  // A logo uploaded before the crop step may not be square, and emails show it stretched
  // to one. Said under the tile until it is replaced; the image is read as any <img> is.
  const logoShape = $("#logoShape", root);
  const checkLogoShape = (url: string) => {
    logoShape.hidden = true;
    if (!url) {
      return;
    }
    const img = new Image();
    img.onload = () => {
      logoShape.hidden = state.logoUrl !== url || img.naturalWidth === img.naturalHeight;
    };
    img.src = url;
  };
  const applyLogoUi = () => {
    const has = !!state.logoUrl;
    checkLogoShape(state.logoUrl);
    logoTile.classList.toggle("has-img", has);
    logoTile.style.backgroundImage = has ? `url('${state.logoUrl}')` : "";
    logoPh.hidden = has;
    logoRemove.hidden = !has;
    logoReplace.textContent = has ? "Replace" : "Upload";
  };
  logoReplace.onclick = () => logoInput.click();
  logoTile.addEventListener("click", () => logoInput.click());
  logoTile.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      logoInput.click();
    }
  });
  // A refused logo change (a scheduled send about to fire) is said beneath the tile,
  // field validation's home (DESIGN §5): the logo has no save bar state of its own.
  const logoError = $("#logoError", root);
  const logoErrorText = $("span:last-of-type", logoError);
  const showLogoError = (msg: string) => {
    logoErrorText.textContent = msg;
    logoError.hidden = !msg;
  };
  // A logo change lands at once: the page adopts it, and every preview that shows the
  // logo repaints rather than waiting for the next identity edit.
  const logoSaved = (r: LogoResponse, done: string) => {
    state.logoUrl = r.settings.publication.logo_url || "";
    page.applySaved(r.settings);
    applyLogoUi();
    page.changed();
    toast(savedToast(done, r.remade));
  };
  // The logo has no save bar, so whatever kept it from saving is said under its tile.
  const logoFailed = (err: unknown) => showLogoError(message(err));
  // One logo change at a time, however it starts. Two at once can finish in either order,
  // so the one chosen first could land last and stay live, in scheduled emails too. A later
  // one is refused rather than queued: a queued change couldn't be taken back, and the
  // publisher can simply try again once this one is done.
  let logoChanging = false;
  const changeLogo = async (change: () => Promise<void>) => {
    if (logoChanging) {
      showLogoError("The last logo change is still saving. Try again once it’s done.");
      return;
    }
    logoChanging = true;
    showLogoError("");
    try {
      await change();
      showLogoError(""); // a refusal said while this ran no longer holds
    } catch (err) {
      logoFailed(err);
    } finally {
      logoChanging = false;
    }
  };
  // Choosing a file and dropping one are the same upload. What isn't an image is refused
  // by the squaring, which can't decode it, so a drop gets the picker's message.
  const uploadLogo = (file: File) =>
    changeLogo(async () => {
      // Squared before it uploads: every surface shows the logo square, and an email
      // stretches one that isn't. The tile shows the result; Replace is the way back.
      const squared = await squareImage(file, LOGO_SIZE);
      const cropped = squared.width !== squared.height;
      // The logo is part of the identity, so an upload that reaches scheduled emails
      // asks first (withRemakeConfirm); the file is held and re-sent with the ids.
      const r = await withRemakeConfirm(
        (ack) => {
          const fd = new FormData();
          fd.append("file", new File([squared.png], "logo.png", { type: "image/png" }));
          const q = ack ? `?remake=${encodeURIComponent(ack.join(","))}` : "";
          return api<LogoResponse>(`/api/settings/logo${q}`, { method: "POST", body: fd });
        },
        remakeIdentity("Upload", "Uploading"),
        signal,
      );
      if (r) {
        logoSaved(r, cropped ? "Logo updated, cropped to its center square" : "Logo updated");
      }
    });
  logoInput.onchange = () => {
    const file = logoInput.files?.[0];
    logoInput.value = "";
    if (file) {
      void uploadLogo(file);
    }
  };
  // The whole slot takes a drop, buttons and notes included, so a near miss still lands;
  // the tile shows the target, since that's where the logo will appear. Only a file drag
  // is offered one: a dragged selection or link has nothing to upload.
  const logoSlot = $(".set-logo-slot", root);
  logoSlot.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    logoTile.classList.add("dragover");
  });
  // Moving between the slot's children fires this too, so only leaving the slot clears it.
  logoSlot.addEventListener("dragleave", (e) => {
    if (!(e.relatedTarget instanceof Node && logoSlot.contains(e.relatedTarget))) {
      logoTile.classList.remove("dragover");
    }
  });
  logoSlot.addEventListener("drop", (e) => {
    e.preventDefault();
    logoTile.classList.remove("dragover");
    const files = e.dataTransfer?.files ?? [];
    const file = files[0];
    // Several files are refused rather than the first one taken: a logo goes live the
    // moment it uploads, and which file a browser lists first isn't the publisher's choice.
    if (files.length > 1) {
      showLogoError("Drop one image at a time.");
    } else if (file) {
      void uploadLogo(file);
    } else {
      // The drag promised a file and the drop holds none: an image dragged out of a web
      // page, or an app handing over a link. The tile offered to take it, so say why not.
      showLogoError("Couldn’t read a file from that drop. Save the image first, then pick it.");
    }
  });
  logoRemove.onclick = () =>
    changeLogo(() =>
      busy(logoRemove, "Removing…", async () => {
        const r = await withRemakeConfirm(
          (ack) => {
            const q = ack ? `?remake=${encodeURIComponent(ack.join(","))}` : "";
            return api<LogoResponse>(`/api/settings/logo${q}`, { method: "DELETE" });
          },
          remakeIdentity("Remove", "Removing"),
          signal,
        );
        if (r) {
          logoSaved(r, "Logo removed");
        }
      }),
    );

  applyLogoUi();
  applyAddressUi();
  return {
    reset() {
      nameEl.value = state.name;
      taglineEl.value = state.tagline;
      websiteEl.value = state.website;
      addressEl.value = state.address;
      addressOpen = Boolean(state.address);
      applyAddressUi();
    },
  };
}
