import { exists, mkdir } from "fs/promises";
import { dirname } from "path";
import { appHome, exec, home, knownAgents, readTextFile } from "herdr";

export const PROVIDER_ORDER = ["agy", "codex", "claude"];

const GROUP_SHORT_NAMES = {
  "Gemini Models": "Gemini",
  "Claude and GPT models": "Claude / GPT",
  "Claude Code": "Claude",
  "Codex": "Codex",
};

function expandHome(filePath) {
  if (typeof filePath !== "string") return "";
  if (filePath === "~") return home();
  if (filePath.startsWith("~/")) return `${home()}/${filePath.slice(2)}`;
  return filePath;
}

function cleanExecutable(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return null;
  return expandHome(trimmed);
}

export function resolveConfig(rawProps) {
  const p = rawProps && typeof rawProps === "object" ? rawProps : {};
  const providers = Array.isArray(p.providers)
    ? p.providers.filter((id) => PROVIDER_ORDER.includes(id))
    : null;
  const pollMinutes = Number.isFinite(Number(p.pollMinutes))
    ? Math.max(1, Number(p.pollMinutes))
    : 5;
  const lowThreshold = Number.isFinite(Number(p.lowThreshold))
    ? Math.max(1, Math.min(99, Number(p.lowThreshold)))
    : 30;
  const criticalThreshold = Number.isFinite(Number(p.criticalThreshold))
    ? Math.max(0, Math.min(lowThreshold, Number(p.criticalThreshold)))
    : 10;
  const refreshHz = Number(p.refreshHz) === 120 ? 120 : 60;
  const view = p.view === "rings" ? "rings" : "bars";
  const primaryOnly = p.primaryOnly === true;
  const collapsed = p.collapsed === true;
  const animate = p.animate !== false;

  const defaultClaudeSnapshot = `${appHome()}/data/agent-limits/claude-limits.json`;
  const rawClaudePath = typeof p.claudeSnapshotPath === "string" && p.claudeSnapshotPath.trim()
    ? expandHome(p.claudeSnapshotPath.trim())
    : defaultClaudeSnapshot;

  return {
    providers,
    pollMinutes,
    pollMs: pollMinutes * 60 * 1000,
    lowThreshold,
    criticalThreshold,
    refreshHz,
    view,
    primaryOnly,
    collapsed,
    animate,
    agyPath: cleanExecutable(p.agyPath),
    codexPath: cleanExecutable(p.codexPath),
    claudePath: cleanExecutable(p.claudePath),
    claudeSnapshotPath: rawClaudePath,
    usingDefaultClaudeSnapshot: rawClaudePath === defaultClaudeSnapshot,
  };
}

export function clampFraction(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1, n));
}

export function formatPercent(fraction) {
  const f = clampFraction(fraction);
  if (f === null) return "–";
  if (f <= 0) return "0%";
  if (f >= 1) return "100%";
  if (f < 0.01) return "<1%";
  const rounded = Math.round(f * 100);
  if (rounded >= 100) return "99%";
  return `${rounded}%`;
}

export function barWidthPercent(fraction) {
  const f = clampFraction(fraction);
  if (f === null || f <= 0) return 0;
  if (f >= 1) return 100;
  return Math.max(2, Math.min(99, Math.round(f * 100)));
}

export function ringStep(fraction) {
  const f = clampFraction(fraction);
  if (f === null || f <= 0) return "00";
  if (f >= 1) return "50";
  const step = Math.max(1, Math.min(49, Math.round(f * 50)));
  return String(step).padStart(2, "0");
}

export function selectSidebarGroups(providerId, snapshot, primaryOnly) {
  const groups = snapshot?.groups ?? [];
  if (!primaryOnly || groups.length <= 1) return groups;
  const matcher = PROVIDERS[providerId]?.isPrimaryGroup;
  const primary = matcher ? groups.find((g) => matcher(g)) : null;
  return [primary ?? groups[0]];
}

export function quotaHealth(fraction, config) {
  const f = clampFraction(fraction);
  if (f === null) return "healthy";
  const pct = f * 100;
  if (pct <= config.criticalThreshold) return "critical";
  if (pct <= config.lowThreshold) return "low";
  return "healthy";
}

