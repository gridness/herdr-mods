// Pure Drag Protocol and Drop Target hover helpers for tab-drag.
// Kept free of herdr/gpui imports so they can be tested directly with node --test.

export const DRAG_ACTIVE_KEY = "tab-drag.active";
export const DRAG_TARGET_KEY = "tab-drag.target";
export const DRAG_THRESHOLD_PX = 6;
export const MACHINE_UNFOLD_MS = 400;

export function isOutsideDrag(drag) {
  return Boolean(drag && typeof drag === "object" && typeof drag.id === "string" && drag.outsideBar);
}

export function dragHeaderLabel(drag) {
  const name = typeof drag?.label === "string" && drag.label.trim() ? drag.label : "Tab";
  return `Move "${name}"`;
}

export function sameDropTarget(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.dragId === b.dragId && a.kind === b.kind && a.spaceId === b.spaceId && (a.machine ?? null) === (b.machine ?? null);
}

// Compare sidebar-local Drop Target state, including which new-space slot is hovered.
export function sameHoverTarget(a, b) {
  if (!sameDropTarget(a, b)) return false;
  if (!a || !b) return true;
  return (a.slot ?? null) === (b.slot ?? null);
}

// Strip view-local fields (like `slot`) before publishing to shared("tab-drag.target").
export function toProtocolTarget(target) {
  if (!target) return null;
  if (target.kind === "space") {
    return { dragId: target.dragId, kind: "space", spaceId: target.spaceId };
  }
  if (target.kind === "new-space") {
    return { dragId: target.dragId, kind: "new-space", machine: target.machine ?? null };
  }
  return null;
}

export function canDropOnSpace(drag, space) {
  if (!drag || !space) return false;
  if (space.id === drag.spaceId) return false;
  return (space.machine ?? null) === (drag.machine ?? null);
}

export function canDropNewSpace(drag, machine = undefined) {
  if (!drag) return false;
  if ((drag.tabCount ?? 0) <= 1) return false;
  if (machine !== undefined && (machine ?? null) !== (drag.machine ?? null)) return false;
  return true;
}

// Highlight only the single new-space control whose slot matches the active hover.
export function isNewSpaceSlotTargeted(activeTarget, dropHover, slot, machine = undefined) {
  if (!activeTarget || activeTarget.kind !== "new-space") return false;
  if (!dropHover || dropHover.kind !== "new-space" || dropHover.dragId !== activeTarget.dragId) return false;
  if ((dropHover.slot ?? null) !== (slot ?? null)) return false;
  if (machine !== undefined && (dropHover.machine ?? null) !== (machine ?? null)) return false;
  return true;
}
