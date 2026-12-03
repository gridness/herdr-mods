// Adapted from the Herdr App v0.1.18 Tabs mod under Apache-2.0.
// Adds cross-space Tab Transfer drag-and-drop (via the shared Drag Protocol)
// and visual intra-bar reorder indicators while keeping stock tab bar behavior.

import { div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, run, openOverlay, closeOverlay, theme, window, shared, layout, settings, props, checking } from "herdr";
import {
  DRAG_THRESHOLD_PX,
  getActiveDrag,
  setActiveDrag,
  getDropTarget,
  clearDragProtocol,
  performTabTransfer,
  focusTransferredTab,
} from "./protocol.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function leadPaneOf(allPanes, tabId) {
  return allPanes.find((p) => p.tab === tabId && p.program?.agent)
    ?? allPanes.find((p) => p.tab === tabId && p.terminal)
    ?? allPanes.find((p) => p.tab === tabId);
}

function isOutsideBounds(e) {
  const lp = e?.local_position;
  const b = e?.bounds;
  if (!lp || !b) return false;
  return lp.x < 0 || lp.y < 0 || lp.x > b.width || lp.y > b.height;
}

export default class TabsView {
  init(_props, cx) {
    this.press = null;
    this.overTabId = null;
    this.prevFocus = null;
    this.pendingFocus = null;
    this.transferring = false;
    this.ghostOverlayId = null;
    this.dragFocus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (!checking()) clearDragProtocol();
  }

  closeGhost() {
    if (!this.ghostOverlayId) return;
    const id = this.ghostOverlayId;
    this.ghostOverlayId = null;
    closeOverlay(id);
  }

  openGhost(press, pos) {
    this.closeGhost();
    const modName = typeof props()?.modName === "string" ? props().modName : "tab-drag";
    this.ghostOverlayId = openOverlay({
      mod: modName,
      kind: "window",
      frame: "none",
      width: 1,
      height: 1,
      at: { x: 0, y: 0 },
      props: {
        role: "ghost",
        dragId: press.id,
        label: press.label,
        icon: press.icon ?? null,
        tint: Boolean(press.tint),
        status: press.status ?? null,
        zoomed: Boolean(press.zoomed),
        startX: pos.x,
        startY: pos.y,
      },
    });
  }

  close() {
    this.closeGhost();
    if (this.press?.started && getActiveDrag()?.id === this.press.id) {
      clearDragProtocol();
    }
    this.press = null;
    this.overTabId = null;
    this.prevFocus = null;
  }

  restoreFocus(prev) {
    if (!prev) return;
    if (prev.pane) run("pane.focus", { pane: prev.pane });
    else if (prev.terminal) run("pane.focus", { terminal: prev.terminal });
  }

  cancelDrag(cx, restore = true) {
    const hadStarted = Boolean(this.press?.started);
    const prev = this.prevFocus;
    this.closeGhost();
    this.press = null;
    this.overTabId = null;
    this.prevFocus = null;
    if (hadStarted) {
      clearDragProtocol();
      if (restore) this.restoreFocus(prev);
      cx.notify();
    }
  }

  publishDrag(press) {
    setActiveDrag({
      id: press.id,
      tabId: press.tabId,
      spaceId: press.spaceId,
      machine: press.machine,
      label: press.label,
      tabCount: press.tabCount,
      leadCwd: press.leadCwd,
      outsideBar: press.outsideBar,
    });
  }

