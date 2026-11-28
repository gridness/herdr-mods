import { readdir } from "fs/promises";
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, home, playSound, props, terminals, theme } from "herdr";

const pools = new Map([["blocked", "request"], ["done", "done"]]);

async function playRandom(status) {
  const pool = `${home()}/.config/herdr-sounds/${pools.get(status)}`;
  const entries = await readdir(pool, { withFileTypes: true }).catch(() => []);
  // ASVS 5.3.2: take only visible MP3 basenames from the local pool.
  const files = entries.filter(entry =>
    !entry.isDirectory() && /^[^./\\"][^/\\"]*\.mp3$/i.test(entry.name));
  if (!files.length) return false;

  const file = files[Math.floor(Math.random() * files.length)];
  playSound(`${pool}/${file.name}`);
  return true;
}

export default class RandomSounds extends View {
  init() {
    this.previous = null;
    this.feedback = "";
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
    if (alerts.length) {
      cx.spawn(async () => { await Promise.all(alerts.map(playRandom)); });
    }
  }

  preview(status, cx) {
    cx.spawn(async (cx) => {
      this.feedback = await playRandom(status) ? "" : `Add an MP3 to the ${pools.get(status)} folder.`;
      cx.notify();
    });
  }

  render(cx) {
    if (!props()?.overlay && !checking()) {
      this.watch(cx);
      return div();
    }

    const t = theme();
    const button = (status, label) => h_flex().id(`play-${status}`)
      .h(32).px(12).items_center().rounded(6).border_1().border_color(t.border)
      .bg(t.surface).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click((_event, cx) => this.preview(status, cx)).child(label);

    return v_flex().id("random-sounds").size_full().p(18).gap(8).text_size(13).text_color(t.foreground)
      .child(div().text_size(16).font_semibold().child("Random sounds"))
      .child(div().text_color(t.muted).child("MP3s in ~/.config/herdr-sounds/{request,done}"))
      .when(Boolean(this.feedback), el => el.child(div().text_color(t.muted).child(this.feedback)))
      .child(div().flex_1().min_h_0())
      .child(h_flex().flex_none().justify_end().gap(8).child(button("blocked", "Play request")).child(button("done", "Play completion")));
  }
}
