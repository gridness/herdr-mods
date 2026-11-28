# Agent spinner

The Agents sidebar shows the working ring with up to 60 animation frames per second in the active window. It also has a 120 Hz option for high-refresh displays.

![Herdr Agents sidebar showing two working agents and their amber rings](preview.png)

## What you see

Working agents show a 12 px amber ring beside their elapsed time. Agents waiting for input show the usual attention indicator, finished agents show a dot, and idle agents show a small outline. Rows and text use the layout's colors.

## How it behaves

At the matching refresh rate, the ring takes about 900 ms to make a turn. When the window loses focus, it uses Herdr's stock spinner. Click a row to focus its agent, or use the sort button to switch between the standard groupings.

## Built from

Copy `mods/agent-spinner/` to `~/.config/herdr-app/mods/`. In your custom layout, change the sidebar block's `content.mod` from `agents` to `agent-spinner`. Duplicate a built-in layout before editing it.

The mod is based on the [Herdr App 0.1.18 Agents sidebar](https://github.com/herdrdev/herdr-app/blob/v0.1.18/defaults/mods/agents/main.js). It uses two animated WebP rings with Herdr's native image renderer. For a 120 Hz display, set the sidebar block's content to `{ "mod": "agent-spinner", "props": { "refreshHz": 120 } }`. The sort popup opens from the same mod.

## Watch out

- Playback depends on the display and Herdr's rendering performance. The 120 Hz option runs slower on a 60 Hz screen. Higher refresh rates can use more power.
- Switch the layout block back to `agents` to restore the shipped sidebar.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/agent-spinner` passes.
- Working agents show the ring turning at about 900 ms per turn in the active window at the matching refresh rate. Other status marks, agent focus, and the sort menu work as before.
