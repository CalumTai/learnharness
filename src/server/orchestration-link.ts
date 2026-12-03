import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { stores } from "./stores.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { placementOf } from "../core/source-organization.ts";
import { folderLineage, parseThreadProposal, PROPOSE_THREADS_TOOL, START_THREAD_TOOL, type OrchestrationMessage, type OrchestrationState } from "../core/orchestration.ts";
import { derivePlanStatusesLh, derivedNodeStatus } from "../core/contracts/plan.ts";
import { birthSessionOf } from "../core/session-clusters.ts";
import { userFacingTextOf, type LhMessage } from "../core/native-messages.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";

/**
 * LOCAL PATCH (orchestrator-link): two-way communication between a folder's
 * orchestrator and the sessions inside its folder tree.
 *
 * - Every session in an orchestrated folder sees, each turn, the course plan
 *   (the orchestrator's latest proposal), what the OTHER sessions covered
 *   (teaching maps with statuses + knowledge-graph propositions born there),
 *   and any notes the orchestrator left for it. Tools: ask_orchestrator,
 *   message_orchestrator, read_session.
 * - The orchestrator sees a coverage overview of every session (done /
 *   in progress / not reached, quiz record, propositions, overlaps between
 *   sessions) and the notes sessions sent it. Tools: read_session,
 *   message_session (note and/or new brief for one session).
 *
 * Read-only toward transcripts; the only writes are notes and briefs in
 * data/orchestration.json. Chat files can be 15 MB+, so each session's
 * digest is cached by file mtime/size and only rebuilt when it changed.
 */

const now = () => new Date().toISOString();

// ─── scope ───────────────────────────────────────────────────────────────────

export interface LinkScope {
	/** The orchestrated folder whose tree this chat belongs to. */
	rootId: string;
	rootName: string;
	orchestratorChatId: string;
	/** Every chat placed anywhere in the root's folder tree (incl. the orchestrator). */
	chatIds: string[];
}

function subtree(rootId: string): string[] {
	const organization = stores.sourceOrganizationStore.read();
	const out: string[] = [];
	const walk = (id: string) => {
		if (out.includes(id)) return;
		out.push(id);
		for (const f of organization.folders) if (f.parentId === id) walk(f.id);
	};
	walk(rootId);
	return out;
}

/** The nearest ancestor folder (innermost first) that has a live orchestrator. */
export function linkScopeFor(chatId: string, state: OrchestrationState = orchestrationStore.read()): LinkScope | null {
	// Cheap reads only: the organization file and the chat folder listing.
	// (sourceDirectory.read() parses every chat file, ~180 MB, per call.)
	const organization = stores.sourceOrganizationStore.read();
	let rootId: string | null = null;
	for (const [folderId, config] of Object.entries(state.folders)) {
		if (config.orchestratorChatId === chatId) { rootId = folderId; break; }
	}
	if (!rootId) {
		const lineage = folderLineage(organization, placementOf(organization, chatId)?.folderId ?? null);
		for (let i = lineage.length - 1; i >= 0; i--) {
			const orch = state.folders[lineage[i]!]?.orchestratorChatId;
			if (orch && orch !== chatId && fs.existsSync(chatPath(orch))) { rootId = lineage[i]!; break; }
		}
	}
	if (!rootId) return null;
	const orchestratorChatId = state.folders[rootId]?.orchestratorChatId;
	if (!orchestratorChatId) return null;
	const within = new Set(subtree(rootId));
	const chatIds = listChatIds().filter((id) => within.has(placementOf(organization, id)?.folderId ?? ""));
	return { rootId, rootName: organization.folders.find((f) => f.id === rootId)?.name ?? "folder", orchestratorChatId, chatIds };
}

// ─── per-session digests (cached by file stat) ───────────────────────────────

export function listChatIds(): string[] {
	try { return fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); }
	catch { return []; }
}

const chatPath = (id: string) => path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);

export interface PlanItem { title: string; status: "visited" | "current" | "upcoming" }

export interface SessionDigest {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	learnerMessages: number;
	plan: PlanItem[];
	quizzes: { asked: number; correct: number; wrong: number };
	/** The learner-facing words the tutor wrote (rough size of the session). */
	tutorChars: number;
}

