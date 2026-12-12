import fs from "node:fs";
import path from "node:path";
import { stores } from "./stores.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { PRACTICE_DIR, paperDir, practiceStore } from "../store/practice.ts";
import { practiceScopeOf } from "./practice.ts";
import { ipadPages, readIpadHandIn } from "./practice-ipad.ts";
import { scanPages, usedHeight, withGrid } from "./practice-bank.ts";
import { annotationSvg, type Annotation } from "./practice-render.ts";
import { cardsTex, compileTex, findPdflatex } from "./practice-latex.ts";
import { folderLineage } from "../core/orchestration.ts";
import { placementOf } from "../core/source-organization.ts";
import { cardLabel, MISTAKE_TYPES, shortId, type MistakeType, type QuestionCard } from "../core/practice.ts";
import { checkImageDimensions } from "../agent/tools/learner-image-dimensions.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";

/**
 * LOCAL PATCH (practice-cards): question cards. Every practised question
 * (or each self-contained part of it) becomes a card: the question, the
 * learner's handwriting cut to that part with the red marks on it, and the
 * model answer. Cards live in the practice folder's state; their images in
 * data/practice/<folder>/cards/. Drill tutors save them right before
 * conclude, the Exam Practice Orchestrator after marking a paper; a drill
 * problem concluded without cards gets a plain whole-problem card when the
 * cards are next listed.
 */

const now = () => new Date().toISOString();
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
const safeId = (id: string) => { if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid id."); return id; };

export const cardsDir = (folderId: string) => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, safeId(folderId), "cards");

/** The practice folder a chat belongs to: an Exam Practice Orchestrator's
 *  own folder, or the nearest practice folder above a drill. */
export function practiceFolderOfChat(chatId: string): string | null {
	const own = practiceScopeOf(chatId);
	if (own) return own.folderId;
	const state = orchestrationStore.read();
	const organization = stores.sourceOrganizationStore.read();
	const start = placementOf(organization, chatId)?.folderId ?? state.threads[chatId]?.folderId ?? null;
	if (!start) return null;
	const lineage = folderLineage(organization, start);
	for (let i = lineage.length - 1; i >= 0; i--) if (state.folders[lineage[i]!]?.role === "practice") return lineage[i]!;
	return null;
}

// ─── reading a drill ─────────────────────────────────────────────────────────

export interface WorkPage { bytes: Buffer; mime: string }

export interface DrillProblem {
	n: number;
	callId: string;
	statement: string;
	modelSolution: string;
	pages: WorkPage[];
	conclude?: { outcome?: string; verdict?: string; missClass?: string; at?: string };
	/** The tutor's message right after conclude. */
	feedback: string;
}

type Block = { type: string; id?: string; name?: string; arguments?: unknown; text?: string };
type Msg = { role: string; content?: unknown; customType?: string; details?: unknown; toolCallId?: string; isError?: boolean; timestamp?: number };

/** Every problem posed in a drill, in order, with the learner's handwritten
 *  pages (all submissions) and the conclusion. */
export function drillProblems(record: Pick<ChatRecord, "messages">): DrillProblem[] {
	const messages = record.messages as unknown as Msg[];
	const failed = new Set(messages.filter((m) => m.role === "toolResult" && m.isError).map((m) => m.toolCallId));
	const out: DrillProblem[] = [];
	const byCall = new Map<string, DrillProblem>();
	let concluded: DrillProblem | null = null;
	for (const m of messages) {
		if (m.role === "assistant" && Array.isArray(m.content)) {
			for (const b of m.content as Block[]) {
				if (b.type === "text" && concluded && b.text?.trim() && !concluded.feedback) concluded.feedback = b.text.trim();
				if (b.type !== "toolCall" || !b.id || failed.has(b.id)) continue;
				const a = (b.arguments ?? {}) as Record<string, unknown>;
				if (b.name === "problem" && typeof a.statement === "string") {
					const p: DrillProblem = { n: out.length + 1, callId: b.id, statement: a.statement, modelSolution: typeof a.modelSolution === "string" ? a.modelSolution : "", pages: [], feedback: "" };
					out.push(p); byCall.set(b.id, p); concluded = null;
				} else if (b.name === "conclude" && out.length) {
					const p = out.at(-1)!;
					p.conclude = { ...(typeof a.outcome === "string" ? { outcome: a.outcome } : {}), ...(typeof a.verdict === "string" ? { verdict: a.verdict } : {}), ...(typeof a.missClass === "string" ? { missClass: a.missClass } : {}), ...(typeof m.timestamp === "number" ? { at: new Date(m.timestamp).toISOString() } : {}) };
					concluded = p;
				}
			}
		} else if (m.role === "custom" && m.customType === "practice-thinking") {
			const d = (m.details ?? {}) as { problemCallId?: string; images?: { data?: string; mimeType?: string }[] };
			const p = d.problemCallId ? byCall.get(d.problemCallId) : undefined;
			for (const im of d.images ?? []) if (p && typeof im.data === "string") p.pages.push({ bytes: Buffer.from(im.data, "base64"), mime: im.mimeType ?? "image/png" });
		} else if (m.role === "custom" && m.customType === "practice-next") concluded = null;
	}
	return out;
}