  startTransfer(press, dropTarget, prevFocus, cx) {
    if (this.transferring) return;
    this.transferring = true;
    cx.notify();
    const modProps = props() ?? {};
    const action = dropTarget.kind === "new-space" ? "new-space" : "move";
    cx.spawn(async (cx) => {
      try {
        const result = await performTabTransfer({
          action,
          drag: press,
          targetSpaceId: dropTarget.spaceId ?? null,
          hcPath: typeof modProps.hcPath === "string" ? modProps.hcPath : null,
          modName: typeof modProps.modName === "string" ? modProps.modName : "tab-drag",
        });
        if (!result?.ok) {
          this.restoreFocus(prevFocus);
          return;
        }
        this.pendingFocus = {
          spaceId: result.targetSpaceId,
          tabId: result.tabId,
          expiresAt: Date.now() + 4000,
        };
        if (focusTransferredTab(this.pendingFocus)) {
          this.pendingFocus = null;
          return;
        }
        // Wait briefly for herdr-app's core doc sync event to land.
        while (this.pendingFocus && Date.now() < this.pendingFocus.expiresAt) {
          await cx.sleep(30);
          if (!this.pendingFocus || focusTransferredTab(this.pendingFocus)) {
            this.pendingFocus = null;
            break;
          }
        }
        this.pendingFocus = null;
      } finally {
        this.transferring = false;
        cx.notify();
      }
    });
  }

