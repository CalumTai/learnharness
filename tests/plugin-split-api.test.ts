import assert from "node:assert/strict";
import { it } from "node:test";
import { PluginFrontendManager, type PluginHost } from "../components/plugin-manager.ts";
import type { PluginFrontendContext, PluginInfo } from "../src/core/plugins.ts";

const info: PluginInfo = { id: "p", origin: "community", enabled: true, status: "active", revision: "1", manifest: {
	apiVersion: 1, id: "p", name: "p", version: "1.0.0", minAppVersion: "0.4.1", main: "main.js",
} };
const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
async function setup(split?: PluginHost["split"]) {
	let ctx!: PluginFrontendContext;
	const manager = new PluginFrontendManager({
		fetch: async () => new Response("{}"), pathname: () => "/", navigate() {},
		importModule: async () => ({ activate(c: PluginFrontendContext) { ctx = c; } }),
		...(split ? { split } : {}),
	});
	manager.reconcile([info]); await tick();
	return { manager, ctx };
}
function fakeSplit() {
	const listeners = new Set<() => void>();
	let role: "none" | "conversation" = "none"; let toggles = 0;
	return {
		seam: { role: () => role, toggle: () => { toggles++; }, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } },
		set: (r: "none" | "conversation") => { role = r; for (const l of [...listeners]) l(); },
		toggles: () => toggles, count: () => listeners.size,
	};
}

it("without a host split seam the role is unavailable and toggle is a no-op", async t => {
	const f = await setup(); t.after(() => f.manager.dispose());
	assert.equal(f.ctx.app.splitRole(), "unavailable");
	f.ctx.app.toggleSplitWindow();
	let calls = 0; const off = f.ctx.app.onSplitChange(() => { calls++; });
	assert.equal(typeof off, "function"); off();
	assert.equal(calls, 0);
});

it("splitRole and toggleSplitWindow reach the host seam", async t => {
	const s = fakeSplit(); const f = await setup(s.seam); t.after(() => f.manager.dispose());
	assert.equal(f.ctx.app.splitRole(), "none");
	s.set("conversation");
	assert.equal(f.ctx.app.splitRole(), "conversation");
	f.ctx.app.toggleSplitWindow();
	assert.equal(s.toggles(), 1);
});

it("onSplitChange fires on host changes and stops after unsubscribe", async t => {
	const s = fakeSplit(); const f = await setup(s.seam); t.after(() => f.manager.dispose());
	let calls = 0; const off = f.ctx.app.onSplitChange(() => { calls++; });
	s.set("conversation"); assert.equal(calls, 1);
	off(); s.set("none"); assert.equal(calls, 1);
	assert.equal(s.count(), 0);
});

it("onSplitChange stops when the plugin is disabled", async t => {
	const s = fakeSplit(); const f = await setup(s.seam); t.after(() => f.manager.dispose());
	let calls = 0; f.ctx.app.onSplitChange(() => { calls++; });
	f.manager.reconcile([]); await tick();
	s.set("conversation");
	assert.equal(calls, 0);
	assert.equal(s.count(), 0);
});

it("toggleSplitWindow does nothing in the dock window", async t => {
	let toggles = 0;
	const f = await setup({ role: () => "dock", toggle: () => { toggles++; }, subscribe: () => () => {} });
	t.after(() => f.manager.dispose());
	f.ctx.app.toggleSplitWindow();
	assert.equal(toggles, 0);
});