// ─── images ──────────────────────────────────────────────────────────────────

/** A page of working cut to [top, bottom] (percent of the page height),
 *  with the red marks drawn on it, as a PNG. */
export async function markedCrop(page: WorkPage, annotations: Annotation[], top = 0, bottom = 100): Promise<Buffer> {
	const { width, height } = checkImageDimensions(page.bytes, page.mime);
	const vw = 1000, vh = (height / width) * vw;
	const t = Math.max(0, Math.min(100, top)), b = Math.max(t + 2, Math.min(100, bottom));
	const y0 = (vh * t) / 100, ch = Math.max(10, (vh * (b - t)) / 100);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 ${y0.toFixed(1)} ${vw} ${ch.toFixed(1)}" width="${vw}" height="${Math.round(ch)}"><rect y="${y0.toFixed(1)}" width="${vw}" height="${ch.toFixed(1)}" fill="#ffffff"/><image width="${vw}" height="${vh.toFixed(1)}" href="data:${page.mime};base64,${page.bytes.toString("base64")}"/>${annotationSvg(annotations, vw, vh)}</svg>`;
	const { Resvg } = await import("@resvg/resvg-js");
	return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: Math.min(1600, Math.max(600, width)) }, font: { loadSystemFonts: true } }).render().asPng());
}

// ─── saving ──────────────────────────────────────────────────────────────────

export interface CardInput {
	n?: number;
	part?: string;
	question: string;
	model_answer: string;
	marks: number;
	max: number;
	feedback: string;
	mistakes?: { type: string; note: string }[];
	work?: { page: number; top?: number; bottom?: number }[];
	topic_ids?: string[];
}

type Source = QuestionCard["source"];
const sameQuestion = (a: Source, b: Source) => a.kind === "drill" && b.kind === "drill" ? a.chatId === b.chatId && a.problem === b.problem
	: a.kind === "paper" && b.kind === "paper" ? a.paperId === b.paperId && a.n === b.n : false;

function removeImages(folderId: string, cards: QuestionCard[]) {
	for (const c of cards) for (const f of c.images) fs.rmSync(path.join(cardsDir(folderId), path.basename(f)), { force: true });
}

/** Write the cards of one question (replacing any it had). `pages` are the
 *  question's (or the whole hand-in's) work pages, numbered from 1;
 *  `defaultWork` is used for a card that names no pages. */
