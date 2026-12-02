/**
 * TIDY LAYOUT (local patch, 2026-11-30 — Calum: "minimal edge crossings,
 * spread over as much space as possible, labels not overlapping").
 *
 * The incremental settle never undoes a tangle (every settle anchors to
 * the previous rest state), so this is a from-scratch re-layout the user
 * runs on demand. Four phases:
 *
 *  1. CLUSTERS ALONE — every birth-session cluster is laid out on its own
 *     (its internal arrows only, label-box collision), several seeds each,
 *     keeping the seed with the fewest internal crossings.
 *  2. CLUSTER PLACEMENT — each cluster becomes one disc (its real radius);
 *     the discs are placed by a small force layout whose springs are the
 *     inter-cluster arrow counts, under gravity shaped to the viewport's
 *     aspect. Several seeds; the one with the shortest weighted
 *     inter-cluster arrows (and an aspect near the target) wins. Each
 *     cluster is then rotated/mirrored so its outgoing arrows point at the
 *     clusters they reach.
 *  3. GLOBAL RELAX — the assembled layout runs the SAME force set as the
 *     live sim (createGraphSimulation: springs, repulsion, cluster pull,
 *     label-box collision, aspect-shaped gravity), so a later drag does
 *     not re-flow it into something else.
 *  4. UNTANGLE — greedy local search: every node with crossing arrows
 *     tries a handful of nearby spots (neighbour barycentre, a ring of
 *     offsets, mirror images through each neighbour) and moves where its
 *     arrows cross fewer others, never onto another label and never
 *     stretching its arrows much.
 *
 * Pure and deterministic (seeded); runs in the browser. Long loops yield
 * through `pause` so the UI stays responsive.
 */
import { forceLink, forceSimulation, forceX, forceY, type SimulationNodeDatum } from "d3-force";
import { CLUSTER_SEPARATION, createGraphSimulation, type LabelBox, type LayoutEdge, type LayoutNode } from "./layout.ts";

type Pt = { x: number; y: number };

export interface TidyOptions {
	/** Target width/height (the canvas's). Default 1.6. */
	aspect?: number;
	/** Seeds per multi-start phase. Default 4. */
	seeds?: number;
	/** The live physics, so the tidy rest state is the live rest state. */
	chargeStrength?: number;
	linkDistance?: number;
	linkStrength?: number;
	gravity?: number;
	clusterPull?: number;
	/** Called between chunks of work; await it to keep a UI alive. */
	pause?: () => Promise<void>;
	/** Progress 0..1 (phase-level). */
	onProgress?: (fraction: number) => void;
}

