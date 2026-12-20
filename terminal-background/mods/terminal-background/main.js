import { readdir } from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, layouts, pickFiles, props, readTextFile, shared, theme, window, writeTextFile } from "herdr";

const formats = { png: "png", jpg: "jpeg", jpeg: "jpeg", webp: "webp" };
const maxBytes = 48 * 1024 * 1024;
const maxPixels = 36_000_000;
const shippedLayouts = new Set(["main", "terminals", "win98"]);
const defaultGlassWallpaper = { image: "mods/herdr-glass-bg/presets/graphite.jpg", fit: "cover" };
const glassLevels = [
  { card: 0x40, pane: "#21252bbf" },
  { card: 0x66, pane: "#21252bd9" },
  { card: 0x99, pane: "#21252be6" },
  { card: 0xc2, pane: "#21252bf0" },
  { card: 0xeb, pane: "#21252bfa" },
];

function isTransparentColor(color) {
  return typeof color === "string" && /^#[0-9a-f]{8}$/i.test(color) && color.slice(7).toLowerCase() === "00";
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function isGlassLayout(layout) {
  return isTransparentColor(layout?.colors?.background);
}

function defaultGlassPaneBackground(layout) {
  const bg = findNode(layout, "sidebar")?.background;
  if (typeof bg === "string" && /^#[0-9a-f]{8}$/i.test(bg)) {
    const alpha = parseInt(bg.slice(7), 16);
    const best = glassLevels.reduce((a, b) => Math.abs(b.card - alpha) < Math.abs(a.card - alpha) ? b : a);
    return best.pane;
  }
  return "#21252bd9";
}

function savedGlassKey(name) {
  return `saved-glass-bg:${name}`;
}

function readSavedGlassBackground(name) {
  try {
    const raw = JSON.parse(localStorage.getItem(savedGlassKey(name)) ?? "null");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

function fallbackGlassWallpaper(layout) {
  if (layout?.theme === "herdr-glass" || layout?.preview === "layouts/herdr-glass.svg") {
    return defaultGlassWallpaper;
  }
  return null;
}

function saveGlassBackground(name, bg, layout) {
  if (typeof bg?.image === "string" && bg.image.startsWith("/")) return;
  localStorage.setItem(savedGlassKey(name), JSON.stringify(bg ?? fallbackGlassWallpaper(layout)));
}

function clearSavedGlassBackground(name) {
  localStorage.removeItem(savedGlassKey(name));
}

async function player(command, ...args) {
  const app = appHome();
  const result = await exec(`${app}/mods/terminal-background/video-player`, [command, app, ...args], { timeout: 130000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "The video player could not start.");
  return result.stdout.trim();
}

async function libraryFolder(kind) {
  const path = `${home()}/.herdr-terminal-backgrounds/${kind}`;
  const result = await exec("/bin/mkdir", ["-p", path]);
  if (result.code !== 0) throw new Error(`Could not open ~/.herdr-terminal-backgrounds/${kind}.`);
  return path;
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
    this.videoListener = props()?.resume === true;
    if (this.videoListener) return;
    this.image = null;
    this.video = null;
    this.videoCount = 0;
    this.savedVideo = false;
    this.isGlass = false;
    this.libraryImages = null;
    this.canPlayVideo = window()?.platform === "macos";
    this.mode = this.canPlayVideo && localStorage.getItem("media-tab") === "video" ? "video" : "image";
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
            if (active?.layout === this.layoutName) {
              this.video = active.movie;
              this.videoCount = active.count ?? 1;
            }
          } catch (error) {
            this.error = error.message;
          }
        }
        if (!this.video) {
          const { layout, frame } = await readLayout(this.layoutName);
          this.isGlass = isGlassLayout(layout);
          this.savedVideo = this.canPlayVideo && (layout.floating ?? []).some(block =>
            block.id === "terminal-background-video" && block.content?.mod === "terminal-background" &&
            block.content.props?.resume === true);
          if (this.isGlass && !this.savedVideo) this.mode = "image";
          if (this.isGlass) {
            const rootImg = typeof layout.background?.image === "string" && layout.background.image.startsWith("/")
              ? layout.background.image
              : null;
            this.image = rootImg ?? frame.background?.image ?? null;
          } else {
            this.image = frame.background?.image ?? null;
          }
        }
        this.ready = true;
      } catch (error) {
        this.error = error.message;
      }
      cx.notify();
    });
  }

  change(cx, action, selectedImage) {
    if (!this.ready || this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (action === "library-images") {
          const dir = await libraryFolder("images");
          const entries = await readdir(dir, { withFileTypes: true });
          const names = entries.filter(e => !e.isDirectory() && !e.name.startsWith(".") && /\.(png|jpe?g|webp)$/i.test(e.name))
            .map(e => e.name).sort();
          if (!names.length) throw new Error("Add PNG, JPEG, or WebP files to ~/.herdr-terminal-backgrounds/images.");
          this.libraryImages = names.map(name => ({ name, path: `${dir}/${name}` }));
          return;
        } else if (action === "stop") {
          await player("stop", this.layoutName);
        } else {
          const video = action === "video" || action === "video-folder";
          let paths;
          if (action === "video-folder") paths = [await libraryFolder("videos")];
          else if (action === "remove") paths = [null];
          else if (selectedImage) paths = [selectedImage];
          else paths = await pickFiles({ prompt: video ? "Choose Videos" : "Set Background", multiple: video });
          if (!paths?.length) return;
          const [path, ...rest] = paths;
          if (shared("layout") !== this.layoutName) throw new Error("The layout changed. Open Terminal background again.");
          const current = await readLayout(this.layoutName);
          if (video) {
            if (isGlassLayout(current.layout)) {
              throw new Error("Video backgrounds aren't supported on translucent glass layouts.");
            }
            const t = theme();
            await player(action === "video-folder" ? "start-folder" : "start", this.layoutName, path, t.background, t.canvas, ...rest);
          } else {
            const glass = isGlassLayout(current.layout);
            if (glass) {
              if (path) {
                await validateImage(path);
                saveGlassBackground(this.layoutName, current.layout.background, current.layout);
                current.layout.background = { image: path, fit: "cover" };
              } else {
                const restored = readSavedGlassBackground(this.layoutName) ?? fallbackGlassWallpaper(current.layout);
                if (restored) current.layout.background = restored;
                else delete current.layout.background;
                clearSavedGlassBackground(this.layoutName);
              }
              if (current.frame.background && typeof current.frame.background === "object") {
                current.frame.background = defaultGlassPaneBackground(current.layout);
              }
              current.layout.terminal_opacity = 0;
            } else {
              if (path) await validateImage(path);
              current.frame.background = path ? { image: path, fit: "cover" } : "background";
              current.layout.terminal_opacity = path ? 0.68 : 1;
            }
            await writeTextFile(current.path, `${JSON.stringify(current.layout, null, 2)}\n`, current.original);
            if (window()?.platform !== "windows") {
              await exec("/usr/bin/touch", ["-h", current.path]).catch(() => {});
            }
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

  selectMode(cx, mode) {
    if (this.busy || !this.canPlayVideo || this.video || this.savedVideo) return;
    this.mode = mode;
    this.error = null;
    if (!this.isGlass) localStorage.setItem("media-tab", mode);
    cx.notify();
  }

  render(cx) {
    if (this.videoListener) {
      if (!this.resumeStarted && !checking() && window()?.platform === "macos") {
        const name = shared("layout");
        if (name) {
          this.resumeStarted = true;
          const { background, canvas } = theme();
          cx.spawn(async () => {
            try {
              await player("resume", name, background, canvas);
            } catch (error) {
              if (shared("layout") === name) console.warn(error.message);
            }
          });
        }
      }
      return div();
    }
    const t = theme();
    const disabled = this.busy || !this.ready;
    const library = this.libraryImages !== null;
    const videoTab = this.mode === "video";
    const hasVideo = this.video || this.savedVideo;
    const videoBlocked = videoTab && this.isGlass && !hasVideo;
    const actionDisabled = disabled || videoBlocked;
    const action = hasVideo ? "stop" : videoTab ? "video" : "image";
    const icon = name => svg(`mods/workspace-chrome/${name}.svg`).size(14).flex_none();
    const clickable = (el, fn, off = false) => off ? el.opacity(0.55) :
      el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(fn);
    const link = (id, label, fn) => clickable(h_flex().id(id).h(30).px(6).items_center().rounded(4)
      .text_color(t.muted).child(label), fn, disabled);
    const primary = (label, act) => h_flex().id("primary").h(32).px(12).items_center().rounded(6)
      .bg(t.solid).text_color(t.solid_foreground).font_medium().child(this.busy ? "Working…" : label)
      .when(actionDisabled, el => el.opacity(0.55))
      .when(!actionDisabled, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => this.change(cx, act)));
    const tab = (mode, label) => h_flex().id(`tab-${mode}`).h(29).px(2).items_center().border_b(2)
      .border_color(this.mode === mode ? t.foreground : "#00000000")
      .text_color(this.mode === mode ? t.foreground : t.muted).font_medium().child(label)
      .when(!this.busy, el => el.cursor_pointer().on_click((_e, cx) => this.selectMode(cx, mode)));
    const back = (_e, cx) => { this.libraryImages = null; this.error = null; cx.notify(); };
    const status = this.videoCount > 1 ? `Looping playlist · ${this.videoCount} videos` :
      this.video ? `Looping · ${this.video.split("/").pop()}` : this.savedVideo ? "Saved video selection" :
      videoBlocked ? "Video backgrounds aren't supported on translucent glass layouts" :
      videoTab ? "MP4, MOV or M4V · muted, looping playback" :
      this.image ? this.image.split("/").pop() : "PNG, JPEG or WebP";
    const header = h_flex().h(24).gap(6).items_center().flex_none()
      .when(library, el => el.child(clickable(h_flex().id("back").size(24).items_center().justify_center().rounded(4)
        .tooltip("Back").child(icon("chevron-left")), back, disabled)))
      .child(div().flex_1().text_size(16).font_semibold().child(library ? "Image library" : "Terminal background"))
      .child(clickable(h_flex().id("close").size(24).items_center().justify_center().rounded(4).text_color(t.muted)
        .tooltip("Close").child(icon("x")), () => closeOverlay(props().overlay)));
    const view = v_flex().id("terminal-background").track_focus(this.focus).size_full().p(16).gap(8)
      .text_size(13).text_color(t.foreground).child(header);
    if (library) {
      return view
        .when(Boolean(this.error), el => el.child(div().text_color(t.blocked).child(this.error)))
        .child(v_flex().id("image-list").flex_1().min_h(0).overflow_y_scrollbar()
          .children(this.libraryImages.map(({ name, path }) => clickable(h_flex().id(path).h(30).flex_none()
            .px(6).items_center().rounded(4).child(div().min_w(0).truncate().child(name)),
            (_e, cx) => this.change(cx, "image", path), disabled))));
    }
    return view.on_key_down((e, cx) => {
      if (!actionDisabled && e.key === "enter") {
        cx.stop_propagation();
        this.change(cx, action);
      } else if (!hasVideo && this.canPlayVideo && (e.key === "left" || e.key === "right")) {
        cx.stop_propagation();
        this.selectMode(cx, e.key === "left" ? "image" : "video");
      }
    })
      .when(!hasVideo && this.canPlayVideo, el => el.child(h_flex().gap(16).border_b(1).border_color(t.border)
        .child(tab("image", "Image")).child(tab("video", "Video"))))
      .child(h_flex().flex_1().min_h(0).gap(4).items_center()
        .child(div().flex_1().min_w(0).text_color(this.error ? t.blocked : t.muted)
          .when(!this.error, el => el.truncate().tooltip(status)).child(this.error ?? status))
        .when(!hasVideo && !videoTab && Boolean(this.image), el => el.child(link("remove", "Remove",
          (_e, cx) => this.change(cx, "remove")))))
      .child(h_flex().items_center().justify_between()
        .child(hasVideo || videoBlocked ? div() : videoTab ?
          link("video-folder", "Play videos folder", (_e, cx) => this.change(cx, "video-folder")).tooltip("~/.herdr-terminal-backgrounds/videos") :
          link("library-images", "Browse library images…", (_e, cx) => this.change(cx, "library-images")).tooltip("~/.herdr-terminal-backgrounds/images"))
        .child(primary(hasVideo ? "Stop video" : videoTab ? "Choose videos…" : "Choose image…", action)));
  }
}
