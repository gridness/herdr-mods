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
