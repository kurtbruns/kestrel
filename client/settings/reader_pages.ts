// Settings' Reader pages section: the home page's one choice, whether it lists the latest
// posts (SPEC §5, §9), as a switch that saves at once, over every page a reader can land
// on, as an outline beside one framed page. The journeys are the outline's headings and never controls, and
// the pages are its rows, so the two levels can't be mistaken for each other and every
// page is in view, the hard-to-reach ones included. A narrow card folds the outline into
// one grouped select. The journeys and their pages are shared/'s list; each page is
// `GET /api/reader-pages/:journey/:state`, exactly as a reader gets it, framed so nothing
// on it acts.

import {
  READER_JOURNEYS,
  type ReaderJourney,
  type ReaderJourneyId,
  type ReaderPageAddress,
  type ReaderPageState,
  readerPagePath,
} from "../../shared/reader_pages";
import type { DeploymentView, SubscribeSettings } from "../../shared/settings";
import { webAddress } from "../../shared/web_address";
import { apiText, describeError } from "../api";
import { onAbort } from "../lifecycle";
import { $, $$ } from "../ui/dom";
import { framedCopy } from "../ui/email_frame";
import { type Html, html } from "../ui/html";
import { type IconName, icon } from "../ui/icons";
import { toast } from "../ui/widgets";

/** What the previews of pages that invite readers to subscribe add, since every preview
 *  shows signups open whatever this instance's are (SPEC §5). */
const SHOWN_OPEN =
  "Shown with signups open; until they are, readers get no Subscribe link or form here.";

/** How a reader comes to each page, as the note beside the preview and the page's row
 *  tooltip say it: one line per state, so each answers one question. Typed over the shared
 *  list, so a new page can't ship without its line. */
type StateNotes = { [J in ReaderJourney as J["id"]]: Record<J["states"][number]["id"], string> };

const STATE_NOTES: StateNotes = {
  subscribe: {
    form: "Your subscribe page, where a reader enters their email address.",
    "check-inbox":
      "What the reader is shown after pressing Subscribe, here, on your website before your first post, or on a form embedded on your site.",
    "not-an-email":
      "When the email address a reader sent isn’t one that can be mailed. The browser catches most mistakes first.",
    "not-open":
      "Shown in place of the form until your email provider accepts your first email, such as a test.",
    paused:
      "Shown in place of the form while your email provider won’t send for your account, as when SES pauses your sending.",
  },
  confirm: {
    ready:
      "When a reader opens the link in your confirmation email somewhere other than the browser they subscribed from, such as another device or their mail app.",
    confirmed:
      "After they confirm, by opening the link in the browser they subscribed from or by pressing Confirm subscription. They’re on your list and get your next post.",
    expired: "When a reader opens a confirmation link that’s too old. They can ask for a new one.",
    invalid: "When a confirmation link is broken, mistyped, or replaced by a newer one.",
  },
  unsubscribe: {
    ask: "When a reader opens the unsubscribe link in one of your emails. A mail application with its own one-click Unsubscribe button skips this page and removes them right away.",
    done: "After they press Unsubscribe. They get no more of your emails.",
    invalid: "When an unsubscribe link is broken or mistyped.",
  },
  reading: {
    landing: `What anyone sees when they visit your newsletter’s home page. The posts are samples. ${SHOWN_OPEN}`,
    archive: `Every post in your archive. These are samples. ${SHOWN_OPEN}`,
    post: "The web version of a post that went out. Readers reach it from View in browser in its email, or from your archive.",
    "landing-empty": `Your newsletter’s home page before your first post goes out. ${SHOWN_OPEN}`,
    "archive-empty": `Your archive before your first post goes out. ${SHOWN_OPEN}`,
    "not-found": "When a reader follows a link to a post that isn’t there, or isn’t out yet.",
    "no-page": "When a reader opens any other address with no page, such as a mistyped link.",
  },
};

/** The home page's line while it is the subscribe form alone, with posts sent or not. */
const HOME_FORM_ONLY = `What anyone sees when they visit your newsletter’s home page: the subscribe form alone, since it doesn’t show your latest posts. ${SHOWN_OPEN}`;

