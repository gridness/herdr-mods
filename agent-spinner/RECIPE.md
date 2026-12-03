# Agent spinner

The Agents sidebar shows the working ring with up to 60 animation frames per second in the active window. It also has a 120 Hz option for high-refresh displays.

![Herdr Agents sidebar showing two working agents and their amber rings](preview.png)

## What you see

Working agents show a 12 px amber ring beside their elapsed time. Agents waiting for input show the usual attention indicator, finished agents show a dot, and idle agents show a small outline. The Agents heading displays the live agent count (and how many need you when grouped by space), matching Herdr 0.1.19's `sheet-side` Agents sidebar. Rows and text use the layout's colors.

## How it behaves

At the matching refresh rate, the ring takes about 900 ms to make a turn. All visible working rings in the sidebar spin in sync; when a new working spinner appears, active rings realign together on the same frame. When the window loses focus, it uses Herdr's stock spinner. Click a row to focus its agent, use the sort button to switch between Priority and Grouped by space, fold Idle or per-agent helpers (following the `helpers` layout option), and expand from the rail respecting the `sidebar_button` layout option.

## Built from

Copy `mods/agent-spinner/` to `~/.config/herdr-app/mods/`. In your custom layout (duplicated from a built-in layout such as `main`), replace the `agents` block's `content` (`{ "mod": "sheet-side", "props": { "part": "agents" } }` or `{ "mod": "agents" }`) with `{ "mod": "agent-spinner" }`.

The mod is based on Herdr App 0.1.19's `sheet-side` Agents sidebar (`defaults/mods/sheet-side/agents.js` and `main.js`). It uses two animated WebP rings with Herdr's native image renderer. For a 120 Hz display, set the sidebar block's content to `{ "mod": "agent-spinner", "props": { "refreshHz": 120 } }`. The sort popup opens from the same mod.

## Watch out

- Playback depends on the display and Herdr's rendering performance. The 120 Hz option runs slower on a 60 Hz screen. Higher refresh rates can use more power.
- Switch the layout block back to `{ "mod": "sheet-side", "props": { "part": "agents" } }` to restore the shipped sidebar.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/agent-spinner` passes.
- Working agents show the ring turning at about 900 ms per turn in the active window at the matching refresh rate. Other status marks, agent focus, and the sort menu work as before.
