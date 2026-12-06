import { dirname } from "path";
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  layout,
  nextCommand,
  openOverlay,
  props,
  run,
  setShared,
  settings,
  shared,
  terminals,
  theme,
  watchFolder,
  window,
} from "herdr";
import {
  PROVIDER_ORDER,
  PROVIDERS,
  barWidthPercent,
  detectProviders,
  formatAge,
  formatPercent,
  formatReset,
  healthColor,
  quotaHealth,
  resolveConfig,
  ringStep,
  selectSidebarGroups,
  worstFraction,
} from "./providers.js";

const STATE_KEY = "agent-limits.state";
const PREFS_KEY = "agent-limits.prefs";

const TURN_DEBOUNCE_MS = 15000;
const AUTO_COOLDOWN_MS = 60000;
const STALE_REFRESH_LOCK_MS = 65000;
const DEFAULT_BARS_PX = 152;
const DEFAULT_RINGS_PRIMARY_PX = 96;
const DEFAULT_RINGS_ALL_PX = 118;
const COLLAPSED_PX = 28;
const DEFAULT_DOCK_PX = 128;
const MIN_FOOTER_SIBLING_PX = 136;
const COMPACT_DOCK_MAX_HEIGHT = 36;
const CMD_DEDUPE_MS = 80;
const EXPAND_ANIM_MS = 260;
const COLLAPSE_ANIM_MS = 220;
const RESIZE_ANIM_MS = 200;
const MIN_ANIM_MS = 90;
const CHEVRON_STEPS = 12;
const DOCK_HIDDEN_PX = 4;
const STALE_FALLBACK = "Last refresh failed; showing cached limits";

const AUTO_HEIGHTS = new Set([
  DEFAULT_BARS_PX,
  DEFAULT_RINGS_PRIMARY_PX,
  DEFAULT_RINGS_ALL_PX,
  COLLAPSED_PX,
]);

// Per-build in-memory coordination shared across copies (reset on hot reload).
const runtime = {
  owner: null,
  mainInstance: null,
  instances: new Set(),
  workQueue: [],
  workWake: null,
  detectedReady: false,
  lastCommand: { cmd: null, at: 0 },
  lastMainWidth: null,
  lastExpandedPx: null,
  animSeq: 0,
  anim: null,
};

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutSmooth(t) {
  const inv = 1 - clamp01(t);
  return 1 - Math.pow(inv, 2.4);
}

function roundHalfPx(px) {
  return Math.round(px * 2) / 2;
}

function chevronPathForProgress(progress) {
  const step = Math.max(0, Math.min(CHEVRON_STEPS, Math.round(clamp01(progress) * CHEVRON_STEPS)));
  if (step === 0) return "mods/agent-limits/chevron-right.svg";
  if (step === CHEVRON_STEPS) return "mods/agent-limits/chevron-down.svg";
  return `mods/agent-limits/chevrons/chevron-${String(step).padStart(2, "0")}.svg`;
}

