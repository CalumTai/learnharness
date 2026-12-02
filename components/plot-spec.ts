/**
 * Local patch (visual-plots): the `plot` fence — instant inline 2D/3D math
 * figures the teacher writes straight into a lesson, no background job.
 *
 * The fence body is JSON. Either raw Plotly (`{"data": [...], "layout": {...}}`)
 * or the compact math spec below, whose expressions are strings sampled here
 * (the model never has to hand-compute point arrays):
 *
 * {
 *   "title": "Unit circle under A",
 *   "params": { "a": { "min": -2, "max": 2, "value": 1, "step": 0.1 } },
 *   "xrange": [-3, 3], "yrange": [-3, 3], "zrange": [0, 8],
 *   "items": [
 *     { "kind": "function", "y": "x^2 - 1", "x": [-2, 2] },
 *     { "kind": "curve", "x": "cos(t)", "y": "sin(t)", "t": [0, "2pi"], "label": "unit circle" },
 *     { "kind": "levels", "f": "3x^2 + 2x*y + y^2", "levels": [1, 4, 9] },
 *     { "kind": "surface", "z": "x^2 - y^2", "x": [-2, 2], "y": [-2, 2] },
 *     { "kind": "surface", "x": "cos(u)*sin(v)", "y": "...", "z": "...", "u": [0, "2pi"], "v": [0, "pi"] },
 *     { "kind": "vector", "from": [0, 0], "to": ["a", 1], "label": "v₁" },
 *     { "kind": "line", "points": [[0, 0, 0], [1, 1, 2]] },
 *     { "kind": "points", "points": [[1, 0], [0, 1]], "labels": ["e₁", "e₂"] }
 *   ]
 * }
 *
 * Pure: compiles to Plotly {data, layout}; the component only draws.
 */

// ─── A tiny safe expression language ─────────────────────────────────────────

export type Env = Record<string, number>;
type Fn = (env: Env) => number;

