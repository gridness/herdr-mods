# Herdr Mods

Standalone interface mods for the Herdr desktop app.

## Language

### Agent Limits

**Provider**:
A supported coding agent CLI whose usage quotas can be tracked (initially Antigravity, Codex, and Claude Code).
_Avoid_: Agent, backend, source, adapter, CLI

**Model Group**:
A named set of models or quota pool within a **Provider** (such as Gemini Models, Claude and GPT models, or Codex) that shares one or more **Quota Buckets**.
_Avoid_: Model family, provider group, tier

**Quota Bucket**:
A single time-bounded allowance inside a **Model Group** (such as a 5-hour rolling window or a 7-day weekly window), defined by its remaining share and reset time.
_Avoid_: Limit, quota window, rate limit, allowance

**Usage Snapshot**:
A point-in-time reading of a **Provider**'s **Model Groups** and their **Quota Buckets**, together with when the reading was captured.
_Avoid_: Usage payload, cache entry, poll result

**Quota Health**:
The severity tier of a **Quota Bucket** based on its remaining share: Healthy (above the low threshold), Low (at or below the low threshold), or Critical (at or below the critical threshold, including exhausted).
_Avoid_: Status level, warning state, color state

### Tab Drag

**Tab Transfer**:
A live relocation of an existing tab — its terminals, agents, splits, mod panes, and custom name — from its current space to another existing or newly created space on the same machine without restarting processes.
_Avoid_: Tab migration, tab copy, tab move, reparenting

**Drop Target**:
A valid sidebar destination on the same machine during an active tab drag: an existing space row, a collapsed rail tile, or a new-space zone.
_Avoid_: Drop zone, hover target, landing slot

**Drag Protocol**:
The cross-mod contract between a tab bar and a Spaces sidebar that coordinates an active tab drag, its hovered **Drop Target**, and the resulting **Tab Transfer**.
_Avoid_: Drag bus, shared drag state, IPC contract
