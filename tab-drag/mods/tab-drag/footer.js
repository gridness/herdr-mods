// Sidebar footer (`role: "footer"`) and machines switcher popup (`role: "machines-menu"`)
// for tab-drag. Matches Herdr 0.1.20's sheet-side footer while showing OS icons,
// "This Mac" on macOS, and live updates via shared("tab-drag.os") when remote OS probes finish.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  checking,
  closeOverlay,
  hc,
  layout,
  layoutOptions,
  machines,
  openOverlay,
  props,
  run,
  setShared,
  shared,
  spaces,
  theme,
  updates,
  window,
} from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode } from "./sidebar.js";
import {
  ICON_PREFS_KEY,
  LEGACY_ICON_PREFS_KEY,
  OS_SHARED_KEY,
  getMachineOverride,
  localMachineLabel,
  machineIconPath,
  osIconsEnabled,
  readCachedOs,
  reconcileIconPrefs,
  resolveRemoteOs,
} from "./os.js";

function icon(name, size) {
  return svg(name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter((m) => !m.temporary) : null;
}

function readSyncedPrefs(opts) {
  const raw = shared(ICON_PREFS_KEY) ?? shared(LEGACY_ICON_PREFS_KEY);
  const cleaned = reconcileIconPrefs(opts, raw);
  if (cleaned) {
    if (!checking()) setShared(ICON_PREFS_KEY, cleaned);
    return cleaned;
  }
  return raw;
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}

export class FooterView {
  init(p) {
    const initProps = p ?? props() ?? {};
    this.modName = typeof initProps.modName === "string" ? initProps.modName : "tab-drag";
  }

  button(t, id, glyph, label, action) {
    return h_flex()
      .id(id)
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(icon(glyph, 15));
  }

  render() {
    const t = theme();
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);

    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const localPlatform = window()?.platform;
    const label = machine ?? localMachineLabel(localPlatform);
    const opts = layoutOptions();
    const prefs = readSyncedPrefs(opts);
    const cachedOs = readCachedOs(typeof localStorage !== "undefined" ? localStorage : null);
    const sharedOs = shared(OS_SHARED_KEY);
    const machineIcon = machineIconPath(machine, {
      enabled: osIconsEnabled(opts, prefs),
      localPlatform,
      remoteOs: resolveRemoteOs(machine, sharedOs, cachedOs),
      override: getMachineOverride(prefs, machine),
      modName: this.modName,
    });

    const openMachines = () =>
      openOverlay({
        mod: this.modName,
        kind: "popup",
        width: 220,
        height: 320,
        props: { role: "machines-menu", modName: this.modName },
      });
    const openIconMenu = (_e, cx) => {
      cx.stop_propagation();
      openOverlay({
        mod: this.modName,
        kind: "popup",
        width: 210,
        height: 286,
        props: { role: "icon-menu", machine, modName: this.modName },
      });
    };

    const settingsBtn = this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings"))
      .relative()
      .when(Boolean(updates().app.ready), (el) => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));

    if (narrow) {
      return h_flex()
        .size_full()
        .items_center()
        .justify_center()
        .child(this.button(t, "sheet-machines", machineIcon, label, openMachines).w(22).on_mouse_down("right", openIconMenu))
        .child(settingsBtn.w(22));
    }

    return h_flex()
      .size_full()
      .px(8)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("sheet-machines")
          .h(28)
          .min_w(0)
          .px(8)
          .gap(9)
          .items_center()
          .rounded(7)
          .text_size(12.5)
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .on_click(openMachines)
          .on_mouse_down("right", openIconMenu)
          .child(icon(machineIcon, 15))
          .child(div().min_w(0).truncate().child(label))
          .child(icon("chevron-down", 13)),
      )
      .child(settingsBtn);
  }
}

export class MachinesMenuView {
  init(p, cx) {
    const initProps = p ?? props() ?? {};
    this.modName = typeof initProps.modName === "string" ? initProps.modName : "tab-drag";
    this.at = 0;
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        this.coreMachines = await coreMachines();
        cx.notify();
      } catch {}
    });
  }

  items() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find((s) => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map((m) => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    const opts = layoutOptions();
    const prefs = readSyncedPrefs(opts);
    const enabled = osIconsEnabled(opts, prefs);
    const localPlatform = window()?.platform;
    const localLabel = localMachineLabel(localPlatform);
    const cachedOs = readCachedOs(typeof localStorage !== "undefined" ? localStorage : null);
    const sharedOs = shared(OS_SHARED_KEY);

    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? localLabel,
        icon: machineIconPath(name, {
          enabled,
          localPlatform,
          remoteOs: resolveRemoteOs(name, sharedOs, cachedOs),
          override: getMachineOverride(prefs, name),
          modName: this.modName,
        }),
        checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      {
        label: "Add machine",
        icon: "plus",
        action: () => {
          close();
          run("mod.open", { name: "machine-add" });
        },
      },
      {
        label: "Manage machines",
        icon: "settings",
        action: () => {
          close();
          run("app.settings", { section: "machines" });
        },
      },
    ];
  }

  render() {
    const t = theme();
    const menu = this.items();
    return v_flex()
      .id("tab-drag-machines-menu")
      .track_focus(this.focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (e.key === "enter") {
          menu[this.at]?.action();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        menu.map((item, i) =>
          h_flex()
            .id(`menu-item-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .flex_none()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .cursor_pointer()
            .on_click((_e, cx) => {
              this.at = i;
              item.action();
              cx.notify();
            })
            .child(icon(item.icon, 14).text_color(t.muted))
            .child(div().flex_1().truncate().child(item.label))
            .when(item.checked, (el) => el.child(icon("check", 14))),
        ),
      );
  }
}
