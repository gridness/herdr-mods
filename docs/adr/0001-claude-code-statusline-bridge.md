# Use Claude Code's `statusLine` bridge instead of OAuth scraping

Claude Code does not provide a non-interactive CLI subcommand or local quota cache file for remaining rate limits. We integrate Claude Code in `agent-limits` via its documented `statusLine` JSON hook (shipping a capture script that writes `rate_limits` to a local snapshot file watched by the mod) instead of reading macOS Keychain credentials to call Anthropic's undocumented `/api/oauth/usage` endpoint.

## Consequences

- Zero macOS Keychain permission prompts, zero header spoofing, and no `429` throttling against Anthropic's usage metadata endpoint.
- Unlike Antigravity (`agy usage --json`) and Codex (`codex app-server`), Claude Code requires a one-time `statusLine` configuration in `~/.claude/settings.json` (or pointing `props.claudeSnapshotPath` at an existing statusline output) and only refreshes while Claude Code renders turns.
