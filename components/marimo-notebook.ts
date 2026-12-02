/**
 * Local patch (marimo-notebooks): turn a ```marimo fence into a runnable
 * marimo notebook and a marimo.app link that runs it in the browser
 * (WebAssembly/Pyodide, no Python server). Pure; marimo-inline.tsx draws it.
 *
 * The fence body is plain Python cells separated by lines of `# ---`
 * (or `# %%`). Each cell becomes one reactive marimo cell; `import marimo
 * as mo` is added when missing. A full notebook file (`import marimo` +
 * `app = marimo.App(...)`) is passed through untouched.
 */
import { compressToEncodedURIComponent } from "./lz-compress.ts";

export const CELL_SEPARATOR = /^\s*#\s*(?:-{3,}|%%).*$/m;

export function splitCells(source: string): string[] {
	return source
		.split(/^\s*#\s*(?:-{3,}|%%).*$/m)
		.map((c) => c.replace(/^\s*\n/, "").replace(/\s+$/, ""))
		.filter((c) => c.trim().length > 0);
}

const indent = (code: string) => code.split("\n").map((l) => (l.length ? `    ${l}` : l)).join("\n");

/** Build marimo's notebook file format from cells. marimo re-derives each
 *  cell's inputs and outputs from its code, so the stub signatures are fine. */
export function buildNotebook(source: string, title?: string): string {
	if (/^\s*import marimo\b/m.test(source) && /marimo\.App\(/.test(source)) return source;
	const cells = splitCells(source);
	const hasMo = cells.some((c) => /^\s*import marimo as mo\b/m.test(c));
	if (!hasMo) cells.unshift("import marimo as mo");
	const appArgs = [`width="medium"`, ...(title ? [`app_title=${JSON.stringify(title)}`] : [])].join(", ");
	return [
		"import marimo",
		"",
		`__generated_with = "0.0.0"`,
		`app = marimo.App(${appArgs})`,
		"",
		...cells.map((c) => `@app.cell(hide_code=True)\ndef _():\n${indent(c)}\n    return\n`),
		`if __name__ == "__main__":\n    app.run()\n`,
	].join("\n");
}

/** marimo.app link: read-only app view with the code hidden; the notebook
 *  rides in the URL hash (lz-string), so it never reaches marimo's server. */
export function marimoUrl(notebook: string, opts: { edit?: boolean } = {}): string {
	const q = new URLSearchParams(opts.edit ? {} : { embed: "true", "show-chrome": "false", mode: "read", "include-code": "false" });
	return `https://marimo.app/${q.size ? `?${q.toString()}` : ""}#code/${compressToEncodedURIComponent(notebook)}`;
}