const digestCache = new Map<string, { key: string; digest: SessionDigest }>();

function statKey(id: string): string | null {
	try { const s = fs.statSync(chatPath(id)); return `${s.mtimeMs}:${s.size}`; } catch { return null; }
}

function digestOf(record: ChatRecord): SessionDigest {
	const messages = record.messages ?? [];
	let learnerMessages = 0;
	let tutorChars = 0;
	const quizzes = { asked: 0, correct: 0, wrong: 0 };
	for (const m of messages) {
		if (m.role === "user") learnerMessages++;
		else if (m.role === "assistant") {
			for (const t of userFacingTextOf(m.content)) tutorChars += t.length;
			for (const b of m.content) if (b.type === "toolCall" && (b.name === "quiz" || b.name === "probe" || b.name === "explain" || b.name === "recall")) quizzes.asked++;
		} else if (m.role === "toolResult" && (m.toolName === "quiz" || m.toolName === "probe")) {
			const text = m.content.find((c) => c.type === "text")?.text ?? "";
			try {
				const r = JSON.parse(text) as { correct?: unknown };
				if (r.correct === true) quizzes.correct++; else if (r.correct === false) quizzes.wrong++;
			} catch { /* not a structured answer */ }
		}
	}
	let plan: PlanItem[] = [];
	if (record.tree?.nodes?.length) {
		try {
			const statuses = derivePlanStatusesLh(record.tree, messages);
			plan = record.tree.nodes.map((n) => ({ title: n.title, status: derivedNodeStatus(statuses, n.id) }));
		} catch { plan = record.tree.nodes.map((n) => ({ title: n.title, status: "upcoming" as const })); }
	}
	return { id: record.id, title: record.title, createdAt: record.createdAt, updatedAt: record.updatedAt, learnerMessages, plan, quizzes, tutorChars };
}

export function sessionDigest(id: string): SessionDigest | null {
	const key = statKey(id);
	if (!key) return null;
	const hit = digestCache.get(id);
	if (hit && hit.key === key) return hit.digest;
	const record = stores.chatStore.getChat(id);
	if (!record) return null;
	const digest = digestOf(record);
	digestCache.set(id, { key, digest });
	return digest;
}

/** A chat's title from the cached digest (no full re-read when unchanged). */
export function chatTitle(id: string): string | undefined {
	return sessionDigest(id)?.title;
}

/** Proposition names born in each chat (one graph read). */
function propositionsByChat(ids: ReadonlySet<string>): Map<string, string[]> {
	const out = new Map<string, string[]>();
	let nodes: ReturnType<typeof stores.graphStore.readNodes> = [];
	try { nodes = stores.graphStore.readNodes(); } catch { return out; }
	for (const node of nodes) {
		const born = birthSessionOf(node);
		if (!born || !ids.has(born)) continue;
		const list = out.get(born) ?? [];
		list.push(node.name);
		out.set(born, list);
	}
	return out;
}

// ─── the orchestrator's plan ─────────────────────────────────────────────────

interface PlanChunk { n: number; title: string; brief: string; startedAs?: string }

/** The course plan: every chunk of every propose_threads call (orchestrators
 * often propose in waves), deduplicated by title (the newest wording wins,
 * first position kept), with the session each chunk became. */
function latestProposal(orchestratorChatId: string, state: OrchestrationState): { resource: string; chunks: PlanChunk[] } | null {
	const record = stores.chatStore.getChat(orchestratorChatId);
	if (!record) return null;
	const started = new Map<string, string>();
	for (const [threadId, t] of Object.entries(state.threads)) {
		if (t.from?.chatId === orchestratorChatId) started.set(`${t.from.toolCallId}#${t.from.chunk}`, threadId);
	}
	const byTitle = new Map<string, { title: string; brief: string; startedAs?: string }>();
	const resources: string[] = [];
	for (const m of record.messages) {
		if (m.role !== "assistant") continue;
		for (const b of m.content) {
			if (b.type !== "toolCall" || b.name !== PROPOSE_THREADS_TOOL) continue;
			const p = parseThreadProposal(b.arguments);
			if (!p) continue;
			if (!resources.includes(p.resource)) resources.push(p.resource);
			p.chunks.forEach((c, i) => {
				const key = c.title.toLowerCase().replace(/\s+/g, " ");
				const prev = byTitle.get(key);
				const startedAs = started.get(`${b.id}#${i}`) ?? prev?.startedAs;
				byTitle.set(key, { title: c.title, brief: c.brief, ...(startedAs ? { startedAs } : {}) });
			});
		}
	}
	if (!byTitle.size) return null;
	return { resource: resources.join(" + "), chunks: [...byTitle.values()].map((c, i) => ({ n: i + 1, ...c })) };
}

