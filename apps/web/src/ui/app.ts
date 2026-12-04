import { createRouter, describeRoute, destinationNodeIds, explainNoPathBetween, floorDisplayName, instructionPoints, routeBetween, routePolyline, ROUTE_PACE } from "@gteki/navigation";
import type { Instruction, NoPathCause, PolylinePoint, RouteFailure, RouteProfile, RouteResult, Router } from "@gteki/navigation";
import type { Poi, Source, StationBundle, Tenant } from "@gteki/schema";
import { createSearchIndex } from "@gteki/search";
import type { SearchHit, SearchIndex } from "@gteki/search";
import { Explorer } from "../explorer/explorer.ts";
import { OPENING_SHOTS } from "../explorer/followCamera.ts";
import { pixelRatioCap } from "../explorer/pixelRatio.ts";
import { castAll } from "../explorer/raycast.ts";
import { prepareRayTrees } from "../explorer/meshBvh.ts";
import { avatarGlbUrl, avatarKind, catGait } from "../explorer/avatarSelection.ts";
import { resolveStationLook } from "../explorer/station-look.ts";
import { guideStops } from "../explorer/guideStops.ts";
import { firstStopFor, guideKeyActionGuarded, instructionStartsM, jumpTarget, StepClock } from "../explorer/guideSteps.ts";
import { DEFAULT_GUIDE_TIER, guidePaceSpans, guideTierSpeed, isGuideTier, nextGuideTier, paceReadout, polylineLengthM, type GuideTierId, type PaceSpan } from "../explorer/guidePace.ts";
import { coverageText, initialLang, pick, strings, type Lang } from "../i18n.ts";
import { HOURS_STALE_DAYS, hoursStale, printedHours } from "../hours.ts";
import { openNow } from "../openNow.ts";
import { listStations, PRIVATE_BUILD, StationLoadError, type LoadedStation, type StationEntry } from "../registry.ts";
import { noPathView } from "../noPath.ts";
import { isUnlocatedShop, noRouteText, poiNoteText } from "./noRouteText.ts";
import { unverifiedSources } from "./unverifiedSteps.ts";
import { categoriesIn } from "./categoryFilter.ts";
import { barrierFreeResults } from "./barrierFree.ts";
import { arrivalPrecision, merchantCardEl, merchantCardModel } from "./merchantCard.ts";
import { stationClock } from "../stationClock.ts";
import { assetDerivationPresentation, dataFileCredits, dataFileRowText, factsOnlyCredit, MODEL_CREDITS, overrideCredits, sourceCredit } from "../credits.ts";
import { creditEntries, creditLineFor, entryRightsLabels, groupLicenses } from "../creditLine.ts";
import { applyAria, COMBO_CLOSED, comboboxKeys, inputAria, isImeKeydown, listboxRole, normalizeCombo, optionAria, type ComboState } from "./combobox.ts";
import { nodeLabel, poiLabel } from "./labels.ts";
import { tenantAsOfNote, tenantCheckedDate, tenantDestinationTitle, tenantLabel, tenantResultTags } from "./tenantDisplay.ts";
import { LiveRegion, freshnessReason, routeLiveMessage, searchLiveMessage, unknownLabel } from "./live.ts";
import { MascotSlot, type MascotEvent } from "./mascot.ts";
import { watchReducedMotion } from "./motion.ts";
import { railDemoLink } from "./railTravel.ts";
import { spawnHeading } from "./spawnHeading.ts";
import { StationIdentityView } from "./identityCard.ts";
import { RailRideDemo } from "./railRideDemo.ts";
import { shouldHandleGuideKey } from "./railKeyGuard.ts";
import { Minimap } from "./minimap.ts";
import { PanelFold } from "./panelFold.ts";
import { InteractionPrompt } from "./interactionPrompt.ts";
import { emptySuggestions, exampleQueries, pushRecent, readRecent, writeRecent } from "./emptySuggestions.ts";
import { coldOpenPair, demoPair, markFirstRunDone, shouldShowFirstRun } from "./firstRun.ts";
import { escalatorArrow, guideCardText } from "./guideCard.ts";
import { escalatorEtaSuffix } from "./escalatorEta.ts";
import { bootProgress, FrameReadiness, type BootStage } from "./bootCard.ts";
import { shortStationLabel } from "./shortStationLabel.ts";
import { buildFeedbackPayload, openFeedback } from "./feedback.ts";
import { feedbackStrings, type FeedbackLang } from "../i18n.ts";

/** IANA time zone of the supported stations; routes are timed in it and waits name it. */
const STATION_TIME_ZONE = "Asia/Tokyo";

/** Where a route starts: a POI (via its verified entrances) or a graph node (spawn / avatar). */
type Origin = { kind: "poi"; poi: Poi } | { kind: "node"; nodeId: string; label: string };

interface State {
  lang: Lang;
  entries: StationEntry[];
  entry: StationEntry | null;
  loaded: LoadedStation | null;
  router: Router | null;
  search: SearchIndex | null;
  origin: Origin | null;
  destination: Poi | null;
  /** Set when the destination was picked through a store's brand directory (#419); routing still goes to the store. */
  destinationTenant: Tenant | null;
  profile: { stepFree: boolean; unpaidOnly: boolean; strictHours: boolean };
  route: RouteResult | RouteFailure | null;
  /** Which enabled option made the last `no_path` refuse (null = not a no_path). */
  noPath: NoPathCause | null;
  /** The search category filter (#213): one of the loaded station's categories, or null for no filter. */
  filter: Poi["category"] | "barrier_free" | null;
  openNow: boolean;
  polyline: PolylinePoint[];
  instructions: Instruction[];
  activeInstruction: number;
}

const GUIDE_TIER_KEY = "gteki.guideTier";

function safeStorage(): Storage | null {
  try { return localStorage; } catch { return null; }
}

function readGuideTier(): GuideTierId {
  try {
    const v = localStorage.getItem(GUIDE_TIER_KEY);
    return isGuideTier(v) ? v : DEFAULT_GUIDE_TIER;
  } catch { return DEFAULT_GUIDE_TIER; }
}

function writeGuideTier(id: GuideTierId): void {
  try { localStorage.setItem(GUIDE_TIER_KEY, id); } catch { /* storage unavailable: the choice lasts for the session */ }
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};


// Provisional store search destinations, measured to the modeled exit rather than an entrance.
const nearestModeledExits: Record<string, string> = {
  "shop-sjk-isetan-honkan": "poi:exit:1", "shop-sjk-isetan-mens": "poi:exit:1",
  "shop-sjk-odakyudept": "poi:exit:1", "shop-sjk-keio": "poi:exit:1",
  "shop-sjk-takashimaya": "poi:exit:4", "shop-sjk-marui-honkan": "poi:exit:1",
  "shop-sjk-marui-annex": "poi:exit:1", "shop-sjk-lumine1": "poi:exit:1",
  "shop-sjk-lumine2": "poi:exit:1", "shop-sjk-lumineest": "poi:exit:1",
  "shop-sjk-newoman": "poi:exit:3",
};

export class App {
  private readonly s: State = {
    lang: initialLang(), entries: [], entry: null, loaded: null, router: null, search: null,
    origin: null, destination: null, destinationTenant: null, profile: { stepFree: false, unpaidOnly: false, strictHours: false },
    route: null, noPath: null, filter: null, openNow: false, polyline: [], instructions: [], activeInstruction: 0,
  };
  private explorer!: Explorer;
  private readonly editingSearch = { from: false, to: false };
  private panelFold!: PanelFold;
  private readonly identityView = new StationIdentityView();
  private railRide: RailRideDemo | null = null;
  private readonly ui = {
    stationSelect: el("select", "station-select"),
    banner: el("div", "banner"),
    fromInput: el("input", "field-input"),
    toInput: el("input", "field-input"),
    fromNote: el("p", "field-note"),
    toNote: el("p", "field-note"),
    fromResults: el("div", "results"),
    toResults: el("div", "results"),
    fields: el("div", "fields"),
    filterRow: el("div", "filter-row"),
    categoryFilter: el("select", "category-filter"),
    openNowFilter: el("input", "open-now-filter"),
    openNowLabel: el("span"),
    firstRun: el("div", "first-run"),
    firstRunTry: el("button", "first-run-try"),
    firstRunClose: el("button", "first-run-close", "×"),
    spawnChips: el("div", "chips"),
    profile: el("div", "chips profile"),
    sheet: el("section", "sheet"),
    hud: el("div", "hud"),
    topbar: el("header", "topbar"),
    minimap: new Minimap(() => this.explorer.getPose(), () => this.explorer.previewNext),
    coverage: el("dialog", "coverage"),
    toast: el("div", "toast"),
    langBtn: el("button", "ghost lang"),
    feedbackBtn: el("button", "ghost feedback"),
    coverageBtn: el("button", "ghost coverage"),
    railBtn: el("button", "ghost rail-launch"),
    hint: el("div", "hint"),
    credit: el("footer", "credit-line"),
    greyboxLegend: el("div", "greybox-legend"),
    panel: el("section", "panel"),
    panelEntry: el("button", "panel-entry"),
    more: el("button", "ghost more", "⋯"),
    live: new LiveRegion(() => this.t),
    mascot: new MascotSlot(() => this.t, (text) => this.ui.live.announce(text)),
  };
  /** Listbox state of the two search comboboxes. */
  private readonly combo: Record<"from" | "to", ComboState> = { from: COMBO_CLOSED, to: COMBO_CLOSED };
  /** Pending and failed directories stay null so a focus never starts a retry loop. */
  private readonly directories = new Map<string, { bundle: StationBundle; search: SearchIndex } | null>();
  private panelExpanded = false;
  private coldOpen = false;
  private seibuGuide = false;
  private bootValue = 0;
  private bootWalkAt: number | null = null;
  private warmExitDescentOnBoot = false;
  private bootFrames = new FrameReadiness();
  /** When the last IME composition ended anywhere on the page; the guide keys ignore its confirming keys. */
  private compositionEndMs = -Infinity;
  private readonly interactionPrompt = new InteractionPrompt(() => this.t, () => this.explorer.interact(), (text) => this.ui.live.announce(text));

  constructor(private readonly root: HTMLElement) {
    this.panelFold = new PanelFold(root, this.ui.panel, this.ui.panelEntry, () => Boolean(this.explorer?.sceneError));
  }

  dispose(): void {
    this.ui.minimap.dispose();
  }

  private get t() {
    return strings(this.s.lang);
  }

