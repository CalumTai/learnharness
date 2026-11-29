import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createSplitController } = require("../electron/split-window.cjs");

const origin = "http://localhost:3000";

function fakeWindow() {
	const listeners: Array<() => void> = [];
	let destroyed = false;
	const win = {
		sizes: [] as number[][],
		once: (event: string, fn: () => void) => {
			if (event === "closed") listeners.push(fn);
		},
		close() {
			if (destroyed) return;
			destroyed = true;
			for (const fn of listeners) fn();
		},
		focus() {},
		closedListenerCount: () => listeners.length,
		isDestroyed: () => destroyed,
		setSize(w: number, h: number) {
			win.sizes.push([w, h]);
		},
	};
	return win;
}

function setup(options: { eligible?: (win: ReturnType<typeof fakeWindow>) => boolean } = {}) {
	const created: Array<{ url: string; win: ReturnType<typeof fakeWindow> }> = [];
	const notes: Array<{ win: unknown; channel: string; payload: unknown }> = [];
	// The dock windows whose renderer failure main.cjs watches, with the report it was given.
	const watched: Array<{ win: unknown; fail: () => void }> = [];
	const controller = createSplitController({
		origin,
		createWindow: (url: string) => {
			const win = fakeWindow();
			created.push({ url, win });
			return win;
		},
		notify: (win: unknown, channel: string, payload: unknown) => notes.push({ win, channel, payload }),
		watchFailure: (win: unknown, fail: () => void) => { watched.push({ win, fail }); },
		...options,
	});
	return { controller, created, notes, watched, main: fakeWindow() };
}

const changed = (notes: ReturnType<typeof setup>["notes"], win: unknown) =>
	notes.filter((n) => n.win === win && n.channel === "lh:split:changed").map((n) => n.payload);

test("toggle opens the dock window on the lesson", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	assert.equal(created.length, 1);
	assert.equal(created[0]!.url, "http://localhost:3000/chat/chat_1?lhWindow=1&lhSplit=dock");
	assert.deepEqual(created[0]!.win.sizes, [[960, 720]]);
	assert.equal(controller.roleOf(main), "conversation");
	assert.equal(controller.roleOf(created[0]!.win), "dock");
	assert.deepEqual(changed(notes, main), ["conversation"]);
	assert.equal(notes.filter((n) => n.win === created[0]!.win).length, 0);
});

test("toggle with no lesson opens the empty page", () => {
	const { controller, created, main } = setup();
	controller.toggle(main, null);
	assert.equal(created[0]!.url, "http://localhost:3000/split?lhWindow=1&lhSplit=dock");
});

test("toggle again ends the split", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	controller.toggle(main, "chat_1");
	assert.equal(created.length, 1);
	assert(created[0]!.win.isDestroyed());
	assert.equal(controller.roleOf(main), "none");
	assert.equal(controller.roleOf(created[0]!.win), "none");
	assert.deepEqual(changed(notes, main), ["conversation", "none"]);
});

test("closing the dock window ends the split", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	created[0]!.win.close();
	assert.equal(controller.roleOf(main), "none");
	assert.deepEqual(changed(notes, main), ["conversation", "none"]);
});

test("a dock window whose renderer is gone or whose page failed to load ends the split", () => {
	const { controller, created, notes, watched, main } = setup();
	controller.toggle(main, "chat_1");
	const dock = created[0]!.win;
	assert.equal(watched.length, 1, "the dock window is watched");
	assert.equal(watched[0]!.win, dock);
	watched[0]!.fail();
	assert(dock.isDestroyed(), "the dock window is closed");
	assert.equal(controller.roleOf(main), "none");
	assert.equal(controller.roleOf(dock), "none");
	assert.deepEqual(changed(notes, main), ["conversation", "none"], "the conversation window is told once");
});

test("a dock failure reported after the split ended does nothing", () => {
	const { controller, created, notes, watched, main } = setup();
	controller.toggle(main, "chat_1");
	controller.toggle(main, "chat_1");
	const before = notes.length;
	watched[0]!.fail();
	assert.equal(notes.length, before);
	// Nor does an old dock's late report end a newer split.
	controller.toggle(main, "chat_1");
	watched[0]!.fail();
	assert.equal(controller.roleOf(main), "conversation");
	assert(!created[1]!.win.isDestroyed());
	assert.equal(notes.length, before + 1);
});