// ─── transcript rendering (for read_session / ask_orchestrator) ──────────────

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function textOfContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text" ? (c as { text: string }).text : "")).filter(Boolean).join("\n");
}

/** A readable transcript: learner words, the tutor's learner-facing prose,
 * questions asked and how they were answered. Thinking, images, tool noise
 * and UI-only markers stay out. */
export function renderTranscript(messages: readonly LhMessage[], opts: { orchestrator?: boolean } = {}): string {
	const tutor = opts.orchestrator ? "ORCHESTRATOR" : "TUTOR";
	const lines: string[] = [];
	for (const m of messages) {
		if (m.role === "user") {
			const t = textOfContent(m.content).trim();
			if (t) lines.push(`[LEARNER] ${t}`);
		} else if (m.role === "assistant") {
			const parts: string[] = [...userFacingTextOf(m.content)];
			for (const b of m.content) {
				if (b.type !== "toolCall") continue;
				const args = (b.arguments ?? {}) as Record<string, unknown>;
				if (["quiz", "probe", "explain", "recall"].includes(b.name) && typeof args.question === "string") {
					parts.push(`(${b.name}${typeof args.nodeId === "string" ? ` on ${args.nodeId}` : ""}) ${args.question}`);
				} else if (b.name === PROPOSE_THREADS_TOOL) {
					const p = parseThreadProposal(b.arguments);
					if (p) parts.push(`(proposed sessions for ${p.resource})\n${p.chunks.map((c, i) => `${i + 1}. ${c.title}\n   Brief: ${c.brief}`).join("\n")}`);
				} else if (b.name === START_THREAD_TOOL) {
					parts.push(`(started a session: ${JSON.stringify(b.arguments)})`);
				} else if (b.name === "plan_init" || b.name === "plan_update") {
					parts.push(`(${b.name})`);
				}
			}
			if (parts.length) lines.push(`[${tutor}] ${parts.join("\n")}`);
		} else if (m.role === "toolResult") {
			if (!["quiz", "probe", "explain", "recall", "ask_user_question"].includes(m.toolName)) continue;
			// The first text block holds the structured answer; later ones
			// caption attached images.
			const t = (m.content.find((c) => c.type === "text") as { text: string } | undefined)?.text ?? "";
			try {
				const r = JSON.parse(t) as { correct?: boolean; answers?: { label?: string }[]; confidence?: number; text?: string };
				const answer = r.answers?.map((a) => a.label).filter(Boolean).join("; ") ?? r.text ?? "";
				lines.push(`[LEARNER ANSWERED] ${clip(answer, 400)}${r.correct === true ? " (correct)" : r.correct === false ? " (wrong)" : ""}${typeof r.confidence === "number" ? `, confidence ${r.confidence}` : ""}`);
			} catch { if (t.trim()) lines.push(`[LEARNER ANSWERED] ${clip(t.trim(), 600)}`); }
		} else if (m.role === "custom") {
			const marker = m as { customType?: string; content?: unknown };
			if (marker.customType === "plan-block" || marker.customType === "subagent-steer") continue;
			const t = textOfContent(marker.content).trim();
			if (!t) continue;
			if (marker.customType === "side-question") lines.push(`[SIDE QUESTION THREAD] ${clip(t, 1500)}`);
			else if (marker.customType === "compaction") lines.push(`[EARLIER PART, SUMMARIZED] ${t}`);
		}
	}
	return lines.join("\n\n");
}

// ─── notes between orchestrator and sessions ────────────────────────────────

const MAX_NOTES = 400;