async function writeCards(folderId: string, source: Source, inputs: CardInput[], pages: WorkPage[], annotations: Annotation[], defaultWork: { page: number; top?: number; bottom?: number }[], topicIds: string[]): Promise<QuestionCard[]> {
	const dir = cardsDir(folderId);
	fs.mkdirSync(dir, { recursive: true });
	const made: QuestionCard[] = [];
	for (const input of inputs) {
		const id = shortId("card");
		const images: string[] = [];
		const regions = (input.work?.length ? input.work : defaultWork).filter((w) => w.page >= 1 && w.page <= pages.length);
		for (const [k, w] of regions.entries()) {
			const name = `${id}-${k + 1}.png`;
			fs.writeFileSync(path.join(dir, name), await markedCrop(pages[w.page - 1]!, annotations.filter((a) => a.page === w.page), w.top ?? 0, w.bottom ?? 100));
			images.push(name);
		}
		const part = input.part?.trim().replace(/^\(|\)$/g, "").toLowerCase();
		made.push({
			id, source, ...(part ? { part } : {}),
			question: input.question.trim(), modelAnswer: input.model_answer.trim(),
			marks: Math.max(0, Number(input.marks) || 0), max: Math.max(0, Number(input.max) || 0),
			feedback: clip(input.feedback.trim(), 1200),
			mistakes: (input.mistakes ?? []).map((m) => ({ type: ((MISTAKE_TYPES as readonly string[]).includes(m.type) ? m.type : "concept") as MistakeType, note: clip(m.note, 300) })),
			images, ...((input.topic_ids ?? topicIds).length ? { topicIds: input.topic_ids ?? topicIds } : {}), createdAt: now(),
		});
	}
	practiceStore.update(folderId, (s) => {
		const old = s.cards.filter((c) => sameQuestion(c.source, source));
		// Keep the learner's Again / Got it record across a re-save.
		for (const c of made) { const prev = old.find((o) => (o.part ?? "") === (c.part ?? "")) ?? (old.length === 1 ? old[0] : undefined); if (prev?.review) c.review = prev.review; }
		removeImages(folderId, old);
		s.cards = [...s.cards.filter((c) => !sameQuestion(c.source, source)), ...made];
	});
	return made;
}

const label = cardLabel;

function drillTopics(folderId: string, chatId: string): string[] {
	try { return practiceStore.read(folderId).plan.flatMap((d) => d.items).find((i) => i.sessionId === chatId)?.topicIds ?? []; }
	catch { return []; }
}

/** Drill tutor: the cards for one problem of this drill. */
export async function saveDrillCards(chatId: string, input: { problem?: number; cards: CardInput[]; annotations?: Annotation[] }): Promise<string> {
	const folderId = practiceFolderOfChat(chatId);
	if (!folderId) throw new Error("This drill is not inside an Exam Practice folder.");
	const record = stores.chatStore.getChat(chatId);
	if (!record) throw new Error("No such chat.");
	const problems = drillProblems(record);
	const p = input.problem ? problems.find((x) => x.n === input.problem) : problems.at(-1);
	if (!p) throw new Error(`No problem ${input.problem ?? ""} in this drill.`);
	if (!input.cards?.length) throw new Error("Give at least one card.");
	const made = await writeCards(folderId, { kind: "drill", chatId, title: record.title, problem: p.n }, input.cards, p.pages, input.annotations ?? [], p.pages.map((_, i) => ({ page: i + 1 })), drillTopics(folderId, chatId));
	return `Saved ${made.length} card(s) for problem ${p.n}: ${made.map((c) => `${label(c)} ${c.marks}/${c.max}, ${c.images.length} image(s)`).join("; ")}. The learner flips through them under Cards in the task panel.`;
}

/** Drill tutor: the learner's handwritten pages for a problem, with the
 *  percent grid for placing marks and cutting parts. */
export async function viewDrillWork(chatId: string, input: { problem?: number }): Promise<{ text: string; images: { data: string; mimeType: string }[] }> {
	const record = stores.chatStore.getChat(chatId);
	if (!record) throw new Error("No such chat.");
	const problems = drillProblems(record);
	const p = input.problem ? problems.find((x) => x.n === input.problem) : problems.at(-1);
	if (!p) throw new Error(`No problem ${input.problem ?? ""} in this drill.`);
	const images = await Promise.all(p.pages.slice(0, 6).map(async (pg) => ({ data: (await withGrid(pg.bytes, pg.mime)).toString("base64"), mimeType: "image/png" })));
	return { text: p.pages.length ? `Problem ${p.n}: ${p.pages.length} handwritten page(s) (1 = first submitted). Blue grid labels = percent of the page width (top) and height (left): use them for annotations (x, y) and for work regions (top, bottom).` : `Problem ${p.n} has no handwritten pages (typed answer only): save cards without work.`, images };
}

/** Exam Practice Orchestrator: cards for questions of a marked paper. The
 *  marks come from the attempt's annotations; each card names its pages
 *  (hand-in or scan page numbers, as in view_scan) and the part's band. */
