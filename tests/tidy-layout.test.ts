/**
 * Tidy layout (local patch, 2026-11-30): label-footprint collision,
 * aspect-shaped gravity, and the from-scratch tidy pass that cuts arrow
 * crossings.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphSimulation, estimateLabelBox, layoutAspect, type LabelBox, type LayoutNode } from "../src/core/layout.ts";
import { countCrossings, tidyLayout } from "../src/core/layout-tidy.ts";

function grid(n: number): { ids: string[]; edges: { from: string; to: string }[]; clusters: { members: string[] }[] } {
	// Two 5×5 lattices joined by a few arrows — planar, so a good layout
	// has (almost) no crossings.
	const ids: string[] = [];
	const edges: { from: string; to: string }[] = [];
	const clusters: { members: string[] }[] = [];
	for (let c = 0; c < 2; c++) {
		const members: string[] = [];
		for (let i = 0; i < n; i++) {
			for (let j = 0; j < n; j++) {
				const id = `n${c}_${i}_${j}`;
				ids.push(id);
				members.push(id);
				if (i > 0) edges.push({ from: `n${c}_${i - 1}_${j}`, to: id });
				if (j > 0) edges.push({ from: `n${c}_${i}_${j - 1}`, to: id });
			}
		}
		clusters.push({ members });
	}
	for (let k = 0; k < n; k++) edges.push({ from: `n0_${k}_${n - 1}`, to: `n1_${k}_0` });
	return { ids, edges, clusters };
}

function overlaps(pos: Map<string, { x: number; y: number }>, boxes: Map<string, LabelBox>): number {
	const ids = [...pos.keys()];
	let count = 0;
	for (let i = 0; i < ids.length; i++) {
		for (let j = i + 1; j < ids.length; j++) {
			const a = pos.get(ids[i]!)!;
			const b = pos.get(ids[j]!)!;
			const ba = boxes.get(ids[i]!)!;
			const bb = boxes.get(ids[j]!)!;
			const ox = Math.min(a.x + ba.hw, b.x + bb.hw) - Math.max(a.x - ba.hw, b.x - bb.hw);
			const oy = Math.min(a.y + ba.bottom, b.y + bb.bottom) - Math.max(a.y + ba.top, b.y + bb.top);
			if (ox > 0 && oy > 0) count++;
		}
	}
	return count;
}

describe("estimateLabelBox", () => {
	it("hangs the label under the disc and wraps long names", () => {
		const short = estimateLabelBox("Rank", 12, 4);
		const long = estimateLabelBox("A very long proposition name that must wrap over several lines", 12, 4);
		assert.equal(short.top, -4);
		assert.ok(short.bottom > 4);
		assert.ok(long.bottom > short.bottom, "more lines → taller footprint");
		assert.ok(long.hw <= 85 + 1e-9, "never wider than the wrap width");
		assert.deepEqual(estimateLabelBox("⟹", 12, 4, true), { hw: 1, top: -1, bottom: 1 });
	});
});

describe("label-footprint collision", () => {
	it("pushes stacked labels apart", () => {
		const nodes: LayoutNode[] = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, x: i * 0.1, y: i * 0.1 }));
		const boxes = new Map(nodes.map((n) => [n.id, estimateLabelBox("Some label text", 3, 2)]));
		const sim = createGraphSimulation(nodes, [], { boxes, gravity: { x: 0, y: 0, strength: 0.12 } });
		for (let i = 0; i < 300; i++) sim.tick();
		const pos = new Map(nodes.map((n) => [n.id, { x: n.x!, y: n.y! }]));
		assert.equal(overlaps(pos, boxes), 0);
	});

	it("shapes the rest state to the requested aspect", () => {
		const nodes: LayoutNode[] = Array.from({ length: 150 }, (_, i) => ({ id: `n${i}`, x: Math.cos(i) * 50, y: Math.sin(i * 1.3) * 50 }));
		const sim = createGraphSimulation(nodes, [], { gravity: { x: 0, y: 0, strength: 0.12 }, aspect: 2 });
		for (let i = 0; i < 300; i++) sim.tick();
		const a = layoutAspect(nodes);
		assert.ok(a > 1.5 && a < 2.5, `aspect ${a}`);
	});
});

describe("tidyLayout", () => {
	it("lays out every node, untangles a planar graph, and keeps labels apart", async () => {
		const { ids, edges, clusters } = grid(5);
		const boxes = new Map(ids.map((id) => [id, estimateLabelBox(`Label ${id}`, 3, 2)]));
		const pos = await tidyLayout(ids, edges, clusters, boxes, { aspect: 1.6, seeds: 2 });
		assert.equal(pos.size, ids.length);
		for (const p of pos.values()) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
		// A plain force layout from a random start, for comparison.
		let seed = 7;
		const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
		const plainNodes: LayoutNode[] = ids.map((id) => ({ id, x: (rand() - 0.5) * 200, y: (rand() - 0.5) * 200 }));
		const plain = createGraphSimulation(plainNodes, edges, { gravity: { x: 0, y: 0, strength: 0.12 } });
		for (let i = 0; i < 300; i++) plain.tick();
		const plainCrossings = countCrossings(new Map(plainNodes.map((n) => [n.id, { x: n.x!, y: n.y! }])), edges);
		const tidyCrossings = countCrossings(pos, edges);
		assert.ok(tidyCrossings <= 6 && tidyCrossings <= plainCrossings, `tidy ${tidyCrossings} vs plain ${plainCrossings}`);
		assert.equal(overlaps(pos, boxes), 0);
	});

	it("is deterministic", async () => {
		const { ids, edges, clusters } = grid(4);
		const boxes = new Map(ids.map((id) => [id, estimateLabelBox(id, 3, 2)]));
		const a = await tidyLayout(ids, edges, clusters, boxes, { seeds: 2 });
		const b = await tidyLayout(ids, edges, clusters, boxes, { seeds: 2 });
		assert.deepEqual([...a], [...b]);
	});
});

describe("declutterLabels", () => {
	it("separates overlapping cluster labels and leaves lone ones alone", async () => {
		const { declutterLabels } = await import("../components/graph-canvas.ts");
		const boxes = [
			{ x: 0, y: 0, w: 120, h: 20 },
			{ x: 10, y: 5, w: 120, h: 20 },
			{ x: 20, y: -3, w: 100, h: 36 },
			{ x: 500, y: 500, w: 80, h: 20 },
		];
		const out = declutterLabels(boxes);
		for (let i = 0; i < 3; i++) {
			for (let j = i + 1; j < 3; j++) {
				const ox = (boxes[i]!.w + boxes[j]!.w) / 2 - Math.abs(out[i]!.x - out[j]!.x);
				const oy = (boxes[i]!.h + boxes[j]!.h) / 2 - Math.abs(out[i]!.y - out[j]!.y);
				assert.ok(ox <= 0.5 || oy <= 0.5, `labels ${i},${j} still overlap`);
			}
		}
		assert.deepEqual(out[3], { x: 500, y: 500 });
	});
});