function rng(seed: number): () => number {
	let s = seed >>> 0 || 1;
	return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function hashString(str: string): number {
	let h = 2166136261;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function orient(a: Pt, b: Pt, c: Pt): number {
	return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
	const o1 = orient(a, b, c);
	const o2 = orient(a, b, d);
	if (o1 * o2 >= 0) return false;
	return orient(c, d, a) * orient(c, d, b) < 0;
}

/** Proper crossings between arrows that share no endpoint. O(E²) with a
 *  bbox reject — fine for a few thousand arrows. Exported for tests. */
export function countCrossings(pos: ReadonlyMap<string, Pt>, edges: ReadonlyArray<LayoutEdge>): number {
	const segs: Array<[Pt, Pt, string, string]> = [];
	for (const e of edges) {
		const a = pos.get(e.from);
		const b = pos.get(e.to);
		if (a && b) segs.push([a, b, e.from, e.to]);
	}
	let count = 0;
	for (let i = 0; i < segs.length; i++) {
		const [a, b, ai, bi] = segs[i]!;
		const minx = Math.min(a.x, b.x);
		const maxx = Math.max(a.x, b.x);
		const miny = Math.min(a.y, b.y);
		const maxy = Math.max(a.y, b.y);
		for (let j = i + 1; j < segs.length; j++) {
			const [c, d, ci, di] = segs[j]!;
			if (ai === ci || ai === di || bi === ci || bi === di) continue;
			if (Math.max(c.x, d.x) < minx || Math.min(c.x, d.x) > maxx || Math.max(c.y, d.y) < miny || Math.min(c.y, d.y) > maxy) continue;
			if (segmentsCross(a, b, c, d)) count++;
		}
	}
	return count;
}

const FALLBACK_BOX: LabelBox = { hw: 1, top: -1, bottom: 1 };

export async function tidyLayout(
	nodeIds: ReadonlyArray<string>,
	edgesIn: ReadonlyArray<LayoutEdge>,
	clusters: ReadonlyArray<{ members: ReadonlyArray<string> }>,
	boxes: ReadonlyMap<string, LabelBox>,
	options: TidyOptions = {},
): Promise<Map<string, Pt>> {
	const aspect = Math.min(Math.max(options.aspect ?? 1.6, 0.5), 2.5);
	const seeds = Math.max(1, options.seeds ?? 4);
	const charge = options.chargeStrength ?? -240;
	const linkDistance = options.linkDistance ?? 40;
	const linkStrength = options.linkStrength ?? 1;
	const gravity = options.gravity ?? 0.12;
	const clusterPull = options.clusterPull ?? 0.15;
	const pause = options.pause ?? (async () => {});
	const progress = options.onProgress ?? (() => {});
	const ids = new Set(nodeIds);
	const edges = edgesIn.filter((e) => e.from !== e.to && ids.has(e.from) && ids.has(e.to));
	if (nodeIds.length === 0) return new Map();

	// ── groups: the given clusters, then everything else as one group ──
	const groupOf = new Map<string, number>();
	const groups: string[][] = [];
	for (const c of clusters) {
		const members = c.members.filter((id) => ids.has(id) && !groupOf.has(id));
		if (members.length === 0) continue;
		for (const id of members) groupOf.set(id, groups.length);
		groups.push(members);
	}
	const rest = nodeIds.filter((id) => !groupOf.has(id));
	if (rest.length > 0) {
		for (const id of rest) groupOf.set(id, groups.length);
		groups.push([...rest]);
	}

	// ── 1. each cluster alone ──
	const local: Map<string, Pt>[] = [];
	const radius: number[] = [];
	for (let g = 0; g < groups.length; g++) {
		const members = groups[g]!;
		const inside = new Set(members);
		const internal = edges.filter((e) => inside.has(e.from) && inside.has(e.to));
		let best: Map<string, Pt> | null = null;
		let bestScore = Infinity;
		const tries = members.length <= 3 ? 1 : seeds;
		const spread = 30 * Math.sqrt(members.length);
		for (let s = 0; s < tries; s++) {
			const rand = rng(hashString(members[0]!) + s * 7919);
			const nodes: LayoutNode[] = members.map((id) => ({ id, x: (rand() - 0.5) * spread, y: (rand() - 0.5) * spread }));
			const sim = createGraphSimulation(nodes, internal, {
				chargeStrength: charge,
				linkDistance,
				linkStrength,
				gravity: { x: 0, y: 0, strength: 0.06 },
				boxes,
			});
			for (let i = 0; i < 300; i++) sim.tick();
			const pos = new Map(nodes.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));
			const score = countCrossings(pos, internal);
			if (score < bestScore) {
				bestScore = score;
				best = pos;
			}
			if (members.length > 40) await pause();
		}
		let cx = 0;
		let cy = 0;
		for (const p of best!.values()) {
			cx += p.x;
			cy += p.y;
		}
		cx /= members.length;
		cy /= members.length;
		let r = 0;
		for (const [id, p] of best!) {
			p.x -= cx;
			p.y -= cy;
			const b = boxes.get(id) ?? FALLBACK_BOX;
			r = Math.max(r, Math.hypot(Math.abs(p.x) + b.hw, Math.max(Math.abs(p.y + b.top), Math.abs(p.y + b.bottom))));
		}
		local.push(best!);
		radius.push(r + 6);
		progress((0.45 * (g + 1)) / groups.length);
		await pause();
	}

	// ── 2. place the clusters ──
	const weight = new Map<string, number>();
	for (const e of edges) {
		const a = groupOf.get(e.from)!;
		const b = groupOf.get(e.to)!;
		if (a === b) continue;
		const k = a < b ? `${a},${b}` : `${b},${a}`;
		weight.set(k, (weight.get(k) ?? 0) + 1);
	}
	const links = [...weight].map(([k, n]) => {
		const [a, b] = k.split(",").map(Number) as [number, number];
		return { a, b, n };
	});
	interface Disc extends SimulationNodeDatum {
		index: number;
	}
	let place: Pt[] = groups.map(() => ({ x: 0, y: 0 }));
	let placeScore = Infinity;
	const totalR = Math.sqrt(radius.reduce((s, r) => s + r * r, 0));
	for (let s = 0; s < seeds * 6; s++) {
		const rand = rng(9973 + s * 31);
		const discs: Disc[] = groups.map((_, i) => ({
			index: i,
			x: (rand() - 0.5) * 2 * totalR * Math.sqrt(aspect),
			y: (rand() - 0.5) * 2 * totalR / Math.sqrt(aspect),
			vx: 0,
			vy: 0,
		}));
		const sim = forceSimulation<Disc>(discs)
			.force(
				"link",
				forceLink<Disc, { source: number; target: number; n: number }>(links.map((l) => ({ source: l.a, target: l.b, n: l.n })))
					.distance((l) => radius[(l.source as unknown as Disc).index]! + radius[(l.target as unknown as Disc).index]! + 20)
					.strength((l) => Math.min(1, 0.1 + 0.1 * l.n)),
			)
			.force("x", forceX<Disc>(0).strength(0.02 / aspect))
			.force("y", forceY<Disc>(0).strength(0.02 * aspect))
			.force("collide", () => {
				for (let it = 0; it < 3; it++) {
					for (let i = 0; i < discs.length; i++) {
						for (let j = i + 1; j < discs.length; j++) {
							const a = discs[i]!;
							const b = discs[j]!;
							const dx = b.x! + b.vx! - (a.x! + a.vx!);
							const dy = b.y! + b.vy! - (a.y! + a.vy!);
							const d = Math.hypot(dx, dy) || 1e-6;
							const min = radius[i]! + radius[j]! + 8;
							if (d >= min) continue;
							const m = ((min - d) / d) * 0.5;
							const share = radius[j]! ** 2 / (radius[i]! ** 2 + radius[j]! ** 2);
							a.vx! -= dx * m * share;
							a.vy! -= dy * m * share;
							b.vx! += dx * m * (1 - share);
							b.vy! += dy * m * (1 - share);
						}
					}
				}
			})
			.stop();
		for (let i = 0; i < 500; i++) sim.tick();
		let len = 0;
		for (const l of links) len += l.n * Math.hypot(discs[l.a]!.x! - discs[l.b]!.x!, discs[l.a]!.y! - discs[l.b]!.y!);
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		discs.forEach((p, i) => {
			minX = Math.min(minX, p.x! - radius[i]!);
			maxX = Math.max(maxX, p.x! + radius[i]!);
			minY = Math.min(minY, p.y! - radius[i]!);
			maxY = Math.max(maxY, p.y! + radius[i]!);
		});
		const shapeMiss = Math.abs(Math.log((maxX - minX) / (maxY - minY) / aspect));
		// Arrows between two clusters must not run across a THIRD one
		// (Calum, 2026-12-01: L13 sat buried under Ch.4/Ch.7 → Ch.5/Ch.8
		// arrows). Penalty: how deep each link cuts into other discs.
		let through = 0;
		for (const l of links) {
			const a = discs[l.a]!;
			const b = discs[l.b]!;
			const vx = b.x! - a.x!;
			const vy = b.y! - a.y!;
			const vv = vx * vx + vy * vy || 1e-9;
			for (let c = 0; c < discs.length; c++) {
				if (c === l.a || c === l.b) continue;
				const p = discs[c]!;
				const t = Math.max(0, Math.min(1, ((p.x! - a.x!) * vx + (p.y! - a.y!) * vy) / vv));
				const d = Math.hypot(a.x! + t * vx - p.x!, a.y! + t * vy - p.y!);
				if (d < radius[c]!) through += l.n * (radius[c]! - d);
			}
		}
		const score = (len + 1 + 3 * through) * (1 + shapeMiss);
		if (score < placeScore) {
			placeScore = score;
			place = discs.map((p) => ({ x: p.x!, y: p.y! }));
		}
		if (groups.length > 30) await pause();
	}
	progress(0.5);
	await pause();

	// Orient each cluster: 12 rotations × mirror, shortest outgoing arrows.
	const assembled = new Map<string, Pt>();
	for (let g = 0; g < groups.length; g++) {
		const loc = local[g]!;
		const c = place[g]!;
		const outgoing = edges.filter((e) => (groupOf.get(e.from) === g) !== (groupOf.get(e.to) === g));
		let bestCos = 1;
		let bestSin = 0;
		let bestFlip = 1;
		let bestLen = Infinity;
		for (const flip of [1, -1]) {
			for (let k = 0; k < 12; k++) {
				const th = (k / 12) * Math.PI * 2;
				const cos = Math.cos(th);
				const sin = Math.sin(th);
				let len = 0;
				for (const e of outgoing) {
					const mine = groupOf.get(e.from) === g ? e.from : e.to;
					const other = mine === e.from ? e.to : e.from;
					const p = loc.get(mine)!;
					const x = c.x + p.x * flip * cos - p.y * sin;
					const y = c.y + p.x * flip * sin + p.y * cos;
					const o = place[groupOf.get(other)!]!;
					len += Math.hypot(x - o.x, y - o.y);
				}
				if (len < bestLen) {
					bestLen = len;
					bestCos = cos;
					bestSin = sin;
					bestFlip = flip;
				}
			}
		}
		for (const [id, p] of loc) {
			assembled.set(id, {
				x: c.x + p.x * bestFlip * bestCos - p.y * bestSin,
				y: c.y + p.x * bestFlip * bestSin + p.y * bestCos,
			});
		}
	}

	// ── 3. global relax with the live force set ──
	const all: LayoutNode[] = nodeIds.map((id) => ({ id, ...assembled.get(id)! }));
	let mx = 0;
	let my = 0;
	for (const n of all) {
		mx += n.x!;
		my += n.y!;
	}
	mx /= all.length;
	my /= all.length;
	for (const n of all) {
		n.x! -= mx;
		n.y! -= my;
	}
	const sim = createGraphSimulation(all, edges, {
		chargeStrength: charge,
		linkDistance,
		linkStrength,
		gravity: { x: 0, y: 0, strength: gravity },
		clusterPull: { clusters: groups.map((members) => ({ members })), strength: Math.max(clusterPull, 0.01) },
		clusterSeparation: CLUSTER_SEPARATION,
		boxes,
		aspect,
	});
	sim.alpha(0.6);
	for (let i = 0; i < 300; i++) {
		sim.tick();
		if (i % 25 === 24) {
			progress(0.5 + (0.25 * i) / 300);
			await pause();
		}
	}
	const out = new Map(all.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));

	// ── 4. untangle ──
	await reduceCrossings(out, boxes, edges, linkDistance, pause, (f) => progress(0.75 + 0.25 * f));
	progress(1);
	return out;
}

