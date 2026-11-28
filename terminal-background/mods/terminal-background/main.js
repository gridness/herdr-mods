import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, layouts, pickFiles, props, readTextFile, shared, theme, window, writeTextFile } from "herdr";

const formats = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp" };
const maxBytes = 48 * 1024 * 1024;
const maxPixels = 36_000_000;
const shippedLayouts = new Set(["main", "terminals", "win98"]);

async function player(command, ...args) {
  const home = appHome();
  const result = await exec(`${home}/mods/terminal-background/video-player`, [command, home, ...args]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "The video player could not start.");
  return result.stdout.trim();
}

async function validateImage(path) {
  const extension = /\.(png|jpe?g|webp)$/i.exec(path)?.[1].toLowerCase();
  if (!path.startsWith("/") || !extension) {
    throw new Error("Choose a PNG, JPEG, or WebP image.");
  }

  // ASVS 1.2.5, 5.2.1, 5.2.2: pass the local path as an argument and check size and format before rendering.
  const stat = await exec("/usr/bin/stat", ["-Lf", "%HT %z", "--", path]);
  const bytes = /^Regular File (\d+)\s*$/.exec(stat.stdout)?.[1];
  if (stat.code !== 0 || !Number(bytes)) throw new Error("Choose a readable image file.");
  if (Number(bytes) > maxBytes) throw new Error("Choose an image under 48 MiB.");

  const info = await exec("/usr/bin/sips", ["-g", "format", "-g", "pixelWidth", "-g", "pixelHeight", path]);
  const format = /^  format: (\w+)$/m.exec(info.stdout)?.[1];
  const width = Number(/^  pixelWidth: (\d+)$/m.exec(info.stdout)?.[1]);
  const height = Number(/^  pixelHeight: (\d+)$/m.exec(info.stdout)?.[1]);
  if (info.code !== 0 || format !== formats[extension] || !width || !height) {
    throw new Error("Herdr couldn't read that image. Choose a different file.");
  }
  if (width * height > maxPixels) throw new Error("Choose an image up to 36 megapixels.");
}

function findActiveTab(node) {
  if (node.type === "block" && node.content?.tab === "active") return node.content;
  for (const child of node.children ?? []) {
    const tab = findActiveTab(child);
    if (tab) return tab;
  }
  return null;
}

async function readLayout(name) {
  // ASVS 5.3.2: only address a known layout by its filename within layouts/.
  if (typeof name !== "string" || /[\\/:]/.test(name) || !layouts().includes(name)) {
    throw new Error("Open a custom layout to set its terminal background.");
  }
  if (shippedLayouts.has(name)) throw new Error("Duplicate this layout before changing its background.");
  const path = `${appHome()}/layouts/${name}.json`;
  const original = await readTextFile(path);
  if (original === null) throw new Error("The current layout file could not be read.");
  const layout = JSON.parse(original);
  const tab = findActiveTab(layout);
  if (!tab) throw new Error("The current layout needs an active terminal tab block.");
  const frame = tab.pane ??= {};
  return { path, original, layout, frame };
}

export default class TerminalBackground extends View {
  init(_props, cx) {
    this.image = null;
    this.video = null;
    this.canPlayVideo = window()?.platform === "macos";
    this.busy = false;
    this.error = null;
    this.ready = checking();
    this.layoutName = shared("layout");
    this.focus = cx.focus_handle();
    this.focus.focus();
    if (this.ready) return;
    cx.spawn(async (cx) => {
      try {
        if (this.canPlayVideo) {
          try {
            const active = JSON.parse(await player("status"));
            if (active?.layout === this.layoutName) this.video = active.movie;
          } catch (error) {
            this.error = error.message;
          }
        }
        if (!this.video) {
          const { frame } = await readLayout(this.layoutName);
          this.image = frame.background?.image ?? null;
        }
        this.ready = true;
      } catch (error) {
        this.error = error.message;
      }
      cx.notify();
    });
  }

  change(cx, action) {
    if (!this.ready || this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (action === "stop") {
          await player("stop", this.layoutName);
        } else {
          const video = action === "video";
          const path = action === "remove" ? null : (await pickFiles({ prompt: video ? "Choose Video" : "Set Background" }))?.[0];
          if (path === undefined) return;
          if (shared("layout") !== this.layoutName) throw new Error("The layout changed. Open Terminal background again.");
          const current = await readLayout(this.layoutName);
          if (video) {
            const t = theme();
            await player("start", this.layoutName, path, t.background, t.canvas);
          } else {
            if (path) await validateImage(path);
            current.frame.background = path ? { image: path, fit: "cover" } : "background";
            current.layout.terminal_opacity = path ? 0.68 : 1;
            await writeTextFile(current.path, `${JSON.stringify(current.layout, null, 2)}\n`, current.original);
            this.image = path;
          }
        }
        closeOverlay(props().overlay);
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const button = (id, label, primary, action, disabled = false) => h_flex().id(id)
      .h(32).px(12).items_center().rounded(6).border_1().font_medium()
      .border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.surface)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .when(disabled, el => el.opacity(0.55))
      .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.82)).on_click(action))
      .child(label);
    const disabled = this.busy || !this.ready;
    const imageName = this.image?.split("/").pop();
    const videoName = this.video?.split("/").pop();
    const current = videoName ? `Looping video: ${videoName}` : imageName ? `Current image: ${imageName}` :
      this.canPlayVideo ? "Choose an image or a video to loop behind your terminals." : "Choose a PNG, JPEG, or WebP image.";
    return v_flex().id("terminal-background").track_focus(this.focus)
      .size_full().p(18).gap(8).text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "enter" && !disabled) {
          cx.stop_propagation();
          this.change(cx, this.video ? "stop" : "image");
        }
      })
      .child(div().text_size(16).font_semibold().child("Terminal background"))
      .child(div().w_full().truncate().text_color(this.error ? t.blocked : t.muted)
        .child(this.error ?? current))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(button("close", "Close", false, () => closeOverlay(props().overlay)))
        .when(!this.video && Boolean(this.image), el => el.child(button("remove", "Remove image", false, (_e, cx) => this.change(cx, "remove"), disabled)))
        .when(!this.video, el => el.child(button("choose", "Choose image…", true, (_e, cx) => this.change(cx, "image"), disabled)))
        .when(this.canPlayVideo, el => el.child(button("video", this.video ? "Stop video" : "Choose video…", Boolean(this.video),
          (_e, cx) => this.change(cx, this.video ? "stop" : "video"), disabled))));
  }
}
