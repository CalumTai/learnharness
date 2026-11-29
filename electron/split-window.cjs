"use strict";

// Pure state machine for the split screen: one conversation window plus one detached dock window.
// Nothing here requires electron; the caller injects window creation and renderer notification.

const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_MESSAGE_LENGTH = 65536;
const DOCK_SIZE = [960, 720];

const MAX_PATH_LENGTH = 2048;
const PATH_BASE = "http://lh.invalid";

const validChatId = (value) => typeof value === "string" && CHAT_ID.test(value);
// An app route the conversation window may open ("/…"): never "//host" or a scheme, nor
// anything a URL parser resolves off this origin ("/\host", a tab or newline in "//") or
// to a pathname starting with "//" (dot segments: "/..//host").
// Mirrors validNavigatePath in components/split-window.ts.
function validPath(value) {
	if (typeof value !== "string" || value.length > MAX_PATH_LENGTH || !value.startsWith("/") || value.startsWith("//")) return false;
	try {
		const resolved = new URL(value, PATH_BASE);
		return resolved.origin === PATH_BASE && !resolved.pathname.startsWith("//");
	} catch {
		return false;
	}
}
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const optionalString = (value) => value === undefined || typeof value === "string";

function validMessage(message) {
	if (!isObject(message)) return false;
	let size;
	try {
		size = JSON.stringify(message).length;
	} catch {
		return false;
	}
	if (size > MAX_MESSAGE_LENGTH) return false;
	switch (message.type) {
		case "lesson":
			return message.chatId === null || validChatId(message.chatId);
		case "side-open":
			return (
				validChatId(message.chatId) &&
				optionalString(message.sourceMessageId) &&
				optionalString(message.questionCallId) &&
				(message.passage === undefined || isObject(message.passage))
			);
		case "insert-link":
			return validChatId(message.chatId) && typeof message.link === "string";
		case "show-passage":
			return validChatId(message.chatId) && typeof message.link === "string";
		case "insert-path":
			return validChatId(message.chatId) && typeof message.path === "string" && message.path.length > 0;
		case "lesson-request":
			return true;
		case "navigate":
			return validPath(message.path);
		default:
			return false;
	}
}

// watchFailure(win, onFailure): the caller reports a dock window whose renderer is gone
// or whose main-frame load failed (main.cjs hooks webContents); optional.
// eligible(win): whether a window may start a split (main.cjs: only a main window); optional.
function createSplitController({ origin, createWindow, notify, watchFailure, eligible }) {
	let split = null; // { conversation, dock } | null
	const hooked = new WeakSet(); // windows that already carry the one persistent "closed" listener

	// One listener per window for its lifetime: it consults the current split, so it never piles up.
	function hookConversation(win) {
		if (hooked.has(win)) return;
		hooked.add(win);
		win.once("closed", () => {
			hooked.delete(win);
			if (!split || split.conversation !== win) return;
			const { dock } = split;
			split = null;
			if (!dock.isDestroyed()) dock.close();
		});
	}

	function dockUrl(chatId) {
		const path = validChatId(chatId) ? `/chat/${chatId}` : "/split";
		return `${origin}${path}?lhWindow=1&lhSplit=dock`;
	}

	function roleOf(win) {
		if (!split || !win) return "none";
		if (win === split.conversation) return "conversation";
		if (win === split.dock) return "dock";
		return "none";
	}

	function end() {
		if (!split) return;
		const { conversation, dock } = split;
		split = null;
		if (!conversation.isDestroyed()) notify(conversation, "lh:split:changed", "none");
		if (!dock.isDestroyed()) dock.close();
	}

	function toggle(sender, chatId) {
		if (!split) {
			if (!sender || sender.isDestroyed() || (eligible && !eligible(sender))) return;
			const dock = createWindow(dockUrl(chatId));
			dock.setSize(...DOCK_SIZE);
			const state = { conversation: sender, dock };
			split = state;
			dock.once("closed", () => {
				if (split === state) end();
			});
			// A crashed or failed dock window ends the split as closing it does, so the
			// conversation window gets its dock back. A late report from an older dock does nothing.
			watchFailure?.(dock, () => {
				if (split === state) end();
			});
			hookConversation(sender);
			notify(sender, "lh:split:changed", "conversation");
			return;
		}
		if (sender === split.conversation) end();
	}

	function relay(sender, message) {
		if (!split || !validMessage(message)) return;
		const peer = sender === split.conversation ? split.dock : sender === split.dock ? split.conversation : null;
		if (!peer || peer.isDestroyed()) return;
		notify(peer, "lh:split:message", message);
	}

	return { toggle, relay, roleOf, dockUrl };
}

module.exports = { createSplitController };
