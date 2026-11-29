import { useSyncExternalStore } from "react";
import type { SidePassage, SideThreadOpenArgs } from "@/components/use-side-thread";

export type SplitRole = "unavailable" | "none" | "conversation" | "dock";

export type SplitMessage =
	| { type: "lesson"; chatId: string | null }
	| { type: "side-open"; chatId: string; sourceMessageId?: string; questionCallId?: string; passage?: SidePassage }
	| { type: "insert-link"; chatId: string; link: string }
	/** Dock window to conversation window: show a cited passage (a serialized
	 *  citation link) of lesson `chatId`, opening that lesson if needed. */
	| { type: "show-passage"; chatId: string; link: string }
	/** Conversation window to dock window: a file dropped on the conversation
	 *  window, its path inserted as a local drop would insert it. */
	| { type: "insert-path"; chatId: string; path: string }
	/** Dock window to conversation window, once on load: which lesson to
	 *  show (answered with "lesson"; a lesson message sent while the dock
	 *  window was still loading is otherwise lost). */
	| { type: "lesson-request" }
	/** Dock window to conversation window (owner decision 20): app
	 *  navigation started in the dock window (a shortcut, a plugin's
	 *  openSession/openHome/openView), opened there with router.push; the
	 *  dock window then follows through "lesson". `path` is an app route
	 *  (validNavigatePath). */
	| { type: "navigate"; path: string };

export interface SplitStore {
	role(): SplitRole;
	subscribe(listener: () => void): () => void;
	toggle(chatId: string | null): void;
	send(message: SplitMessage): void;
	onMessage(listener: (message: SplitMessage) => void): () => void;
	dispose(): void;
}

type SplitBridge = NonNullable<NonNullable<Window["lh"]>["split"]>;

const DOCK_QUERY = "lhWindow=1&lhSplit=dock";

/** The store takes everything through env so it runs in node tests with no window. */
export function createSplitStore(env: { bridge?: SplitBridge; search: string }): SplitStore {
	const { bridge } = env;
	const isDock = new URLSearchParams(env.search).get("lhSplit") === "dock";
	// A window's role read synchronously when the bridge can: a reload during
	// a split must not render the dock here before the asynchronous answer.
	const known = !isDock && bridge ? readRoleSync(bridge) : undefined;
	let role: SplitRole = isDock ? "dock" : bridge ? known ?? "none" : "unavailable";
	const roleListeners = new Set<() => void>();
	const messageListeners = new Set<(message: SplitMessage) => void>();
	const setRole = (next: SplitRole) => {
		if (next === role) return;
		role = next;
		for (const listener of [...roleListeners]) listener();
	};
	const unsubscribes: Array<() => void> = [];
	if (bridge) {
		// A dock window is never notified: its URL is its role.
		if (!isDock) {
			let pushed = false;
			unsubscribes.push(bridge.onRole((next) => { pushed = true; setRole(next); }));
			if (!known) void bridge.role().then((next) => { if (!pushed) setRole(next); }, () => {});
		}
		unsubscribes.push(bridge.onMessage((message) => {
			for (const listener of [...messageListeners]) listener(message);
		}));
	}
	return {
		role: () => role,
		subscribe(listener) {
			roleListeners.add(listener);
			return () => { roleListeners.delete(listener); };
		},
		toggle(chatId) { bridge?.toggle(chatId); },
		send(message) { bridge?.send(message); },
		onMessage(listener) {
			messageListeners.add(listener);
			return () => { messageListeners.delete(listener); };
		},
		dispose() {
			for (const off of unsubscribes.splice(0)) off();
			roleListeners.clear();
			messageListeners.clear();
		},
	};
}

const BRIDGE_ROLES: readonly SplitRole[] = ["none", "conversation", "dock"];
function readRoleSync(bridge: SplitBridge): SplitRole | undefined {
	try {
		const role = bridge.roleSync?.();
		return role && BRIDGE_ROLES.includes(role) ? role : undefined;
	} catch { return undefined; }
}

let singleton: SplitStore | undefined;

/** The window's one store, created on first use. Browser only. */
export function splitStore(): SplitStore {
	singleton ??= createSplitStore({ bridge: window.lh?.split, search: window.location.search });
	return singleton;
}

const SERVER_ROLE = (): SplitRole => "unavailable";

export function useSplitRole(): SplitRole {
	return useSyncExternalStore(
		(listener) => splitStore().subscribe(listener),
		() => splitStore().role(),
		SERVER_ROLE,
	);
}

const NAVIGATE_PATH_MAX = 2048;
const PATH_BASE = "http://lh.invalid";

/** A "navigate" message's path: an app route ("/…", at most 2048
 *  characters), never "//host" or a scheme, nor anything a URL parser
 *  resolves off this origin ("/\host", a tab or newline inside "//") or to
 *  a pathname starting with "//" (dot segments: "/..//host").
 *  Mirrors the relay's check in electron/split-window.cjs. */
export function validNavigatePath(path: unknown): path is string {
	if (typeof path !== "string" || path.length > NAVIGATE_PATH_MAX || !path.startsWith("/") || path.startsWith("//")) return false;
	try {
		const resolved = new URL(path, PATH_BASE);
		return resolved.origin === PATH_BASE && !resolved.pathname.startsWith("//");
	} catch { return false; }
}

/** App navigation that targets this window: keyboard shortcuts and a
 *  plugin's openSession/openHome/openView go through here. The split's dock
 *  window never leaves its lesson this way (owner decision 20): it asks the
 *  conversation window to navigate, then follows it. Everywhere else
 *  `navigate` runs as before. Browser only. */
export function navigateApp(path: string, navigate: (path: string) => void): void {
	const store = splitStore();
	if (store.role() === "dock") store.send({ type: "navigate", path });
	else navigate(path);
}

/** A side-question request for the dock window. The anchor (a DOM range or
 *  element in this window) cannot cross windows, so it is dropped. */
export function sideOpenMessage(chatId: string, args: SideThreadOpenArgs): SplitMessage {
	const { sourceMessageId, questionCallId, passage } = args;
	return {
		type: "side-open",
		chatId,
		...(sourceMessageId !== undefined ? { sourceMessageId } : {}),
		...(questionCallId !== undefined ? { questionCallId } : {}),
		...(passage !== undefined ? { passage } : {}),
	};
}

/** The chat id of a lesson page, or null for any other route (/chat/new is not a lesson). */
export function splitLessonId(pathname: string): string | null {
	const match = /^\/chat\/([^/]+)\/?$/.exec(pathname);
	if (!match?.[1] || match[1] === "new") return null;
	// A malformed escape (/chat/%E0%A4%A) is no lesson, never a thrown URIError.
	try { return decodeURIComponent(match[1]); } catch { return null; }
}

/** Where the dock window shows a lesson (or the empty page), keeping its window query. */
export function dockPath(chatId: string | null): string {
	return `${chatId === null ? "/split" : `/chat/${encodeURIComponent(chatId)}`}?${DOCK_QUERY}`;
}
