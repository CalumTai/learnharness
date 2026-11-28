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
const toolResult = (toolCallId: string, toolName: string): LhMessage =>
	({ id: `r-${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 }) as LhMessage;
// A practice session between problems: one posed and concluded, nothing active.
const practicePause: LhMessage[] = [
	assistant("pose", [{ type: "text", text: "Try this one." }, { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Factor x^2 - 1" } }], "toolUse"),
	toolResult("p1", "problem"),
	assistant("verdict", [{ type: "toolCall", id: "c1", name: "conclude", arguments: { verdict: "solved" } }], "toolUse"),
	toolResult("c1", "conclude"),
	assistant("done", [{ type: "text", text: "Well done." }], "stop"),
];

// Dictation's first real step is asking for the microphone: count the asks.
let microphoneAsks = 0;
const deniedMicrophone = { getUserMedia: async () => { microphoneAsks += 1; throw new DOMException("fixture", "NotAllowedError"); } };

async function mountChat(role: BridgeRole, messages: LhMessage[], { kind }: { kind?: "teach" | "practice" } = {}) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
	const restoreGlobals = () => {
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
		if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator); else Reflect.deleteProperty(globalThis, "navigator");
	};
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...globalThis.navigator, mediaDevices: deniedMicrophone } });
	microphoneAsks = 0;
	const requests: { url: string; method: string }[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Split lesson" kind={kind} initialMessages={messages} />, {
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
		fetch: async (input, init) => {
			const url = String(input);
			requests.push({ url, method: init?.method ?? "GET" });
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({ settings: null });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	}).catch((error: unknown) => { restoreGlobals(); throw error; });
	return {
		...fixture,
		// Booleans, not elements: a failing assertion must not inspect a linkedom node.
		has: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`) !== null,
		spacerHeight: () => fixture.document.querySelector<HTMLElement>('[data-testid="dock-spacer"]')?.style.height,
		sideButtons: () => Array.from(fixture.document.querySelectorAll<HTMLElement>('[data-testid="side-conversation-button"]')),
		posts: () => requests.filter((request) => request.method === "POST").map((request) => request.url),
		async shortcut(action: Parameters<typeof kbdEventForAction>[0] | "abort-turn" | "cycle-fields") {
			const name = action === "abort-turn" || action === "cycle-fields" ? `lh:kbd-${action}` : kbdEventForAction(action);
			await act(async () => { window.dispatchEvent(new window.CustomEvent(name)); });
		},
		async enterOnBody() {
			await act(async () => {
				const key = new window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(key, { key: "Enter" });
				fixture.document.body.dispatchEvent(key);
			});
		},
		async close() {
			await fixture.close();
			restoreGlobals();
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

// Design call: "Shortcuts that focus or act on the dock do nothing in the
// conversation window while split." Each case also runs unsplit, where the
// shortcut must keep working exactly as before.
describe("dock shortcuts", () => {
	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

	for (const [role, live] of [["conversation", false], ["none", true]] as const) {
		it(`mod+D ${live ? "starts" : "does not start"} dictation (${role})`, async () => {
			const chat = await mountChat(role, lesson);
			try {
				await chat.shortcut("toggle-dictation");
				await settle();
				assert.equal(microphoneAsks, live ? 1 : 0);
			} finally { await chat.close(); }
		});

		it(`Esc ${live ? "opens" : "opens no"} discard confirm for the pending question (${role})`, async () => {
			const chat = await mountChat(role, questioned);
			try {
				await chat.shortcut("abort-turn");
				assert.equal(chat.has("abort-turn-dialog"), live);
			} finally { await chat.close(); }
		});

		it(`Enter during a practice pause ${live ? "sends" : "does not send"} the next-problem signal (${role})`, async () => {
			const chat = await mountChat(role, practicePause, { kind: "practice" });
			try {
				await chat.enterOnBody();
				await settle();
				assert.equal(chat.posts().includes("/api/chat"), live);
			} finally { await chat.close(); }
		});

		it(`Tab ${live ? "focuses the question's field" : "finds no dock field to focus"} (${role})`, async () => {
			const chat = await mountChat(role, questioned);
			try {
				await chat.shortcut("cycle-fields");
				const focused = chat.document.activeElement;
				assert.equal(focused?.closest('[data-testid="question-dock"]') != null, live);
			} finally { await chat.close(); }
		});
	}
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
