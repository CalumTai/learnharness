"use client";
/**
 * Local patch (marimo-notebooks): renders a ```marimo fence as a live
 * notebook — real Python (numpy, scipy, pandas, matplotlib) running in the
 * page through marimo.app's WebAssembly runtime, with marimo's reactive
 * sliders. The notebook travels in the URL hash, so marimo's server never
 * sees it; the first run downloads Python (~10–20 s), later ones are cached.
 * Needs internet. The iframe is sandboxed without top navigation.
 */
import { useEffect, useMemo, useState } from "react";
import { ExternalLinkIcon, CodeIcon, RotateCwIcon } from "lucide-react";
import { buildNotebook, marimoUrl } from "@/components/marimo-notebook";

export function MarimoInline({ source, meta, incomplete }: { source: string; meta?: string; incomplete?: boolean }) {
	const title = /title="([^"]*)"/.exec(meta ?? "")?.[1];
	const height = Math.min(1400, Math.max(240, Number(/height=(\d+)/.exec(meta ?? "")?.[1] ?? 520)));
	const notebook = useMemo(() => (incomplete ? "" : buildNotebook(source, title)), [source, title, incomplete]);
	const [showCode, setShowCode] = useState(false);
	// The notebook's Python arrives over the network; marimo's page can't tell
	// us (cross-origin) when it is ready, so after a while say what a blank
	// frame means and offer a reload instead of leaving a silent white box.
	const [reloadKey, setReloadKey] = useState(0);
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		if (incomplete) return;
		setSlow(false);
		const t = setTimeout(() => setSlow(true), 25_000);
		return () => clearTimeout(t);
	}, [incomplete, reloadKey]);

	if (incomplete) {
		return (
			<div data-testid="md-marimo" className="my-4 flex items-center gap-2 rounded-md border p-4 text-sm text-muted-foreground" aria-busy="true">
				<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2" />
				Writing a live notebook…
			</div>
		);
	}
	return (
		<div data-testid="md-marimo" className="my-4 w-full overflow-hidden rounded-md border">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
				<span className="font-medium text-foreground">{title ?? "Live notebook"}</span>
				<span>Python running in this page (marimo) · first run takes a few seconds</span>
				<span className="ml-auto flex items-center gap-3">
					<button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setShowCode((v) => !v)}>
						<CodeIcon className="size-3.5" /> {showCode ? "Hide code" : "Show code"}
					</button>
					<a className="inline-flex items-center gap-1 hover:text-foreground" href={marimoUrl(notebook, { edit: true })} target="_blank" rel="noreferrer noopener">
						<ExternalLinkIcon className="size-3.5" /> Open and edit in browser
					</a>
				</span>
			</div>
			<iframe
				key={reloadKey}
				title={title ?? "Live notebook"}
				src={marimoUrl(notebook)}
				loading="lazy"
				className="block w-full resize-y bg-white"
				style={{ height }}
				sandbox="allow-scripts allow-same-origin allow-downloads allow-forms allow-popups allow-popups-to-escape-sandbox"
				allow="clipboard-write"
			/>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
				<span>
					{slow
						? "Still blank? Python is still downloading, or the internet connection is slow or blocked. Try reload, or open it in your browser."
						: "Starting Python in the page (needs internet; 10–30 s the first time)…"}
				</span>
				<button type="button" className="ml-auto inline-flex items-center gap-1 hover:text-foreground" onClick={() => setReloadKey((k) => k + 1)}>
					<RotateCwIcon className="size-3.5" /> Reload notebook
				</button>
			</div>
			{showCode && <pre className="max-h-96 overflow-auto border-t p-3 font-mono text-xs whitespace-pre">{source}</pre>}
		</div>
	);
}
