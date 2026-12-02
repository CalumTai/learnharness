/** Local patch (visual-plots): the ```plot fence spec compiler. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileExpr, compilePlot, defaultParams, parsePlotSpec } from "../components/plot-spec.ts";

describe("plot expressions", () => {
	it("handles precedence, unary minus, implicit products and constants", () => {
		assert.equal(compileExpr("-x^2")({ x: 3 }), -9);
		assert.equal(compileExpr("2x + 3(x+1)")({ x: 1 }), 8);
		assert.equal(compileExpr("3x^2+2x*y+y^2")({ x: 1, y: 2 }), 11);
		assert.ok(Math.abs(compileExpr("2pi")({}) - 2 * Math.PI) < 1e-12);
		assert.equal(compileExpr("xy")({ x: 2, y: 5 }), 10);
		assert.equal(compileExpr("atan2(1, 1)*4")({}), Math.PI);
		assert.equal(compileExpr("2^3^2")({}), 512);
	});
	it("rejects code", () => {
		assert.throws(() => compileExpr("alert(1)")({}));
		assert.throws(() => compileExpr("x; process.exit()"));
		assert.throws(() => compileExpr("foo")({}));
	});
});

describe("plot compile", () => {
	it("compiles a 2D SVD picture with params", () => {
		const spec = parsePlotSpec(JSON.stringify({
			params: { a: { min: 0, max: 3, value: 2 } },
			items: [
				{ kind: "curve", x: "cos(t)", y: "sin(t)", label: "unit circle" },
				{ kind: "curve", x: "a*cos(t)", y: "sin(t)" },
				{ kind: "vector", to: ["a", 0], label: "σ₁u₁" },
				{ kind: "levels", f: "x^2 + 4y^2", levels: [1, 4] },
			],
		}));
		const out = compilePlot(spec, defaultParams(spec));
		assert.equal(out.threeD, false);
		assert.equal(out.data.length, 4); // 2 curves + 2 level traces
		const ellipse = out.data[1] as { x: number[] };
		assert.ok(Math.abs(ellipse.x[0]! - 2) < 1e-9);
		const ann = (out.layout.annotations as { x: number }[]);
		assert.equal(ann[0]!.x, 2);
	});
	it("goes 3D for surfaces and parametric surfaces", () => {
		const spec = parsePlotSpec(JSON.stringify({ items: [
			{ kind: "surface", z: "x^2 - y^2" },
			{ kind: "surface", x: "cos(u)sin(v)", y: "sin(u)sin(v)", z: "cos(v)" },
			{ kind: "curve", x: "t", y: "0", z: "t^2", t: [-2, 2] },
			{ kind: "vector", to: [1, 0, 1] },
		] }));
		const out = compilePlot(spec, {});
		assert.equal(out.threeD, true);
		assert.ok("scene" in out.layout);
		assert.equal(out.data.filter((d) => d.type === "surface").length, 2);
	});
	it("passes raw plotly through and reports bad specs", () => {
		assert.equal(compilePlot(parsePlotSpec('{"data":[{"type":"scatter","x":[1],"y":[2]}]}'), {}).data.length, 1);
		assert.throws(() => parsePlotSpec("{}"));
		assert.throws(() => compilePlot(parsePlotSpec('{"items":[{"kind":"nope"}]}'), {}));
	});
});

describe("concrete plots (local patch)", () => {
	it("fills live values into labels", async () => {
		const { fillText, formatNumber, paramDecimals } = await import("../components/plot-spec.ts");
		assert.equal(fillText("ask = {100+da:2}", { da: 0.05 }), "ask = 100.05");
		assert.equal(fillText("break-even {100+c}", { c: 5 }), "break-even 105");
		assert.equal(fillText("{nope}", {}), "{nope}");
		assert.equal(formatNumber(0.1 + 0.2), "0.3");
		assert.equal(paramDecimals({ min: 0, max: 1, value: 0, step: 0.01 }), 2);
		assert.equal(paramDecimals({ min: 0, max: 60, value: 0, step: 1 }), 0);
	});
	it("draws labels on the picture and compiles the new kinds", () => {
		const spec = parsePlotSpec(JSON.stringify({
			xlabel: "shares", ylabel: "price ($)", xrange: [0, 700], yrange: [99.8, 100.2],
			params: { da: { min: 0.01, max: 0.1, value: 0.05, step: 0.01 } },
			items: [
				{ kind: "function", y: "100", label: "flat" },
				{ kind: "hline", y: 100, label: "mid" },
				{ kind: "band", axis: "y", from: 99.95, to: "100+da" },
				{ kind: "bars", orientation: "h", at: ["100+da"], size: [100], labels: ["YOU @ {100+da:2}"] },
				{ kind: "measure", from: [400, 100], to: [400, "100+da"], text: "δa = {da:2}" },
				{ kind: "area", y: "100.1", y2: "100", x: [0, 100], label: "region" },
				{ kind: "text", at: [300, 99.9], text: "hi", pointTo: [100, 100] },
				{ kind: "circle", center: [300, 100], r: 0.05 },
				{ kind: "rect", center: [500, 100], w: 50, h: 0.05, angle: 30 },
			],
		}));
		const out = compilePlot(spec, defaultParams(spec));
		const layout = out.layout as { annotations: { text: string }[]; shapes: unknown[]; yaxis: Record<string, unknown>; xaxis: { title?: { text: string } } };
		assert.equal(out.data.every((d) => d.showlegend !== true), true);
		const texts = layout.annotations.map((a) => a.text);
		for (const t of ["flat", "mid", "δa = 0.05", "region", "hi"]) assert.ok(texts.includes(t), t);
		assert.deepEqual((out.data.find((d) => d.type === "bar") as { text: string[] }).text, ["YOU @ 100.05"]);
		assert.equal(layout.shapes.length, 2);
		assert.equal(layout.xaxis.title?.text, "shares");
		assert.equal("scaleanchor" in layout.yaxis, false); // different units → no equal scaling
		assert.throws(() => compilePlot(parsePlotSpec('{"items":[{"kind":"surface","z":"x"},{"kind":"band","from":0,"to":1}]}'), {}));
	});
	it("ships a worked example in the teacher prompt that compiles", async () => {
		const { readFileSync } = await import("node:fs");
		const md = readFileSync(new URL("../src/agent/prompts/teacher/53-textbook-diagrams.md", import.meta.url), "utf8");
		const block = /```plot\n([\s\S]*?)\n```/.exec(md)![1]!;
		const spec = parsePlotSpec(block);
		assert.ok(compilePlot(spec, defaultParams(spec)).data.length >= 3);
	});
});

describe("order book ladder (local patch)", () => {
	it("queues your order behind resting size and marks mid and spread", () => {
		const spec = parsePlotSpec(JSON.stringify({ params: { da: { min: 0.01, max: 0.05, value: 0.02, step: 0.01 } }, items: [{
			kind: "book", tick: 0.01, asks: [[100.02, 300], [100.03, 100]], bids: [[99.98, 250]], mine: [["100+da", 100, "YOU @ {100+da:2}"]],
		}] }));
		const out = compilePlot(spec, defaultParams(spec));
		const mineBar = out.data.find((d) => d.hovertemplate === "yours %{x} @ %{y}<extra></extra>") as { base: number[] };
		assert.deepEqual(mineBar.base, [300]);
		const texts = (out.layout.annotations as { text: string }[]).map((a) => a.text);
		assert.ok(texts.includes("◀ YOU @ 100.02"));
		assert.ok(texts.includes("mid 100.00 · spread 0.04"));
		assert.equal((out.layout.yaxis as { dtick: number }).dtick, 0.01);
	});
});

describe("readable colours (local patch)", () => {
	it("normalises named colours, keeps fills faint and merges a duplicate mid line", () => {
		const spec = parsePlotSpec(JSON.stringify({ items: [
			{ kind: "band", axis: "y", from: 100, to: 100.02, color: "orange", opacity: 0.9, label: "δa" },
			{ kind: "book", tick: 0.01, asks: [[100.01, 4]], bids: [[99.99, 5]] },
			{ kind: "hline", y: 100, label: "mid S = $100.00", color: "black" },
		] }));
		const out = compilePlot(spec, {}, "dark");
		const shapes = out.layout.shapes as { fillcolor?: string; name?: string; type: string }[];
		const band = shapes.find((sh) => sh.type === "rect")!;
		assert.equal(band.fillcolor, "rgba(234,88,12,0.2)");
		assert.equal(shapes.filter((sh) => sh.type === "line").length, 1); // only the book's own mid line
		const texts = (out.layout.annotations as { text: string }[]).map((a) => a.text);
		assert.ok(!texts.includes("mid S = $100.00"));
		assert.ok(texts.some((t) => t.startsWith("mid 100.00")));
	});
});

describe("multivariable kinds (local patch)", () => {
	it("supports comparisons in expressions", () => {
		assert.equal(compileExpr("x^2 + y^2 <= 1 && y >= 0")({ x: 0.5, y: 0.5 }), 1);
		assert.equal(compileExpr("x^2 + y^2 <= 1 && y >= 0")({ x: 0.5, y: -0.5 }), 0);
		assert.equal(compileExpr("1 + cos(θ)")({ t: 0 }), 2);
	});
	it("compiles fields, regions, boxes and textbook 3D axes", () => {
		const two = compilePlot(parsePlotSpec(JSON.stringify({ items: [
			{ kind: "field", P: "-y", Q: "x", n: 5 },
			{ kind: "polar", r: "1+cos(θ)" },
			{ kind: "polarregion", r: [1, "1+cos(t)"], t: ["-pi/2", "pi/2"], label: "R" },
			{ kind: "area", xleft: "y^2", xright: "y+2", y: [-1, 2], label: "D" },
			{ kind: "curve", x: "cos(t)", y: "sin(t)", arrows: 3 },
		] })), {});
		assert.equal(two.threeD, false);
		const arrows = (two.layout.annotations as { showarrow?: boolean }[]).filter((a) => a.showarrow);
		assert.equal(arrows.length, 3);
		const three = compilePlot(parsePlotSpec(JSON.stringify({ axes: "origin", xrange: [0, 2], yrange: [0, 2], zrange: [0, 17], params: { m: { min: 1, max: 8, value: 2 } }, items: [
			{ kind: "boxes", f: "16 - x^2 - 2y^2", x: [0, 2], y: [0, 2], n: ["m", "m"], label: "sum ≈ {sum:2}" },
			{ kind: "surface", z: "1 - x^2 - y^2", where: "x^2 + y^2 <= 1", color: "orange", label: "dome" },
		] })), { m: 2 });
		assert.equal(three.threeD, true);
		const scene = three.layout.scene as { annotations: { text: string }[]; xaxis: { visible: boolean } };
		assert.equal(scene.xaxis.visible, false);
		const texts = scene.annotations.map((a) => a.text);
		assert.ok(texts.includes("sum ≈ 49.00"), texts.join("|")); // midpoint sum, 2×2 boxes: 15.25+13.25+11.25+9.25
		assert.ok(texts.includes("<i>x</i>") && texts.includes("dome"));
	});
});