export function healthColor(health, t, view = "bars") {
  if (health === "critical") return t.blocked;
  if (health === "low") return t.working;
  return view === "rings" ? (t.done || t.accent || t.muted) : t.muted;
}

export function worstFraction(groupsOrSnapshot) {
  const groups = Array.isArray(groupsOrSnapshot) ? groupsOrSnapshot : (groupsOrSnapshot?.groups ?? []);
  let min = null;
  for (const group of groups) {
    for (const bucket of group.buckets ?? []) {
      const f = clampFraction(bucket.remaining);
      if (f === null) continue;
      if (min === null || f < min) min = f;
    }
  }
  return min;
}

export function formatReset(resetsAtMs, now, remaining) {
  if (typeof resetsAtMs !== "number" || !Number.isFinite(resetsAtMs) || resetsAtMs <= 0) {
    return remaining !== null && remaining >= 1
      ? "Full — window starts on use"
      : "Reset time unavailable";
  }
  const diff = resetsAtMs - now;
  if (diff <= 0) return "Resetting soon";
  const totalMins = Math.ceil(diff / 60000);
  if (totalMins < 60) return `Resets in ${totalMins}m`;
  if (totalMins < 1440) {
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return m ? `Resets in ${h}h ${m}m` : `Resets in ${h}h`;
  }
  const d = Math.floor(totalMins / 1440);
  const h = Math.floor((totalMins % 1440) / 60);
  return h ? `Resets in ${d}d ${h}h` : `Resets in ${d}d`;
}

