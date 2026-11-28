# Random sounds

Hear a random sound when an agent needs you or finishes a turn. Use the same sound folders as the [Herdr TUI plugin](https://github.com/gridness/herdr-random-sounds).

![Random sounds dialog with request and completion preview buttons](preview.png)

## What you see

The listener takes up no space in the layout. Open **Random sounds** from the command palette to try **Play request** and **Play completion**.

## How it behaves

- An agent entering `blocked` plays a random MP3 from `~/.config/herdr-sounds/request`. An agent entering `done` uses `~/.config/herdr-sounds/done`, including when you are looking at its terminal.
- Working, idle, and repeated reports of the same status in the same turn are silent. On startup the mod records the existing state of each terminal quietly.
- Missing or empty pools are silent. The test buttons tell you when a pool is empty. Add or remove clips without reloading Herdr.

## Built from

Copy `mods/random-sounds/` to `~/.config/herdr-app/mods/`. Create the two sound directories if needed and add MP3 files.

Run `herdr-app status` to find the active `layout`. If you use a built-in layout, duplicate it and switch to the copy. In `~/.config/herdr-app/layouts/<layout>.json`, add this listener to the root `floating` array. Create the array if needed. Repeat for each custom layout where you want agent alerts.

```json
{
  "id": "random-sounds",
  "content": { "mod": "random-sounds" },
  "edge": "bottom",
  "align": "end"
}
```

The listener uses `terminals()` for raw Herdr Core reports from terminals in the app, `fs/promises` to list the sound directory, and `playSound()` for local playback. The palette dialog only previews sounds. The mod reads the directories above and uses no network or external scripts.

## Watch out

- Install one listener per layout. Herdr starts it when that layout is active and stops it when you switch away or quit the app.
- Turn off Herdr's built-in sound alerts in **Settings → Alerts** to hear one sound per event. This mod leaves visual alerts in place.
- Use visible MP3 files. This build reads Herdr's live terminal snapshots, so it can miss status changes that start and finish between snapshots.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/random-sounds` passes.
- With the layout active, `herdr-app status` lists `random-sounds` under `floats`. If the preview buttons play but agent events are silent, check this first. The palette can preview clips even when the layout has no listener.
- The preview buttons use their respective pools. A new `blocked` or `done` status on a running agent rings once, and a layout reload leaves existing statuses quiet.
