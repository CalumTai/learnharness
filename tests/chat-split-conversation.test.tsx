import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chat } from "../components/chat.tsx";
import { sideOpenMessage, splitStore, type SplitMessage } from "../components/split-window.ts";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;
type BridgeRole = Parameters<Parameters<Bridge["onRole"]>[0]>[0];

// The window's split store is a singleton that keeps the first bridge it
// sees, so the whole file shares one fake bridge and pushes each test's role
// through it before Chat mounts. Production code is untouched.
const sent: SplitMessage[] = [];
let pushRole: ((role: BridgeRole) => void) | undefined;
const bridge: Bridge = {
	role: () => new Promise<BridgeRole>(() => {}),
	toggle() {},
	send: (message) => { sent.push(message); },
	onRole: (listener) => { pushRole = listener; return () => { pushRole = undefined; }; },
	onMessage: () => () => {},
};

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[], stopReason: "stop" | "toolUse"): LhMessage =>
	({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content }) as LhMessage;
const lesson: LhMessage[] = [assistant("lesson", [{ type: "text", text: "A synthetic passage about roots." }], "stop")];
const questioned: LhMessage[] = [assistant("question", [
	{ type: "text", text: "A synthetic passage about roots." },
	{ type: "toolCall", id: "pending", name: "explain", arguments: { question: "Explain the result", correctAnswer: "Fixture" } },
], "toolUse")];

async function mountChat(role: BridgeRole, messages: LhMessage[]) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const restoreObserver = () => { if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Split lesson" initialMessages={messages} />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const saved = [
				[dom.window, "location"], [dom.window, "localStorage"], [dom.window, "lh"], [prototype, "getAnimations"], [prototype, "offsetWidth"],
			].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(dom.window, "lh", { configurable: true, value: { split: bridge } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			splitStore();
			assert.ok(pushRole, "the store listens to the bridge");
			pushRole(role);
			assert.equal(splitStore().role(), role);
			return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
		},
		fetch: async (input) => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({});
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	}).catch((error: unknown) => { restoreObserver(); throw error; });
	return {
		...fixture,
		// Booleans, not elements: a failing assertion must not inspect a linkedom node.
		has: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`) !== null,
		spacerHeight: () => fixture.document.querySelector<HTMLElement>('[data-testid="dock-spacer"]')?.style.height,
		sideButtons: () => Array.from(fixture.document.querySelectorAll<HTMLElement>('[data-testid="side-conversation-button"]')),
		async close() {
			await fixture.close();
			restoreObserver();
		},
	};
}

describe("conversation window while split", () => {
	it("renders the transcript with no dock, no side thread and a 24px tail", async () => {
		const chat = await mountChat("conversation", questioned);
		try {
			assert.ok(chat.document.body.textContent?.includes("A synthetic passage about roots."), "the transcript is shown");
			assert.equal(chat.has("composer"), false);
			assert.equal(chat.has("question-dock"), false);
			assert.equal(chat.has("side-thread-panel"), false);
			assert.equal(chat.spacerHeight(), "24px");
			assert.ok(chat.sideButtons().length > 0, "side-conversation buttons stay");
		} finally { await chat.close(); }
	});

	it("shows no composer with nothing pending", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			assert.equal(chat.has("composer"), false);
			assert.equal(chat.spacerHeight(), "24px");
		} finally { await chat.close(); }
	});

	it("a side-conversation button forwards the request instead of opening a thread here", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			sent.length = 0;
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.deepEqual(sent, [{ type: "side-open", chatId: "one", sourceMessageId: button.getAttribute("data-side-segment-id") }]);
			assert.equal(chat.has("side-thread-popover"), false);
			assert.equal(chat.has("side-thread-panel"), false);
		} finally { await chat.close(); }
	});

	it("the side-question shortcut forwards the pending question", async () => {
		const chat = await mountChat("conversation", questioned);
		try {
			sent.length = 0;
			await act(async () => { window.dispatchEvent(new window.CustomEvent(kbdEventForAction("toggle-question-thread"))); });
			assert.deepEqual(sent, [{ type: "side-open", chatId: "one", questionCallId: "pending" }]);
			assert.equal(chat.has("side-thread-popover"), false);
		} finally { await chat.close(); }
	});

	it("keeps the scroll-down button, shown once the learner leaves the bottom", async () => {
		const chat = await mountChat("conversation", lesson);
		try {
			// The button is a direct child of the column (no dock to sit in).
			const shown = () => chat.document.querySelector('[role="log"] > button') !== null;
			assert.equal(shown(), false, "hidden at the bottom");
			const scroller = chat.document.querySelector<HTMLElement>('[role="log"] > div[style*="scrollbar-gutter"]');
			assert.ok(scroller, "the transcript scroller");
			await act(async () => {
				for (const top of [100, 40]) {
					scroller.scrollTop = top;
					scroller.dispatchEvent(new window.Event("scroll"));
					await new Promise((resolve) => setTimeout(resolve, 5));
				}
			});
			assert.equal(shown(), true, "scrolling up shows it");
		} finally { await chat.close(); }
	});

	it("ending the split brings the dock back with the question still pending", async () => {
		const chat = await mountChat("conversation", questioned);
		try {
			assert.equal(chat.has("question-dock"), false);
			await act(async () => { pushRole!("none"); });
			assert.equal(chat.has("question-dock"), true);
			assert.notEqual(chat.spacerHeight(), "24px");
		} finally { await chat.close(); }
	});

	it("a thread left open before the split stays hidden, and the shortcut still forwards", async () => {
		const chat = await mountChat("none", questioned);
		try {
			sent.length = 0;
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.equal(chat.has("side-thread-popover"), true);
			await act(async () => { pushRole!("conversation"); });
			assert.equal(chat.has("side-thread-popover"), false);
			await act(async () => { window.dispatchEvent(new window.CustomEvent(kbdEventForAction("toggle-question-thread"))); });
			assert.deepEqual(sent, [{ type: "side-open", chatId: "one", questionCallId: "pending" }]);
		} finally { await chat.close(); }
	});
});

describe("unsplit window", () => {
	it("keeps the composer in its dock", async () => {
		const chat = await mountChat("none", lesson);
		try {
			assert.equal(chat.has("composer"), true, "the dock is never missing from both windows");
		} finally { await chat.close(); }
	});

	it("keeps the pending question in its dock", async () => {
		const chat = await mountChat("none", questioned);
		try {
			assert.equal(chat.has("question-dock"), true);
		} finally { await chat.close(); }
	});

	it("opens a side thread locally and sends nothing", async () => {
		const chat = await mountChat("none", lesson);
		try {
			sent.length = 0;
			const [button] = chat.sideButtons();
			assert.ok(button, "the passage has a side-question button");
			await chat.click(button);
			assert.deepEqual(sent, []);
			assert.equal(chat.has("side-thread-popover"), true);
		} finally { await chat.close(); }
	});
});

describe("sideOpenMessage", () => {
	it("sideOpenMessage keeps the passage and source and drops the anchor", () => {
		const passage = { text: "the roots", sourceMessageId: "m1", selector: { start: 2, end: 11, prefix: "a ", suffix: "." } };
		const message = sideOpenMessage("c1", { anchor: { kind: "composer" }, sourceMessageId: "m1", questionCallId: "call_1", passage });
		assert.deepEqual(message, { type: "side-open", chatId: "c1", sourceMessageId: "m1", questionCallId: "call_1", passage });
		assert.equal("anchor" in message, false);
		assert.deepEqual(sideOpenMessage("c1", { anchor: { kind: "composer" } }), { type: "side-open", chatId: "c1" });
	});
});
