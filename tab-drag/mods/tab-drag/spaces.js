// Adapted from the Herdr App v0.1.19 sheet-side Spaces mod under Apache-2.0.
// Preserves the 0.1.19 macOS "Search or run" row, space_marks (color dots or
// letter badges), worktree nesting, machine grouping/folding, and space context
// menu while adding Drop Target support for cross-space Tab Transfers (expanded
// rows, collapsed rail tiles, auto-unfolding folded machine groups, and + New space).

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  keys,
  run,
  openOverlay,
  exec,
  hc,
  theme,
  shared,
  setShared,
  watchFolder,
  window,
  layout,
  layoutOptions,
  checking,
} from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode } from "./sidebar.js";
import {
  MACHINE_UNFOLD_MS,
  getActiveDrag,
  getDropTarget,
  setDropTarget,
  canDropOnSpace,
  canDropNewSpace,
} from "./protocol.js";

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map((s) => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}

const RAIL_CELL = 32;
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
const FALLBACK = 60000;
const AT_ONCE = 6;

async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

const PALETTE = [
  ["ansi6", "Cyan"],
  ["ansi3", "Yellow"],
  ["ansi4", "Blue"],
  ["ansi5", "Magenta"],
  ["ansi2", "Green"],
  ["ansi1", "Red"],
];
const DEFAULT_COLOR = PALETTE[0][0];
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";

const colorFill = (t, color) =>
  typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];
const markFill = (t, color) => (lettersOn() && STRONG[color ?? DEFAULT_COLOR]) || colorFill(t, color);

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const EMOJI =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

const letterMark = (name, fill, size, text) =>
  h_flex()
    .size(size)
    .flex_none()
    .rounded(5)
    .bg(fill)
    .items_center()
    .justify_center()
    .text_size(text)
    .font_bold()
    .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
    .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

function withAlpha(color, alphaHex) {
  if (typeof color !== "string") return "#5b8def24";
  if (/^#[0-9a-f]{6}$/i.test(color)) return color + alphaHex;
  if (/^#[0-9a-f]{8}$/i.test(color)) return color.slice(0, 7) + alphaHex;
  return color;
}

function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

function icon(name, size) {
  return svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

function formatShortcut(keyText, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"],
    ["alt", "alt"],
    ["shift", "shift"],
    ["fn", "function"],
    ["cmd", "platform"],
    ["super", "platform"],
    ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  return (keyText ?? "")
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .map((stroke) => {
      const parts = stroke.split("-");
      const held = new Set();
      let key;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const lower = lowerAscii(part);
        const mod = modifier.get(lower);
        if (mod) {
          held.add(mod);
        } else if (i === parts.length - 1) {
          if (/^[A-Z]$/.test(part)) held.add("shift");
          key = lower;
        } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
          key = "-";
          break;
        } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
          key = part;
          i++;
        } else {
          return stroke;
        }
      }
      if (key === undefined) {
        key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
        if (key === undefined) return stroke;
        held.delete(key);
      }
      const first = [...key][0] ?? "";
      const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
      return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(mac ? "" : " ");
    })
    .join(", ");
}

async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter((m) => !m.temporary) : null;
}

export default class SpacesView {
  init(_props, cx) {
    this.persist = !checking();
    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.pending = new Set();
    this.busy = {};
    this.ready = {};
    this.at = {};
    this.watching = new Map();
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.dropHover = null;
    this.unfoldHover = null;
    this.scroll = ScrollHandle.new();
    this.activeAt = -1;
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch {
      this.reconnecting = {};
    }
    try {
      this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    } catch {
      this.folded = new Set();
    }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => {
      if (window()?.visible) this.refreshMachines(cx);
    });
    cx.timer.every(150, (cx) => {
      if (window()?.visible) this.tick(cx);
    });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  close() {
    for (const pending of this.watching.values()) pending.cancel();
    this.watching.clear();
    if (this.dropHover) {
      setDropTarget(null);
      this.dropHover = null;
    }
    this.unfoldHover = null;
  }

  setHoverTarget(target, cx) {
    this.unfoldHover = null;
    this.dropHover = target;
    setDropTarget(target);
    cx?.notify();
  }

