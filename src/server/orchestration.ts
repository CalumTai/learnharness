import { stores } from "./stores.ts";
import { chatTitle, listChatIds } from "./orchestration-link.ts";
import { sourceDirectory } from "./source-organization.ts";
import { readSettings } from "../store/settings.ts";
import { orchestrationStore } from "../store/orchestration.ts";
import { titleFromPrompt } from "../core/index.ts";
import {
	emptyOrchestration, layeredContext, practiceCourseOf, practiceSpawnBlocker, parseFolderConfigInput, parseThreadProposal, threadForChunk,
	PROPOSE_THREADS_TOOL, type LayeredContext, type OrchestrationState,
} from "../core/orchestration.ts";
import { orderKey, placementOf } from "../core/source-organization.ts";
import { practiceProgressOf } from "../core/native-messages.ts";
import type { DrillAsk } from "../core/orchestration.ts";

/** LOCAL PATCH (folder-orchestrator): server side of folder orchestration. */
export class OrchestrationInputError extends Error {}

const now = () => new Date().toISOString();

/** The layered folder context for one chat's turn. Never throws: a broken
 * orchestration file must not stop a study session (it just loses the layer). */
export function orchestrationContextFor(chatId: string): LayeredContext {
	try {
		const context = layeredContext(orchestrationStore.read(), stores.sourceOrganizationStore.read(), chatId);
		// LOCAL PATCH (folder-tools): the orchestrator sees its live folder tree.
		if (context.orchestrates) {
			try {
				context.instructions = [...context.instructions, `# Your folder tree right now\n\nThis is the sidebar inside your folder at the start of this turn (subfolders and sessions, in the learner's order). Refer to folders by name, path or id in your tools.\n\n${folderTreeText(context.orchestrates)}`];
			} catch (error) { console.error("[orchestration] folder tree unavailable:", error); }
		}
		return context;
	} catch (error) {
		console.error("[orchestration] context unavailable:", error);
		return { instructions: [], tools: {}, orchestrates: null };
	}
}

export function readOrchestration(): OrchestrationState {
	try { return orchestrationStore.read(); } catch { return emptyOrchestration(); }
}

/** LOCAL PATCH (practice-orchestrator): add problems to a running drill
 *  ("More like this" / "Easier" / "Harder"). They are like the current
 *  (or last) problem and come next; the set total grows by `count`. */
export function extendDrill(chatId: string, input: { kind: DrillAsk["kind"]; count?: number }): { text: string; target: number } {
	const state = orchestrationStore.read();
	const thread = state.threads[chatId];
	if (!thread?.drill) throw new OrchestrationInputError("This session is not an exam-practice drill.");
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) throw new OrchestrationInputError("Session not found.");
	const progress = practiceProgressOf(chat.messages);
	const count = Math.max(1, Math.min(6, Math.round(input.count ?? 3)));
	const like = Math.max(1, progress.posed);
	// Counted from where the set is now: a finished set grows from what was done.
	const base = Math.max(thread.drill.target, progress.posed);
	const target = Math.min(60, base + count);
	const after = Math.max(progress.posed, ...(thread.drill.asks ?? []).map((a) => a.after + a.count));
	const ask: DrillAsk = { kind: input.kind, count: target - base, like, after, at: now() };
	thread.drill = { ...thread.drill, target, asks: [...(thread.drill.asks ?? []), ask].slice(-8) };
	orchestrationStore.write(state);
	const level = input.kind === "more" ? "at the same level" : input.kind === "easier" ? "a step easier" : "a step harder";
	return { target, text: `Added ${ask.count} problems like problem ${like}, ${level}. The set is now ${target} problems (${progress.done}/${target} done). They come next, after the current problem.` };
}

export function newChat(title: string, kind?: "practice"): string {
	const chat = stores.chatStore.createChat(titleFromPrompt(title), kind);
	// Same birth stamp as POST /api/chats: the strong slot's model.
	const strong = readSettings()?.models?.strong;
	if (strong?.model) stores.chatStore.saveSettings(chat.id, { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel });
	return chat.id;
}