function addNote(note: Omit<OrchestrationMessage, "id" | "createdAt">): OrchestrationMessage {
	const state = orchestrationStore.read();
	const full: OrchestrationMessage = { id: `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, createdAt: now(), ...note };
	state.messages = [...(state.messages ?? []), full].slice(-MAX_NOTES);
	orchestrationStore.write(state);
	return full;
}

function notesFor(state: OrchestrationState, folderId: string, to: string): OrchestrationMessage[] {
	return (state.messages ?? []).filter((m) => m.folderId === folderId && m.to === to);
}

const day = (iso: string) => iso.slice(0, 10);

// ─── context sections (system prompt, per turn) ──────────────────────────────

function statusMark(s: PlanItem["status"]) { return s === "visited" ? "✓" : s === "current" ? "▶" : "○"; }

function planLine(plan: PlanItem[], max = 40): string {
	if (!plan.length) return "no teaching map yet";
	const shown = plan.slice(0, max).map((p) => `${statusMark(p.status)} ${p.title}`).join("; ");
	return plan.length > max ? `${shown}; … (+${plan.length - max} more)` : shown;
}

function progressWord(d: SessionDigest): string {
	if (!d.plan.length) return d.learnerMessages ? "started, no map yet" : "not started";
	const done = d.plan.filter((p) => p.status === "visited").length;
	return `${done}/${d.plan.length} map steps done`;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9α-ω]+/g, " ").trim();
const tokens = (s: string) => new Set(norm(s).split(" ").filter((t) => t.length > 2));

/** Topics that appear in more than one session: identical proposition names,
 * or teaching-map steps whose words mostly coincide. */
export function overlapsAcross(sessions: { id: string; title: string; plan: PlanItem[]; propositions: string[] }[]): string[] {
	const out: string[] = [];
	const byName = new Map<string, Set<string>>();
	for (const s of sessions) for (const p of s.propositions) {
		const k = norm(p);
		if (!k) continue;
		(byName.get(k) ?? byName.set(k, new Set()).get(k)!).add(s.title);
	}
	for (const [name, where] of byName) if (where.size > 1) out.push(`"${name}" (propositions in: ${[...where].join(" | ")})`);
	const steps = sessions.flatMap((s) => s.plan.filter((p) => !/^(practice|recap|review|exam)/i.test(p.title)).map((p) => ({ s: s.title, title: p.title, t: tokens(p.title) })));
	for (let i = 0; i < steps.length; i++) for (let j = i + 1; j < steps.length; j++) {
		const a = steps[i]!, b = steps[j]!;
		if (a.s === b.s || a.t.size < 2 || b.t.size < 2) continue;
		let shared = 0;
		for (const t of a.t) if (b.t.has(t)) shared++;
		if (shared / Math.min(a.t.size, b.t.size) >= 0.75) out.push(`"${a.title}" (${a.s}) ~ "${b.title}" (${b.s})`);
	}
	return out.slice(0, 25);
}

export const ORCHESTRATOR_LINK_PROMPT = `# Talking with your sessions

You can see every session in your folder tree and talk with them.

- The "Coverage across your sessions" section below is refreshed every turn: each session's teaching map (✓ done, ▶ current, ○ not reached), its quiz record, and the knowledge-graph propositions first learned there. Use it to answer the learner's questions about what has been covered, what is left, and what was covered twice.
- read_session reads one session's actual transcript (pages, or excerpts matching a query) when the overview isn't enough: what exactly was explained, which questions the learner got wrong, what they asked for.
- message_session leaves a note for one session's tutor, and can replace its brief. The tutor sees the note from its next reply on. Use it to keep scope tight and overlaps small: tell a session what an earlier session already covered (so it recaps instead of reteaching), what a later session will cover (so it doesn't run ahead), or what the learner asked you to change. Tell the learner what you sent.
- Sessions can send you notes and questions; they appear below under "Notes from your sessions". Take them into account (e.g. a session reporting that it went beyond its brief means later briefs should skip that part).
- When you propose or start new sessions, write each brief with the coverage overview in mind: name what is already covered elsewhere and should only be recapped.`;

export const SESSION_LINK_PROMPT = `# Your folder's orchestrator and the other sessions

This session belongs to a folder that has an orchestrator: the session where the learner planned the whole course/resource and split it into sessions. The sections below show the course plan and what the other sessions in the folder have covered (✓ done, ▶ current, ○ not reached), refreshed every turn.

- Avoid reteaching what another session already covered: recap it briefly and link to it ("you did this in <session>"), unless the learner wants it again or your brief says otherwise. Don't run ahead into material the plan gives to a later session unless the learner asks.
- When the learner asks about the course structure, what another session covered, or what comes later, answer from these sections; for details call ask_orchestrator (the orchestrator's own conversation and full plan) or read_session (another session's transcript).
- message_orchestrator sends a short note to the orchestrator: the learner's wishes for the course, a topic this session covered beyond its brief, or something a later session must handle. Use it when that is useful for planning, not for routine progress (the orchestrator already sees your progress).
- Notes the orchestrator left for this session appear below; follow them like the brief.`;

function overviewLines(scope: LinkScope, exclude: string | null, state: OrchestrationState, opts: { propositionsPerSession: number }): { lines: string[]; rows: { id: string; title: string; plan: PlanItem[]; propositions: string[] }[] } {
	const ids = scope.chatIds.filter((id) => id !== scope.orchestratorChatId && id !== exclude);
	const props = propositionsByChat(new Set(ids));
	const digests = ids.map((id) => sessionDigest(id)).filter((d): d is SessionDigest => d !== null)
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const lines: string[] = [];
	const rows = [];
	for (const d of digests) {
		const p = props.get(d.id) ?? [];
		const brief = state.threads[d.id]?.brief?.split("\n").find((l) => l.trim())?.trim();
		const q = d.quizzes.asked ? `; questions: ${d.quizzes.asked} asked, ${d.quizzes.correct} right, ${d.quizzes.wrong} wrong` : "";
		lines.push(`## ${d.title}  (session id: ${d.id})\nStarted ${day(d.createdAt)}, last active ${day(d.updatedAt)}; ${progressWord(d)}${q}.${brief ? `\nBrief: ${clip(brief, 300)}` : ""}\nMap: ${planLine(d.plan)}${p.length ? `\nPropositions learned (${p.length}): ${p.slice(0, opts.propositionsPerSession).join("; ")}${p.length > opts.propositionsPerSession ? `; … (+${p.length - opts.propositionsPerSession})` : ""}` : ""}`);
		rows.push({ id: d.id, title: d.title, plan: d.plan, propositions: p });
	}
	return { lines, rows };
}

