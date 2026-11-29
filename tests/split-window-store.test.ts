import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { createSplitStore, dockPath, splitLessonId, validNavigatePath } = await import("../components/split-window.ts");

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;
type Role = Awaited<ReturnType<Bridge["role"]>>;
type Msg = Parameters<Bridge["send"]>[0];

function fakeBridge() {
	const calls = { toggle: [] as (string | null)[], send: [] as Msg[] };
	let roleCb: ((role: Role) => void) | undefined;
	let messageCb: ((message: Msg) => void) | undefined;
	let answer: (role: Role) => void = () => {};
	const bridge: Bridge = {
		role: () => new Promise<Role>((resolve) => { answer = resolve; }),
		toggle: (chatId) => { calls.toggle.push(chatId); },
		send: (message) => { calls.send.push(message); },
		onRole: (cb) => { roleCb = cb; return () => { roleCb = undefined; }; },
		onMessage: (cb) => { messageCb = cb; return () => { messageCb = undefined; }; },
	};
	return {
		bridge,
		calls,
		pushRole: (role: Role) => roleCb?.(role),
		pushMessage: (message: Msg) => messageCb?.(message),
		answerRole: (role: Role) => answer(role),
		listening: () => roleCb !== undefined || messageCb !== undefined,
	};
}

describe("split store", () => {
	it("no bridge is unavailable and toggle does nothing", () => {
		const store = createSplitStore({ search: "" });
		assert.equal(store.role(), "unavailable");
		store.toggle("chat_1");
		store.send({ type: "lesson", chatId: null });
		assert.equal(store.role(), "unavailable");
	});

	it("the dock window knows its role before the bridge answers", () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "?lhWindow=1&lhSplit=dock" });
		assert.equal(store.role(), "dock");
	});

	it("starts as none until the bridge answers, then takes its answer", async () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "" });
		assert.equal(store.role(), "none");
		fake.answerRole("conversation");
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(store.role(), "conversation");
	});

	it("starts in the window's role at once when the bridge can read it synchronously", () => {
		const fake = fakeBridge();
		let asked = 0;
		const store = createSplitStore({ bridge: { ...fake.bridge, roleSync: () => "conversation", role: () => { asked++; return fake.bridge.role(); } }, search: "" });
		assert.equal(store.role(), "conversation", "no render ever sees the wrong role");
		assert.equal(asked, 0, "the asynchronous read is not needed");
		fake.pushRole("none");
		assert.equal(store.role(), "none", "and it still follows the bridge");
	});

	it("falls back to the asynchronous read when the synchronous one fails", async () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: { ...fake.bridge, roleSync: () => { throw new Error("no main process"); } }, search: "" });
		assert.equal(store.role(), "none");
		fake.answerRole("conversation");
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(store.role(), "conversation");
	});

	it("role follows the bridge", () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "" });
		let notified = 0;
		store.subscribe(() => { notified += 1; });
		fake.pushRole("conversation");
		assert.equal(store.role(), "conversation");
		assert.equal(notified, 1);
		fake.pushRole("conversation");
		assert.equal(notified, 1);
		fake.pushRole("none");
		assert.equal(store.role(), "none");
		assert.equal(notified, 2);
	});

	it("toggle and send go through the bridge", () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "" });
		store.toggle("chat_1");
		store.send({ type: "lesson", chatId: "chat_1" });
		assert.deepEqual(fake.calls.toggle, ["chat_1"]);
		assert.deepEqual(fake.calls.send, [{ type: "lesson", chatId: "chat_1" }]);
	});

	it("messages reach listeners and stop after unsubscribe", () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "" });
		const seen: Msg[] = [];
		const off = store.onMessage((m) => { seen.push(m); });
		fake.pushMessage({ type: "lesson", chatId: "chat_1" });
		off();
		fake.pushMessage({ type: "lesson", chatId: "chat_2" });
		assert.deepEqual(seen, [{ type: "lesson", chatId: "chat_1" }]);
	});

	it("dispose detaches from the bridge", () => {
		const fake = fakeBridge();
		const store = createSplitStore({ bridge: fake.bridge, search: "" });
		assert.equal(fake.listening(), true);
		store.dispose();
		assert.equal(fake.listening(), false);
	});
});

describe("splitLessonId", () => {
	it("reads a chat id and nothing else", () => {
		assert.equal(splitLessonId("/chat/chat_1"), "chat_1");
		assert.equal(splitLessonId("/chat/chat_mv27rrra_feff23b6"), "chat_mv27rrra_feff23b6");
		for (const p of ["/chat/new", "/", "/settings", "/plugins/motion/main", "/split"]) assert.equal(splitLessonId(p), null, p);
	});
	it("a malformed escape is no lesson, not a crash", () => {
		assert.equal(splitLessonId("/chat/%E0%A4%A"), null);
		assert.equal(splitLessonId("/chat/%"), null);
		assert.equal(splitLessonId("/chat/chat%5F1"), "chat_1", "a well-formed escape still decodes");
	});
});

describe("dockPath", () => {
	it("keeps the window query on a lesson or the empty page", () => {
		assert.equal(dockPath("chat_1"), "/chat/chat_1?lhWindow=1&lhSplit=dock");
		assert.equal(dockPath(null), "/split?lhWindow=1&lhSplit=dock");
	});
});

describe("validNavigatePath", () => {
	// The conversation window's own check of a navigate request, mirroring the relay's.
	it("accepts this app's own routes, up to 2048 characters", () => {
		for (const path of ["/", "/chat/new", "/chat/chat_2?prompt=hi#m1", "/chat/chat_1?x=1#y", "/plugins/motion/main", `/${"a".repeat(2047)}`]) assert.equal(validNavigatePath(path), true, path);
	});
	it("rejects another origin, a scheme, a relative path and an oversized one", () => {
		for (const path of ["", "chat/new", "//evil.example/x", "https://x", "javascript:alert(1)", "/\\evil.example", "/\t/evil.example", "/..//evil.example", "/.//evil.example", "/a/..//evil.example/x", "/%2e%2e//evil.example", `/${"a".repeat(2048)}`, 42, undefined]) {
			assert.equal(validNavigatePath(path), false, String(path));
		}
	});
});
