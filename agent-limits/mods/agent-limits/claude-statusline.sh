#!/bin/sh
# Claude Code official statusLine bridge for the Herdr agent-limits mod.
# Saves incoming rate_limits JSON atomically for Herdr, then optionally forwards
# stdin to an existing statusLine command passed as arguments.
set -eu

PAYLOAD="$(cat)"
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
OUT_DIR="${APP_HOME}/data/agent-limits"
OUT_FILE="${HERDR_CLAUDE_LIMITS_FILE:-$OUT_DIR/claude-limits.json}"

mkdir -p "$(dirname "$OUT_FILE")"

if command -v python3 >/dev/null 2>&1; then
  printf '%s' "$PAYLOAD" | python3 -c '
import json, os, sys, time

out_path = sys.argv[1]
raw = sys.stdin.read().strip()
if not raw:
    sys.exit(0)
data = json.loads(raw)
rate_limits = data.get("rate_limits")
if not isinstance(rate_limits, dict):
    sys.exit(0)

model = data.get("model")
snapshot = {
    "updated_at": int(time.time() * 1000),
    "model": model.get("display_name") if isinstance(model, dict) else model,
    "rate_limits": rate_limits,
}
tmp_path = f"{out_path}.tmp.{os.getpid()}"
with open(tmp_path, "w", encoding="utf-8") as fh:
    json.dump(snapshot, fh)
os.replace(tmp_path, out_path)
' "$OUT_FILE" >/dev/null 2>&1 || true
fi

if [ "$#" -gt 0 ]; then
  printf '%s' "$PAYLOAD" | "$@"
  exit $?
fi

# Minimal fallback status line when used standalone.
if command -v python3 >/dev/null 2>&1; then
  printf '%s' "$PAYLOAD" | python3 -c '
import json, sys
try:
    d = json.loads(sys.stdin.read() or "{}")
except Exception:
    sys.exit(0)
parts = []
m = d.get("model")
if isinstance(m, dict) and m.get("display_name"):
    parts.append(m["display_name"])
elif isinstance(m, str) and m:
    parts.append(m)
rl = d.get("rate_limits") or {}
for key, label in (("five_hour", "5h"), ("seven_day", "7d")):
    w = rl.get(key)
    if isinstance(w, dict) and isinstance(w.get("used_percentage"), (int, float)):
        rem = max(0, min(100, round(100 - float(w["used_percentage"]))))
        parts.append(f"{label} {rem}%")
if parts:
    print(" · ".join(parts))
' 2>/dev/null || true
fi
