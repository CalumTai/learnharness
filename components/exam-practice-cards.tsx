"use client";

import { useEffect, useState } from "react";
import { FileTextIcon, FolderOpenIcon, GraduationCapIcon } from "lucide-react";
import { useServerEvent } from "@/components/server-events";
import { useOrchestration } from "@/components/folder-orchestration";
import { localDay, type PracticeState } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * LOCAL PATCH (practice-orchestrator): transcript cards for the Exam
 * Practice Orchestrator — open/print buttons for generated papers, answer
 * keys and marked scans, and a live weakness-map card.
 */

type PracticeFiles = { folder: string; paper: string; title: string; mode: "print" | "ipad"; files: { name: string; label: string }[] };
type Bridge = { practiceFile?: (req: { folder: string; paper: string; name: string; reveal?: boolean }) => Promise<{ ok?: boolean; error?: string }> };
const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { lh?: Bridge }).lh);

export function PracticeFilesCard({ part }: { part: { output?: unknown; state?: string } }) {
	const files = (part.output as { practiceFiles?: PracticeFiles } | undefined)?.practiceFiles;
	const [failure, setFailure] = useState("");
	if (!files) return part.state === "input-streaming" || part.state === "input-available"
		? <div className="my-2 text-xs text-muted-foreground">Preparing the PDF…</div> : null;
	const url = (name: string) => `/api/practice/file/${encodeURIComponent(files.folder)}/${encodeURIComponent(files.paper)}/${encodeURIComponent(name)}`;
	const open = async (name: string, reveal = false) => {
		setFailure("");
		const b = bridge();
		if (b?.practiceFile) {
			try { const r = await b.practiceFile({ folder: files.folder, paper: files.paper, name, reveal }); if (r?.error) setFailure(r.error); }
			catch (error) { setFailure((error as Error).message); }
			return;
		}
		window.open(url(name), "_blank", "noopener");
	};
	return (
		<div data-testid="practice-files" className="my-3 rounded-xl border border-amber-400/30 bg-card/60 p-3">
			<div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
				<FileTextIcon aria-hidden="true" className="size-3.5 text-amber-400" />
				<span className="normal-case tracking-normal text-foreground">{files.title}</span>
				{files.mode === "ipad" && <span className="normal-case tracking-normal text-muted-foreground/70">· iPad paper</span>}
			</div>
			<div className="mt-2 flex flex-wrap items-center gap-1.5">
				{files.files.map((f, i) => (
					<button key={f.name} type="button" onClick={() => void open(f.name)}
						className={cn("rounded-md px-2.5 py-1 text-xs transition-colors", i === 0 ? "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25" : "border border-border/60 text-muted-foreground hover:bg-accent hover:text-foreground")}>
						{f.label}
					</button>
				))}
				{bridge()?.practiceFile && (
					<button type="button" onClick={() => void open(files.files[0]!.name, true)} title="Show in Finder"
						className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
						<FolderOpenIcon aria-hidden="true" className="size-3.5" />Show in Finder
					</button>
				)}
			</div>
			{failure && <div role="alert" className="mt-2 text-xs text-destructive">{failure}</div>}
		</div>
	);
}

function scoreColor(score: number) {
	return score < 40 ? "bg-red-500/70" : score < 65 ? "bg-amber-500/70" : score < 85 ? "bg-lime-500/60" : "bg-emerald-500/70";
}

/** The weakness map + the next days of the plan, live from the server. */
export function PracticeMapCard({ chatId }: { chatId: string }) {
	const orchestration = useOrchestration();
	const folder = Object.entries(orchestration.folders).find(([, c]) => c.orchestratorChatId === chatId && c.role === "practice")?.[0];
	const [state, setState] = useState<PracticeState | null>(null);
	const [tick, setTick] = useState(0);
	useServerEvent("sources-changed", () => setTick((t) => t + 1));
	useEffect(() => {
		if (!folder) return;
		let live = true;
		void fetch(`/api/practice/${encodeURIComponent(folder)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((s) => { if (live && s) setState(s as PracticeState); }).catch(() => {});
		return () => { live = false; };
	}, [folder, tick]);
	if (!folder || !state || !state.topics.length) return null;
	const today = localDay();
	const days = state.exam?.date ? Math.round((Date.parse(`${state.exam.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
	const topics = [...state.topics].sort((a, b) => a.score - b.score);
	const plan = state.plan.filter((d) => d.date >= today).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
	return (
		<div data-testid="practice-map" className="my-3 rounded-xl border border-amber-400/30 bg-card/60 p-3">
			<div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
				<GraduationCapIcon aria-hidden="true" className="size-3.5 text-amber-400" />
				<span>Weakness map</span>
				{days !== null && <span className="normal-case tracking-normal text-muted-foreground/80">· {days > 0 ? `${days} day${days === 1 ? "" : "s"} to ${state.exam?.name ?? "the exam"}` : days === 0 ? "exam today" : "exam passed"}</span>}
			</div>
			<div className="mt-2 flex flex-col gap-1">
				{topics.map((t) => (
					<div key={t.id} className="flex items-center gap-2 text-xs" title={t.evidence}>
						<span className="w-44 shrink-0 truncate text-foreground">{t.title}</span>
						<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
							<div className={cn("h-full rounded-full", scoreColor(t.score))} style={{ width: `${Math.max(3, t.score)}%` }} />
						</div>
						<span className="w-7 shrink-0 text-right tabular-nums text-muted-foreground">{Math.round(t.score)}</span>
					</div>
				))}
			</div>
			{plan.length > 0 && (
				<div className="mt-3 border-t border-border/50 pt-2 text-xs">
					{plan.map((d) => (
						<div key={d.date} className="mt-1">
							<div className="text-muted-foreground">{d.date === today ? "Today" : d.date}</div>
							{d.items.map((i) => (
								<div key={i.id} className={cn("ml-2 flex gap-2", i.status === "done" && "text-muted-foreground line-through", i.status === "skipped" && "text-muted-foreground/60 line-through")}>
									<span className="w-12 shrink-0 text-muted-foreground">{i.kind}</span>
									<span className="flex-1 truncate text-foreground">{i.title}</span>
									<span className="shrink-0 tabular-nums text-muted-foreground">{i.minutes}m</span>
								</div>
							))}
						</div>
					))}
				</div>
			)}
		</div>
	);
}