export async function savePaperCards(chatId: string, input: { paper_id: string; attempt_id?: string; cards: CardInput[] }): Promise<string> {
	const scope = practiceScopeOf(chatId);
	if (!scope) throw new Error("This chat is not an Exam Practice Orchestrator.");
	const state = practiceStore.read(scope.folderId);
	const paper = state.papers.find((p) => p.id === input.paper_id);
	if (!paper) throw new Error(`No paper ${input.paper_id}.`);
	const attempt = input.attempt_id ? state.attempts.find((a) => a.id === input.attempt_id) : state.attempts.filter((a) => a.paperId === paper.id).at(-1);
	if (!attempt) throw new Error(`"${paper.title}" has no recorded attempt yet: call record_paper_attempt first.`);
	const annotations = (attempt.annotations ?? []) as Annotation[];
	let pages: WorkPage[] = [];
	let entries: ReturnType<typeof ipadPages> = [];
	const handIn = attempt.mode === "ipad" ? readIpadHandIn(scope.folderId, paper.id) : null;
	if (handIn) {
		entries = ipadPages(handIn);
		pages = entries.map((e) => ({ bytes: fs.readFileSync(e.file), mime: "image/png" }));
	} else for (const f of attempt.scan ?? []) for (const p of await scanPages(f, undefined, 130)) pages.push({ bytes: p.bytes, mime: p.mime });
	const byN = new Map<number, CardInput[]>();
	for (const c of input.cards) {
		if (!c.n || !paper.questions.some((q) => q.n === c.n)) throw new Error(`Each card needs n, a question number of "${paper.title}".`);
		byN.set(c.n, [...(byN.get(c.n) ?? []), c]);
	}
	const lines: string[] = [];
	for (const [n, cards] of byN) {
		const q = paper.questions.find((x) => x.n === n)!;
		const defaults = entries.flatMap((e, i) => (e.n === n ? [{ page: i + 1, top: 0, bottom: usedHeight(e, annotations.filter((a) => a.page === i + 1)) * 100 }] : []));
		const made = await writeCards(scope.folderId, { kind: "paper", paperId: paper.id, title: paper.title, n, attemptId: attempt.id }, cards, pages, annotations, defaults, q.topicIds);
		lines.push(`Q${n}: ${made.map((c) => `${label(c)} ${c.marks}/${c.max}`).join(", ")}`);
	}
	return `Saved question cards for "${paper.title}": ${lines.join("; ")}.`;
}

// ─── listing, fallback cards, review ─────────────────────────────────────────

/** Marks out of a tutor's message: "total 7.5/10", else "Problem 5: 5/10 (…)",
 *  else the sum of the first line's parts. */
