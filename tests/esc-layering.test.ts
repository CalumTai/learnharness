import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escAbortTarget } from "../components/chat.tsx";

/**
 * THE LAYERED ESC (owner report, 2026-10-04): Esc over an open overlay —
 * a mermaid focus, the plan popup, the setup dialog — must CLOSE THE
 * OVERLAY, never dismiss a pending question (or abort a turn) underneath.
 * KeyboardShortcuts dispatches lh:kbd-abort-turn on every unclaimed Esc
 * and its window listener registers FIRST, so the overlays' own listeners
 * can never outrun it — the state gate in ChatView (this ruling, exported
 * pure) is the defense. Priority = stacking order.
 */
describe("escAbortTarget (the layered-Esc ruling)", () => {
	const none = { abortAsk: false, mermaidFocus: false, planOpen: false, setupOpen: false, pending: false, problem: false, busy: false };

	it("no overlays: the 2026-10-02 chain stands (question before turn)", () => {
		assert.equal(escAbortTarget({ ...none, pending: true }), "question");
		assert.equal(escAbortTarget({ ...none, busy: true }), "turn");
		assert.equal(escAbortTarget(none), null);
		assert.equal(escAbortTarget({ ...none, pending: true, busy: true }), "question", "a pending question outranks the turn");
	});

	it("an active practice problem sits between question and turn (2026-10-04)", () => {
		assert.equal(escAbortTarget({ ...none, problem: true }), "problem");
		assert.equal(escAbortTarget({ ...none, problem: true, busy: true }), "problem", "the problem card outranks the turn abort");
		assert.equal(escAbortTarget({ ...none, planOpen: true, problem: true }), "plan", "an open popup still outranks the problem");
	});

	it("an open overlay claims Esc over a pending question — the owner's report", () => {
		for (const overlay of ["mermaidFocus", "planOpen", "setupOpen"] as const) {
			const target = escAbortTarget({ ...none, [overlay]: true, pending: true });
			assert.notEqual(target, "question", `${overlay} open must not dismiss the question`);
			assert.notEqual(target, "turn", `${overlay} open must not abort the turn`);
		}
		assert.equal(escAbortTarget({ ...none, mermaidFocus: true, pending: true }), "mermaid");
		assert.equal(escAbortTarget({ ...none, planOpen: true, pending: true }), "plan");
		assert.equal(escAbortTarget({ ...none, setupOpen: true, pending: true }), "setup");
	});

	it("the abort confirm is topmost — its own Esc is claimed by the dialog", () => {
		assert.equal(
			escAbortTarget({ ...none, abortAsk: true, mermaidFocus: true, pending: true }),
			null,
			"never chain: the dialog owns that Esc",
		);
	});

	it("stacking order among overlays: mermaid paints above plan (later in DOM)", () => {
		assert.equal(escAbortTarget({ ...none, mermaidFocus: true, planOpen: true, pending: true }), "mermaid");
	});
});

describe("the side thread's Esc rung (#16, F11)", () => {
	const none = { abortAsk: false, mermaidFocus: false, planOpen: false, setupOpen: false, pending: false, problem: false, busy: false };
	it("an open side thread closes before anything else on the ladder", () => {
		assert.equal(escAbortTarget({ ...none, sideThread: true, busy: true }), "side-thread");
		assert.equal(escAbortTarget({ ...none, sideThread: true, pending: true, planOpen: true, mermaidFocus: true }), "side-thread");
		assert.equal(escAbortTarget({ ...none, sideThread: true, abortAsk: true }), null, "the abort dialog still claims its own Esc");
		assert.equal(escAbortTarget({ ...none, sideThread: false, busy: true }), "turn");
	});
});

/**
 * SPLIT SCREEN (design call): "Shortcuts that focus or act on the dock do
 * nothing in the conversation window while split." The question, problem,
 * side thread and Stop all live in the dock window, so Esc there reaches only
 * this window's own overlays.
 */
describe("escAbortTarget in the split screen's conversation window", () => {
	const none = { abortAsk: false, mermaidFocus: false, planOpen: false, setupOpen: false, pending: false, problem: false, busy: false };
	it("dock targets resolve to none", () => {
		for (const dock of [{ pending: true }, { problem: true }, { busy: true }, { sideThread: true }, { sideThread: true, pending: true, busy: true }]) {
			assert.equal(escAbortTarget({ ...none, ...dock, dockElsewhere: true }), null, JSON.stringify(dock));
		}
	});

	it("this window's own overlays still claim Esc", () => {
		assert.equal(escAbortTarget({ ...none, dockElsewhere: true, mermaidFocus: true, pending: true }), "mermaid");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: true, planOpen: true, busy: true }), "plan");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: true, setupOpen: true, problem: true }), "setup");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: true, sideThread: true, mermaidFocus: true }), "mermaid", "a hidden thread does not outrank the overlays");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: true, abortAsk: true, pending: true }), null);
	});

	it("an unsplit window keeps the whole ladder", () => {
		assert.equal(escAbortTarget({ ...none, dockElsewhere: false, sideThread: true, mermaidFocus: true }), "side-thread");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: false, pending: true }), "question");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: false, problem: true }), "problem");
		assert.equal(escAbortTarget({ ...none, dockElsewhere: false, busy: true }), "turn");
	});
});
