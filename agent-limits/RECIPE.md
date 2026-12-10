# Agent limits

Track remaining usage quotas for installed coding agent CLIs right above the **Settings** button in Herdr's left sidebar. Auto-detects Antigravity (`agy`), Codex (`codex`), and Claude Code (`claude`), renders compact theme-colored progress bars inline, and opens a full breakdown overlay on click or from the Command Palette.

![Herdr sidebar showing the Agent limits block above Settings alongside the Agent limits detail overlay](preview.png)

## What you see

- **Expanded sidebar (`>= 160 px` wide, default `152 px` block height):** Sits directly above `sidebar-footer` on `t.chrome` with a `1 px` `t.border` top divider. A `26 px` header shows **Limits** on the left (with a `5 px` `t.working` dot if any provider is stale or errored) and a `refresh.svg` button on the right (animated 60 Hz or 120 Hz WebP ring while refreshing in the active window, falling back to `workspace-chrome/spinner.svg` when unfocused). Below it, each detected **Provider**'s **Model Groups** render as clickable rows with the `12 px` provider icon (`icons/antigravity.svg`, `icons/codex.svg`, `icons/claude.svg`), a short group label (`Gemini`, `Claude / GPT`, `Codex`, `Claude`, falling back to raw names), and `4 px` rounded progress bars with right-aligned percentages. Two-bucket groups place `5h` and `7d` side by side; single-bucket groups (such as Codex `prolite`'s weekly window) span the full row width. Rows scroll vertically if more than 3 appear.
- **Collapsed sidebar rail (`< 160 px` wide):** Stacks one `22 px` centered row per active **Provider** showing its `13 px` icon and its lowest remaining percentage, tinted by **Quota Health**, with a combined multi-provider hover tooltip.
- **Quota Health colors & percentages:** Healthy (`> 30%`) fills with `t.muted`, Low (`11–30%`) with `t.working`, and Critical (`<= 10%`) with `t.blocked`. Strictly positive sub-1% values clamp to `<1%` and values below `100%` that round up clamp to `99%`, so only exact `0` reads `0%` and only exact `1` reads `100%`.
- **Detail overlay (`420 × 520 px` popup on sidebar click, `440 × 520 px` dialog from Command Palette):** Includes a top preference bar to switch **View** (`Bars` / `Rings`) and **Sidebar** (`All` / `Primary` / `Compact`), followed by stacked `t.surface` cards per detected provider showing provider icon, name, optional plan badge (e.g. `prolite`), `Updated Xm ago`, per-provider refresh button, full model group names and descriptions, full-width `5 px` bars (or `22 px` circular progress rings in `Rings` view), live reset countdowns (`Resets in 2h 25m`, `Full — window starts on use` for untouched epoch-zero windows, `Resetting soon` past due), provider extras when present (e.g. Codex free reset credits), and a footer with polling cadence and **Refresh all**.
- **Optional compact Rings view, Primary-only, & Collapsible Compact mode:** Switching **View** to `Rings` replaces horizontal bars with single-line rows and `15 px` fillable circular progress rings aligned under `5h` / `7d` column headers (falling back to inline window labels if a **Model Group** has non-`5h`/`7d` windows or 3+ **Quota Buckets**), colored with `t.done`, `t.working`, and `t.blocked`, with full reset countdowns in row tooltips and circular rings in the collapsed sidebar rail. Switching **Sidebar** to `Primary` hides secondary **Model Groups** (such as `Claude / GPT` under Antigravity) in the sidebar while keeping every **Model Group** visible in the detail overlay. Switching **Sidebar** to `Compact` — or clicking the header chevron (`▾`) or running `agent-limits.toggle` / `agent-limits.collapse` / `agent-limits.expand` (plus `agent-limits.refresh` for manual refresh) — folds the block down to a `28 px` single-row strip (`▸ Limits` on the left to expand back to your prior `All`/`Primary` choice, compact provider indicators on the right showing each provider's lowest remaining quota across all groups, plus a `5 px` `t.working` warning dot when any provider is stale or errored). Toggled choices persist individually in `shared("agent-limits.prefs")` (without shadowing untouched layout `props`), preserve custom user `size` values (including `weight`) across collapse/expand, and resize standard vertical blocks via `layout.resize` (`28 px` for `Compact`, `96 px` for `Rings` + `Primary`, `118 px` for `Rings` + `All`, `152 px` for `Bars`). Layouts cloned from Herdr `0.1.19+` `main` (`sheet-side` `32 px` footer) should use this standard single-block `28 px` folded strip. Custom layouts using the legacy two-row `workspace-chrome` (`69 px`) footer can optionally add a paired `"dock": true` block beside `sidebar-footer`: when collapsed and wide enough, the main block hides completely (`0 px` above the footer) and the compact indicators + expand chevron (`⌃`) appear beside **Settings**; narrowing a `"sidebar"` block with `size.px` automatically falls back to the folded strip / narrow rail so the footer is never cramped. When configuring `"view": "rings"` directly in layout `props`, set `"size": { "px": 96 }` (or `118` with `"primaryOnly": false`); if left at the default `152 px`, the sidebar auto-adjusts once on startup without overriding custom heights.

## How it behaves

- **Auto-detection:** Detects which of `agy`, `codex`, and `claude` are installed via `knownAgents()` and `PATH` checks (plus an existing Claude snapshot file). Uninstalled providers stay hidden. Installed providers that are signed out or need setup (`status: "setup"`) are hidden from the sidebar (expanded, compact strip, collapsed rail, and footer dock) while still appearing with setup instructions inside the detail overlay — and appear in the sidebar automatically once configured or signed in. If every detected provider needs setup, the sidebar renders a clickable `Setup needed` (`Setup` in compact/dock) placeholder that opens the detail overlay.
- **Independent per-provider refresh & caching:** Each provider keeps its own persisted **Usage Snapshot**, in-flight guard, and stale/error state in `shared("agent-limits.state")` so a slow or failing provider never blocks healthy ones or wipes cached bars.
- **Visibility-aware polling:** Polls pollable providers (`agy`, `codex`) every 5 minutes while `window()?.visible` is true, pauses while hidden, and refreshes stale providers on return.
- **Agent-matched turn triggers:** Watches live `terminals()` snapshots. When an `antigravity` or `codex` terminal leaves `working` (or advances `turn` into `done`/`blocked`), schedules a `15 s` debounced refresh for that provider only, bounded by a `60 s` automatic cooldown.
- **Claude Code reactive bridge:** Watches the directory containing `~/.config/herdr-app/data/agent-limits/claude-limits.json` via `watchFolder()` and refreshes immediately whenever Claude Code's `statusLine` script writes an updated snapshot.
- **High-refresh loading & refresh spinners:** Every refresh and loading spinner (sidebar header, sidebar loading rows, detail card refresh buttons, detail loading row, and **Refresh all**) renders a native animated WebP ring (`36 × 36 px` lossless, `900 ms` per turn) at `60` fps by default (`54` frames) or `120` fps when `props.refreshHz` is `120` (`108` frames), selecting the white or black WebP variant with theme-derived `.opacity(...)` to match `t.muted` / `t.dim` over `t.chrome` / `t.surface`. When `window()?.active === false`, spinners fall back to Herdr's stock `workspace-chrome/spinner.svg` (`.spin(900)`). Detail overlays opened from the Command Palette inherit the sidebar block's `props` (including `refreshHz`) when present.
- **Smooth collapse/expand animation:** Clicking the header chevron, toggling via `agent-limits.toggle` / `collapse` / `expand`, or changing `Sidebar` / `View` in the detail overlay eases the vertical block height via `layout.resize` (`260 ms` expand, `220 ms` collapse, `200 ms` expanded height adjustment, paced at `60` or `120` Hz via `props.refreshHz`), rotates the chevron through 12 pre-rotated SVG frames (`0°` to `90°`), crossfades the folded badges and expanded header controls without overlap, clips and fades the body rows cleanly, and supports mid-flight reversal while preserving custom `expandedSize` values. Startup, hidden windows (`window()?.visible === false`), and `"animate": false` apply layout changes immediately.
- **Passive only:** Never sends Herdr `notify()` toasts.

## Built from

Copy `mods/agent-limits/` to `~/.config/herdr-app/mods/agent-limits/` (ensure `codex-limits.py` and `claude-statusline.sh` remain executable).

Duplicate a shipped layout (such as `main`) before editing. In `~/.config/herdr-app/layouts/<layout>.json`, insert this block inside `sidebar.children` directly between `sidebar-lists` and `sidebar-footer`:

```json
{
  "id": "agent-limits",
  "type": "block",
  "size": { "px": 152 },
  "content": { "mod": "agent-limits" }
}
```

Optional layout `props` overrides:

```json
{
  "mod": "agent-limits",
  "props": {
    "providers": ["agy", "codex", "claude"],
    "pollMinutes": 5,
    "lowThreshold": 30,
    "criticalThreshold": 10,
    "refreshHz": 60,
    "view": "bars",
    "primaryOnly": false,
    "collapsed": false,
    "animate": true,
    "agyPath": "agy",
    "codexPath": "codex",
    "claudePath": "claude",
    "claudeSnapshotPath": "~/.config/herdr-app/data/agent-limits/claude-limits.json"
  }
}
```

Optional paired footer dock (only for custom layouts using the legacy `workspace-chrome` `69 px` two-row footer — layouts cloned from Herdr `0.1.19+` `main` with `sheet-side`'s `32 px` footer should use the standard single-block `28 px` folded strip above): wrap `sidebar-footer` in a `row` with a hidden `"dock": true` sibling block (automatic fallback on sidebar narrowing requires a sidebar node with `"id": "sidebar"` and `"size": { "px": ... }`):

```json
{
  "id": "sidebar-bottom",
  "type": "row",
  "size": { "px": 69 },
  "resizable": false,
  "children": [
    { "id": "sidebar-footer", "type": "block", "size": { "weight": 1 }, "content": { "mod": "workspace-chrome", "props": { "footer": true } } },
    { "id": "agent-limits-dock", "type": "block", "size": { "px": 128 }, "hidden": true, "content": { "mod": "agent-limits", "props": { "dock": true } } }
  ]
}
```

### Mod commands (for `keys.json` or `herdr-app do`)

- `agent-limits.toggle` — toggle between expanded (`All`/`Primary`) and `Compact`.
- `agent-limits.collapse` — fold into `Compact` (or paired footer dock when wide enough).
- `agent-limits.expand` — expand back to the saved `All`/`Primary` mode.
- `agent-limits.refresh` — trigger a manual refresh of all detected providers.

### Provider data sources

- **Antigravity (`agy`):** Runs `exec("/usr/bin/env", ["AGY_CLI_DISABLE_AUTO_UPDATE=true", "agy", "usage", "--json"], { timeout: 45000 })` so background polls do not trigger CLI auto-updates, and parses `command.data.groups`.
- **Codex (`codex`):** Runs `exec("python3", ["~/.config/herdr-app/mods/agent-limits/codex-limits.py", "codex"], { timeout: 15000 })`, which performs an official `codex app-server --stdio` JSON-RPC `account/rateLimits/read` handshake and exits cleanly.
- **Claude Code (`claude`):** Uses Claude Code's documented `statusLine` JSON (`rate_limits.five_hour`, `rate_limits.seven_day`). Add this to `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "~/.config/herdr-app/mods/agent-limits/claude-statusline.sh"
  }
}
```

If you already run a custom Claude Code statusline script, append it as arguments (`~/.config/herdr-app/mods/agent-limits/claude-statusline.sh /path/to/your-statusline.sh`) and the bridge will capture `rate_limits` and forward `stdin` to your script unchanged. Or point `props.claudeSnapshotPath` at any JSON file written by your own statusline.

### Herdr APIs & files

- Uses `exec`, `knownAgents`, `readTextFile`, `watchFolder`, `terminals`, `layout`, `window`, `theme`, `props`, `run`, `shared`, `setShared`, `settings`, `nextCommand`, `openOverlay`, `closeOverlay`, `checking`, `appHome`, and `home` from `"herdr"`, plus `fs/promises` and `path`.
- Ships `mod.json` (with the `Agent limits` and `Toggle Agent limits sidebar` Command Palette entries), `main.js`, `providers.js`, `refresh.svg`, `chevron-down.svg`, `chevron-right.svg`, `chevron-up.svg`, `chevrons/chevron-01.svg`–`chevron-11.svg`, `rings/ring-00.svg`–`ring-50.svg`, `spinner-white-60.webp`, `spinner-white-120.webp`, `spinner-black-60.webp`, `spinner-black-120.webp`, `codex-limits.py`, and `claude-statusline.sh`. Uses Herdr's shipped `icons/antigravity.svg`, `icons/codex.svg`, `icons/claude.svg`, `mods/workspace-chrome/spinner.svg` (unfocused fallback), and `mods/workspace-chrome/x.svg`.

## Watch out

- `agy usage --json` boots Antigravity's language server briefly and typically takes ~3–15 seconds per call; cached snapshots in `shared.json` keep startup and reloads instant while refreshes run in the background.
- Codex's `codex-limits.py` helper requires `python3` and a `codex` CLI supporting `codex app-server --stdio` and `account/rateLimits/read`.
- Claude Code does not expose a non-interactive usage CLI command; it only updates after you configure `statusLine` (or `props.claudeSnapshotPath`) and run a Pro/Max Claude Code turn.
- A fixed sidebar `size.px` of `152` fits 3 model-group rows cleanly above `Settings`; if 4+ rows are active (for example with all three providers enabled), the block scrolls vertically unless you increase `size.px` in your layout JSON.
- Like `agent-spinner`, spinner playback depends on the display and Herdr's rendering performance: setting `"refreshHz": 120` runs slower on a 60 Hz display, and higher refresh rates can use more power while refreshing.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/agent-limits` passes with zero errors or warnings.
- `herdr-app status` reports `"errors": []` with the layout active.
- `herdr-app shot` confirms the **Limits** block renders cleanly right above **Settings** with aligned bars and percentages, and `herdr-app do mod.open --name agent-limits` displays every detected provider's full breakdown and reset countdowns.
