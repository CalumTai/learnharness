import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chat } from "../components/chat.tsx";
import { INSERT_CITATION_EVENT, type InsertCitationDetail } from "../components/path-input.tsx";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { splitStore, type SplitMessage } from "../components/split-window.ts";
import { serializeCitation } from "../src/core/citations.ts";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;

// The window's split store is a singleton created on first use. A dock
// window's role is its URL (lhSplit=dock), so the fixture location carries
// it before the store exists; the fake bridge only relays messages, the way
// the main process forwards them from the conversation window.
let deliver: ((message: SplitMessage) => void) | undefined;
const bridge: Bridge = {
	role: () => new Promise(() => {}),
	toggle() {},
	send() {},
	onRole: () => () => {},
	onMessage: (listener) => { deliver = listener; return () => { deliver = undefined; }; },
};

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[], stopReason: "stop" | "toolUse" | "error"): LhMessage =>
	({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content, ...(stopReason === "error" ? { errorMessage: "Provider failed" } : {}) }) as LhMessage;
const user = (id: string, text: string): LhMessage => ({ id, role: "user", content: [{ type: "text", text }], timestamp: 1 }) as LhMessage;
const toolResult = (toolCallId: string, toolName: string, details?: unknown): LhMessage =>
	({ id: `r-${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 1 }) as LhMessage;
const TREE = { nodes: [{ id: "roots", title: "Roots" }, { id: "factoring", title: "Factoring" }], edges: [{ from: "roots", to: "factoring" }], version: 1 };

// Unsplit, this lesson shows a learner row in the transcript and a plan chip
// in the top bar; the dock window shows neither.
const lesson: LhMessage[] = [
	user("ask", "Teach me about roots."),
	assistant("plan", [
		{ type: "text", text: "Here is the plan." },
		{ type: "toolCall", id: "pi", name: "plan_init", arguments: { mermaid: "graph TD\n  roots[Roots] --> factoring[Factoring]\n" } },
	], "toolUse"),
	toolResult("pi", "plan_init", { ok: true, tree: TREE }),
	assistant("lesson", [{ type: "text", text: "A synthetic passage about roots." }], "stop"),
];
// A send whose model response failed: the transcript ends in the failure.
const failed: LhMessage[] = [user("ask", "Teach me about roots."), assistant("failure", [], "error")];
const quizArguments = { question: "Which is a root of x^2 - 1?", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Fixture" };
// A probe-phase question: it arrives open.
const probing: LhMessage[] = [assistant("probe", [
	{ type: "text", text: "A synthetic passage about roots." },
	{ type: "toolCall", id: "pq", name: "probe", arguments: quizArguments },
], "toolUse")];
// A teach-phase check: probe concluded, then a nodeId-tagged check quiz,
// which waits behind its reveal with the reading-thinking field.
const teachCheck: LhMessage[] = [
	assistant("probe", [{ type: "toolCall", id: "pd", name: "probe_done", arguments: { summary: "Knows algebra" } }], "toolUse"),
	toolResult("pd", "probe_done"),
	assistant("teach", [
		{ type: "text", text: "A synthetic passage about roots." },
		{ type: "toolCall", id: "check", name: "quiz", arguments: { ...quizArguments, type: "check", nodeId: "roots" } },
	], "toolUse"),
];

async function mountDock(messages: LhMessage[], { initialError, initiallyInFlight, hydrate }: { initialError?: string; initiallyInFlight?: boolean; hydrate?: boolean } = {}) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const savedRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
	const restoreGlobals = () => {
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
		if (savedRect) Object.defineProperty(globalThis, "DOMRect", savedRect); else Reflect.deleteProperty(globalThis, "DOMRect");
	};
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: class { constructor(public x = 0, public y = 0, public width = 0, public height = 0) {} get left() { return this.x; } get top() { return this.y; } get right() { return this.x + this.width; } get bottom() { return this.y + this.height; } } });
	const fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Split lesson" initialMessages={messages} initialError={initialError} initiallyInFlight={initiallyInFlight} />, {
		pathname: "/chat/one",
		hydrate,
		prepareDom(dom) {
			const prototype = dom.window.HTMLElement.prototype;
			const saved = [
				[dom.window, "location"], [dom.window, "localStorage"], [dom.window, "lh"], [prototype, "getAnimations"], [prototype, "animate"], [prototype, "offsetWidth"],
			].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
			const values = new Map<string, string>();
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one?lhWindow=1&lhSplit=dock") });
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
			Object.defineProperty(dom.window, "lh", { configurable: true, value: { split: bridge } });
			Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
			// The dock's fold/reveal morphs: an already-finished animation.
			Object.defineProperty(prototype, "animate", { configurable: true, value: () => ({ playState: "finished", currentTime: null, effect: null, finished: Promise.resolve(), cancel() {}, finish() {} }) });
			Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			assert.equal(splitStore().role(), "dock", "a dock window's role is its URL");
			assert.ok(deliver, "the store relays the bridge's messages");
			return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
		},
		fetch: async (input) => {
			const url = String(input);
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/settings") return Response.json({ settings: null });
			if (url === "/api/chats/one") return Response.json({ id: "one", messages });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [], answering: {} });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: !!initiallyInFlight });
			// The running turn's stream stays open for the whole test.
			if (url.startsWith("/api/chats/one/stream")) return new Promise<Response>(() => {});
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	}).catch((error: unknown) => { restoreGlobals(); throw error; });
	return {
		...fixture,
		// Booleans, not elements: a failing assertion must not inspect a linkedom node.
		has: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`) !== null,
		text: () => fixture.document.body.textContent ?? "",
		async message(message: SplitMessage) {
			assert.ok(deliver, "the store relays the bridge's messages");
			await act(async () => { deliver!(message); });
		},
		async close() {
			await fixture.close();
			restoreGlobals();
		},
	};
}