/** The home page's switch, described as it stands, and the line under both. */
const HOME_POSTS_ON = "The home page lists your latest posts.";
const HOME_POSTS_OFF = "The home page is the subscribe form alone.";
const HOME_POSTS_SCOPE =
  "Only the home page changes. Each public post keeps its address, and the archive still lists them.";

/** The two pages a publisher's own page can take the place of (SPEC §7), each with the
 *  setting that says where readers go instead. */
const LANDING_OF: Record<string, keyof SubscribeSettings> = {
  "subscribe/check-inbox": "after_subscribe_url",
  "confirm/confirmed": "after_confirm_url",
};

/** Where readers are sent in place of a page, as a person reads an address: without its
 *  scheme or a bare trailing slash. Null for a page readers get, which is every page until
 *  an address is saved for it. */
export function landingInstead(
  j: ReaderJourney,
  s: ReaderPageState,
  landing: SubscribeSettings | null,
): string | null {
  const key = LANDING_OF[`${j.id}/${s.id}`];
  const at = key && landing ? webAddress(landing[key]) : null;
  return at ? at.href.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
}

/** The line for one page of the list. The home page's row says what the switch made of
 *  it, so the note never describes posts the framed page doesn't show. Its no-posts-yet
 *  row needs no such line: it is off the list while the switch is off. */
function stateNote(j: ReaderJourney, s: ReaderPageState, showPosts = true): string {
  if (!showPosts && j.id === "reading" && s.id === "landing") {
    return HOME_FORM_ONLY;
  }
  const notes: Partial<Record<string, string>> = STATE_NOTES[j.id];
  // The map's type gives every listed page a line, so this never falls back.
  return notes[s.id] ?? "";
}

const JOURNEY_ICONS: Record<ReaderJourneyId, IconName> = {
  subscribe: "mail",
  confirm: "circle-check",
  unsubscribe: "circle-minus",
  reading: "book",
};

/** The home page, which the switch is about: its journey and its row. */
function homePage(): { journey: ReaderJourney; state: ReaderPageState } {
  for (const journey of READER_JOURNEYS) {
    const states: readonly ReaderPageState[] = journey.states;
    const state = states.find((s) => journey.id === "reading" && s.id === "landing");
    if (state) {
      return { journey, state };
    }
  }
  throw new Error("the reader pages list no home page");
}

/** The width a preview is framed at: the page as a reader's window shows it, or a phone. */
type PreviewWidth = "desktop" | "phone";

/** A peer's mark: a dot drawn in CSS rather than a "·" glyph, which sits wherever the font
 *  puts it, so the circle's own centering places it exactly. */
const PEER_DOT = html`<span class="set-rp-dot"></span>`;

/** One row of the outline: a step's number, a peer's dot, or an off-path page's branch,
 *  with how a reader comes to the page as its tooltip. */
function outlineRow(j: ReaderJourney, s: ReaderPageState, mark: Html | string): Html {
  // A page a publisher's own page can replace carries where readers go instead, shown once
  // an address is saved for it.
  const there = LANDING_OF[`${j.id}/${s.id}`]
    ? html`<span class="set-rp-there" hidden></span>`
    : null;
  return html`<li><button type="button" class="set-rp-item${s.offPath ? " off" : ""}" data-journey="${j.id}" data-state="${s.id}" aria-current="false" title="${stateNote(j, s)}"><span class="set-rp-mark" aria-hidden="true">${mark}</span><span class="set-rp-label">${s.label}</span>${there}</button></li>`;
}

/** The outline: each journey a heading over its main-path pages, then the ones off it.
 *  A thread joins a journey's steps; peers carry a dot, not a number. The off-path pages
 *  are a list of their own, so the thread ends at the last step and never runs behind
 *  a page a reader reaches only when something goes wrong. */
function outline(): Html {
  return html`${READER_JOURNEYS.map((j) => {
    const states: readonly ReaderPageState[] = j.states;
    const steps = j.flow === "steps";
    return html`<div class="set-rp-journey" data-journey="${j.id}">
      <h3 class="set-rp-jhead" id="rpJourney-${j.id}">${icon(JOURNEY_ICONS[j.id])}${j.label}</h3>
      <ul class="set-rp-list${steps ? " steps" : ""}" aria-labelledby="rpJourney-${j.id}">
        ${states.filter((s) => !s.offPath).map((s, i) => outlineRow(j, s, steps ? String(i + 1) : PEER_DOT))}
      </ul>
      <ul class="set-rp-list" aria-label="${j.label}, off the main path">
        ${states.filter((s) => s.offPath).map((s) => outlineRow(j, s, icon("branch")))}
      </ul>
    </div>`;
  })}`;
}

