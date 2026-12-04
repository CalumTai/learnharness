/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TurnUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf, practiceProgressOf } from "../core/native-messages.ts";
import { leanForView, recentForView } from "../core/instant-open.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice"): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	writeFileAtomicSync(chatFile(record.id), JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: true });
	scheduleWarm(record.id);
}

/** LOCAL PATCH (instant-open): the session page needs only a chat's title,
 *  kind and its recent messages. That small "head" is kept per chat (by file
 *  size+mtime) for EVERY chat: built in the background shortly after the
 *  server starts (one file at a time, so requests keep flowing) and rebuilt
 *  3 s after a chat's last write. Opening a session then parses nothing.
 *  The full parse of the most recent chats is kept warm too (readChatShared)
 *  for the reads that follow the first paint. */
export interface ChatHead { id: string; title: string; kind: ChatRecord["kind"]; messages: LhMessage[]; partial: boolean }
const heads = new Map<string, { stamp: string; head: ChatHead }>();
function stampOf(id: string): string | null {
	try { const st = fs.statSync(/* turbopackIgnore: true */ chatFile(id)); return `${st.mtimeMs}:${st.size}`; } catch { return null; }
}
function buildHead(id: string, record: ChatRecord | null, stamp: string): ChatHead | null {
	if (!record) return null;
	const recent = recentForView(leanForView(record.messages ?? []));
	const head: ChatHead = { id: record.id, title: record.title, kind: record.kind, messages: recent.messages, partial: recent.partial };
	heads.set(id, { stamp, head });
	return head;
}
export function readChatHead(id: string): ChatHead | null {
	const stamp = stampOf(id);
	if (!stamp) { heads.delete(id); return null; }
	const hit = heads.get(id);
	if (hit && hit.stamp === stamp) return hit.head;
	return buildHead(id, readChatShared(id), stamp);
}
const warmTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleWarm(id: string, delay = 3000, full = true): void {
	const old = warmTimers.get(id);
	if (old) clearTimeout(old);
	const timer = setTimeout(() => {
		warmTimers.delete(id);
		try {
			const stamp = stampOf(id);
			if (!stamp || heads.get(id)?.stamp === stamp && !full) return;
			if (full) readChatHead(id);
			else buildHead(id, getChat(id), stamp);
		} catch { /* best effort */ }
	}, delay);
	(timer as { unref?: () => void }).unref?.();
	warmTimers.set(id, timer);
}
if (process.env.NODE_ENV !== "test") {
	const startup = setTimeout(() => {
		try {
			const all = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((f) => f.endsWith(".json"))
				.map((f) => { try { return { id: f.slice(0, -5), t: fs.statSync(/* turbopackIgnore: true */ chatFile(f.slice(0, -5))).mtimeMs }; } catch { return null; } })
				.filter((x): x is { id: string; t: number } => x !== null)
				.sort((a, b) => b.t - a.t);
			// Newest first: the 4 newest keep their full parse; the rest only
			// keep a head (their full parse is dropped right away).
			all.forEach((r, i) => scheduleWarm(r.id, 300 + i * 700, i < 4));
		} catch { /* no chats yet */ }
	}, 3000);
	(startup as { unref?: () => void }).unref?.();
}

function getChat(id: string): ChatRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8"));
	} catch {
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	return parsed as ChatRecord;
}

/** LOCAL PATCH (send-smoothness): a SHARED, read-only parse of a chat for
 *  read paths (the session page, ?meta=1, stats, coverage). Opening a long
 *  session used to parse its 16 MB file about seven times. The object is
 *  kept until the file's size or mtime changes; callers must not mutate it
 *  (every writer uses getChat, which always returns a private copy). */
