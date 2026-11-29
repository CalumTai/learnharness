import { useSyncExternalStore } from "react";
import type { SidePassage, SideThreadOpenArgs } from "@/components/use-side-thread";

export type SplitRole = "unavailable" | "none" | "conversation" | "dock";

export type SplitMessage =
	| { type: "lesson"; chatId: string | null }
	| { type: "side-open"; chatId: string; sourceMessageId?: string; questionCallId?: string; passage?: SidePassage }
	| { type: "insert-link"; chatId: string; link: string }
	/** Dock window to conversation window: show a cited passage (a serialized
	 *  citation link) of lesson `chatId`, opening that lesson if needed. */
	| { type: "show-passage"; chatId: string; link: string };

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
	let role: SplitRole = isDock ? "dock" : bridge ? "none" : "unavailable";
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
			void bridge.role().then((next) => { if (!pushed) setRole(next); }, () => {});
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
	return decodeURIComponent(match[1]);
}

/** Where the dock window shows a lesson (or the empty page), keeping its window query. */
export function dockPath(chatId: string | null): string {
	return `${chatId === null ? "/split" : `/chat/${encodeURIComponent(chatId)}`}?${DOCK_QUERY}`;
}
