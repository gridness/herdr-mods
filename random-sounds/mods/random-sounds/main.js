import { readdir } from "fs/promises";
import { View, div, svg } from "gpui-kit";
import {
  Slider,
  SliderIndicator,
  SliderState,
  SliderThumb,
  SliderTrack,
  h_flex,
  v_flex,
} from "gpui-base";
import {
  checking,
  exec,
  home,
  playSound,
  props,
  setShared,
  shared,
  terminals,
  theme,
  window,
} from "herdr";

const PREFS_KEY = "random-sounds.prefs";
const DEFAULT_VOLUME = 100;
const KEY_STEP = 5;
const MUTED_FEEDBACK = "Sound is muted. Raise the volume to preview.";

const pools = new Map([["blocked", "request"], ["done", "done"]]);

function clampVolume(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function readPrefs() {
  const raw = shared(PREFS_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { volume: DEFAULT_VOLUME, muted: false };
  }
  return {
    volume: clampVolume(raw.volume),
    muted: Boolean(raw.muted),
  };
}

function savePrefs(next) {
  setShared(PREFS_KEY, {
    volume: clampVolume(next.volume),
    muted: Boolean(next.muted),
  });
}

function effectiveVolume(prefs = readPrefs()) {
  return prefs.muted ? 0 : prefs.volume;
}

function volumeGain(percent) {
  // Quadratic amplitude curve puts 50% near -12 dB (roughly half perceived loudness).
  return ((clampVolume(percent) / 100) ** 2).toFixed(4);
}

function volumeIcon(percent) {
  if (percent <= 0) return "mods/random-sounds/volume-x.svg";
  if (percent <= 50) return "mods/random-sounds/volume-1.svg";
  return "mods/random-sounds/volume-2.svg";
}

async function pickRandom(status) {
  const pool = `${home()}/.config/herdr-sounds/${pools.get(status)}`;
  const entries = await readdir(pool, { withFileTypes: true }).catch(() => []);
  // ASVS 5.3.2: take only visible MP3 basenames from the local pool.
  const files = entries.filter(entry =>
    !entry.isDirectory() && /^[^./\\"][^/\\"]*\.mp3$/i.test(entry.name));
  if (!files.length) return null;

  const file = files[Math.floor(Math.random() * files.length)];
  return `${pool}/${file.name}`;
}

async function playFile(path, volumePercent) {
  if (volumePercent <= 0) return { ok: true, muted: true };
  if (window()?.platform === "macos") {
    // ASVS 1.2.5: pass the absolute path as a direct argv element, never through a shell.
    if (!path.startsWith("/")) return { ok: false, error: "Invalid sound path." };
    const result = await exec("/usr/bin/afplay", ["-v", volumeGain(volumePercent), path]);
    if (result.code !== 0) {
      return { ok: false, error: result.stderr.trim() || "Could not play sound." };
    }
    return { ok: true, muted: false };
  }
  playSound(path);
  return { ok: true, muted: false };
}

async function playRandom(status, volumePercent) {
  if (volumePercent <= 0) return;
  const file = await pickRandom(status);
  if (!file) return;
  const result = await playFile(file, volumePercent);
  if (!result.ok) console.warn("random-sounds:", result.error);
}

export default class RandomSounds extends View {
  init(_props, cx) {
    this.previous = null;
    this.feedback = "";
    this.isDialog = Boolean(props()?.overlay) || checking();
    this.dragging = false;
    this.liveVolume = effectiveVolume();
    this.slider = null;
    this.focus = null;

    if (!this.isDialog) return;

    this.slider = SliderState.new({ min: 0, max: 100, step: 1, value: this.liveVolume });
    this.slider.on("change", (value, cx) => {
      const next = clampVolume(Array.isArray(value) ? value[0] : value);
      this.dragging = true;
      this.liveVolume = next;
      if (next > 0 && this.feedback === MUTED_FEEDBACK) this.feedback = "";
      cx.notify();
    });
    this.slider.on("release", (value, cx) => {
      const next = clampVolume(Array.isArray(value) ? value[0] : value);
      this.dragging = false;
      this.commitVolume(next);
      cx.notify();
    });

    this.focus = cx.focus_handle();
    if (props()?.overlay) this.focus.focus();
  }

  async close() {
    if (this.dragging) {
      this.dragging = false;
      this.commitVolume(this.liveVolume);
    }
    this.slider?.release();
    this.slider = null;
  }

  currentVolume() {
    return this.dragging ? this.liveVolume : effectiveVolume();
  }

  commitVolume(value) {
    const next = clampVolume(value);
    const prefs = readPrefs();
    if (next === 0) {
      const restore = prefs.volume > 0 ? prefs.volume : DEFAULT_VOLUME;
      savePrefs({ volume: restore, muted: true });
    } else {
      savePrefs({ volume: next, muted: false });
      if (this.feedback === MUTED_FEEDBACK) this.feedback = "";
    }
    this.liveVolume = next;
  }

  setVolume(value, cx) {
    this.dragging = false;
    const next = clampVolume(value);
    this.commitVolume(next);
    this.slider?.set_value(next);
    cx.notify();
  }

  toggleMute(cx) {
    this.dragging = false;
    const prefs = readPrefs();
    const currentlyMuted = effectiveVolume(prefs) === 0;
    const restore = prefs.volume > 0 ? prefs.volume : DEFAULT_VOLUME;
    const next = currentlyMuted ? restore : 0;
    if (currentlyMuted) {
      savePrefs({ volume: next, muted: false });
      if (this.feedback === MUTED_FEEDBACK) this.feedback = "";
    } else {
      savePrefs({ volume: restore, muted: true });
    }
    this.liveVolume = next;
    this.slider?.set_value(next);
    cx.notify();
  }

  watch(cx) {
    const previous = this.previous;
    const current = new Map();
    const alerts = [];

    for (const terminal of terminals()) {
      if (terminal.state !== "live" || !terminal.labels?.["herdr.space"] || !terminal.labels?.["herdr.tab"]) continue;
      // The terminal status is the raw Core report, including foreground completions.
      const { address, status, turn } = terminal;
      current.set(address, { status, turn });
      const before = previous?.get(address);
      if (before && pools.has(status) && (before.status !== status || before.turn !== turn)) {
        alerts.push(status);
      }
    }

    this.previous = current;
    const volume = effectiveVolume();
    if (alerts.length && volume > 0) {
      cx.spawn(async () => {
        await Promise.all(alerts.map(status => playRandom(status, volume).catch((error) => {
          console.warn("random-sounds:", error?.message ?? error);
        })));
      });
    }
  }

  preview(status, cx) {
    cx.spawn(async (cx) => {
      const file = await pickRandom(status);
      if (!file) {
        this.feedback = `Add an MP3 to the ${pools.get(status)} folder.`;
        cx.notify();
        return;
      }
      const volume = this.currentVolume();
      if (volume <= 0) {
        this.feedback = MUTED_FEEDBACK;
        cx.notify();
        return;
      }
      if (this.feedback) {
        this.feedback = "";
        cx.notify();
      }
      try {
        const result = await playFile(file, volume);
        if (!result.ok) {
          this.feedback = result.error;
          cx.notify();
        }
      } catch (error) {
        this.feedback = error?.message || "Could not play sound.";
        cx.notify();
      }
    });
  }

  render(cx) {
    if (!props()?.overlay && !checking()) {
      this.watch(cx);
      return div();
    }

    const t = theme();
    const platform = window()?.platform;
    const canAdjust = !platform || platform === "macos";
    const volume = this.currentVolume();
    const muted = volume <= 0;

    const muteButton = h_flex().id("toggle-mute")
      .size(28).ml(-6).flex_none().items_center().justify_center().rounded(6)
      .text_color(muted ? t.muted : t.foreground)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .tooltip(muted ? "Unmute (M)" : "Mute (M)")
      .on_click((_event, cx) => this.toggleMute(cx))
      .child(svg(volumeIcon(volume)).size(16));

    const volumeRow = canAdjust
      ? h_flex().flex_none().items_center().gap(6).mt(8)
          .child(muteButton)
          .child(
            Slider.new(this.slider).flex_1().min_w(0).child(
              SliderTrack.new(this.slider).flex().items_center().h(24).w_full().px(7).cursor_pointer().child(
                SliderIndicator.new(this.slider)
                  .relative().w_full().h(4).rounded(2).bg(t.input)
                  .range_style(fill => fill.rounded(2).bg(muted ? t.muted : t.solid))
                  .child(
                    SliderThumb.new(this.slider).id("volume-thumb")
                      .size(14).rounded(7)
                      .bg(t.solid)
                      .border_1().border_color(t.popover)
                      .ml(-7).mt(-5),
                  ),
              ),
            ),
          )
          .child(
            h_flex().w(36).flex_none().justify_end()
              .text_size(12.5).text_color(muted ? t.muted : t.foreground)
              .child(`${volume}%`),
          )
      : h_flex().flex_none().items_center().justify_between().gap(8).mt(8)
          .child(
            h_flex().items_center().gap(6)
              .child(muteButton)
              .child(div().text_color(muted ? t.muted : t.foreground).child(muted ? "Muted" : "Sound on")),
          )
          .child(div().text_size(12).text_color(t.dim).child("Volume level requires macOS"));

    const button = (status, label) => h_flex().id(`play-${status}`)
      .h(32).px(12).items_center().rounded(6).border_1().border_color(t.border)
      .bg(t.surface).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click((_event, cx) => this.preview(status, cx)).child(label);

    return v_flex().id("random-sounds")
      .when(Boolean(this.focus), el => el.track_focus(this.focus))
      .size_full().p(18).gap(6).text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.modifiers.platform || e.modifiers.control || e.modifiers.alt) return;
        const step = e.modifiers.shift ? 1 : KEY_STEP;
        if (e.key === "m") {
          cx.stop_propagation();
          this.toggleMute(cx);
        } else if (canAdjust && (e.key === "left" || e.key === "down")) {
          cx.stop_propagation();
          this.setVolume(this.currentVolume() - step, cx);
        } else if (canAdjust && (e.key === "right" || e.key === "up")) {
          cx.stop_propagation();
          this.setVolume(this.currentVolume() + step, cx);
        }
      })
      .child(div().text_size(16).font_semibold().child("Random sounds"))
      .child(div().text_color(t.muted).child("MP3s in ~/.config/herdr-sounds/{request,done}"))
      .child(volumeRow)
      .when(Boolean(this.feedback), el => el.child(div().text_size(12).text_color(t.muted).child(this.feedback)))
      .child(div().flex_1().min_h_0())
      .child(h_flex().flex_none().justify_end().gap(8).child(button("blocked", "Play request")).child(button("done", "Play completion")));
  }
}
