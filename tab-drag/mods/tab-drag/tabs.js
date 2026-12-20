// Adapted from the Herdr App v0.1.19 sheet-tabs mod under Apache-2.0.
// Preserves connected sheet tabs, program_background surface matching, responsive
// panel controls, and sidebar_button hide/rail integration while adding cross-space
// Tab Transfer drag-and-drop (via the shared Drag Protocol) and intra-bar reorder
// indicators.

import { div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  focused,
  checking,
  run,
  openOverlay,
  closeOverlay,
  theme,
  window,
  shared,
  setShared,
  layout,
  settings,
  props,
} from "herdr";
import {
  SIDEBAR,
  DEFAULT_SIDEBAR_WIDTH,
  expanded,
  findNode,
  railWidth,
  sidebarMode,
  sidebarWidthKey,
  resizeSidebar,
  rememberWidth,
  toggleSidebar,
  hideSidebar,
  showSidebar,
} from "./sidebar.js";
import {
  DRAG_THRESHOLD_PX,
  getActiveDrag,
  setActiveDrag,
  getDropTarget,
  isInsideLocalBounds,
  clearDragProtocol,
  performTabTransfer,
  focusTransferredTab,
} from "./protocol.js";

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== lead.terminal &&
    live !== prog &&
    !path &&
    !live.includes("@") &&
    live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function leadPaneOf(allPanes, tabId) {
  return (
    allPanes.find((p) => p.tab === tabId && p.program?.agent) ??
    allPanes.find((p) => p.tab === tabId && p.terminal) ??
    allPanes.find((p) => p.tab === tabId)
  );
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return (
    "#" +
    [1, 3, 5]
      .map((i) => {
        const base = parseInt(background.slice(i, i + 2), 16);
        const ink = parseInt(foreground.slice(i, i + 2), 16);
        return Math.round(base + (ink - base) * weight)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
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

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    cx.timer.after(1000, (cx) => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = (this.sidebarMode = sidebarMode());
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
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

  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  render(cx) {
    const t = theme();
    if (this.pendingFocus && focusTransferredTab(this.pendingFocus)) {
      this.pendingFocus = null;
    }
    const allSpaces = spaces();
    const space = allSpaces.find((p) => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout();
    const sidebar = findNode(root, SIDEBAR.id);
    const w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);

    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden)) {
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    }

    const lightsPadding =
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
        ? Math.max(0, (root.traffic_lights[0] + 64) / (settings().zoom || 1) - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
        : 0;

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

    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / (settings().zoom || 1);
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);
    const iconWidths = enabled.filter((panel) => panel === "files" || panel === "changes").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, labelText, action, round = false, size = round ? 22 : 28) =>
      div()
        .id(id)
        .size(size)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(round ? size / 2 : 6)
        .when(round, (el) => el.bg(t.raised))
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(labelText)
        .tooltip(labelText)
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(icon);

    const onSheet = allPanes.filter((p) => p.tab === selected);
    const sheetColor = (onSheet.find((p) => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = (side) => svg(`mods/sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);

    const activeDrag = getActiveDrag();
    const dragging = Boolean(this.press?.started);

    const item = (c, i) => {
      const lead = leadPaneOf(allPanes, c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const isDragged = (dragging && this.press.tabId === c.id) || Boolean(activeDrag && activeDrag.tabId === c.id);
      const isReorderTarget = dragging && !this.press.outsideBar && this.overTabId === c.id && this.press.tabId !== c.id;

      const tab = h_flex()
        .id(`tab-${c.id}`)
        .h(TAB_HEIGHT)
        .px(squeeze ? 4 : 13)
        .gap(squeeze ? 4 : 7)
        .rounded_t(9)
        .items_center()
        .flex_none()
        .text_size(12.5)
        .when(c.active, (el) =>
          el
            .bg(sheetColor ?? t.background)
            .font_medium()
            .when(Number.isFinite(tabWidth), (el) => el.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)),
        )
        .when(!programSheet && !dragging, (el) => el.hover((s) => s.bg(t.hover)))
        .when(isDragged, (el) => el.border_1().border_color(t.accent).opacity(0.45))
        .text_color(ink)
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
        .on_window_mouse_move((e, cx) => {
          if (this.press?.started && !this.press.outsideBar && isInsideLocalBounds(e) && this.overTabId !== c.id) {
            this.overTabId = c.id;
            cx.notify();
          }
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          if (space) openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } });
        })
        .when(Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(c.active ? 1 : 0.6)
              .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14)),
          ),
        )
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), (el) => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), (el) => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .flex_none()
              .text_color(closeInk ?? t.dim)
              .hover((s) => s.text_color(ink))
              .accessibility_label("Close tab")
              .tooltip("Close tab")
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                run("tab.close", { id: c.id });
              })
              .child(svg("mods/pane/close.svg").size(12)),
          ),
        );

      return h_flex()
        .id(`tab-slot-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .items_start()
        .flex_none()
        .when(c.active && !compact, (el) => el.px(9))
        .when(i <= active, (el) =>
          el.on_size_change((_size, cx) => {
            this.scroll.scroll_to_item(active);
            cx.notify();
          }),
        )
        .child(tab)
        .when(c.active && !compact && !isDragged, (el) => el.child(foot("left").left(0)))
        .when(c.active && !compact && !isDragged, (el) => el.child(foot("right").right(0)))
        .when(isReorderTarget, (el) =>
          el.child(
            div()
              .absolute()
              .top(4)
              .bottom(4)
              .w(2)
              .rounded(1)
              .bg(t.accent)
              .when(this.press.fromIndex < i, (line) => line.right(0))
              .when(this.press.fromIndex > i, (line) => line.left(0)),
          ),
        );
    };

    const panel = findNode(root, "panel");
    const body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);

    const panelButton = (id, labelText, iconPath) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .h(28)
        .px(9)
        .gap(6)
        .flex_none()
        .items_center()
        .rounded(7)
        .accessibility_label(labelText)
        .when(!panelLabels, (el) => el.tooltip(labelText))
        .text_size(12.5)
        .when(on, (el) => el.bg(t.selected))
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx))
        .child(svg(iconPath).size(14))
        .when(panelLabels, (el) => el.child(labelText));
    };

    const windowIcon = (name) => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;

    return h_flex()
      .id("sheet-tab-row")
      .track_focus(this.dragFocus)
      .on_key_down((e, cx) => {
        if (this.press?.started && e.key === "escape") {
          cx.stop_propagation();
          this.cancelDrag(cx, true);
        }
      })
      .relative()
      .size_full()
      .min_w(0)
      .pl(left)
      .pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => this.onWindowMove(e, cx))
      .on_window_mouse_up("left", (e, cx) => this.onWindowUp(e, cx))
      .on_scroll_wheel((e) => this.wheel(e))
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .h(TAB_HEIGHT)
            .self_end()
            .flex_none()
            .items_center()
            .child(
              Button.new("restore-sidebar")
                .size(28)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .focus((s) => s.bg(t.selected))
                .accessibility_label("Show sidebar")
                .tooltip("Show sidebar")
                .on_mouse_down("left", stop)
                .on_click(toggleSidebar)
                .child(svg("mods/workspace-chrome/sidebar.svg").size(15)),
            ),
        ),
      )
      .child(
        div()
          .relative()
          .flex_initial()
          .min_w(0)
          .h_full()
          .child(
            h_flex()
              .id("tab-scroll")
              .h_full()
              .items_end()
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_size_change((_size, cx) => {
                if (active >= 0) {
                  this.scroll.scroll_to_item(active);
                  cx.notify();
                }
              })
              .children(shown.map(item)),
          )
          .when(shown.length > 0, (el) => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))),
      )
      .child(
        div()
          .h(TAB_HEIGHT)
          .self_end()
          .flex_none()
          .flex()
          .items_center()
          .child(
            button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () =>
              openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
            ),
          ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .h(TAB_HEIGHT)
          .self_end()
          .flex_none()
          .items_center()
          .when(panelIcons && enabled.includes("files"), (el) => el.child(panelButton("files", "Files", "mods/files/file.svg")))
          .when(panelIcons && enabled.includes("changes"), (el) => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
          .when(w?.buttons, (el) =>
            el.child(
              h_flex()
                .ml(compact ? 0 : 16)
                .gap(compact ? 4 : 8)
                .flex_none()
                .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
                .child(
                  button(
                    "maximize",
                    windowIcon(w.maximized ? "restore" : "max"),
                    w.maximized ? "Restore" : "Maximize",
                    () => run("window.maximize"),
                    !windows,
                    captionSize,
                  ),
                )
                .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)),
            ),
          ),
      );
  }
}