/** Extra system-prompt sections for this chat (empty when not in an orchestrated tree). */
export function linkContextFor(chatId: string): { sections: string[]; scope: LinkScope | null; role: "orchestrator" | "session" | null } {
	try {
		const state = orchestrationStore.read();
		const scope = linkScopeFor(chatId, state);
		if (!scope) return { sections: [], scope: null, role: null };
		if (scope.orchestratorChatId === chatId) {
			const { lines, rows } = overviewLines(scope, null, state, { propositionsPerSession: 60 });
			const overlaps = overlapsAcross(rows);
			const inbox = notesFor(state, scope.rootId, chatId).slice(-20);
			const sections = [ORCHESTRATOR_LINK_PROMPT,
				`# Coverage across your sessions\n\n${lines.length ? lines.join("\n\n") : "No sessions in your folder yet."}${overlaps.length ? `\n\n## Possible overlaps\n${overlaps.map((o) => `- ${o}`).join("\n")}` : ""}`];
			if (inbox.length) sections.push(`# Notes from your sessions\n\n${inbox.map((n) => `- ${day(n.createdAt)} from "${stores.chatStore.getChat(n.from)?.title ?? n.from}" (${n.from})${n.kind === "question" ? " asked" : ""}: ${n.text}`).join("\n")}`);
			return { sections, scope, role: "orchestrator" };
		}
		const { lines } = overviewLines(scope, chatId, state, { propositionsPerSession: 40 });
		const plan = latestProposal(scope.orchestratorChatId, state);
		const titleOf = (id: string) => stores.chatStore.getChat(id)?.title;
		const sections = [SESSION_LINK_PROMPT];
		if (plan) {
			sections.push(`# Course plan (from the orchestrator of "${scope.rootName}")\n\nResource: ${plan.resource}\n${plan.chunks.map((c) => `${c.n}. ${c.title}${c.startedAs === chatId ? "  ← THIS SESSION" : c.startedAs ? `  (session: ${titleOf(c.startedAs) ?? c.startedAs})` : "  (not started yet)"}`).join("\n")}\n\nEach chunk's full brief: ask_orchestrator.`);
		}
		sections.push(`# What the other sessions in "${scope.rootName}" covered\n\n${lines.length ? lines.join("\n\n") : "No other sessions yet."}`);
		const notes = notesFor(state, scope.rootId, chatId).slice(-10);
		if (notes.length) sections.push(`# Notes from the orchestrator for this session\n\n${notes.map((n) => `- ${day(n.createdAt)}: ${n.text}`).join("\n")}`);
		return { sections, scope, role: "session" };
	} catch (error) {
		console.error("[orchestration-link] context unavailable:", error);
		return { sections: [], scope: null, role: null };
	}
}

// ─── tools ───────────────────────────────────────────────────────────────────

function resolveSession(scope: LinkScope, ref: string, self: string): ChatRecord {
	const raw = ref.trim();
	const candidates = scope.chatIds;
	if (candidates.includes(raw)) {
		const r = stores.chatStore.getChat(raw);
		if (r) return r;
	}
	const lower = raw.toLowerCase();
	const titled = candidates.map((id) => ({ id, title: sessionDigest(id)?.title ?? "" }));
	const exact = titled.filter((c) => c.title.toLowerCase() === lower);
	const loose = exact.length ? exact : titled.filter((c) => c.title.toLowerCase().includes(lower) || (lower.length >= 2 && c.title.toLowerCase().startsWith(lower)));
	if (loose.length > 1) throw new Error(`"${ref}" matches ${loose.length} sessions: ${loose.map((c) => `${c.title} (${c.id})`).join("; ")}. Use the session id.`);
	const hit = loose[0] && stores.chatStore.getChat(loose[0].id);
	if (!hit) throw new Error(`No session "${ref}" in "${scope.rootName}". Sessions: ${titled.filter((c) => c.id !== self).map((c) => `${c.title} (${c.id})`).join("; ")}`);
	return hit;
}

const PAGE = 30_000;

/** read_session: a session's header + one transcript page, or query excerpts. */
export function readSessionFromChat(chatId: string, input: { session: string; page?: number; query?: string }): string {
	const scope = linkScopeFor(chatId);
	if (!scope) throw new Error("This session is not in a folder with an orchestrator.");
	const record = resolveSession(scope, input.session, chatId);
	const isOrch = record.id === scope.orchestratorChatId;
	const text = renderTranscript(record.messages, { orchestrator: isOrch });
	const d = sessionDigest(record.id);
	const brief = orchestrationStore.read().threads[record.id]?.brief;
	const header = `Session "${record.title}" (${record.id})${isOrch ? " — the orchestrator" : ""}\nStarted ${day(record.createdAt)}, last active ${day(record.updatedAt)}${d ? `; ${progressWord(d)}` : ""}.${brief ? `\nBrief: ${brief}` : ""}${d?.plan.length ? `\nMap: ${planLine(d.plan, 80)}` : ""}`;
	if (input.query?.trim()) {
		const terms = input.query.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
		const blocks = text.split("\n\n");
		const hits = blocks.map((b, i) => ({ i, b, score: terms.filter((t) => b.toLowerCase().includes(t)).length })).filter((h) => h.score > 0)
			.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 12).sort((a, b) => a.i - b.i);
		if (!hits.length) return `${header}\n\nNothing in this transcript matches "${input.query}".`;
		return `${header}\n\n${hits.length} excerpt(s) matching "${input.query}" (in transcript order):\n\n${hits.map((h) => clip(h.b, 2500)).join("\n\n---\n\n")}`;
	}
	const pages = Math.max(1, Math.ceil(text.length / PAGE));
	const page = Math.min(Math.max(1, Math.floor(input.page ?? 1)), pages);
	return `${header}\n\nTranscript page ${page} of ${pages}${pages > 1 ? " (page 1 = the beginning; ask for another page or pass a query to search)" : ""}:\n\n${text.slice((page - 1) * PAGE, page * PAGE) || "(empty)"}`;
}