  async start(): Promise<void> {
    const params = new URLSearchParams(location.search);
    this.coldOpen = params.get("open") !== "search" && !params.has("from") && !params.has("to") && (params.get("station") ?? "shinjuku") === "shinjuku";
    if (this.coldOpen) this.panelFold.fold();
    this.layout();
    const look = resolveStationLook(params);
    this.explorer = new Explorer(this.root.querySelector(".viewport") as HTMLElement, {
      onMode: (mode) => this.onMode(mode),
      onWalkStart: () => {
        this.ui.hint.hidden = false;
        this.panelFold.fold(true);
      },
      onInteraction: (state) => this.interactionPrompt.render(state),
      onGreyboxLegend: (visible) => { this.ui.greyboxLegend.hidden = !visible; },
      onGuideProgress: (p) => this.onGuideProgress(p),
      onGuideStop: (index) => this.onGuideStop(index),
      onPoiClick: (id) => {
        const poi = this.s.loaded?.bundle.pois.find((p) => p.id === id);
        if (poi) this.setDestination(poi);
      },
    }, { avatarGlbUrl: avatarGlbUrl(params, location.href), avatarKind: avatarKind(params), catGait: catGait(params), maxPixelRatio: pixelRatioCap(params), previewNext: params.get("next") === "1", look });
    this.explorer.coldOpenStreet = this.coldOpen;
    // A hidden or back-forward-cached page gives its WebGL memory back; a restored one reloads (#1392).
    addEventListener("pagehide", () => { this.explorer.renderer.dispose(); this.explorer.renderer.forceContextLoss(); });
    addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
    this.root.classList.toggle("next", this.explorer.previewNext);
    // The overview is framed into the part of the view the search panel leaves free (below it on a phone,
    // to its right on a desktop); the panel's own size changes refit it (see Explorer.setPanel).
    this.explorer.setPanel(this.ui.panel);
    this.explorer.setMinimap(this.ui.minimap.el);
    this.explorer.setLegend(this.ui.greyboxLegend);
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => this.root.style.setProperty("--hud-height", `${this.ui.hud.offsetHeight}px`)).observe(this.ui.hud);
    }
    const updateTopbarBottom = () => this.root.style.setProperty("--topbar-bottom", `${Math.round(this.ui.topbar.getBoundingClientRect().bottom)}px`);
    updateTopbarBottom();
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(updateTopbarBottom).observe(this.ui.topbar);
    window.addEventListener("resize", updateTopbarBottom);
    const brand = this.ui.topbar.querySelector(".brand")!;
    const updateBrandRight = () => this.root.style.setProperty("--brand-right", `${Math.ceil(brand.getBoundingClientRect().right)}px`);
    updateBrandRight();
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(updateBrandRight).observe(brand);
    window.addEventListener("resize", updateBrandRight);
    // On a phone the open route sheet is a bottom occluder of the same kind (#385).
    this.explorer.setSheet(this.ui.sheet);
    this.explorer.setGuideTier(readGuideTier());
    this.bindGuideKeys();
    watchReducedMotion((reduce) => {
      this.explorer.setReducedMotion(reduce);
      this.ui.mascot.setMotion(reduce, this.explorer.qualityLevel === "low");
    });
    this.exposeTestHooks();
    this.s.entries = await listStations();
    this.setBootStage("stations");
    this.renderStationSelect();
    if (typeof matchMedia === "function") {
      matchMedia("(max-width: 600px)").addEventListener("change", () => this.renderStationSelect());
      matchMedia("(max-width: 720px)").addEventListener("change", () => this.positionSearchFilters());
    }
    const wanted = params.get("station") ?? (this.coldOpen ? "shinjuku" : null);
    const entry = this.s.entries.find((e) => e.key === wanted) ?? this.s.entries.find((e) => !e.synthetic) ?? this.s.entries[0]!;
    const from = params.get("from");
    const to = params.get("to");
    const jump = params.get("jump");
    const arrival = wanted === "ikebukuro" && from === null && to === null &&
      (jump === "central" || (jump === "sunshine" && this.explorer.previewNext)) ? jump : undefined;
    await this.openStation(entry, from, to, false, arrival);
  }

  // ---- Layout ----------------------------------------------------------------------

  private layout(): void {
    this.root.innerHTML = "";
    this.root.className = "app";
    this.root.dataset.mode = "overview";
    const viewport = el("div", "viewport");
    const top = this.ui.topbar;
    const brand = el("div", "brand");
    brand.append(el("span", "logo", "GTEki"), el("span", "tagline", this.t.tagline));
    if (PRIVATE_BUILD) {
      const badge = el("span", "private-badge", "PRIVATE");
      badge.title = "非公開ビルド（OD-35）";
      brand.append(badge);
    }
    this.ui.stationSelect.setAttribute("aria-label", this.t.station);
    this.ui.stationSelect.addEventListener("change", () => {
      const entry = this.s.entries.find((e) => e.key === this.ui.stationSelect.value);
      if (entry) { this.dismissColdOpen(); void this.openStation(entry); }
    });
    this.ui.langBtn.addEventListener("click", () => {
      this.s.lang = this.s.lang === "ja" ? "en" : "ja";
      this.renderStationSelect();
      this.ui.minimap.setLang(this.s.lang);
      this.layoutText();
      this.interactionPrompt.refresh();
      this.refreshAll();
      this.renderHud();
    });
    this.ui.coverageBtn.addEventListener("click", () => this.openCoverage());
    this.ui.railBtn.hidden = true;
    this.ui.railBtn.addEventListener("click", () => this.startRailRide());
    const actions = el("div", "top-actions");
    const topMore = el("details", "top-more");
    topMore.append(el("summary", "top-more-button", "…"));
    const menuItems = el("div", "top-more-items");
    menuItems.append(el("nav", "landmark-picker"), this.ui.feedbackBtn);
    topMore.append(menuItems);
    this.ui.feedbackBtn.addEventListener("click", () => {
      topMore.open = false;
      const language = this.feedbackLanguage();
      openFeedback(language, (message) => buildFeedbackPayload(message, language, this.explorer, this.s.loaded?.bundle ?? null, this.s.entry?.key ?? null));
    });
    actions.append(this.ui.coverageBtn, this.ui.langBtn, topMore);
    const syncTop = () => {
      if (this.explorer.currentMode === "guide") menuItems.append(this.ui.langBtn);
      else actions.insertBefore(this.ui.langBtn, topMore);
    };
    this.root.addEventListener("transitionend", syncTop);
    this.syncTopMenu = syncTop;
    top.append(brand, this.ui.stationSelect, actions);

    const panel = this.ui.panel;
    this.ui.more.addEventListener("click", () => { this.panelExpanded = !this.panelExpanded; this.updatePanelCollapse(); });
    const fromRow = this.field("from", this.ui.fromInput, this.ui.fromResults, this.ui.fromNote);
    const toRow = this.field("to", this.ui.toInput, this.ui.toResults, this.ui.toNote);
    const swap = el("button", "swap", "⇅");
    swap.title = this.t.swap;
    swap.setAttribute("aria-label", this.t.swap);
    swap.addEventListener("click", () => this.swap());
    const fields = this.ui.fields;
    fields.append(fromRow, toRow, swap);
    // #213: narrow both search lists to one POI category. Only the loaded station's own categories are offered.
    this.ui.categoryFilter.addEventListener("change", () => {
      const v = this.ui.categoryFilter.value;
      this.s.filter = v === "" ? null : v as State["filter"];
      // The change comes from the select, which holds focus, so no result list can still be on screen.
      this.closeResults("to");
      this.closeResults("from");
      if (this.s.filter === "barrier_free") {
        this.ui.toInput.focus();
        this.renderResults("to");
      }
    });
    const filterRow = this.ui.filterRow;
    this.ui.openNowFilter.type = "checkbox";
    this.ui.openNowFilter.checked = this.s.openNow;
    this.ui.openNowFilter.addEventListener("change", () => {
      this.s.openNow = this.ui.openNowFilter.checked;
      this.closeResults("to");
      this.closeResults("from");
    });
    const openNowLabel = el("label");
    openNowLabel.append(this.ui.openNowFilter, this.ui.openNowLabel);
    filterRow.append(this.ui.categoryFilter, openNowLabel);
    this.ui.firstRun.hidden = true;
    this.ui.firstRunClose.type = "button";
    this.ui.firstRunClose.addEventListener("click", () => {
      this.firstRunDismissed = true;
      markFirstRunDone(safeStorage());
      this.syncPanelMascot();
    });
    this.ui.firstRunTry.type = "button";
    this.ui.firstRunTry.addEventListener("click", () => {
      const pair = this.s.loaded ? demoPair(this.s.loaded.key, this.s.loaded.bundle.pois) : null;
      if (!pair) return;
      this.firstRunDismissed = true;
      markFirstRunDone(safeStorage());
      this.setOrigin({ kind: "poi", poi: pair.from });
      this.setDestination(pair.to);
    });
    const firstRunSteps = el("ol", "first-run-steps");
    this.ui.firstRun.append(this.ui.firstRunClose, firstRunSteps, this.ui.firstRunTry);
    panel.append(this.identityView.overview, this.ui.banner, fields, filterRow, this.ui.firstRun, this.ui.spawnChips, this.ui.profile, this.ui.more);

    const cold = el("div", "cold-open");
    const title = el("div", "cold-open-title");
    const guide = el("button", "primary");
    const search = el("button", "cold-open-search");
    cold.append(title, guide, search);
    cold.hidden = true;
    this.root.classList.toggle("cold-opening", this.coldOpen);
    guide.addEventListener("click", () => { this.dismissColdOpen(); this.startGuide(); });
    search.addEventListener("click", () => { this.dismissColdOpen(); this.panelFold.open(true); });
    this.ui.panelEntry.addEventListener("click", () => this.dismissColdOpen());
    this.root.append(cold);
    this.ui.hint.setAttribute("role", "note");
    this.ui.greyboxLegend.hidden = true;
    this.root.append(viewport, top, panel, this.ui.panelEntry, this.ui.sheet, this.ui.hud, this.ui.minimap.el, this.ui.toast, this.identityView.card, this.ui.live.el, this.ui.coverage, this.ui.hint, this.ui.credit, this.ui.greyboxLegend);
    if (this.coldOpen) {
      const poster = document.documentElement.dataset.coldOpen === "1" ? document.getElementById("cold-open-poster") : null;
      const boot = poster ?? el("div", "boot-card");
      boot.classList.add("boot-card");
      if (!poster) {
        const track = el("div", "boot-track");
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        track.append(el("div", "boot-fill"));
        boot.append(el("div", "boot-brand logo", "GTEki"), el("div", "boot-title"), el("div", "boot-sub"), track, el("div", "boot-status"));
      }
      this.root.append(boot);
      this.setBootStage("start");
      let previous = 0;
      const frame = async (now: number) => {
        if (boot.hidden || boot.classList.contains("lifting")) return;
        const phase = this.explorer?.phase;
        if (phase === "graph" || phase === "scene" || phase === "composer" || phase === "ready") this.setBootStage(phase);
        if (this.bootWalkAt !== null && previous && this.bootFrames.push(now - previous, now - this.bootWalkAt)) {
          // Shader setup can block input on software WebGL. Keep the poster up until it finishes.
          if (this.warmExitDescentOnBoot) await this.explorer.warmExitDescent();
          if (boot.hidden) return;
          performance.mark("boot-lift");
          this.setBootStage("settled");
          boot.classList.add("lifting");
          const finishLift = () => {
            this.removeBootCard();
            if (this.coldOpen) {
              cold.hidden = false;
              requestAnimationFrame(() => this.explorer.startPlayablePresentation());
            }
          };
          if (matchMedia("(prefers-reduced-motion: reduce)").matches) finishLift();
          else setTimeout(finishLift, poster ? 400 : 250);
          return;
        }
        previous = now;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
    this.layoutText();
  }

  private setBootStage(stage: BootStage): void {
    const track = this.root.querySelector<HTMLElement>(".boot-track");
    if (!track) return;
    this.bootValue = Math.max(this.bootValue, bootProgress(stage));
    track.setAttribute("aria-valuenow", String(Math.round(this.bootValue * 100)));
    track.querySelector<HTMLElement>(".boot-fill")!.style.width = `${this.bootValue * 100}%`;
  }

  private removeBootCard(): void {
    const boot = this.root.querySelector<HTMLElement>(".boot-card");
    if (boot) boot.hidden = true;
  }

  private layoutText(): void {
    const t = this.t;
    this.ui.greyboxLegend.textContent = t.greyboxLegend;
    this.root.querySelector<HTMLElement>(".tagline")!.textContent = t.tagline;
    const boot = this.root.querySelector<HTMLElement>(".boot-card");
    if (boot) {
      boot.querySelector<HTMLElement>(".boot-title")!.textContent = t.boot.title;
      boot.querySelector<HTMLElement>(".boot-sub")!.textContent = t.boot.sub;
      boot.querySelector<HTMLElement>(".boot-status")!.textContent = t.loading;
      boot.querySelector<HTMLElement>(".boot-track")!.setAttribute("aria-label", t.loading);
    }
    const cold = this.root.querySelector<HTMLElement>(".cold-open");
    if (cold) {
      cold.querySelector<HTMLElement>(".cold-open-title")!.textContent = t.coldOpen.title;
      cold.querySelector<HTMLElement>(".primary")!.textContent = t.coldOpen.guide;
      cold.querySelector<HTMLElement>(".cold-open-search")!.textContent = t.coldOpen.search;
    }
    document.documentElement.lang = this.s.lang;
    const picker = this.root.querySelector<HTMLElement>(".landmark-picker")!;
    picker.setAttribute("aria-label", t.landmarkPicker.title);
    picker.replaceChildren(el("strong", undefined, t.landmarkPicker.title));
    const places = [
      [t.landmarkPicker.shinjuku, "station=shinjuku"],
      [t.landmarkPicker.central, "station=ikebukuro&jump=central"],
    ];
    if (new URLSearchParams(location.search).get("next") === "1") {
      places.push([t.landmarkPicker.sunshine, "station=ikebukuro&next=1&jump=sunshine"]);
    }
    for (const [label, query] of places) {
      const link = el("a", undefined, label);
      link.href = `?${query}&lang=${this.s.lang}`;
      picker.append(link);
    }
    this.ui.langBtn.textContent = t.language;
    this.ui.feedbackBtn.textContent = feedbackStrings(this.feedbackLanguage()).title;
    this.ui.langBtn.dataset.short = this.s.lang === "ja" ? "EN" : "日本語";
    this.ui.coverageBtn.textContent = t.coverage;
    this.ui.panelEntry.textContent = t.searchEntry;
    this.ui.railBtn.textContent = this.s.lang === "ja" ? "電車に乗る（デモ・未調査）" : "Ride train (demo, not surveyed)";
    this.ui.railBtn.title = this.s.lang === "ja" ? "埼京線 乗車デモ（仮設ホーム）" : "JR Saikyo ride demo (temporary platform)";
    this.ui.more.setAttribute("aria-label", t.options);
    const steps = this.ui.firstRun.querySelector<HTMLOListElement>(".first-run-steps")!;
    steps.replaceChildren(...([t.firstRun.step1, t.firstRun.step2, t.firstRun.step3].map((text) => el("li", undefined, text))));
    this.ui.firstRunTry.textContent = t.firstRun.tryRoute;
    this.ui.firstRunClose.setAttribute("aria-label", t.firstRun.close);
    this.ui.categoryFilter.setAttribute("aria-label", t.categoryFilter);
    this.ui.openNowLabel.textContent = t.openNowFilter;
    this.ui.fromInput.placeholder = t.fromPlaceholder;
    this.ui.toInput.placeholder = t.toPlaceholder;
    this.root.querySelectorAll<HTMLElement>("[data-label]").forEach((n) => { n.textContent = t[n.dataset.label as "from" | "to"]; });
    this.ui.hint.textContent = matchMedia("(pointer: coarse)").matches ? t.touchHint : t.controlsHint;
  }

  private field(which: "from" | "to", input: HTMLInputElement, results: HTMLDivElement, note: HTMLParagraphElement): HTMLDivElement {
    const row = el("div", `field field-${which}`);
    const label = el("label", "field-label");
    label.dataset.label = which;
    input.type = "search";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.id = `gteki-${which}`;
    label.htmlFor = input.id;
    results.id = `gteki-${which}-listbox`;
    applyAria(input, inputAria(COMBO_CLOSED, results.id));
    input.addEventListener("input", () => {
      this.editingSearch[which] = true;
      this.renderResults(which);
    });
    input.addEventListener("focus", () => {
      if (which === "to") this.loadOtherDirectories();
      this.renderResults(which);
    });
    let compositionEndMs = -Infinity;
    input.addEventListener("compositionend", () => { compositionEndMs = performance.now(); });
    input.addEventListener("keydown", (e) => {
      // The Enter that confirms an IME conversion is not a pick (Safari reports it as not composing).
      if (isImeKeydown(e, compositionEndMs, performance.now())) return;
      // Arrows reopen a closed list.
      if (!this.combo[which].open && (e.key === "ArrowDown" || e.key === "ArrowUp")) this.renderResults(which);
      const out = comboboxKeys(this.combo[which], e.key);
      if (!out.handled) return;
      e.preventDefault();
      if (out.pick !== null) results.querySelectorAll<HTMLElement>('[role="option"]')[out.pick]?.click();
      else this.setCombo(which, out);
    });
    input.addEventListener("blur", () => setTimeout(() => this.closeResults(which), 160));
    // A picked search-only POI keeps its note beside the field (the input holds only the searchable name).
    note.id = `gteki-${which}-note`;
    note.hidden = true;
    input.setAttribute("aria-describedby", note.id);
    row.append(label, input, results, note);
    return row;
  }

  // ---- Station ---------------------------------------------------------------------

  private renderStationSelect(): void {
    const selected = this.ui.stationSelect.value;
    const isPhone = typeof matchMedia === "function" && matchMedia("(max-width: 600px)").matches;
    this.ui.stationSelect.innerHTML = "";
    for (const e of this.s.entries) {
      const fullLabel = e.synthetic ? `⚠ ${e.label}` : e.label;
      const [ja, en] = e.label.split(" · ");
      const localizedLabel = this.s.lang === "en" ? en ?? e.label : ja!;
      const label = isPhone ? shortStationLabel(e.label, this.s.lang) : localizedLabel;
      const o = el("option", undefined, e.synthetic ? `⚠ ${label}` : label);
      o.value = e.key;
      o.title = fullLabel;
      this.ui.stationSelect.append(o);
    }
    this.ui.stationSelect.value = selected;
  }

  private openGeneration = 0;
  /** True only once the selected station's data and scene are both current; endpoint controls wait for it. */
  private stationReady = false;

  private async openStation(entry: StationEntry, fromId?: string | null, toId?: string | null, fromRide = false, jump?: "central" | "sunshine"): Promise<void> {
    if (!fromRide) { this.railRide?.dispose(); this.railRide = null; }
    if (!this.coldOpen) this.panelFold.open();
    this.ui.railBtn.hidden = true;
    this.ui.hint.hidden = Boolean(jump);
    // A later selection supersedes this one: never let a slow station overwrite the one now selected.
    const generation = ++this.openGeneration;
    const current = () => generation === this.openGeneration;
    this.explorer.cancelPendingLoad(entry.key);
    if (!this.coldOpen) this.explorer.coldOpenStreetEnding = false;
    this.s.entry = entry;
    this.positionSearchFilters();
    this.ui.stationSelect.value = entry.key;
    // Drop the previous station's services now, not after the await: nothing may search or route
    // against the old bundle while the new one loads.
    this.stationReady = false;
    this.s.loaded = null;
    this.ui.minimap.setStation(null, this.s.lang);
    this.s.router = null;
    this.s.search = null;
    this.s.origin = null;
    this.s.destination = null;
    this.s.destinationTenant = null;
    // The filter names a category of the previous station's bundle: start the new station unfiltered.
    this.s.filter = null;
    this.s.route = null;
    this.s.polyline = [];
    this.s.instructions = [];
    this.renderCredit();
    this.ui.fromInput.value = "";
    this.ui.toInput.value = "";
    this.renderEndpointNote(this.ui.fromNote, null);
    this.renderEndpointNote(this.ui.toNote, null);
    this.closeResults("from");
    this.closeResults("to");
    this.ui.mascot.clear();
    this.ui.sheet.innerHTML = "";
    this.renderSpawnChips(undefined);
    this.toast("");
    const names = this.identityView.showCard(entry.identity, entry.label, this.s.lang);
    this.ui.live.announce(`${names.ja} ${names.kana} ${names.en} · ${this.t.loading}`);
    try {
      const loaded = await entry.load(this.explorer.previewNext, this.explorer.requestedLook);
      if (!current()) { this.removeBootCard(); return; }
      this.setBootStage("data");
      this.identityView.showCard(loaded.bundle.station.identity, entry.label, this.s.lang);
      this.s.loaded = loaded;
      this.s.router = createRouter(loaded.bundle, { allowUnverified: PRIVATE_BUILD });
      this.s.search = createSearchIndex(loaded.bundle);
      const ready = await this.explorer.loadStation(loaded, this.s.router);
      if (!current()) { this.removeBootCard(); return; }
      this.identityView.hideCard();
      if (!ready) { if (this.coldOpen) { this.dismissColdOpen(); this.panelFold.open(); } return; }
      this.ui.minimap.setStation(loaded.bundle, this.s.lang);
      this.toast(this.explorer.sceneError ? `${this.t.sceneFallback}: ${this.explorer.sceneError}` : "", this.explorer.sceneError ? 6000 : 0);
      // Beneath the search fields (the toast fades): the 3D scene failed and the line map is shown instead.
      if (this.explorer.sceneError) this.mascotSay({ kind: "scene_fallback" }, this.ui.panel);
    } catch (err) {
      if (!current()) { this.removeBootCard(); return; }
      if (this.coldOpen) { this.dismissColdOpen(); this.panelFold.open(); }
      this.s.loaded = null;
      this.s.router = null;
      this.s.search = null;
      this.identityView.hideCard();
      this.showLoadError(err);
      return;
    }
    this.stationReady = true;
    this.ui.railBtn.hidden = railDemoLink(entry.key) === null;
    const pois = this.s.loaded.bundle.pois;
    const from = pois.find((p) => p.id === fromId);
    const to = pois.find((p) => p.id === toId);
    if (from) this.s.origin = { kind: "poi", poi: from };
    if (to) this.s.destination = to;
    const pair = this.coldOpen ? coldOpenPair(entry.key, pois) : null;
    if (pair) {
      this.setOrigin({ kind: "poi", poi: pair.from });
      this.setDestination(pair.to, null, true);
      const first = this.s.polyline[0];
      if (first) {
        const walking = this.explorer.walkFrom(first, spawnHeading(this.s.loaded.bundle, this.s.origin, this.s.polyline));
        if (walking) this.explorer.setOpeningShot(pair.from.id);
        performance.mark("boot-walk");
        this.warmExitDescentOnBoot = walking && pair.from.id === "poi:exit:1";
        this.bootWalkAt = performance.now();
      } else { this.dismissColdOpen(); this.panelFold.open(); }
      if (first) this.panelFold.fold();
    } else {
      if (this.coldOpen) { this.dismissColdOpen(); this.panelFold.open(); }
      if (jump) {
        const bundle = this.s.loaded.bundle;
        const nodeId = jump === "sunshine" ? "sunshine-city-west-plaza" : "c_g2";
        const position = bundle.nodes.find((node) => node.id === nodeId)!.position;
        const heading = jump === "sunshine"
          ? spawnHeading(null, null, [
            position,
            bundle.nodes.find((node) => node.id === "sunshine-city-alpa")!.position,
          ])
          : OPENING_SHOTS[nodeId]!.desktop.heading;
        // Leave room above the gates for the overhead Central 2 sign.
        const walking = jump === "central"
          ? this.explorer.walkFrom({ x: position.x, y: position.y - 1.3, z: position.z! }, heading)
          : this.explorer.walkFromNode(bundle, nodeId, heading);
        if (!walking) {
          this.showLoadError(new Error(`Cannot start free walk at ${nodeId}`));
          return;
        }
        if (jump === "central") this.explorer.setOpeningShot(nodeId);
        this.panelFold.fold();
      }
      this.refreshAll();
      this.updateUrl();
    }
  }

  private dismissColdOpen(): void {
    this.explorer.setOpeningShot(null);
    this.removeBootCard();
    if (!this.coldOpen) return;
    this.coldOpen = false;
    this.explorer.coldOpenStreet = false;
    this.explorer.coldOpenStreetEnding = true;
    this.root.classList.remove("cold-opening");
    const card = this.root.querySelector<HTMLElement>(".cold-open");
    if (card) card.hidden = true;
    this.updateUrl();
  }

  /** Short playable JR Saikyo demo: a ride scene, not a surveyed station-to-platform path. */
  private startRailRide(): void {
    if (!this.stationReady || this.railRide) return;
    const link = railDemoLink(this.s.entry?.key ?? "");
    const destination = this.s.entries.find((e) => e.key === link?.to);
    if (!link || !destination) return;
    try {
      this.railRide = new RailRideDemo(
        this.root, link, this.s.lang,
        async () => {
          await this.openStation(destination, undefined, undefined, true);
          if (!this.stationReady || this.s.entry?.key !== destination.key || !this.s.loaded) return false;
          // Arrive at a known playable station spawn, NOT at an invented JR platform coordinate.
          const node = this.s.loaded.bundle.spawnNodeIds?.[0];
          if (node) this.explorer.walkFromNode(this.s.loaded.bundle, node, spawnHeading(this.s.loaded.bundle, { kind: "node", nodeId: node }, []));
          return true;
        },
        () => { this.railRide = null; },
      );
    } catch (error) {
      this.railRide?.dispose();
      this.railRide = null;
      this.toast(String(error), 5000);
    }
  }

  private showLoadError(err: unknown): void {
    this.ui.sheet.innerHTML = "";
    const box = el("div", "card error");
    box.append(el("h2", undefined, this.t.validationFailed));
    if (err instanceof StationLoadError) {
      const list = el("ul", "issues");
      for (const i of err.issues.filter((x) => x.level === "error").slice(0, 30)) list.append(el("li", undefined, `${i.code} · ${i.ref ?? ""} · ${i.message}`));
      box.append(list);
    } else box.append(el("pre", undefined, String(err)));
    this.ui.sheet.append(box);
    this.ui.sheet.classList.add("open");
    this.toast("");
    // A sibling of the error card; the card announces nothing, so the mascot line is the announcement.
    this.mascotSay({ kind: "load_error" }, this.ui.sheet);
  }

  /** Once both ends are chosen, fold options away (phone layout uses this to free the 3D view). */
  private updatePanelCollapse(): void {
    const ready = Boolean(this.s.origin && this.s.destination);
    this.ui.panel.classList.toggle("collapsed", ready && !this.panelExpanded);
    this.ui.more.classList.toggle("hidden", !ready);
    this.ui.more.textContent = this.panelExpanded ? "︿" : "⋯";
    this.ui.more.setAttribute("aria-expanded", String(this.panelExpanded));
  }

  private refreshAll(): void {
    this.updatePanelCollapse();
    this.renderIdentity();
    this.renderCredit();
    const b = this.s.loaded?.bundle;
    this.renderBanner(b);
    this.renderCategoryFilter(b);
    this.renderSpawnChips(b);
    this.renderProfile();
    // The lists show the previous language / selection: drop them.
    this.closeResults("from");
    this.closeResults("to");
    this.ui.fromInput.value = this.originLabel();
    this.ui.toInput.value = this.destinationLabel();
    this.editingSearch.from = this.editingSearch.to = false;
    this.renderEndpointNote(this.ui.fromNote, this.s.origin?.kind === "poi" ? this.s.origin.poi : null);
    this.renderEndpointNote(this.ui.toNote, this.s.destination);
    if (b) this.explorer.showPois(b, (p) => poiLabel(b, p, this.s.lang, this.t),
      [this.s.destination?.id, this.s.origin?.kind === "poi" ? this.s.origin.poi.id : undefined].filter(Boolean) as string[], this.s.destination?.id);
    this.computeRoute();
    this.syncPanelMascot();
  }

  /**
   * The search category filter (#213): "all" plus the categories this station's bundle actually has, in a
   * fixed order. A category the station does not have is never offered; a leftover filter is dropped.
   */
  private renderCategoryFilter(b: StationBundle | undefined): void {
    const select = this.ui.categoryFilter;
    const categories = b ? categoriesIn(b.pois) : [];
    if (this.s.filter !== null && this.s.filter !== "barrier_free" && !categories.includes(this.s.filter)) this.s.filter = null;
    select.replaceChildren();
    const all = el("option", undefined, this.t.categoryAll);
    all.value = "";
    select.append(all);
    const barrierFree = el("option", undefined, this.t.barrierFree);
    barrierFree.value = "barrier_free";
    select.append(barrierFree);
    for (const c of categories) {
      const o = el("option", undefined, this.t.categoryNames[c] ?? c);
      o.value = c;
      select.append(o);
    }
    select.value = this.s.filter ?? "";
    select.hidden = categories.length === 0;
  }

  private renderBanner(b: StationBundle | undefined): void {
    this.ui.banner.innerHTML = "";
    if (!b) return;
    const synthetic = b.station.synthetic;
    this.ui.banner.className = `banner ${synthetic ? "warn" : "info"}`;
    this.ui.banner.textContent = synthetic ? this.t.synthetic : this.t.realCandidate;
    const fresh = b.coverage.freshness;
    if (fresh) this.ui.banner.append(el("span", "muted", ` · ${this.t.freshness} ${fresh}`));
    this.ui.banner.append(el("span", "muted", ` · ${this.t.noIndoorPositioning}`));
    // Only a station whose scene draws its own signs from the graph is told that they mark no surveyed position.
    if (this.sceneSignsFromGraph()) this.ui.banner.append(el("span", "muted", ` · ${this.t.generatedSigns}`));
  }

  /** The loaded scene declares that its wayfinding signs are GTEki's own, generated from the graph (#203 B14). */
  private sceneSignsFromGraph(): boolean {
    const scene = this.s.loaded?.scene as { generatedSignageFromGraph?: unknown } | null | undefined;
    return !this.explorer.sceneError && scene?.generatedSignageFromGraph === true;
  }

  private renderSpawnChips(b: StationBundle | undefined): void {
    this.ui.spawnChips.innerHTML = "";
    if (!b || !this.stationReady) return;
    const ids = b.spawnNodeIds ?? [];
    for (const id of ids.slice(0, 6)) {
      const label = this.nodeLabel(b, id);
      const chip = el("button", "chip", `${this.t.startHere}: ${label}`);
      chip.addEventListener("click", () => this.setOrigin({ kind: "node", nodeId: id, label }));
      this.ui.spawnChips.append(chip);
    }
    if (this.explorer.currentMode !== "overview") {
      const chip = el("button", "chip accent", this.t.avatarHere);
      chip.addEventListener("click", () => this.originFromAvatar());
      this.ui.spawnChips.append(chip);
    }
  }

  private renderProfile(): void {
    this.ui.profile.innerHTML = "";
    const add = (key: keyof State["profile"], label: string) => {
      const chip = el("button", `chip toggle${this.s.profile[key] ? " on" : ""}`, label);
      chip.setAttribute("aria-pressed", String(this.s.profile[key]));
      chip.addEventListener("click", () => { this.s.profile[key] = !this.s.profile[key]; this.renderProfile(); this.computeRoute(); });
      this.ui.profile.append(chip);
    };
    add("stepFree", this.t.stepFree);
    add("unpaidOnly", this.t.unpaidOnly);
    add("strictHours", this.t.strictHours);
  }

  // ---- Search ----------------------------------------------------------------------

  private positionSearchFilters(): void {
    const { fields, filterRow } = this.ui;
    if (this.s.entry?.key === "ikebukuro" && typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches) {
      fields.before(filterRow);
    } else {
      fields.after(filterRow);
    }
  }

  private poiName(p: Poi): string {
    if (this.s.entry?.key === "ikebukuro" && this.s.lang === "en" && p.category === "exit" && this.s.loaded) {
      return poiLabel(this.s.loaded.bundle, p, this.s.lang, this.t);
    }
    return pick(p.names, this.s.lang) || p.id;
  }

  private nodeLabel(b: StationBundle, nodeId: string): string {
    return nodeLabel(b, nodeId, this.s.lang, this.t);
  }

  /** A picked endpoint that is search-only shows its note (e.g. "as of 2020; current status unknown") under the field. */
  private provisionalExit(poi: Poi | null): Poi | undefined {
    if (!poi || poi.connectorNodeIds.length || this.s.entry?.key !== "shinjuku") return undefined;
    const exitId = nearestModeledExits[poi.id];
    return this.s.loaded?.bundle.pois.find(p => p.id === exitId);
  }

  private provisionalNote(): string {
    return this.s.lang === "ja" ? "暫定：最寄りのモデル内出口まで。店舗入口は未確認。" : "Provisional: nearest modeled exit; store entrance unverified.";
  }

  private renderEndpointNote(box: HTMLParagraphElement, poi: Poi | null): void {
    const note = this.provisionalExit(poi) ? this.provisionalNote() : poi && poi.connectorNodeIds.length === 0 ? poiNoteText(poi, this.s.lang) : null;
    // An approximate point says so beside the note: its floor is unverified and the ± radius is not for directions (#463).
    const floor = poi?.approximatePosition ? this.floorLabel(poi) : null;
    const approximate = poi ? this.approximateText(poi) : null;
    const description = poi?.descriptions?.find((d) => d.lang === this.s.lang)?.text;
    const text = [description, floor, note, approximate].filter(Boolean).join(" · ");
    box.textContent = text;
    box.hidden = text === "";
  }

  /**
   * A shop's printed hours (OD-32): the page's own wording, then the date GT-Eki read it, the may-have-changed
   * label and the official page. Hidden when the page
   * printed nothing (status UNKNOWN) or the reading is older than HOURS_MAX_AGE_DAYS, so an old timetable is
   * never shown as if it were current.
   */
  private hoursBlock(poi: Poi | null): HTMLElement | null {
    const hours = poi?.hours;
    const now = new Date();
    const text = printedHours(hours, now);
    if (!hours || !text) return null;
    const box = el("div", "poi-hours");
    const source = el("a", "hours-source", this.t.hoursSource);
    source.href = hours.sourceUrl;
    source.target = "_blank";
    source.rel = "noopener noreferrer";
    const asOf = el("p", "muted hours-asof", `${this.t.hoursAsOf(hours.retrievedAt)} · `);
    asOf.append(source);
    box.append(el("p", "hours-text", text), asOf);
    // Over HOURS_STALE_DAYS old: still shown, but the card says the reading is old (OD-32).
    if (hoursStale(hours, now)) box.append(el("p", "hours-stale", this.t.hoursStale(HOURS_STALE_DAYS)));
    return box;
  }

  /** The floor label for display; an approximate POI's floor is a label match, not a surveyed floor (#463). */
  private floorLabel(poi: Poi): string | null {
    if (!poi.floorId) return null;
    const label = floorDisplayName(this.s.loaded?.bundle.floors.find((f) => f.id === poi.floorId), this.s.lang);
    return poi.approximatePosition ? this.t.floorUnverified(label) : label;
  }

  /** The search-display line for an approximate position, its ± radius rounded up to a whole metre (#463). */
  private approximateText(poi: Poi): string | null {
    return poi.approximatePosition ? this.t.approximatePosition(Math.ceil(poi.approximatePosition.uncertaintyM)) : null;
  }

  private originLabel(): string {
    const o = this.s.origin;
    if (!o) return "";
    return o.kind === "poi" ? this.poiName(o.poi) : o.label;
  }

  /** The destination field and route-card title: the store, or "store — brand（floor）" after a tenant pick. */
  private destinationLabel(): string {
    const d = this.s.destination;
    if (!d) return "";
    const tenant = this.s.destinationTenant;
    return tenant ? tenantDestinationTitle(this.poiName(d), tenantLabel(tenant, this.s.lang), this.s.lang, this.t) : this.poiName(d);
  }

  /** A tenant of the loaded bundle by id (the result list may outlive a station switch). */
  private findTenant(id: string): Tenant | null {
    return this.s.loaded?.bundle.tenants?.find((t) => t.id === id) ?? null;
  }

  private loadOtherDirectories(): void {
    for (const entry of this.s.entries) {
      if (entry.synthetic || entry.key === this.s.entry?.key || this.directories.has(entry.key)) continue;
      this.directories.set(entry.key, null);
      void entry.loadDirectory().then((bundle) => {
        const search = createSearchIndex(bundle);
        this.directories.set(entry.key, { bundle, search });
        const q = this.ui.toInput.value.trim();
        if (this.s.filter === "barrier_free") return;
        const categories = this.s.filter ? [this.s.filter] : undefined;
        if (document.activeElement !== this.ui.toInput || !this.combo.to.open || !q || entry.key === this.s.entry?.key ||
          !search.search(q, { limit: bundle.pois.length, lang: this.s.lang, categories }).some((hit) => hit.tenant)) return;
        const previous = this.ui.toResults.querySelectorAll<HTMLElement>('[role="option"]')[this.combo.to.active];
        const poiId = previous?.dataset.poi;
        const station = previous?.dataset.station ?? this.s.entry?.key;
        this.renderResults("to");
        const rows = [...this.ui.toResults.querySelectorAll<HTMLElement>('[role="option"]')];
        const active = poiId ? rows.findIndex((row) => row.dataset.poi === poiId &&
          (row.dataset.station ?? this.s.entry?.key) === station) : -1;
        this.setCombo("to", { ...this.combo.to, active });
      }).catch(() => { /* An unavailable directory is silently skipped for this app session. */ });
    }
  }

  private renderResults(which: "from" | "to"): void {
    const input = which === "from" ? this.ui.fromInput : this.ui.toInput;
    const box = which === "from" ? this.ui.fromResults : this.ui.toResults;
    this.closeResults(which);
    if (!this.s.search || !this.s.loaded) return;
    const q = input.value.trim();
    const barrierFree = this.s.filter === "barrier_free";
    const category = this.s.filter === "barrier_free" ? null : this.s.filter;
    const categories = category ? [category] : undefined;
    // The field can show a localized or decorated label that is not indexed.
    const picked = this.editingSearch[which] ? null
      : which === "to" ? this.s.destination : this.s.origin?.kind === "poi" ? this.s.origin.poi : null;
    const tenant = which === "to" ? this.s.destinationTenant : null;
    const pickedHit: SearchHit | null = picked ? {
      poi: picked, score: 0, matched: "", routable: picked.connectorNodeIds.length > 0,
      tenant: tenant ? { id: tenant.id, ...tenantLabel(tenant, this.s.lang) } : undefined,
    } : null;
    const nearby = barrierFree ? barrierFreeResults(this.s.loaded.bundle, this.s.search, this.s.router, this.s.origin, picked ? "" : q, this.s.lang, this.profile())
      .filter((hit) => !picked || hit.poi === picked) : null;
    const groups = q || barrierFree ? null : emptySuggestions(this.s.loaded.bundle.pois, which, {
      filter: category, recentIds: readRecent(safeStorage(), this.s.entry!.key),
      limit: this.s.openNow ? this.s.loaded.bundle.pois.length : undefined,
    });
    const groupHeaders = new Map<number, string>();
    let suggestionIndex = 0;
    for (const group of groups ?? []) {
      groupHeaders.set(suggestionIndex, group.key === "recent"
        ? this.t.suggestRecent
        : which === "from" ? this.t.suggestPopularFrom : this.t.suggestPopularTo);
      suggestionIndex += group.pois.length;
    }
    let hits: (SearchHit & { station?: StationEntry; directory?: StationBundle })[] = nearby ?? (pickedHit
      ? (category && category !== pickedHit.poi.category ? [] : [pickedHit]) : q
      // Open now filters after ranking, so it ranks every candidate: a closed shop must not use up the list (#724 review).
      ? this.s.search.search(q, { limit: this.s.openNow ? this.s.loaded.bundle.pois.length : 8, lang: this.s.lang, categories })
      : (groups ?? []).flatMap((group) => group.pois.map((poi) => ({ poi, score: 0, matched: "", routable: true }))));
    hits = hits.map(h => this.provisionalExit(h.poi) ? { ...h, routable: true } : h);
    const statuses = new Map<string, ReturnType<typeof openNow>>();
    const now = new Date();
    // Closed shops are dropped while Open now is on; the other-category count below drops them too.
    const notClosed = (h: SearchHit) => !this.s.openNow || h.poi.category !== "shop" || openNow(h.poi.hours, now) !== "closed";
    if (this.s.openNow && !barrierFree) {
      for (const h of hits) if (h.poi.category === "shop") statuses.set(h.poi.id, openNow(h.poi.hours, now));
      hits = hits.filter((h) => statuses.get(h.poi.id) !== "closed");
      const shops = hits.filter((h) => h.poi.category === "shop")
        .sort((a, b) => Number(statuses.get(a.poi.id) === "unknown") - Number(statuses.get(b.poi.id) === "unknown"));
      let shopIndex = 0;
      hits = hits.map((h) => h.poi.category === "shop" ? shops[shopIndex++]! : h).slice(0, 8);
      // Rebuild suggestion headings after filtering/reordering, so they still describe their rows.
      groupHeaders.clear();
      let previous: string | undefined;
      hits.forEach((h, i) => {
        const group = groups?.find((g) => g.pois.some((p) => p.id === h.poi.id));
        const title = group && (group.key === "recent" ? this.t.suggestRecent
          : which === "from" ? this.t.suggestPopularFrom : this.t.suggestPopularTo);
        if (title && title !== previous) groupHeaders.set(i, title);
        previous = title;
      });
    }
    if (which === "to" && q && !pickedHit && !barrierFree) {
      for (const entry of this.s.entries) {
        if (entry.synthetic || entry.key === this.s.entry?.key) continue;
        const directory = this.directories.get(entry.key);
        if (!directory) continue;
        // Same Open now rule as the local rows: closed shops dropped, open before unknown, then the first three.
        const unknownLast = (hit: SearchHit) => Number(this.s.openNow && hit.poi.category === "shop" && openNow(hit.poi.hours, now) === "unknown");
        const brands = directory.search.search(q, { limit: directory.bundle.pois.length, lang: this.s.lang, categories })
          .filter((hit) => hit.tenant && notClosed(hit))
          .sort((x, y) => unknownLast(x) - unknownLast(y)).slice(0, 3);
        if (!brands.length) continue;
        groupHeaders.set(hits.length, this.t.otherStationHeader(entry.label));
        hits.push(...brands.map((hit) => ({ ...hit, station: entry, directory: directory.bundle })));
      }
    }
    this.ui.live.announce(searchLiveMessage(this.t, hits.length));
    if (hits.length === 0) {
      // Nothing in the filtered category: say how many the other categories have, and offer to drop the filter.
      const elsewhere = q && this.s.filter
        ? pickedHit ? Number(notClosed(pickedHit))
          : this.s.search.search(q, { limit: this.s.openNow ? this.s.loaded.bundle.pois.length : 8, lang: this.s.lang }).filter(notClosed).slice(0, 8).length
        : 0;
      const none = el("div", "result empty", this.t.noResults);
      if (elsewhere > 0) {
        none.setAttribute("role", "presentation");
        const label = this.t.otherCategoryHits(elsewhere === 8 ? "8+" : String(elsewhere));
        const all = el("button", "result other-categories", label);
        applyAria(all, optionAria(COMBO_CLOSED, box.id, 0, label));
        all.addEventListener("mousedown", (e) => e.preventDefault());
        all.addEventListener("click", () => {
          this.s.filter = null;
          this.ui.categoryFilter.value = "";
          this.renderResults(which);
        });
        box.append(none, all);
      } else {
        none.setAttribute("role", "option");
        none.setAttribute("aria-disabled", "true");
        box.append(none);
      }
      this.mascotSay({ kind: "search_empty" }, box);
      this.setCombo(which, { open: true, count: elsewhere > 0 ? 1 : 0, active: -1 });
      return;
    }
    hits.forEach((h, i) => {
      const groupHeader = groupHeaders.get(i);
      if (groupHeader) {
        const header = el("div", "result-group", groupHeader);
        header.setAttribute("role", "presentation");
        header.setAttribute("aria-hidden", "true");
        box.append(header);
      }
      const b = el("button", `result cat-${h.poi.category}${h.routable ? "" : " disabled"}`);
      b.dataset.poi = h.poi.id;
      if (h.station) b.dataset.station = h.station.key;
      const dot = el("span", "dot");
      dot.setAttribute("aria-hidden", "true");
      const name = el("span", "result-name", this.poiName(h.poi));
      const meta = el("span", "result-meta");
      const floor = this.floorLabel(h.poi);
      const searchOnly = isUnlocatedShop(h.poi) ? this.t.shopSearchOnly : this.t.searchOnly;
      // A brand from the store's own directory (#419) replaces the store floor: the printed floor is the useful one.
      const description = h.poi.descriptions?.find((d) => d.lang === this.s.lang)?.text;
      const tags = h.tenant
        ? tenantResultTags(h, this.s.lang, this.t)
        : [floor, h.matched && h.matched !== name.textContent && h.matched !== description ? `“${h.matched}”` : null].filter(Boolean) as string[];
      const distance = nearby?.[i];
      if (distance) {
        if (!floor) {
          const floorIds = new Set(this.s.loaded!.bundle.nodes.filter((n) => h.poi.connectorNodeIds.includes(n.id)).map((n) => n.floorId));
          tags.unshift([...floorIds].map((id) => floorDisplayName(this.s.loaded!.bundle.floors.find((f) => f.id === id), this.s.lang)).join(" / ") || this.t.floorUnknown);
        }
        tags.push(distance.distanceM === null ? this.t.distanceUnknown : distance.distanceKind === "route"
          ? this.t.routeDistance(Math.round(distance.distanceM)) : this.t.straightDistance(Math.round(distance.distanceM)));
        if (distance.connectsToGate) tags.push(this.t.connectsToGate);
      }
      if (this.s.openNow && h.poi.category === "shop")
        tags.push((statuses.get(h.poi.id) ?? openNow(h.poi.hours, now)) === "open" ? this.t.openNowOpen : this.t.hoursUnknown);
      if (!h.routable) tags.push(searchOnly);
      meta.textContent = tags.join(" · ");
      // The directory is unverified: say since when it was checked, as a second line.
      const checkedDate = h.tenant ? tenantCheckedDate((h.directory ?? this.s.loaded?.bundle)?.tenants, h.tenant.id) : null;
      const asOf = h.tenant && checkedDate ? this.t.tenantAsOf(checkedDate) : null;
      b.append(dot, name, meta);
      if (description) b.append(el("span", "result-note", description));
      if (asOf) b.append(el("span", "result-asof", asOf));
      // A search-only POI's note (e.g. a 2020 status word in the copied name) is shown beside it, not only in routes.
      // A routable store whose route ends at a station gate says so, and carries its note too (#213).
      const arrival = h.routable ? arrivalPrecision(h.poi) : null;
      const note = this.provisionalExit(h.poi) ? this.provisionalNote() : h.routable && !arrival ? null : poiNoteText(h.poi, this.s.lang);
      const tie = arrival ? this.t.merchant.precision[arrival]
        : !h.routable && h.poi.category === "shop" ? this.t.merchant.precision.unverified : null;
      if (tie) b.append(el("span", "result-note", tie));
      if (note) b.append(el("span", "result-note", note));
      // An approximate point is search display only: show the ± radius and that it is not used for directions (#463).
      const approximate = this.approximateText(h.poi);
      if (approximate) b.append(el("span", "result-approx", approximate));
      // The accessible name carries the visible tags, the as-of line, the tie label, the note and the approximate warning.
      applyAria(b, optionAria(COMBO_CLOSED, box.id, i, [...(h.station ? [this.t.otherStationHeader(h.station.label)] : []), name.textContent, ...(description ? [description] : []), ...tags, ...(asOf ? [asOf] : []), ...(tie ? [tie] : []), ...(note ? [note] : []), ...(approximate ? [approximate] : [])].join(", ")));
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", async () => {
        this.closeResults(which);
        input.blur();
        if (h.station) {
          await this.openStation(h.station, null, h.poi.id);
          const destination = this.s.destination;
          if (this.s.entry?.key === h.station.key && destination?.id === h.poi.id && h.tenant)
            this.setDestination(destination, this.findTenant(h.tenant.id));
          return;
        }
        const key = this.s.entry?.key;
        if (key) writeRecent(safeStorage(), key, pushRecent(readRecent(safeStorage(), key), h.poi.id));
        // A brand is not a destination of its own: the store carries the route (#419).
        if (which === "from") this.setOrigin({ kind: "poi", poi: h.poi });
        else this.setDestination(h.poi, h.tenant ? this.findTenant(h.tenant.id) : null);
      });
      box.append(b);
    });
    // The examples name other categories, so they are left out under a category filter.
    if (!q && !this.s.filter) {
      const examples = exampleQueries(this.s.loaded.bundle.pois, this.s.lang, this.t.toiletWord);
      if (examples.length) {
        const hint = el("div", "result-hint", this.t.suggestTry(examples.join(this.s.lang === "ja" ? "、" : ", ")));
        hint.setAttribute("role", "presentation");
        box.append(hint);
      }
    }
    this.setCombo(which, { open: true, count: hits.length, active: -1 });
  }

  /** Close one results list (focus is left alone). */
  private closeResults(which: "from" | "to"): void {
    this.setCombo(which, COMBO_CLOSED);
  }

  /**
   * The one place the popup and its ARIA state are kept in step: store the state, drop the options of a
   * closed list (`.results:empty` hides the box), set the listbox role and the input's
   * aria-expanded / aria-activedescendant, and mark the active option. Visible popup <=> aria-expanded.
   */
  private setCombo(which: "from" | "to", st: ComboState): void {
    const state = normalizeCombo(st);
    this.combo[which] = state;
    const input = which === "from" ? this.ui.fromInput : this.ui.toInput;
    const box = which === "from" ? this.ui.fromResults : this.ui.toResults;
    if (!state.open) {
      // Every close (Escape included) frees the mascot first, so a search_empty line never outlives its list.
      this.releaseMascot(box);
      box.replaceChildren();
    }
    const role = listboxRole(state);
    if (role) box.setAttribute("role", role);
    else box.removeAttribute("role");
    applyAria(input, inputAria(state, box.id));
    box.querySelectorAll('[role="option"]').forEach((o, i) => o.setAttribute("aria-selected", String(i === state.active)));
    if (state.active >= 0) {
      const opt = box.querySelectorAll<HTMLElement>('[role="option"]')[state.active];
      if (opt && typeof opt.scrollIntoView === "function") opt.scrollIntoView({ block: "nearest" });
    }
    this.syncPanelMascot();
  }

  /**
   * The mascot's two panel states. start_hint (dog, under the fields) shows while the station is ready with no
   * destination, no route and no results list open; the first-run card shares that gate. The mascot never
   * displaces another line. scene_fallback is only re-said here so it follows the language.
   */
  /** Set once the first-run card is closed or used; covers a session where storage cannot keep the flag. */
  private firstRunDismissed = false;

  private syncPanelMascot(): void {
    const m = this.ui.mascot;
    const want = this.stationReady && !this.s.destination && !this.s.route && !this.combo.from.open && !this.combo.to.open;
    const pair = this.s.loaded ? demoPair(this.s.loaded.key, this.s.loaded.bundle.pois) : null;
    this.ui.firstRun.hidden = !(want && !this.firstRunDismissed && shouldShowFirstRun(safeStorage()));
    this.ui.firstRunTry.hidden = !pair;
    const key = m.info().lineKey;
    if (key === "scene_fallback") { this.mascotSay({ kind: "scene_fallback" }, this.ui.panel); return; }
    if (want && (key === null || key === "start_hint")) {
      this.mascotSay({ kind: "start_hint" }, this.ui.panel, this.ui.spawnChips);
    } else if (!want && key === "start_hint") {
      m.clear();
      m.setResident(false);
    }
  }

  /** Endpoints must come from the station that is loaded now (a stale result list may still be clickable). */
  private ownsPoi(p: Poi): boolean {
    return this.stationReady && (this.s.loaded?.bundle.pois.includes(p) ?? false);
  }

  private setOrigin(o: Origin): void {
    if (!this.stationReady) return;
    if (o.kind === "poi" && !this.ownsPoi(o.poi)) return;
    if (o.kind === "node" && !this.s.loaded?.bundle.nodes.some((n) => n.id === o.nodeId)) return;
    this.s.origin = o;
    this.refreshAll();
    this.updateUrl();
  }

  /** `tenant` is set only when the destination was picked through a store's brand directory (#419). */
  private setDestination(p: Poi, tenant: Tenant | null = null, auto = false): void {
    if (!this.ownsPoi(p)) return;
    if (!auto) {
      this.firstRunDismissed = true;
      markFirstRunDone(safeStorage());
    }
    this.s.destination = p;
    this.s.destinationTenant = tenant;
    this.refreshAll();
    this.updateUrl();
  }

  private swap(): void {
    const o = this.s.origin;
    const d = this.s.destination;
    this.s.destination = o?.kind === "poi" ? o.poi : null;
    // The previous destination's brand does not describe the new one.
    this.s.destinationTenant = null;
    this.s.origin = d ? { kind: "poi", poi: d } : null;
    this.refreshAll();
    this.updateUrl();
  }

  /** The origin as a POI a reversed route can end at: a POI origin, or a graph-node origin that is a POI's connector. */
  private originPoi(): Poi | null {
    const o = this.s.origin;
    if (!o) return null;
    return o.kind === "poi" ? o.poi : (this.s.loaded?.bundle.pois.find((p) => p.connectorNodeIds.includes(o.nodeId)) ?? null);
  }

  /** After arrival: back to the overview with origin and destination swapped and the route recomputed. */
  private reverseRoute(): void {
    const from = this.originPoi();
    const to = this.s.destination;
    if (!from || !to) return;
    this.leaveGuide();
    this.s.origin = { kind: "poi", poi: to };
    this.s.destination = from;
    this.s.destinationTenant = null;
    this.refreshAll();
    this.updateUrl();
  }

  /** After arrival: back to the overview with the destination search focused (its text selected, so typing replaces it). */
  private searchAgain(): void {
    this.leaveGuide();
    this.ui.toInput.focus();
    this.ui.toInput.select();
  }

  private leaveGuide(): void {
    this.explorer.stopGuide();
    this.explorer.frameAll();
  }

  /** Nearest graph node to the avatar (on the avatar's level band). Virtual, never GPS. */
  private originFromAvatar(): void {
    // The avatar belongs to the scene: until the new station's scene is up it still stands in the old one.
    const b = this.stationReady ? this.s.loaded?.bundle : undefined;
    if (!b) return;
    const a = this.explorer.avatarEnu;
    let best: { id: string; d: number } | null = null;
    for (const n of b.nodes) {
      const z = n.position.z ?? n.renderZ ?? b.floors.find((f) => f.id === n.floorId)?.renderElevationM ?? 0;
      if (Math.abs(z - a.z) > 2.5) continue;
      const d = Math.hypot(n.position.x - a.x, n.position.y - a.y);
      if (d < 25 && (!best || d < best.d)) best = { id: n.id, d };
    }
    if (best) this.setOrigin({ kind: "node", nodeId: best.id, label: `${this.t.avatarHere} → ${this.nodeLabel(b, best.id)}` });
  }

  private updateUrl(): void {
    const p = new URLSearchParams(location.search);
    if (p.get("station") !== this.s.entry?.key || this.s.origin || this.s.destination) p.delete("jump");
    if (this.s.entry) p.set("station", this.s.entry.key);
    if (this.coldOpen) { p.delete("from"); p.delete("to"); history.replaceState(null, "", `${location.pathname}?${p.toString()}`); return; }
    if (this.s.origin?.kind === "poi") p.set("from", this.s.origin.poi.id); else p.delete("from");
    if (this.s.destination) p.set("to", this.s.destination.id); else p.delete("to");
    history.replaceState(null, "", `${location.pathname}?${p.toString()}`);
  }

  // ---- Routing ---------------------------------------------------------------------

  private profile(): RouteProfile {
    // Station-local time: both supported stations are in Asia/Tokyo.
    const tokyo = stationClock(new Date(), STATION_TIME_ZONE);
    return {
      fare: this.s.profile.unpaidOnly ? "unpaid_only" : "ticketed",
      stepFree: this.s.profile.stepFree,
      hours: this.s.profile.strictHours ? "require_known" : "warn_unknown",
      at: { weekday: tokyo.weekday, minutes: tokyo.minutes },
      today: tokyo.date,
      timeZone: STATION_TIME_ZONE,
    };
  }

  private computeRoute(): void {
    const { router, loaded, origin, destination } = this.s;
    this.s.route = null;
    this.s.noPath = null;
    this.s.polyline = [];
    this.s.instructions = [];
    this.seibuGuide = false;
    this.explorer.clearRoute();
    this.ui.minimap.setRoute(null, null);
    if (!router || !loaded || !origin || !destination) { this.renderSheet(); return; }
    // One multi-source query: the router ranks entrances by its own cost and keeps "already there";
    // routeBetween also applies the fare policy to the POIs themselves.
    const profile = this.profile();
    const originExit = origin.kind === "poi" ? this.provisionalExit(origin.poi) : undefined;
    const destinationExit = this.provisionalExit(destination);
    const routeOrigin = originExit ? { kind: "poi" as const, poi: { ...originExit, connectorNodeIds: originExit.connectorNodeIds } } : origin;
    const routeDestination = destinationExit ? { ...destination, connectorNodeIds: destinationExit.connectorNodeIds } : destination;
    const best: RouteResult | RouteFailure = routeBetween(router, routeOrigin, routeDestination, profile);
    this.s.route = best;
    // Only after a no_path: re-ask with the user's own options relaxed to say which one refused.
    if (!best.ok && best.reason === "no_path") this.s.noPath = explainNoPathBetween(router, loaded.bundle, routeOrigin, routeDestination, profile);
    const tieStatus = this.stepFreeTieStatus();
    const failureText = tieStatus && tieStatus !== "stepFreeTie" ? this.t.merchant[tieStatus]
      : this.s.noPath ? noPathView(this.t, this.s.noPath)?.text
      : !best.ok && best.reason === "unknown_goal" && isUnlocatedShop(destination) ? this.t.shopNoRoute : undefined;
    this.ui.live.announce(routeLiveMessage(this.t, best, failureText));
    if (best.ok) {
      // Baked navmesh paths are public-graph data: the private build keeps its graph polylines (gteki-private#4).
      const nav = PRIVATE_BUILD ? null : this.explorer.navmeshRoutePaths();
      this.s.polyline = routePolyline(loaded.bundle, best, this.explorer.connectorRoutePaths(), nav?.edges, nav?.joins);
      if (!this.s.polyline.length) {
        this.s.route = { ok:false, reason:"no_path", message:"No continuous navmesh guide path" };
        this.ui.live.announce(routeLiveMessage(this.t, this.s.route));
        this.renderSheet();
        return;
      }
      this.s.instructions = describeRoute(loaded.bundle, best, this.s.lang, destinationExit ?? destination, origin.kind === "poi" ? origin.poi : undefined);
      if (destinationExit) {
        const arrival = this.s.instructions.at(-1)!;
        const separator = this.s.lang === "ja" ? "。" : ". ";
        arrival.text = this.t.arrivedAt(this.poiName(destinationExit)) + separator + this.provisionalNote();
      }
      this.s.activeInstruction = 0;
      this.escalatorSpans = guidePaceSpans(this.s.polyline, best.steps, []).filter((span) => span.mode === "escalator");
      this.explorer.showRoute(this.s.polyline, this.escalatorSpans);
      this.ui.minimap.setRoute({ points: this.s.polyline, steps: best.steps }, destination);
      if (this.explorer.currentMode === "overview") this.explorer.focusPoints(this.s.polyline);
      if (loaded.key === "ikebukuro" && this.explorer.previewNext && destination.id === "shop-ikb-seibu-honten" && best.nodeIds.at(-1) === "sp_e") {
        this.addSeibuPreview(loaded.bundle, best);
      }
    }
    this.renderSheet();
  }

  private addSeibuPreview(bundle: StationBundle, route: RouteResult): void {
    const approach = this.s.polyline.at(-1)!;
    const arrival = this.s.instructions.at(-1)!;
    this.seibuGuide = true;
    arrival.text = this.t.seibuApproachEnd;
    if (route.profile.stepFree || this.explorer.sceneError) return;

    const stepIndex = route.steps.length;
    const waypoints = ["door0", "inside0", "approach0", "aisle"].map((part): PolylinePoint => {
      const node = bundle.nodes.find(n => n.id === `depato-seibu-ikebukuro-B1-${part}`)!;
      return { x: node.position.x, y: node.position.y, z: node.position.z!, zKnown: false, floorId: node.floorId, stepIndex };
    });
    const door = waypoints[0]!;
    // Align with the clear centre of the authored doorway from the public passage.
    const preview = this.explorer.previewWalkLeg(approach, [{ ...door, y: door.y + 4 }, ...waypoints]);
    if (!preview) return;
    const end = preview.at(-1)!;
    this.s.polyline = [...this.s.polyline, ...preview];
    arrival.text = this.t.seibuPreviewEnd;
    arrival.toFloorId = end.floorId;
    this.s.instructions.splice(-1, 0, {
      kind: "walk", stepIndexes: [stepIndex], distanceM: polylineLengthM([approach, ...preview]),
      vertical: null, toFloorId: end.floorId, text: this.t.seibuPreviewLeg,
    });
  }

  private renderSheet(): void {
    const sheet = this.ui.sheet;
    this.releaseMascot(sheet);
    sheet.innerHTML = "";
    const r = this.s.route;
    const b = this.s.loaded?.bundle;
    sheet.classList.toggle("open", Boolean(r && b));
    if (r && b) this.fillSheet(sheet, r, b);
    // Opening, closing or resizing the sheet changes the phone's free area: refit an automatic overview (#385).
    this.explorer.refitOverview();
  }

  /** Fill the open route sheet; `renderSheet` owns the open class and the overview refit. */
  private fillSheet(sheet: HTMLElement, r: RouteResult | RouteFailure, b: StationBundle): void {
    const t = this.t;
    if (!r.ok) {
      const card = el("div", "card no-route");
      const view = r.reason === "no_path" && this.s.noPath ? noPathView(t, this.s.noPath) : null;
      const tieStatus = this.stepFreeTieStatus();
      card.append(el("h2", undefined, t.noRoute), el("p", undefined, view?.text ?? noRouteText(t, r, this.s.destination)));
      if (tieStatus && tieStatus !== "stepFreeTie") card.append(el("p", "entrance-unverified", t.merchant[tieStatus]));
      // The picked brand came from an unverified directory (#419): the failed card says when it was checked.
      const asOf = tenantAsOfNote(this.s.destinationTenant, t);
      if (asOf) card.append(el("p", "muted tenant-asof", asOf));
      const origin = this.s.origin?.kind === "poi" ? this.s.origin.poi : null;
      const endpointNote = r.reason === "unknown_goal" ? poiNoteText(this.s.destination, this.s.lang)
        : r.reason === "unknown_start" ? poiNoteText(origin, this.s.lang) : null;
      if (endpointNote) card.append(el("p", "muted", endpointNote));
      // A search-only shop's card still says what its page printed for opening hours (OD-32).
      const hours = this.hoursBlock(this.s.destination);
      if (hours) card.append(hours);
      if (view && view.relax.length > 0) {
        const relax = el("div", "actions");
        const relaxOff = (keys: typeof view.relax) => { for (const k of keys) this.s.profile[k] = false; this.renderProfile(); this.computeRoute(); };
        if (view.all) {
          const b = el("button", "chip accent", t.noPath.relaxAll);
          b.addEventListener("click", () => relaxOff(view.relax));
          relax.append(b);
        } else {
          for (const k of view.relax) {
            const b = el("button", "chip accent", t.noPath.relax(t[k]));
            b.addEventListener("click", () => relaxOff([k]));
            relax.append(b);
          }
        }
        card.append(relax);
      }
      sheet.append(card);
      // The shop's own recorded facts (source, checked date, precision) sit beside the no-route card (#213).
      const merchant = this.merchantCard();
      if (merchant) sheet.append(merchant);
      // A sibling of the frozen card, so the card's own text and structure stay untouched.
      this.mascotSay({ kind: "no_path", reason: r.reason }, sheet);
      return;
    }
    const card = el("div", "card route");
    const destTenant = this.s.destinationTenant;
    // A tenant destination names the brand on the store's card; the route still ends at the store's entrances.
    if (destTenant) card.append(el("h2", "route-title", this.destinationLabel()));
    const head = el("div", "route-head");
    head.append(
      el("strong", "big", t.minutes(Math.max(1, Math.round(r.estimatedSeconds / 60)))),
      el("span", undefined, t.meters(Math.round(r.totalLengthM))),
      el("span", undefined, t.floors(r.floorChanges)),
    );
    card.append(head);
    // The time estimate's assumed pace, taken from the router's own constants (never a copy), and the guide is its own pace.
    card.append(el("p", "muted pace-note", t.paceNote(ROUTE_PACE.walkMps, ROUTE_PACE.stairsMps)));
    // No station records an on-site check, so a real station's route is always said to be desk-checked only (synthetic data says so itself).
    if (!r.synthetic) card.append(el("p", "desk-check", t.deskChecked));
    // Store floors above ground are not modelled: the guide stops at the store, never at the brand's floor.
    // The brand came from an unverified directory (#419), so the card repeats when it was checked.
    if (destTenant) {
      const asOf = tenantAsOfNote(destTenant, t);
      card.append(el("p", "muted tenant-floors", asOf ? `${t.tenantFloorsNotGuided} · ${asOf}` : t.tenantFloorsNotGuided));
    }
    // The destination's printed hours, if its page printed any and the reading is still recent (OD-32).
    const destHours = this.hoursBlock(this.s.destination);
    if (destHours) card.append(destHours);

    const badges = el("div", "badges");
    const badge = (text: string, cls: string, title?: string) => { const x = el("span", `badge ${cls}`, text); if (title) x.title = title; badges.append(x); };
    if (r.synthetic) badge(t.syntheticShort, "warn", t.synthetic);
    if (unverifiedSources(b, r.steps) !== null) badge(t.routeUnverified, "warn");
    for (const u of r.unknowns) badge(`${unknownLabel(t, u.kind)} ×${u.edgeIds.length}`, "unknown");
    // Waiting for an opening window is part of the time, and is said so.
    if (r.waitSeconds > 0) badge(t.waiting(Math.max(1, Math.round(r.waitSeconds / 60))), "info");
    if (r.timeRestricted.length) badge(`${t.timeWindow}: ${r.timeRestricted.map((w) => `${w.open}–${w.close}`).join(", ")}`, "unknown");
    if (r.crossesFareBoundary === true) badge(t.paidCrossing, "info");
    if (r.stale === true) badge(t.stale, "warn");
    // UNKNOWN freshness is shown whatever its cause: undated sources, or a year/month date straddling the cutoff.
    else if (r.stale === null) badge(t.freshnessUnknown, "unknown");
    if (r.steps.some((s) => s.mode === "stairs")) badge(t.routeStairs, "info");
    if (this.s.polyline.some((p) => !p.zKnown)) badge(t.symbolicHeight, "muted");
    if (r.operatorIds.length > 1) badge(`${t.operators}: ${r.operatorIds.join(" → ")}`, "info");
    card.append(badges);
    // Why the freshness is stale or unknown, as text: a tooltip alone is invisible on touch (#203 B5).
    const reason = freshnessReason(t, r);
    if (reason) card.append(el("p", `freshness-reason${r.stale === true ? " warn" : ""}`, reason));
    if (r.unknowns.length > 0) this.mascotSay({ kind: "route_unknowns" }, card);

    const actions = el("div", "actions");
    const guide = el("button", "primary", t.guide);
    guide.addEventListener("click", () => this.startGuide());
    const walk = el("button", undefined, t.walk);
    walk.addEventListener("click", () => {
      const first = this.s.polyline[0];
      if (first) this.explorer.walkFrom(first, spawnHeading(this.s.loaded?.bundle ?? null, this.s.origin, this.s.polyline));
    });
    const overview = el("button", "ghost", t.overview);
    overview.addEventListener("click", () => this.explorer.focusPoints(this.s.polyline));
    actions.append(guide, walk, overview);
    card.append(actions);

    const list = el("ol", "instructions");
    this.s.instructions.forEach((ins, i) => {
      const li = el("li", `ins ins-${ins.kind}${i === this.s.activeInstruction ? " active" : ""}`);
      li.append(el("span", "ins-icon"), el("span", "ins-text", ins.text));
      const src = unverifiedSources(b, r.steps, ins.stepIndexes);
      if (src !== null) {
        li.classList.add("unverified");
        li.append(el("span", "ins-unverified", t.unverifiedStep(src.join(this.s.lang === "ja" ? "、" : ", "))));
      }
      li.addEventListener("click", () => {
        // Frame the whole described segment, from the junction where it starts.
        const pts = instructionPoints(this.s.polyline, ins);
        if (pts.length) this.explorer.focusPoints(pts);
      });
      list.append(li);
    });
    card.append(list);

    const prov = el("details", "provenance");
    prov.append(el("summary", undefined, `${t.sources} · ${t.oldestSource} ${r.oldestSourceDate ?? "?"}${r.evidenceCheckedDate ? `${t.dateJoiner}${t.deskCheckedOn} ${r.evidenceCheckedDate}` : ""}`));
    const creditRows = (ids: Iterable<string>) => {
      const list = el("ul");
      for (const id of ids) {
        const s = b.sources.find((x) => x.id === id);
        if (!s) continue;
        const li = this.creditItem(s);
        if (s.datasetDate) li.append(el("span", "muted", ` · ${s.datasetDate}`));
        list.append(li);
      }
      return list;
    };
    prov.append(creditRows(r.sourceIds));
    // Endpoint sources name the origin/destination (e.g. an exit alias); they are never evidence of the path
    // (#491, OD-22), so they are listed apart instead of beside the path's sources.
    const nameIds = r.endpointSourceIds.filter((id) => !r.sourceIds.includes(id));
    if (nameIds.length) {
      prov.append(el("p", "muted", t.nameEvidence), creditRows(nameIds));
    }
    card.append(prov);
    // A store routed to its printed station-level tie or a map-read door, not a verified door, says so (#213).
    const arrivalTie = this.s.destination && arrivalPrecision(this.s.destination) ? this.s.destination : null;
    if (arrivalTie) {
      card.append(el("p", "muted entrance-unverified", r.profile.stepFree && arrivalPrecision(arrivalTie) === "tie" ? t.merchant.stepFreeTie : t.merchant.precision[arrivalPrecision(arrivalTie)!]));
      const arrivalNote = poiNoteText(arrivalTie, this.s.lang);
      if (arrivalNote) card.append(el("p", "muted", arrivalNote));
    }
    sheet.append(card);
    const merchant = this.merchantCard();
    if (merchant) sheet.append(merchant);
  }

  private stepFreeTieStatus(): "stepFreeTie" | "noStepFreeTie" | "unsurveyedStepFreeTie" | null {
    const { destination, route, profile, noPath, router, loaded, origin } = this.s;
    if (!destination || destination.category !== "shop" || arrivalPrecision(destination) !== "tie" || !profile.stepFree || !route) return null;
    if (route.ok) return "stepFreeTie";
    if (route.reason !== "no_path" || noPath?.kind !== "option" || noPath.options.length !== 1) return null;
    const cause = noPath.options[0]!;
    if (cause.option !== "stepFree") return null;
    if (cause.noData || cause.evidence === "unknown" || cause.evidence === "mixed") return "unsurveyedStepFreeTie";
    if (!cause.complete || cause.evidence !== "known" || !router || !loaded || !origin) return null;
    // The explanation samples one relaxed route. A tie is known inaccessible only if
    // it is reachable under the profile and every route to it needs a known barrier.
    const knownBarriers = loaded.bundle.edges.filter((edge) => edge.mode === "stairs" || edge.mode === "escalator"
      || edge.accessEvidence && (edge.wheelchair === false || edge.steps === true)).map((edge) => edge.id);
    const relaxed = { ...this.profile(), stepFree: false };
    const allKnownInaccessible = destinationNodeIds(destination).every((nodeId) => {
      const target = { kind: "nodes" as const, nodeIds: [nodeId] };
      const reachable = routeBetween(router, origin, target, relaxed).ok;
      const reachableWithoutBarriers = routeBetween(router, origin, target, {
        ...relaxed, extraClosedEdgeIds: knownBarriers,
      }).ok;
      return reachable && !reachableWithoutBarriers;
    });
    return allKnownInaccessible ? "noStepFreeTie" : "unsurveyedStepFreeTie";
  }

  /** The merchant card (#213) for a shop destination, or null: only a shop carries a directory listing. */
  private merchantCard(): HTMLElement | null {
    const poi = this.s.destination;
    const b = this.s.loaded?.bundle;
    if (!poi || poi.category !== "shop" || !b) return null;
    return merchantCardEl(merchantCardModel(poi, b.sources, this.s.lang, this.floorLabel(poi),
      (b.tenants ?? []).filter((tenant) => tenant.poiId === poi.id), this.stepFreeTieStatus()), this.t, b.sources, this.s.lang);
  }

  // ---- Modes / HUD -----------------------------------------------------------------

  private syncTopMenu: () => void = () => {};

  private onMode(mode: "overview" | "walk" | "guide"): void {
    this.root.dataset.mode = mode;
    if (mode !== "guide") { this.root.classList.remove("arrival", "arrival-left", "arrival-bottom"); this.explorer.setArrivalBeacon(false); }
    this.syncTopMenu();
    if (mode !== "guide") {
      this.escalatorSpan = undefined;
      this.root.classList.remove("escalator");
      this.explorer.setRouteQuiet(false);
    }
    if (mode === "overview" && !this.coldOpen) this.panelFold.open();
    else if (mode === "guide" || (mode === "walk" && typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches)) this.panelFold.fold();
    this.renderIdentity(mode);
    this.renderSpawnChips(this.s.loaded?.bundle);
    this.renderHud();
    // A collapsed map has no polling timer, so the mode change itself must re-evaluate its visibility (#220).
    this.ui.minimap.syncVisibility();
  }

  /** Inside the panel observed by setPanel: its ResizeObserver already accounts for this header (#114). */
  private renderIdentity(mode = this.explorer.currentMode): void {
    this.identityView.renderOverview(this.stationReady ? this.s.loaded?.bundle : undefined, this.s.entry?.label ?? "", this.s.lang, mode);
    if (!this.identityView.card.hidden && this.s.entry) {
      this.identityView.showCard(this.s.loaded?.bundle.station.identity ?? this.s.entry.identity, this.s.entry.label, this.s.lang);
    }
  }

  private renderHud(): void {
    const hud = this.ui.hud;
    // The ride button is its own HUD row (#375), above the mode row; `hidden` alone decides whether it shows,
    // since openStation sets it after the HUD may already have rendered. Clearing the HUD detaches it, so a
    // keyboard user who had focused it gets the focus back.
    const rideFocused = document.activeElement === this.ui.railBtn;
    const placeRide = (host: HTMLElement): void => {
      host.append(this.ui.railBtn);
      if (rideFocused && !this.ui.railBtn.hidden) this.ui.railBtn.focus({ preventScroll: true });
    };
    this.root.classList.toggle("arrival", this.explorer.currentMode === "guide" && this.arrived);
    hud.innerHTML = "";
    hud.append(this.interactionPrompt.el);
    const mode = this.explorer.currentMode;
    this.announceInstruction();
    if (mode === "overview") {
      placeRide(hud);
      this.trackInstruction();
      return;
    }
    const t = this.t;
    const ins = this.guideHudInstruction();
    if (mode === "guide" && this.arrived && ins) {
      hud.append(this.guideBox(ins));
      const row = el("div", "hud-row arrival-controls");
      const more = el("button", "ghost guide-more", "…");
      more.setAttribute("aria-label", t.moreControls);
      more.setAttribute("aria-expanded", "false");
      const menu = el("div", "arrival-menu");
      menu.hidden = true;
      if (!this.endsOnConnector()) {
        const reverse = el("button", "reverse-route", t.reverseRoute);
        reverse.disabled = !this.originPoi() || !this.s.destination;
        reverse.addEventListener("click", () => this.reverseRoute());
        menu.append(reverse);
      }
      const again = el("button", "ghost search-again", t.searchAgain);
      again.addEventListener("click", () => this.searchAgain());
      const prev = el("button", "ghost guide-step guide-prev", "‹");
      prev.setAttribute("aria-label", t.guidePrev);
      prev.title = t.guidePrevTitle;
      prev.addEventListener("click", () => this.jumpGuide(-1));
      const stop = el("button", "ghost", t.exitGuide);
      stop.addEventListener("click", () => this.explorer.stopGuide());
      menu.append(again, prev, stop);
      more.addEventListener("click", () => { menu.hidden = !menu.hidden; row.classList.toggle("menu-open", !menu.hidden); more.setAttribute("aria-expanded", String(!menu.hidden)); });
      row.append(more, menu);
      hud.append(row);
      this.trackInstruction();
      this.arrivalPlacementKey = "";
      const placementRun = ++this.arrivalPlacementRun;
      requestAnimationFrame(() => this.placeArrivalCard(placementRun));
      return;
    }
    if (mode === "guide" && ins) hud.append(this.guideBox(ins));
    if (mode !== "guide") placeRide(hud);
    const row = el("div", "hud-row");
    let modeButtons = row;
    if (mode === "guide") {
      row.classList.add("guide-actions");
      const more = el("button", "ghost guide-more");
      const dots = el("span", "guide-more-dots", "…");
      const pauseIcon = el("span", "guide-more-pause", "⏸︎");
      more.append(dots, pauseIcon);
      more.setAttribute("aria-label", t.moreControls);
      const phoneMenu = () => getComputedStyle(pauseIcon).display !== "none";
      const menu = el("div", "guide-menu");
      const group = el("div", "hud-guide");
      let pausedByMenu = false;
      const pause = el("button", "guide-pause", this.explorer.guidePaused ? t.resume : t.pause);
      const setPaused = (paused: boolean) => {
        this.explorer.setGuidePaused(paused);
        pause.textContent = paused ? t.resume : t.pause;
      };
      const sync = () => {
        more.setAttribute("aria-expanded", String(this.guideMoreOpen));
        row.classList.toggle("menu-open", this.guideMoreOpen);
      };
      more.addEventListener("click", () => {
        this.guideMoreOpen = !this.guideMoreOpen;
        if (this.guideMoreOpen && phoneMenu()) {
          pausedByMenu = !this.explorer.guidePaused;
          setPaused(true);
        } else if (pausedByMenu) {
          pausedByMenu = false;
          setPaused(false);
        }
        sync();
      });
      pause.addEventListener("click", () => {
        setPaused(!this.explorer.guidePaused);
        if (phoneMenu()) {
          pausedByMenu = false;
          this.guideMoreOpen = false;
          sync();
          more.focus();
        }
      });
      const speed = el("button", "ghost guide-speed");
      const showSpeed = (): void => {
        const tier = this.explorer.guideTier;
        const name = t.guideTier[tier];
        const readout = paceReadout(this.guidePace.totalM, tier, this.guidePace.spans);
        speed.textContent = t.guideSpeedLabel(name, readout);
        speed.setAttribute("aria-label", t.guideSpeedAria(name, readout));
        speed.title = t.guideSpeedAria(name, readout);
      };
      showSpeed();
      speed.addEventListener("click", () => {
        const next = nextGuideTier(this.explorer.guideTier);
        this.explorer.setGuideTier(next);
        writeGuideTier(next);
        showSpeed();
      });
      const stop = el("button", "ghost", t.exitGuide);
      stop.addEventListener("click", () => this.explorer.stopGuide());
      const prev = el("button", "ghost guide-step guide-prev", "‹");
      const next = el("button", "ghost guide-step guide-next", "›");
      for (const [b, label, title, dir] of [[prev, t.guidePrev, t.guidePrevTitle, -1], [next, t.guideNext, t.guideNextTitle, 1]] as const) {
        b.setAttribute("aria-label", label);
        b.setAttribute("aria-keyshortcuts", dir < 0 ? "[ PageUp" : "] PageDown");
        b.title = title;
        b.addEventListener("click", () => this.jumpGuide(dir));
      }
      const search = el("button", "ghost search-again guide-menu-search", t.searchAgain);
      search.addEventListener("click", () => this.searchAgain());
      for (const button of [prev, next, speed]) button.classList.add("guide-extra");
      group.append(pause, stop, search, prev, next, speed);
      modeButtons = el("div", "guide-mode-buttons guide-extra");
      menu.append(group, modeButtons);
      row.append(more, menu);
      sync();
    }
    const fp = el("button", "ghost", t.firstPerson);
    fp.classList.toggle("on", this.explorer.firstPersonOn);
    fp.addEventListener("click", () => fp.classList.toggle("on", this.explorer.toggleFirstPerson()));
    const ov = el("button", "ghost", t.overview);
    ov.addEventListener("click", () => this.explorer.frameAll());
    const net = el("button", "ghost", t.graphOverlay);
    let netOn = this.explorer.graphOverlayOn;
    net.classList.toggle("on", netOn);
    net.addEventListener("click", () => { netOn = !netOn; this.explorer.setGraphOverlay(netOn); net.classList.toggle("on", netOn); });
    const snd = el("button", "ghost", this.explorer.audioMuted ? t.soundOff : t.soundOn);
    snd.setAttribute("aria-pressed", String(!this.explorer.audioMuted));
    snd.addEventListener("click", () => {
      const muted = !this.explorer.audioMuted;
      this.explorer.setMuted(muted);
      snd.textContent = muted ? t.soundOff : t.soundOn;
      snd.setAttribute("aria-pressed", String(!muted));
    });
    modeButtons.append(fp, net, ov, snd);
    hud.append(row);
    if (mode === "guide") placeRide(modeButtons);
    this.syncGuideStep();
    this.trackInstruction();
  }

  /** Next is disabled on the last instruction (arrival); the arrival follow-up row shows only once the guide has arrived. */
  private syncGuideStep(): void {
    const hud = this.ui.hud;
    const guiding = this.explorer.currentMode === "guide";
    const next = hud.querySelector<HTMLButtonElement>("button.guide-next");
    if (next) next.disabled = this.s.activeInstruction >= this.s.instructions.length - 1;
    hud.querySelector(".hud-arrival")?.remove();
    const row = hud.querySelector(".hud-row");
    if (!guiding || !this.arrived || !row) return;
    const t = this.t;
    const after = el("div", "hud-row hud-arrival");
    const again = el("button", "ghost search-again", t.searchAgain);
    again.addEventListener("click", () => this.searchAgain());
    // Not offered where the destination was not reached (the arrival toast says so): there is nothing to reverse back from.
    if (!this.endsOnConnector()) {
      const reverse = el("button", "reverse-route", t.reverseRoute);
      reverse.disabled = !this.originPoi() || !this.s.destination;
      reverse.addEventListener("click", () => this.reverseRoute());
      after.append(reverse);
    }
    after.append(again);
    row.before(after);
  }

  private arrivalPlacementRun = 0;
  private arrivalPlacementKey = "";

  private placeArrivalCard(run: number): void {
    if (run !== this.arrivalPlacementRun || !this.root.classList.contains("arrival") || this.explorer.currentMode !== "guide") return;
    const card = this.ui.hud.querySelector<HTMLElement>(".hud-instruction");
    const cat = this.explorer.catScreenBox();
    const key = card && cat ? [innerWidth, innerHeight, cat.left, cat.right, cat.top, cat.bottom, card.offsetWidth, card.offsetHeight, this.ui.hud.offsetHeight].join(",") : "";
    if (card && cat && key !== this.arrivalPlacementKey) {
      this.arrivalPlacementKey = key;
      const previousLeft = this.root.classList.contains("arrival-left");
      const previousBottom = this.root.classList.contains("arrival-bottom");
      let fits = false;
      for (const [left, bottom] of [[false, false], [true, false], [false, true], [true, true]]) {
        this.root.classList.toggle("arrival-left", left);
        this.root.classList.toggle("arrival-bottom", bottom);
        const r = card.getBoundingClientRect();
        if (r.right <= cat.left || r.left >= cat.right || r.bottom <= cat.top || r.top >= cat.bottom) { fits = true; break; }
      }
      if (!fits) {
        this.root.classList.toggle("arrival-left", previousLeft);
        this.root.classList.toggle("arrival-bottom", previousBottom);
      }
    }
    requestAnimationFrame(() => this.placeArrivalCard(run));
  }

  private instructionEl: Element | null = null;
  private instructionSize: ResizeObserver | null = null;

  /** Keep `--hud-clear` (the gap from the viewport bottom to the guide box's top edge + 8 px) current for the toast, which sits above the box while one shows; unset otherwise. */
  private trackInstruction(): void {
    const cur = this.ui.hud.querySelector(".hud-line");
    if (cur !== this.instructionEl) {
      this.instructionSize?.disconnect();
      this.instructionEl = cur;
      if (cur && typeof ResizeObserver !== "undefined") (this.instructionSize ??= new ResizeObserver(() => this.trackInstruction())).observe(cur);
    }
    const r = cur?.getBoundingClientRect();
    if (r) this.root.style.setProperty("--hud-clear", `${Math.round(window.innerHeight - r.top) + 8}px`);
    else this.root.style.removeProperty("--hud-clear");
  }

  /** Refresh the guide HUD's instruction and pause label in place (the buttons must not be replaced mid-click); full rebuild if it isn't a guide HUD. */
  private updateGuideHud(): void {
    const hud = this.ui.hud;
    if ((this.arrived || this.root.classList.contains("arrival"))) { this.renderHud(); return; }
    const pause = hud.querySelector<HTMLButtonElement>("button.guide-pause");
    if (this.explorer.currentMode !== "guide" || !pause) { this.renderHud(); return; }
    const ins = this.guideHudInstruction();
    const cur = hud.querySelector(".hud-instruction");
    if (!ins) hud.querySelector(".hud-line")?.remove();
    else if (cur) {
      const old = hud.querySelector(".hud-line");
      const replacement = this.guideBox(ins);
      old?.replaceWith(replacement);
    }
    else hud.prepend(this.guideBox(ins));
    pause.textContent = this.explorer.guidePaused ? this.t.resume : this.t.pause;
    this.syncGuideStep();
    this.announceInstruction();
    this.trackInstruction();
  }

  private spokenInstruction: Instruction | null = null;
  private guideMoreOpen = false;
  private escalatorSpans: PaceSpan[] = [];
  private escalatorSpan: PaceSpan | undefined;

  private guideHudInstruction(): Instruction | undefined {
    const end = this.s.instructions.at(-1);
    // Guide distance and route length are summed in different coordinate frames.
    if (end?.modeledEnd && this.guideS >= this.guidePace.totalM - 10 - 1e-6) return end;
    return this.s.instructions[this.s.activeInstruction];
  }

  /** Announce the displayed instruction once per change; forgotten outside the guide. */
  private announceInstruction(): void {
    const ins = this.explorer.currentMode === "guide" ? this.guideHudInstruction() ?? null : null;
    if (ins === this.spokenInstruction) return;
    this.spokenInstruction = ins;
    if (!ins) return;
    this.ui.live.announce(ins.text);
  }

  /** The guide's current step or arrival card. */
  private guideBox(ins: Instruction): HTMLElement {
    const box = el("div", "hud-line");
    const exit = this.provisionalExit(this.s.destination);
    if (exit) box.append(el("p", "guide-provisional-note", this.provisionalNote()));
    if (this.escalatorSpan && !this.arrived) {
      let distance = 0;
      let start = this.s.polyline[0];
      let end = start;
      for (let i = 1; i < this.s.polyline.length; i++) {
        const a = this.s.polyline[i - 1]!, b = this.s.polyline[i]!;
        if (distance <= this.escalatorSpan.fromS + 0.001) start = a;
        distance += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        if (distance >= this.escalatorSpan.toS - 0.001) { end = b; break; }
      }
      const floor = floorDisplayName(this.s.loaded?.bundle.floors.find((f) => f.id === end?.floorId), this.s.lang).replace(/GL[–-]B1 landing/g, "B1");
      const suffix = this.escalatorSpan.maxMps ? escalatorEtaSuffix((this.escalatorSpan.toS - this.guideS) / this.escalatorSpan.maxMps) : "";
      box.append(el("div", "hud-instruction", `${escalatorArrow(start!.z, end!.z)} ${floor}${suffix}`));
      return box;
    }
    const card: ReturnType<typeof guideCardText> = ins.modeledEnd || (this.arrived && this.seibuGuide) ? { line: ins.text, detail: null }
      : exit && this.arrived ? { line: this.t.arrivedAt(this.poiName(exit)), detail: null }
      : guideCardText(ins, { arrived: this.arrived, connector: this.endsOnConnector(), name: this.destinationLabel(), t: this.t, lang: this.s.lang, next: true, keepDistance: this.explorer.previewNext });
    const instruction = el("div", "hud-instruction");
    const line = el("span", "guide-card-line", card.line);
    instruction.append(line);
    box.append(instruction);
    requestAnimationFrame(() => {
      if (!instruction.isConnected) return;
      const overflow = line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight;
      if (!card.detail && !overflow) return;
      const button = el("button", "hud-instruction guide-card");
      button.setAttribute("aria-expanded", "false");
      const label = el("span", "guide-card-line");
      const distanceIndex = card.distance === undefined ? -1 : card.line.indexOf(card.distance);
      const compactLabel = card.distance === undefined ? [card.line] : [
        el("span", "guide-card-action", card.line.slice(0, distanceIndex)),
        el("span", "guide-card-distance", card.distance),
        el("span", "guide-card-action", card.line.slice(distanceIndex + card.distance.length)),
      ];
      label.append(...compactLabel);
      const icon = el("span", "guide-card-icon", "ⓘ");
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", this.t.dataNotes);
      button.append(label, icon);
      button.addEventListener("click", () => {
        const open = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(open));
        label.replaceChildren(...(open ? [card.detail ?? card.line] : compactLabel));
      });
      instruction.replaceWith(button);
    });
    return box;
  }

  /** Move the one mascot into `host` and let it speak (it is shared; the last place to ask wins). */
  private mascotSay(ev: MascotEvent, host: Element, before: Node | null = null): void {
    this.ui.mascot.setResident(false);
    host.insertBefore(this.ui.mascot.root, before);
    this.ui.mascot.say(ev);
  }

  /** Hide the mascot if it currently lives in `host` (which is about to be emptied or closed). */
  private releaseMascot(host: Element): void {
    if (!host.contains(this.ui.mascot.root)) return;
    this.ui.mascot.clear();
    this.ui.mascot.setResident(false);
  }

  /** The running guide's length and pace spans: the speed button's effective pace is read from them on each tier change, not per frame. */
  private guidePace: { totalM: number; spans: readonly PaceSpan[] } = { totalM: 0, spans: [] };

  /** Guide along the route, stopping where each wait for an opening happens. */
  private startGuide(): void {
    const stops = guideStops(this.s.polyline, this.s.instructions);
    this.guideWaits = stops.map((x) => x.instruction);
    const spans = this.s.route?.ok ? guidePaceSpans(this.s.polyline, this.s.route.steps, this.s.instructions) : [];
    // The guide opens on the first move; "Start" carries no direction and would only flash.
    if (this.s.instructions[0]?.kind === "start" && this.s.instructions.length > 1) {
      this.s.activeInstruction = 1;
      this.ui.sheet.querySelectorAll(".ins").forEach((n, i) => n.classList.toggle("active", i === 1));
    }
    this.guideStarts = instructionStartsM(this.s.polyline, this.s.instructions);
    this.guideFirst = this.s.instructions[0]?.kind === "start" && this.s.instructions.length > 1 ? 1 : 0;
    this.guideS = 0;
    this.insClock.reset();
    this.jumpPin = null;
    this.arrived = false;
    this.explorer.setArrivalBeacon(false);
    this.guideMoreOpen = false;
    this.guidePace = { totalM: polylineLengthM(this.s.polyline), spans };
    const destination = this.s.destination?.id ?? null;
    const modeledEnd = this.s.instructions.at(-1)?.modeledEnd;
    this.explorer.startGuide(this.s.polyline, 0, stops.map((x) => x.point), spans, this.s.route?.ok ? this.s.route.nodeIds : [],
      modeledEnd ? null : destination, modeledEnd ? destination : null);
  }

  /** Per guide run: where each instruction starts (m), the first one the guide shows, and how far the guide has got. */
  private guideStarts: number[] = [];
  private guideFirst = 0;
  private guideS = 0;
  /** Guide time (not counting pauses or arrival) spent in the active instruction, for Previous's restart rule. */
  private readonly insClock = new StepClock();
  /** After a jump: the distance the guide landed at; the active instruction stays as chosen until the guide moves off it. */
  private jumpPin: number | null = null;
  private arrived = false;

  /**
   * Previous / Next: jump the guide to an instruction's start. Only the guide distance moves (explorer.seekGuide); the
   * avatar, camera and wait stops follow through the guide's normal per-frame path. Pause state is kept.
   */
  private jumpGuide(dir: 1 | -1): void {
    if (this.explorer.currentMode !== "guide") return;
    const j = jumpTarget(this.guideS, this.guideStarts, dir, this.insClock.elapsedS, this.s.activeInstruction, this.guideFirst);
    if (!j) return;
    this.s.activeInstruction = j.index;
    this.explorer.seekGuide(j.s, firstStopFor(this.guideWaits, j.index));
    this.guideS = j.s;
    this.insClock.reset();
    this.jumpPin = j.s;
    const last = this.s.instructions.length - 1;
    this.arrived = j.index === last && this.s.instructions[last]?.kind === "arrive";
    this.explorer.setArrivalBeacon(this.arrived);
    this.updateGuideHud();
    this.ui.sheet.querySelectorAll(".ins").forEach((n, i) => n.classList.toggle("active", i === j.index));
  }

  /** A route ending on a stair/escalator/ramp connector has not reached the destination: the last instruction says so. */
  private endsOnConnector(): boolean {
    return !!this.s.instructions[this.s.instructions.length - 1]?.connector;
  }

  /** `[` / `]` or PageUp / PageDown step the guide; never while typing in a field or with a dialog open. */
  private bindGuideKeys(): void {
    // IME composition can start anywhere on the page, and Safari can land the confirming keydown on a
    // non-input target. Track the end of composition document-wide so no guide shortcut fires from it.
    document.addEventListener("compositionend", () => { this.compositionEndMs = performance.now(); }, true);
    window.addEventListener("keydown", (e) => {
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && shouldHandleGuideKey("next", e.target as HTMLElement | null, this.ui.coverage.open, this.railRide !== null)) {
        e.preventDefault();
        this.panelFold.open(true);
        return;
      }
      if (e.code === "KeyE" && !e.repeat && !e.isComposing && this.explorer.currentMode === "walk" &&
          shouldHandleGuideKey("next", e.target as HTMLElement | null, this.ui.coverage.open, this.railRide !== null)) {
        e.preventDefault();
        this.explorer.interact();
      }
      const action = guideKeyActionGuarded(e, this.compositionEndMs, performance.now());
      if (this.explorer.currentMode !== "guide" || !shouldHandleGuideKey(
        action,
        e.target as HTMLElement | null,
        this.ui.coverage.open,
        this.railRide !== null,
      )) return;
      e.preventDefault();
      this.jumpGuide(action === "next" ? 1 : -1);
    });
  }

  /** The guide reached a wait: it is paused there, and the wait stays the active instruction until resumed. */
  private onGuideStop(index: number): void {
    const wait = this.guideWaits[index];
    if (wait === undefined) return;
    this.s.activeInstruction = wait;
    this.insClock.reset();
    this.updateGuideHud();
    this.ui.sheet.querySelectorAll(".ins").forEach((n, i) => n.classList.toggle("active", i === wait));
    this.toast(this.s.instructions[wait]!.text, 4000);
  }

  private onGuideProgress(p: { s: number; stepIndex: number; done: boolean }): void {
    // Guide time stops while paused and at arrival (the guide stays in guide mode there; Previous must not read that as time spent).
    this.insClock.tick(performance.now(), !this.explorer.guidePaused && !this.arrived && !p.done);
    const previousCue = this.guideHudInstruction();
    this.guideS = p.s;
    {
      const span = this.escalatorSpans.find((s) => s.fromS <= p.s && p.s < s.toS);
      const changed = span !== this.escalatorSpan;
      this.escalatorSpan = span;
      this.root.classList.toggle("escalator", !!span);
      if (changed) { this.explorer.setRouteQuiet(!!span); this.updateGuideHud(); }
      else if (span) {
        const card = this.ui.hud.querySelector<HTMLElement>(".hud-instruction");
        const suffix = span.maxMps ? escalatorEtaSuffix((span.toS - p.s) / span.maxMps) : "";
        if (card) card.textContent = (card.textContent ?? "").replace(/(?: · ~\d+ s)?$/, suffix);
      }
    }
    // Just after a jump the guide stands on the instruction's first point, which still reports the previous step: keep the chosen one.
    if (this.jumpPin !== null) {
      if (!p.done && Math.abs(p.s - this.jumpPin) < 0.05) return;
      this.jumpPin = null;
    }
    // Stopped at a wait (onGuideStop): it stays the active instruction until the guide is resumed.
    if (this.s.instructions[this.s.activeInstruction]?.kind === "wait" && this.explorer.guidePaused) return;
    const idx = this.s.instructions.findIndex((ins) => ins.stepIndexes.includes(p.stepIndex));
    const next = p.done ? this.s.instructions.length - 1 : idx;
    if (next >= 0 && next !== this.s.activeInstruction) {
      this.s.activeInstruction = next;
      this.insClock.reset();
      this.arrived = p.done;
      this.explorer.setArrivalBeacon(this.arrived);
      this.updateGuideHud();
      this.ui.sheet.querySelectorAll(".ins").forEach((n, i) => n.classList.toggle("active", i === next));
    } else if (previousCue !== this.guideHudInstruction()) {
      this.updateGuideHud();
    }
  }

  /**
   * A credit line for one source, or for several sources sharing an attribution: titles (linked), the attribution once,
   * the distinct licences (linked) and the modification notice; facts-only and owner-override sources add their wording
   * and safe decision link (the Coverage dialog and the route card's 出典 both use this).
   */
  private creditItem(...sources: Source[]): HTMLLIElement {
    const link = (text: string, href: string | null): HTMLElement => {
      if (!href) return el("span", undefined, text);
      const a = el("a", undefined, text);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      return a;
    };
    const li = el("li");
    sources.forEach((s, i) => {
      const c = sourceCredit(s, this.s.lang);
      if (i) li.append(el("span", "muted", "、"));
      li.append(link(c.title, c.href));
    });
    const attribution = sources[0]?.attribution.replace(/\s+/g, " ").trim() ?? "";
    if (attribution) li.append(el("span", "muted", ` — ${attribution}`));
    const licenses = groupLicenses(sources, this.s.lang);
    if (licenses.length) {
      li.append(el("span", "muted", " ("));
      licenses.forEach((l, i) => { if (i) li.append(el("span", "muted", ", ")); li.append(link(l.name, l.href)); });
      li.append(el("span", "muted", ")"));
    }
    if (sources.some((s) => s.modified)) li.append(el("span", "muted", ` · ${this.t.modified}`));
    for (const s of sources) {
      const facts = factsOnlyCredit(s, this.t);
      if (!facts) continue;
      li.append(el("span", "muted", ` · ${facts.text}`));
      if (facts.decision) li.append(el("span", "muted", " ("), link(facts.decision.label, facts.decision.href), el("span", "muted", ")"));
    }
    const override = overrideCredits(sources, this.t);
    if (override) {
      li.append(el("span", "muted", ` · ${override.text}`));
      if (override.decisions.length) {
        li.append(el("span", "muted", " ("));
        override.decisions.forEach((decision, i) => {
          if (i) li.append(el("span", "muted", ", "));
          li.append(link(decision.label, decision.href));
        });
        li.append(el("span", "muted", ")"));
      }
    }
    return li;
  }

  /** The persistent credit line (bottom strip, above the safe-area inset): drawn sources' attributions, each once; "Credits" opens the full list. */
  private renderCredit(): void {
    const b = this.s.loaded?.bundle;
    const text = b ? creditLineFor(b, this.s.lang) : "";
    const box = this.ui.credit;
    box.innerHTML = "";
    box.hidden = !text;
    this.root.classList.toggle("has-credit", Boolean(text));
    // The strip is a second occluder for the overview's free area: keep the slice above it (#114).
    this.explorer.setCreditLine(text ? box : null);
    if (!text) return;
    box.setAttribute("aria-label", this.t.creditsLabel);
    const line = el("span", "credit-text", text);
    line.title = text;
    const btn = el("button", "ghost credit-btn", this.t.credits);
    // The text does not take pointer events (joystick area), so the button carries the full text as its tooltip too.
    btn.title = text;
    btn.setAttribute("aria-haspopup", "dialog");
    btn.addEventListener("click", () => this.openCoverage());
    box.append(line, btn);
  }

  // ---- Coverage --------------------------------------------------------------------

  private openCoverage(): void {
    const b = this.s.loaded?.bundle;
    const d = this.ui.coverage;
    d.innerHTML = "";
    const close = el("button", "ghost close", "×");
    close.setAttribute("aria-label", this.t.close);
    close.addEventListener("click", () => d.close());
    d.append(close, el("h2", undefined, this.t.coverage));
    if (b) {
      d.append(el("p", undefined, `${b.station.synthetic ? this.t.synthetic : this.t.realCandidate} · ${this.t.noIndoorPositioning}`));
      d.append(el("p", undefined, pick(b.coverage.summary, this.s.lang)));
      if (b.coverage.areas.length) {
        const ul = el("ul");
        for (const a of b.coverage.areas) ul.append(el("li", `cov-${a.status}`, `${this.t.coverageStatus[a.status] ?? a.status} · ${pick(a.label, this.s.lang)}${a.note ? ` — ${coverageText(a.note, this.s.lang)}` : ""}`));
        d.append(ul);
      }
      d.append(el("h3", undefined, this.t.gaps));
      const gaps = el("ul");
      for (const g of b.coverage.gaps)
        gaps.append(
          el(
            "li",
            undefined,
            `${coverageText(g.zone, this.s.lang)}: ${coverageText(g.missingFact, this.s.lang)} → ${coverageText(g.fieldWorkNeeded, this.s.lang)}`,
          ),
        );
      if (!b.coverage.gaps.length) gaps.append(el("li", "muted", "—"));
      d.append(gaps, el("h3", undefined, this.t.sources));
      const src = el("ul");
      // Every source exactly once, including those cited only by assets or coverage. Sources sharing an attribution form one item;
      // facts-only and blank-attribution sources stay single. Rights are plain language (#130), never the internal enum.
      for (const g of creditEntries(b.sources)) {
        const li = this.creditItem(...g.sources);
        // creditItem already renders the full owner-override line and decision link; keep other rights labels here.
        const rights = entryRightsLabels(g.sources, this.t).filter((label) => label !== this.t.rightsOwnerOverride);
        if (rights.length) li.append(el("span", "muted", ` · ${rights.join(" / ")}`));
        src.append(li);
      }
      if (this.explorer.previewNext && this.s.entry?.key === "shinjuku") {
        void import("../audio/youtube-cc/SOURCES.md?raw").then(({ default: stationAudioSources }) => {
          for (const line of stationAudioSources.split("\n").filter((line) => line.startsWith("- `"))) {
            src.append(el("li", undefined, line.slice(line.indexOf(': "') + 2)));
          }
        });
      }
      d.append(src);
      // Third-party 3D model credits (#854): the upstream credit line verbatim with source, author and licence links.
      d.append(el("h3", undefined, this.t.models3d));
      const models = el("ul");
      const modelLink = (label: string, href: string | null): HTMLElement => {
        if (!href) return el("span", undefined, label);
        const a = el("a", undefined, label);
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        return a;
      };
      for (const m of MODEL_CREDITS) {
        const li = el("li", undefined, m.attribution);
        li.append(el("span", "muted", " · "), modelLink(m.source.label, m.source.href), el("span", "muted", " / "));
        li.append(modelLink(m.author.label, m.author.href), el("span", "muted", " / "), modelLink(m.license.label, m.license.href));
        li.append(el("span", "muted", ` · ${m.modification[this.s.lang] ?? m.modification.en}`));
        models.append(li);
      }
      d.append(models);
      // Asset modification notices (e.g. "Blender build from PLATEAU …") disclose how sources were processed.
      const derived = (b.assets ?? []).filter((a) => a.derivation);
      if (derived.length) {
        const ul = el("ul");
        for (const a of derived) {
          const li = el("li");
          const presentation = assetDerivationPresentation(a.derivation!, a.derivationSummary, this.s.lang, this.t.derivationDetails);
          li.append(document.createTextNode(`${a.id}: ${presentation.text}`));
          if (presentation.details !== null) {
            const details = el("details");
            details.append(el("summary", undefined, presentation.detailsLabel!), document.createTextNode(presentation.details));
            li.append(" ", details);
          }
          li.append(document.createTextNode(` — ${a.sourceIds.map((id) => b.sources.find((s) => s.id === id)?.title ?? id).join(", ")}`));
          ul.append(li);
        }
        d.append(el("h3", undefined, this.t.assetDerivations), ul);
      }
      // Declared data files that GTEki derived from sources (#121); authored config files are never credited.
      const dataRows = dataFileCredits(b.dataFiles, b.sources);
      if (dataRows.length) {
        const ul = el("ul");
        for (const f of dataRows) {
          const li = el("li");
          li.append(document.createTextNode(dataFileRowText(f)));
          ul.append(li);
        }
        d.append(el("h3", undefined, this.t.dataFileDerivations), ul);
      }
    }
    // Provenance is stored verbatim; show its routing restriction in plain language.
    const textNodes = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
    while (textNodes.nextNode()) {
      const node = textNodes.currentNode;
      node.textContent = node.textContent!.replace(/\bNOT_FOR_ROUTING\b/g, this.s.lang === "ja" ? "経路案内には不使用" : "not used for directions");
    }
    // Separate source records and coverage polygons can have identical visible rows.
    // Combine their wording while retaining every distinct source link.
    for (const ul of d.querySelectorAll("ul")) {
      const seen = new Map<string, Element>();
      for (const li of [...ul.children]) {
        const key = li.textContent ?? "";
        const previous = seen.get(key);
        if (!previous) { seen.set(key, li); continue; }
        const hrefs = new Set([...previous.querySelectorAll("a")].map((a) => a.getAttribute("href")));
        for (const a of li.querySelectorAll("a")) {
          if (hrefs.has(a.getAttribute("href"))) continue;
          previous.append(" / ", a.cloneNode(true));
          hrefs.add(a.getAttribute("href"));
        }
        li.remove();
      }
    }
    d.showModal();
  }

  /** Instruction indexes of the current guide run's stops, in the order given to the explorer. */
  private feedbackLanguage(): FeedbackLang {
    return new URLSearchParams(location.search).get("lang") === "zh" ? "zh" : this.s.lang;
  }

  private guideWaits: number[] = [];
  private toastTimer = 0;

  private toast(text: string, ms = 0): void {
    clearTimeout(this.toastTimer);
    this.ui.toast.textContent = text;
    this.ui.live.announce(text);
    this.ui.toast.classList.toggle("show", Boolean(text));
    if (ms) this.toastTimer = window.setTimeout(() => this.ui.toast.classList.remove("show"), ms);
  }

  /** Stable hooks for the QA lane's browser automation (read-mostly). */
  private exposeTestHooks(): void {
    const sceneQuery = new URLSearchParams(location.search).get("qaSceneQuery") === "1"
      ? this.explorer.sceneQuery(() => this.s.route?.ok ? this.s.route.steps : [])
      : undefined;
    (window as unknown as { __gteki: unknown }).__gteki = {
      version: "gteki.web/0.1",
      scanProbe: () => ({ explorer: this.explorer, castAll, prepareRayTrees, ...(sceneQuery && { sceneQuery }) }),
      ...(sceneQuery && { sceneQuery: { player: sceneQuery.player, pick: sceneQuery.pick, near: sceneQuery.near } }),
      stations: () => this.s.entries.map((e) => ({ key: e.key, label: e.label, synthetic: e.synthetic })),
      openStation: (key: string) => { const e = this.s.entries.find((x) => x.key === key); return e ? this.openStation(e) : Promise.reject(new Error(`no station ${key}`)); },
      setOrigin: (poiId: string) => { const p = this.s.loaded?.bundle.pois.find((x) => x.id === poiId); if (p) this.setOrigin({ kind: "poi", poi: p }); return Boolean(p); },
      setDestination: (poiId: string) => { const p = this.s.loaded?.bundle.pois.find((x) => x.id === poiId); if (p) this.setDestination(p); return Boolean(p); },
      setProfile: (patch: Partial<State["profile"]>) => { Object.assign(this.s.profile, patch); this.renderProfile(); this.computeRoute(); },
      route: () => this.s.route,
      routeEndpoints: () => ({ from: this.s.origin?.kind === "poi" ? this.s.origin.poi.id : null, to: this.s.destination?.id ?? null, first: this.s.polyline[0] ?? null }),
      instructions: () => this.s.instructions.map((i) => i.text),
      mode: () => this.explorer.currentMode,
      interaction: () => this.explorer.interaction,
      interactables: () => this.explorer.interactableInfo(),
      startGuide: () => this.startGuide(),
      quietHud: () => ({ spans: this.escalatorSpans, opacity: this.explorer.routeRibbonOpacity() }),
      seekGuide: (s: number) => this.explorer.seekGuide(s, 0),
      guideControls: () => ({ paused: this.explorer.guidePaused, tier: this.explorer.guideTier, speed: guideTierSpeed(this.explorer.guideTier), instruction: this.s.activeInstruction, distanceM: this.guideS, arrived: this.arrived }),
      hud: () => [...this.ui.hud.querySelectorAll("button")].map((b) => b.textContent),
      labels: () => this.explorer.labelInfo(),
      overviewFrame: () => this.explorer.overviewFrame(),
      stationIdentity: () => this.identityView.info(),
      quality: () => this.explorer.qualityLevel,
      mascot: () => this.ui.mascot.info(),
      avatar: () => this.explorer.avatarEnu,
      camera: () => this.explorer.cameraInfo(),
      setCamera: (patch: { yaw?: number; pitch?: number; distance?: number } | null) => this.explorer.setCamera(patch),
      holdAvatarFade: (value: number | null) => this.explorer.holdAvatarFade(value),
      sceneInfo: () => this.explorer.sceneInfo(),
      overviewDraws: () => this.explorer.overviewDraws(),
      goldenRenderState: () => this.explorer.goldenRenderState(),
      holdFrames: (hold: boolean) => this.explorer.holdFrames(hold),
      goldenFrame: () => this.explorer.goldenFrame(),
      goldenProbe: (...args: Parameters<Explorer["goldenProbe"]>) => this.explorer.goldenProbe(...args),
      setView: ({ node, headingDeg }: { node: string; headingDeg: number }) => this.s.loaded
        ? this.explorer.setView(this.s.loaded.bundle, node, headingDeg)
        : { placed: false, placeMs: 0, turnMs: 0 },
      layer: (name: string, visible?: boolean) => this.explorer.layer(name, visible),
      portalView: () => this.explorer.portalView(),
      routeGroundCheck: () => this.explorer.routeGroundCheck(this.s.polyline, this.s.route?.ok ? this.s.route.steps : [], guideStops(this.s.polyline, this.s.instructions).map(({ point }) => polylineLengthM(this.s.polyline.slice(0, point + 1)))),
      projectEnu: (points: { x: number; y: number; z: number }[]) => this.explorer.projectEnu(points),
      signFaces: () => this.explorer.signFaces(),
      identity: () => this.explorer.identity(),
      arrivalFrame: () => this.explorer.arrivalFrame(),
      openingFrame: () => this.explorer.openingFrame(),
      setRouteMarkersVisible: (visible: boolean) => this.explorer.setRouteMarkersVisible(visible),
      phase: () => this.explorer.phase,
      audio: () => this.explorer.audioInfo(),
      walkFromNode: (nodeId: string) => (this.s.loaded ? this.explorer.walkFromNode(
        this.s.loaded.bundle,
        nodeId,
        spawnHeading(this.s.loaded.bundle, { kind: "node", nodeId }, []),
      ) : false),
      simulate: (seconds: number, keys: string[] = []) => this.explorer.simulate(seconds, keys),
      walkPath: (points: { x: number; z: number; y?: number }[], opts?: { speed?: "walk" | "run"; dt?: number; maxSeconds?: number; onStep?: (i: number) => void }) => this.explorer.walkPath(points, opts),
      signClearance: (radiusM?: number) => this.explorer.signClearance(radiusM),
    };
  }
}