/** The outline as one select, for a card too narrow for it: a group per journey, its
 *  steps numbered as the outline numbers them. An off-path page carries no mark: a branch
 *  glyph alone in an option's text reads as a stray character, not as "off the path",
 *  and these pages' names already say what went wrong. */
function picker(): Html {
  return html`<select id="rpSelect" aria-label="Reader page">${READER_JOURNEYS.map((j) => {
    const states: readonly ReaderPageState[] = j.states;
    let step = 0;
    return html`<optgroup label="${j.label}">${states.map((s) => {
      const n = j.flow === "steps" && !s.offPath ? `${++step}. ` : "";
      return html`<option value="${j.id}/${s.id}" data-label="${n}${s.label}">${n}${s.label}</option>`;
    })}</optgroup>`;
  })}</select>`;
}

/** The section's markup, under the head the page builds for every section. `showPosts` is
 *  the home page's choice as saved. */
export function readerPagesSection(head: Html, showPosts: boolean): Html {
  return html`
    <section class="set-sec set-rp-sec" id="readerPages">
      ${head}
      <p class="set-lede">What your home page shows, then every page a reader can land on, exactly as they see it, with your publication’s identity and sample values, the ones that are hard to reach by hand included.</p>
      <div class="set-card set-sw-card">
        <div class="set-sw-text">
          <p class="set-sw-label" id="homePostsLabel">Show latest posts on the home page</p>
          <p class="set-sw-desc" id="homePostsDesc">${showPosts ? HOME_POSTS_ON : HOME_POSTS_OFF}</p>
          <p class="set-sw-desc">${HOME_POSTS_SCOPE}</p>
        </div>
        <button type="button" class="set-sw" id="homePosts" role="switch" aria-checked="${String(showPosts)}" aria-labelledby="homePostsLabel" aria-describedby="homePostsDesc"><span class="set-sw-knob"></span></button>
      </div>
      <div class="set-card set-rp">
        <nav class="set-rp-nav" aria-label="Reader pages">${outline()}</nav>
        <div class="set-rp-pick">${picker()}</div>
        <div class="set-rp-main">
          <div class="set-rp-top">
            <div>
              <p class="set-rp-crumb"><span class="set-rp-crumb-j" id="rpJourney"></span><span class="set-rp-crumb-sep">/</span><span id="rpState"></span></p>
              <p class="set-rp-note" id="rpNote"></p>
            </div>
            <span class="set-wtog" id="rpWidth" role="group" aria-label="Preview width">
              <button type="button" class="wtog-btn" data-width="desktop" aria-pressed="true">${icon("desktop")}Desktop</button>
              <button type="button" class="wtog-btn" data-width="phone" aria-pressed="false">${icon("phone")}Phone</button>
            </span>
          </div>
          <div class="set-rp-at"><span class="mono" id="rpAt"></span><span>Sample · links and forms do nothing</span></div>
          <p class="set-rp-error" id="rpError" role="alert" hidden></p>
          <div class="set-rp-stage" id="rpStage">
            <iframe class="set-rp-frame" id="rpFrame" sandbox="allow-same-origin" title="Reader page preview" scrolling="no"></iframe>
          </div>
        </div>
      </div>
    </section>`;
}

/** Where a reader meets a page on this deployment, as the address line shows it: without
 *  its scheme, which says nothing to a publisher. */