const FUNCS: Record<string, (...a: number[]) => number> = {
	sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
	atan2: Math.atan2, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, sqrt: Math.sqrt,
	cbrt: Math.cbrt, abs: Math.abs, exp: Math.exp, log: Math.log, ln: Math.log, log10: Math.log10,
	log2: Math.log2, min: Math.min, max: Math.max, pow: Math.pow, floor: Math.floor, ceil: Math.ceil,
	sign: Math.sign, round: Math.round, sec: (x) => 1 / Math.cos(x), csc: (x) => 1 / Math.sin(x),
	cot: (x) => 1 / Math.tan(x),
};
const CONSTS: Env = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Tok[] {
	const out: Tok[] = [];
	const s = src.replace(/\*\*/g, "^").replace(/π/g, "pi").replace(/[θϑ]/g, "t").replace(/[·×]/g, "*").replace(/−/g, "-").replace(/≤/g, "<=").replace(/≥/g, ">=");
	let i = 0;
	while (i < s.length) {
		const c = s[i]!;
		if (/\s/.test(c)) { i++; continue; }
		const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
		if (num) { out.push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
		const id = /^[a-zA-Z_][a-zA-Z_0-9]*/.exec(s.slice(i));
		if (id) { out.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
		const two = s.slice(i, i + 2);
		if (["<=", ">=", "==", "!=", "&&", "||"].includes(two)) { out.push({ t: "op", v: two }); i += 2; continue; }
		if ("+-*/^(),<>".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
		throw new Error(`Unexpected "${c}" in "${src}"`);
	}
	return out;
}

/** Compile an expression string to a function of named variables. Supports
 *  + - * / ^, implicit multiplication (2x, 3(x+1), x y), unary minus binding
 *  looser than ^ (-x^2 = -(x²)), the usual functions and pi/e/tau. */
export function compileExpr(src: string | number): Fn {
	if (typeof src === "number") return () => src;
	const toks = tokenize(String(src));
	let p = 0;
	const peek = () => toks[p];
	const isOp = (v: string) => { const k = peek(); return k?.t === "op" && k.v === v; };
	const expect = (v: string) => { if (!isOp(v)) throw new Error(`Expected "${v}" in "${src}"`); p++; };

	const startsPrimary = () => { const k = peek(); return !!k && (k.t === "num" || k.t === "id" || (k.t === "op" && k.v === "(")); };

	// Local patch (concrete-plots): comparisons and && / || give 1 or 0, so a
	// region can be written as a condition ("x^2 + y^2 <= 1 && y >= 0").
	function logic(): Fn {
		let l = compare();
		while (isOp("&&") || isOp("||")) {
			const op = (toks[p++] as { v: string }).v; const r = compare(); const a = l;
			l = op === "&&" ? (e) => (a(e) && r(e) ? 1 : 0) : (e) => (a(e) || r(e) ? 1 : 0);
		}
		return l;
	}
	function compare(): Fn {
		const l = expr();
		for (const op of ["<=", ">=", "==", "!=", "<", ">"]) {
			if (isOp(op)) {
				p++; const r = expr();
				switch (op) {
					case "<=": return (e) => (l(e) <= r(e) ? 1 : 0);
					case ">=": return (e) => (l(e) >= r(e) ? 1 : 0);
					case "==": return (e) => (Math.abs(l(e) - r(e)) < 1e-9 ? 1 : 0);
					case "!=": return (e) => (Math.abs(l(e) - r(e)) >= 1e-9 ? 1 : 0);
					case "<": return (e) => (l(e) < r(e) ? 1 : 0);
					default: return (e) => (l(e) > r(e) ? 1 : 0);
				}
			}
		}
		return l;
	}
	function expr(): Fn {
		let l = term();
		while (isOp("+") || isOp("-")) {
			const op = (toks[p++] as { v: string }).v; const r = term(); const a = l;
			l = op === "+" ? (e) => a(e) + r(e) : (e) => a(e) - r(e);
		}
		return l;
	}
	function term(): Fn {
		let l = unary();
		for (;;) {
			if (isOp("*") || isOp("/")) {
				const op = (toks[p++] as { v: string }).v; const r = unary(); const a = l;
				l = op === "*" ? (e) => a(e) * r(e) : (e) => a(e) / r(e);
			} else if (startsPrimary()) {
				const r = power(); const a = l; l = (e) => a(e) * r(e);
			} else return l;
		}
	}
	function unary(): Fn {
		if (isOp("-")) { p++; const a = unary(); return (e) => -a(e); }
		if (isOp("+")) { p++; return unary(); }
		return power();
	}
	function power(): Fn {
		const b = primary();
		if (isOp("^")) { p++; const x = unary(); return (e) => Math.pow(b(e), x(e)); }
		return b;
	}
	function primary(): Fn {
		const k = toks[p++];
		if (!k) throw new Error(`Unexpected end of "${src}"`);
		if (k.t === "num") { const v = k.v; return () => v; }
		if (k.t === "op" && k.v === "(") { const a = logic(); expect(")"); return a; }
		if (k.t === "id") {
			const name = k.v;
			if (isOp("(") && FUNCS[name]) {
				p++;
				const args: Fn[] = [];
				if (!isOp(")")) { args.push(expr()); while (isOp(",")) { p++; args.push(expr()); } }
				expect(")");
				const f = FUNCS[name]!;
				return (e) => f(...args.map((g) => g(e)));
			}
			// "2pi" / "xy" style glued names: split into known single letters + consts.
			if (name in CONSTS) { const v = CONSTS[name]!; return (e) => (name in e ? e[name]! : v); }
			return (e) => {
				if (name in e) return e[name]!;
				// fall back to a product of single-letter vars ("xy" = x*y)
				if (/^[a-z]+$/.test(name) && [...name].every((ch) => ch in e || ch in CONSTS)) {
					return [...name].reduce((acc, ch) => acc * (ch in e ? e[ch]! : CONSTS[ch]!), 1);
				}
				throw new Error(`Unknown name "${name}"`);
			};
		}
		throw new Error(`Unexpected "${k.v}" in "${src}"`);
	}

	const f = logic();
	if (p < toks.length) throw new Error(`Unexpected "${(toks[p] as { v: unknown }).v}" in "${src}"`);
	return f;
}

const num = (v: unknown, env: Env): number => compileExpr(v as string | number)(env);

// ─── The spec ────────────────────────────────────────────────────────────────

export interface PlotParam { min: number; max: number; value: number; step?: number; label?: string; unit?: string; decimals?: number }
export interface PlotSpec {
	title?: string;
	params?: Record<string, PlotParam>;
	xrange?: unknown[]; yrange?: unknown[]; zrange?: unknown[];
	/** Axis titles, e.g. "price ($)". Local patch (concrete-plots). */
	xlabel?: string; ylabel?: string; zlabel?: string;
	/** Tick spacing in data units, e.g. 0.01 for a one-cent price ladder. */
	xstep?: number; ystep?: number;
	/** 3D camera position [x, y, z] (default: the textbook view, x toward you). */
	camera?: number[];
	/** false hides axes, ticks and grid: a pure diagram (Venn, free body, tree).
	 *  "origin" (3D): textbook axes, three arrows through the origin named x, y, z. */
	axes?: boolean | "origin";
	/** true puts labels in a legend; default writes them on the picture. */
	legend?: boolean;
	equalAxes?: boolean;
	height?: number;
	items?: Record<string, unknown>[];
	data?: unknown[];
	layout?: Record<string, unknown>;
}

export const PLOT_PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4b5563"];

export function parsePlotSpec(source: string): PlotSpec {
	const spec = JSON.parse(source) as PlotSpec;
	if (!spec || typeof spec !== "object") throw new Error("Plot spec must be a JSON object");
	if (!spec.data && !Array.isArray(spec.items)) throw new Error('Plot spec needs "items" (or raw Plotly "data")');
	return spec;
}

export function defaultParams(spec: PlotSpec): Env {
	const out: Env = {};
	for (const [k, p] of Object.entries(spec.params ?? {})) out[k] = Number(p.value ?? p.min ?? 0);
	return out;
}

/** Decimals to show for a slider value: explicit, else from the step. */
export function paramDecimals(p: PlotParam): number {
	if (typeof p.decimals === "number") return p.decimals;
	const step = p.step ?? (p.max - p.min) / 100;
	if (!(step > 0)) return 2;
	return Math.min(6, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}

/** Format a number for a label: fixed decimals when given, else up to 4
 *  significant decimals with trailing zeros trimmed. */
export function formatNumber(v: number, decimals?: number): string {
	if (!Number.isFinite(v)) return "—";
	if (decimals !== undefined) return v.toFixed(decimals);
	const r = Math.abs(v) >= 1000 ? Math.round(v) : Number(v.toPrecision(4));
	return String(r).replace("-", "−");
}

/** Fill `{expr}` / `{expr:2}` holes in a label with live values, so a label
 *  like "ask = {S+da:2}" follows the slider. Unparseable holes stay as text. */
export function fillText(text: unknown, env: Env): string {
	if (text === undefined || text === null) return "";
	return String(text).replace(/\{([^{}]+?)(?::(\d))?\}/g, (whole, expr: string, dec?: string) => {
		try { return formatNumber(compileExpr(expr)(env), dec === undefined ? undefined : Number(dec)); } catch { return whole; }
	});
}

const linspace = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const finite = (v: number) => (Number.isFinite(v) ? v : null);

function isThreeD(spec: PlotSpec): boolean {
	return (spec.items ?? []).some((it) => {
		if (it.kind === "surface" || it.kind === "boxes") return true;
		if (it.kind === "field" && it.R !== undefined) return true;
		if (it.kind === "text" && Array.isArray(it.at) && (it.at as unknown[]).length === 3) return true;
		if (it.kind === "curve" && it.z !== undefined) return true;
		const pts = (it.points as unknown[][] | undefined) ?? [];
		if (pts.some((q) => Array.isArray(q) && q.length === 3)) return true;
		const to = it.to as unknown[] | undefined;
		return Array.isArray(to) && to.length === 3;
	});
}

const NAMED: Record<string, string> = {
	red: "#dc2626", blue: "#2563eb", green: "#16a34a", orange: "#ea580c", amber: "#d97706", yellow: "#ca8a04",
	purple: "#7c3aed", violet: "#7c3aed", pink: "#db2777", magenta: "#c026d3", teal: "#0d9488", cyan: "#0891b2",
	brown: "#92400e", gray: "#6b7280", grey: "#6b7280", navy: "#1e3a8a", indigo: "#4f46e5", lime: "#65a30d",
};

/** Any colour the tutor writes (#rgb, #rrggbb, rgb()/rgba(), a CSS name) as
 *  [r, g, b], or null. black/white mean "ink" and are resolved per theme. */
function rgbOf(color: string): [number, number, number] | null {
	const c = color.trim().toLowerCase();
	const hex = NAMED[c] ?? c;
	let m = /^#?([0-9a-f]{6})$/.exec(hex);
	if (m) { const n = parseInt(m[1]!, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
	m = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(hex);
	if (m) return [parseInt(m[1]! + m[1]!, 16), parseInt(m[2]! + m[2]!, 16), parseInt(m[3]! + m[3]!, 16)];
	m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(c);
	if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
	return null;
}
const toHex = ([r, g, b]: number[]) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v!))).toString(16).padStart(2, "0")).join("")}`;

/** Normalise an item colour to hex; black/white (and unknown names) become the theme's ink. */
function normColor(color: string, ink: string): string {
	const c = color.trim().toLowerCase();
	if (c === "black" || c === "white" || c === "#000" || c === "#000000" || c === "#fff" || c === "#ffffff") return ink;
	const rgb = rgbOf(color);
	return rgb ? toHex(rgb) : ink;
}

/** Translucent version of a colour for fills. */
function tint(color: string, alpha: number): string {
	const rgb = rgbOf(color);
	if (!rgb) return `rgba(107,114,128,${alpha})`;
	return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/** A label colour that stays readable on the theme's background: lighter in
 *  dark mode, darker in light mode, same hue. */
function readable(color: string, mode: "light" | "dark"): string {
	const rgb = rgbOf(color);
	if (!rgb) return color;
	return toHex(mode === "dark" ? rgb.map((v) => v + (255 - v) * 0.45) : rgb.map((v) => v * 0.8));
}

const ANCHORS: Record<string, { xanchor: string; yanchor: string }> = {
	center: { xanchor: "center", yanchor: "middle" }, above: { xanchor: "center", yanchor: "bottom" },
	below: { xanchor: "center", yanchor: "top" }, left: { xanchor: "right", yanchor: "middle" },
	right: { xanchor: "left", yanchor: "middle" },
};

export interface CompiledPlot { data: Record<string, unknown>[]; layout: Record<string, unknown>; threeD: boolean }

/** Compile a spec (with current slider values) into Plotly data + layout. */
export function compilePlot(spec: PlotSpec, values: Env, mode: "light" | "dark" = "light"): CompiledPlot {
	const ink = mode === "dark" ? "#e5e7eb" : "#1f2937";
	const grid = mode === "dark" ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.10)";
	const env: Env = { ...values };
	const range = (r: unknown[] | undefined) => (Array.isArray(r) && r.length === 2 ? [num(r[0], env), num(r[1], env)] : undefined);
	const xr = range(spec.xrange), yr = range(spec.yrange), zr = range(spec.zrange);
	const useLegend = spec.legend === true;
	const baseLayout = {
		paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
		font: { color: ink, family: "ui-sans-serif, system-ui, sans-serif", size: 13 },
		margin: { l: spec.ylabel ? 60 : 40, r: 20, t: spec.title ? 40 : 16, b: spec.xlabel ? 52 : 36 },
		title: spec.title ? { text: fillText(spec.title, env), font: { size: 15 } } : undefined,
		showlegend: true, legend: { orientation: "h", y: spec.xlabel ? -0.2 : -0.12 },
		height: spec.height ?? 420,
	};

	if (spec.data) {
		return { data: spec.data as Record<string, unknown>[], layout: { ...baseLayout, ...(spec.layout ?? {}) }, threeD: (spec.data as { type?: string }[]).some((d) => /3d|surface|mesh|cone/.test(String(d.type))) };
	}

	const threeD = isThreeD(spec);
	const data: Record<string, unknown>[] = [];
	const annotations: Record<string, unknown>[] = [];
	const labelAnns: Record<string, unknown>[] = [];
	const shapes: Record<string, unknown>[] = [];
	const sceneAnns: Record<string, unknown>[] = [];
	/** A label in 3D, readable on either theme. */
	const label3d = (x: unknown, y: unknown, z: unknown, text: string, color: string, size = 13) => sceneAnns.push({
		x, y, z, text, showarrow: false, font: { color: color === ink ? ink : readable(color, mode), size },
		bgcolor: mode === "dark" ? "rgba(17,24,39,0.8)" : "rgba(255,255,255,0.85)", borderpad: 2, xanchor: "left", yanchor: "bottom",
	});
	const dx = xr ?? [-3, 3], dy = yr ?? [-3, 3];
	let ci = 0;
	let bookTick: number | undefined;
	let bookSpan: number[] | undefined;
	let bookMid: number | undefined;
	const label = (x: unknown, y: unknown, text: string, color: string, where = "right", size = 13) =>
		labelAnns.push({ x, y, xref: "x", yref: "y", text, showarrow: false, font: { color, size }, ...(ANCHORS[where] ?? ANCHORS.right), xshift: where === "right" ? 4 : where === "left" ? -4 : 0, yshift: where === "above" ? 4 : where === "below" ? -4 : 0, bgcolor: mode === "dark" ? "rgba(17,24,39,0.7)" : "rgba(255,255,255,0.75)" });
	const pt = (q: unknown): number[] => (q as unknown[]).map((v) => num(v, env));
	/** Label a 2D line trace on the picture (its last finite point, or labelAt). */
	const inlineLabel = (xs: (number | null)[], ys: (number | null)[], text: string | undefined, color: string, at?: number) => {
		if (!text || useLegend || threeD) return;
		const visible = (k: number) => xs[k] !== null && ys[k] !== null && !(xr && (xs[k]! < xr[0]! || xs[k]! > xr[1]!)) && !(yr && (ys[k]! < yr[0]! || ys[k]! > yr[1]!));
		let i: number;
		if (at !== undefined) {
			i = at;
			while (i >= 0 && !visible(i)) i--;
		} else {
			// Not at the very end (where curves crowd the frame and the title):
			// 85% of the way along the part that is on screen.
			const vis = xs.map((_, k) => k).filter(visible);
			i = vis.length ? vis[Math.floor((vis.length - 1) * 0.85)]! : -1;
		}
		if (i < 0) return;
		const span = (xr ?? dx) as number[];
		const nearRight = xs[i]! > span[0]! + 0.8 * (span[1]! - span[0]!);
		if (nearRight) labelAnns.push({ x: xs[i], y: ys[i], xref: "x", yref: "y", text, showarrow: false, font: { color, size: 13 }, xanchor: "right", yanchor: "bottom", yshift: 6, bgcolor: mode === "dark" ? "rgba(17,24,39,0.7)" : "rgba(255,255,255,0.75)" });
		else label(xs[i], ys[i], text, color, "right");
	};

	for (const it of spec.items ?? []) {
		const color = it.color !== undefined ? normColor(String(it.color), ink) : PLOT_PALETTE[ci++ % PLOT_PALETTE.length]!;
		const name = it.label !== undefined ? fillText(it.label, env) : undefined;
		const inlineable = !threeD && !useLegend;
		const legend = name && !inlineable ? { name, showlegend: true } : { showlegend: false, name };
		const kind = String(it.kind ?? "");
		const dash = it.dash as string | undefined;
		const width = Number(it.width ?? 2.5);

		if (kind === "function") {
			const f = compileExpr(it.y as string);
			const [a, b] = Array.isArray(it.x) ? [num((it.x as unknown[])[0], env), num((it.x as unknown[])[1], env)] : dx;
			const xs = linspace(a!, b!, 400);
			const ys = xs.map((x) => finite(f({ ...env, x })));
			data.push({ type: "scatter", mode: "lines", x: xs, y: ys, line: { color, width, dash }, ...legend });
			const at = it.labelAt !== undefined ? Math.round(((num(it.labelAt, env) - a!) / (b! - a!)) * 399) : undefined;
			inlineLabel(xs, ys, name, color, at);
		} else if (kind === "curve") {
			const fx = compileExpr(it.x as string), fy = compileExpr(it.y as string);
			const fz = it.z !== undefined ? compileExpr(it.z as string) : null;
			const tr = (it.t as unknown[] | undefined) ?? [0, "2pi"];
			const t0 = num(tr[0], env), t1 = num(tr[1], env);
			const ts = linspace(t0, t1, 400);
			const xs = ts.map((t) => finite(fx({ ...env, t }))), ys = ts.map((t) => finite(fy({ ...env, t })));
			const nArrows = Number(it.arrows ?? 0);
			const arrowIdx = Array.from({ length: nArrows }, (_, i) => Math.round(((i + 0.5) / nArrows) * 398) + 1);
			if (threeD) {
				const zs = ts.map((t) => (fz ? finite(fz({ ...env, t })) : 0));
				data.push({ type: "scatter3d", mode: "lines", x: xs, y: ys, z: zs, line: { color, width: 6, dash }, showlegend: false, name });
				for (const i of arrowIdx) {
					if ([xs[i], ys[i], zs[i], xs[i - 1], ys[i - 1], zs[i - 1]].some((v) => v === null)) continue;
					data.push({ type: "cone", x: [xs[i]], y: [ys[i]], z: [zs[i]], u: [xs[i]! - xs[i - 1]!], v: [ys[i]! - ys[i - 1]!], w: [zs[i]! - zs[i - 1]!], anchor: "center", sizemode: "absolute", sizeref: Number(it.arrowSize ?? 0.25), showscale: false, colorscale: [[0, color], [1, color]], hoverinfo: "skip" });
				}
				if (name) { const i = it.labelAt !== undefined ? Math.round(((num(it.labelAt, env) - t0) / (t1 - t0)) * 399) : 399; label3d(xs[i], ys[i], zs[i], name, color); }
			} else {
				data.push({ type: "scatter", mode: "lines", x: xs, y: ys, line: { color, width, dash }, ...legend });
				for (const i of arrowIdx) {
					const j = Math.max(0, i - 10);
					if ([xs[i], ys[i], xs[j], ys[j]].some((v) => v === null)) continue;
					annotations.push({ x: xs[i], y: ys[i], ax: xs[j], ay: ys[j], xref: "x", yref: "y", axref: "x", ayref: "y", showarrow: true, arrowhead: 2, arrowsize: 1.4, arrowwidth: width, arrowcolor: color, text: "" });
				}
				const at = it.labelAt !== undefined ? Math.round(((num(it.labelAt, env) - t0) / (t1 - t0)) * 399) : undefined;
				inlineLabel(xs, ys, name, color, at);
			}
		} else if (kind === "levels") {
			const f = compileExpr(it.f as string);
			const n = 160;
			const xs = linspace(dx[0]!, dx[1]!, n), ys = linspace(dy[0]!, dy[1]!, n);
			const z = ys.map((y) => xs.map((x) => finite(f({ ...env, x, y }))));
			const levels = ((it.levels as unknown[] | undefined) ?? [1]).map((l) => num(l, env));
			levels.forEach((L, li) => {
				const c = Array.isArray(it.colors) ? (it.colors as string[])[li] ?? color : color;
				data.push({
					type: "contour", x: xs, y: ys, z, showscale: false, hoverinfo: "skip",
					contours: { coloring: "none", start: L, end: L, size: 1, showlabels: it.showLabels !== false, labelfont: { color: c, size: 11 } },
					line: { color: c, width: 2, dash }, name: li === 0 ? name : undefined, showlegend: li === 0 && !!name,
				});
			});
		} else if (kind === "surface") {
			const n = Number(it.resolution ?? 50);
			const opacity = Number(it.opacity ?? 0.85);
			const colorscale: unknown = it.color !== undefined ? [[0, tint(color, 1)], [1, tint(color, 1)]] : (it.colorscale as string | undefined) ?? "Viridis";
			const sLegend = { showlegend: false, name };
			const keep = it.where !== undefined ? compileExpr(it.where as string) : null;
			const gridLines = it.grid === true ? { x: { show: true, color: mode === "dark" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.2)", width: 1 }, y: { show: true, color: mode === "dark" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.2)", width: 1 } } : {};
			const lighting = it.color !== undefined ? { lighting: { ambient: 0.65, diffuse: 0.6, specular: 0.15, roughness: 0.8 } } : {};
			if (typeof it.x === "string") {
				const fx = compileExpr(it.x), fy = compileExpr(it.y as string), fz = compileExpr(it.z as string);
				const ur = (it.u as unknown[] | undefined) ?? [0, "2pi"], vr = (it.v as unknown[] | undefined) ?? [0, "pi"];
				const us = linspace(num(ur[0], env), num(ur[1], env), n), vs = linspace(num(vr[0], env), num(vr[1], env), n);
				const ok = (u: number, v: number) => !keep || keep({ ...env, u, v }) !== 0;
				const grid3 = (f: Fn) => vs.map((v) => us.map((u) => (ok(u, v) ? finite(f({ ...env, u, v })) : null)));
				const X = grid3(fx), Y = grid3(fy), Z = grid3(fz);
				data.push({ type: "surface", x: X, y: Y, z: Z, opacity, colorscale, showscale: false, ...sLegend, ...lighting, contours: gridLines, hoverinfo: "skip" });
				if (name) { const m = Math.floor(n / 2); label3d(X[m]![m], Y[m]![m], Z[m]![m], name, color); }
			} else {
				const fz = compileExpr(it.z as string);
				const ax = Array.isArray(it.x) ? [num((it.x as unknown[])[0], env), num((it.x as unknown[])[1], env)] : dx;
				const ay = Array.isArray(it.y) ? [num((it.y as unknown[])[0], env), num((it.y as unknown[])[1], env)] : dy;
				const xs = linspace(ax[0]!, ax[1]!, n), ys = linspace(ay[0]!, ay[1]!, n);
				const z = ys.map((y) => xs.map((x) => (!keep || keep({ ...env, x, y }) !== 0 ? finite(fz({ ...env, x, y })) : null)));
				data.push({
					type: "surface", x: xs, y: ys, z, opacity, colorscale, showscale: false, ...sLegend, ...lighting,
					contours: { ...gridLines, ...(it.contours === false || it.color !== undefined ? {} : { z: { show: true, usecolormap: true, project: { z: true } } }) },
				});
				if (name) {
					const at = Array.isArray(it.labelAt) ? pt(it.labelAt) : [(ax[0]! + ax[1]!) / 2, (ay[0]! + ay[1]!) / 2];
					label3d(at[0], at[1], finite(fz({ ...env, x: at[0]!, y: at[1]! })), name, color);
				}
			}
		} else if (kind === "vector") {
			const from = ((it.from as unknown[] | undefined) ?? (threeD ? [0, 0, 0] : [0, 0])).map((v) => num(v, env));
			const to = (it.to as unknown[]).map((v) => num(v, env));
			if (threeD) {
				const [x0, y0, z0 = 0] = from, [x1, y1, z1 = 0] = to;
				data.push({ type: "scatter3d", mode: "lines", x: [x0, x1], y: [y0, y1], z: [z0, z1], line: { color, width: 7 }, showlegend: false, hoverinfo: "skip" });
				if (name) label3d(x1, y1, z1, name, color, 14);
				data.push({ type: "cone", x: [x1], y: [y1], z: [z1], u: [x1! - x0!], v: [y1! - y0!], w: [z1 - z0], anchor: "tip", sizemode: "absolute", sizeref: Number(it.headSize ?? 0.06 * Math.max(...[xr, yr, zr].map((r) => (r ? Math.abs(r[1]! - r[0]!) : 4)))), showscale: false, colorscale: [[0, color], [1, color]], hoverinfo: "skip" });
			} else {
				annotations.push({ x: to[0], y: to[1], ax: from[0], ay: from[1], xref: "x", yref: "y", axref: "x", ayref: "y", showarrow: true, arrowhead: 3, arrowsize: 1.3, arrowwidth: width, arrowcolor: color, text: "" });
				if (name) {
					// Put the name just past the arrow tip, on the side it points to.
					const ux = to[0]! - from[0]!, uy = to[1]! - from[1]!;
					const len = Math.hypot(ux, uy) || 1;
					labelAnns.push({
						x: to[0], y: to[1], xref: "x", yref: "y", text: name, showarrow: false, font: { color, size: 14 },
						xanchor: ux / len > 0.35 ? "left" : ux / len < -0.35 ? "right" : "center",
						yanchor: uy / len > 0.35 ? "bottom" : uy / len < -0.35 ? "top" : "middle",
						xshift: (ux / len) * 8, yshift: (uy / len) * 8,
					});
				}
			}
		} else if (kind === "line" || kind === "points") {
			const pts = ((it.points as unknown[][] | undefined) ?? []).map(pt);
			const labels = (it.labels as unknown[] | undefined)?.map((l) => fillText(l, env));
			const isPts = kind === "points";
			const m = isPts ? (labels ? "markers+text" : "markers") : "lines";
			const common = { mode: m, text: labels, textposition: (it.textposition as string | undefined) ?? "top right", textfont: { color }, marker: { color, size: isPts ? Number(it.size ?? 8) : undefined }, line: { color, width, dash }, ...legend };
			if (threeD) {
				data.push({ type: "scatter3d", x: pts.map((q) => q[0]), y: pts.map((q) => q[1]), z: pts.map((q) => q[2] ?? 0), ...common, mode: isPts ? "markers" : "lines", text: undefined, marker: { color, size: isPts ? 6 : undefined }, line: { color, width: 5, dash } });
				if (labels) pts.forEach((q, k) => { if (labels[k]) label3d(q[0], q[1], q[2] ?? 0, labels[k]!, color); });
				if (name && !isPts && pts.length) label3d(pts[pts.length - 1]![0], pts[pts.length - 1]![1], pts[pts.length - 1]![2] ?? 0, name, color);
			}
			else {
				data.push({ type: "scatter", x: pts.map((q) => q[0]), y: pts.map((q) => q[1]), ...common });
				if (!isPts) inlineLabel(pts.map((q) => q[0]!), pts.map((q) => q[1]!), name, color);
				else if (name && inlineable && pts[0]) label(pts[0][0], pts[0][1], name, color, "below");
			}
		} else if (kind === "field") {
			// A vector field F = (P, Q[, R]) sampled on a grid, arrows scaled so the
			// longest fits one grid cell (as textbooks draw them). "normalize": true
			// draws every arrow the same length (direction only).
			const fP = compileExpr(it.P as string), fQ = compileExpr(it.Q as string);
			const fR = it.R !== undefined ? compileExpr(it.R as string) : null;
			const nn = Array.isArray(it.n) ? (it.n as unknown[]).map((v) => num(v, env)) : [num(it.n ?? (threeD ? 6 : 15), env)];
			const [nx, ny, nz] = [nn[0]!, nn[1] ?? nn[0]!, nn[2] ?? nn[0]!];
			const bx = Array.isArray(it.x) ? [num((it.x as unknown[])[0], env), num((it.x as unknown[])[1], env)] : dx;
			const by = Array.isArray(it.y) ? [num((it.y as unknown[])[0], env), num((it.y as unknown[])[1], env)] : dy;
			const xsG = linspace(bx[0]!, bx[1]!, nx), ysG = linspace(by[0]!, by[1]!, ny);
			if (threeD) {
				const bz = Array.isArray(it.z) ? [num((it.z as unknown[])[0], env), num((it.z as unknown[])[1], env)] : zr ?? [-3, 3];
				const zsG = linspace(bz[0]!, bz[1]!, nz);
				const X: number[] = [], Y: number[] = [], Z: number[] = [], U: number[] = [], V: number[] = [], W: number[] = [];
				for (const x of xsG) for (const y of ysG) for (const z of zsG) {
					const e = { ...env, x, y, z };
					const u = fP(e), v = fQ(e), w = fR ? fR(e) : 0;
					if (![u, v, w].every(Number.isFinite)) continue;
					X.push(x); Y.push(y); Z.push(z); U.push(u); V.push(v); W.push(w);
				}
				data.push({ type: "cone", x: X, y: Y, z: Z, u: U, v: V, w: W, sizemode: "scaled", sizeref: Number(it.size ?? 0.6), anchor: "tail", colorscale: [[0, tint(color, 1)], [1, tint(color, 1)]], showscale: false, hoverinfo: "skip" });
			} else {
				const cell = Math.min((bx[1]! - bx[0]!) / Math.max(1, nx - 1), (by[1]! - by[0]!) / Math.max(1, ny - 1));
				const vecs: [number, number, number, number][] = [];
				for (const x of xsG) for (const y of ysG) {
					const u = fP({ ...env, x, y }), v = fQ({ ...env, x, y });
					if (Number.isFinite(u) && Number.isFinite(v)) vecs.push([x, y, u, v]);
				}
				const maxLen = Math.max(1e-12, ...vecs.map(([, , u, v]) => Math.hypot(u, v)));
				const sx: (number | null)[] = [], sy: (number | null)[] = [];
				for (const [x, y, u, v] of vecs) {
					const L = Math.hypot(u, v);
					if (L < 1e-12) continue;
					const k = it.normalize === true ? (0.8 * cell) / L : (0.9 * cell) / maxLen;
					const ex = x + u * k, ey = y + v * k;
					const hl = Math.min(0.35 * Math.hypot(ex - x, ey - y), 0.3 * cell), ang = Math.atan2(ey - y, ex - x);
					sx.push(x, ex, null, ex - hl * Math.cos(ang - 0.45), ex, ex - hl * Math.cos(ang + 0.45), null);
					sy.push(y, ey, null, ey - hl * Math.sin(ang - 0.45), ey, ey - hl * Math.sin(ang + 0.45), null);
				}
				data.push({ type: "scatter", mode: "lines", x: sx, y: sy, line: { color, width: Number(it.width ?? 1.6) }, hoverinfo: "skip", showlegend: false });
				if (name && inlineable) labelAnns.push({ xref: "paper", x: 0, yref: "paper", y: 1, text: name, showarrow: false, xanchor: "left", yanchor: "bottom", font: { color, size: 12 } });
			}
		} else if (kind === "boxes") {
			// Riemann sum for a double integral: one box per sub-rectangle, height f at
			// the sample point ("center" default, or "corner" = upper right).
			const f = compileExpr(it.f as string);
			const bx = (it.x as unknown[]).map((v) => num(v, env)), by = (it.y as unknown[]).map((v) => num(v, env));
			const nn = Array.isArray(it.n) ? (it.n as unknown[]).map((v) => num(v, env)) : [num(it.n ?? 4, env)];
			const m = Math.max(1, Math.round(nn[0]!)), q = Math.max(1, Math.round(nn[1] ?? nn[0]!));
			const hx = (bx[1]! - bx[0]!) / m, hy = (by[1]! - by[0]!) / q;
			const X: number[] = [], Y: number[] = [], Z: number[] = [], I: number[] = [], J: number[] = [], K: number[] = [];
			const ex: (number | null)[] = [], ey: (number | null)[] = [], ez: (number | null)[] = [];
			let total = 0;
			const faces = [[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
			for (let i = 0; i < m; i++) for (let j = 0; j < q; j++) {
				const x0 = bx[0]! + i * hx, y0 = by[0]! + j * hy;
				const sxp = it.sample === "corner" ? x0 + hx : x0 + hx / 2, syp = it.sample === "corner" ? y0 + hy : y0 + hy / 2;
				const h = f({ ...env, x: sxp, y: syp });
				if (!Number.isFinite(h)) continue;
				total += h * hx * hy;
				const base = X.length;
				const cx = [x0, x0 + hx, x0 + hx, x0], cy = [y0, y0, y0 + hy, y0 + hy];
				for (const zz of [0, h]) for (let c = 0; c < 4; c++) { X.push(cx[c]!); Y.push(cy[c]!); Z.push(zz); }
				for (const [a, b, c] of faces) { I.push(base + a!); J.push(base + b!); K.push(base + c!); }
				for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]) {
					ex.push(X[base + a!]!, X[base + b!]!, null); ey.push(Y[base + a!]!, Y[base + b!]!, null); ez.push(Z[base + a!]!, Z[base + b!]!, null);
				}
			}
			data.push({ type: "mesh3d", x: X, y: Y, z: Z, i: I, j: J, k: K, color: tint(color, 1), opacity: Number(it.opacity ?? 0.85), flatshading: true, hoverinfo: "skip", showscale: false });
			data.push({ type: "scatter3d", mode: "lines", x: ex, y: ey, z: ez, line: { color: mode === "dark" ? "rgba(255,255,255,0.55)" : "rgba(0,0,0,0.45)", width: 2 }, hoverinfo: "skip", showlegend: false });
			if (name) label3d(bx[1], by[1], Math.max(...Z), fillText(name, { ...env, sum: total }), color);
		} else if (threeD && kind === "text") {
			const at = pt(it.at);
			label3d(at[0], at[1], at[2] ?? 0, fillText(it.text, env), (it.color as string | undefined) ? color : ink, Number(it.size ?? 13));
		} else if (threeD) {
			throw new Error(`"${kind}" items are 2D only`);
		} else if (kind === "text") {
			// A label on the picture, optionally with an arrow pointing at something.
			const at = pt(it.at);
			const text = fillText(it.text, env);
			const c = (it.color as string | undefined) ?? ink;
			if (Array.isArray(it.pointTo)) {
				const to = pt(it.pointTo);
				labelAnns.push({ x: to[0], y: to[1], ax: at[0], ay: at[1], xref: "x", yref: "y", axref: "x", ayref: "y", text, showarrow: true, arrowhead: 2, arrowwidth: 1.5, arrowcolor: c, font: { color: c, size: Number(it.size ?? 13) }, bgcolor: mode === "dark" ? "rgba(17,24,39,0.7)" : "rgba(255,255,255,0.75)" });
			} else label(at[0], at[1], text, c, (it.anchor as string | undefined) ?? "center", Number(it.size ?? 13));
		} else if (kind === "hline" || kind === "vline") {
			// A reference line across the whole plot, named at its end.
			const v = num(kind === "hline" ? it.y : it.x, env);
			shapes.push(kind === "hline"
				? { type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: v, y1: v, line: { color, width: 1.5, dash: dash ?? "dash" } }
				: { type: "line", yref: "paper", y0: 0, y1: 1, xref: "x", x0: v, x1: v, line: { color, width: 1.5, dash: dash ?? "dash" } });
			if (name) labelAnns.push(kind === "hline"
				? { xref: "paper", x: 1, yref: "y", y: v, text: name, showarrow: false, xanchor: "right", yanchor: "bottom", font: { color, size: 12 } }
				: { yref: "paper", y: 1, xref: "x", x: v, text: name, showarrow: false, xanchor: "left", yanchor: "top", xshift: 3, font: { color, size: 12 } });
		} else if (kind === "band") {
			// A shaded strip between two x (or y) values: a spread, an interval, a confidence band.
			const axis = it.axis === "y" ? "y" : "x";
			const a = num(it.from, env), b = num(it.to, env);
			const op = Math.min(0.2, Number(it.opacity ?? 0.12));
			shapes.push(axis === "x"
				? { type: "rect", xref: "x", x0: a, x1: b, yref: "paper", y0: 0, y1: 1, fillcolor: tint(color, op), line: { width: 0 }, layer: "below" }
				: { type: "rect", yref: "y", y0: a, y1: b, xref: "paper", x0: 0, x1: 1, fillcolor: tint(color, op), line: { width: 0 }, layer: "below" });
			if (name) labelAnns.push(axis === "x"
				? { xref: "x", x: (a + b) / 2, yref: "paper", y: 1, text: name, showarrow: false, yanchor: "top", font: { color, size: 12 } }
				: { yref: "y", y: (a + b) / 2, xref: "paper", x: 0.5, text: name, showarrow: false, xanchor: "center", font: { color, size: 12 } });
		} else if (kind === "polar") {
			// A polar curve r = f(t) (t is θ; write θ or t).
			const fr = compileExpr(it.r as string);
			const tr = (it.t as unknown[] | undefined) ?? [0, "2pi"];
			const t0 = num(tr[0], env), t1 = num(tr[1], env);
			const ts = linspace(t0, t1, 600);
			const xs = ts.map((t) => finite(fr({ ...env, t }) * Math.cos(t))), ys = ts.map((t) => finite(fr({ ...env, t }) * Math.sin(t)));
			data.push({ type: "scatter", mode: "lines", x: xs, y: ys, line: { color, width, dash }, ...legend });
			inlineLabel(xs, ys, name, color, it.labelAt !== undefined ? Math.round(((num(it.labelAt, env) - t0) / (t1 - t0)) * 599) : undefined);
		} else if (kind === "polarregion") {
			// A polar region: r from r[0](θ) to r[1](θ), θ over t — shaded, outlined, named.
			const rr = (it.r as unknown[] | undefined) ?? [0, 1];
			const fin = compileExpr(rr[0] as string | number), fout = compileExpr(rr[1] as string | number);
			const tr = (it.t as unknown[] | undefined) ?? [0, "2pi"];
			const ts = linspace(num(tr[0], env), num(tr[1], env), 300);
			const outer = ts.map((t) => { const r = fout({ ...env, t }); return [r * Math.cos(t), r * Math.sin(t)]; });
			const inner = [...ts].reverse().map((t) => { const r = fin({ ...env, t }); return [r * Math.cos(t), r * Math.sin(t)]; });
			const poly = [...outer, ...inner, outer[0]!];
			data.push({ type: "scatter", mode: "lines", x: poly.map((q) => q[0]), y: poly.map((q) => q[1]), fill: "toself", fillcolor: tint(color, Math.min(0.35, Number(it.opacity ?? 0.25))), line: { color, width: 1.5, dash }, hoverinfo: "skip", ...legend });
			if (name && inlineable) {
				const tm = (ts[0]! + ts[ts.length - 1]!) / 2, rm = (fin({ ...env, t: tm }) + fout({ ...env, t: tm })) / 2;
				const at = Array.isArray(it.labelAt) ? pt(it.labelAt) : [rm * Math.cos(tm), rm * Math.sin(tm)];
				label(at[0], at[1], name, color, "center");
			}
		} else if (kind === "area" && (it.xleft !== undefined || it.xright !== undefined)) {
			// A type II region: x from xleft(y) to xright(y), y over "y".
			const fl = compileExpr((it.xleft as string | number | undefined) ?? 0), fr = compileExpr((it.xright as string | number | undefined) ?? 0);
			const [c0, c1] = Array.isArray(it.y) ? [num((it.y as unknown[])[0], env), num((it.y as unknown[])[1], env)] : dy;
			const ys = linspace(c0!, c1!, 200);
			const xs = [...ys.map((y) => finite(fr({ ...env, y }))), ...[...ys].reverse().map((y) => finite(fl({ ...env, y })))];
			const yy = [...ys, ...[...ys].reverse()];
			data.push({ type: "scatter", mode: "lines", x: [...xs, xs[0]], y: [...yy, yy[0]], fill: "toself", fillcolor: tint(color, Math.min(0.35, Number(it.opacity ?? 0.25))), line: { color, width: 1.5, dash }, hoverinfo: "skip", ...legend });
			if (name && inlineable) {
				const ym = (c0! + c1!) / 2;
				const at = Array.isArray(it.labelAt) ? pt(it.labelAt) : [(fl({ ...env, y: ym }) + fr({ ...env, y: ym })) / 2, ym];
				label(at[0], at[1], name, color, "center");
			}
		} else if (kind === "area") {
			// A filled region: under/between graphs ("y", "y2" over "x"), or a polygon ("points").
			const op = Math.min(0.35, Number(it.opacity ?? 0.25));
			let xs: (number | null)[], ys: (number | null)[];
			if (Array.isArray(it.points)) {
				const pts = (it.points as unknown[]).map(pt);
				xs = pts.map((q) => q[0]!); ys = pts.map((q) => q[1]!);
			} else {
				const f = compileExpr((it.y as string | number | undefined) ?? 0), g = compileExpr((it.y2 as string | number | undefined) ?? 0);
				const [a, b] = Array.isArray(it.x) ? [num((it.x as unknown[])[0], env), num((it.x as unknown[])[1], env)] : dx;
				const top = linspace(a!, b!, 200);
				xs = [...top, ...[...top].reverse()];
				ys = [...top.map((x) => finite(f({ ...env, x }))), ...[...top].reverse().map((x) => finite(g({ ...env, x })))];
			}
			data.push({ type: "scatter", mode: "lines", x: [...xs, xs[0]], y: [...ys, ys[0]], fill: "toself", fillcolor: tint(color, op), line: { color: it.outline === false ? "rgba(0,0,0,0)" : color, width: it.outline === false ? 0 : 1.5, dash }, hoverinfo: "skip", ...legend });
			if (name && inlineable) {
				const ok = xs.map((x, i) => [x, ys[i]]).filter((q): q is [number, number] => q[0] !== null && q[1] !== null);
				const at = Array.isArray(it.labelAt) ? pt(it.labelAt) : [ok.reduce((s, q) => s + q[0], 0) / ok.length, ok.reduce((s, q) => s + q[1], 0) / ok.length];
				label(at[0], at[1], name, color, "center");
			}
		} else if (kind === "rect") {
			// A box (block, cart, bar of a ladder), optionally rotated by "angle" degrees.
			const [cx, cy] = pt(it.center ?? [0, 0]);
			const w = num(it.w ?? 1, env), h = num(it.h ?? 1, env), ang = (num(it.angle ?? 0, env) * Math.PI) / 180;
			const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]]
				.map(([u, v]) => [cx! + u! * Math.cos(ang) - v! * Math.sin(ang), cy! + u! * Math.sin(ang) + v! * Math.cos(ang)]);
			data.push({ type: "scatter", mode: "lines", x: corners.map((q) => q[0]), y: corners.map((q) => q[1]), fill: it.fill === false ? undefined : "toself", fillcolor: tint(color, Number(it.opacity ?? 0.35)), line: { color, width: 1.5, dash }, hoverinfo: "skip", ...legend });
			if (name && inlineable) label(cx, cy, name, color, "center");
		} else if (kind === "circle") {
			const [cx, cy] = pt(it.center ?? [0, 0]);
			const r = num(it.r ?? 1, env);
			const ts = linspace(0, 2 * Math.PI, 200);
			const fill = it.fill === false ? {} : { fill: "toself", fillcolor: tint(color, Number(it.opacity ?? 0.15)) };
			data.push({ type: "scatter", mode: "lines", x: ts.map((t) => cx! + r * Math.cos(t)), y: ts.map((t) => cy! + r * Math.sin(t)), line: { color, width: 2, dash }, hoverinfo: "skip", ...fill, ...legend });
			if (name && inlineable) label(cx, cy! + r, name, color, "above");
		} else if (kind === "book") {
			// An exchange-style depth ladder: price levels down the y axis, size at
			// each level as a bar with its number printed in it, the cumulative
			// depth as a stepped outline, asks (red) above and bids (teal) below,
			// the mid price and spread marked between them, and "mine" orders
			// (the learner's own quotes) highlighted with their own labels.
			const side = (rows: unknown) => ((rows as unknown[][] | undefined) ?? []).map((r) => ({ p: num(r[0], env), q: num(r[1], env) })).filter((r) => Number.isFinite(r.p) && Number.isFinite(r.q));
			const asks = side(it.asks).sort((a, b) => a.p - b.p), bids = side(it.bids).sort((a, b) => b.p - a.p);
			const mine = ((it.mine as unknown[][] | undefined) ?? []).map((r) => ({ p: num(r[0], env), q: num(r[1], env), text: fillText(r[2] ?? "", env) }));
			const all = [...asks, ...bids, ...mine].map((r) => r.p).sort((a, b) => a - b);
			const gaps = all.slice(1).map((v, i) => v - all[i]!).filter((g) => g > 1e-12);
			const tick = it.tick !== undefined ? num(it.tick, env) : gaps.length ? Math.min(...gaps) : 1;
			const askC = (it.askColor as string | undefined) ?? "#dc2626", bidC = (it.bidColor as string | undefined) ?? "#0d9488", mineC = (it.mineColor as string | undefined) ?? "#7c3aed";
			const fmtQ = (q: number) => formatNumber(q);
			const ladder = (rows: { p: number; q: number }[], c: string, nm: string) => data.push({
				type: "bar", orientation: "h", x: rows.map((r) => r.q), y: rows.map((r) => r.p), width: tick * 0.85,
				marker: { color: tint(c, 0.55), line: { color: c, width: 1 } },
				text: rows.map((r) => fmtQ(r.q)), textposition: "inside", insidetextanchor: "start", textangle: 0, textfont: { color: ink, size: 12 }, constraintext: "none",
				hovertemplate: `${nm} %{x} @ %{y}<extra></extra>`, showlegend: false,
			});
			ladder(asks, askC, "ask"); ladder(bids, bidC, "bid");
			// Your order joins the back of the queue at its price: it sits after the
			// size already resting there, and it counts toward the depth outline.
			const restingAt = (p: number) => [...asks, ...bids].filter((r) => Math.abs(r.p - p) < tick / 2).reduce((a, r) => a + r.q, 0);
			const mineBase = mine.map((r) => restingAt(r.p));
			const midRef = asks.length && bids.length ? (asks[0]!.p + bids[0]!.p) / 2 : 0;
			const withMine = (rows: { p: number; q: number }[], isAsk: boolean) => {
				const extra = mine.filter((r) => (isAsk ? r.p > midRef : r.p < midRef));
				const out = rows.map((r) => ({ ...r }));
				for (const m of extra) {
					const hit = out.find((r) => Math.abs(r.p - m.p) < tick / 2);
					if (hit) hit.q += m.q; else out.push({ p: m.p, q: m.q });
				}
				return out.sort((a, b) => (isAsk ? a.p - b.p : b.p - a.p));
			};
			if (it.cumulative !== false) {
				// Stepped outline of total size available from the best price outward.
				const outline = (rows: { p: number; q: number }[], c: string, dir: 1 | -1) => {
					const xs: number[] = [], ys: number[] = [];
					let cum = 0;
					for (const r of rows) {
						const lo = r.p - (dir * tick) / 2, hi = r.p + (dir * tick) / 2;
						xs.push(cum); ys.push(lo);
						cum += r.q;
						xs.push(cum, cum); ys.push(lo, hi);
					}
					data.push({ type: "scatter", mode: "lines", x: xs, y: ys, line: { color: c, width: 1.5 }, hoverinfo: "skip", showlegend: false, fill: "tozerox", fillcolor: tint(c, 0.07) });
					// Say on the picture what the outline means, as one worked reading.
					const last = rows[rows.length - 1];
					if (last && it.depthLabels !== false) {
						const dec = Math.max(0, Math.ceil(-Math.log10(tick) - 1e-9));
						labelAnns.push({
							x: cum, y: last.p + (dir * tick) / 2, xref: "x", yref: "y", showarrow: false, xanchor: "right", yanchor: dir === 1 ? "bottom" : "top",
							text: `shaded = running total: ${dir === 1 ? "buying" : "selling"} ${cum.toLocaleString("en-US")} shares takes the price ${dir === 1 ? "up" : "down"} to ${last.p.toFixed(dec)}`,
							font: { color: c, size: 12 },
						});
					}
				};
				outline(withMine(asks, true), askC, 1); outline(withMine(bids, false), bidC, -1);
			}
			if (mine.length) {
				data.push({
					type: "bar", orientation: "h", x: mine.map((r) => r.q), base: mineBase, y: mine.map((r) => r.p), width: tick * 0.85,
					marker: { color: tint(mineC, 0.85), line: { color: mineC, width: 2 } }, text: mine.map((r) => fmtQ(r.q)), textposition: "inside", insidetextanchor: "start", textangle: 0, textfont: { color: "#ffffff", size: 12 }, constraintext: "none",
					hovertemplate: "yours %{x} @ %{y}<extra></extra>", showlegend: false,
				});
				for (const r of mine) if (r.text) labelAnns.push({ xref: "paper", x: 1, yref: "y", y: r.p, text: `◀ ${r.text}`, showarrow: false, xanchor: "right", font: { color: mineC, size: 12 }, bgcolor: mode === "dark" ? "rgba(17,24,39,0.7)" : "rgba(255,255,255,0.75)" });
			}
			const bestAsk = Math.min(...asks.map((r) => r.p), ...mine.filter((r) => bids.length && r.p > bids[0]!.p).map((r) => r.p));
			const bestBid = Math.max(...bids.map((r) => r.p), ...mine.filter((r) => asks.length && r.p < asks[0]!.p).map((r) => r.p));
			if (Number.isFinite(bestAsk) && Number.isFinite(bestBid) && it.mid !== false) {
				const mid = (bestAsk + bestBid) / 2;
				bookMid = mid;
				const dec = Math.max(0, Math.ceil(-Math.log10(tick) - 1e-9));
				shapes.push({ type: "line", name: "book-mid", xref: "paper", x0: 0, x1: 1, yref: "y", y0: mid, y1: mid, line: { color: ink, width: 1, dash: "dot" } });
				labelAnns.push({ xref: "paper", x: 1, yref: "y", y: mid, text: `mid ${Math.abs(mid / tick - Math.round(mid / tick)) < 1e-6 ? mid.toFixed(dec) : mid.toFixed(dec + 1)} · spread ${(bestAsk - bestBid).toFixed(dec)}`, showarrow: false, xanchor: "right", yanchor: "bottom", font: { color: ink, size: 12 } });
			}
			if (name && inlineable) labelAnns.push({ xref: "paper", x: 0, yref: "paper", y: 1, text: name, showarrow: false, xanchor: "left", yanchor: "bottom", font: { color: ink, size: 12 } });
			if (spec.ystep === undefined) bookTick = tick;
			if (all.length) bookSpan = [all[0]! - 1.6 * tick, all[all.length - 1]! + 1.6 * tick];
		} else if (kind === "bars") {
			// Bars at given positions: a histogram, a depth chart, a ladder of orders.
			const at = ((it.at as unknown[] | undefined) ?? []).map((v) => num(v, env));
			const size = ((it.size as unknown[] | undefined) ?? []).map((v) => num(v, env));
			const horiz = it.orientation === "h";
			const labels = (it.labels as unknown[] | undefined)?.map((l) => fillText(l, env));
			const colors = Array.isArray(it.colors) ? (it.colors as string[]) : undefined;
			data.push({
				type: "bar", orientation: horiz ? "h" : "v",
				x: horiz ? size : at, y: horiz ? at : size,
				width: it.width !== undefined ? num(it.width, env) : undefined,
				marker: { color: colors ?? tint(color, 0.75), line: { color: colors ?? color, width: 1 } },
				text: labels, textposition: (it.textposition as string | undefined) ?? "outside", textfont: { color: ink, size: 12 }, cliponaxis: false,
				hovertemplate: horiz ? "%{y}: %{x}<extra></extra>" : "%{x}: %{y}<extra></extra>",
				...legend,
			});
			if (name && inlineable && at.length) label(horiz ? 0 : at[0], horiz ? at[at.length - 1] : 0, name, color, horiz ? "right" : "above");
		} else if (kind === "measure") {
			// A dimension line: the distance between two points, named on the picture.
			const a = pt(it.from), b = pt(it.to);
			const head = { xref: "x", yref: "y", axref: "x", ayref: "y", showarrow: true, arrowhead: 2, arrowsize: 1, arrowwidth: 1.5, arrowcolor: color, text: "", standoff: 0, startstandoff: 0 };
			const mx = (a[0]! + b[0]!) / 2, my = (a[1]! + b[1]!) / 2;
			annotations.push({ ...head, x: a[0], y: a[1], ax: mx, ay: my }, { ...head, x: b[0], y: b[1], ax: mx, ay: my });
			const text = fillText(it.text ?? it.label, env);
			if (text) {
				const vertical = Math.abs(b[1]! - a[1]!) > Math.abs(b[0]! - a[0]!);
				label(mx, my, text, color, (it.anchor as string | undefined) ?? (vertical ? "right" : "above"), 13);
			}
		} else {
			throw new Error(`Unknown plot item kind "${kind}"`);
		}
	}

	const showAxes = spec.axes !== false;
	const axis = (r: number[] | undefined, title?: string) => ({
		range: r, gridcolor: grid, zerolinecolor: mode === "dark" ? "rgba(255,255,255,0.45)" : "rgba(0,0,0,0.45)", color: ink,
		...(title ? { title: { text: title, font: { size: 13 } } } : {}),
		...(showAxes ? {} : { visible: false, showgrid: false, zeroline: false }),
	});
	const shortLabel = (l?: string) => !l || l.trim().length <= 2;
	const equal = spec.equalAxes ?? (shortLabel(spec.xlabel) && shortLabel(spec.ylabel));
	const layout: Record<string, unknown> = threeD
		? { ...baseLayout, height: spec.height ?? 480, scene: scene3d(spec, xr, yr, zr, axis, data, sceneAnns, ink) }
		: {
			...baseLayout, bargap: 0.25, barmode: "overlay",
			xaxis: { ...axis(bookSpan && !xr ? undefined : dx, spec.xlabel), ...(spec.xstep ? { dtick: spec.xstep } : {}) },
			yaxis: { ...axis(bookSpan && !yr ? bookSpan : dy, spec.ylabel), ...(equal && !bookSpan ? { scaleanchor: "x", scaleratio: 1 } : {}), ...((spec.ystep ?? bookTick) ? { dtick: spec.ystep ?? bookTick } : {}) },
			annotations: [...annotations, ...tidyLabels(labelAnns, mode, ink, bookMid, dy, yr ?? bookSpan, xr ?? dx)],
			// A reference line drawn over the book's own mid line is a duplicate.
			shapes: bookMid === undefined ? shapes : shapes.filter((sh) => sh.name === "book-mid" || !(sh.type === "line" && sh.xref === "paper" && Math.abs(Number(sh.y0) - bookMid!) < 1e-9 && sh.y0 === sh.y1)),
		};
	return { data, layout, threeD };
}

/** Make on-picture labels readable and keep them from sitting on each other:
 *  hue-matched but contrast-adjusted text on a theme backdrop with a thin
 *  border in the item colour; labels at the same edge that would overlap are
 *  pushed apart; a reference line labelled at the book's mid is merged into
 *  the book's own mid label. */
function tidyLabels(anns: Record<string, unknown>[], mode: "light" | "dark", ink: string, bookMid: number | undefined, dy: number[], yr: number[] | undefined, dxr?: number[]): Record<string, unknown>[] {
	const spanX = dxr ? Math.abs(dxr[1]! - dxr[0]!) || 1 : 1;
	const bg = mode === "dark" ? "rgba(17,24,39,0.85)" : "rgba(255,255,255,0.9)";
	const span = yr ? Math.abs(yr[1]! - yr[0]!) : Math.abs(dy[1]! - dy[0]!) || 1;
	const out = anns.map((a): Record<string, unknown> => {
		const font = (a.font ?? {}) as { color?: string; size?: number };
		const c = font.color ?? ink;
		return { ...a, font: { ...font, color: c === ink ? ink : readable(c, mode) }, bgcolor: bg, bordercolor: c === ink ? "rgba(0,0,0,0)" : tint(c, 0.6), borderwidth: 1, borderpad: 2 };
	});
	// A separate "mid" line label at the book's mid duplicates the book's own.
	const kept = bookMid === undefined ? out : out.filter((a) => !(a.xref === "paper" && a.yref === "y" && a.xanchor === "right" && typeof a.y === "number" && Math.abs((a.y as number) - bookMid) < span * 0.01 && !/· spread/.test(String(a.text)) && /mid/i.test(String(a.text))));
	// Nudge labels that share an edge column and nearly the same height.
	const groups = new Map<string, Record<string, unknown>[]>();
	for (const a of kept) {
		if (typeof a.y !== "number" || a.yref !== "y") continue;
		const key = `${a.xref}:${a.xref === "paper" ? a.x : Math.round(Number(a.x) * 1000)}:${a.xanchor ?? ""}`;
		(groups.get(key) ?? groups.set(key, []).get(key)!).push(a);
	}
	for (const g of groups.values()) {
		g.sort((p, q) => (q.y as number) - (p.y as number));
		let lastShift = 0, lastY = Infinity;
		for (const a of g) {
			const gap = (lastY - (a.y as number)) / span; // fraction of the plot height
			if (gap < 0.045) { lastShift -= 18; a.yshift = Number(a.yshift ?? 0) + lastShift; } else lastShift = 0;
			lastY = a.y as number;
		}
	}
	// Data-anchored labels that land on top of each other: push the later one down.
	const placed: { x: number; y: number }[] = [];
	for (const a of kept) {
		if (a.xref !== "x" || a.yref !== "y" || a.showarrow === true || typeof a.x !== "number" || typeof a.y !== "number") continue;
		const nx = (a.x as number) / spanX, ny = (a.y as number) / span;
		let shift = Number(a.yshift ?? 0);
		for (let tries = 0; tries < 6 && placed.some((q) => Math.abs(q.x - nx) < 0.12 && Math.abs(q.y - (ny + shift / 400)) < 0.05); tries++) shift -= 18;
		a.yshift = shift;
		placed.push({ x: nx, y: ny + shift / 400 });
	}
	return kept;
}

/** The 3D scene: the textbook viewpoint (x toward you and to the left, y to
 *  the right, z up), axis titles, and with `"axes": "origin"` the textbook
 *  look — no box or grid, three arrows through the origin named x, y, z. */
function scene3d(spec: PlotSpec, xr: number[] | undefined, yr: number[] | undefined, zr: number[] | undefined,
	axis: (r: number[] | undefined, title?: string) => Record<string, unknown>, data: Record<string, unknown>[], anns: Record<string, unknown>[], ink: string): Record<string, unknown> {
	const eye = Array.isArray(spec.camera) && spec.camera.length === 3 ? spec.camera : spec.axes === "origin" ? [1.35, 0.6, 0.65] : [1.75, 0.75, 0.85];
	const base = { camera: { eye: { x: eye[0], y: eye[1], z: eye[2] }, up: { x: 0, y: 0, z: 1 } }, aspectmode: spec.equalAxes ? "data" : "cube", annotations: anns };
	if (spec.axes !== "origin") {
		return { ...base, xaxis: { ...axis(xr), title: spec.xlabel ?? "x" }, yaxis: { ...axis(yr), title: spec.ylabel ?? "y" }, zaxis: { ...axis(zr), title: spec.zlabel ?? "z" } };
	}
	const hide = { visible: false, showgrid: false, zeroline: false, showbackground: false };
	const ext = (r: number[] | undefined, d: number) => (r ? Math.max(Math.abs(r[0]!), Math.abs(r[1]!)) : d);
	const L = [ext(xr, 3), ext(yr, 3), ext(zr, 3)];
	const lo = [xr ? Math.min(0, xr[0]!) : 0, yr ? Math.min(0, yr[0]!) : 0, zr ? Math.min(0, zr[0]!) : 0];
	const hi = [xr ? xr[1]! : L[0]!, yr ? yr[1]! : L[1]!, zr ? zr[1]! : L[2]!];
	const names = [spec.xlabel ?? "x", spec.ylabel ?? "y", spec.zlabel ?? "z"];
	for (let a = 0; a < 3; a++) {
		const p0 = [0, 0, 0], p1 = [0, 0, 0];
		p0[a] = lo[a]!; p1[a] = hi[a]! * 1.08;
		data.push({ type: "scatter3d", mode: "lines", x: [p0[0], p1[0]], y: [p0[1], p1[1]], z: [p0[2], p1[2]], line: { color: ink, width: 3 }, hoverinfo: "skip", showlegend: false });
		const dir = [0, 0, 0]; dir[a] = 1;
		data.push({ type: "cone", x: [p1[0]], y: [p1[1]], z: [p1[2]], u: [dir[0]], v: [dir[1]], w: [dir[2]], anchor: "tip", sizemode: "absolute", sizeref: 0.06 * Math.max(...L), showscale: false, colorscale: [[0, ink], [1, ink]], hoverinfo: "skip" });
		const tip = [...p1]; tip[a] = p1[a]! * 1.06;
		anns.push({ x: tip[0], y: tip[1], z: tip[2], text: `<i>${names[a]}</i>`, showarrow: false, font: { color: ink, size: 16 } });
	}
	const pad = (r: number[] | undefined, a: number) => [Math.min(lo[a]!, r?.[0] ?? lo[a]!) * 1.1, (r?.[1] ?? hi[a]!) * 1.15];
	return { ...base, xaxis: { ...hide, range: pad(xr, 0) }, yaxis: { ...hide, range: pad(yr, 1) }, zaxis: { ...hide, range: pad(zr, 2) } };
}
