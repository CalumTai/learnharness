"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import { cardLabel, cardSource, localDay, MISTAKE_TYPES, type QuestionCard } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * LOCAL PATCH (practice-cards): the question-card flipper. Full window, one
 * card at a time: a quiet grey line, the question, the learner's marked
 * handwriting, the key points, the model answer. ← → flip, Esc closes.
 * Styled like the task panel: prose for the content, small grey mono meta,
 * thin rules, no colour but the red marks on the handwriting.
 */

const LABEL = "text-xs uppercase tracking-widest text-muted-foreground/70";
const PREFS = "lh.questionCards.prefs";

type Prefs = { hide: boolean; topic: string; when: "all" | "today" | "week"; mistake: string; lost: boolean };
const DEFAULT_PREFS: Prefs = { hide: false, topic: "", when: "all", mistake: "", lost: false };

type Bridge = { practiceFile?: (req: { folder: string; paper: string; name: string; reveal?: boolean }) => Promise<{ ok?: boolean; error?: string }> };
const bridge = (): Bridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { lh?: Bridge }).lh);

const fmt = (n: number) => String(Math.round(n * 10) / 10);

export function QuestionCards({ folder }: { folder: string }) {
	const router = useRouter();
	const [cards, setCards] = useState<QuestionCard[] | null>(null);
	const [topics, setTopics] = useState<{ id: string; title: string }[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
	const [index, setIndex] = useState(0);
	const [shown, setShown] = useState(false);
	const [exporting, setExporting] = useState(false);
	const scroller = useRef<HTMLElement>(null);

	useEffect(() => { try { setPrefs({ ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS) ?? "{}") }); } catch { /* private mode */ } }, []);
	const setPref = useCallback(<K extends keyof Prefs>(key: K, value: Prefs[K]) => setPrefs((p) => {
		const next = { ...p, [key]: value };
		try { localStorage.setItem(PREFS, JSON.stringify(next)); } catch { /* private mode */ }
		return next;
	}), []);

	useEffect(() => {
		let live = true;
		void fetch(`/api/practice/${encodeURIComponent(folder)}/cards`, { cache: "no-store" })
			.then(async (r) => { const body = await r.json(); if (!r.ok) throw new Error(body?.error ?? "Could not load the cards."); return body; })
			.then((b: { cards: QuestionCard[]; topics: { id: string; title: string }[] }) => { if (live) { setCards(b.cards); setTopics(b.topics); } })
			.catch((e: Error) => { if (live) setError(e.message); });
		return () => { live = false; };
	}, [folder]);

	const list = useMemo(() => {
		if (!cards) return [];
		const today = localDay();
		const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 6);
		const from = prefs.when === "today" ? today : prefs.when === "week" ? localDay(weekAgo) : "";
		return [...cards]
			.filter((c) => !prefs.topic || c.topicIds?.includes(prefs.topic))
			.filter((c) => !from || localDay(new Date(c.createdAt)) >= from)
			.filter((c) => !prefs.mistake || c.mistakes.some((m) => m.type === prefs.mistake))
			.filter((c) => !prefs.lost || c.marks < c.max)
			.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.part ?? "").localeCompare(b.part ?? ""));
	}, [cards, prefs]);

	const card = list[Math.min(index, Math.max(0, list.length - 1))];
	useEffect(() => { setIndex(0); }, [prefs.topic, prefs.when, prefs.mistake, prefs.lost]);
	useEffect(() => { setShown(false); scroller.current?.scrollTo({ top: 0 }); }, [card?.id]);

	const close = useCallback(() => { if (window.history.length > 1) router.back(); else router.push("/"); }, [router]);
	const go = useCallback((d: number) => setIndex((i) => Math.max(0, Math.min(list.length - 1, i + d))), [list.length]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null;
			if (t && (t.tagName === "SELECT" || t.tagName === "INPUT" || t.isContentEditable)) return;
			if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
			else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
			else if (e.key === "Escape") { e.preventDefault(); close(); }
			else if (e.key === " " && prefs.hide) { e.preventDefault(); setShown((s) => !s); }
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [go, close, prefs.hide]);

	const review = useCallback(async (c: QuestionCard, result: "again" | "got") => {
		setError(null);
		try {
			const r = await fetch(`/api/practice/${encodeURIComponent(folder)}/cards`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: c.id, result }) });
			const body = await r.json();
			if (!r.ok) throw new Error(body?.error ?? "Could not save.");
			setCards((all) => all && all.map((x) => (x.id === c.id ? body as QuestionCard : x)));
			go(1);
		} catch (e) { setError((e as Error).message); }
	}, [folder, go]);

	const exportPdf = useCallback(async () => {
		if (!list.length) return;
		setError(null); setExporting(true);
		try {
			const r = await fetch(`/api/practice/${encodeURIComponent(folder)}/cards`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: list.map((c) => c.id), hideAnswers: prefs.hide }) });
			const body = await r.json();
			if (!r.ok) throw new Error(body?.error ?? "Could not export.");
			const b = bridge();
			if (b?.practiceFile) { const o = await b.practiceFile({ folder, paper: body.paper, name: body.name }); if (o?.error) throw new Error(o.error); }
			else window.open(`/api/practice/file/${encodeURIComponent(folder)}/${encodeURIComponent(body.paper)}/${encodeURIComponent(body.name)}`, "_blank", "noopener");
		} catch (e) { setError((e as Error).message); }
		finally { setExporting(false); }
	}, [folder, list, prefs.hide]);

	const select = "h-7 rounded-md border border-border/60 bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground focus:outline-none";
	const quiet = "rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
	const answerVisible = !prefs.hide || shown;

	return (
		<div data-testid="question-cards" className="fixed inset-0 z-50 flex flex-col bg-background">
			<header className="flex h-15 shrink-0 items-center gap-2 border-b border-border px-5">
				<span className={cn(LABEL, "mr-2")}>Question cards</span>
				<select aria-label="Topic" className={cn(select, "max-w-44")} value={prefs.topic} onChange={(e) => setPref("topic", e.target.value)}>
					<option value="">All topics</option>
					{topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
				</select>
				<select aria-label="When" className={select} value={prefs.when} onChange={(e) => setPref("when", e.target.value as Prefs["when"])}>
					<option value="all">Any day</option>
					<option value="today">Today</option>
					<option value="week">Last 7 days</option>
				</select>
				<select aria-label="Mistake" className={select} value={prefs.mistake} onChange={(e) => setPref("mistake", e.target.value)}>
					<option value="">Any mistake</option>
					{MISTAKE_TYPES.map((m) => <option key={m} value={m}>{m}</option>)}
				</select>
				<button type="button" aria-pressed={prefs.lost} onClick={() => setPref("lost", !prefs.lost)} className={cn(quiet, prefs.lost && "bg-accent text-foreground")}>Lost marks</button>
				<span className="flex-1" />
				<button type="button" role="switch" aria-checked={prefs.hide} onClick={() => setPref("hide", !prefs.hide)} className={cn(quiet, "flex items-center gap-2")}>
					<span className={cn("relative h-3.5 w-6 rounded-full transition-colors", prefs.hide ? "bg-muted-foreground/80" : "bg-muted")}>
						<span className={cn("absolute top-0.5 size-2.5 rounded-full bg-background transition-all", prefs.hide ? "left-3" : "left-0.5")} />
					</span>
					Hide answers
				</button>
				<button type="button" onClick={() => void exportPdf()} disabled={!list.length || exporting} className={cn(quiet, "disabled:opacity-40")}>{exporting ? "Exporting…" : "Export PDF"}</button>
				<button type="button" onClick={close} title="Close (Esc)" aria-label="Close" className="ml-1 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-4" /></button>
			</header>

			<main ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
				{error && <div role="alert" className="mx-auto max-w-3xl px-6 pt-4 text-xs text-destructive">{error}</div>}
				{!cards && !error && <div className="mx-auto max-w-3xl px-6 pt-10 text-xs text-muted-foreground/70">Loading…</div>}
				{cards && !list.length && <div className="mx-auto max-w-3xl px-6 pt-10 text-xs text-muted-foreground/70">{cards.length ? "No cards match." : "No cards yet. They appear as drills and papers are marked."}</div>}
				{card && (
					<article key={card.id} className="mx-auto max-w-3xl px-6 pb-16 pt-8">
						<div className="flex items-baseline gap-2 text-xs text-muted-foreground/70">
							<span>{cardSource(card)} · {cardLabel(card)}</span>
							<span className={cn("tabular-nums", card.marks < card.max ? "text-foreground" : "")}>{fmt(card.marks)}/{fmt(card.max)}</span>
							<span className="flex-1" />
							<span>{new Date(card.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
							{card.review && <span>· {card.review.last === "again" ? "again" : "got it"}</span>}
						</div>
						<div className="lh-prose mt-3"><HostMarkdown text={card.question} /></div>

						<section className="mt-6 border-t border-border pt-4">
							<div className={LABEL}>Your work</div>
							{card.images.length ? (
								<div className="mt-3 flex flex-col gap-3">
									{card.images.map((f) => (
										// eslint-disable-next-line @next/next/no-img-element
										<img key={f} alt="Your handwriting with the marks" src={`/api/practice/${encodeURIComponent(folder)}/cards/${encodeURIComponent(f)}`} className="w-full rounded-md border border-border/60 bg-white" />
									))}
								</div>
							) : <div className="mt-2 text-xs text-muted-foreground/70">No handwriting.</div>}
							{(card.mistakes.some((m) => m.note) || card.feedback) && (
								<ul className="mt-3 flex flex-col gap-1 font-prose text-[15px] leading-6 text-muted-foreground">
									{card.mistakes.filter((m) => m.note).map((m, i) => <li key={i}><span className="mr-2 text-xs text-muted-foreground/60">{m.type}</span>{m.note}</li>)}
									{!card.mistakes.some((m) => m.note) && card.feedback && <li className="[&_p]:my-0"><HostMarkdown text={card.feedback} /></li>}
								</ul>
							)}
						</section>

						<section className="mt-6 border-t border-border pt-4">
							<div className={LABEL}>Model answer</div>
							{answerVisible
								? <div className="lh-prose mt-3"><HostMarkdown text={card.modelAnswer || "_No model answer saved._"} /></div>
								: <button type="button" onClick={() => setShown(true)} className={cn(quiet, "mt-2 -ml-2")}>Show answer <span className="text-muted-foreground/50">space</span></button>}
						</section>
					</article>
				)}
			</main>

			{card && (
				<footer className="flex h-14 shrink-0 items-center gap-2 border-t border-border px-5">
					<button type="button" onClick={() => go(-1)} disabled={index === 0} title="Previous (←)" aria-label="Previous" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"><ChevronLeftIcon className="size-4" /></button>
					<span className="w-16 text-center text-xs tabular-nums text-muted-foreground/70">{Math.min(index, list.length - 1) + 1} / {list.length}</span>
					<button type="button" onClick={() => go(1)} disabled={index >= list.length - 1} title="Next (→)" aria-label="Next" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"><ChevronRightIcon className="size-4" /></button>
					<span className="flex-1" />
					<button type="button" onClick={() => void review(card, "again")} className={cn("rounded-md border border-border/60 px-3 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground", card.review?.last === "again" && "border-foreground/40 text-foreground")}>Again</button>
					<button type="button" onClick={() => void review(card, "got")} className={cn("rounded-md border border-border/60 px-3 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground", card.review?.last === "got" && "border-foreground/40 text-foreground")}>Got it</button>
				</footer>
			)}
		</div>
	);
}