test("closing the conversation window closes the dock", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const before = notes.length;
	main.close();
	assert(created[0]!.win.isDestroyed());
	assert.equal(controller.roleOf(main), "none");
	assert.equal(notes.length, before);
	assert.equal(notes.filter((n) => n.win === main && n.channel === "lh:split:changed" && n.payload === "none").length, 0);
});

test("toggle from the dock window is ignored", () => {
	const { controller, created, main } = setup();
	controller.toggle(main, "chat_1");
	controller.toggle(created[0]!.win, "chat_2");
	assert.equal(created.length, 1);
	assert(!created[0]!.win.isDestroyed());
	assert.equal(controller.roleOf(main), "conversation");
	assert.equal(controller.roleOf(created[0]!.win), "dock");
});

test("only an eligible window starts a split", () => {
	// main.cjs: a window whose URL carries lhWindow (a plugin window, the dock window) is not.
	const pluginWindow = fakeWindow();
	const { controller, created, notes, main } = setup({ eligible: (win) => win !== pluginWindow });
	controller.toggle(pluginWindow, "chat_1");
	assert.equal(created.length, 0);
	assert.equal(notes.length, 0);
	assert.equal(controller.roleOf(pluginWindow), "none");
	controller.toggle(main, "chat_1");
	assert.equal(created.length, 1);
	assert.equal(controller.roleOf(main), "conversation");
});

test("toggle from a third window while split is ignored", () => {
	const { controller, created, main } = setup();
	const third = fakeWindow();
	controller.toggle(main, "chat_1");
	controller.toggle(third, "chat_2");
	assert.equal(created.length, 1);
	assert(!created[0]!.win.isDestroyed());
	assert.equal(controller.roleOf(third), "none");
	assert.equal(controller.roleOf(main), "conversation");
});

test("relay forwards valid messages to the peer only", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const dockWin = created[0]!.win;
	const messages = [
		{ type: "lesson", chatId: "chat_1" },
		{ type: "lesson", chatId: null },
		{ type: "side-open", chatId: "chat_1", sourceMessageId: "m1", questionCallId: "q1", passage: { text: "x" } },
		{ type: "insert-link", chatId: "chat_1", link: "https://example.com" },
	];
	for (const message of messages) controller.relay(main, message);
	const relayed = notes.filter((n) => n.channel === "lh:split:message");
	assert.equal(relayed.length, messages.length);
	relayed.forEach((n, i) => {
		assert.equal(n.win, dockWin);
		assert.deepEqual(n.payload, messages[i]);
	});
	// dock -> conversation also works, third window is dropped
	controller.relay(dockWin, { type: "lesson", chatId: "chat_2" });
	assert.equal(notes.filter((n) => n.channel === "lh:split:message" && n.win === main).length, 1);
	// A passage link clicked in the dock window is shown in the conversation window.
	const showPassage = { type: "show-passage", chatId: "chat_1", link: "[roots](lh-cite://chat_1/m1?text=roots)" };
	controller.relay(dockWin, showPassage);
	const toMain = notes.filter((n) => n.channel === "lh:split:message" && n.win === main);
	assert.equal(toMain.length, 2);
	assert.deepEqual(toMain[1]!.payload, showPassage);
	// A dock window that finished loading asks which lesson to show.
	controller.relay(dockWin, { type: "lesson-request" });
	const asked = notes.filter((n) => n.channel === "lh:split:message" && n.win === main);
	assert.equal(asked.length, 3);
	assert.deepEqual(asked[2]!.payload, { type: "lesson-request" });
	// A file dropped on the conversation window goes to the dock window.
	const insertPath = { type: "insert-path", chatId: "chat_1", path: "/Users/me/notes.pdf" };
	controller.relay(main, insertPath);
	const toDock = notes.filter((n) => n.channel === "lh:split:message" && n.win === dockWin);
	assert.deepEqual(toDock.at(-1)!.payload, insertPath);
	const before = notes.length;
	controller.relay(fakeWindow(), { type: "lesson", chatId: "chat_1" });
	assert.equal(notes.length, before);
});

