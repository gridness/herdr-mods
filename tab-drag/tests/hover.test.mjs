// node --test tests/: Drag Protocol target rules, slot highlight disambiguation, and hover dedupe.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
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
} from "../mods/tab-drag/hover.js";

test("isOutsideDrag requires a valid drag id and outsideBar === true", () => {
  assert.equal(isOutsideDrag(null), false);
  assert.equal(isOutsideDrag({ id: "d1", outsideBar: false }), false);
  assert.equal(isOutsideDrag({ outsideBar: true }), false);
  assert.equal(isOutsideDrag({ id: "d1", outsideBar: true }), true);
});

test("dragHeaderLabel falls back to Tab when label is missing or blank", () => {
  assert.equal(dragHeaderLabel({ label: "Claude Code" }), 'Move "Claude Code"');
  assert.equal(dragHeaderLabel({ label: "" }), 'Move "Tab"');
  assert.equal(dragHeaderLabel({ label: "   " }), 'Move "Tab"');
  assert.equal(dragHeaderLabel({}), 'Move "Tab"');
  assert.equal(dragHeaderLabel(null), 'Move "Tab"');
});

test("canDropOnSpace and canDropNewSpace enforce same-machine and tabCount rules", () => {
  const localDrag = { id: "d1", spaceId: "s1", machine: null, tabCount: 2, outsideBar: true };
  assert.equal(canDropOnSpace(localDrag, { id: "s1", machine: null }), false);
  assert.equal(canDropOnSpace(localDrag, { id: "s2", machine: null }), true);
  assert.equal(canDropOnSpace(localDrag, { id: "s3", machine: "vps" }), false);

  assert.equal(canDropNewSpace(localDrag), true);
  assert.equal(canDropNewSpace(localDrag, null), true);
  assert.equal(canDropNewSpace(localDrag, "vps"), false);

  const loneTabDrag = { id: "d2", spaceId: "s1", machine: null, tabCount: 1, outsideBar: true };
  assert.equal(canDropNewSpace(loneTabDrag), false);
});

test("new-space slot disambiguation highlights only the hovered control while keeping Drag Protocol minimal", () => {
  const hoverHeader = { dragId: "d1", kind: "new-space", machine: null, slot: "header" };
  const hoverZone = { dragId: "d1", kind: "new-space", machine: null, slot: "zone" };
  const hoverMachineAdd = { dragId: "d1", kind: "new-space", machine: null, slot: "machine-add" };
  const hoverMachineEmpty = { dragId: "d1", kind: "new-space", machine: "vps", slot: "machine-empty" };

  // Wire target strips view-local `slot`.
  const wire = toProtocolTarget(hoverHeader);
  assert.deepEqual(wire, { dragId: "d1", kind: "new-space", machine: null });
  assert.equal(sameDropTarget(wire, toProtocolTarget(hoverZone)), true);

  // Hover comparison distinguishes slots so switching controls updates highlight, while same slot dedupes.
  assert.equal(sameHoverTarget(hoverHeader, { ...hoverHeader }), true);
  assert.equal(sameHoverTarget(hoverHeader, hoverZone), false);
  assert.equal(sameHoverTarget(hoverHeader, hoverMachineAdd), false);

  // Only the active slot highlights (no triple highlight).
  assert.equal(isNewSpaceSlotTargeted(wire, hoverHeader, "header"), true);
  assert.equal(isNewSpaceSlotTargeted(wire, hoverHeader, "zone"), false);
  assert.equal(isNewSpaceSlotTargeted(wire, hoverHeader, "machine-add", null), false);
  assert.equal(isNewSpaceSlotTargeted(wire, hoverHeader, "machine-empty", null), false);

  // Machine-specific slots match only their machine.
  const remoteWire = toProtocolTarget(hoverMachineEmpty);
  assert.equal(isNewSpaceSlotTargeted(remoteWire, hoverMachineEmpty, "machine-empty", "vps"), true);
  assert.equal(isNewSpaceSlotTargeted(remoteWire, hoverMachineEmpty, "machine-empty", null), false);
  assert.equal(isNewSpaceSlotTargeted(remoteWire, hoverMachineEmpty, "machine-add", "vps"), false);
});

test("isInsideLocalBounds and isPointInBounds hit-test window mouse move events accurately", () => {
  assert.equal(isInsideLocalBounds(null), false);
  assert.equal(isInsideLocalBounds({ local_position: { x: 10, y: 15 }, bounds: { x: 20, y: 100, width: 220, height: 30 } }), true);
  assert.equal(isInsideLocalBounds({ local_position: { x: 0, y: 0 }, bounds: { x: 20, y: 100, width: 220, height: 30 } }), true);
  assert.equal(isInsideLocalBounds({ local_position: { x: -1, y: 15 }, bounds: { x: 20, y: 100, width: 220, height: 30 } }), false);
  assert.equal(isInsideLocalBounds({ local_position: { x: 10, y: 31 }, bounds: { x: 20, y: 100, width: 220, height: 30 } }), false);
  assert.equal(isInsideLocalBounds({ local_position: { x: 10, y: 15 }, bounds: { x: 20, y: 100, width: 0, height: 30 } }), false);

  const viewport = { x: 10, y: 80, width: 250, height: 300 };
  assert.equal(isPointInBounds({ x: 120, y: 200 }, viewport), true);
  assert.equal(isPointInBounds({ x: 120, y: 79 }, viewport), false);
  assert.equal(isPointInBounds({ x: 120, y: 381 }, viewport), false);
  assert.equal(isPointInBounds({ x: 120, y: 200 }, null), true);
});
