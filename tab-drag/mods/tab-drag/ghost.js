// Floating cursor-following drag preview pill for tab-drag.
// Rendered inside a 1x1 frameless window overlay anchored at (0, 0) so the
// unclipped pill follows the pointer smoothly at native refresh rate while
// staying offset from the cursor tip (never blocking hit-testing underneath).

import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, closeOverlay, theme, settings, spaces } from "herdr";
import { getActiveDrag, getDropTarget } from "./protocol.js";

const CURSOR_OFFSET_X = 12;
const CURSOR_OFFSET_Y = 14;

export default class GhostView {
  init(p) {
    const initProps = p ?? props() ?? {};
    this.pos = {
      x: typeof initProps.startX === "number" ? initProps.startX : 0,
      y: typeof initProps.startY === "number" ? initProps.startY : 0,
    };
    this.closing = false;
  }

  dismiss() {
    if (this.closing) return;
    this.closing = true;
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  render() {
    const p = props() ?? {};
    const drag = getActiveDrag();
    if (!drag || (p.dragId && drag.id !== p.dragId)) {
      this.dismiss();
      return div().size(1);
    }

    const t = theme();
    const zoom = settings()?.zoom || 1;
    const left = Math.round(this.pos.x / zoom + CURSOR_OFFSET_X);
    const top = Math.round(this.pos.y / zoom + CURSOR_OFFSET_Y);

    const target = getDropTarget(drag.id);
    let targetLabel = null;
    if (target?.kind === "space") {
      const sp = spaces().find((s) => s.id === target.spaceId);
      if (sp) targetLabel = sp.name;
    } else if (target?.kind === "new-space") {
      targetLabel = "+ New space";
    }

    const name = p.label || drag.label || "Tab";
    const status = p.status ?? null;

    return div()
      .id("tab-drag-ghost-root")
      .size(1)
      .relative()
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") {
          this.dismiss();
          return;
        }
        this.pos = e.local_position ?? e.position;
        cx.notify();
      })
      .on_window_mouse_up("left", () => {
        this.dismiss();
      })
      .child(
        h_flex()
          .id("tab-drag-ghost-pill")
          .absolute()
          .left(left)
          .top(top)
          .h(30)
          .px(11)
          .gap(7)
          .rounded(8)
          .items_center()
          .flex_none()
          .whitespace_nowrap()
          .bg(t.popover)
          .border_1()
          .border_color(targetLabel ? t.accent : t.input)
          .shadow_lg()
          .opacity(0.96)
          .text_size(12.5)
          .text_color(t.foreground)
          .when(Boolean(p.icon), (el) =>
            el.child(p.tint ? svg(p.icon).size(14).flex_none().text_color(t.muted) : image(p.icon).size(14).flex_none()),
          )
          .child(div().max_w(160).truncate().child(name))
          .when(Boolean(p.zoomed), (el) => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
          .when(status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(status === "blocked" || status === "done", (el) => el.child(div().size(6).flex_none().rounded(3).bg(t[status])))
          .when(Boolean(targetLabel), (el) =>
            el.child(
              div()
                .flex_none()
                .pl(2)
                .max_w(130)
                .truncate()
                .text_size(11.5)
                .text_color(t.accent)
                .child(`→ ${targetLabel}`),
            ),
          ),
      );
  }
}