test("relay drops malformed and oversized messages", () => {
	const { controller, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const before = notes.length;
	for (const message of [
		{ type: "nope", chatId: "chat_1" },
		"lesson",
		null,
		[],
		{ type: "lesson", chatId: "../x" },
		{ type: "lesson" },
		{ type: "side-open", chatId: "bad id" },
		{ type: "insert-link", chatId: "chat_1", link: "a".repeat(70000) },
	]) controller.relay(main, message);
	assert.equal(notes.length, before);
});

test("relay drops a malformed insert-path message", () => {
	const { controller, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const before = notes.length;
	for (const message of [
		{ type: "insert-path", chatId: "chat_1" },
		{ type: "insert-path", chatId: "chat_1", path: "" },
		{ type: "insert-path", chatId: "chat_1", path: 42 },
		{ type: "insert-path", chatId: "../x", path: "/a.pdf" },
		{ type: "insert-path", path: "/a.pdf" },
		{ type: "insert-path", chatId: "chat_1", path: "/" + "a".repeat(70000) },
	]) controller.relay(main, message);
	assert.equal(notes.length, before);
});

test("relay drops a malformed show-passage message", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const dockWin = created[0]!.win;
	const before = notes.length;
	for (const message of [
		{ type: "show-passage", chatId: "chat_1" },
		{ type: "show-passage", chatId: "chat_1", link: 42 },
		{ type: "show-passage", chatId: "../x", link: "[a](lh-cite://x)" },
		{ type: "show-passage", link: "[a](lh-cite://x)" },
		{ type: "show-passage", chatId: "chat_1", link: "a".repeat(70000) },
	]) controller.relay(dockWin, message);
	assert.equal(notes.length, before);
});

test("relay forwards a navigate request from the dock window to the conversation window", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const dockWin = created[0]!.win;
	const paths = ["/", "/chat/new", "/chat/chat_2?prompt=hi#m1", "/chat/chat_1?x=1#y", "/plugins/motion/main", `/${"a".repeat(2047)}`];
	for (const path of paths) controller.relay(dockWin, { type: "navigate", path });
	const toMain = notes.filter((n) => n.channel === "lh:split:message" && n.win === main);
	assert.deepEqual(toMain.map((n) => n.payload), paths.map((path) => ({ type: "navigate", path })));
});

test("relay drops a navigate request whose path is not this app's own", () => {
	const { controller, created, notes, main } = setup();
	controller.toggle(main, "chat_1");
	const dockWin = created[0]!.win;
	const before = notes.length;
	for (const message of [
		{ type: "navigate" },
		{ type: "navigate", path: 42 },
		{ type: "navigate", path: "" },
		{ type: "navigate", path: "chat/new" },
		{ type: "navigate", path: "//evil.example/x" },
		{ type: "navigate", path: "https://x" },
		{ type: "navigate", path: "javascript:alert(1)" },
		// A URL parser reads these as //evil.example.
		{ type: "navigate", path: "/\\evil.example" },
		{ type: "navigate", path: "/\t/evil.example" },
		// Dot segments that resolve to a pathname starting with "//".
		{ type: "navigate", path: "/..//evil.example" },
		{ type: "navigate", path: "/.//evil.example" },
		{ type: "navigate", path: "/a/..//evil.example/x" },
		{ type: "navigate", path: "/%2e%2e//evil.example" },
		{ type: "navigate", path: `/${"a".repeat(2048)}` },
	]) controller.relay(dockWin, message);
	assert.equal(notes.length, before);
});

test("an invalid chat id falls back to the empty page", () => {
	const { controller, created, main } = setup();
	controller.toggle(main, "../x");
	assert.equal(created[0]!.url, "http://localhost:3000/split?lhWindow=1&lhSplit=dock");
});

test("repeated open/close cycles keep one closed listener on the conversation window", () => {
	const { controller, created, main } = setup();
	for (let i = 0; i < 12; i++) {
		controller.toggle(main, "chat_1");
		controller.toggle(main, "chat_1");
	}
	assert(main.closedListenerCount() <= 1);
	controller.toggle(main, "chat_1");
	const dock = created[created.length - 1]!.win;
	main.close();
	assert(dock.isDestroyed());
	assert.equal(controller.roleOf(main), "none");
});

test("relay with no active split is dropped", () => {
	const { controller, notes, main } = setup();
	controller.relay(main, { type: "lesson", chatId: "chat_1" });
	assert.equal(notes.length, 0);
});