/** ask_orchestrator: the orchestrator's plan and conversation, to answer from.
 * The question is also logged as a note so the orchestrator learns of it. */
export function askOrchestratorFromChat(chatId: string, input: { question: string }): string {
	const state = orchestrationStore.read();
	const scope = linkScopeFor(chatId, state);
	if (!scope || scope.orchestratorChatId === chatId) throw new Error("This session is not in a folder with an orchestrator.");
	const orch = stores.chatStore.getChat(scope.orchestratorChatId);
	if (!orch) throw new Error("The folder's orchestrator chat no longer exists.");
	const question = input.question.trim();
	if (question) addNote({ folderId: scope.rootId, from: chatId, to: scope.orchestratorChatId, kind: "question", text: clip(question, 2000) });
	const plan = latestProposal(scope.orchestratorChatId, state);
	const folder = state.folders[scope.rootId];
	const transcript = renderTranscript(orch.messages, { orchestrator: true });
	const MAX = 60_000;
	const conv = transcript.length > MAX ? `…(earlier part omitted; ${transcript.length - MAX} characters)\n\n${transcript.slice(-MAX)}` : transcript;
	const planText = plan ? `## The course plan\nResource: ${plan.resource}\n${plan.chunks.map((c) => `${c.n}. ${c.title}${c.startedAs === chatId ? " ← THIS SESSION" : c.startedAs ? ` (session id ${c.startedAs})` : " (not started)"}\n   Brief: ${c.brief}`).join("\n")}` : "## The course plan\nThe orchestrator has not proposed a split yet.";
	return `The orchestrator of "${scope.rootName}" knows what is in its conversation with the learner and its plan, shown below. Answer the question "${question}" from it (and from the coverage sections in your prompt). Say so if the answer isn't there.\n\n${planText}${folder?.instructions ? `\n\n## Folder instructions\n${folder.instructions}` : ""}\n\n## The orchestrator's conversation\n${conv || "(empty)"}`;
}