/** Greedy crossing reduction (phase 4). Mutates `pos`. */
export async function reduceCrossings(
	pos: Map<string, Pt>,
	boxes: ReadonlyMap<string, LabelBox>,
	edges: ReadonlyArray<LayoutEdge>,
	step: number,
	pause: () => Promise<void> = async () => {},
	onProgress: (fraction: number) => void = () => {},
	passes = 4,
): Promise<void> {
	const incident = new Map<string, number[]>();
	edges.forEach((e, i) => {
		for (const v of [e.from, e.to]) {
			const list = incident.get(v);
			if (list) list.push(i);
			else incident.set(v, [i]);
		}
	});
	// Edge grid (by bbox) — rebuilt each pass, patched on every move.
	const CELL = Math.max(step * 3, 60);
	let grid = new Map<number, Set<number>>();
	const cellKey = (gx: number, gy: number): number => gx * 92821 + gy;
	const cellsOf = (a: Pt, b: Pt, visit: (key: number) => void): void => {
		const x0 = Math.floor(Math.min(a.x, b.x) / CELL);
		const x1 = Math.floor(Math.max(a.x, b.x) / CELL);
		const y0 = Math.floor(Math.min(a.y, b.y) / CELL);
		const y1 = Math.floor(Math.max(a.y, b.y) / CELL);
		for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) visit(cellKey(gx, gy));
	};
	const addEdge = (i: number): void => {
		const e = edges[i]!;
		cellsOf(pos.get(e.from)!, pos.get(e.to)!, (k) => {
			const set = grid.get(k);
			if (set) set.add(i);
			else grid.set(k, new Set([i]));
		});
	};
	const removeEdge = (i: number): void => {
		const e = edges[i]!;
		cellsOf(pos.get(e.from)!, pos.get(e.to)!, (k) => grid.get(k)?.delete(i));
	};
	const stamp = new Int32Array(edges.length);
	let stampId = 0;
	const crossingsAt = (v: string, at: Pt): number => {
		let count = 0;
		for (const ei of incident.get(v) ?? []) {
			const e = edges[ei]!;
			const other = e.from === v ? e.to : e.from;
			const o = pos.get(other)!;
			stampId++;
			cellsOf(at, o, (k) => {
				const set = grid.get(k);
				if (!set) return;
				for (const j of set) {
					if (stamp[j] === stampId || j === ei) continue;
					stamp[j] = stampId;
					const f = edges[j]!;
					if (f.from === v || f.to === v || f.from === other || f.to === other) continue;
					if (segmentsCross(at, o, pos.get(f.from)!, pos.get(f.to)!)) count++;
				}
			});
		}
		return count;
	};
	// Footprint grid for the no-overlap check.
	let boxGrid = new Map<number, string[]>();
	const BCELL = 60;
	const rebuildBoxGrid = (): void => {
		boxGrid = new Map();
		for (const [id, p] of pos) {
			const k = cellKey(Math.floor(p.x / BCELL), Math.floor(p.y / BCELL));
			const list = boxGrid.get(k);
			if (list) list.push(id);
			else boxGrid.set(k, [id]);
		}
	};
	const moveInBoxGrid = (id: string, from: Pt, to: Pt): void => {
		const k0 = cellKey(Math.floor(from.x / BCELL), Math.floor(from.y / BCELL));
		const list = boxGrid.get(k0);
		if (list) {
			const i = list.indexOf(id);
			if (i >= 0) list.splice(i, 1);
		}
		const k1 = cellKey(Math.floor(to.x / BCELL), Math.floor(to.y / BCELL));
		const target = boxGrid.get(k1);
		if (target) target.push(id);
		else boxGrid.set(k1, [id]);
	};
	const PAD = 2;
	const footprintFree = (v: string, at: Pt): boolean => {
		const b = boxes.get(v) ?? FALLBACK_BOX;
		const L = at.x - b.hw - PAD;
		const R = at.x + b.hw + PAD;
		const T = at.y + b.top - PAD;
		const B = at.y + b.bottom + PAD;
		const gx = Math.floor(at.x / BCELL);
		const gy = Math.floor(at.y / BCELL);
		for (let dx = -1; dx <= 1; dx++) {
			for (let dy = -1; dy <= 1; dy++) {
				for (const u of boxGrid.get(cellKey(gx + dx, gy + dy)) ?? []) {
					if (u === v) continue;
					const p = pos.get(u)!;
					const c = boxes.get(u) ?? FALLBACK_BOX;
					if (p.x + c.hw < L || p.x - c.hw > R || p.y + c.bottom < T || p.y + c.top > B) continue;
					return false;
				}
			}
		}
		return true;
	};
	const longestArrow = (v: string, at: Pt): number => {
		let m = 0;
		for (const ei of incident.get(v) ?? []) {
			const e = edges[ei]!;
			const o = pos.get(e.from === v ? e.to : e.from)!;
			m = Math.max(m, Math.hypot(at.x - o.x, at.y - o.y));
		}
		return m;
	};

	const ids = [...pos.keys()].filter((id) => incident.has(id));
	for (let pass = 0; pass < passes; pass++) {
		grid = new Map();
		for (let i = 0; i < edges.length; i++) addEdge(i);
		rebuildBoxGrid();
		let gained = 0;
		for (let n = 0; n < ids.length; n++) {
			const v = ids[n]!;
			const here = pos.get(v)!;
			const before = crossingsAt(v, here);
			if (before === 0) continue;
			const near = incident.get(v)!;
			let bx = 0;
			let by = 0;
			for (const ei of near) {
				const e = edges[ei]!;
				const o = pos.get(e.from === v ? e.to : e.from)!;
				bx += o.x;
				by += o.y;
			}
			bx /= near.length;
			by /= near.length;
			const candidates: Pt[] = [
				{ x: bx, y: by },
				{ x: (bx + here.x) / 2, y: (by + here.y) / 2 },
			];
			for (const r of [step * 0.5, step, step * 2]) {
				for (let k = 0; k < 8; k++) candidates.push({ x: here.x + r * Math.cos((k * Math.PI) / 4), y: here.y + r * Math.sin((k * Math.PI) / 4) });
			}
			for (const ei of near) {
				const e = edges[ei]!;
				const o = pos.get(e.from === v ? e.to : e.from)!;
				candidates.push({ x: 2 * o.x - here.x, y: 2 * o.y - here.y });
			}
			const limit = Math.max(longestArrow(v, here) * 1.15, step * 2.5);
			let best: Pt | null = null;
			let bestCount = before;
			for (const c of candidates) {
				if (longestArrow(v, c) > limit) continue;
				const count = crossingsAt(v, c);
				if (count < bestCount && footprintFree(v, c)) {
					best = c;
					bestCount = count;
				}
			}
			if (best) {
				for (const ei of near) removeEdge(ei);
				moveInBoxGrid(v, here, best);
				pos.set(v, best);
				for (const ei of near) addEdge(ei);
				gained += before - bestCount;
			}
			if (n % 200 === 199) await pause();
		}
		onProgress((pass + 1) / passes);
		if (gained === 0) break;
	}
}