export function formatAge(updatedAtMs, now) {
  if (typeof updatedAtMs !== "number" || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return "";
  }
  const sec = Math.max(0, Math.floor((now - updatedAtMs) / 1000));
  if (sec < 45) return "Updated just now";
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `Updated ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  return `Updated ${Math.floor(hours / 24)}d ago`;
}

function shortGroupName(name) {
  if (!name) return "Quota";
  if (GROUP_SHORT_NAMES[name]) return GROUP_SHORT_NAMES[name];
  return name.replace(/\s+models?$/i, "").trim() || name;
}

function formatWindowMinutes(mins) {
  const m = Number(mins);
  if (!Number.isFinite(m) || m <= 0) return "limit";
  if (m === 300) return "5h";
  if (m === 10080) return "7d";
  if (m >= 1440 && m % 1440 === 0) return `${m / 1440}d`;
  if (m >= 60 && m % 60 === 0) return `${m / 60}h`;
  return `${m}m`;
}

function fullWindowLabel(shortLabel) {
  if (shortLabel === "5h") return "5-hour limit";
  if (shortLabel === "7d") return "Weekly limit";
  return `${shortLabel} limit`;
}

function parseTimestampMs(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw <= 0) return null;
    // Heuristic: < 1e11 is Unix seconds, otherwise milliseconds.
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
  }
  return null;
}

function extractJsonObject(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) throw new Error("Empty response.");
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (line.startsWith("{") && line.endsWith("}")) {
        try { return JSON.parse(line); } catch { /* continue */ }
      }
    }
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first >= 0 && last > first) {
      return JSON.parse(trimmed.slice(first, last + 1));
    }
    throw new Error("Could not parse JSON output.");
  }
}

function prettifyLimitId(limitId) {
  if (!limitId || limitId === "codex") return "Codex";
  return limitId
    .replace(/^codex[_-]?/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || "Codex";
}

function looksLikeAuthError(text) {
  return /\b(sign\s*in|log\s*in|logged\s*out|unauthenticated|unauthorized|not\s+authenticated|auth\w*\s+required|no\s+credentials|login\s+required)\b/i.test(text ?? "");
}

function firstErrorLine(text, fallback) {
  const lines = (text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const meaningful = lines.find((l) => !/^WARNING:/i.test(l) && !/^[IWE]\d{4}\s/.test(l)) ?? lines[0];
  if (!meaningful) return fallback;
  return meaningful.length > 180 ? `${meaningful.slice(0, 177)}...` : meaningful;
}

async function commandExists(bin, explicitPath) {
  if (explicitPath) {
    if (explicitPath.includes("/")) {
      return exists(explicitPath).catch(() => false);
    }
  }
  const target = explicitPath || bin;
  try {
    const res = await exec("/bin/sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "_", target], { timeout: 4000 });
    if (res.code === 0) return true;
  } catch {
    // Fall through to common install locations.
  }
  if (!target.includes("/")) {
    const candidates = [
      `${home()}/.local/bin/${target}`,
      `/opt/homebrew/bin/${target}`,
      `/usr/local/bin/${target}`,
    ];
    for (const candidate of candidates) {
      if (await exists(candidate).catch(() => false)) return true;
    }
  }
  return false;
}

function parseAgyOutput(stdout) {
  const payload = extractJsonObject(stdout);
  const rawGroups = payload?.command?.data?.groups;
  if (!Array.isArray(rawGroups) || !rawGroups.length) {
    const errText = payload?.error || payload?.response || "Antigravity returned no quota groups.";
    throw new Error(typeof errText === "string" ? errText : "Antigravity returned no quota groups.");
  }

  const windowOrder = { "5h": 300, weekly: 10080 };
  const groups = rawGroups.map((group, idx) => {
    const buckets = (Array.isArray(group.buckets) ? group.buckets : [])
      .map((b, bIdx) => {
        const remaining = clampFraction(b.remaining_fraction);
        if (remaining === null) return null;
        const label = b.window === "5h" ? "5h" : b.window === "weekly" ? "7d" : (b.window || b.name || `b${bIdx}`);
        return {
          id: b.id || `${idx}-${bIdx}`,
          label,
          fullLabel: b.name || fullWindowLabel(label),
          remaining,
          resetsAt: parseTimestampMs(b.reset_time),
          sortMins: windowOrder[b.window] ?? 99999,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.sortMins - b.sortMins)
      .map(({ sortMins: _s, ...rest }) => rest);

    return {
      id: `agy-${idx}-${(group.name || "group").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      name: group.name || "Antigravity",
      shortName: shortGroupName(group.name || "Antigravity"),
      description: typeof group.description === "string" && group.description.trim() ? group.description.trim() : null,
      buckets,
    };
  }).filter((g) => g.buckets.length > 0);

  if (!groups.length) {
    throw new Error("Antigravity returned no readable quota buckets.");
  }

  return {
    provider: "agy",
    updatedAt: Date.now(),
    plan: null,
    extras: [],
    groups,
  };
}

