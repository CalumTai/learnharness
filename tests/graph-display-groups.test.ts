import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-groups-"));
import { it } from "node:test";
import { applyDisplayGroups, groupsFromFolders, sanitizeDisplayGroups, emptyDisplayGroups } from "../src/core/display-groups.ts";
import { labelLayout, MIN_LABEL_PX } from "../components/graph-canvas.ts";

// LOCAL PATCH (graph-groups) tests.
const clusters = [
	{ id: "l13", label: "L13", members: ["a"] },
	{ id: "l14", label: "L14", members: ["b", "c"] },
	{ id: "l15", label: "L15", members: ["d"] },
	{ id: "ch4", label: "Ch.4", members: ["e"] },
];

it("sessions mode leaves regions alone; groups mode merges members under one name, in place", () => {
	const state = { version: 1 as const, mode: "groups" as const, groups: [{ id: "c5", name: "Chapter 5", members: ["l14", "l15"] }] };
	assert.deepEqual(applyDisplayGroups(clusters, { ...state, mode: "sessions" }), clusters);
	assert.deepEqual(applyDisplayGroups(clusters, state), [
		{ id: "l13", label: "L13", members: ["a"] },
		{ id: "group:c5", label: "Chapter 5", members: ["b", "c", "d"], hue: 200 },
		{ id: "ch4", label: "Ch.4", members: ["e"] },
	]);
	assert.deepEqual(applyDisplayGroups(clusters, emptyDisplayGroups()), clusters);
});

it("sanitize drops junk and keeps each session in one group", () => {
	const s = sanitizeDisplayGroups({ mode: "groups", groups: [
		{ id: "a", name: " A ", members: ["x", "y", 3] }, { id: "b", name: "B", members: ["y", "z"] }, { id: "a", name: "dup" }, { name: "no id" }, null,
	] });
	assert.deepEqual(s, { version: 1, mode: "groups", groups: [{ id: "a", name: "A", members: ["x", "y"] }, { id: "b", name: "B", members: ["z"] }] });
	assert.deepEqual(sanitizeDisplayGroups("nope"), emptyDisplayGroups());
});

it("one group per top-level sidebar folder, subfolders included", () => {
	const folders = [
		{ id: "m24", name: "MATH 2024", parentId: null },
		{ id: "pap", name: "Papers", parentId: null },
		{ id: "mot", name: "MOT", parentId: "pap" },
		{ id: "empty", name: "Empty", parentId: null },
	];
	const placements = { l13: { folderId: "m24" }, l14: { folderId: "m24" }, p1: { folderId: "mot" }, loose: { folderId: null } };
	assert.deepEqual(groupsFromFolders(folders, placements, ["l13", "l14", "p1", "loose"]), [
		{ id: "folder-m24", name: "MATH 2024", members: ["l13", "l14"] },
		{ id: "folder-pap", name: "Papers", members: ["p1"] },
	]);
});

it("region labels stay at the original size until they crowd, then all shrink together; none is hidden", () => {
	const A = { x: 0, y: 0, w: 100, lines: 1, rScreen: 10, n: 50 };
	const B = { x: 400, y: 0, w: 100, lines: 1, rScreen: 300, n: 3 };
	assert.deepEqual(labelLayout([A, B], 14, 1.2).map((o) => o.scale), [1, 1], "apart: original size, however small the region");
	assert.deepEqual(labelLayout([A, { ...B, x: 90 }], 14, 1.2).map((o) => o.scale), [1, 1], "a small overlap is nudged, not shrunk");
	const crowd = labelLayout([A, { ...B, x: 40 }], 14, 1.2);
	assert.equal(crowd.length, 2, "nothing hidden");
	assert.equal(crowd[0]!.scale, crowd[1]!.scale, "one shared size");
	assert.ok(crowd[0]!.scale < 1);
	const stacked = labelLayout([A, { ...B, x: 0 }, { ...B, x: 1 }], 14, 1.2);
	assert.equal(stacked.length, 3, "even fully stacked labels all show (nudged apart)");
	assert.equal(stacked[0]!.scale * 14, MIN_LABEL_PX);
});
