/** Local patch (marimo-notebooks): ```marimo fences become marimo.app notebooks. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("marimo notebooks (local patch)", () => {
	it("wraps cells into a marimo notebook and keeps the source in the URL hash", async () => {
		const { buildNotebook, marimoUrl, splitCells } = await import("../components/marimo-notebook.ts");
		assert.deepEqual(splitCells("a = 1\n# ---\nb = a + 1\n# %%\nb"), ["a = 1", "b = a + 1", "b"]);
		const nb = buildNotebook("x = mo.ui.slider(0, 1)\nx", "Demo");
		assert.match(nb, /^import marimo$/m);
		assert.match(nb, /app = marimo\.App\(width="medium", app_title="Demo"\)/);
		assert.match(nb, /def _\(\):\n {4}import marimo as mo\n {4}return/);
		assert.match(nb, /def _\(\):\n {4}x = mo\.ui\.slider\(0, 1\)\n {4}x\n {4}return/);
		const full = "import marimo\napp = marimo.App()\n";
		assert.equal(buildNotebook(full), full);
		const url = marimoUrl(nb);
		assert.ok(url.startsWith("https://marimo.app/?embed=true&show-chrome=false&mode=read&include-code=false#code/"));
		assert.ok(!url.split("#")[0]!.includes("slider"));
		assert.ok(marimoUrl(nb, { edit: true }).startsWith("https://marimo.app/#code/"));
	});
	it("ships a live-notebook example in the teacher prompt", async () => {
		const { readFileSync } = await import("node:fs");
		const md = readFileSync(new URL("../src/agent/prompts/teacher/54-live-notebooks.md", import.meta.url), "utf8");
		assert.match(md, /```marimo title="[^"]+"/);
	});
});