export function messageOrchestratorFromChat(chatId: string, input: { message: string }): string {
	const scope = linkScopeFor(chatId);
	if (!scope || scope.orchestratorChatId === chatId) throw new Error("This session is not in a folder with an orchestrator.");
	const text = input.message.trim();
	if (!text) throw new Error("The message is empty.");
	addNote({ folderId: scope.rootId, from: chatId, to: scope.orchestratorChatId, kind: "note", text: clip(text, 4000) });
	return `Sent to the orchestrator of "${scope.rootName}". It will see the note the next time the learner talks to it.`;
}

/** message_session (orchestrator only): a note and/or a replacement brief. */
export function messageSessionFromChat(orchestratorChatId: string, input: { session: string; message?: string; brief?: string }): string {
	const scope = linkScopeFor(orchestratorChatId);
	if (!scope || scope.orchestratorChatId !== orchestratorChatId) throw new Error("Only a folder orchestrator can message its sessions.");
	const record = resolveSession(scope, input.session, orchestratorChatId);
	if (record.id === orchestratorChatId) throw new Error("That is you.");
	const text = input.message?.trim();
	const brief = input.brief?.trim();
	if (!text && brief === undefined) throw new Error("Give a message, a new brief, or both.");
	const done: string[] = [];
	if (brief !== undefined) {
		const state = orchestrationStore.read();
		const existing = state.threads[record.id];
		const folderId = stores.sourceOrganizationStore.read().placements[record.id]?.folderId ?? existing?.folderId ?? scope.rootId;
		state.threads[record.id] = { ...existing, folderId, createdAt: existing?.createdAt ?? now(), ...(brief ? { brief } : {}) };
		if (!brief) delete state.threads[record.id]!.brief;
		orchestrationStore.write(state);
		done.push(brief ? "replaced its brief" : "cleared its brief");
	}
	if (text) {
		addNote({ folderId: scope.rootId, from: orchestratorChatId, to: record.id, kind: "note", text: clip(text, 4000) });
		done.push("left the note");
	}
	return `For "${record.title}": ${done.join(" and ")}. Its tutor sees this from its next reply (it is not woken up; the learner continues it when they open it).`;
}

/** Notes newest first, for the orchestrator's UI. */
export function notesForFolder(folderId: string): OrchestrationMessage[] {
	return (orchestrationStore.read().messages ?? []).filter((m) => m.folderId === folderId).reverse();
}