describe("dock window layout", () => {
	it("shows only the dock: no transcript, top-bar title or plan chip", async () => {
		const chat = await mountDock(lesson);
		try {
			assert.equal(chat.has("composer"), true);
			assert.equal(chat.has("user-message"), false);
			assert.equal(chat.has("plan-chip"), false);
			assert.equal(chat.has("plan-marginalia"), false);
			assert.equal(chat.has("dock-spacer"), false);
			assert.equal(chat.has("side-conversation-button"), false);
			assert.equal(chat.document.querySelector(".lh-transcript-column"), null, "no transcript column");
			assert.equal(chat.text().includes("A synthetic passage about roots."), false, "no transcript text");
			assert.equal(chat.document.querySelector("[data-plugin-chrome-title]"), null, "no session title");
			assert.ok(chat.document.querySelector('[data-session-surface] > .lh-drag'), "a window-drag band");
		} finally { await chat.close(); }
	});

	it("fills its column: in flow, no gradient band and no width cap", async () => {
		const chat = await mountDock(lesson);
		try {
			const root = chat.document.querySelector<HTMLElement>('[data-dock-layout="fill"]');
			assert.ok(root, "the dock root carries data-dock-layout=fill");
			assert.equal(root.contains(chat.document.querySelector('[data-testid="composer"]')), true);
			assert.equal(/\babsolute\b/.test(root.className), false, "in normal flow");
			assert.equal(root.querySelector(".bg-gradient-to-t"), null, "no gradient band");
			assert.equal(root.querySelector('[class*="max-w-[46rem]"]'), null, "no 46rem cap");
			assert.equal(root.querySelector("[data-dock-width]"), null, "no adapted width");
			const inlineMaxWidth = [root, ...root.querySelectorAll<HTMLElement>("[style]")].some((element) => /max-width/.test(element.getAttribute("style") ?? ""));
			assert.equal(inlineMaxWidth, false, "no inline max-width");
		} finally { await chat.close(); }
	});

	it("a failed send shows its error with Retry above the dock", async () => {
		const chat = await mountDock(failed, { initialError: "Provider failed" });
		try {
			assert.equal(chat.has("retry-failed-turn"), true);
			assert.ok(chat.text().includes("Something went wrong: Provider failed"));
		} finally { await chat.close(); }
	});

	it("a turn in flight shows the pending-turn indicator", async () => {
		const chat = await mountDock(lesson, { initiallyInFlight: true });
		try {
			assert.ok(chat.text().includes("THINKING…"));
		} finally { await chat.close(); }
	});
});