function wakeWorkLoop() {
  if (runtime.workWake) {
    const wake = runtime.workWake;
    runtime.workWake = null;
    wake();
  }
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function collectAgentLimitsEntries(node, parent = null, ancestorHidden = false, out = []) {
  if (!node || typeof node !== "object") return out;
  const selfHidden = ancestorHidden || Boolean(node.hidden);
  if (node.type === "block" && node.content?.mod === "agent-limits") {
    const blockProps = node.content?.props ?? {};
    out.push({
      node,
      parent,
      dock: Boolean(blockProps.dock),
      effectivelyVisible: !selfHidden,
    });
  }
  const activeChildId = node.type === "stack" ? node.active : null;
  for (const child of node.children ?? []) {
    const childHidden = selfHidden || (Boolean(activeChildId) && child?.id !== activeChildId);
    collectAgentLimitsEntries(child, node, childHidden, out);
  }
  return out;
}

function findBlocks(tree) {
  const entries = collectAgentLimitsEntries(tree);
  const mainEntry = entries.find((entry) => !entry.dock && entry.effectivelyVisible)
    ?? entries.find((entry) => !entry.dock)
    ?? null;
  const dockEntry = entries.find((entry) => entry.dock && entry.effectivelyVisible)
    ?? entries.find((entry) => entry.dock)
    ?? null;
  return { mainEntry, dockEntry };
}

function hasHostBlock(tree) {
  return collectAgentLimitsEntries(tree).length > 0;
}

function isVerticalParent(parent) {
  return !parent || parent.type === "column";
}

function availableSidebarWidth(tree) {
  const sidebarPx = findNode(tree, "sidebar")?.size?.px;
  if (typeof sidebarPx === "number" && Number.isFinite(sidebarPx)) return sidebarPx;
  if (typeof runtime.lastMainWidth === "number" && Number.isFinite(runtime.lastMainWidth)) {
    return runtime.lastMainWidth;
  }
  return Infinity;
}

function canUseDock(tree, dockEntry) {
  if (!dockEntry?.node?.id) return false;
  const dockPx = typeof dockEntry.node.size?.px === "number" ? dockEntry.node.size.px : DEFAULT_DOCK_PX;
  return availableSidebarWidth(tree) >= dockPx + MIN_FOOTER_SIBLING_PX;
}

function logicalDimension(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const zoom = Number(settings()?.zoom);
  return zoom > 0 ? value / zoom : value;
}

function hexLuminance(color) {
  if (typeof color !== "string") return null;
  const hex = color.trim().replace(/^#/, "");
  let r;
  let g;
  let b;
  if (hex.length === 3 || hex.length === 4) {
    r = parseInt(hex[0] + hex[0], 16);
    g = parseInt(hex[1] + hex[1], 16);
    b = parseInt(hex[2] + hex[2], 16);
  } else if (hex.length === 6 || hex.length === 8) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    return null;
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function spinnerToneAndOpacity(fgColor, bgColor) {
  const fg = hexLuminance(fgColor);
  const bg = hexLuminance(bgColor);
  if (fg === null || bg === null) {
    return { tone: "white", opacity: 0.6 };
  }
  if (fg >= bg) {
    const opacity = Math.max(0.25, Math.min(1, (fg - bg) / Math.max(0.05, 1 - bg)));
    return { tone: "white", opacity };
  }
  const opacity = Math.max(0.25, Math.min(1, (bg - fg) / Math.max(0.05, bg)));
  return { tone: "black", opacity };
}

function sanitizeSavedSize(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.weight === "number" && Number.isFinite(raw.weight) && raw.weight > 0) {
    return { weight: raw.weight };
  }
  if (typeof raw.px === "number" && Number.isFinite(raw.px) && raw.px > 0) {
    return { px: raw.px };
  }
  return null;
}

function isStandardAutoSize(size) {
  return Boolean(
    size
    && typeof size.px === "number"
    && !("weight" in size)
    && AUTO_HEIGHTS.has(size.px),
  );
}

function sizesEqual(a, b) {
  if (!a || !b) return false;
  if (typeof a.weight === "number" || typeof b.weight === "number") {
    return a.weight === b.weight;
  }
  return a.px === b.px;
}

function emptyState() {
  return { version: 1, detected: [], providers: {} };
}

function readState() {
  const raw = shared(STATE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyState();
  return {
    version: 1,
    detected: Array.isArray(raw.detected) ? raw.detected.filter((id) => Boolean(PROVIDERS[id])) : [],
    providers: raw.providers && typeof raw.providers === "object" && !Array.isArray(raw.providers)
      ? raw.providers
      : {},
  };
}

function isEntryRefreshing(entry, now) {
  if (!entry?.refreshing) return false;
  if (typeof entry.refreshingAt !== "number") return false;
  return now - entry.refreshingAt < STALE_REFRESH_LOCK_MS;
}

function partitionSidebarProviders(state) {
  const visible = [];
  const setupOnly = [];
  for (const id of state.detected) {
    if (state.providers[id]?.status === "setup") {
      setupOnly.push(id);
    } else {
      visible.push(id);
    }
  }
  return { visible, setupOnly };
}

function setupTooltipLines(setupIds, state) {
  return setupIds.map((id) => {
    const provider = PROVIDERS[id];
    const entry = state.providers[id] ?? {};
    return `${provider.name} — ${entry.setupMessage || "Setup needed"}`;
  });
}

function readRawPrefs() {
  const raw = shared(PREFS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const saved = {};
  if (raw.view === "bars" || raw.view === "rings") saved.view = raw.view;
  if (typeof raw.primaryOnly === "boolean") saved.primaryOnly = raw.primaryOnly;
  if (typeof raw.collapsed === "boolean") saved.collapsed = raw.collapsed;
  const expandedSize = sanitizeSavedSize(raw.expandedSize);
  if (expandedSize) saved.expandedSize = expandedSize;
  return saved;
}

function resolvePrefs(config, saved) {
  return {
    view: saved.view ?? config.view,
    primaryOnly: saved.primaryOnly ?? config.primaryOnly,
    collapsed: saved.collapsed ?? config.collapsed,
  };
}

function readPrefs(config) {
  return resolvePrefs(config, readRawPrefs());
}

function defaultExpandedPx(prefs) {
  if (prefs.view === "bars") return DEFAULT_BARS_PX;
  return prefs.primaryOnly ? DEFAULT_RINGS_PRIMARY_PX : DEFAULT_RINGS_ALL_PX;
}

function applyMainBlockHeight(mainEntry, prefs, { resizeExpanded = false } = {}) {
  const mainBlock = mainEntry?.node;
  if (!mainBlock?.id || !isVerticalParent(mainEntry.parent)) return;

  const raw = readRawPrefs();
  if (prefs.collapsed) {
    const currentSize = sanitizeSavedSize(mainBlock.size);
    if (currentSize && !isStandardAutoSize(currentSize) && !raw.expandedSize) {
      setShared(PREFS_KEY, { ...raw, expandedSize: currentSize });
    }
    if (mainBlock.size?.px !== COLLAPSED_PX) {
      run("layout.resize", { id: mainBlock.id, px: COLLAPSED_PX });
    }
    return;
  }

  if (raw.expandedSize) {
    if (!sizesEqual(mainBlock.size, raw.expandedSize)) {
      run("layout.resize", { id: mainBlock.id, ...raw.expandedSize });
    }
    const { expandedSize: _drop, ...rest } = raw;
    setShared(PREFS_KEY, rest);
    return;
  }

  const targetPx = defaultExpandedPx(prefs);
  const canAutoResize = mainBlock.size?.px === COLLAPSED_PX
    || (resizeExpanded && (!mainBlock.size || isStandardAutoSize(mainBlock.size)));
  if (canAutoResize && mainBlock.size?.px !== targetPx) {
    run("layout.resize", { id: mainBlock.id, px: targetPx });
  }
}

function syncLayoutForPrefs(prefs, { resizeExpanded = false } = {}) {
  runtime.anim = null;
  const tree = layout();
  const { mainEntry, dockEntry } = findBlocks(tree);

  if (mainEntry?.node?.id && dockEntry?.node?.id) {
    const useDock = prefs.collapsed && canUseDock(tree, dockEntry);
    if (useDock) {
      if (dockEntry.node.hidden) run("layout.show", { id: dockEntry.node.id });
      if (!mainEntry.node.hidden) run("layout.hide", { id: mainEntry.node.id });
      return;
    }

    const revealingMain = Boolean(mainEntry.node.hidden && !prefs.collapsed);
    if (mainEntry.node.hidden) run("layout.show", { id: mainEntry.node.id });
    applyMainBlockHeight(mainEntry, prefs, { resizeExpanded: resizeExpanded || revealingMain });
    if (!dockEntry.node.hidden) run("layout.hide", { id: dockEntry.node.id });
    return;
  }

  if (mainEntry?.node?.id) {
    applyMainBlockHeight(mainEntry, prefs, { resizeExpanded });
  }
}

function planLayoutTransition(prefs, { resizeExpanded = false, animate = false, refreshHz = 60 } = {}) {
  if (!animate || checking() || window()?.visible === false) {
    syncLayoutForPrefs(prefs, { resizeExpanded });
    return null;
  }

  const tree = layout();
  const { mainEntry, dockEntry } = findBlocks(tree);
  const mainBlock = mainEntry?.node;
  if (!mainBlock?.id || !isVerticalParent(mainEntry.parent)) {
    syncLayoutForPrefs(prefs, { resizeExpanded });
    return null;
  }

  const hasDock = Boolean(dockEntry?.node?.id);
  const useDock = hasDock && prefs.collapsed && canUseDock(tree, dockEntry);
  const prevAnim = runtime.anim && runtime.anim.blockId === mainBlock.id ? runtime.anim : null;

  let currentPx;
  let currentProgress;
  if (prevAnim) {
    currentPx = prevAnim.currentPx;
    currentProgress = prevAnim.progress;
  } else if (mainBlock.hidden) {
    currentPx = DOCK_HIDDEN_PX;
    currentProgress = 0;
  } else {
    const measured = runtime.mainInstance?.measuredHeight;
    currentPx = typeof mainBlock.size?.px === "number"
      ? mainBlock.size.px
      : (typeof measured === "number" ? measured : defaultExpandedPx(prefs));
    currentProgress = currentPx <= COLLAPSED_PX + 0.5 ? 0 : 1;
  }

  let raw = readRawPrefs();
  let mode;
  let targetPx;
  let targetProgress;
  let finalSize;
  let clearSavedExpanded = false;

  if (prefs.collapsed) {
    if (!prevAnim && !mainBlock.hidden) {
      if (typeof currentPx === "number" && Number.isFinite(currentPx) && currentPx > COLLAPSED_PX) {
        runtime.lastExpandedPx = currentPx;
      }
      const currentSize = sanitizeSavedSize(mainBlock.size);
      if (currentSize && !isStandardAutoSize(currentSize) && !raw.expandedSize) {
        raw = { ...raw, expandedSize: currentSize };
        setShared(PREFS_KEY, raw);
      }
    }

    if (useDock) {
      if (mainBlock.hidden && !dockEntry.node.hidden && !prevAnim) {
        return null;
      }
      mode = "collapse-dock";
      targetPx = DOCK_HIDDEN_PX;
      targetProgress = 0;
      finalSize = { px: COLLAPSED_PX };
    } else {
      if (mainBlock.hidden) run("layout.show", { id: mainBlock.id });
      if (hasDock && !dockEntry.node.hidden) run("layout.hide", { id: dockEntry.node.id });
      mode = "collapse";
      targetPx = COLLAPSED_PX;
      targetProgress = 0;
      finalSize = { px: COLLAPSED_PX };
    }
  } else {
    const fromDock = Boolean(hasDock && (mainBlock.hidden || prevAnim?.mode === "collapse-dock"));
    if (raw.expandedSize) {
      finalSize = raw.expandedSize;
      clearSavedExpanded = true;
      targetPx = typeof raw.expandedSize.px === "number"
        ? raw.expandedSize.px
        : (runtime.lastExpandedPx ?? defaultExpandedPx(prefs));
    } else {
      const stdPx = defaultExpandedPx(prefs);
      const isFromCollapsed = Boolean(
        fromDock
        || prevAnim
        || mainBlock.size?.px === COLLAPSED_PX
        || currentProgress < 0.99,
      );
      const canAutoResize = isFromCollapsed
        || (resizeExpanded && (!mainBlock.size || isStandardAutoSize(mainBlock.size)));
      if (!canAutoResize) {
        syncLayoutForPrefs(prefs, { resizeExpanded });
        return null;
      }
      targetPx = stdPx;
      finalSize = { px: stdPx };
    }

    mode = fromDock ? "expand-dock" : (currentProgress < 0.99 ? "expand" : "resize");
    targetProgress = 1;
    runtime.lastExpandedPx = targetPx;
  }

  const heightDelta = Math.abs(targetPx - currentPx);
  const progressDelta = Math.abs(targetProgress - currentProgress);
  if (heightDelta < 1 && progressDelta < 0.01) {
    syncLayoutForPrefs(prefs, { resizeExpanded });
    return null;
  }

  if (mode === "expand-dock") {
    if (hasDock && !dockEntry.node.hidden) run("layout.hide", { id: dockEntry.node.id });
    if (mainBlock.hidden) {
      run("layout.resize", { id: mainBlock.id, px: currentPx });
      run("layout.show", { id: mainBlock.id });
    }
  } else if (mode === "expand" || mode === "resize") {
    if (mainBlock.hidden) run("layout.show", { id: mainBlock.id });
    if (hasDock && !dockEntry.node.hidden) run("layout.hide", { id: dockEntry.node.id });
  }

  const baseDuration = mode === "expand" || mode === "expand-dock"
    ? EXPAND_ANIM_MS
    : (mode === "collapse" || mode === "collapse-dock" ? COLLAPSE_ANIM_MS : RESIZE_ANIM_MS);
  const frac = mode === "resize" ? 1 : Math.max(0.35, progressDelta);
  const durationMs = Math.max(MIN_ANIM_MS, Math.round(baseDuration * frac));
  const frameMs = refreshHz === 120 ? 8 : 16;

  runtime.animSeq += 1;
  const anim = {
    id: runtime.animSeq,
    blockId: mainBlock.id,
    dockId: hasDock ? dockEntry.node.id : null,
    mode,
    startPx: currentPx,
    targetPx,
    currentPx,
    finalSize,
    clearSavedExpanded,
    startProgress: currentProgress,
    targetProgress,
    progress: currentProgress,
    startedAt: Date.now(),
    durationMs,
    frameMs,
  };
  runtime.anim = anim;
  return anim;
}

function isStandardBucketGroup(buckets) {
  if (!buckets.length || buckets.length > 2) return false;
  const seen = new Set();
  for (const b of buckets) {
    if (b.label !== "5h" && b.label !== "7d") return false;
    if (seen.has(b.label)) return false;
    seen.add(b.label);
  }
  return true;
}

function slotStandardBuckets(buckets) {
  return [
    buckets.find((b) => b.label === "5h") ?? null,
    buckets.find((b) => b.label === "7d") ?? null,
  ];
}

function rowTooltip(provider, group, entry, now) {
  const lines = [`${provider.name} · ${group.name}`];
  for (const b of group.buckets) {
    lines.push(`${b.label}: ${formatPercent(b.remaining)} — ${formatReset(b.resetsAt, now, b.remaining)}`);
  }
  if (entry.status === "stale") {
    lines.push(`Stale: ${entry.error || STALE_FALLBACK}`);
  }
  return lines.join("\n");
}

export default class AgentLimits extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.isOverlay = Boolean(p.detail || p.overlay);
    this.isDock = !this.isOverlay && Boolean(p.dock);
    const tree = layout();
    const { mainEntry, dockEntry } = findBlocks(tree);
    const inheritedProps = (this.isOverlay || this.isDock) && !p.config
      ? (mainEntry?.node?.content?.props ?? (this.isOverlay ? dockEntry?.node?.content?.props : null) ?? null)
      : null;
    this.config = resolveConfig(p.config ?? (inheritedProps ? { ...inheritedProps, ...p } : p));
    this.closed = false;
    this.inFlight = new Set();
    this.debounceTokens = {};
    this.lastAutoAt = {};
    this.prevTerminals = null;
    this.claudeWatch = null;
    this.claudeWatchStarting = false;
    this.wasVisible = true;
    this.measuredWidth = null;
    this.measuredHeight = null;
    this.lastCanDock = canUseDock(tree, dockEntry);
    this.localDetectedReady = false;
    this.handoffWake = null;
    this.animWake = null;
    this.pendingAnim = null;
    this.ownerGeneration = 0;

    if (checking()) return;

    if (this.isOverlay) {
      cx.timer.every(30000, (cx) => cx.notify());
      // If opened from the Command Palette in a layout without a live host, fetch directly.
      if (!this.sidebarHostActive()) {
        cx.spawn((cx) => this.bootstrap(cx, false));
      }
      return;
    }

    runtime.instances.add(this);
    if (!this.isDock) {
      runtime.mainInstance = this;
    }
    this.startCommandLoop(cx);
    this.startHandoffListener(cx);
    this.startAnimLoop(cx);
    if (!runtime.owner || runtime.owner.closed) {
      this.claimOwnership(cx);
    }

    const initialPrefs = readPrefs(this.config);
    const migrateLegacyBarsHeight = initialPrefs.view === "rings"
      && !initialPrefs.collapsed
      && mainEntry?.node?.size?.px === DEFAULT_BARS_PX;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      if (this.closed) return;
      if (runtime.anim) {
        cx.notify();
        return;
      }
      syncLayoutForPrefs(readPrefs(this.config), {
        resizeExpanded: migrateLegacyBarsHeight,
      });
      cx.notify();
    });
  }

  claimOwnership(cx) {
    if (this.closed) return;
    runtime.owner = this;
    this.ownerGeneration += 1;
    const generation = this.ownerGeneration;
    this.clearStaleRefreshFlags();
    this.startWorkerLoop(cx, generation);
    cx.spawn((cx) => this.bootstrap(cx, true, generation));
    cx.timer.every(60000, (cx) => this.onTick(cx, generation));
  }

  isActiveOwner(generation = this.ownerGeneration) {
    return !this.closed && runtime.owner === this && this.ownerGeneration === generation;
  }

  enqueueWork(req) {
    if (req.kind === "refresh") {
      const target = req.provider ?? "all";
      const dup = runtime.workQueue.some((item) => item.kind === "refresh" && (item.provider === "all" || item.provider === target));
      if (dup) return;
      if (target === "all") {
        runtime.workQueue = runtime.workQueue.filter((item) => item.kind !== "refresh");
      }
    } else if (req.kind === "refreshStale") {
      if (runtime.workQueue.some((item) => item.kind === "refreshStale")) return;
    } else if (req.kind === "turnRefresh") {
      if (runtime.workQueue.some((item) => item.kind === "turnRefresh" && item.provider === req.provider)) return;
    }
    runtime.workQueue.push(req);
    wakeWorkLoop();
  }

  nextWorkItem() {
    if (runtime.workQueue.length) {
      return Promise.resolve(runtime.workQueue.shift());
    }
    return new Promise((resolve) => {
      runtime.workWake = () => resolve(runtime.workQueue.shift() ?? null);
    });
  }

  startWorkerLoop(cx, generation) {
    cx.spawn(async (cx) => {
      for (;;) {
        const req = await this.nextWorkItem();
        await cx.sleep(0);
        if (!this.isActiveOwner(generation)) return;
        if (!req) continue;
        if (req.kind === "refresh") {
          if (!req.provider || req.provider === "all") {
            cx.spawn((cx) => this.refreshAll(cx, req.manual !== false, generation));
          } else {
            cx.spawn((cx) => this.refreshProvider(req.provider, cx, { manual: req.manual !== false, generation }));
          }
        } else if (req.kind === "refreshStale") {
          cx.spawn((cx) => this.refreshStale(cx, generation));
        } else if (req.kind === "turnRefresh") {
          this.scheduleTurnRefresh(req.provider, cx, generation);
        }
      }
    });
  }

  startHandoffListener(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        await new Promise((resolve) => {
          this.handoffWake = resolve;
        });
        this.handoffWake = null;
        await cx.sleep(0);
        if (this.closed) return;
        if (!runtime.owner || runtime.owner.closed) {
          this.claimOwnership(cx);
        }
      }
    });
  }

  startAnimLoop(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        if (!this.pendingAnim) {
          await new Promise((resolve) => {
            this.animWake = resolve;
          });
          this.animWake = null;
        }
        const task = this.pendingAnim;
        this.pendingAnim = null;
        await cx.sleep(0);
        if (this.closed) return;
        if (!task) continue;
        if (task === "notify") {
          cx.notify();
          continue;
        }
        if (runtime.anim !== task) continue;
        cx.spawn((cx) => this.runLayoutAnimation(task, cx));
      }
    });
  }

  wakeAnimation(task) {
    this.pendingAnim = task;
    if (this.animWake) {
      const wake = this.animWake;
      this.animWake = null;
      wake();
    }
  }

  finishLayoutAnimation(anim, cx) {
    if (runtime.anim !== anim) return;
    runtime.anim = null;

    if (anim.mode === "collapse-dock" && anim.dockId) {
      run("layout.show", { id: anim.dockId });
      run("layout.hide", { id: anim.blockId });
      run("layout.resize", { id: anim.blockId, px: COLLAPSED_PX });
    } else {
      run("layout.resize", { id: anim.blockId, ...anim.finalSize });
      if (anim.dockId) {
        run("layout.hide", { id: anim.dockId });
      }
    }

    if (anim.clearSavedExpanded) {
      const raw = readRawPrefs();
      if (raw.expandedSize) {
        const { expandedSize: _drop, ...rest } = raw;
        setShared(PREFS_KEY, rest);
      }
    }

    if (cx) cx.notify();
    if (runtime.mainInstance && runtime.mainInstance !== this && !runtime.mainInstance.closed) {
      runtime.mainInstance.wakeAnimation("notify");
    }
  }

  async runLayoutAnimation(anim, cx) {
    const {
      id,
      blockId,
      startPx,
      targetPx,
      startProgress,
      targetProgress,
      durationMs,
      frameMs,
    } = anim;
    const initialDelay = Math.max(4, Math.round(frameMs / 2));
    let lastAppliedPx = startPx;
    let firstTick = true;

    for (;;) {
      await cx.sleep(firstTick ? initialDelay : frameMs);
      firstTick = false;

      if (this.closed) return;
      if (runtime.anim !== anim || runtime.anim.id !== id) return;
      if (window()?.visible === false) {
        this.finishLayoutAnimation(anim, cx);
        return;
      }

      const elapsed = Date.now() - anim.startedAt;
      const rawT = durationMs > 0 ? clamp01(elapsed / durationMs) : 1;
      if (rawT >= 1) {
        this.finishLayoutAnimation(anim, cx);
        return;
      }

      const eased = easeOutSmooth(rawT);
      const nextPx = roundHalfPx(lerp(startPx, targetPx, eased));
      anim.currentPx = nextPx;
      anim.progress = lerp(startProgress, targetProgress, eased);

      if (nextPx !== lastAppliedPx) {
        lastAppliedPx = nextPx;
        run("layout.resize", { id: blockId, px: nextPx });
      }
      cx.notify();
      if (runtime.mainInstance && runtime.mainInstance !== this && !runtime.mainInstance.closed) {
        runtime.mainInstance.wakeAnimation("notify");
      }
    }
  }

  applyLayoutForPrefs(prefs, { resizeExpanded = false, animate = false } = {}, cx = null) {
    const anim = planLayoutTransition(prefs, {
      resizeExpanded,
      animate,
      refreshHz: this.config.refreshHz,
    });
    if (!anim) return;

    const mainHost = runtime.mainInstance && !runtime.mainInstance.closed ? runtime.mainInstance : null;
    if (mainHost === this && cx) {
      cx.spawn((cx) => this.runLayoutAnimation(anim, cx));
      cx.notify();
      return;
    }
    if (mainHost) {
      mainHost.wakeAnimation(anim);
      return;
    }
    if (!this.isOverlay && cx) {
      cx.spawn((cx) => this.runLayoutAnimation(anim, cx));
      cx.notify();
      return;
    }
    const ownerHost = runtime.owner && !runtime.owner.closed ? runtime.owner : null;
    if (ownerHost) {
      ownerHost.wakeAnimation(anim);
      return;
    }
    this.finishLayoutAnimation(anim, cx);
  }

  startCommandLoop(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        await cx.sleep(0);
        if (this.closed) return;
        if (!cmd) continue;
        const now = Date.now();
        if (runtime.lastCommand.cmd === cmd && now - runtime.lastCommand.at < CMD_DEDUPE_MS) {
          continue;
        }
        runtime.lastCommand = { cmd, at: now };
        if (cmd === "toggle") {
          const prefs = readPrefs(this.config);
          this.updatePrefs({ collapsed: !prefs.collapsed }, { forceSync: true, animate: true }, cx);
        } else if (cmd === "collapse") {
          this.updatePrefs({ collapsed: true }, { forceSync: true, animate: true }, cx);
        } else if (cmd === "expand") {
          this.updatePrefs({ collapsed: false }, { forceSync: true, animate: true }, cx);
        } else if (cmd === "refresh") {
          this.triggerRefresh("all", cx);
        }
        cx.notify();
      }
    });
  }

  close() {
    this.closed = true;
    this.ownerGeneration += 1;
    this.claudeWatchStarting = false;
    if (runtime.anim && (runtime.mainInstance === this || (runtime.owner === this && !runtime.mainInstance))) {
      try {
        this.finishLayoutAnimation(runtime.anim, null);
      } catch {
        runtime.anim = null;
      }
    }
    if (this.claudeWatch) {
      try { this.claudeWatch.cancel(); } catch { /* ignore */ }
      this.claudeWatch = null;
    }
    if (this.handoffWake) {
      const wake = this.handoffWake;
      this.handoffWake = null;
      wake();
    }
    if (this.animWake) {
      const wake = this.animWake;
      this.animWake = null;
      wake();
    }
    if (!this.isOverlay) {
      runtime.instances.delete(this);
      if (runtime.mainInstance === this) {
        runtime.mainInstance = null;
      }
      if (runtime.owner === this) {
        runtime.owner = null;
        wakeWorkLoop();
        for (const candidate of runtime.instances) {
          if (!candidate.closed && candidate.handoffWake) {
            const wake = candidate.handoffWake;
            candidate.handoffWake = null;
            wake();
            break;
          }
        }
      }
    }
  }

  sidebarHostActive() {
    return Boolean(runtime.owner && !runtime.owner.closed) && hasHostBlock(layout());
  }

  isDetectedReady() {
    return Boolean(runtime.owner && !runtime.owner.closed ? runtime.detectedReady : this.localDetectedReady);
  }

  maybeSyncDockTransition(cx, prefs = readPrefs(this.config)) {
    if (this.isOverlay || checking()) return;
    const tree = layout();
    const { mainEntry, dockEntry } = findBlocks(tree);
    const dockNow = canUseDock(tree, dockEntry);
    if (dockEntry && mainEntry && dockNow !== this.lastCanDock) {
      this.lastCanDock = dockNow;
      if (prefs.collapsed) {
        cx.spawn(async (cx) => {
          await cx.sleep(0);
          if (this.closed) return;
          syncLayoutForPrefs(readPrefs(this.config));
          cx.notify();
        });
      }
    }
  }

  handleSizeChange(size, cx) {
    const width = logicalDimension(size?.width);
    const height = logicalDimension(size?.height);
    if (width === null && height === null) return;
    const prevWidth = this.measuredWidth;
    const prevHeight = this.measuredHeight;
    if (width !== null) {
      this.measuredWidth = width;
      if (!this.isDock) {
        runtime.lastMainWidth = width;
      }
    }
    if (height !== null) {
      this.measuredHeight = height;
    }
    this.maybeSyncDockTransition(cx);
    const widthChanged = width !== null && (prevWidth === null || Math.abs(prevWidth - width) >= 1);
    const heightChanged = height !== null && (prevHeight === null || Math.abs(prevHeight - height) >= 1);
    const animatingThis = Boolean(runtime.anim && !this.isDock && runtime.mainInstance === this);
    if (widthChanged || (heightChanged && !animatingThis)) {
      cx.notify();
    }
  }

  observeVisibleRender(visible, detected) {
    if (visible && !this.wasVisible) {
      this.wasVisible = true;
      this.enqueueWork({ kind: "refreshStale" });
    } else if (!visible) {
      this.wasVisible = false;
    }

    const prev = this.prevTerminals;
    const current = new Map();
    const triggered = new Set();
    const detectedSet = new Set(detected);

    for (const term of terminals()) {
      if (term.state !== "live") continue;
      let providerId = null;
      for (const id of PROVIDER_ORDER) {
        if (!detectedSet.has(id)) continue;
        if (PROVIDERS[id].matchTerminal(term)) {
          providerId = id;
          break;
        }
      }
      if (!providerId) continue;

      const { address, status, turn } = term;
      current.set(address, { status, turn, providerId });
      const before = prev?.get(address);
      if (!before) continue;

      const leftWorking = before.status === "working" && status !== "working";
      const turnAdvanced = (status === "done" || status === "blocked") && before.turn !== turn;
      if (leftWorking || turnAdvanced) {
        triggered.add(providerId);
      }
    }

    this.prevTerminals = current;
    for (const id of triggered) {
      this.enqueueWork({ kind: "turnRefresh", provider: id });
    }
  }

  mutateState(updater) {
    const current = readState();
    const next = {
      version: 1,
      detected: [...current.detected],
      providers: { ...current.providers },
    };
    updater(next);
    setShared(STATE_KEY, next);
    return next;
  }

  clearStaleRefreshFlags() {
    const current = readState();
    let changed = false;
    const providers = { ...current.providers };
    for (const [id, entry] of Object.entries(providers)) {
      if (entry?.refreshing) {
        providers[id] = { ...entry, refreshing: false, refreshingAt: null };
        changed = true;
      }
    }
    if (changed) {
      setShared(STATE_KEY, { ...current, providers });
    }
  }

  async bootstrap(cx, startWatchers, generation = this.ownerGeneration) {
    const detected = await detectProviders(this.config);
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    if (this.isOverlay) {
      this.localDetectedReady = true;
    } else {
      runtime.detectedReady = true;
    }
    const state = this.mutateState((s) => {
      s.detected = detected;
    });

    const now = Date.now();
    const tasks = [];
    for (const id of detected) {
      const provider = PROVIDERS[id];
      const entry = state.providers[id];
      if (id === "claude") {
        tasks.push(this.refreshProvider("claude", cx, { manual: true, generation }));
        if (startWatchers) this.startClaudeWatch(cx, generation);
        continue;
      }
      const age = entry?.snapshot?.updatedAt ? now - entry.snapshot.updatedAt : Infinity;
      if (provider.pollable && age >= this.config.pollMs) {
        tasks.push(this.refreshProvider(id, cx, { manual: false, generation }));
      }
    }
    await Promise.all(tasks);
    cx.notify();
  }

  startClaudeWatch(cx, generation = this.ownerGeneration) {
    if (this.claudeWatch || this.claudeWatchStarting) return;
    if (!this.isActiveOwner(generation)) return;
    this.claudeWatchStarting = true;
    cx.spawn(async (cx) => {
      try {
        await PROVIDERS.claude.ensureWatchDir(this.config);
        if (!this.isActiveOwner(generation)) return;
        const dir = dirname(this.config.claudeSnapshotPath);
        for (;;) {
          const watch = watchFolder(dir);
          this.claudeWatch = watch;
          let changed;
          try {
            changed = await watch;
          } catch {
            return;
          } finally {
            if (this.claudeWatch === watch) this.claudeWatch = null;
          }
          if (!this.isActiveOwner(generation)) return;
          if (!changed || !changed.length) return;
          await this.refreshProvider("claude", cx, { manual: true, generation });
        }
      } finally {
        this.claudeWatchStarting = false;
      }
    });
  }

  onTick(cx, generation = this.ownerGeneration) {
    if (!this.isActiveOwner(generation)) return;
    if (window()?.visible === false) {
      this.wasVisible = false;
      return;
    }
    this.enqueueWork({ kind: "refreshStale" });
    cx.notify();
  }

  async refreshStale(cx, generation = this.ownerGeneration) {
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    const state = readState();
    const detected = state.detected.length ? state.detected : await detectProviders(this.config);
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    if (!state.detected.length) {
      if (this.isOverlay) this.localDetectedReady = true;
      else runtime.detectedReady = true;
      if (detected.length) {
        this.mutateState((s) => { s.detected = detected; });
      }
    }
    const now = Date.now();
    const tasks = [];
    for (const id of detected) {
      const provider = PROVIDERS[id];
      if (!provider) continue;
      if (!provider.pollable) {
        tasks.push(this.refreshProvider(id, cx, { manual: false, generation }));
        continue;
      }
      const entry = state.providers[id];
      const lastGood = entry?.snapshot?.updatedAt ?? 0;
      const lastTry = entry?.lastAttemptAt ?? 0;
      const stale = now - lastGood >= this.config.pollMs;
      const cooled = now - lastTry >= this.config.pollMs;
      if (stale && cooled) {
        tasks.push(this.refreshProvider(id, cx, { manual: false, generation }));
      }
    }
    await Promise.all(tasks);
  }

  async refreshAll(cx, manual = true, generation = this.ownerGeneration) {
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    const state = readState();
    const detected = await detectProviders(this.config);
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    if (this.isOverlay) {
      this.localDetectedReady = true;
    } else {
      runtime.detectedReady = true;
    }
    this.mutateState((s) => { s.detected = detected; });
    if (detected.includes("claude") && !this.isOverlay) {
      this.startClaudeWatch(cx, generation);
    }
    const targets = detected.length ? detected : state.detected;
    await Promise.all(targets.map((id) => this.refreshProvider(id, cx, { manual, generation })));
  }

  async refreshProvider(id, cx, { manual = false, generation = this.ownerGeneration } = {}) {
    const provider = PROVIDERS[id];
    if (!provider) return;
    if (!this.isOverlay && !this.isActiveOwner(generation)) return;
    if (this.inFlight.has(id)) return;

    const now = Date.now();
    if (!manual && provider.pollable) {
      const prevAuto = this.lastAutoAt[id] ?? 0;
      if (now - prevAuto < AUTO_COOLDOWN_MS) return;
      this.lastAutoAt[id] = now;
    }

    this.inFlight.add(id);
    this.mutateState((s) => {
      const prev = s.providers[id] ?? {};
      s.providers[id] = { ...prev, refreshing: true, refreshingAt: now };
    });

    try {
      const outcome = await provider.fetch(this.config);
      if (!this.isOverlay && !this.isActiveOwner(generation)) return;
      const finishedAt = Date.now();
      this.mutateState((s) => {
        const prev = s.providers[id] ?? {};
        if (outcome.status === "ok") {
          s.providers[id] = {
            status: "ok",
            snapshot: outcome.snapshot,
            error: null,
            setupMessage: null,
            setupDetail: null,
            lastAttemptAt: finishedAt,
            refreshing: false,
            refreshingAt: null,
          };
        } else {
          s.providers[id] = {
            ...prev,
            status: "setup",
            error: null,
            setupMessage: outcome.message || "Setup needed",
            setupDetail: outcome.detail || null,
            lastAttemptAt: finishedAt,
            refreshing: false,
            refreshingAt: null,
          };
        }
      });
    } catch (err) {
      if (!this.isOverlay && !this.isActiveOwner(generation)) return;
      const finishedAt = Date.now();
      const message = err?.message || `Could not read ${provider.name} limits.`;
      this.mutateState((s) => {
        const prev = s.providers[id] ?? {};
        s.providers[id] = {
          ...prev,
          status: prev.snapshot ? "stale" : "error",
          error: message,
          lastAttemptAt: finishedAt,
          refreshing: false,
          refreshingAt: null,
        };
      });
    } finally {
      this.inFlight.delete(id);
      cx.notify();
    }
  }

  scheduleTurnRefresh(providerId, cx, generation = this.ownerGeneration) {
    const provider = PROVIDERS[providerId];
    if (!provider?.pollable) return;
    const token = (this.debounceTokens[providerId] ?? 0) + 1;
    this.debounceTokens[providerId] = token;
    cx.spawn(async (cx) => {
      await cx.sleep(TURN_DEBOUNCE_MS);
      if (!this.isActiveOwner(generation)) return;
      if (this.debounceTokens[providerId] !== token) return;
      if (window()?.visible === false) return;
      await this.refreshProvider(providerId, cx, { manual: false, generation });
    });
  }

  triggerRefresh(providerId, cx) {
    if (checking()) return;
    if (!this.isOverlay && (!runtime.owner || runtime.owner.closed)) {
      this.claimOwnership(cx);
    }
    if (runtime.owner && !runtime.owner.closed && (!this.isOverlay || this.sidebarHostActive())) {
      runtime.owner.enqueueWork({
        kind: "refresh",
        provider: providerId ?? "all",
        manual: true,
      });
      return;
    }
    if (!providerId || providerId === "all") {
      cx.spawn((cx) => this.refreshAll(cx, true));
    } else {
      cx.spawn((cx) => this.refreshProvider(providerId, cx, { manual: true }));
    }
  }

  openDetail() {
    if (checking()) return;
    openOverlay({
      mod: "agent-limits",
      kind: "popup",
      width: 420,
      height: 520,
      props: { detail: true, config: this.config },
    });
  }

  updatePrefs(patch, { forceSync = false, animate = false } = {}, cx = null) {
    if (checking()) return;
    const tree = layout();
    const { mainEntry } = findBlocks(tree);

    // Standalone dock without a main block cannot expand or collapse.
    const effectivePatch = { ...patch };
    if (!mainEntry && typeof effectivePatch.collapsed === "boolean") {
      delete effectivePatch.collapsed;
    }

    const raw = readRawPrefs();
    const before = resolvePrefs(this.config, raw);
    const nextSaved = { ...raw, ...effectivePatch };
    const after = resolvePrefs(this.config, nextSaved);
    const changed = after.view !== before.view
      || after.primaryOnly !== before.primaryOnly
      || after.collapsed !== before.collapsed;

    if (!changed && !forceSync) {
      return;
    }
    if (changed) {
      setShared(PREFS_KEY, nextSaved);
    }
    const expandingFromCollapsed = before.collapsed && !after.collapsed;
    const resizeExpanded = after.view !== before.view
      || after.primaryOnly !== before.primaryOnly
      || expandingFromCollapsed;
    this.applyLayoutForPrefs(
      after,
      { resizeExpanded, animate: Boolean(animate && this.config.animate) },
      cx,
    );
  }

  renderSpinner(id, size, color, bgColor) {
    if (window()?.active === false) {
      return svg("mods/workspace-chrome/spinner.svg").size(size).flex_none().text_color(color).spin(900);
    }
    const { tone, opacity } = spinnerToneAndOpacity(color, bgColor);
    const hz = this.config.refreshHz === 120 ? 120 : 60;
    return image(`mods/agent-limits/spinner-${tone}-${hz}.webp`)
      .id(id)
      .size(size)
      .flex_none()
      .opacity(opacity);
  }

  progressBar(fraction, height, t, fullWidth = false) {
    const widthPct = barWidthPercent(fraction);
    const color = healthColor(quotaHealth(fraction, this.config), t, "bars");
    const track = fullWidth ? div().w_full().flex_none() : div().flex_1().min_w(0);
    return track
      .h(height)
      .rounded_full()
      .bg(t.raised)
      .overflow_hidden()
      .when(widthPct > 0, (el) => el.child(div().h_full().w(`${widthPct}%`).rounded_full().bg(color)));
  }

  renderBucketBar(bucket, single, t) {
    const health = quotaHealth(bucket.remaining, this.config);
    const pctColor = health === "healthy" ? t.muted : healthColor(health, t, "bars");
    return h_flex()
      .flex_1()
      .min_w(0)
      .h(14)
      .items_center()
      .gap(single ? 6 : 4)
      .child(div().w(14).flex_none().text_size(10).text_color(t.dim).child(bucket.label))
      .child(this.progressBar(bucket.remaining, 4, t))
      .child(div().w(34).flex_none().whitespace_nowrap().text_right().text_size(10.5).text_color(pctColor).child(formatPercent(bucket.remaining)));
  }

  progressRing(fraction, size, t) {
    const step = ringStep(fraction);
    const color = healthColor(quotaHealth(fraction, this.config), t, "rings");
    return svg(`mods/agent-limits/rings/ring-${step}.svg`)
      .size(size)
      .flex_none()
      .text_color(color);
  }

  renderBucketRingCell(bucket, t) {
    if (!bucket) {
      return div().w(54).flex_none();
    }
    const health = quotaHealth(bucket.remaining, this.config);
    const pctColor = health === "healthy" ? t.muted : healthColor(health, t, "rings");
    return h_flex()
      .w(54)
      .flex_none()
      .items_center()
      .justify_end()
      .gap(2)
      .child(this.progressRing(bucket.remaining, 15, t))
      .child(
        div()
          .w(34)
          .flex_none()
          .whitespace_nowrap()
          .text_right()
          .text_size(11)
          .font_medium()
          .text_color(pctColor)
          .child(formatPercent(bucket.remaining)),
      );
  }

  renderBucketRingInline(bucket, t) {
    const health = quotaHealth(bucket.remaining, this.config);
    const pctColor = health === "healthy" ? t.muted : healthColor(health, t, "rings");
    return h_flex()
      .flex_none()
      .items_center()
      .gap(3)
      .child(this.progressRing(bucket.remaining, 14, t))
      .child(div().text_size(9.5).text_color(t.dim).child(bucket.label))
      .child(
        div()
          .whitespace_nowrap()
          .text_size(10.5)
          .font_medium()
          .text_color(pctColor)
          .child(formatPercent(bucket.remaining)),
      );
  }

  renderStaleBadge(group, entry, t) {
    return div()
      .id(`al-stale-${group.id}`)
      .flex_none()
      .text_size(10)
      .font_semibold()
      .text_color(t.working)
      .tooltip(entry.error || STALE_FALLBACK)
      .child("!");
  }

  renderHeaderRefreshButton(anyRefreshing, isBars, t) {
    const btnSize = isBars ? 18 : 16;
    const iconSize = isBars ? 11 : 10;
    return div()
      .id("al-refresh")
      .size(btnSize)
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(anyRefreshing ? "Refreshing limits…" : "Refresh limits")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.triggerRefresh("all", cx);
      })
      .child(
        anyRefreshing
          ? this.renderSpinner("al-spin-header", iconSize, t.muted, t.chrome)
          : svg("mods/agent-limits/refresh.svg").size(iconSize).flex_none(),
      );
  }

  renderGroupRowBars(provider, group, entry, rc) {
    const { t, now } = rc;
    const single = group.buckets.length === 1;
    const stale = entry.status === "stale";
    return v_flex()
      .id(`al-row-${group.id}`)
      .px(8)
      .py(3)
      .gap(2)
      .rounded(7)
      .flex_none()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(rowTooltip(provider, group, entry, now))
      .on_click(() => this.openDetail())
      .child(
        h_flex()
          .h(15)
          .items_center()
          .gap(6)
          .child(image(provider.icon).w(12).h(12).flex_none())
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11.5)
              .font_medium()
              .text_color(stale ? t.muted : t.foreground)
              .child(group.shortName),
          )
          .when(stale, (el) => el.child(this.renderStaleBadge(group, entry, t))),
      )
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .children(group.buckets.map((b) => this.renderBucketBar(b, single, t))),
      );
  }

  renderGroupRowRings(provider, group, entry, rc, useRingGrid) {
    const { t, now } = rc;
    const stale = entry.status === "stale";
    const bucketsEl = useRingGrid
      ? (() => {
          const [slot5h, slot7d] = slotStandardBuckets(group.buckets);
          return h_flex()
            .flex_none()
            .items_center()
            .gap(8)
            .child(this.renderBucketRingCell(slot5h, t))
            .child(this.renderBucketRingCell(slot7d, t));
        })()
      : h_flex()
          .flex_none()
          .items_center()
          .gap(8)
          .children(group.buckets.map((b) => this.renderBucketRingInline(b, t)));

    return h_flex()
      .id(`al-row-${group.id}`)
      .h(21)
      .px(6)
      .gap(6)
      .rounded(6)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(rowTooltip(provider, group, entry, now))
      .on_click(() => this.openDetail())
      .child(image(provider.icon).w(12).h(12).flex_none())
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .font_medium()
          .text_color(stale ? t.muted : t.foreground)
          .child(group.shortName),
      )
      .when(stale, (el) => el.child(this.renderStaleBadge(group, entry, t)))
      .child(bucketsEl);
  }

  renderStatusRow(provider, entry, refreshing, rc) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";
    const isError = entry.status === "error";
    const statusText = refreshing && !isError
      ? "Loading…"
      : isError
        ? (isBars ? "Limits unavailable" : "Unavailable")
        : "Waiting…";

    return h_flex()
      .id(`al-status-${provider.id}`)
      .h(isBars ? 26 : 21)
      .px(6)
      .gap(6)
      .rounded(6)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(entry.error || `${provider.name}: ${statusText}`)
      .on_click(() => this.openDetail())
      .child(image(provider.icon).w(12).h(12).flex_none())
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child(provider.shortName))
      .child(div().flex_1().min_w(0))
      .when(refreshing && !isError, (el) =>
        el.child(this.renderSpinner(`al-spin-status-${provider.id}`, 10, t.dim, t.chrome)),
      )
      .child(
        div()
          .truncate()
          .text_size(10.5)
          .text_color(isError ? t.working : t.dim)
          .child(statusText),
      );
  }

  renderHeaderCollapseButton(isBars, t, { chevronPath = "mods/agent-limits/chevron-down.svg", iconSizeOverride = null, collapsed = false } = {}) {
    const btnSize = isBars ? 18 : 16;
    const iconSize = iconSizeOverride ?? (isBars ? 11 : 10);
    return div()
      .id("al-collapse")
      .size(btnSize)
      .flex()
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(collapsed ? "Expand limits" : "Collapse limits")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.updatePrefs({ collapsed: !collapsed }, { forceSync: true, animate: true }, cx);
      })
      .child(svg(chevronPath).size(iconSize).flex_none());
  }

  renderSidebarHeader(rc, { anyRefreshing, anyWarning, useRingGrid, hideTitle = false }) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";
    const collapseBtn = this.renderHeaderCollapseButton(isBars, t);
    const titleEl = h_flex()
      .id("al-title")
      .gap(5)
      .items_center()
      .cursor_pointer()
      .on_click(() => this.openDetail())
      .when(!hideTitle, (el) =>
        el.child(div().text_size(isBars ? 11.5 : 10.5).font_medium().text_color(t.dim).child("Limits")),
      )
      .when(anyWarning, (el) => el.child(div().size(5).rounded_full().bg(t.working)));
    const refreshBtn = this.renderHeaderRefreshButton(anyRefreshing, isBars, t);

    if (isBars) {
      return h_flex()
        .h(26)
        .pl(12)
        .pr(16)
        .pt(6)
        .pb(2)
        .flex_none()
        .items_center()
        .justify_between()
        .child(
          h_flex()
            .items_center()
            .gap(4)
            .child(collapseBtn)
            .child(titleEl),
        )
        .child(refreshBtn);
    }

    return h_flex()
      .h(22)
      .pl(10)
      .pr(14)
      .pt(4)
      .pb(1)
      .flex_none()
      .items_center()
      .gap(6)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(3)
          .child(collapseBtn)
          .when(!hideTitle || anyWarning, (el) => el.child(titleEl))
          .child(refreshBtn),
      )
      .when(useRingGrid, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .items_center()
            .gap(8)
            .child(div().w(54).text_right().pr(2).text_size(10).text_color(t.dim).child("5h"))
            .child(div().w(54).text_right().pr(2).text_size(10).text_color(t.dim).child("7d")),
        ),
      );
  }

  buildExpandedModel(rc, effectiveWidth) {
    const { t, state, now, prefs } = rc;
    const isBars = prefs.view === "bars";
    const detected = state.detected;
    const { visible, setupOnly } = partitionSidebarProviders(state);
    const refreshTargets = visible.length ? visible : detected;
    const anyRefreshing = refreshTargets.some((id) => isEntryRefreshing(state.providers[id], now));
    const anyWarning = visible.some((id) => {
      const st = state.providers[id]?.status;
      return st === "error" || st === "stale";
    });

    const entries = visible.map((id) => {
      const entry = state.providers[id] ?? {};
      const groups = selectSidebarGroups(id, entry.snapshot, prefs.primaryOnly);
      return { id, provider: PROVIDERS[id], entry, refreshing: isEntryRefreshing(entry, now), groups };
    });
    const visibleGroups = entries.flatMap((e) => e.groups);
    const useRingGrid = !isBars && visibleGroups.length > 0 && visibleGroups.every((g) => isStandardBucketGroup(g.buckets));
    const hideTitle = useRingGrid && effectiveWidth < 210;

    const rows = [];
    const emptyTextSize = isBars ? 11.5 : 11;
    if (checking()) {
      rows.push(
        h_flex()
          .flex_none()
          .px(6)
          .py(isBars ? 4 : 3)
          .gap(6)
          .items_center()
          .text_size(emptyTextSize)
          .text_color(t.dim)
          .child("Agent limits preview"),
      );
    } else if (!detected.length && !this.isDetectedReady()) {
      rows.push(
        h_flex()
          .flex_none()
          .px(6)
          .py(isBars ? 6 : 4)
          .gap(6)
          .items_center()
          .text_size(emptyTextSize)
          .text_color(t.dim)
          .child(this.renderSpinner("al-spin-detect", 11, t.dim, t.chrome))
          .child("Detecting agents…"),
      );
    } else if (!detected.length) {
      rows.push(
        div()
          .id("al-empty")
          .flex_none()
          .px(6)
          .py(isBars ? 4 : 3)
          .rounded(6)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.openDetail())
          .text_size(emptyTextSize)
          .text_color(t.dim)
          .child("No supported agents found"),
      );
    } else if (!entries.length) {
      rows.push(
        div()
          .id("al-setup-only")
          .flex_none()
          .px(6)
          .py(isBars ? 4 : 3)
          .rounded(6)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip([...setupTooltipLines(setupOnly, state), "Click to view setup instructions"].join("\n"))
          .on_click(() => this.openDetail())
          .text_size(emptyTextSize)
          .text_color(t.dim)
          .child("Setup needed"),
      );
    } else {
      for (const { provider, entry, refreshing, groups } of entries) {
        if (groups.length) {
          for (const group of groups) {
            rows.push(
              isBars
                ? this.renderGroupRowBars(provider, group, entry, rc)
                : this.renderGroupRowRings(provider, group, entry, rc, useRingGrid),
            );
          }
          continue;
        }
        rows.push(this.renderStatusRow(provider, entry, refreshing, rc));
      }
    }

    return { isBars, anyRefreshing, anyWarning, useRingGrid, hideTitle, rows };
  }

  renderSidebarExpanded(rc, effectiveWidth, { animating = false } = {}) {
    const { t } = rc;
    const { isBars, anyRefreshing, anyWarning, useRingGrid, hideTitle, rows } = this.buildExpandedModel(rc, effectiveWidth);

    const body = v_flex()
      .id("al-body")
      .flex_1()
      .min_h(0)
      .px(8)
      .when(!isBars, (el) => el.pt(1))
      .pb(isBars ? 6 : 5)
      .gap(isBars ? 2 : 1)
      .when(animating, (el) => el.overflow_hidden())
      .when(!animating, (el) => el.overflow_y_scrollbar())
      .children(rows);

    return v_flex()
      .id("al-expanded")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .when(animating, (el) => el.overflow_hidden())
      .text_size(12)
      .on_size_change((size, cx) => this.handleSizeChange(size, cx))
      .child(this.renderSidebarHeader(rc, { anyRefreshing, anyWarning, useRingGrid, hideTitle }))
      .child(body);
  }

  renderSidebarTransition(rc, effectiveWidth, anim) {
    const { t, prefs } = rc;
    const p = clamp01(anim.progress);
    const isDockTransition = anim.mode === "collapse-dock" || anim.mode === "expand-dock";

    if (p >= 0.999) {
      return this.renderSidebarExpanded(rc, effectiveWidth, { animating: true });
    }

    const model = this.buildExpandedModel(rc, effectiveWidth);
    const { isBars, anyRefreshing, anyWarning, useRingGrid, hideTitle, rows } = model;
    const folded = isDockTransition ? null : this.buildFoldedSummary(rc, effectiveWidth);

    const btnSize = isBars ? 18 : 16;
    const iconSize = lerp(11, isBars ? 11 : 10, p);
    const headerH = isDockTransition ? (isBars ? 26 : 22) : lerp(27, isBars ? 26 : 22, p);
    const headerPl = isDockTransition ? (isBars ? 12 : 10) : lerp(17.5 - btnSize / 2, isBars ? 12 : 10, p);
    const headerPr = isDockTransition ? (isBars ? 16 : 14) : lerp(8, isBars ? 16 : 14, p);
    const headerPt = isDockTransition ? (isBars ? 6 : 4) : lerp(0, isBars ? 6 : 4, p);
    const headerPb = isDockTransition ? (isBars ? 2 : 1) : lerp(0, isBars ? 2 : 1, p);
    const foldedLeftGap = Math.max(0, 4 - (btnSize - 11) / 2);
    const leftGap = isDockTransition ? (isBars ? 4 : 3) : lerp(foldedLeftGap, isBars ? 4 : 3, p);

    const foldedSummaryOpacity = isDockTransition ? 0 : clamp01(1 - p / 0.34);
    const expandedChromeOpacity = isDockTransition ? clamp01(p) : clamp01((p - 0.4) / 0.6);
    const bodyOpacity = isDockTransition ? clamp01(p) : clamp01((p - 0.08) / 0.68);
    const showFoldedTitle = folded ? folded.showLabel : !hideTitle;
    const titleOpacity = showFoldedTitle && !hideTitle
      ? 1
      : (!showFoldedTitle && hideTitle ? 0 : (showFoldedTitle ? clamp01(1 - p / 0.5) : clamp01((p - 0.2) / 0.6)));
    const titleSize = isDockTransition ? (isBars ? 11.5 : 10.5) : lerp(11, isBars ? 11.5 : 10.5, p);

    const chevronBtn = this.renderHeaderCollapseButton(isBars, t, {
      chevronPath: isDockTransition ? "mods/agent-limits/chevron-down.svg" : chevronPathForProgress(p),
      iconSizeOverride: iconSize,
      collapsed: prefs.collapsed,
    });
    const titleEl = h_flex()
      .id("al-title")
      .gap(5)
      .items_center()
      .cursor_pointer()
      .on_click(() => this.openDetail())
      .when(titleOpacity > 0.01, (el) =>
        el.child(
          div()
            .text_size(titleSize)
            .font_medium()
            .text_color(t.dim)
            .opacity(titleOpacity)
            .child("Limits"),
        ),
      )
      .when(anyWarning, (el) => el.child(div().size(5).rounded_full().bg(t.working)));
    const refreshBtn = this.renderHeaderRefreshButton(anyRefreshing, isBars, t).opacity(expandedChromeOpacity);

    const header = isBars
      ? h_flex()
          .relative()
          .h(headerH)
          .pl(headerPl)
          .pr(headerPr)
          .pt(headerPt)
          .pb(headerPb)
          .flex_none()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .items_center()
              .gap(leftGap)
              .child(chevronBtn)
              .child(titleEl),
          )
          .child(refreshBtn)
      : h_flex()
          .relative()
          .h(headerH)
          .pl(headerPl)
          .pr(headerPr)
          .pt(headerPt)
          .pb(headerPb)
          .flex_none()
          .items_center()
          .gap(6)
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .items_center()
              .gap(leftGap)
              .child(chevronBtn)
              .when(titleOpacity > 0.01 || anyWarning, (el) => el.child(titleEl))
              .child(refreshBtn),
          )
          .when(useRingGrid, (el) =>
            el.child(
              h_flex()
                .flex_none()
                .items_center()
                .gap(8)
                .opacity(expandedChromeOpacity)
                .child(div().w(54).text_right().pr(2).text_size(10).text_color(t.dim).child("5h"))
                .child(div().w(54).text_right().pr(2).text_size(10).text_color(t.dim).child("7d")),
            ),
          );

    const headerWithSummary = folded && foldedSummaryOpacity > 0.01
      ? header.child(
          h_flex()
            .id("al-folded-summary-fade")
            .absolute()
            .top(0)
            .bottom(0)
            .right(8)
            .items_center()
            .opacity(foldedSummaryOpacity)
            .child(
              h_flex()
                .h(20)
                .px(4)
                .gap(folded.useMiniBars ? 6 : 7)
                .items_center()
                .children(folded.rightContent),
            ),
        )
      : header;

    const root = v_flex()
      .id("al-expanded")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .overflow_hidden()
      .text_size(12)
      .on_size_change((size, cx) => this.handleSizeChange(size, cx))
      .child(headerWithSummary)
      .child(
        v_flex()
          .id("al-body")
          .flex_1()
          .min_h(0)
          .px(8)
          .when(!isBars, (el) => el.pt(1))
          .pb(isBars ? 6 : 5)
          .gap(isBars ? 2 : 1)
          .overflow_hidden()
          .opacity(bodyOpacity)
          .children(rows),
      );

    return isDockTransition ? root.opacity(clamp01(p)) : root;
  }

  summarizeProviders(rc, { primaryOnly = false } = {}) {
    const { state, now } = rc;
    const { visible, setupOnly } = partitionSidebarProviders(state);
    const items = [];
    const tooltipLines = [];
    let anyRefreshing = false;
    let anyWarning = false;
    let overallWorst = null;

    for (const id of visible) {
      const provider = PROVIDERS[id];
      const entry = state.providers[id] ?? {};
      const refreshing = isEntryRefreshing(entry, now);
      const stale = entry.status === "stale";
      const error = entry.status === "error";
      if (refreshing) anyRefreshing = true;
      if (error || stale) anyWarning = true;

      const groups = selectSidebarGroups(id, entry.snapshot, primaryOnly);
      const worst = worstFraction(groups);
      if (worst !== null && (overallWorst === null || worst < overallWorst)) {
        overallWorst = worst;
      }

      let line;
      if (worst !== null) {
        const parts = groups.map((g) => {
          const bStr = g.buckets.map((b) => `${b.label} ${formatPercent(b.remaining)}`).join(", ");
          return `${g.shortName}: ${bStr}`;
        });
        line = `${provider.name} — ${parts.join(" · ")}`;
        if (stale) {
          line += ` (stale: ${entry.error || STALE_FALLBACK})`;
        }
        if (refreshing) {
          line += " · refreshing…";
        }
      } else if (refreshing) {
        line = `${provider.name} — Refreshing…`;
      } else if (error) {
        line = `${provider.name} — ${entry.error || "Unavailable"}`;
      } else {
        line = `${provider.name} — Waiting…`;
      }
      tooltipLines.push(line);

      items.push({
        id,
        provider,
        entry,
        groups,
        worst,
        refreshing,
        stale,
        error,
      });
    }

    const fallbackTooltip = setupOnly.length
      ? [...setupTooltipLines(setupOnly, state), "Click to view setup instructions"].join("\n")
      : "Agent limits";

    return {
      items,
      setupOnly,
      tooltip: tooltipLines.join("\n") || fallbackTooltip,
      anyRefreshing,
      anyWarning,
      overallWorst,
    };
  }

  renderCompactProviderBadge(item, rc, { idPrefix, barStyle = "pct", ringSize = 13, iconSize = 11, gap = 3 }) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";

    if (isBars && barStyle === "mini") {
      let lower;
      if (item.worst !== null) {
        lower = this.progressBar(item.worst, 3, t, true);
      } else if (item.refreshing) {
        lower = this.renderSpinner(`${idPrefix}-spin-${item.id}`, 8, t.dim, t.chrome);
      } else if (item.error) {
        lower = div().text_size(8.5).font_semibold().text_color(t.working).child("!");
      } else {
        lower = div().w(14).h(3).rounded_full().bg(t.raised);
      }
      return v_flex()
        .id(`${idPrefix}-${item.id}`)
        .w(18)
        .flex_none()
        .items_center()
        .justify_center()
        .gap(2)
        .child(image(item.provider.icon).w(iconSize).h(iconSize).flex_none())
        .child(lower);
    }

    let indicator;
    if (item.worst !== null) {
      if (isBars) {
        const health = quotaHealth(item.worst, this.config);
        const color = health === "healthy" ? t.muted : healthColor(health, t, "bars");
        indicator = div().whitespace_nowrap().text_size(10.5).font_medium().text_color(color).child(formatPercent(item.worst));
      } else {
        indicator = this.progressRing(item.worst, ringSize, t);
      }
    } else if (item.refreshing) {
      indicator = this.renderSpinner(`${idPrefix}-spin-${item.id}`, 11, t.dim, t.chrome);
    } else if (item.error) {
      indicator = div().text_size(10.5).font_semibold().text_color(t.working).child("!");
    } else {
      indicator = div().text_size(10.5).text_color(t.dim).child("–");
    }

    return h_flex()
      .id(`${idPrefix}-${item.id}`)
      .flex_none()
      .items_center()
      .gap(gap)
      .child(image(item.provider.icon).w(iconSize).h(iconSize).flex_none())
      .child(indicator);
  }

  renderAggregateIndicator(summary, rc, { idPrefix, ringSize = 14 }) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";
    if (summary.overallWorst !== null) {
      if (isBars) {
        const health = quotaHealth(summary.overallWorst, this.config);
        const color = health === "healthy" ? t.muted : healthColor(health, t, "bars");
        return div().whitespace_nowrap().text_size(10.5).font_medium().text_color(color).child(formatPercent(summary.overallWorst));
      }
      return this.progressRing(summary.overallWorst, ringSize, t);
    }
    if (summary.anyRefreshing) {
      return this.renderSpinner(`${idPrefix}-spin`, 12, t.dim, t.chrome);
    }
    if (summary.anyWarning) {
      return div().text_size(10.5).font_semibold().text_color(t.working).child("!");
    }
    return div().text_size(10.5).text_color(t.dim).child("–");
  }

  buildFoldedSummary(rc, effectiveWidth) {
    const { t, state, prefs } = rc;
    const isBars = prefs.view === "bars";
    const summary = this.summarizeProviders(rc, { primaryOnly: false });
    const detected = state.detected;
    const showLabel = effectiveWidth >= 195;
    const neededPctWidth = (showLabel ? 70 : 28)
      + (summary.anyWarning ? 9 : 0)
      + 18
      + summary.items.length * 48
      + Math.max(0, summary.items.length - 1) * 7;
    const useMiniBars = isBars && effectiveWidth < Math.max(summary.items.length >= 3 ? 252 : 0, neededPctWidth);

    const rightContent = summary.items.length
      ? summary.items.map((item) =>
          this.renderCompactProviderBadge(item, rc, {
            idPrefix: "al-folded",
            barStyle: useMiniBars ? "mini" : "pct",
            ringSize: 13,
            iconSize: 11,
            gap: 3,
          }),
        )
      : [
          !detected.length && !this.isDetectedReady() && !checking()
            ? this.renderSpinner("al-folded-detect", 11, t.dim, t.chrome)
            : div().text_size(10.5).text_color(t.dim).child(summary.setupOnly.length ? "Setup" : "–"),
        ];

    return { summary, showLabel, useMiniBars, rightContent };
  }

  renderSidebarFolded(rc, effectiveWidth) {
    const { t } = rc;
    const { summary, showLabel, useMiniBars, rightContent } = this.buildFoldedSummary(rc, effectiveWidth);

    return h_flex()
      .id("al-folded")
      .size_full()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .px(8)
      .gap(4)
      .items_center()
      .on_size_change((size, cx) => this.handleSizeChange(size, cx))
      .child(
        h_flex()
          .id("al-expand")
          .h(20)
          .px(4)
          .gap(4)
          .rounded(5)
          .flex_none()
          .items_center()
          .cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Expand limits")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.updatePrefs({ collapsed: false }, { forceSync: true, animate: true }, cx);
          })
          .child(svg("mods/agent-limits/chevron-right.svg").size(11).flex_none())
          .when(showLabel, (el) => el.child(div().text_size(11).font_medium().child("Limits")))
          .when(summary.anyWarning, (el) => el.child(div().size(5).rounded_full().bg(t.working))),
      )
      .child(div().flex_1().min_w(0))
      .child(
        h_flex()
          .id("al-folded-summary")
          .h(20)
          .px(4)
          .gap(useMiniBars ? 6 : 7)
          .rounded(5)
          .flex_none()
          .items_center()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(summary.tooltip)
          .on_click(() => this.openDetail())
          .children(rightContent),
      );
  }

  renderDock(rc) {
    const { t, state, prefs } = rc;
    const isBars = prefs.view === "bars";
    const summary = this.summarizeProviders(rc, { primaryOnly: false });
    const detected = state.detected;
    const { mainEntry, dockEntry } = findBlocks(layout());
    const canExpand = Boolean(mainEntry?.node?.id);
    const dockWidth = this.measuredWidth ?? dockEntry?.node?.size?.px ?? DEFAULT_DOCK_PX;
    const dockHeight = this.measuredHeight ?? dockEntry?.parent?.size?.px ?? dockEntry?.node?.size?.px ?? 69;
    const isCompactHeight = dockHeight <= COMPACT_DOCK_MAX_HEIGHT;
    const itemWidth = isBars ? 18 : 26;
    const neededWidth = summary.items.length * itemWidth
      + Math.max(0, summary.items.length - 1) * 4
      + (canExpand ? 22 : 0)
      + 16;
    const useAggregate = summary.items.length > 0 && dockWidth < neededWidth;

    let badgeChildren;
    if (!summary.items.length) {
      badgeChildren = [
        !detected.length && !this.isDetectedReady() && !checking()
          ? this.renderSpinner("al-dock-detect", 11, t.dim, t.chrome)
          : div().text_size(11).text_color(t.dim).child(
              dockWidth < 68 ? "–" : (summary.setupOnly.length ? "Setup" : "Limits"),
            ),
      ];
    } else if (useAggregate) {
      badgeChildren = [this.renderAggregateIndicator(summary, rc, { idPrefix: "al-dock-agg", ringSize: 14 })];
    } else {
      badgeChildren = summary.items.map((item) =>
        this.renderCompactProviderBadge(item, rc, {
          idPrefix: "al-dock",
          barStyle: "mini",
          ringSize: 13,
          iconSize: 11,
          gap: 2,
        }),
      );
    }

    const summaryEl = h_flex()
      .id("al-dock-summary")
      .relative()
      .h(24)
      .px(3)
      .gap(4)
      .rounded(7)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(summary.tooltip)
      .on_click(() => this.openDetail())
      .children(badgeChildren)
      .when(summary.anyWarning, (el) =>
        el.child(div().absolute().top(2).right(2).size(5).rounded_full().bg(t.working)),
      );

    const expandEl = div()
      .id("al-dock-expand")
      .size(20)
      .flex()
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Expand limits")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.updatePrefs({ collapsed: false }, { forceSync: true, animate: true }, cx);
      })
      .child(svg("mods/agent-limits/chevron-up.svg").size(11).flex_none());

    if (isCompactHeight) {
      return h_flex()
        .id("al-dock")
        .size_full()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .pl(2)
        .pr(6)
        .items_center()
        .justify_end()
        .gap(2)
        .on_size_change((size, cx) => this.handleSizeChange(size, cx))
        .child(summaryEl)
        .when(canExpand, (el) => el.child(expandEl));
    }

    return v_flex()
      .id("al-dock")
      .size_full()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .pl(2)
      .pr(6)
      .pt(4)
      .on_size_change((size, cx) => this.handleSizeChange(size, cx))
      .child(
        h_flex()
          .h(28)
          .w_full()
          .items_center()
          .justify_end()
          .gap(2)
          .child(summaryEl)
          .when(canExpand, (el) => el.child(expandEl)),
      );
  }

  renderSidebarRail(rc) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";

    if (prefs.collapsed) {
      const summary = this.summarizeProviders(rc, { primaryOnly: false });
      const compactEl = this.renderAggregateIndicator(summary, rc, { idPrefix: "al-rail-mini", ringSize: 15 });

      return h_flex()
        .id("al-rail")
        .relative()
        .size_full()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .items_center()
        .justify_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(summary.tooltip)
        .on_size_change((size, cx) => this.handleSizeChange(size, cx))
        .on_click(() => this.openDetail())
        .child(compactEl)
        .when(summary.anyWarning && summary.overallWorst !== null, (el) =>
          el.child(div().absolute().top(4).right(6).size(5).rounded_full().bg(t.working)),
        );
    }

    const summary = this.summarizeProviders(rc, { primaryOnly: prefs.primaryOnly });
    const items = summary.items.map((item) =>
      this.renderCompactProviderBadge(item, rc, {
        idPrefix: "al-rail",
        barStyle: "pct",
        ringSize: 14,
        iconSize: isBars ? 13 : 12,
        gap: 4,
      })
        .h(isBars ? 22 : 20)
        .px(4)
        .rounded(6)
        .justify_center()
        .hover((s) => s.bg(t.hover)),
    );

    if (!items.length) {
      items.push(div().text_size(10.5).text_color(t.dim).child("–"));
    }

    return v_flex()
      .id("al-rail")
      .size_full()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .py(isBars ? 6 : 4)
      .px(4)
      .gap(isBars ? 4 : 2)
      .items_center()
      .justify_center()
      .cursor_pointer()
      .tooltip(summary.tooltip)
      .on_size_change((size, cx) => this.handleSizeChange(size, cx))
      .on_click(() => this.openDetail())
      .children(items);
  }

  renderSegmented(idPrefix, options, activeValue, onSelect, t) {
    return h_flex()
      .p(2)
      .gap(2)
      .rounded(6)
      .bg(t.raised)
      .items_center()
      .children(
        options.map((opt) => {
          const active = opt.value === activeValue;
          return div()
            .id(`${idPrefix}-${opt.key}`)
            .px(8)
            .py(2)
            .rounded(4)
            .cursor_pointer()
            .text_size(11)
            .font_medium()
            .when(active, (el) => el.bg(t.surface).text_color(t.foreground))
            .when(!active, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) => {
              if (!active) onSelect(opt.value, cx);
            })
            .child(opt.label);
        }),
      );
  }

  renderDetail(rc) {
    const { t, state, now, prefs } = rc;
    const detected = state.detected;
    const anyRefreshing = detected.some((id) => isEntryRefreshing(state.providers[id], now));
    const isBars = prefs.view === "bars";

    const cards = detected.map((id) => {
      const provider = PROVIDERS[id];
      const entry = state.providers[id] ?? {};
      const refreshing = isEntryRefreshing(entry, now);
      const snap = entry.snapshot;
      const age = formatAge(snap?.updatedAt, now);

      return v_flex()
        .id(`al-card-${id}`)
        .p(10)
        .gap(6)
        .rounded(8)
        .bg(t.surface)
        .border(1)
        .border_color(t.border)
        .child(
          h_flex()
            .items_center()
            .gap(7)
            .child(image(provider.icon).w(16).h(16).flex_none())
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child(provider.name))
            .when(Boolean(snap?.plan), (el) =>
              el.child(
                div()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(t.raised)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(snap.plan),
              ),
            )
            .child(div().flex_1().min_w(0))
            .when(Boolean(age), (el) =>
              el.child(div().text_size(10.5).text_color(t.dim).child(age)),
            )
            .child(
              div()
                .id(`al-card-refresh-${id}`)
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .cursor_pointer()
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(refreshing ? `Refreshing ${provider.name}…` : `Refresh ${provider.name}`)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.triggerRefresh(id, cx);
                })
                .child(
                  refreshing
                    ? this.renderSpinner(`al-spin-card-${id}`, 12, t.muted, t.surface)
                    : svg("mods/agent-limits/refresh.svg").size(12).flex_none(),
                ),
            ),
        )
        .when(Boolean(entry.error), (el) =>
          el.child(
            div()
              .px(8)
              .py(6)
              .rounded(6)
              .bg(t.raised)
              .border(1)
              .border_color(t.working)
              .text_size(11.5)
              .text_color(t.working)
              .child(entry.error),
          ),
        )
        .when(entry.status === "setup", (el) =>
          el.child(
            v_flex()
              .gap(3)
              .child(div().text_size(12).font_medium().text_color(t.muted).child(entry.setupMessage || "Setup needed"))
              .when(Boolean(entry.setupDetail), (inner) =>
                inner.child(div().text_size(11.5).text_color(t.dim).child(entry.setupDetail)),
              ),
          ),
        )
        .when(!snap && entry.status !== "setup" && !entry.error, (el) =>
          el.child(
            h_flex()
              .gap(6)
              .items_center()
              .text_size(12)
              .text_color(t.dim)
              .when(refreshing, (inner) =>
                inner.child(this.renderSpinner(`al-spin-fetching-${id}`, 12, t.dim, t.surface)),
              )
              .child(refreshing ? `Fetching ${provider.name} limits…` : "No snapshot yet."),
          ),
        )
        .when(Boolean(snap?.groups?.length), (el) =>
          el.children(
            snap.groups.map((group) =>
              v_flex()
                .gap(5)
                .pt(2)
                .child(
                  v_flex()
                    .gap(1)
                    .child(div().text_size(12).font_medium().text_color(t.foreground).child(group.name))
                    .when(Boolean(group.description), (inner) =>
                      inner.child(div().text_size(10.5).text_color(t.dim).child(group.description)),
                    ),
                )
                .children(
                  group.buckets.map((bucket) => {
                    const health = quotaHealth(bucket.remaining, this.config);
                    const pctColor = health === "healthy"
                      ? t.foreground
                      : healthColor(health, t, isBars ? "bars" : "rings");
                    if (isBars) {
                      return v_flex()
                        .gap(3)
                        .child(
                          h_flex()
                            .items_center()
                            .gap(8)
                            .child(div().text_size(11.5).text_color(t.muted).child(bucket.fullLabel))
                            .child(div().flex_1().min_w(0).truncate().text_right().text_size(10.5).text_color(t.dim).child(formatReset(bucket.resetsAt, now, bucket.remaining)))
                            .child(div().w(34).flex_none().text_right().text_size(11.5).font_semibold().text_color(pctColor).child(formatPercent(bucket.remaining))),
                        )
                        .child(this.progressBar(bucket.remaining, 5, t, true));
                    }
                    return h_flex()
                      .items_center()
                      .gap(10)
                      .py(2)
                      .child(this.progressRing(bucket.remaining, 22, t))
                      .child(
                        v_flex()
                          .flex_1()
                          .min_w(0)
                          .gap(1)
                          .child(div().text_size(11.5).text_color(t.muted).child(bucket.fullLabel))
                          .child(div().truncate().text_size(10.5).text_color(t.dim).child(formatReset(bucket.resetsAt, now, bucket.remaining))),
                      )
                      .child(div().w(38).flex_none().text_right().text_size(12).font_semibold().text_color(pctColor).child(formatPercent(bucket.remaining)));
                  }),
                ),
            ),
          ),
        )
        .when(Boolean(snap?.extras?.length), (el) =>
          el.child(
            v_flex()
              .pt(4)
              .border_t(1)
              .border_color(t.border)
              .gap(2)
              .children(
                snap.extras.map((line) =>
                  div().text_size(11).text_color(t.muted).child(line),
                ),
              ),
          ),
        );
    });

    return v_flex()
      .id("al-detail")
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12.5)
      .text_color(t.foreground)
      .child(
        h_flex()
          .flex_none()
          .items_center()
          .justify_between()
          .child(div().text_size(14.5).font_semibold().child("Agent limits"))
          .child(
            div()
              .id("al-close")
              .size(24)
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => {
                if (props()?.overlay) closeOverlay(props().overlay);
              })
              .child(svg("mods/workspace-chrome/x.svg").size(14)),
          ),
      )
      .child(
        h_flex()
          .id("al-prefs")
          .flex_none()
          .px(10)
          .py(6)
          .rounded(8)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .child(div().text_size(11).text_color(t.dim).child("View"))
              .child(
                this.renderSegmented(
                  "al-view",
                  [
                    { key: "bars", value: "bars", label: "Bars" },
                    { key: "rings", value: "rings", label: "Rings" },
                  ],
                  prefs.view,
                  (view, cx) => this.updatePrefs({ view }, { animate: true }, cx),
                  t,
                ),
              ),
          )
          .when(Boolean(findBlocks(layout()).mainEntry), (el) =>
            el.child(
              h_flex()
                .items_center()
                .gap(6)
                .child(div().text_size(11).text_color(t.dim).child("Sidebar"))
                .child(
                  this.renderSegmented(
                    "al-groups",
                    [
                      { key: "all", value: "all", label: "All" },
                      { key: "primary", value: "primary", label: "Primary" },
                      { key: "compact", value: "compact", label: "Compact" },
                    ],
                    prefs.collapsed ? "compact" : (prefs.primaryOnly ? "primary" : "all"),
                    (mode, cx) => {
                      if (mode === "compact") {
                        this.updatePrefs({ collapsed: true }, { forceSync: true, animate: true }, cx);
                      } else {
                        this.updatePrefs({ primaryOnly: mode === "primary", collapsed: false }, { forceSync: true, animate: true }, cx);
                      }
                    },
                    t,
                  ),
                ),
            ),
          ),
      )
      .child(
        v_flex()
          .id("al-detail-list")
          .flex_1()
          .min_h(0)
          .gap(10)
          .overflow_y_scrollbar()
          .when(cards.length > 0, (el) => el.children(cards))
          .when(cards.length === 0, (el) =>
            el.child(
              div()
                .p(12)
                .rounded(8)
                .bg(t.surface)
                .border(1)
                .border_color(t.border)
                .text_size(12)
                .text_color(t.muted)
                .child("No supported coding agent CLIs (agy, codex, claude) were detected on this machine."),
            ),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .pt(6)
          .border_t(1)
          .border_color(t.border)
          .items_center()
          .justify_between()
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(`Polls every ${this.config.pollMinutes}m while visible`),
          )
          .child(
            h_flex()
              .id("al-refresh-all")
              .h(28)
              .px(10)
              .gap(6)
              .items_center()
              .rounded(6)
              .border(1)
              .border_color(t.border)
              .bg(t.surface)
              .hover((s) => s.bg(t.hover))
              .cursor_pointer()
              .text_size(12)
              .text_color(t.foreground)
              .on_click((_e, cx) => this.triggerRefresh("all", cx))
              .child(
                anyRefreshing
                  ? this.renderSpinner("al-spin-all", 12, t.muted, t.surface)
                  : svg("mods/agent-limits/refresh.svg").size(12).flex_none().text_color(t.muted),
              )
              .child(anyRefreshing ? "Refreshing…" : "Refresh all"),
          ),
      );
  }

  render(cx) {
    const t = theme();
    const state = readState();
    const now = Date.now();
    const prefs = readPrefs(this.config);

    if (!this.isOverlay && !checking()) {
      if (!runtime.owner || runtime.owner.closed) {
        this.claimOwnership(cx);
      }
      runtime.owner.observeVisibleRender(window()?.visible !== false, state.detected);
      this.maybeSyncDockTransition(cx, prefs);
    }

    const rc = { t, state, now, prefs };

    if (this.isOverlay) {
      return this.renderDetail(rc);
    }
    if (this.isDock) {
      return this.renderDock(rc);
    }

    const effectiveWidth = this.measuredWidth ?? availableSidebarWidth(layout());
    if (effectiveWidth < 160) {
      return this.renderSidebarRail(rc);
    }
    const anim = runtime.anim;
    if (anim) {
      return this.renderSidebarTransition(rc, effectiveWidth, anim);
    }
    if (prefs.collapsed) {
      return this.renderSidebarFolded(rc, effectiveWidth);
    }
    return this.renderSidebarExpanded(rc, effectiveWidth);
  }
}
