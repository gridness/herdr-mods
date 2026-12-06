// Right-click machine icon picker popup for tab-drag's Spaces sidebar (role: "icon-menu").
// Shares the `os_icons` layout option and per-machine overrides cleanly with SpacesView.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, layoutOptions, props, setShared, shared, theme, window } from "herdr";
import {
  ICON_CHOICES,
  ICON_LABELS,
  ICON_PREFS_KEY,
  LEGACY_ICON_PREFS_KEY,
  OS_SHARED_KEY,
  getMachineOverride,
  iconPathForChoice,
  machineIconPath,
  osIconsEnabled,
  parseOs,
  readCachedOs,
  reconcileIconPrefs,
  resolveRemoteOs,
  withAutoOsPref,
  withMachineOverride,
} from "./os.js";

function icon(name, size) {
  return svg(name.includes("/") ? name : `mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

export default class IconMenuView {
  init(p, cx) {
    this.options = p ?? props() ?? {};
    this.modName = typeof this.options.modName === "string" ? this.options.modName : "tab-drag";
    this.at = 0;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  readPrefs(opts) {
    const raw = shared(ICON_PREFS_KEY) ?? shared(LEGACY_ICON_PREFS_KEY);
    const cleaned = reconcileIconPrefs(opts, raw);
    if (cleaned) {
      if (!checking()) setShared(ICON_PREFS_KEY, cleaned);
      return cleaned;
    }
    return raw;
  }

  items() {
    const machine = this.options.machine ?? null;
    const close = () => closeOverlay(props().overlay);
    const opts = layoutOptions();
    const prefs = this.readPrefs(opts);
    const autoEnabled = osIconsEnabled(opts, prefs);
    const override = getMachineOverride(prefs, machine);
    const cachedOs = readCachedOs(typeof localStorage !== "undefined" ? localStorage : null);
    const detected = machine ? resolveRemoteOs(machine, shared(OS_SHARED_KEY), cachedOs) : parseOs(window()?.platform);
    const autoLabel = autoEnabled
      ? detected
        ? `Auto (${ICON_LABELS[detected]})`
        : "Auto (OS)"
      : `Auto (${machine ? "Server" : "Monitor"})`;
    const autoIcon = machineIconPath(machine, {
      enabled: autoEnabled,
      localPlatform: window()?.platform,
      remoteOs: detected,
      modName: this.modName,
    });
    const currentPrefs = () => {
      const curOpts = layoutOptions();
      const curRaw = shared(ICON_PREFS_KEY) ?? shared(LEGACY_ICON_PREFS_KEY);
      return { curOpts, curPrefs: reconcileIconPrefs(curOpts, curRaw) ?? curRaw };
    };
    return [
      {
        label: autoLabel,
        icon: autoIcon,
        checked: override === null,
        action: () => {
          const { curPrefs } = currentPrefs();
          setShared(ICON_PREFS_KEY, withMachineOverride(curPrefs, machine, null));
          close();
        },
      },
      ...ICON_CHOICES.map((choice, idx) => ({
        label: ICON_LABELS[choice],
        icon: iconPathForChoice(choice, this.modName),
        checked: override === choice,
        separated: idx === 0,
        action: () => {
          const { curPrefs } = currentPrefs();
          setShared(ICON_PREFS_KEY, withMachineOverride(curPrefs, machine, choice));
          close();
        },
      })),
      {
        label: "Use OS icons",
        icon: "settings",
        hint: autoEnabled ? "On" : "Off",
        separated: true,
        action: () => {
          const { curOpts, curPrefs } = currentPrefs();
          const curEnabled = osIconsEnabled(curOpts, curPrefs);
          setShared(ICON_PREFS_KEY, withAutoOsPref(curPrefs, !curEnabled, curOpts));
        },
      },
    ];
  }

  render() {
    const t = theme();
    const menu = this.items();
    return v_flex()
      .id("tab-drag-icon-menu")
      .track_focus(this.focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
        } else if (e.key === "enter") {
          menu[this.at]?.action();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        menu.flatMap((item, i) => {
          const row = h_flex()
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
            .when(Boolean(item.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))
            .when(item.checked, (el) => el.child(icon("check", 14)));
          if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
          return [row];
        }),
      );
  }
}