describe("dock window: card folding (decision 12)", () => {
	it("a pending probe arrives open", async () => {
		const chat = await mountDock(probing);
		try {
			assert.equal(chat.has("question-dock"), true);
			assert.equal(chat.has("question-dock-bar"), false, "not folded");
			assert.equal(chat.has("teach-check-reveal"), false, "no reveal invitation");
			assert.equal(chat.document.querySelector('[data-testid="question-dock"]')?.closest(".invisible") ?? null, null, "the form is shown");
		} finally { await chat.close(); }
	});

	it("a teach-phase check waits closed with the reading-thinking field", async () => {
		const chat = await mountDock(teachCheck);
		try {
			assert.equal(chat.has("reading-thinking-field"), true);
			assert.equal(chat.has("teach-check-reveal"), true, "collapsed behind its reveal");
			assert.ok(chat.document.querySelector('[data-testid="question-dock"]')?.closest(".invisible"), "the form waits hidden");
		} finally { await chat.close(); }
	});
});

describe("dock window: forwarded requests", () => {
	it("a side-open for this lesson opens the thread as the right-hand column", async () => {
		const chat = await mountDock(lesson);
		try {
			await chat.message({ type: "side-open", chatId: "one", sourceMessageId: "lesson" });
			assert.equal(chat.has("side-thread-panel"), true);
			assert.equal(chat.has("side-thread-popover"), false);
			assert.equal(chat.document.querySelector('[aria-label="Float side conversation"]'), null, "no float control");
		} finally { await chat.close(); }
	});

	it("a side-open for another lesson is ignored", async () => {
		const chat = await mountDock(lesson);
		try {
			await chat.message({ type: "side-open", chatId: "two", sourceMessageId: "lesson" });
			assert.equal(chat.has("side-thread-panel"), false);
			assert.equal(chat.has("side-thread-popover"), false);
		} finally { await chat.close(); }
	});

	it("an insert-link for this lesson inserts into the message box with no comment editor", async () => {
		const chat = await mountDock(lesson);
		try {
			const field = chat.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]');
			assert.ok(field, "the composer's field");
			const received: InsertCitationDetail[] = [];
			field.addEventListener(INSERT_CITATION_EVENT, (event) => { received.push((event as CustomEvent<InsertCitationDetail>).detail); });
			const link = serializeCitation({ version: 1, chatId: "one", messageId: "lesson", text: "roots", start: 26, end: 31, prefix: "passage about ", suffix: "." });
			await chat.message({ type: "insert-link", chatId: "two", link });
			assert.equal(received.length, 0, "another lesson's link is ignored");
			await chat.message({ type: "insert-link", chatId: "one", link });
			assert.equal(received.length, 1);
			assert.equal(received[0]!.link, link);
			assert.equal(received[0]!.onInserted, undefined, "no comment popover is opened");
		} finally { await chat.close(); }
	});

	it("mod+J opens the question's thread as the column, not a floating popover", async () => {
		const chat = await mountDock(probing);
		try {
			await act(async () => { window.dispatchEvent(new window.CustomEvent(kbdEventForAction("toggle-question-thread"))); });
			assert.equal(chat.has("side-thread-panel"), true);
			assert.equal(chat.has("side-thread-popover"), false);
		} finally { await chat.close(); }
	});
});

describe("dock window: first load", () => {
	// The page is server-rendered with the server snapshot ("unavailable"),
	// so hydration paints the lesson layout and the role then switches to
	// the dock layout. The plugin surface boundary must follow the new body,
	// or nothing the dock window submits finds its session view.
	it("after hydration the dock is live inside the page's surface boundary", async () => {
		const chat = await mountDock(lesson, { hydrate: true });
		try {
			assert.deepEqual(chat.recoverableErrors, [], "hydration matched the server HTML");
			// The fixture's lesson layout has what the dock window leaves out.
			for (const shown of ["data-plugin-chrome-title", 'data-testid="plan-chip"', 'data-testid="user-message"']) {
				assert.ok(chat.serverHtml.includes(shown), `the server rendered the lesson layout (${shown})`);
			}
			assert.ok(chat.document.querySelector('[data-dock-layout="fill"]'), "the dock layout after hydration");
			assert.equal(chat.has("plan-chip"), false);
			assert.equal(chat.has("user-message"), false);
			const boundary = findCurrentSurfaceBoundary(chat.document as unknown as Document);
			assert.ok(boundary, "the session view has a live surface boundary");
			assert.equal(boundary.body.contains(chat.document.querySelector('[data-testid="composer"]')), true);
		} finally { await chat.close(); }
	});
});