/** Place a chat in a folder, first in the folder's manual order when asked. */
export function place(chatId: string, folderId: string, first: boolean) {
	const organization = stores.sourceOrganizationStore.read();
	const existing = organization.order?.[orderKey(folderId)] ?? [];
	if (first) sourceDirectory.change({ action: "arrange", kind: "source", id: chatId, parentId: folderId, order: [chatId, ...existing.filter((x) => x !== chatId)] });
	else sourceDirectory.change({ action: "move", kind: "source", id: chatId, parentId: folderId });
}

function requireFolder(folderId: unknown) {
	if (typeof folderId !== "string" || !folderId) throw new OrchestrationInputError("A folder is required.");
	const folder = stores.sourceOrganizationStore.read().folders.find((f) => f.id === folderId);
	if (!folder) throw new OrchestrationInputError("That folder no longer exists.");
	return folder;
}

export function changeOrchestration(raw: unknown): { state: OrchestrationState; chatId?: string; prompt?: string } {
	if (!raw || typeof raw !== "object") throw new OrchestrationInputError("Invalid request.");
	const r = raw as Record<string, unknown>;
	const state = orchestrationStore.read();
	if (r.action === "spawn-orchestrator") {
		const folder = requireFolder(r.folderId);
		const current = state.folders[folder.id]?.orchestratorChatId;
		if (current && stores.chatStore.getChat(current)) return { state, chatId: current };
		const chatId = newChat(`${folder.name} · Orchestrator`);
		place(chatId, folder.id, true);
		state.folders[folder.id] = { ...state.folders[folder.id], orchestratorChatId: chatId, updatedAt: now() };
		orchestrationStore.write(state);
		return { state, chatId };
	}
	// LOCAL PATCH (practice-orchestrator): an Exam Practice Orchestrator,
	// only inside a course that has its own orchestrator.
	if (r.action === "spawn-practice-orchestrator") {
		const folder = requireFolder(r.folderId);
		const alive = (id: string) => Boolean(stores.chatStore.getChat(id));
		const current = state.folders[folder.id];
		if (current?.orchestratorChatId && alive(current.orchestratorChatId)) {
			if (current.role === "practice") return { state, chatId: current.orchestratorChatId };
			throw new OrchestrationInputError("This folder already has an ordinary orchestrator.");
		}
		const blocker = practiceSpawnBlocker(state, stores.sourceOrganizationStore.read(), folder.id, alive);
		if (blocker) throw new OrchestrationInputError(blocker);
		const organization = stores.sourceOrganizationStore.read();
		const courseId = practiceCourseOf(state, organization, folder.id, alive);
		const courseName = organization.folders.find((f) => f.id === courseId)?.name ?? folder.name;
		const chatId = newChat(`${courseName} · Exam Practice`);
		place(chatId, folder.id, true);
		state.folders[folder.id] = { ...state.folders[folder.id], orchestratorChatId: chatId, role: "practice", updatedAt: now() };
		orchestrationStore.write(state);
		return { state, chatId };
	}
	if (r.action === "extend-drill") {
		const kind = r.kind === "easier" || r.kind === "harder" ? r.kind : "more";
		const result = extendDrill(String(r.chatId ?? ""), { kind, count: typeof r.count === "number" ? r.count : undefined });
		return { state: orchestrationStore.read(), prompt: result.text };
	}
	if (r.action === "remove-orchestrator") {
		const folder = requireFolder(r.folderId);
		const config = state.folders[folder.id];
		if (config) { delete config.orchestratorChatId; delete config.role; config.updatedAt = now(); orchestrationStore.write(state); }
		return { state };
	}
	if (r.action === "set-folder") {
		const folder = requireFolder(r.folderId);
		let input;
		try { input = parseFolderConfigInput(r); } catch (error) { throw new OrchestrationInputError((error as Error).message); }
		const config = { ...state.folders[folder.id], updatedAt: now() };
		if (input.instructions) config.instructions = input.instructions; else delete config.instructions;
		if (Object.keys(input.tools).length) config.tools = input.tools; else delete config.tools;
		if (input.paths.length) config.paths = input.paths; else delete config.paths;
		// LOCAL PATCH (practice-orchestrator): null = back to the name guess.
		if (input.course === null) delete config.course; else if (input.course !== undefined) config.course = input.course;
		state.folders[folder.id] = config;
		orchestrationStore.write(state);
		return { state };
	}
	if (r.action === "set-thread-brief") {
		if (typeof r.chatId !== "string" || !stores.chatStore.getChat(r.chatId)) throw new OrchestrationInputError("That session no longer exists.");
		if (typeof r.brief !== "string") throw new OrchestrationInputError("The brief must be text.");
		const brief = r.brief.trim();
		const existing = state.threads[r.chatId];
		const folderId = stores.sourceOrganizationStore.read().placements[r.chatId]?.folderId ?? existing?.folderId ?? "";
		state.threads[r.chatId] = { ...existing, folderId, createdAt: existing?.createdAt ?? now(), ...(brief ? { brief } : {}) };
		if (!brief) delete state.threads[r.chatId]!.brief;
		orchestrationStore.write(state);
		return { state };
	}
	if (r.action === "spawn-thread") {
		const { orchestratorChatId, toolCallId, chunk } = r;
		if (typeof orchestratorChatId !== "string") throw new OrchestrationInputError("Invalid thread request.");
		const folderId = Object.entries(state.folders).find(([, c]) => c.orchestratorChatId === orchestratorChatId)?.[0];
		if (!folderId) throw new OrchestrationInputError("This chat is no longer a folder orchestrator.");
		const root = requireFolder(folderId);
		// LOCAL PATCH (folder-tools): a session may start in any subfolder of
		// the orchestrator's folder (r.targetFolderId, already resolved).
		const folder = typeof r.targetFolderId === "string" && r.targetFolderId !== root.id
			? (folderSubtree(root.id).includes(r.targetFolderId) ? requireFolder(r.targetFolderId) : (() => { throw new OrchestrationInputError("That folder is outside this orchestrator's folder."); })())
			: root;
		if (toolCallId === undefined && chunk === undefined) {
			// A custom session (no proposal chunk): title + brief only.
			if (typeof r.title !== "string" || !r.title.trim()) throw new OrchestrationInputError("A custom session needs a title.");
			const brief = typeof r.brief === "string" ? r.brief.trim() : "";
			const chatId = newChat(r.title.trim());
			place(chatId, folder.id, false);
			state.threads[chatId] = { folderId: folder.id, ...(brief ? { brief } : {}), createdAt: now() };
			orchestrationStore.write(state);
			return { state, chatId, prompt: `Let's start this part: ${r.title.trim()}.` };
		}
		if (typeof toolCallId !== "string" || typeof chunk !== "number" || !Number.isInteger(chunk)) {
			throw new OrchestrationInputError("Invalid thread request.");
		}
		const already = threadForChunk(state, orchestratorChatId, toolCallId, chunk);
		if (already && stores.chatStore.getChat(already)) return { state, chatId: already };
		const record = stores.chatStore.getChat(orchestratorChatId);
		let proposal;
		for (const message of record?.messages ?? []) {
			if (message.role !== "assistant") continue;
			for (const block of message.content) {
				if (block.type === "toolCall" && block.id === toolCallId && block.name === PROPOSE_THREADS_TOOL) proposal = parseThreadProposal(block.arguments);
			}
		}
		const picked = proposal?.chunks[chunk];
		if (!picked) throw new OrchestrationInputError("That proposal is no longer in the orchestrator chat.");
		const title = typeof r.title === "string" && r.title.trim() ? r.title.trim() : picked.title;
		const brief = typeof r.brief === "string" ? r.brief.trim() : picked.brief;
		const chatId = newChat(title);
		place(chatId, folder.id, false);
		state.threads[chatId] = { folderId: folder.id, ...(brief ? { brief } : {}), from: { chatId: orchestratorChatId, toolCallId, chunk }, createdAt: now() };
		orchestrationStore.write(state);
		return { state, chatId, prompt: `Let's start this part: ${title}.` };
	}
	throw new OrchestrationInputError("Unknown orchestration action.");
}