const sharedReads = new Map<string, { stamp: string; record: ChatRecord }>();
export function readChatShared(id: string): ChatRecord | null {
	let stamp: string;
	try { const st = fs.statSync(/* turbopackIgnore: true */ chatFile(id)); stamp = `${st.mtimeMs}:${st.size}`; }
	catch { sharedReads.delete(id); return null; }
	const hit = sharedReads.get(id);
	if (hit && hit.stamp === stamp) { sharedReads.delete(id); sharedReads.set(id, hit); return hit.record; }
	const record = getChat(id);
	if (!record) return null;
	sharedReads.set(id, { stamp, record });
	while (sharedReads.size > 4) sharedReads.delete(sharedReads.keys().next().value!);
	return record;
}

/** LOCAL PATCH (send-smoothness): listChats used to parse EVERY chat file
 *  (180 MB on a heavy install, ~2 s on an Intel Mac) on each call, and the
 *  sidebar polls it every few seconds, so the server was busy re-reading
 *  files most of the time and every other request queued behind it. A
 *  file's summary is now kept until its size or mtime changes. Callers get
 *  a fresh shallow copy, so nothing they do can touch the cache. */
const summaryCache = new Map<string, { stamp: string; summary: ChatSummary | null }>();

function listChats(): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		const files = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((f) => f.endsWith(".json"));
		const present = new Set<string>();
		const out: ChatSummary[] = [];
		for (const f of files) {
			const id = f.slice(0, -5);
			present.add(id);
			let stamp: string;
			try { const st = fs.statSync(/* turbopackIgnore: true */ chatFile(id)); stamp = `${st.mtimeMs}:${st.size}`; }
			catch { continue; }
			const hit = summaryCache.get(id);
			const summary = hit && hit.stamp === stamp ? hit.summary : summarizeChat(id);
			if (!hit || hit.stamp !== stamp) summaryCache.set(id, { stamp, summary });
			if (summary) out.push({ ...summary });
		}
		for (const id of summaryCache.keys()) if (!present.has(id)) summaryCache.delete(id);
		return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

function summarizeChat(id: string): ChatSummary | null {
	const record = getChat(id);
	if (!record) return null;
	return [record]
			.map(({ messages, tree, turns, extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, ...summary }) => {
				// Per-record isolation (Wave B): a record whose messages fail the
				// projection (e.g. pre-Wave-B UIMessage-format scratch — the
				// zero-back-compat wipe makes these "corrupt") must not blank the
				// whole sidebar — same isolation getChat's per-file catch gives.
				try {
					return {
						// turns and extractions stay out of the list payload (list =
						// summaries; usage aggregates ride the full record, the picker
						// never needs them).
						...summary,
						// Normalized kind: absent record field reads as teach.
						kind: summary.kind ?? "teach",
						messageCount: messages.length,
						// Record-derived status for the session picker: phase from the
						// transcript's explicit events (probe_done concluded / verdict
						// accepted — docs/archive/probe-teach-split.md §4), pending question
						// from the native dangling-call scan. Wave D: both folds read
						// the NATIVE record (core/phases.ts phaseAt3Lh +
						// native-messages.ts danglingQuestionOf). Liveness (busy) is
						// NOT record-derived — the API route merges it (ChatListItem).
						phase: phaseAt3Lh(messages),
						pendingQuestion: danglingQuestionOf(messages) !== null,
						// Practice: a posed problem with no conclude (the sidebar's
						// "Problem waiting"); false on teaching sessions, which
						// have no problem tool.
						pendingProblem: activeProblemOf(messages) !== null,
						...((summary.kind ?? "teach") === "practice" ? { practiceProgress: practiceProgressOf(messages) } : {}),
					};
				} catch (err) {
					console.error(`[chat ${summary.id}] summary projection failed:`, err);
					return null;
				}
			})[0] ?? null;
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[]): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = title.trim() || "Untitled session";
	writeChat(record);
	emit("chats-changed", {});
	return record;
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		fs.unlinkSync(chatFile(id));
		removeLeftoverTemps(chatFile(id));
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
};