export function marksFromFeedback(text: string): { marks: number; max: number } | null {
	const first = text.split("\n").find((l) => l.trim()) ?? "";
	const num = "(\\d+(?:\\.\\d+)?)\\s*/\\s*(\\d+(?:\\.\\d+)?)";
	const total = new RegExp(`total[:\\s]*(?:about\\s*)?${num}`, "i").exec(text.slice(0, 600));
	if (total) return { marks: Number(total[1]), max: Number(total[2]) };
	const lead = new RegExp(`^[^(]*?${num}`).exec(first.replace(/^#+\s*/, "").replace(/^[^:]*:\s*/, ""));
	if (lead) return { marks: Number(lead[1]), max: Number(lead[2]) };
	const all = [...first.matchAll(new RegExp(num, "g"))];
	if (!all.length) return null;
	return { marks: all.reduce((s, m) => s + Number(m[1]), 0), max: all.reduce((s, m) => s + Number(m[2]), 0) };
}

const MISS: Record<string, MistakeType> = { execution: "algebra", concept: "concept", conceptual: "concept", setup: "setup", careless: "careless", recall: "concept", incomplete: "incomplete", time: "time" };

/** Plain whole-problem cards for drill problems in the folder that were
 *  concluded without the tutor saving cards. */
export function fillDrillCards(folderId: string): number {
	const state = orchestrationStore.read();
	const organization = stores.sourceOrganizationStore.read();
	const drills = Object.entries(state.threads).filter(([id, t]) => t.drill && (() => {
		const at = placementOf(organization, id)?.folderId ?? t.folderId;
		return at ? folderLineage(organization, at).includes(folderId) : false;
	})()).map(([id]) => id);
	const have = practiceStore.read(folderId).cards;
	const add: QuestionCard[] = [];
	const dir = cardsDir(folderId);
	for (const chatId of drills) {
		const record = stores.chatStore.getChat(chatId);
		if (!record) continue;
		const topics = drillTopics(folderId, chatId);
		for (const p of drillProblems(record)) {
			if (!p.conclude) continue;
			const source = { kind: "drill" as const, chatId, title: record.title, problem: p.n };
			if (have.some((c) => sameQuestion(c.source, source))) continue;
			const id = shortId("card");
			fs.mkdirSync(dir, { recursive: true });
			const images = p.pages.map((pg, k) => { const name = `${id}-${k + 1}.${pg.mime === "image/jpeg" ? "jpg" : "png"}`; fs.writeFileSync(path.join(dir, name), pg.bytes); return name; });
			const m = marksFromFeedback(p.feedback) ?? { marks: p.conclude.outcome === "solved" ? 1 : 0, max: 1 };
			add.push({
				id, source, question: p.statement, modelAnswer: p.modelSolution, marks: m.marks, max: m.max,
				feedback: clip(p.conclude.verdict ?? "", 600),
				mistakes: p.conclude.missClass && m.marks < m.max ? [{ type: MISS[p.conclude.missClass] ?? "concept", note: "" }] : [],
				images, ...(topics.length ? { topicIds: topics } : {}), createdAt: p.conclude.at ?? now(),
			});
		}
	}
	if (add.length) practiceStore.update(folderId, (s) => {
		const fresh = add.filter((a) => !s.cards.some((c) => sameQuestion(c.source, a.source)));
		s.cards.push(...fresh);
	});
	return add.length;
}

export function reviewCard(folderId: string, id: string, result: "again" | "got"): QuestionCard {
	return practiceStore.update(folderId, (s) => {
		const c = s.cards.find((x) => x.id === id);
		if (!c) throw new Error(`No card ${id}.`);
		const r = c.review ?? { again: 0, got: 0 };
		c.review = { again: r.again + (result === "again" ? 1 : 0), got: r.got + (result === "got" ? 1 : 0), last: result, at: now() };
		return c;
	});
}

export const cardImageFile = (folderId: string, name: string) => {
	if (!/^[A-Za-z0-9_-]+\.(png|jpg)$/.test(name)) throw new Error("Not found.");
	return path.join(cardsDir(folderId), name);
};

// ─── PDF ─────────────────────────────────────────────────────────────────────

/** The given cards as a phone-sized PDF (A5, one card per page) in the
 *  folder's papers/_cards/. Returns the file name. */
export async function exportCardsPdf(folderId: string, ids: string[], opts: { hideAnswers?: boolean; title?: string } = {}): Promise<string> {
	if (!findPdflatex()) throw new Error("No LaTeX found (pdflatex). Install MacTeX, BasicTeX or TinyTeX.");
	const state = practiceStore.read(folderId);
	const cards = ids.map((id) => state.cards.find((c) => c.id === id)).filter((c): c is QuestionCard => !!c);
	if (!cards.length) throw new Error("No cards to export.");
	const files: Record<string, Buffer> = {};
	for (const c of cards) for (const f of c.images) { const p = path.join(cardsDir(folderId), path.basename(f)); if (fs.existsSync(p)) files[path.basename(f)] = fs.readFileSync(p); }
	const tex = (list: QuestionCard[], plain?: Set<string>) => cardsTex(list, { title: opts.title ?? "Question cards", hideAnswers: !!opts.hideAnswers, has: (f) => f in files, ...(plain ? { plain } : {}) });
	let pdf: Buffer;
	try { pdf = await compileTex(tex(cards), files); }
	catch {
		// Find the cards whose maths won't typeset and show those as source text.
		const plain = new Set<string>();
		for (const c of cards) {
			const mine = Object.fromEntries(c.images.map((f) => path.basename(f)).filter((f) => f in files).map((f) => [f, files[f]!]));
			try { await compileTex(tex([c]), mine); } catch { plain.add(c.id); }
		}
		pdf = await compileTex(tex(cards, plain), files);
	}
	const dir = paperDir(folderId, "_cards");
	fs.mkdirSync(dir, { recursive: true });
	for (const old of fs.readdirSync(dir)) if (/^cards-.*\.pdf$/.test(old)) fs.rmSync(path.join(dir, old), { force: true });
	const name = `cards-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}.pdf`;
	fs.writeFileSync(path.join(dir, name), pdf);
	return name;
}