function parseCodexOutput(stdout) {
  const result = extractJsonObject(stdout);
  const byId = result?.rateLimitsByLimitId && typeof result.rateLimitsByLimitId === "object"
    ? Object.entries(result.rateLimitsByLimitId)
    : [];

  const entries = byId.length
    ? byId
    : (result?.rateLimits ? [[result.rateLimits.limitId || "codex", result.rateLimits]] : []);

  entries.sort(([a], [b]) => (a === "codex" ? -1 : b === "codex" ? 1 : a.localeCompare(b)));

  const seen = new Set();
  const groups = [];
  let plan = result?.rateLimits?.planType ?? null;
  let creditsExtra = null;

  for (const [key, snap] of entries) {
    if (!snap || typeof snap !== "object") continue;
    const limitId = snap.limitId || key || "codex";
    if (seen.has(limitId)) continue;
    seen.add(limitId);

    if (!plan && snap.planType) plan = snap.planType;
    if (!creditsExtra && snap.credits) {
      if (snap.credits.unlimited) {
        creditsExtra = "Unlimited credits";
      } else if (snap.credits.hasCredits && snap.credits.balance && Number(snap.credits.balance) > 0) {
        creditsExtra = `Extra credits: $${snap.credits.balance}`;
      }
    }

    const rawWindows = [snap.primary, snap.secondary].filter((w) => w && typeof w === "object");
    const buckets = rawWindows
      .map((w, idx) => {
        const used = Number(w.usedPercent);
        if (!Number.isFinite(used)) return null;
        const remaining = clampFraction(1 - used / 100);
        const mins = Number(w.windowDurationMins) || (idx === 0 ? 300 : 10080);
        const label = formatWindowMinutes(mins);
        return {
          id: `${limitId}-${label}-${idx}`,
          label,
          fullLabel: fullWindowLabel(label),
          remaining,
          resetsAt: parseTimestampMs(w.resetsAt),
          sortMins: mins,
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.sortMins - b.sortMins)
      .map(({ sortMins: _s, ...rest }) => rest);

    if (!buckets.length) continue;
    const displayName = snap.limitName || prettifyLimitId(limitId);
    groups.push({
      id: `codex-${limitId}`,
      name: displayName,
      shortName: limitId === "codex" ? "Codex" : shortGroupName(displayName),
      description: snap.normalModelSlug ? `Applies to ${snap.normalModelSlug}` : null,
      buckets,
    });
  }

  if (!groups.length) {
    throw new Error("Codex returned no active rate-limit buckets.");
  }

  const extras = [];
  const resetCredits = Number(result?.rateLimitResetCredits?.availableCount ?? 0);
  if (Number.isFinite(resetCredits) && resetCredits > 0) {
    extras.push(`${resetCredits} free reset ${resetCredits === 1 ? "credit" : "credits"} available`);
  }
  if (creditsExtra) extras.push(creditsExtra);

  return {
    provider: "codex",
    updatedAt: Date.now(),
    plan: typeof plan === "string" && plan.trim() ? plan.trim() : null,
    extras,
    groups,
  };
}

function parseClaudeSnapshot(text) {
  const raw = JSON.parse(text);
  const rl = raw?.rate_limits && typeof raw.rate_limits === "object" ? raw.rate_limits : raw;
  const specs = [
    { key: "five_hour", label: "5h", fullLabel: "5-hour limit", sortMins: 300 },
    { key: "seven_day", label: "7d", fullLabel: "Weekly limit", sortMins: 10080 },
  ];

  const buckets = [];
  for (const spec of specs) {
    const w = rl?.[spec.key];
    if (!w || typeof w !== "object") continue;
    const used = w.used_percentage ?? w.utilization;
    if (!Number.isFinite(Number(used))) continue;
    const remaining = clampFraction(1 - Number(used) / 100);
    buckets.push({
      id: `claude-${spec.key}`,
      label: spec.label,
      fullLabel: spec.fullLabel,
      remaining,
      resetsAt: parseTimestampMs(w.resets_at),
    });
  }

  if (!buckets.length) return null;

  const updatedAt = parseTimestampMs(raw?.updated_at) ?? Date.now();
  const model = typeof raw?.model === "string"
    ? raw.model
    : (typeof raw?.model?.display_name === "string" ? raw.model.display_name : null);

  return {
    provider: "claude",
    updatedAt,
    plan: null,
    extras: [],
    groups: [
      {
        id: "claude-main",
        name: "Claude Code",
        shortName: "Claude",
        description: model ? `Last active model: ${model}` : null,
        buckets,
      },
    ],
  };
}

export const PROVIDERS = {
  agy: {
    id: "agy",
    name: "Antigravity",
    shortName: "Antigravity",
    icon: "icons/antigravity.svg",
    pollable: true,
    isPrimaryGroup(group) {
      return /gemini/i.test(group.shortName || group.name || "");
    },
    matchTerminal(t) {
      return t.app === "antigravity" || t.program?.key === "antigravity" || t.program?.key === "agy";
    },
    async detect(config, known) {
      if (config.agyPath) return commandExists("agy", config.agyPath);
      const hit = known.find((a) => a.key === "antigravity" || a.key === "agy" || a.run?.[0] === "agy");
      if (hit?.installed) return true;
      return commandExists("agy", null);
    },
    async fetch(config) {
      const cmd = config.agyPath || "agy";
      const res = await exec("/usr/bin/env", ["AGY_CLI_DISABLE_AUTO_UPDATE=true", cmd, "usage", "--json"], { timeout: 45000 });
      if (res.code !== 0) {
        const combined = `${res.stderr}\n${res.stdout}`;
        if (looksLikeAuthError(combined)) {
          return {
            status: "setup",
            message: "Sign in to Antigravity",
            detail: "Run `agy` in a terminal and complete sign-in to read account limits.",
          };
        }
        throw new Error(firstErrorLine(combined, `agy usage exited with code ${res.code}.`));
      }
      return { status: "ok", snapshot: parseAgyOutput(res.stdout) };
    },
  },

  codex: {
    id: "codex",
    name: "Codex",
    shortName: "Codex",
    icon: "icons/codex.svg",
    pollable: true,
    isPrimaryGroup(group) {
      return group.id === "codex-codex" || /^codex$/i.test(group.shortName || "");
    },
    matchTerminal(t) {
      return t.app === "codex" || t.program?.key === "codex";
    },
    async detect(config, known) {
      if (config.codexPath) return commandExists("codex", config.codexPath);
      const hit = known.find((a) => a.key === "codex" || a.run?.[0] === "codex");
      if (hit?.installed) return true;
      return commandExists("codex", null);
    },
    async fetch(config) {
      const helper = `${appHome()}/mods/agent-limits/codex-limits.py`;
      const cmd = config.codexPath || "codex";
      const res = await exec("python3", [helper, cmd], { timeout: 15000 });
      if (res.code !== 0) {
        const combined = `${res.stderr}\n${res.stdout}`;
        if (looksLikeAuthError(combined)) {
          return {
            status: "setup",
            message: "Sign in to Codex",
            detail: "Run `codex login` in a terminal to read account rate limits.",
          };
        }
        throw new Error(firstErrorLine(combined, `Codex rate-limit helper exited with code ${res.code}.`));
      }
      return { status: "ok", snapshot: parseCodexOutput(res.stdout) };
    },
  },

  claude: {
    id: "claude",
    name: "Claude Code",
    shortName: "Claude",
    icon: "icons/claude.svg",
    pollable: false,
    matchTerminal(t) {
      return t.app === "claude-code" || t.app === "claude" || t.program?.key === "claude";
    },
    async detect(config, known) {
      const hasFile = (await readTextFile(config.claudeSnapshotPath).catch(() => null)) !== null;
      if (hasFile) return true;
      if (config.claudePath) return commandExists("claude", config.claudePath);
      const hit = known.find((a) => a.key === "claude" || a.run?.[0] === "claude");
      if (hit?.installed) return true;
      return commandExists("claude", null);
    },
    async ensureWatchDir(config) {
      if (!config.usingDefaultClaudeSnapshot) return;
      await mkdir(dirname(config.claudeSnapshotPath), { recursive: true }).catch(() => {});
    },
    async fetch(config) {
      const text = await readTextFile(config.claudeSnapshotPath).catch(() => null);
      if (text === null || !text.trim()) {
        return {
          status: "setup",
          message: "Setup needed",
          detail:
            'Add `"statusLine": { "type": "command", "command": "~/.config/herdr-app/mods/agent-limits/claude-statusline.sh" }` to `~/.claude/settings.json` and send one message in Claude Code.',
        };
      }
      let snapshot;
      try {
        snapshot = parseClaudeSnapshot(text);
      } catch (err) {
        throw new Error(`Invalid Claude snapshot JSON: ${err.message}`);
      }
      if (!snapshot) {
        return {
          status: "setup",
          message: "Waiting for rate limits",
          detail: "Snapshot file was found, but contains no `rate_limits` fields yet. Send a message in a Pro/Max Claude Code session.",
        };
      }
      return { status: "ok", snapshot };
    },
  },
};

export async function detectProviders(config) {
  const candidates = config.providers ?? PROVIDER_ORDER;
  const known = await knownAgents().catch(() => []);
  const checks = await Promise.all(
    candidates.map(async (id) => {
      const provider = PROVIDERS[id];
      if (!provider) return null;
      const present = await provider.detect(config, known).catch(() => false);
      return present ? id : null;
    }),
  );
  return checks.filter(Boolean);
}
