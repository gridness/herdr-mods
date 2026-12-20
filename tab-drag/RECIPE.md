# Tab drag

Drag tabs out of Herdr's tab bar and drop them onto another space in the Spaces sidebar — or onto `+` / empty sidebar space to create a new space — moving the entire live tab (terminals, coding agents, sub-agents, split panes, mod panes, and custom tab names) without restarting running processes.

![Dragging a live tab from the tab bar onto another space in the Spaces sidebar](preview.png)

## What you see

- **Tab bar (`role: "tabs"`, default):** Matches Herdr 0.1.19's shipped `sheet-tabs` bar (`35 px` tabs in a `46 px` strip, where the active tab joins the rounded terminal sheet with concave `foot-left`/`foot-right` curves and follows full-screen `program_background` colors, plus zoom icon, agent status indicators, close button on the active tab, `+` menu, responsive Files/Changes panel toggles, sidebar restore button when hidden, and window buttons where needed). While dragging a tab, its source tab dims to `opacity 0.45` with a `1 px` `t.accent` border, and an elevated floating ghost pill (`role: "ghost"`) follows the cursor with the tab's icon, title, status indicator, and a live `→ <target>` destination badge when hovering a valid **Drop Target**. Dragging horizontally inside the tab bar paints a `2 px` `t.accent` vertical insertion line on the target edge of the hovered tab.
- **Spaces sidebar (`role: "spaces"`):** Matches Herdr 0.1.20's shipped `sheet-side` Spaces sidebar by default (macOS **Search or run** row, `space_marks` color dots, colored letter badges, or `none`, worktree nesting, git branch/ahead/behind tail, machine headers with toggleable OS icons, right-click `sheet-side` space menu, right-click machine icon picker, and compact `< 160 px` rail). Pass `"style": "tree"` in `props` to draw rounded `spaces-tree` machine cards with vertical tree guide lines. Once a dragged tab leaves the tab bar:
  - The sidebar header switches from `Spaces` to `Move "<tab>"` in `t.accent` (falling back to `"Tab"` if unnamed).
  - Valid **Drop Targets** (other spaces on the same machine) highlight on hover with a `1 px` `t.accent` border and translucent `t.accent` fill (`#rrggbb24`).
  - Invalid spaces (the tab's current space and spaces on other machines) dim to `opacity 0.45`.
  - When the source space has 2 or more tabs, a `+ New space` **Drop Target** appears below the spaces list, and hovering the header `+`, a matching machine's `+`, an empty machine's `New space there`, or the bottom `+ New space` zone highlights only that hovered control.
  - In the collapsed sidebar rail (`< 160 px`), compact space tiles (numbered when `space_marks` is `none`) and the rail `+` / `+ New space` tiles highlight the same way.
- **Machine OS icons, local naming & sidebar footer (`role: "footer"`):** Shows monochrome theme-tinted OS icons (`macOS`, `Linux`, `Windows`, `BSD`) on machine headers when `options.os_icons` is enabled (defaults to on when undeclared), falling back to `monitor`/`server`, with `"This Mac"` on macOS (`"This computer"` elsewhere) and optically aligned header labels. Right-clicking any machine header, rail icon, or footer machine button opens an icon picker popup (`role: "icon-menu"`) to pick **Auto**, set a per-machine override, or toggle **Use OS icons** globally (persisted in `shared("tab-drag.icons")`, with read fallback to `shared("sheet-side-tree.icons")`). Remote OS probes cache to `localStorage["machines.os"]` and publish to `shared("tab-drag.os")` so the optional `role: "footer"` block and its machines switcher popup (`role: "machines-menu"`) stay live-synced.

## How it behaves

- **Clicks & intra-bar reorder:** Left-press tracks pointer motion across a `6 px` drag threshold. Releases below the threshold select the tab as usual; double-clicking renames it (`tab.rename`); right-clicking opens the tab menu; clicking `×` closes it without starting a drag. Dragging horizontally within the tab bar reorders tabs via `tab.move`.
- **Cross-space Tab Transfer:** Dragging past the tab bar bounds publishes the active drag through the **Drag Protocol** (`shared("tab-drag.active")`) and focuses a hidden handle so `Escape` cancels cleanly without leaking to the active terminal (restoring previous pane focus). If the pointer leaves the window and returns without the left button held, the drag cancels automatically.
- **Floating ghost preview (`role: "ghost"`):** When a drag crosses the `6 px` threshold, the tab bar opens a single `1 × 1 px` frameless `window` overlay anchored at `(0, 0)` whose unclipped `absolute()` pill tracks `on_window_mouse_move` natively (`local_position / zoom` offset by `+12 px, +14 px` from the pointer tip so hit-testing underneath is never blocked). The overlay closes on release, `Escape`, or drag cancellation, and self-dismisses if `shared("tab-drag.active")` clears.
- **Drop on an existing space:** Runs `transfer.py`, which updates the machine's `herdr-app` document in `herdr-core` via `hc connect` (`doc.get`/`doc.set` with up to 6 optimistic-concurrency conflict retries) and updates `herdr.space` and `herdr.tab` labels on every terminal pane inside `tab.root` via `terminal.label`. The moved tab lands at the end of the target space and receives focus (`space.select` + `tab.select`) as soon as Herdr syncs the updated document. Moving the last remaining tab out of a space deletes the emptied source space automatically without killing any processes.
- **Drop on `+` or empty sidebar area:** When the source space has 2+ tabs, dropping onto the header `+`, the matching machine `+`, or the `+ New space` drop zone immediately creates a new unnamed space on the same machine (`folder` = lead terminal's live `cwd`, falling back to the source space's `folder`), moves the tab into it, and focuses it. Disabled when the source space has only 1 tab.
- **Remote machines, OS probing & folded groups:** Works between spaces on the same local or remote machine (`on: machine`). Cross-machine drops are disallowed. Hovering a folded machine header that matches the dragged tab's machine starts a one-shot `400 ms` auto-unfold timer (cancelled on pointer leave, with no extra idle polling). When OS icons are on, local OS comes from `window().platform` and connected remote machines are probed once per session via `uname -s` (with a `cmd /c ver` fallback for Windows); turning OS icons off skips remote OS probes.
- **Failure handling:** If `herdr-core` is unreachable or a transfer fails, the layout stays unchanged and Herdr posts an error toast via `notify()`.

## Built from

Copy `mods/tab-drag/` to `~/.config/herdr-app/mods/tab-drag/` (keep `transfer.py` executable).

Duplicate a shipped layout (such as `main`) before editing. In `~/.config/herdr-app/layouts/<layout>.json`, point both the `tabs` block and the `spaces` block at `tab-drag`:

```json
{
  "id": "tabs",
  "type": "block",
  "size": { "px": 46 },
  "window_drag": true,
  "content": { "mod": "tab-drag" }
}
```

```json
{
  "id": "spaces",
  "type": "block",
  "size": { "weight": 1 },
  "min": 90,
  "content": { "mod": "tab-drag", "props": { "role": "spaces" } }
}
```

To draw `spaces-tree`-style rounded machine cards with vertical guide lines, add `"style": "tree"` to the `spaces` block `props`. For layouts that already have a search trigger in their header or use translucent glass sidebars, you can also pass `"search": false` (hides the macOS **Search or run** row) and `"cardBg"` (a theme token name or `#rrggbb[aa]` fill for tree cards, defaulting to `surface`):

```json
{
  "mod": "tab-drag",
  "props": {
    "role": "spaces",
    "style": "tree",
    "search": false,
    "cardBg": "#ffffff0d"
  }
}
```

To show matching OS icons and `"This Mac"` in the sidebar footer and machines menu, point `sidebar-footer` at `role: "footer"`:

```json
{
  "id": "sidebar-footer",
  "type": "block",
  "size": { "px": 32 },
  "content": { "mod": "tab-drag", "props": { "role": "footer" } }
}
```

To toggle machine OS icons from Settings > Look (or hide space marks with `space_marks: "none"`), add `os_icons` to the layout's root `options`:

```json
"os_icons": {
  "kind": "switch",
  "label": "Machine OS icons",
  "description": "Show each machine's operating system icon instead of monitor/server.",
  "default": true
}
```

Optional tab-bar `props` overrides:

```json
{
  "mod": "tab-drag",
  "props": {
    "hcPath": "~/.local/bin/hc",
    "modName": "tab-drag"
  }
}
```

### Drag Protocol for custom Spaces sidebars

If your layout uses a custom Spaces sidebar mod (such as `spaces-tree`), keep your sidebar and adopt the **Drag Protocol** over Herdr's `shared()` state — `tab-drag`'s tab bar owns the drag lifecycle and executes every **Tab Transfer**:

- Read `shared("tab-drag.active")`:
  `{ id, tabId, spaceId, machine, label, tabCount, leadCwd, outsideBar } | null`
- Write `setShared("tab-drag.target", target)` when the cursor enters a valid **Drop Target** (hit-test via `on_window_mouse_move` using `local_position`/`bounds`, because GPUI suppresses `on_hover`/`on_mouse_move` across blocks while dragging):
  - Existing same-machine space (`space.id !== drag.spaceId && (space.machine ?? null) === (drag.machine ?? null)`):
    `{ dragId: drag.id, kind: "space", spaceId: space.id }`
  - New space (`drag.tabCount > 1` and matching machine):
    `{ dragId: drag.id, kind: "new-space", machine: drag.machine ?? null }`
- Clear `setShared("tab-drag.target", null)` when leaving valid targets or leaving the sidebar block.

### Files & Herdr APIs

- Ships `mod.json`, `main.js` (role router), `tabs.js` (adapted from Herdr App `sheet-tabs`), `spaces.js` (adapted from Herdr App 0.1.20 `sheet-side` Spaces with optional `style: "tree"` cards and OS icons), `footer.js` (sidebar footer and machines switcher popup), `sidebar.js` (adapted from `sheet-tabs`/`sheet-side` sidebar helpers), `ghost.js` (cursor-following drag preview pill), `icon-menu.js` (right-click machine icon picker popup), `os.js` (OS parsing, local label, probing, caching, shared sync, overrides, and `os_icons` reconciliation), `hover.js` (pure **Drop Target** and slot hover helpers), `protocol.js` (**Drag Protocol** + transfer runner), `icons/{macos,linux,windows,bsd}.svg` (`NOTICE` lists attributions), and `transfer.py` (zero-dependency Python 3 JSON-RPC client for `hc connect`).
- Uses `spaces`, `machines`, `panes`, `focused`, `keys`, `run`, `openOverlay`, `closeOverlay`, `exec`, `hc`, `notify`, `theme`, `shared`, `setShared`, `watchFolder`, `window`, `layout`, `layoutOptions`, `settings`, `props`, `appHome`, and `checking` from `"herdr"`, plus `Button`, `Scrollbar`, `ScrollHandle`, `on_window_mouse_move`, `on_window_mouse_up`, `on_mouse_move`, and `on_key_down` from `gpui-kit` / `gpui-base`.
- Uses Herdr's shipped assets under `mods/sheet-tabs/`, `mods/workspace-chrome/`, `mods/pane/`, `mods/files/`, `mods/changes/`, `mods/tabs/`, and `frame/welcome/herdr.png`, and opens the shipped `sheet-side` space context menu.

## Watch out

- Requires `python3` and `herdr-core` (`hc`) supporting `hc connect` (`doc.get`, `doc.set`, `terminal.label`).
- Relies on Herdr's `herdr-app` core document schema (see [ADR 0002](../docs/adr/0002-core-doc-tab-transfer.md)).
- Live processes cannot move across different machines; spaces on other machines dim and ignore drops.
- The floating drag ghost relies on Herdr not clipping `absolute()` children outside a `1 × 1 px` `frame: "none"` `window` overlay and offsets the pill (`+12, +14 px`) away from the cursor tip so sidebar hover detection stays unobstructed.
- Detaching into a new space (`+ New space`) is disabled when the source space has only 1 tab; moving a lone tab is only allowed into another existing space (which removes the emptied source space).

## Done when

- `herdr-app check ~/.config/herdr-app/mods/tab-drag` passes with zero errors or warnings.
- `node --test tab-drag/tests/` passes.
- `herdr-app status` reports `"errors": []` with the layout active.
- Dragging a tab inside the tab bar reorders it without breaking single-click selection, double-click rename, or close buttons.
- Dragging a multi-pane or agent tab onto another space on the same machine moves the entire live tab to the end of the target space and focuses it without restarting processes, updating `herdr.space` labels in `herdr-core`.
- Dragging a tab from a multi-tab space onto `+` or the empty area below the spaces list creates a new unnamed space on the same machine with that live tab focused.
- Moving the last tab out of a space into another space deletes the emptied source space automatically.
- Pressing `Escape` or releasing outside any valid **Drop Target** cancels the drag and restores focus without side effects.