  onWindowMove(e, cx) {
    const p = this.press;
    if (!p) return;
    if (e.pressed_button !== "left") {
      this.cancelDrag(cx, true);
      return;
    }
    const wasStarted = p.started;
    if (!p.started) {
      const dx = e.position.x - p.startX;
      const dy = e.position.y - p.startY;
      if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) return;
      p.started = true;
      this.prevFocus = focused();
    }
    const outside = isOutsideBounds(e);
    if (outside && this.overTabId !== null) {
      this.overTabId = null;
    }
    if (!wasStarted || p.outsideBar !== outside) {
      p.outsideBar = outside;
      this.publishDrag(p);
      if (!wasStarted) {
        this.openGhost(p, e.position);
        this.dragFocus.focus();
      }
      cx.notify();
    }
  }

  onWindowUp(_e, cx) {
    const press = this.press;
    if (!press) return;
    const overTabId = this.overTabId;
    const prevFocus = this.prevFocus;
    const dropTarget = press.started ? getDropTarget(press.id) : null;

    this.closeGhost();
    this.press = null;
    this.overTabId = null;
    this.prevFocus = null;
    if (press.started) clearDragProtocol();

    if (!press.started) {
      run("tab.select", { id: press.tabId });
      cx.notify();
      return;
    }

    if (dropTarget) {
      this.startTransfer(press, dropTarget, prevFocus, cx);
      return;
    }

    if (!press.outsideBar && overTabId && overTabId !== press.tabId) {
      const currentSpace = spaces().find((s) => s.id === press.spaceId);
      const targetIndex = currentSpace?.tabs?.findIndex((x) => x.id === overTabId) ?? -1;
      if (targetIndex >= 0) {
        run("tab.move", { id: press.tabId, index: targetIndex + 1 });
      }
      this.restoreFocus(prevFocus);
      cx.notify();
      return;
    }

    this.restoreFocus(prevFocus);
    cx.notify();
  }

  // One tab per wheel notch.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe;
    const now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id;
      this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null;
        const want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) {
            run("layout.select", { stack: "panel-body", child: want });
            run("layout.show", { id: "panel" });
          } else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    if (this.pendingFocus && focusTransferredTab(this.pendingFocus)) {
      this.pendingFocus = null;
    }
    const allSpaces = spaces();
    const space = allSpaces.find((p) => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }

    // Cancel drag if the dragged tab vanished mid-drag (e.g. closed externally).
    if (this.press?.started && !allSpaces.some((s) => s.id === this.press.spaceId && s.tabs?.some((tab) => tab.id === this.press.tabId))) {
      this.closeGhost();
      this.press = null;
      this.overTabId = null;
      this.prevFocus = null;
      clearDragProtocol();
    }

    const allPanes = panes();
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, text, action) =>
      div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(text);

    const activeDrag = getActiveDrag();
    const dragging = Boolean(this.press?.started);
    const item = (c, i) => {
      const lead = leadPaneOf(allPanes, c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const isDragged = (dragging && this.press.tabId === c.id) || Boolean(activeDrag && activeDrag.tabId === c.id);
      const isReorderTarget = dragging && !this.press.outsideBar && this.overTabId === c.id && this.press.tabId !== c.id;
      return h_flex()
        .relative()
        .id(`tab-${c.id}`)
        .h(29)
        .px(10)
        .gap(7)
        .rounded(7)
        .items_center()
        .flex_none()
        .text_size(12.8)
        .when(i <= active, (el) => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1)
        .border_color(isDragged ? t.accent : (c.active ? t.border : t.chrome))
        .bg(c.active ? t.raised : t.chrome)
        .text_color(c.active ? t.foreground : t.muted)
        .when(isDragged, (el) => el.opacity(0.45))
        .when(!dragging, (el) => el.hover((s) => s.bg(t.hover)))
        .when(isReorderTarget, (el) =>
          el.child(
            div()
              .absolute()
              .top(3)
              .bottom(3)
              .w(2)
              .rounded(1)
              .bg(t.accent)
              .when(this.press.fromIndex < i, (line) => line.right(-2))
              .when(this.press.fromIndex > i, (line) => line.left(-2)),
          ),
        )
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (e.click_count === 2) {
            this.cancelDrag(cx, false);
            run("tab.rename", { id: c.id });
            return;
          }
          if (this.transferring || !space) return;
          this.press = {
            id: `drag-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            tabId: c.id,
            spaceId: space.id,
            machine: space.machine ?? null,
            label: name,
            icon: program?.icon ?? null,
            tint: Boolean(program?.tint),
            status: c.status ?? null,
            zoomed: Boolean(c.zoomed),
            tabCount: shown.length,
            leadCwd: lead?.cwd || space.folder || "",
            fromIndex: i,
            startX: e.position.x,
            startY: e.position.y,
            started: false,
            outsideBar: false,
          };
          this.overTabId = c.id;
        })
        .on_mouse_move((_e, cx) => {
          if (this.press?.started && !this.press.outsideBar && this.overTabId !== c.id) {
            this.overTabId = c.id;
            cx.notify();
          }
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          if (space) openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } });
        })
        .when(Boolean(program?.icon), (el) => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", (el) => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .text_color(t.dim)
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                run("tab.close", { id: c.id });
              })
              .child(svg("mods/pane/close.svg").size(12)),
          ),
        );
    };

    const root = layout();
    const sidebar = find(root, "sidebar");
    const w = window();
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / (settings().zoom || 1) - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel");
    const body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);

    const panelButton = (id, text, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .h(26)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .text_size(12)
        .bg(on ? t.selected : t.chrome)
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else {
            run("layout.select", { stack: "panel-body", child: id });
            run("layout.show", { id: "panel" });
          }
        })
        .child(svg(icon).size(14))
        .child(text);
    };

    return h_flex()
      .id("tab-drag-bar")
      .track_focus(this.dragFocus)
      .on_key_down((e, cx) => {
        if (this.press?.started && e.key === "escape") {
          cx.stop_propagation();
          this.cancelDrag(cx, true);
        }
      })
      .size_full()
      .min_w(0)
      .px(10)
      .pl(lightsPadding)
      .gap(3)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .on_window_mouse_move((e, cx) => this.onWindowMove(e, cx))
      .on_window_mouse_up("left", (e, cx) => this.onWindowUp(e, cx))
      .on_scroll_wheel((e) => this.wheel(e))
      .child(
        h_flex()
          .id("tab-scroll")
          .flex_1()
          .min_w(0)
          .h_full()
          .items_center()
          .gap(3)
          .overflow_x_scrollbar()
          .track_scroll(this.scroll)
          .on_size_change((_size, cx) => {
            if (active >= 0) {
              this.scroll.scroll_to_item(active);
              cx.notify();
            }
          })
          .children(shown.map(item)),
      )
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), (el) => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), (el) => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, (el) =>
        el
          .child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
          .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
          .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))),
      );
  }
}