/** The orchestrator's update_folder_settings: merge onto the current config. */
export function saveFolderSettingsFromChat(folderId: string, input: { instructions?: string; paths?: string[]; tools?: Record<string, boolean | null> }): string {
	const current = orchestrationStore.read().folders[folderId] ?? {};
	const tools: Record<string, boolean | null> = { ...current.tools };
	for (const [k, v] of Object.entries(input.tools ?? {})) { if (v === null) delete tools[k]; else tools[k] = v; }
	const { state } = changeOrchestration({
		action: "set-folder", folderId,
		instructions: input.instructions ?? current.instructions ?? "",
		paths: input.paths ?? current.paths ?? [],
		tools,
	});
	const saved = state.folders[folderId] ?? {};
	const on = Object.entries(saved.tools ?? {}).map(([k, v]) => `${k} ${v ? "on" : "off"}`);
	return `Saved. Every session in this folder now follows these from its next reply. Instructions: ${saved.instructions ? `${saved.instructions.length} characters` : "none"}; resource paths: ${saved.paths?.length ?? 0}; tool switches: ${on.length ? on.join(", ") : "app defaults"}.`;
}

/** The orchestrator's start_thread: a chunk (1-based) of its LATEST proposal,
 * or a custom title + brief. Already-started chunks are reported, not duplicated. */
