// Tab drag mod for Herdr App.
// Default role ("tabs") renders the draggable tab bar; `props: { role: "spaces" }`
// renders the drop-enabled Spaces sidebar (with optional `style: "tree"` cards and
// machine OS icons); `props: { role: "ghost" }` renders the floating cursor-following
// tab preview during a drag; `props: { role: "icon-menu" }` renders the right-click
// machine icon picker popup.

import { View } from "gpui-kit";
import { props } from "herdr";
import TabsView from "./tabs.js";
import SpacesView from "./spaces.js";
import GhostView from "./ghost.js";
import IconMenuView from "./icon-menu.js";
import { FooterView, MachinesMenuView } from "./footer.js";

export default class TabDrag extends View {
  init(p, cx) {
    const role = (p ?? props())?.role;
    if (role === "spaces") this.impl = new SpacesView();
    else if (role === "footer") this.impl = new FooterView();
    else if (role === "machines-menu") this.impl = new MachinesMenuView();
    else if (role === "ghost") this.impl = new GhostView();
    else if (role === "icon-menu") this.impl = new IconMenuView();
    else this.impl = new TabsView();
    this.impl.init?.(p, cx);
  }

  close(cx) {
    return this.impl?.close?.(cx);
  }

  render(cx) {
    return this.impl.render(cx);
  }
}