  clearHoverIf(predicate, cx) {
    if (!this.dropHover || !predicate(this.dropHover)) return;
    this.dropHover = null;
    setDropTarget(null);
    cx?.notify();
  }

  cancelSpaceDrag(cx) {
    if (this.pressed === null) return;
    this.pressed = this.over = null;
    cx.notify();
  }

  tick(cx) {
    const now = Date.now();
    // Auto-unfold a folded machine group after hovering with a matching dragged tab.
    if (this.unfoldHover) {
      const drag = getActiveDrag();
      if (!drag || drag.id !== this.unfoldHover.dragId) {
        this.unfoldHover = null;
      } else if (now - this.unfoldHover.since >= MACHINE_UNFOLD_MS) {
        const m = this.unfoldHover.machine;
        this.unfoldHover = null;
        if (this.folded.has(m)) {
          this.folded.delete(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        }
      }
    }
    if (now - (this.lastGitTick ?? 0) < 250) return;
    this.lastGitTick = now;
    this.checkNew(cx, now);
  }

  checkNew(cx, now = Date.now()) {
    const sp = spaces();
    const ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  due(now, sp, ps, ms) {
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keysSet = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) {
      if (!keysSet.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
      }
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) {
      if (!repos.has(JSON.stringify([null, repo]))) {
        this.watching.delete(repo);
        pending.cancel();
      }
    }
    const due = new Set([...keysSet].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keysSet.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keysSet).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine) && now - (this.checked[key] ?? 0) > FALLBACK) {
        due.add(key);
      }
    }
    return due;
  }

  sameRepo(key, keysSet) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keysSet].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async (cx) => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false });
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try {
              error = JSON.parse(r.stdout || r.stderr).error?.message;
            } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  refreshGit(keysSet, cx) {
    for (const k of keysSet) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const list = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
            while (next < list.length) await this.check(list[next++], cx);
          }),
        );
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      const top = r.stdout.replace(/\n$/, "");
      const repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = {
        name,
        branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)",
        ahead,
        behind,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top}/.git`,
      };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const matched = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!matched.length) break;
          this.refreshGit(matched, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    openOverlay({ mod: "sheet-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return (
      this.ordering &&
      now - this.ordering.at >= 1000 &&
      this.ordering.machines.every((name) => ms.some((m) => m.name === name && m.layout === "ready"))
    );
  }

  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500)) {
        this.shown.add(w.id);
      }
      return { w, i, g: this.git[key] ?? null };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set();
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    const order = sp.map((w) => w.id);
    const target = out.map((r) => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter((r) => this.shown.has(r.w.id));
  }

  grouped(t, collapsed, sp, ms, colors, drag, activeTarget) {
    const rows = this.ordered(sp, ms);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex((s) => s.id === this.pressed);
    const draw = (r) => {
      const fill = markFill(t, colors[r.w.id]);
      return collapsed ? this.compact(r, t, fill, drag, activeTarget) : this.row(r, t, fill, fromIndex, sp, drag, activeTarget);
    };
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map((r) => r.w.machine).filter(Boolean), ...this.machines.map((m) => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = (m) => {
      const mLayout = ms.find((k) => k.name === m)?.layout;
      return (
        mLayout === "loading" ||
        (!mLayout && this.machines.some((k) => k.name === m && k.state === "connected")) ||
        sp.some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
      );
    };
    const loadingRow = (m) =>
      h_flex()
        .id(`machine-loading-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .items_center()
        .when(collapsed, (el) => el.justify_center())
        .text_size(12)
        .text_color(t.dim)
        .child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex((r) => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find((k) => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const machineIcon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const matchesDragMachine = Boolean(drag?.outsideBar) && (drag.machine ?? null) === (m ?? null);
      const canDropMachineNew = Boolean(drag?.outsideBar) && canDropNewSpace(drag, m ?? null);
      const machineNewTargeted = canDropMachineNew && activeTarget?.kind === "new-space" && (activeTarget.machine ?? null) === (m ?? null);
      const unfolding = folded && matchesDragMachine && this.unfoldHover?.machine === (m ?? null);

      const head = h_flex()
        .id(`machine-${m ?? "local"}`)
        .h(26)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(6)
        .text_size(11)
        .text_color(unfolding ? t.foreground : t.dim)
        .when(unfolding, (el) => el.bg(withAlpha(t.accent, "20")))
        .when(collapsed, (el) =>
          el
            .mt(4)
            .w(RAIL_CELL)
            .justify_center()
            .tooltip(
              login
                ? `${m} needs a login: run ${login}. Click for Copy.`
                : m
                  ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}`
                  : "This computer",
            ),
        )
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          const active = getActiveDrag();
          if (on && folded && active && (active.machine ?? null) === (m ?? null)) {
            this.unfoldHover = { machine: m ?? null, dragId: active.id, since: Date.now() };
            cx.notify();
          } else if (!on && this.unfoldHover?.machine === (m ?? null)) {
            this.unfoldHover = null;
            cx.notify();
          }
        })
        .on_mouse_move((_e, cx) => {
          const active = getActiveDrag();
          if (active) {
            cx.stop_propagation();
            if (folded && (active.machine ?? null) === (m ?? null)) {
              if (this.unfoldHover?.machine !== (m ?? null)) {
                this.unfoldHover = { machine: m ?? null, dragId: active.id, since: Date.now() };
                cx.notify();
              }
            } else if (this.unfoldHover) {
              this.unfoldHover = null;
              cx.notify();
            }
            this.clearHoverIf(() => true, cx);
          }
        })
        .on_click((_e, cx) => {
          if (collapsed && login) {
            run("app.settings", { section: "machines" });
            return;
          }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, (el) =>
          el.child(
            div()
              .id(`machine-logout-${m}`)
              .flex_none()
              .text_color(t.blocked)
              .tooltip("Agents stop when you disconnect. Click for the fix.")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "machine-add", kind: "dialog", width: 560 });
              })
              .child("⚠"),
          ),
        )
        .when(!collapsed, (el) => el.child(machineIcon))
        .when(collapsed, (el) => el.child(div().relative().flex_none().child(machineIcon).when(Boolean(m), (el) => el.child(badge))))
        .when(!collapsed, (el) =>
          el
            .child(div().flex_1().truncate().child(m ?? "This computer"))
            .when(!connected && !rebuilt && !login, (el) => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
            .when(rebuilt, (el) =>
              el.child(
                h_flex()
                  .flex_none()
                  .gap(3)
                  .items_center()
                  .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
                  .child(
                    div()
                      .id(`machine-connect-${m}`)
                      .text_color(repair?.error ? t.blocked : t.muted)
                      .hover((s) => s.text_color(t.foreground))
                      .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        this.reconnect(machine, cx);
                      })
                      .child(repair?.busy ? "Connecting…" : "Connect"),
                  ),
              ),
            )
            .when(connected, (el) =>
              el.child(
                div()
                  .id(`machine-add-${m ?? "local"}`)
                  .flex_none()
                  .px(4)
                  .rounded(4)
                  .border_1()
                  .border_color(machineNewTargeted ? t.accent : "#00000000")
                  .when(machineNewTargeted, (b) => b.bg(withAlpha(t.accent, "24")).text_color(t.foreground))
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_hover((on, cx) => {
                    const active = getActiveDrag();
                    if (on && canDropNewSpace(active, m ?? null)) {
                      this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: m ?? null }, cx);
                    } else if (!on) {
                      this.clearHoverIf((cur) => cur.kind === "new-space", cx);
                    }
                  })
                  .on_mouse_move((_e, cx) => {
                    const active = getActiveDrag();
                    if (active) {
                      cx.stop_propagation();
                      if (canDropNewSpace(active, m ?? null)) {
                        this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: m ?? null }, cx);
                      } else {
                        this.clearHoverIf(() => true, cx);
                      }
                    }
                  })
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("space.new", { machine: m ?? "" });
                  })
                  .child("+"),
              ),
            )
            .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
            .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()),
        );

      const empty = h_flex()
        .id(`machine-new-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(7)
        .text_size(12)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, (el) =>
          el
            .w(RAIL_CELL)
            .rounded(6)
            .justify_center()
            .tooltip(`New space on ${m ?? "this computer"}`)
            .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center().child(svg("mods/workspace-chrome/plus.svg").size(10))),
        )
        .when(!collapsed, (el) => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));

      if (!collapsed && rebuilt) {
        before += 1;
        return [head];
      }
      const cell = collapsed ? railCell : (el) => el;
      const guidance =
        !collapsed && login
          ? [
              v_flex()
                .px(8)
                .pb(6)
                .gap(3)
                .flex_none()
                .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
                .child(
                  h_flex()
                    .gap(5)
                    .items_center()
                    .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
                    .child(
                      div()
                        .id(`machine-login-copy-${m}`)
                        .flex_none()
                        .px(5)
                        .py(2)
                        .rounded(4)
                        .text_size(11)
                        .text_color(t.foreground)
                        .bg(t.raised)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover))
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          cx.write_to_clipboard(login);
                          this.copiedLogin = login;
                          cx.notify();
                        })
                        .child(this.copiedLogin === login ? "Copied" : "Copy"),
                    ),
                ),
            ]
          : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex((r) => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const loc = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(loc ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(loc), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(loc).child(loc)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t, fill, fromIndex, sp, drag, activeTarget) {
    const on = w.active;
    const emoji = EMOJI.exec(w.name)?.[0];
    const letters = lettersOn();
    const tabDragging = Boolean(drag?.outsideBar);
    const droppable = tabDragging && canDropOnSpace(drag, w);
    const targeted = droppable && activeTarget?.kind === "space" && activeTarget.spaceId === w.id;

    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(7)
      .h(tree ? 28 : 30)
      .flex_none()
      .justify_center()
      .rounded(7)
      .border_1()
      .border_color(targeted ? t.accent : "#00000000")
      .when(targeted, (el) => el.bg(withAlpha(t.accent, "24")))
      .when(!targeted && on, (el) => el.bg(t.selected))
      .when(!targeted && !on && !tabDragging, (el) => el.hover((s) => s.bg(t.hover)))
      .when(tabDragging && !droppable, (el) => el.opacity(0.45))
      .when(!tabDragging && this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(!tabDragging && this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) =>
        el.child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .h(2)
            .bg(t.accent)
            .when(fromIndex < i, (line) => line.bottom(0))
            .when(fromIndex > i, (line) => line.top(0)),
        ),
      )
      .on_hover((hovered, cx) => {
        const active = getActiveDrag();
        if (hovered && canDropOnSpace(active, w)) {
          this.setHoverTarget({ dragId: active.id, kind: "space", spaceId: w.id }, cx);
        } else if (!hovered) {
          this.clearHoverIf((cur) => cur.kind === "space" && cur.spaceId === w.id, cx);
        }
      })
      .on_mouse_down("left", () => {
        if (getActiveDrag()) return;
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const active = getActiveDrag();
        if (active) {
          cx.stop_propagation();
          this.unfoldHover = null;
          if (canDropOnSpace(active, w)) {
            this.setHoverTarget({ dragId: active.id, kind: "space", spaceId: w.id }, cx);
          } else {
            this.clearHoverIf(() => true, cx);
          }
          return;
        }
        if (this.pressed === null) return;
        const source = sp.find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (getActiveDrag()) return;
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => {
        if (!getActiveDrag()) this.menu(w);
      })
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), (el) => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, (el) => el.child(letterMark(w.name, fill, 18, 10.5)))
          .when(!tree && !letters, (el) =>
            el.child(
              h_flex()
                .w(15)
                .flex_none()
                .items_center()
                .justify_center()
                .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill)),
            ),
          )
          .child(
            div()
              .flex_initial()
              .min_w(SIDE_MIN)
              .truncate()
              .text_color(targeted || on ? t.foreground : t.muted)
              .child(emoji && !tree ? w.name.slice(emoji.length).trimStart() : w.name),
          )
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),
      );
  }

  compact({ w }, t, fill, drag, activeTarget) {
    const emoji = EMOJI.exec(w.name)?.[0];
    const tabDragging = Boolean(drag?.outsideBar);
    const droppable = tabDragging && canDropOnSpace(drag, w);
    const targeted = droppable && activeTarget?.kind === "space" && activeTarget.spaceId === w.id;

    return railCell(
      h_flex()
        .id(`space-${w.id}`)
        .relative()
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .border_1()
        .border_color(targeted ? t.accent : "#00000000")
        .when(targeted, (el) => el.bg(withAlpha(t.accent, "24")))
        .when(!targeted && w.active, (el) => el.bg(t.selected))
        .when(!targeted && !w.active && !tabDragging, (el) => el.hover((s) => s.bg(t.hover)))
        .when(tabDragging && !droppable, (el) => el.opacity(0.45))
        .on_hover((hovered, cx) => {
          const active = getActiveDrag();
          if (hovered && canDropOnSpace(active, w)) {
            this.setHoverTarget({ dragId: active.id, kind: "space", spaceId: w.id }, cx);
          } else if (!hovered) {
            this.clearHoverIf((cur) => cur.kind === "space" && cur.spaceId === w.id, cx);
          }
        })
        .on_mouse_move((_e, cx) => {
          const active = getActiveDrag();
          if (active) {
            cx.stop_propagation();
            this.unfoldHover = null;
            if (canDropOnSpace(active, w)) {
              this.setHoverTarget({ dragId: active.id, kind: "space", spaceId: w.id }, cx);
            } else {
              this.clearHoverIf(() => true, cx);
            }
          }
        })
        .on_click(() => {
          if (!getActiveDrag()) run("space.select", { id: w.id });
        })
        .on_mouse_down("right", () => {
          if (!getActiveDrag()) this.menu(w);
        })
        .tooltip(w.name)
        .child(
          lettersOn()
            ? letterMark(w.name, fill, 18, 10.5)
            : emoji
              ? div().text_size(14).child(emoji)
              : div().size(12).rounded(4).bg(fill).opacity(w.active || targeted ? 1 : 0.75),
        )
        .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))),
    );
  }

  newSpaceZone(t, collapsed, drag, activeTarget) {
    const targeted = activeTarget?.kind === "new-space";
    return v_flex()
      .id("drop-new-space")
      .flex_1()
      .min_h(collapsed ? 34 : 44)
      .mt(6)
      .when(collapsed, (el) => el.items_center())
      .on_hover((hovered, cx) => {
        const active = getActiveDrag();
        if (hovered && canDropNewSpace(active)) {
          this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: active.machine ?? null }, cx);
        } else if (!hovered) {
          this.clearHoverIf((cur) => cur.kind === "new-space", cx);
        }
      })
      .on_mouse_move((_e, cx) => {
        const active = getActiveDrag();
        if (active) {
          cx.stop_propagation();
          if (canDropNewSpace(active)) {
            this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: active.machine ?? null }, cx);
          }
        }
      })
      .child(
        h_flex()
          .h(collapsed ? 28 : 32)
          .when(collapsed, (el) => el.w(RAIL_CELL).justify_center())
          .when(!collapsed, (el) => el.w_full().px(10).gap(7))
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(targeted ? t.accent : t.border)
          .bg(targeted ? withAlpha(t.accent, "24") : t.chrome)
          .text_size(12)
          .text_color(targeted ? t.foreground : t.dim)
          .child(svg("mods/workspace-chrome/plus.svg").size(collapsed ? 11 : 12).flex_none())
          .when(!collapsed, (el) => el.child("New space")),
      );
  }

  search(t, mac, width) {
    const hint = formatShortcut(keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys, mac);
    return h_flex()
      .id("sheet-search")
      .h(28)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(9)
      .gap(8)
      .rounded(7)
      .bg(t.hover)
      .text_color(t.dim)
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .on_mouse_move((_e, cx) => {
        if (getActiveDrag()) {
          this.unfoldHover = null;
          this.clearHoverIf(() => true, cx);
        }
      })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => {
        if (!getActiveDrag()) run("app.palette");
      })
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .when(Boolean(hint) && width >= 210, (el) => el.child(div().flex_none().text_size(11).child(hint)));
  }

  revealSpace() {
    if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
  }

  render() {
    const t = theme();
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    const mac = window()?.platform === "macos";
    const searchRow = mac && !narrow && !window()?.fullscreen;

    const drag = getActiveDrag();
    const activeTarget = drag ? getDropTarget(drag.id) : null;
    if (!drag && (this.dropHover || this.unfoldHover)) {
      this.dropHover = null;
      this.unfoldHover = null;
    }

    const sp = spaces();
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    if (
      sp.length &&
      this.machinesLoaded &&
      ms.length &&
      ms.every((m) => m.layout === "ready") &&
      this.machines.every((m) => m.state === "connected" && ms.some((slot) => slot.name === m.name))
    ) {
      const ids = new Set(sp.map((p) => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);

    const spaceRows = this.grouped(t, narrow, sp, ms, colors, drag, activeTarget);
    const active = sp.find((s) => s.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }

    const showDragHint = Boolean(drag?.outsideBar);
    const allowNewSpace = showDragHint && canDropNewSpace(drag);
    const headerNewTargeted = allowNewSpace && activeTarget?.kind === "new-space";

    return v_flex()
      .id("tab-drag-spaces")
      .size_full()
      .min_h(0)
      .text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
        if (!this.dropHover && !this.unfoldHover) return;
        const lp = e.local_position;
        const b = e.bounds;
        if (!lp || !b || lp.x < 0 || lp.y < 0 || lp.x > b.width || lp.y > b.height) {
          if (this.dropHover) {
            this.dropHover = null;
            setDropTarget(null);
          }
          this.unfoldHover = null;
          cx.notify();
        }
      })
      .when(searchRow, (el) => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .child(
        h_flex()
          .h(30)
          .flex_none()
          .px(8)
          .mt(1)
          .mx(narrow ? 0 : 8)
          .items_center()
          .justify_between()
          .text_size(11.5)
          .font_medium()
          .text_color(showDragHint ? t.accent : t.dim)
          .when(narrow, (el) => el.justify_center().px(0))
          .on_mouse_move((_e, cx) => {
            if (getActiveDrag()) {
              this.unfoldHover = null;
              this.clearHoverIf(() => true, cx);
            }
          })
          .when(!narrow, (el) =>
            el.child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .child(showDragHint ? `Move "${drag.label}"` : "Spaces"),
            ),
          )
          .child(
            h_flex()
              .id("sheet-new-space")
              .size(26)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(7)
              .border_1()
              .border_color(headerNewTargeted ? t.accent : "#00000000")
              .when(headerNewTargeted, (el) => el.bg(withAlpha(t.accent, "24")).text_color(t.foreground))
              .when(!headerNewTargeted, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .cursor_pointer()
              .tooltip("New space")
              .on_hover((hovered, cx) => {
                const active = getActiveDrag();
                if (hovered && canDropNewSpace(active)) {
                  this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: active.machine ?? null }, cx);
                } else if (!hovered) {
                  this.clearHoverIf((cur) => cur.kind === "new-space", cx);
                }
              })
              .on_mouse_move((_e, cx) => {
                const active = getActiveDrag();
                if (active) {
                  cx.stop_propagation();
                  if (canDropNewSpace(active)) {
                    this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: active.machine ?? null }, cx);
                  } else {
                    this.clearHoverIf(() => true, cx);
                  }
                }
              })
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click(() => {
                if (!getActiveDrag()) run("space.new");
              })
              .child(icon("plus", 15)),
          ),
      )
      .child(
        v_flex()
          .id("sheet-spaces")
          .flex_1()
          .min_h(0)
          .px(narrow ? 0 : 8)
          .overflow_y_scrollbar()
          .mode("hover")
          .track_scroll(this.scroll)
          .on_mouse_move((_e, cx) => {
            const active = getActiveDrag();
            if (active?.outsideBar && canDropNewSpace(active)) {
              this.setHoverTarget({ dragId: active.id, kind: "new-space", machine: active.machine ?? null }, cx);
            }
          })
          .on_size_change((_size, cx) => {
            if (this.activeAt < 0) return;
            this.revealSpace();
            cx.notify();
          })
          .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
          .children(spaceRows)
          .when(allowNewSpace, (el) => el.child(this.newSpaceZone(t, narrow, drag, activeTarget))),
      );
  }
}
