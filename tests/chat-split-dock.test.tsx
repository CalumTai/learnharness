import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { INSERT_CITATION_EVENT, type InsertCitationDetail } from "../components/path-input.tsx";
import { findCurrentSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { splitStore, type SplitMessage } from "../components/split-window.ts";
import { readPathInput } from "../components/path-input-dom.ts";
import { serializeCitation, serializePlanNodeComment } from "../src/core/citations.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";
import { kbdEventForAction } from "../src/core/keyboard.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginActionContext, PluginFrontendModule } from "../src/core/plugins.ts";
import { linkedomHydrationArtifacts, mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { plannedQuestion } from "./helpers/split-fixtures.ts";

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;

// The window's split store is a singleton created on first use. A dock
// window's role is its URL (lhSplit=dock), so the fixture location carries
// it before the store exists, and Chat gets the page's reading of the same
// query (initialSplitRole). The fake bridge relays messages, the way the
// main process forwards them between the windows.
let deliver: ((message: SplitMessage) => void) | undefined;
const sent: SplitMessage[] = [];
const bridge: Bridge = {
	role: () => new Promise(() => {}),
	toggle() {},
	send: (message) => { sent.push(message); },
	onRole: () => () => {},
	onMessage: (listener) => { deliver = listener; return () => { deliver = undefined; }; },
};

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[], stopReason: "stop" | "toolUse" | "error"): LhMessage =>
	({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content, ...(stopReason === "error" ? { errorMessage: "Provider failed" } : {}) }) as LhMessage;
const user = (id: string, text: string): LhMessage => ({ id, role: "user", content: [{ type: "text", text }], timestamp: 1 }) as LhMessage;
const toolResult = (toolCallId: string, toolName: string, details?: unknown): LhMessage =>
	({ id: `r-${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 1 }) as LhMessage;
/** A running turn's stream the test feeds: events, then the [DONE] terminal. */
function turnStream() {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
	const encoder = new TextEncoder();
	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
	return {
		body,
		async send(event: unknown) { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); await settle(); },
		async done() { controller.enqueue(encoder.encode("data: [DONE]\n\n")); controller.close(); await settle(); },
	};
}
// The turn's first applied event: an assistant message starts streaming.
const messageStart = { type: "message_start", message: { role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 2, stopReason: "stop", usage, content: [] } };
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
// A practice session with a problem in progress (posed, not concluded).
const practicing: LhMessage[] = [
	assistant("pose", [{ type: "text", text: "Try this one." }, { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Factor x^2 - 1" } }], "toolUse"),
	toolResult("p1", "problem"),
];
// The cited words "roots" of the lesson's passage.
const rootsCitation = (chatId: string) => ({ version: 1 as const, chatId, messageId: "lesson", text: "roots", start: 26, end: 31, prefix: "passage about ", suffix: "." });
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

async function mountDock(messages: LhMessage[], { initialError, initiallyInFlight, hydrate, kind, pageRole = true, stream, plugin = { activate() {} }, shortcuts = false }: {
	initialError?: string; initiallyInFlight?: boolean; hydrate?: boolean; kind?: "teach" | "practice";
	/** The running turn's stream (initiallyInFlight); otherwise it never answers. */
	stream?: ReturnType<typeof turnStream>;
	/** As app/chat/[id]/page.tsx passes it for ?lhSplit=dock. */
	pageRole?: boolean;
	/** The installed plugin (id "fixture"). */
	plugin?: PluginFrontendModule;
	/** With the app's keyboard dispatcher (KeyboardShortcuts), as AppShell mounts it. */
	shortcuts?: boolean;
} = {}) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	const savedRect = Object.getOwnPropertyDescriptor(globalThis, "DOMRect");
	const restoreGlobals = () => {
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
		if (savedRect) Object.defineProperty(globalThis, "DOMRect", savedRect); else Reflect.deleteProperty(globalThis, "DOMRect");
	};
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: class { constructor(public x = 0, public y = 0, public width = 0, public height = 0) {} get left() { return this.x; } get top() { return this.y; } get right() { return this.x + this.width; } get bottom() { return this.y + this.height; } } });
	let controller: InteractionLayersController | undefined;
	function Keyboard() { controller = useInteractionLayers(); return <KeyboardShortcuts />; }
	const dockView = <Chat chatId="one" title="Split lesson" kind={kind} initialMessages={messages} initialError={initialError} initiallyInFlight={initiallyInFlight} initialSplitRole={pageRole ? "dock" : undefined} />;
	const fixture = await mountPluginChrome(plugin, shortcuts ? <><Keyboard />{dockView}</> : dockView, {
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
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: !!initiallyInFlight && !stream });
			if (url.startsWith("/api/chats/one/stream")) return stream ? new Response(stream.body) : new Promise<Response>(() => {});
			assert.fail(`Unexpected fixture request: ${url}`);
		},
	}).catch((error: unknown) => { restoreGlobals(); throw error; });
	return {
		...fixture,
		// Booleans, not elements: a failing assertion must not inspect a linkedom node.
		has: (testid: string) => fixture.document.querySelector(`[data-testid="${testid}"]`) !== null,
		text: () => fixture.document.body.textContent ?? "",
		/** The --dock-max-h the dock's block sets: "none" uncaps the question / practice area. */
		dockMaxHeight: () => /--dock-max-h:\s*([^;]+)/.exec(fixture.document.querySelector('[data-dock-layout="fill"] > div')?.getAttribute("style") ?? "")?.[1]?.trim(),
		href: () => window.location.href,
		composerValue: () => { const field = fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]'); return field ? readPathInput(field) : null; },
		/** A dock field's value, by the field's testid. */
		fieldValue: (testid: string) => { const field = fixture.document.querySelector<HTMLElement>(`[data-testid="${testid}"] [data-file-path-input]`); return field ? readPathInput(field) : null; },
		labels: () => Array.from(fixture.document.querySelectorAll<HTMLElement>('[data-testid="composer"] button[aria-label]'), (button) => button.getAttribute("aria-label")!),
		async message(message: SplitMessage) {
			assert.ok(deliver, "the store relays the bridge's messages");
			await act(async () => { deliver!(message); });
		},
		/** A mod+shift chord on the page, as a key press reaches the keyboard dispatcher. */
		async chord(letter: string) {
			assert.ok(controller, "mounted with shortcuts");
			await act(async () => {
				const key = new window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(key, { key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true, shiftKey: true });
				controller!.captureKeyDown(key as KeyboardEvent);
				fixture.document.body.dispatchEvent(key);
			});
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

	it("the question area takes its natural height: no window-height cap", async () => {
		const chat = await mountDock(probing);
		try {
			const area = chat.document.querySelector<HTMLElement>('[data-testid="question-dock"] [data-dock-scroll-area]');
			assert.ok(area?.className.includes("var(--dock-max-h,55dvh)"), "the area reads the dock's height variable");
			assert.equal(chat.dockMaxHeight(), "none", "which the fill layout sets to none");
		} finally { await chat.close(); }
	});

	it("the practice problem area takes its natural height: no window-height cap", async () => {
		const chat = await mountDock(practicing, { kind: "practice" });
		try {
			const area = chat.document.querySelector<HTMLElement>('[data-testid="practice-dock"] [data-dock-scroll-area]');
			assert.ok(area?.className.includes("var(--dock-max-h,40vh)"), "the area reads the dock's height variable");
			assert.equal(chat.dockMaxHeight(), "none", "which the fill layout sets to none");
		} finally { await chat.close(); }
	});

	it("no plan diagram beside a pending question (decision 14)", async () => {
		// The lesson layout shows it for this same record (chat-split-conversation).
		const chat = await mountDock(plannedQuestion);
		try {
			assert.equal(chat.has("question-dock"), true, "the question is pending");
			assert.equal(chat.has("plan-marginalia"), false);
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

	it("once the reply streams, a quiet line says so until the turn settles", async () => {
		const stream = turnStream();
		const chat = await mountDock(lesson, { initiallyInFlight: true, stream });
		try {
			assert.ok(chat.text().includes("THINKING…"), "before the first event");
			assert.equal(chat.text().includes("Tutor is replying…"), false);
			await stream.send(messageStart);
			assert.equal(chat.text().includes("THINKING…"), false, "the stream has begun");
			assert.ok(chat.text().includes("Tutor is replying…"), "mid-stream");
			await stream.done();
			assert.equal(chat.text().includes("Tutor is replying…"), false, "settled");
			assert.equal(chat.text().includes("THINKING…"), false);
		} finally { await chat.close(); }
	});
});

describe("dock window: plugin top-bar buttons (decision 19)", () => {
	it("the lesson's top-bar actions sit at the band's right end and run with this window's session view", async () => {
		const runs: PluginActionContext[] = [];
		const chat = await mountDock(lesson, { plugin: { activate(ctx) {
			ctx.registerAction({ id: "draw", name: "Draw", run(context) { runs.push(context); } });
			ctx.placeAction({ id: "draw", actionId: "draw", location: "top-bar", sessions: ["teaching"] });
		} } });
		try {
			await chat.resize(900);
			const button = chat.document.querySelector<HTMLButtonElement>('[data-plugin-action="fixture/draw"]');
			assert.ok(button, "the placed action is a button");
			const band = chat.document.querySelector<HTMLElement>("[data-session-surface] > header");
			assert.ok(band, "the window's top band is a header");
			assert.equal(band.contains(button), true, "in the top band");
			assert.ok(band.classList.contains("lh-drag"), "the band stays a window-drag band");
			assert.ok(band.classList.contains("lh-native-window-clearance"), "its left end clears the macOS traffic lights");
			assert.equal(band.classList.contains("border-b"), false, "no bottom line, as before");
			assert.equal(band.lastElementChild?.contains(button), true, "at the right-hand end");
			assert.equal(button.closest('[role="menu"]'), null, "shown, not folded into the overflow menu");
			await chat.click(button);
			assert.equal(runs.length, 1);
			const context = runs[0]!;
			assert.equal(context.placement, "top-bar");
			assert.equal(context.surface, "session");
			if (context.surface !== "session") return;
			assert.equal(context.sessionId, "one");
			assert.equal(context.kind, "teaching");
			const boundary = findCurrentSurfaceBoundary(chat.document as unknown as Document);
			assert.ok(boundary, "this window's session view");
			assert.equal(context.surfaceTarget, boundary.target, "the surface target is this window's own");
			assert.equal(context.view.sessionId, "one");
			assert.equal(context.view.input.type, "text", "the view reads this window's dock (the message box)");
		} finally { await chat.close(); }
	});
});

describe("dock window: plugin action shortcuts (decision 21)", () => {
	it("an interceptor plugin's shortcut runs here with this window's session view", async () => {
		const runs: PluginActionContext[] = [];
		const chat = await mountDock(lesson, { shortcuts: true, plugin: { activate(ctx) {
			ctx.registerAction({ id: "draw", name: "Draw", shortcut: { scope: { sessions: ["teaching"] }, defaultBinding: "mod+shift+d" }, run(context) { runs.push(context); } });
			ctx.registerSubmissionInterceptor({ id: "drawing", intercept() {} });
		} } });
		try {
			await chat.chord("d");
			assert.equal(runs.length, 1);
			const context = runs[0]!;
			assert.equal(context.placement, "keyboard");
			assert.equal(context.surface, "session");
			if (context.surface !== "session") return;
			assert.equal(context.sessionId, "one");
			assert.equal(context.surfaceTarget, findCurrentSurfaceBoundary(chat.document as unknown as Document)?.target, "this window's session view");
			assert.equal(context.view.input.type, "text");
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

	it("Show in the lesson on a side passage asks the conversation window, once, and stays here", async () => {
		const chat = await mountDock(lesson);
		try {
			const { start, end, prefix, suffix } = rootsCitation("one");
			await chat.message({ type: "side-open", chatId: "one", sourceMessageId: "lesson", passage: { text: "roots", sourceMessageId: "lesson", selector: { start, end, prefix, suffix } } });
			const link = chat.document.querySelector<HTMLElement>('[data-testid="side-passage-link"]');
			assert.ok(link, "the pending passage links to its source");
			const href = chat.href();
			sent.length = 0;
			await chat.click(link);
			assert.deepEqual(sent, [{ type: "show-passage", chatId: "one", link: serializeCitation(rootsCitation("one")) }]);
			assert.deepEqual(chat.navigations, [], "no navigation here");
			assert.equal(chat.href(), href);
		} finally { await chat.close(); }
	});

	it("a citation chip in the message box asks the conversation window, even for another lesson", async () => {
		const chat = await mountDock(lesson);
		try {
			const link = serializeCitation(rootsCitation("two"));
			await chat.message({ type: "insert-link", chatId: "one", link });
			const chip = chat.document.querySelector<HTMLElement>('[data-testid="composer"] [data-testid="citation-chip"] button');
			assert.ok(chip, "the inserted link is a chip");
			const href = chat.href();
			sent.length = 0;
			await chat.click(chip);
			assert.deepEqual(sent, [{ type: "show-passage", chatId: "two", link }]);
			assert.deepEqual(chat.navigations, [], "the dock window never navigates on a citation click");
			assert.equal(chat.href(), href);
		} finally { await chat.close(); }
	});

	it("a file path forwarded for this lesson lands in the message box, as a local drop puts it", async () => {
		const chat = await mountDock(lesson);
		try {
			await chat.message({ type: "insert-path", chatId: "two", path: "/Users/me/notes.pdf" });
			await chat.message({ type: "insert-path", chatId: "one", path: "notes.pdf" });
			assert.equal(chat.composerValue(), "", "another lesson's path and a path that is not rooted are ignored");
			await chat.message({ type: "insert-path", chatId: "one", path: "/Users/me/notes.pdf" });
			await chat.message({ type: "insert-path", chatId: "one", path: "/Users/me/course notes.pdf" });
			assert.equal(chat.composerValue(), `${quoteFilePath("/Users/me/notes.pdf")} ${quoteFilePath("/Users/me/course notes.pdf")}`);
		} finally { await chat.close(); }
	});

	it("chips in the message box have no edit control (no comment editor here)", async () => {
		const chat = await mountDock(lesson);
		try {
			await chat.message({ type: "insert-link", chatId: "one", link: serializeCitation(rootsCitation("one")) });
			await chat.message({ type: "insert-link", chatId: "one", link: serializePlanNodeComment({ version: 1, kind: "plan-node", chatId: "one", messageId: "plan", nodeId: "roots", title: "Roots" }) });
			assert.equal(chat.has("citation-chip"), true);
			assert.equal(chat.has("plan-node-chip"), true);
			const labels = chat.labels();
			assert.ok(labels.includes("View cited tutor text: roots"), "the citation still opens its source");
			for (const label of labels) assert.doesNotMatch(label, /^(Add comment|Edit)/, `no edit control: ${label}`);
			assert.ok(labels.includes("Comment on plan node Roots: Roots"), "the plan-step chip opens its card to read");
		} finally { await chat.close(); }
	});

	it("a plan-step chip's label opens its read-only card, which closes on an outside click", async () => {
		const chat = await mountDock(lesson);
		try {
			await chat.message({ type: "insert-link", chatId: "one", link: serializePlanNodeComment({ version: 1, kind: "plan-node", chatId: "one", messageId: "plan", nodeId: "roots", title: "Roots", comment: "Why roots first?" }) });
			const label = chat.document.querySelector<HTMLElement>('[data-testid="composer"] [data-testid="plan-node-chip"] button');
			assert.ok(label, "the chip's label");
			assert.equal(label.getAttribute("aria-expanded"), "false");
			await chat.click(label);
			const card = chat.document.querySelector<HTMLElement>('[data-testid="plan-node-card"]');
			assert.ok(card, "the card opens");
			assert.equal(label.getAttribute("aria-expanded"), "true");
			assert.ok(card.textContent?.includes("Roots"), "the step's title");
			assert.ok(card.textContent?.includes("Why roots first?"), "the comment");
			assert.equal(card.querySelector("button, textarea, input, [contenteditable='true']"), null, "nothing in it edits");
			await act(async () => { chat.document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });
			assert.equal(chat.has("plan-node-card"), false, "an outside click closes it");
			assert.equal(label.getAttribute("aria-expanded"), "false");
		} finally { await chat.close(); }
	});

	it("a forwarded file path goes to the focused dock field, not the primary input", async () => {
		const chat = await mountDock(teachCheck);
		try {
			await chat.click(chat.document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]')!);
			// Revealed: the question's "Your thinking" is the primary input,
			// the reading-thinking field the other dock field.
			const reading = chat.document.querySelector<HTMLElement>('[data-testid="reading-thinking-field"] [data-file-path-input]');
			assert.ok(reading, "the reading-thinking field");
			assert.equal(chat.fieldValue("thinking-field"), "");
			await act(async () => { reading.focus(); });
			assert.equal(chat.document.activeElement, reading);
			await chat.message({ type: "insert-path", chatId: "one", path: "/Users/me/notes.pdf" });
			assert.equal(chat.fieldValue("reading-thinking-field"), quoteFilePath("/Users/me/notes.pdf"), "the focused field takes it");
			assert.equal(chat.fieldValue("thinking-field"), "", "not the primary input");
			// Focus moves off the fields (a button), as a click elsewhere would.
			const elsewhere = chat.document.querySelector<HTMLElement>('[data-testid="ask-first"]');
			assert.ok(elsewhere, "a dock control that is not a field");
			await act(async () => { elsewhere.focus(); });
			assert.equal(chat.document.activeElement, elsewhere);
			await chat.message({ type: "insert-path", chatId: "one", path: "/Users/me/slides.pdf" });
			assert.equal(chat.fieldValue("thinking-field"), quoteFilePath("/Users/me/slides.pdf"), "unfocused, the primary input takes it");
			assert.equal(chat.fieldValue("reading-thinking-field"), quoteFilePath("/Users/me/notes.pdf"));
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
	// The page passes ?lhSplit=dock to Chat, so the server HTML is already the
	// dock layout and hydration draws the same tree: no lesson layout first,
	// no swap afterwards, and the page body stays the surface boundary.
	it("the server HTML is the dock, and hydration keeps it live", async () => {
		const chat = await mountDock(lesson, { hydrate: true });
		try {
			assert.deepEqual(chat.recoverableErrors, [], "hydration matched the server HTML");
			assert.deepEqual(chat.attributeMismatches, [], "and its attributes");
			assert.ok(chat.serverHtml.includes('data-dock-layout="fill"'), "the server rendered the dock layout");
			for (const left of ["data-plugin-chrome-title", 'data-testid="plan-chip"', 'data-testid="user-message"', "lh-transcript-column"]) {
				assert.equal(chat.serverHtml.includes(left), false, `nothing of the lesson layout in the server HTML (${left})`);
			}
			assert.ok(chat.document.querySelector('[data-dock-layout="fill"]'), "still the dock layout after hydration");
			const boundary = findCurrentSurfaceBoundary(chat.document as unknown as Document);
			assert.ok(boundary, "the session view has a live surface boundary");
			assert.equal(boundary.body.contains(chat.document.querySelector('[data-testid="composer"]')), true);
		} finally { await chat.close(); }
	});

	it("the fixture's lesson layout has what the dock window leaves out", async () => {
		// Without the page's role the server render is the lesson layout.
		const chat = await mountDock(lesson, { hydrate: true, pageRole: false });
		try {
			assert.deepEqual(chat.recoverableErrors, []);
			assert.deepEqual(chat.attributeMismatches, []);
			for (const shown of ["data-plugin-chrome-title", 'data-testid="plan-chip"', 'data-testid="user-message"']) {
				assert.ok(chat.serverHtml.includes(shown), `the lesson layout shows ${shown}`);
			}
		} finally { await chat.close(); }
	});

	it("the hydration check drops only linkedom's known false positives", () => {
		const row = (sign: "+" | "-", text: string) => `${sign}     ${text}`;
		const artifacts = [row("+", "contentEditable={true}"), row("-", 'contentEditable="true"'), "+", row("+", "multiple={true}"), row("-", "multiple={undefined}")];
		assert.equal(linkedomHydrationArtifacts(["  <div", ...artifacts, "  ..."].join("\n")), true);
		assert.equal(linkedomHydrationArtifacts([...artifacts, row("+", 'className="a"'), row("-", 'className="b"')].join("\n")), false, "another attribute is a real mismatch");
		assert.equal(linkedomHydrationArtifacts([row("+", "multiple={false}"), row("-", "multiple={undefined}")].join("\n")), false, "only the reflected value linkedom drops");
		assert.equal(linkedomHydrationArtifacts("  <div>\n  ..."), false, "a diff with no changed row");
	});
});
