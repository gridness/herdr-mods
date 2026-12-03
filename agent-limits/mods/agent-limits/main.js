import { dirname } from "path";
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  layout,
  openOverlay,
  props,
  run,
  setShared,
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
const HOST_KEY = "agent-limits.host";
const CMD_KEY = "agent-limits.command";
const PREFS_KEY = "agent-limits.prefs";

const TURN_DEBOUNCE_MS = 15000;
const AUTO_COOLDOWN_MS = 60000;
const STALE_REFRESH_LOCK_MS = 65000;
const DEFAULT_BARS_PX = 152;
const STALE_FALLBACK = "Last refresh failed; showing cached limits";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function findSidebarBlock(node, includeHidden = false) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "block" && node.content?.mod === "agent-limits" && (includeHidden || !node.hidden)) {
    return node;
  }
  for (const child of node.children ?? []) {
    const found = findSidebarBlock(child, includeHidden);
    if (found) return found;
  }
  return null;
}

function hasSidebarBlock(node) {
  return Boolean(findSidebarBlock(node, false));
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

const isNarrowSidebar = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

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

function readRawPrefs() {
  const raw = shared(PREFS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const saved = {};
  if (raw.view === "bars" || raw.view === "rings") saved.view = raw.view;
  if (typeof raw.primaryOnly === "boolean") saved.primaryOnly = raw.primaryOnly;
  return saved;
}

function resolvePrefs(config, saved) {
  return {
    view: saved.view ?? config.view,
    primaryOnly: saved.primaryOnly ?? config.primaryOnly,
  };
}

function readPrefs(config) {
  return resolvePrefs(config, readRawPrefs());
}

function sidebarHeightForPrefs(prefs) {
  if (prefs.view === "bars") return DEFAULT_BARS_PX;
  return prefs.primaryOnly ? 96 : 118;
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
    const sidebarProps = this.isOverlay && !p.config
      ? (findSidebarBlock(layout(), true)?.content?.props ?? null)
      : null;
    this.config = resolveConfig(p.config ?? (sidebarProps ? { ...sidebarProps, ...p } : p));
    this.hostId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.inFlight = new Set();
    this.debounceTokens = {};
    this.lastAutoAt = {};
    this.prevTerminals = null;
    this.claudeWatch = null;
    this.wasVisible = true;
    this.lastCommandId = shared(CMD_KEY)?.id ?? null;
    this.detectedReady = false;

    if (checking()) return;

    if (this.isOverlay) {
      cx.timer.every(30000, (cx) => cx.notify());
      // If opened from the Command Palette in a layout without the sidebar block, fetch directly.
      if (!this.sidebarHostActive()) {
        cx.spawn((cx) => this.bootstrap(cx, false));
      }
      return;
    }

    setShared(HOST_KEY, this.hostId);
    this.clearStaleRefreshFlags();
    const initialPrefs = readPrefs(this.config);
    const sidebarBlock = findSidebarBlock(layout(), true);
    if (initialPrefs.view === "rings" && sidebarBlock?.id && sidebarBlock.size?.px === DEFAULT_BARS_PX) {
      run("layout.resize", { id: sidebarBlock.id, px: sidebarHeightForPrefs(initialPrefs) });
    }
    cx.spawn((cx) => this.bootstrap(cx, true));
    cx.timer.every(60000, (cx) => this.onTick(cx));
  }

  close() {
    if (this.claudeWatch) {
      try { this.claudeWatch.cancel(); } catch { /* ignore */ }
      this.claudeWatch = null;
    }
    if (!this.isOverlay && !checking() && shared(HOST_KEY) === this.hostId) {
      setShared(HOST_KEY, null);
    }
  }

  sidebarHostActive() {
    return Boolean(shared(HOST_KEY)) && hasSidebarBlock(layout());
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

  async bootstrap(cx, startWatchers) {
    const detected = await detectProviders(this.config);
    this.detectedReady = true;
    const state = this.mutateState((s) => {
      s.detected = detected;
    });

    const now = Date.now();
    const tasks = [];
    for (const id of detected) {
      const provider = PROVIDERS[id];
      const entry = state.providers[id];
      if (id === "claude") {
        tasks.push(this.refreshProvider("claude", cx, { manual: true }));
        if (startWatchers) this.startClaudeWatch(cx);
        continue;
      }
      const age = entry?.snapshot?.updatedAt ? now - entry.snapshot.updatedAt : Infinity;
      if (provider.pollable && age >= this.config.pollMs) {
        tasks.push(this.refreshProvider(id, cx, { manual: false }));
      }
    }
    await Promise.all(tasks);
    cx.notify();
  }

  startClaudeWatch(cx) {
    if (this.claudeWatch) return;
    cx.spawn(async (cx) => {
      await PROVIDERS.claude.ensureWatchDir(this.config);
      const dir = dirname(this.config.claudeSnapshotPath);
      for (;;) {
        const watch = watchFolder(dir);
        this.claudeWatch = watch;
        let changed;
        try {
          changed = await watch;
        } catch {
          this.claudeWatch = null;
          return;
        }
        if (!changed || !changed.length) {
          this.claudeWatch = null;
          return;
        }
        await this.refreshProvider("claude", cx, { manual: true });
      }
    });
  }

  onTick(cx) {
    if (window()?.visible === false) {
      this.wasVisible = false;
      return;
    }
    cx.spawn((cx) => this.refreshStale(cx));
    cx.notify();
  }

  async refreshStale(cx) {
    const state = readState();
    const detected = state.detected.length ? state.detected : await detectProviders(this.config);
    if (!state.detected.length && detected.length) {
      this.mutateState((s) => { s.detected = detected; });
    }
    const now = Date.now();
    const tasks = [];
    for (const id of detected) {
      const provider = PROVIDERS[id];
      if (!provider) continue;
      if (!provider.pollable) {
        tasks.push(this.refreshProvider(id, cx, { manual: false }));
        continue;
      }
      const entry = state.providers[id];
      const lastGood = entry?.snapshot?.updatedAt ?? 0;
      const lastTry = entry?.lastAttemptAt ?? 0;
      const stale = now - lastGood >= this.config.pollMs;
      const cooled = now - lastTry >= this.config.pollMs;
      if (stale && cooled) {
        tasks.push(this.refreshProvider(id, cx, { manual: false }));
      }
    }
    await Promise.all(tasks);
  }

  async refreshAll(cx, manual = true) {
    const state = readState();
    const detected = await detectProviders(this.config);
    this.detectedReady = true;
    this.mutateState((s) => { s.detected = detected; });
    if (detected.includes("claude") && !this.isOverlay && !this.claudeWatch) {
      this.startClaudeWatch(cx);
    }
    const targets = detected.length ? detected : state.detected;
    await Promise.all(targets.map((id) => this.refreshProvider(id, cx, { manual })));
  }

  async refreshProvider(id, cx, { manual = false } = {}) {
    const provider = PROVIDERS[id];
    if (!provider) return;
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

  scheduleTurnRefresh(providerId, cx) {
    const provider = PROVIDERS[providerId];
    if (!provider?.pollable) return;
    const token = (this.debounceTokens[providerId] ?? 0) + 1;
    this.debounceTokens[providerId] = token;
    cx.spawn(async (cx) => {
      await cx.sleep(TURN_DEBOUNCE_MS);
      if (this.debounceTokens[providerId] !== token) return;
      if (window()?.visible === false) return;
      await this.refreshProvider(providerId, cx, { manual: false });
    });
  }

  watchAgentTurns(cx, detected) {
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
      this.scheduleTurnRefresh(id, cx);
    }
  }

  handleCommand(cmd, cx) {
    if (!cmd || cmd.action !== "refresh") return;
    if (cmd.provider === "all" || !cmd.provider) {
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        await this.refreshAll(cx, true);
      });
    } else if (PROVIDERS[cmd.provider]) {
      const target = cmd.provider;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        await this.refreshProvider(target, cx, { manual: true });
      });
    }
  }

  triggerRefresh(providerId, cx) {
    if (checking()) return;
    if (this.isOverlay && this.sidebarHostActive()) {
      setShared(CMD_KEY, {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        action: "refresh",
        provider: providerId ?? "all",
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

  updatePrefs(patch) {
    if (checking()) return;
    const raw = readRawPrefs();
    const before = resolvePrefs(this.config, raw);
    const nextSaved = { ...raw, ...patch };
    const after = resolvePrefs(this.config, nextSaved);
    if (after.view === before.view && after.primaryOnly === before.primaryOnly) {
      return;
    }
    setShared(PREFS_KEY, nextSaved);
    const block = findSidebarBlock(layout(), true);
    if (block?.id) {
      run("layout.resize", { id: block.id, px: sidebarHeightForPrefs(after) });
    }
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
    const isSetup = entry.status === "setup";
    const statusText = refreshing && !isSetup && !isError
      ? "Loading…"
      : isSetup
        ? (isBars ? (entry.setupMessage || "Setup needed") : "Setup")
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
      .tooltip(entry.setupDetail || entry.error || `${provider.name}: ${statusText}`)
      .on_click(() => this.openDetail())
      .child(image(provider.icon).w(12).h(12).flex_none())
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child(provider.shortName))
      .child(div().flex_1().min_w(0))
      .when(refreshing && !isSetup && !isError, (el) =>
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

  renderSidebarHeader(rc, { anyRefreshing, anyWarning, useRingGrid }) {
    const { t, prefs } = rc;
    const isBars = prefs.view === "bars";
    const titleEl = h_flex()
      .id("al-title")
      .gap(5)
      .items_center()
      .cursor_pointer()
      .on_click(() => this.openDetail())
      .child(div().text_size(isBars ? 11.5 : 10.5).font_medium().text_color(t.dim).child("Limits"))
      .when(anyWarning, (el) => el.child(div().size(5).rounded_full().bg(t.working)));
    const refreshBtn = this.renderHeaderRefreshButton(anyRefreshing, isBars, t);

    if (isBars) {
      return h_flex()
        .h(26)
        .px(16)
        .pt(6)
        .pb(2)
        .flex_none()
        .items_center()
        .justify_between()
        .child(titleEl)
        .child(refreshBtn);
    }

    return h_flex()
      .h(22)
      .px(14)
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
          .gap(4)
          .child(titleEl)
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

  renderSidebarExpanded(rc) {
    const { t, state, now, prefs } = rc;
    const isBars = prefs.view === "bars";
    const detected = state.detected;
    const anyRefreshing = detected.some((id) => isEntryRefreshing(state.providers[id], now));
    const anyWarning = detected.some((id) => {
      const st = state.providers[id]?.status;
      return st === "error" || st === "stale";
    });

    const entries = detected.map((id) => {
      const entry = state.providers[id] ?? {};
      const groups = selectSidebarGroups(id, entry.snapshot, prefs.primaryOnly);
      return { id, provider: PROVIDERS[id], entry, refreshing: isEntryRefreshing(entry, now), groups };
    });
    const visibleGroups = entries.flatMap((e) => e.groups);
    const useRingGrid = !isBars && visibleGroups.length > 0 && visibleGroups.every((g) => isStandardBucketGroup(g.buckets));

    const rows = [];
    const emptyTextSize = isBars ? 11.5 : 11;
    if (checking()) {
      rows.push(
        h_flex()
          .px(6)
          .py(isBars ? 4 : 3)
          .gap(6)
          .items_center()
          .text_size(emptyTextSize)
          .text_color(t.dim)
          .child("Agent limits preview"),
      );
    } else if (!detected.length && !this.detectedReady) {
      rows.push(
        h_flex()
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

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(12)
      .child(this.renderSidebarHeader(rc, { anyRefreshing, anyWarning, useRingGrid }))
      .child(
        v_flex()
          .id("al-body")
          .flex_1()
          .min_h(0)
          .px(8)
          .when(!isBars, (el) => el.pt(1))
          .pb(isBars ? 6 : 5)
          .gap(isBars ? 2 : 1)
          .overflow_y_scrollbar()
          .children(rows),
      );
  }

  renderSidebarCollapsed(rc) {
    const { t, state, now, prefs } = rc;
    const detected = state.detected;
    const summaryLines = [];
    const items = [];
    const isBars = prefs.view === "bars";

    for (const id of detected) {
      const provider = PROVIDERS[id];
      const entry = state.providers[id] ?? {};
      const refreshing = isEntryRefreshing(entry, now);
      const groups = selectSidebarGroups(id, entry.snapshot, prefs.primaryOnly);
      const worst = worstFraction(groups);

      let indicator;
      if (worst !== null) {
        if (isBars) {
          const health = quotaHealth(worst, this.config);
          const color = health === "healthy" ? t.muted : healthColor(health, t, "bars");
          indicator = div().text_size(10.5).font_medium().text_color(color).child(formatPercent(worst));
        } else {
          indicator = this.progressRing(worst, 14, t);
        }
        const parts = groups.map((g) => {
          const bStr = g.buckets.map((b) => `${b.label} ${formatPercent(b.remaining)}`).join(", ");
          return `${g.shortName}: ${bStr}`;
        });
        summaryLines.push(`${provider.name} — ${parts.join(" · ")}`);
      } else if (refreshing) {
        indicator = isBars
          ? div().text_size(10.5).text_color(t.dim).child("…")
          : this.renderSpinner(`al-rail-spin-${id}`, 12, t.dim, t.chrome);
        summaryLines.push(`${provider.name} — Refreshing…`);
      } else if (entry.status === "error") {
        indicator = div().text_size(10.5).font_semibold().text_color(t.working).child("!");
        summaryLines.push(`${provider.name} — ${entry.error || "Unavailable"}`);
      } else if (entry.status === "setup") {
        indicator = div().text_size(10.5).text_color(t.dim).child("–");
        summaryLines.push(`${provider.name} — ${entry.setupMessage || "Setup needed"}`);
      } else {
        indicator = div().text_size(10.5).text_color(t.dim).child("–");
      }

      items.push(
        h_flex()
          .id(`al-rail-${id}`)
          .h(isBars ? 22 : 20)
          .px(4)
          .gap(4)
          .rounded(6)
          .items_center()
          .justify_center()
          .hover((s) => s.bg(t.hover))
          .child(image(provider.icon).w(isBars ? 13 : 12).h(isBars ? 13 : 12).flex_none())
          .child(indicator),
      );
    }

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
      .tooltip(summaryLines.join("\n") || "Agent limits")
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
            .on_click(() => {
              if (!active) onSelect(opt.value);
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
        .when(entry.status === "setup" && !snap, (el) =>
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
                  (view) => this.updatePrefs({ view }),
                  t,
                ),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .child(div().text_size(11).text_color(t.dim).child("Sidebar"))
              .child(
                this.renderSegmented(
                  "al-groups",
                  [
                    { key: "all", value: false, label: "All" },
                    { key: "primary", value: true, label: "Primary" },
                  ],
                  prefs.primaryOnly,
                  (primaryOnly) => this.updatePrefs({ primaryOnly }),
                  t,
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

    if (!this.isOverlay && !checking()) {
      const visible = window()?.visible !== false;
      if (visible && !this.wasVisible) {
        this.wasVisible = true;
        cx.spawn(async (cx) => {
          await cx.sleep(0);
          await this.refreshStale(cx);
        });
      } else if (!visible) {
        this.wasVisible = false;
      }

      const cmd = shared(CMD_KEY);
      if (cmd?.id && cmd.id !== this.lastCommandId) {
        this.lastCommandId = cmd.id;
        this.handleCommand(cmd, cx);
      }

      this.watchAgentTurns(cx, state.detected);
    }

    const rc = { t, state, now, prefs: readPrefs(this.config) };

    if (this.isOverlay) {
      return this.renderDetail(rc);
    }
    if (isNarrowSidebar()) {
      return this.renderSidebarCollapsed(rc);
    }
    return this.renderSidebarExpanded(rc);
  }
}
