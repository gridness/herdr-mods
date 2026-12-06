// Machine OS detection, per-machine icon overrides, and icon path resolution for tab-drag.
// Pure helpers (no herdr/gpui imports) so they can be tested directly with node --test.

export const OS_ICONS = new Set(["macos", "linux", "windows", "bsd"]);
export const ICON_CHOICES = ["macos", "linux", "windows", "bsd", "monitor", "server"];
export const ICON_LABELS = {
  macos: "macOS",
  linux: "Linux",
  windows: "Windows",
  bsd: "BSD",
  monitor: "Monitor",
  server: "Server",
};
export const OS_STORAGE_KEY = "machines.os";
export const OS_SHARED_KEY = "tab-drag.os";
export const ICON_PREFS_KEY = "tab-drag.icons";
export const LEGACY_ICON_PREFS_KEY = "sheet-side-tree.icons";
export const OS_RETRY_MS = 30000;

const UNREACHABLE = /unreachable|timed?\s*out|offline|not connected|connection refused|closed/i;
const VALID_CHOICES = new Set(ICON_CHOICES);

// Normalize window().platform, `uname -s`, or `cmd /c ver` output to an OS icon key.
export function parseOs(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (text === "macos" || text === "darwin" || /\bdarwin\b/.test(text)) return "macos";
  if (/\b(?:free|open|net|midnight|ghost|nomad|kfree)?bsd\b|\bdragonfly\b/.test(text)) return "bsd";
  if (/\blinux\b/.test(text)) return "linux";
  if (text === "windows" || text === "win32" || /^(?:mingw|msys|cygwin)/.test(text) || /microsoft windows/.test(text)) return "windows";
  return null;
}

export function machineKey(machineName) {
  return machineName ?? "";
}

export function localMachineLabel(platform, { lower = false } = {}) {
  const mac = parseOs(platform) === "macos";
  if (lower) return mac ? "this Mac" : "this computer";
  return mac ? "This Mac" : "This computer";
}

// Project the cached remote OS map into a compact shared() payload ({ [machine]: os })
// so separate views (such as role: "footer") re-render live when a remote OS probe finishes.
export function toSharedOsMap(machineOs) {
  const out = {};
  if (!machineOs || typeof machineOs !== "object") return out;
  for (const name of Object.keys(machineOs).sort()) {
    const entry = machineOs[name];
    const os = parseOs(typeof entry === "string" ? entry : entry?.os);
    if (os) out[name] = os;
  }
  return out;
}

export function resolveRemoteOs(machineName, sharedOs, cachedOs) {
  if (!machineName) return null;
  const fromShared = sharedOs && typeof sharedOs === "object" ? parseOs(sharedOs[machineName]) : null;
  if (fromShared) return fromShared;
  const entry = cachedOs && typeof cachedOs === "object" ? cachedOs[machineName] : null;
  return parseOs(typeof entry === "string" ? entry : entry?.os);
}

// Sanitize shared("tab-drag.icons") into a predictable shape.
export function normalizeIconPrefs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { autoOs: null, fromLayoutOpt: undefined, overrides: {} };
  }
  const overrides = {};
  if (raw.overrides && typeof raw.overrides === "object" && !Array.isArray(raw.overrides)) {
    for (const [k, v] of Object.entries(raw.overrides)) {
      if (typeof v === "string" && VALID_CHOICES.has(v)) overrides[k] = v;
    }
  }
  return {
    autoOs: typeof raw.autoOs === "boolean" ? raw.autoOs : null,
    fromLayoutOpt: typeof raw.fromLayoutOpt === "boolean" ? raw.fromLayoutOpt : undefined,
    overrides,
  };
}

// Resolve whether automatic OS icons are active.
// Coordinates the layout option `os_icons` (Settings > Look) and the right-click menu toggle,
// defaulting to on when undeclared.
export function osIconsEnabled(layoutOpts, rawPrefs = null) {
  const hasLayoutOpt = layoutOpts != null && Object.hasOwn(layoutOpts, "os_icons");
  const layoutVal = hasLayoutOpt ? layoutOpts.os_icons !== false : undefined;
  const prefs = normalizeIconPrefs(rawPrefs);
  if (prefs.autoOs !== null) {
    if (hasLayoutOpt && prefs.fromLayoutOpt !== layoutVal) return layoutVal;
    return prefs.autoOs;
  }
  return hasLayoutOpt ? layoutVal : true;
}

