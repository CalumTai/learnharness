import assert from "node:assert/strict";
import { test } from "node:test";
import { activate } from "../dist/main.js";

function rig(role, { api = true } = {}) {
	const state = { role, actions: [], placements: [], disposed: 0, toggles: 0, listener: null, cleanups: [] };
	const app = {};
	if (api) {
		app.splitRole = () => state.role;
		app.toggleSplitWindow = () => { state.toggles++; };
		app.onSplitChange = fn => { state.listener = fn; return () => { state.listener = null; }; };
	}
	const ctx = {
		app,
		cleanup: fn => state.cleanups.push(fn),
		registerAction(action) {
			state.actions.push(action);
			return () => { state.disposed++; state.actions.splice(state.actions.indexOf(action), 1); };
		},
		placeAction(placement) {
			state.placements.push(placement);
			return () => { state.disposed++; state.placements.splice(state.placements.indexOf(placement), 1); };
		},
	};
	activate(ctx);
	return state;
}

test("role none places a Split screen action; running it toggles once", () => {
	const s = rig("none");
	assert.equal(s.actions.length, 1);
	assert.equal(s.actions[0].id, "toggle-split");
	assert.equal(s.actions[0].name, "Split screen");
	assert.deepEqual(s.placements, [{ id: "toggle-split", actionId: "toggle-split", location: "top-bar", sessions: ["teaching", "practice"] }]);
	s.actions[0].run({});
	assert.equal(s.toggles, 1);
});

test("role conversation shows End split after a change, replacing the old registrations", () => {
	const s = rig("none");
	s.role = "conversation";
	s.listener();
	assert.equal(s.disposed, 2);
	assert.equal(s.actions.length, 1);
	assert.equal(s.placements.length, 1);
	assert.equal(s.actions[0].name, "End split");
});

test("role dock places nothing", () => {
	const s = rig("dock");
	assert.equal(s.actions.length + s.placements.length, 0);
});

test("role unavailable places nothing", () => {
	const s = rig("unavailable");
	assert.equal(s.actions.length + s.placements.length, 0);
});

test("changing to dock removes the button", () => {
	const s = rig("none");
	s.role = "dock";
	s.listener();
	assert.equal(s.actions.length + s.placements.length, 0);
});

test("an app without the split API places nothing and does not throw", () => {
	const s = rig("none", { api: false });
	assert.equal(s.actions.length + s.placements.length, 0);
});

test("cleanup removes the button and the listener", () => {
	const s = rig("none");
	for (const fn of s.cleanups) fn();
	assert.equal(s.actions.length + s.placements.length, 0);
});
