// Shared Drag Protocol and Tab Transfer runner for tab-drag.
//
// Any compatible Spaces sidebar mod can accept tab drops by speaking this
// protocol over Herdr's `shared()` state:
//   - Read `shared("tab-drag.active")`:
//       { id, tabId, spaceId, machine, label, tabCount, leadCwd, outsideBar } | null
//   - Write `setShared("tab-drag.target", target)` when hovering a valid Drop Target:
//       { dragId, kind: "space", spaceId }
//     | { dragId, kind: "new-space", machine }
//     | null
//   - Clear target (to null) on pointer leave or when the active drag ends.
//
// The tab bar owns the drag lifecycle and executes the Tab Transfer on release.

import * as path from "path";
import { appHome, exec, notify, run, settings, shared, setShared, spaces } from "herdr";
import {
  DRAG_ACTIVE_KEY,
  DRAG_TARGET_KEY,
  DRAG_THRESHOLD_PX,
  MACHINE_UNFOLD_MS,
  canDropNewSpace,
  canDropOnSpace,
  dragHeaderLabel,
  isInsideLocalBounds,
  isNewSpaceSlotTargeted,
  isOutsideDrag,
  isPointInBounds,
  sameDropTarget,
  sameHoverTarget,
  toProtocolTarget,
} from "./hover.js";

export {
  DRAG_ACTIVE_KEY,
  DRAG_TARGET_KEY,
  DRAG_THRESHOLD_PX,
  MACHINE_UNFOLD_MS,
  canDropNewSpace,
  canDropOnSpace,
  dragHeaderLabel,
  isInsideLocalBounds,
  isNewSpaceSlotTargeted,
  isOutsideDrag,
  isPointInBounds,
  sameDropTarget,
  sameHoverTarget,
  toProtocolTarget,
};

export function getActiveDrag() {
  const drag = shared(DRAG_ACTIVE_KEY);
  return drag && typeof drag === "object" && typeof drag.id === "string" ? drag : null;
}

export function setActiveDrag(drag) {
  setShared(DRAG_ACTIVE_KEY, drag ?? null);
}

export function getDropTarget(dragId) {
  const target = shared(DRAG_TARGET_KEY);
  if (!target || typeof target !== "object") return null;
  if (dragId && target.dragId !== dragId) return null;
  return target;
}

export function setDropTarget(target) {
  const next = toProtocolTarget(target);
  const current = shared(DRAG_TARGET_KEY) ?? null;
  if (sameDropTarget(current, next)) return;
  setShared(DRAG_TARGET_KEY, next);
}

export function clearDragProtocol() {
  if (shared(DRAG_ACTIVE_KEY) != null) setShared(DRAG_ACTIVE_KEY, null);
  if (shared(DRAG_TARGET_KEY) != null) setShared(DRAG_TARGET_KEY, null);
}

export function scriptPath(modName = "tab-drag") {
  return path.join(appHome(), "mods", modName, "transfer.py");
}

export async function performTabTransfer({ action, drag, targetSpaceId = null, hcPath = null, modName = "tab-drag" }) {
  const payload = {
    action,
    tabId: drag.tabId,
    sourceSpaceId: drag.spaceId,
    targetSpaceId,
    machine: drag.machine ?? null,
    folder: drag.leadCwd ?? "",
    hc: hcPath || (typeof settings()?.core === "string" ? settings().core : null),
  };

  let res;
  try {
    res = await exec("python3", [scriptPath(modName), JSON.stringify(payload)], { timeout: 15000 });
  } catch (err) {
    const message = String(err?.message ?? err ?? "Could not run transfer helper.");
    notify({ title: "Tab transfer failed", body: message, level: "error" });
    return null;
  }

  let parsed = null;
  try {
    parsed = JSON.parse((res.stdout ?? "").trim());
  } catch {}

  if (res.code !== 0 || !parsed?.ok) {
    const message = parsed?.error || (res.stderr ?? "").trim() || (res.stdout ?? "").trim() || `Transfer exited with code ${res.code}.`;
    notify({ title: "Tab transfer failed", body: message, level: "error" });
    return null;
  }

  return parsed;
}

export function focusTransferredTab(pending) {
  if (!pending) return true;
  if (Date.now() > pending.expiresAt) return true;
  const target = spaces().find((s) => s.id === pending.spaceId);
  if (!target || !target.tabs?.some((t) => t.id === pending.tabId)) return false;
  run("space.select", { id: pending.spaceId });
  run("tab.select", { id: pending.tabId });
  return true;
}
