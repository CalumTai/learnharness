import assert from "node:assert/strict";
import { test } from "node:test";

// A just-enough DOM: elements record children and know when they are attached.
function fakeNode(tag) {
	return {
		tag, children: [], attrs: {}, className: "", disabled: false, parent: null, textContent: "",
		setAttribute(k, v) { this.attrs[k] = v; },
		addEventListener() {},
		append(...nodes) { for (const n of nodes) { if (typeof n === "object") n.parent = this; this.children.push(n); } },
		replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
		remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; },
		querySelectorAll() { return []; },
	};
}
const body = fakeNode("body");
globalThis.document = { body, createElement: fakeNode };
const { activate } = await import("../dist/main.js");

const cards = () => body.children.filter(n => n.attrs?.class === "quick-fire-card");
const settle = async () => { for (let i = 0; i < 6; i++) await null; };

function rig(role, t) {
	let handler; const splitListeners = new Set(); const cleanups = [];
	const app = { pathname: () => "/chat/c1" };
	if (role !== undefined) {
		app.splitRole = () => role.value;
		app.onSplitChange = fn => { splitListeners.add(fn); return () => splitListeners.delete(fn); };
	}
	const ctx = {
		app,
		onAppEvent: fn => { handler = fn; return () => { handler = null; }; },
		onResync: () => () => {},
		registerSettings: () => ({ update() {}, dispose() {} }),
		call: async name => name === "take"
			? { question: { prompt: "Q", choices: ["a", "b", "c", "d"], answer: 1 } }
			: { enabled: true, mode: "related" },
		cleanup: fn => cleanups.push(fn),
	};
	const dispose = activate(ctx);
	t.after(dispose); // a failing test must not leave the 500ms watcher running
	return { fire: event => handler(event), splitListeners, dispose };
}

test("no card in the conversation window of a split", async t => {
	const { fire } = rig({ value: "conversation" }, t);
	fire({ type: "turn-started", chatId: "c1" }); await settle();
	assert.equal(cards().length, 0);
});

test("the card shows in the dock window", async t => {
	const { fire } = rig({ value: "dock" }, t);
	fire({ type: "turn-started", chatId: "c1" }); await settle();
	assert.equal(cards().length, 1);
});

test("a card on screen is removed when this window becomes the conversation side", async t => {
	const role = { value: "none" };
	const { fire, splitListeners, dispose } = rig(role, t);
	fire({ type: "turn-started", chatId: "c1" }); await settle();
	assert.equal(cards().length, 1);
	role.value = "conversation";
	for (const fn of splitListeners) fn();
	assert.equal(cards().length, 0);
	dispose();
	assert.equal(splitListeners.size, 0, "the split listener is released on dispose");
});

test("apps without splitRole behave as before", async t => {
	const { fire } = rig(undefined, t);
	fire({ type: "turn-started", chatId: "c1" }); await settle();
	assert.equal(cards().length, 1);
});