export function startThreadFromChat(orchestratorChatId: string, input: { chunk?: number; title?: string; brief?: string; folder?: string; autostart?: boolean },
	kick?: (chatId: string, prompt: string) => void): string {
	// LOCAL PATCH (folder-tools): `folder` picks a subfolder; the new session
	// starts its first turn right away unless autostart is false.
	const rootId = Object.entries(orchestrationStore.read().folders).find(([, c]) => c.orchestratorChatId === orchestratorChatId)?.[0];
	const targetFolderId = rootId && input.folder?.trim() ? resolveFolderRef(rootId, input.folder) : undefined;
	let action: Record<string, unknown> = { action: "spawn-thread", orchestratorChatId, title: input.title, brief: input.brief, ...(targetFolderId ? { targetFolderId } : {}) };
	if (input.chunk !== undefined) {
		const record = stores.chatStore.getChat(orchestratorChatId);
		let latest: { id: string; count: number } | undefined;
		for (const message of record?.messages ?? []) {
			if (message.role !== "assistant") continue;
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.name !== PROPOSE_THREADS_TOOL) continue;
				const proposal = parseThreadProposal(block.arguments);
				if (proposal) latest = { id: block.id, count: proposal.chunks.length };
			}
		}
		if (!latest) throw new Error("There is no proposal yet. Propose a split first, or give a title and brief.");
		if (input.chunk < 1 || input.chunk > latest.count) throw new Error(`Chunk ${input.chunk} is not in the latest proposal (1 to ${latest.count}).`);
		const existing = threadForChunk(orchestrationStore.read(), orchestratorChatId, latest.id, input.chunk - 1);
		if (existing && stores.chatStore.getChat(existing)) return `That session already exists ("${stores.chatStore.getChat(existing)!.title}"); nothing new was started.`;
		action = { ...action, toolCallId: latest.id, chunk: input.chunk - 1 };
	}
	const result = changeOrchestration(action);
	const title = result.chatId ? stores.chatStore.getChat(result.chatId)?.title : undefined;
	const where = rootId ? folderPath(rootId, targetFolderId ?? rootId) : "this folder";
	const started = Boolean(kick && result.chatId && result.prompt && input.autostart !== false);
	if (started) kick!(result.chatId!, result.prompt!);
	return `Started the session "${title ?? "new session"}" in "${where}". ${started
		? "Its tutor is already opening the session (probing what the learner knows), so it is ready when the learner opens it from the sidebar."
		: "It is in the sidebar; the learner opens it to begin."}`;
}