export function readerPageAddress(at: ReaderPageAddress, d: DeploymentView): string {
  const base = at.base === "app" ? d.app_origin : `${d.archive_origin}${d.archive_base_path}`;
  return `${base}${at.path}`.replace(/^https?:\/\//, "");
}

/** The home page's choice as the section holds it: the saved value, and the save of a new
 *  one, which answers with the value the server stored. */
export interface HomePostsChoice {
  showPosts: boolean;
  save(next: boolean): Promise<boolean>;
}

/** The section's controls, once its markup is in the document. `refresh` re-reads the
 *  page shown, for after any save, since one may have changed the identity it wears, and
 *  `setLanding` gives it where readers are sent in place of Kestrel's pages (SPEC §7), at
 *  mount and after a save of those addresses, marking the pages they replace. */
export function mountReaderPages(
  root: HTMLElement,
  deployment: DeploymentView,
  signal: AbortSignal,
  home: HomePostsChoice,
): { refresh(): void; setLanding(next: SubscribeSettings): void } {
  const nav = $(".set-rp-nav", root);
  const select = $<HTMLSelectElement>("#rpSelect", root);
  const widthEl = $("#rpWidth", root);
  const stage = $("#rpStage", root);
  const frame = $<HTMLIFrameElement>("#rpFrame", root);
  const errorEl = $("#rpError", root);

  let journey: ReaderJourney = READER_JOURNEYS[0];
  let state: ReaderPageState = journey.states[0];
  let width: PreviewWidth = "desktop";
  let showPosts = home.showPosts;
  // Where readers are sent in place of two of these pages; none until `setLanding` says.
  let landing: SubscribeSettings | null = null;
  // Only the latest read paints: a slow one answered after a later click is dropped.
  let seq = 0;
  let watch: ResizeObserver | null = null;
  onAbort(signal, () => watch?.disconnect());

  /** A page's line, and where readers go instead while one of the publisher's own pages
   *  takes its place. */
  const noteFor = (j: ReaderJourney, s: ReaderPageState) => {
    const instead = landingInstead(j, s, landing);
    return instead
      ? `${stateNote(j, s, showPosts)} Readers don’t see this page now: they’re sent to ${instead}, set under Ways to subscribe.`
      : stateNote(j, s, showPosts);
  };

  const paintLanding = () => {
    for (const j of READER_JOURNEYS) {
      for (const s of j.states as readonly ReaderPageState[]) {
        if (!LANDING_OF[`${j.id}/${s.id}`]) {
          continue;
        }
        const replaced = landingInstead(j, s, landing) !== null;
        const row = $<HTMLButtonElement>(
          `.set-rp-item[data-journey="${j.id}"][data-state="${s.id}"]`,
          nav,
        );
        const there = $(".set-rp-there", row);
        there.hidden = !replaced;
        there.textContent = replaced ? "your website" : "";
        row.title = noteFor(j, s);
        const option = $<HTMLOptionElement>(`option[value="${j.id}/${s.id}"]`, select);
        option.textContent = `${option.dataset.label}${replaced ? " (your website)" : ""}`;
      }
    }
  };

  // While the home page is the form alone, "Home, no posts yet" would frame the same page
  // as "Home page", so it leaves the outline and the select, and returns with the posts.
  // The option is taken out rather than hidden, since not every browser hides an option.
  const itemSelector = (j: string, s: string) =>
    `.set-rp-item[data-journey="${j}"][data-state="${s}"]`;
  const homeRow = $<HTMLButtonElement>(itemSelector("reading", "landing"), nav);
  const emptyHomeItem = $<HTMLButtonElement>(itemSelector("reading", "landing-empty"), nav)
    .parentElement as HTMLElement;
  const emptyHomeOption = $<HTMLOptionElement>('option[value="reading/landing-empty"]', select);
  const emptyHomeGroup = emptyHomeOption.parentElement as HTMLElement;
  const emptyHomeNext = emptyHomeOption.nextElementSibling;
  const { journey: READING, state: HOME } = homePage();
  const paintHome = () => {
    homeRow.title = noteFor(READING, HOME);
    emptyHomeItem.hidden = !showPosts;
    if (showPosts) {
      emptyHomeGroup.insertBefore(emptyHomeOption, emptyHomeNext);
    } else {
      emptyHomeOption.remove();
    }
  };

  const paintChoice = () => {
    for (const b of $$<HTMLButtonElement>(".set-rp-item", nav)) {
      const on = b.dataset.journey === journey.id && b.dataset.state === state.id;
      b.setAttribute("aria-current", on ? "true" : "false");
    }
    for (const g of $$(".set-rp-journey", nav)) {
      g.classList.toggle("current", g.dataset.journey === journey.id);
    }
    select.value = `${journey.id}/${state.id}`;
    $("#rpJourney", root).textContent = journey.label;
    $("#rpState", root).textContent = state.label;
    $("#rpNote", root).textContent = noteFor(journey, state);
    $("#rpAt", root).textContent = readerPageAddress(state.at, deployment);
  };

  const fitHeight = () => {
    const h = frame.contentDocument?.body?.scrollHeight;
    if (h) {
      frame.style.height = `${h}px`;
    }
  };

  const load = async () => {
    const mine = ++seq;
    try {
      const doc = await apiText(readerPagePath(journey.id, state.id), { signal });
      if (mine !== seq || signal.aborted) {
        return;
      }
      errorEl.hidden = true;
      stage.hidden = false;
      // Under the policy a page that submits no form carries, so beside the sandbox no
      // form on it submits (ui/email_frame.ts).
      frame.srcdoc = framedCopy(doc);
    } catch (e) {
      if (mine !== seq || signal.aborted) {
        return;
      }
      // The page named above is not the one the frame last held, so the frame empties
      // rather than show it under the wrong name, and the error takes its place.
      frame.srcdoc = "";
      stage.hidden = true;
      errorEl.textContent = `Couldn’t load this page: ${describeError(e)}`;
      errorEl.hidden = false;
    }
  };

  const choose = (journeyId: string | undefined, stateId: string | undefined) => {
    const j = READER_JOURNEYS.find((x) => x.id === journeyId);
    const states: readonly ReaderPageState[] = j?.states ?? [];
    const s = states.find((x) => x.id === stateId);
    if (!j || !s || (j === journey && s === state)) {
      return;
    }
    journey = j;
    state = s;
    paintChoice();
    void load();
  };

  frame.onload = () => {
    const page = frame.contentDocument;
    if (!page || signal.aborted) {
      return;
    }
    // A preview shows a page; following a link would leave it for the real thing.
    page.addEventListener("click", (e) => {
      const target = e.target as Element | null;
      if (target?.closest?.("a[href], area[href]")) {
        e.preventDefault();
      }
    });
    // As tall as the page, so Settings scrolls it, and kept fitted as fonts, images,
    // and the width change it.
    watch?.disconnect();
    fitHeight();
    if (page.body && typeof ResizeObserver !== "undefined") {
      watch = new ResizeObserver(fitHeight);
      watch.observe(page.body);
    }
  };

  nav.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>(".set-rp-item");
    choose(b?.dataset.journey, b?.dataset.state);
  });
  select.addEventListener("change", () => {
    const [j, s] = select.value.split("/");
    choose(j, s);
  });
  widthEl.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-width]");
    const w = b?.dataset.width;
    if ((w !== "desktop" && w !== "phone") || w === width) {
      return;
    }
    width = w;
    for (const o of $$<HTMLButtonElement>("button", widthEl)) {
      o.setAttribute("aria-pressed", String(o.dataset.width === w));
    }
    stage.classList.toggle("phone", w === "phone");
  });

  // The switch acts at once, as a switch reads (DESIGN §6): it saves the one field, says so
  // in a toast, and the framed page is read again, so a home page on show follows it.
  const sw = $<HTMLButtonElement>("#homePosts", root);
  // One save at a time: a click during one is dropped rather than queued, and the switch
  // keeps focus, which disabling it would take.
  let saving = false;
  sw.addEventListener("click", async () => {
    if (saving) {
      return;
    }
    saving = true;
    sw.setAttribute("aria-busy", "true");
    try {
      showPosts = await home.save(!showPosts);
    } catch (e) {
      // The switch stays where it was, which is what is saved.
      toast(`Not saved: ${describeError(e)}`);
      return;
    } finally {
      saving = false;
      sw.removeAttribute("aria-busy");
    }
    sw.setAttribute("aria-checked", String(showPosts));
    $("#homePostsDesc", root).textContent = showPosts ? HOME_POSTS_ON : HOME_POSTS_OFF;
    toast(
      showPosts
        ? "Your home page shows your latest posts"
        : "Your home page is the subscribe form alone",
    );
    if (signal.aborted) {
      return;
    }
    // The switch is about the home page, so a deliberate turn of it shows that page,
    // whichever page was framed, at the width already chosen. Never at mount.
    journey = READING;
    state = HOME;
    paintHome();
    paintChoice();
    void load();
  });

  paintLanding();
  paintHome();
  paintChoice();
  void load();
  return {
    refresh: () => void load(),
    setLanding(next) {
      landing = next;
      paintLanding();
      paintChoice();
    },
  };
}