// Clear a stale menu toggle override once the layout's `os_icons` option changes,
// so flipping Settings > Look off and back on takes effect cleanly.
// Returns the cleaned prefs object when a write is needed, or null otherwise.
export function reconcileIconPrefs(layoutOpts, rawPrefs) {
  const hasLayoutOpt = layoutOpts != null && Object.hasOwn(layoutOpts, "os_icons");
  if (!hasLayoutOpt) return null;
  const layoutVal = layoutOpts.os_icons !== false;
  const prefs = normalizeIconPrefs(rawPrefs);
  if (prefs.autoOs === null || prefs.fromLayoutOpt === layoutVal) return null;
  return { overrides: prefs.overrides };
}

export function withAutoOsPref(rawPrefs, nextEnabled, layoutOpts) {
  const prefs = normalizeIconPrefs(rawPrefs);
  const hasLayoutOpt = layoutOpts != null && Object.hasOwn(layoutOpts, "os_icons");
  const enabled = Boolean(nextEnabled);
  if (hasLayoutOpt && enabled === (layoutOpts.os_icons !== false)) {
    return { overrides: prefs.overrides };
  }
  const next = {
    autoOs: enabled,
    overrides: prefs.overrides,
  };
  if (hasLayoutOpt) next.fromLayoutOpt = layoutOpts.os_icons !== false;
  return next;
}

export function withMachineOverride(rawPrefs, machineName, choice) {
  const prefs = normalizeIconPrefs(rawPrefs);
  const overrides = { ...prefs.overrides };
  const key = machineKey(machineName);
  if (choice && VALID_CHOICES.has(choice)) overrides[key] = choice;
  else delete overrides[key];
  const next = { overrides };
  if (prefs.autoOs !== null) next.autoOs = prefs.autoOs;
  if (prefs.fromLayoutOpt !== undefined) next.fromLayoutOpt = prefs.fromLayoutOpt;
  return next;
}

export function getMachineOverride(rawPrefs, machineName) {
  return normalizeIconPrefs(rawPrefs).overrides[machineKey(machineName)] ?? null;
}

export function iconPathForChoice(choice, modName = "tab-drag") {
  if (choice === "monitor" || choice === "server") return `mods/workspace-chrome/${choice}.svg`;
  if (OS_ICONS.has(choice)) return `mods/${modName}/icons/${choice}.svg`;
  return null;
}

// Resolve the SVG path for a machine (null = this computer), honoring per-machine overrides,
// then OS auto-detection when enabled, falling back to monitor/server.
export function machineIconPath(
  machineName,
  { enabled = true, localPlatform = null, remoteOs = null, override = null, modName = "tab-drag" } = {},
) {
  const custom = iconPathForChoice(override, modName);
  if (custom) return custom;
  const fallback = `mods/workspace-chrome/${machineName ? "server" : "monitor"}.svg`;
  if (!enabled) return fallback;
  const os = machineName ? parseOs(remoteOs) : parseOs(localPlatform);
  return os && OS_ICONS.has(os) ? `mods/${modName}/icons/${os}.svg` : fallback;
}

// Probe a remote machine's OS family through herdr-core's exec.
// Returns { ok: true, os } when a command succeeded (os may be null for unrecognized OSes),
// or { ok: false, os: null } when the machine could not be probed and should be retried later.
export async function detectMachineOs(execFn, on) {
  try {
    const r = await execFn("uname", ["-s"], { on, timeout: 5000 });
    if (r?.code === 0) return { ok: true, os: parseOs(r.stdout) };
  } catch (err) {
    if (UNREACHABLE.test(String(err?.message ?? err))) return { ok: false, os: null };
  }
  try {
    const r = await execFn("cmd", ["/c", "ver"], { on, timeout: 5000 });
    if (r?.code === 0) return { ok: true, os: parseOs(r.stdout) };
  } catch {}
  return { ok: false, os: null };
}

// Read persisted remote machine OS cache from localStorage.
export function readCachedOs(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(OS_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const [name, entry] of Object.entries(parsed)) {
      const os = parseOs(typeof entry === "string" ? entry : entry?.os);
      if (os) out[name] = { os, id: typeof entry === "object" ? (entry?.id ?? null) : null };
    }
    return out;
  } catch {
    return {};
  }
}