// ─── LOCAL PATCH (folder-tools): the orchestrator manages its folder tree ──

/** A folder reference from the model: an id, a name, or a path of names
 * relative to the orchestrator's folder ("MOT", "Papers/MOT", "." = root). */
export function resolveFolderRef(rootId: string, ref: string | undefined): string {
	const organization = stores.sourceOrganizationStore.read();
	const within = new Set(folderSubtree(rootId));
	const raw = (ref ?? "").trim();
	if (!raw || raw === "." || raw === "/") return rootId;
	if (within.has(raw)) return raw;
	if (organization.folders.some((f) => f.id === raw)) throw new Error("That folder is outside this orchestrator's folder.");
	const rootName = organization.folders.find((f) => f.id === rootId)?.name ?? "";
	const norm = (s: string) => s.trim().toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, " ");
	let parts = raw.split("/").map((p) => p.trim()).filter(Boolean);
	if (parts.length > 1 && norm(parts[0]!) === norm(rootName)) parts = parts.slice(1);
	if (parts.length === 1 && norm(parts[0]!) === norm(rootName) && !organization.folders.some((f) => f.parentId === rootId && norm(f.name) === norm(rootName))) return rootId;
	if (parts.length === 1) {
		const matches = organization.folders.filter((f) => within.has(f.id) && f.id !== rootId && norm(f.name) === norm(parts[0]!));
		if (matches.length === 1) return matches[0]!.id;
		if (matches.length > 1) throw new Error(`"${raw}" matches ${matches.length} folders; give its path (e.g. ${matches.map((m) => folderPath(rootId, m.id)).join(", ")}) or id.`);
		const loose = organization.folders.filter((f) => within.has(f.id) && f.id !== rootId && norm(f.name).startsWith(norm(parts[0]!)));
		if (loose.length === 1) return loose[0]!.id;
		throw new Error(`No subfolder named "${raw}" in this folder. Current tree:\n${folderTreeText(rootId)}`);
	}
	let at = rootId;
	for (const part of parts) {
		const next = organization.folders.find((f) => f.parentId === at && norm(f.name) === norm(part));
		if (!next) throw new Error(`No folder "${part}" in "${folderPath(rootId, at)}". Current tree:\n${folderTreeText(rootId)}`);
		at = next.id;
	}
	return at;
}

/** The orchestrator's folder and every folder under it (cycle-safe). */
export function folderSubtree(rootId: string): string[] {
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

export function folderPath(rootId: string, folderId: string): string {
	const organization = stores.sourceOrganizationStore.read();
	const names: string[] = [];
	const seen = new Set<string>();
	for (let id: string | null = folderId; id && !seen.has(id);) {
		seen.add(id);
		const f = organization.folders.find((x) => x.id === id);
		if (!f) break;
		names.unshift(f.name);
		if (id === rootId) break;
		id = f.parentId;
	}
	return names.join("/");
}

/** The tree as the orchestrator sees it: folders (with ids) and their
 * sessions, in sidebar order. */
export function folderTreeText(rootId: string): string {
	// LOCAL PATCH (send-smoothness): organization file + cached titles, not
	// sourceDirectory.read() (which parses every chat file, ~0.7 s per turn).
	const organization = stores.sourceOrganizationStore.read();
	const state = readOrchestration();
	const chats = listChatIds().map((id) => ({ id, label: chatTitle(id) }));
	const orchestratorId = state.folders[rootId]?.orchestratorChatId;
	const lines: string[] = [];
	const walk = (folderId: string, depth: number, seen: Set<string>) => {
		const folder = organization.folders.find((f) => f.id === folderId);
		if (!folder || seen.has(folderId)) return;
		seen.add(folderId);
		const pad = "  ".repeat(depth);
		lines.push(`${pad}- 📁 ${folder.name}  (folder id: ${folder.id})`);
		const order = organization.order?.[orderKey(folderId)] ?? [];
		const rank = (id: string) => { const i = order.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
		const kids: { id: string; line: () => void; name: string }[] = [];
		for (const f of organization.folders) if (f.parentId === folderId) kids.push({ id: f.id, name: f.name, line: () => walk(f.id, depth + 1, seen) });
		for (const c of chats) if (placementOf(organization, c.id)?.folderId === folderId) {
			const tag = c.id === orchestratorId ? " [you, the orchestrator]" : "";
			kids.push({ id: c.id, name: c.label ?? c.id, line: () => lines.push(`${pad}  - 💬 ${c.label ?? "(untitled)"}${tag}  (session id: ${c.id})`) });
		}
		kids.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
		for (const k of kids) k.line();
	};
	walk(rootId, 0, new Set());
	return lines.join("\n");
}

function placeAt(kind: "source" | "folder", id: string, parentId: string, position: "top" | "bottom" | undefined) {
	if (!position) {
		sourceDirectory.change({ action: "move", kind, id, parentId });
		return;
	}
	const organization = stores.sourceOrganizationStore.read();
	const existing = (organization.order?.[orderKey(parentId)] ?? []).filter((x) => x !== id);
	// Keep everything already shown in this folder in its current visible
	// order, so a top/bottom placement doesn't reshuffle the rest.
	const directory = sourceDirectory.read();
	const siblings = [
		...organization.folders.filter((f) => f.parentId === parentId && f.id !== id).map((f) => ({ id: f.id, name: f.name, folder: true })),
		...directory.sources.filter((s) => s.kind === "chat" && s.id !== id && placementOf(organization, s.id)?.folderId === parentId).map((s) => ({ id: s.id, name: s.label ?? "", folder: false })),
	].sort((a, b) => {
		const ra = existing.indexOf(a.id), rb = existing.indexOf(b.id);
		if (ra >= 0 || rb >= 0) { if (ra < 0) return 1; if (rb < 0) return -1; return ra - rb; }
		if (a.folder !== b.folder) return a.folder ? -1 : 1;
		return a.name.localeCompare(b.name);
	}).map((x) => x.id);
	const order = position === "top" ? [id, ...siblings] : [...siblings, id];
	sourceDirectory.change({ action: "arrange", kind, id, parentId, order });
}

/** The orchestrator's manage_folders. Everything stays inside its folder. */
export function manageFoldersFromChat(rootId: string, input: { action: string; folder?: string; parent?: string; name?: string; position?: "top" | "bottom"; move_contents_up?: boolean }): string {
	const organization = stores.sourceOrganizationStore.read();
	const nameOf = (id: string) => organization.folders.find((f) => f.id === id)?.name ?? id;
	const after = () => `\n\nFolder tree now:\n${folderTreeText(rootId)}`;
	if (input.action === "create") {
		const name = input.name?.trim();
		if (!name) throw new Error("A new folder needs a name.");
		const parentId = resolveFolderRef(rootId, input.parent ?? input.folder);
		const clash = organization.folders.find((f) => f.parentId === parentId && f.name.trim().toLowerCase() === name.toLowerCase());
		if (clash) return `A folder "${clash.name}" already exists there (folder id: ${clash.id}); nothing new was created.${after()}`;
		const created = sourceDirectory.change({ action: "create-folder", name, parentId }).createdFolderId;
		if (created && input.position) placeAt("folder", created, parentId, input.position);
		return `Created the folder "${name}" in "${folderPath(rootId, parentId)}".${after()}`;
	}
	const folderId = resolveFolderRef(rootId, input.folder);
	if (folderId === rootId) throw new Error("That is the orchestrator's own folder. Only its subfolders can be renamed, moved or deleted here; the learner manages the folder itself from the sidebar.");
	if (input.action === "rename") {
		const name = input.name?.trim();
		if (!name) throw new Error("Renaming needs the new name.");
		const old = nameOf(folderId);
		sourceDirectory.change({ action: "rename-folder", id: folderId, name });
		return `Renamed "${old}" to "${name}".${after()}`;
	}
	if (input.action === "move") {
		const parentId = resolveFolderRef(rootId, input.parent ?? ".");
		if (folderSubtree(folderId).includes(parentId)) throw new Error("A folder cannot be moved into itself or its own subfolders.");
		placeAt("folder", folderId, parentId, input.position);
		return `Moved "${nameOf(folderId)}" into "${folderPath(rootId, parentId)}"${input.position ? ` (${input.position})` : ""}.${after()}`;
	}
	if (input.action === "delete") {
		const directory = sourceDirectory.read();
		const parentId = organization.folders.find((f) => f.id === folderId)?.parentId ?? rootId;
		const childFolders = organization.folders.filter((f) => f.parentId === folderId);
		const childSources = directory.sources.filter((s) => s.kind !== "missing" && placementOf(organization, s.id)?.folderId === folderId);
		if (childFolders.length || childSources.length) {
			if (!input.move_contents_up) {
				throw new Error(`"${nameOf(folderId)}" is not empty (${childSources.length} session${childSources.length === 1 ? "" : "s"}, ${childFolders.length} subfolder${childFolders.length === 1 ? "" : "s"}). Sessions are never deleted by you: move them out first, or pass move_contents_up: true to move everything into "${folderPath(rootId, parentId)}" and then remove the folder.`);
			}
			for (const f of childFolders) sourceDirectory.change({ action: "move", kind: "folder", id: f.id, parentId });
			for (const s of childSources) sourceDirectory.change({ action: "move", kind: "source", id: s.id, parentId });
		}
		const name = nameOf(folderId);
		sourceDirectory.change({ action: "delete-folder", id: folderId });
		const state = orchestrationStore.read();
		if (state.folders[folderId]) { delete state.folders[folderId]; orchestrationStore.write(state); }
		return `Deleted the folder "${name}"${childFolders.length || childSources.length ? `; its contents moved into "${folderPath(rootId, parentId)}"` : ""}. No session was deleted.${after()}`;
	}
	throw new Error(`Unknown action "${input.action}". Use create, rename, move or delete.`);
}

/** The orchestrator's move_session: a session (id or exact title) already in
 * its folder tree goes to another folder in the tree, optionally top/bottom. */
export function moveSessionFromChat(rootId: string, input: { session: string; folder?: string; position?: "top" | "bottom" }): string {
	const directory = sourceDirectory.read();
	const organization = directory.organization;
	const within = new Set(folderSubtree(rootId));
	const inTree = directory.sources.filter((s) => s.kind === "chat" && within.has(placementOf(organization, s.id)?.folderId ?? ""));
	const ref = input.session.trim();
	let session = inTree.find((s) => s.id === ref);
	if (!session) {
		const norm = (x: string) => x.trim().toLowerCase();
		const exact = inTree.filter((s) => norm(s.label ?? "") === norm(ref));
		const loose = exact.length ? exact : inTree.filter((s) => norm(s.label ?? "").includes(norm(ref)));
		if (loose.length > 1) throw new Error(`"${ref}" matches ${loose.length} sessions; use the session id. Current tree:\n${folderTreeText(rootId)}`);
		session = loose[0];
	}
	if (!session) throw new Error(`No session "${ref}" in this folder tree (you can only move sessions that are already inside it). Current tree:\n${folderTreeText(rootId)}`);
	const target = resolveFolderRef(rootId, input.folder);
	placeAt("source", session.id, target, input.position);
	const state = orchestrationStore.read();
	if (state.threads[session.id]) { state.threads[session.id]!.folderId = target; orchestrationStore.write(state); }
	return `Moved "${session.label}" into "${folderPath(rootId, target)}"${input.position ? ` (${input.position})` : ""}.\n\nFolder tree now:\n${folderTreeText(rootId)}`;
}
