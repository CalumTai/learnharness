import assert from "node:assert/strict";
import { it } from "node:test";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { opensPluginWindow, windowOnlyPlugin } from "../components/plugins.tsx";
import type { PluginInfo } from "../src/core/plugins.ts";

const plugin = (id: string): PluginInfo => ({ id, origin: "community", enabled: true, status: "active", revision: "1", manifest: {
	apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js",
} });
const tick = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function manager(onlyPlugin?: () => string | undefined) {
	const activated: string[] = [];
	const created = new PluginFrontendManager({
		fetch: async () => new Response("{}"), pathname: () => "/", navigate() {},
		importModule: async url => ({ activate() { activated.push(/plugins\/([^/]+)\//.exec(url)![1]!); } }),
		...(onlyPlugin ? { onlyPlugin } : {}),
	});
	return { created, activated };
}

it("a plugin window activates only its own plugin's frontend", async t => {
	const f = manager(() => "motion");
	t.after(() => f.created.dispose());
	f.created.reconcile([plugin("motion"), plugin("ipad-scratchpad")]); await tick();
	assert.deepEqual(f.activated, ["motion"]);
});

it("the main window activates every enabled plugin", async t => {
	const all = manager(), unset = manager(() => undefined);
	t.after(() => { all.created.dispose(); unset.created.dispose(); });
	for (const f of [all, unset]) { f.created.reconcile([plugin("motion"), plugin("ipad-scratchpad")]); await tick(); }
	assert.deepEqual(all.activated.sort(), ["ipad-scratchpad", "motion"]);
	assert.deepEqual(unset.activated.sort(), ["ipad-scratchpad", "motion"]);
});

it("the window's own URL names the one plugin it loads: a plugin view window, never the split's dock window", () => {
	const at = (href: string) => new URL(href, "http://fixture");
	assert.equal(windowOnlyPlugin(at("/plugins/motion/main?lhWindow=1")), "motion");
	// The dock window renders question types from every plugin.
	assert.equal(windowOnlyPlugin(at("/chat/x?lhWindow=1&lhSplit=dock")), undefined);
	assert.equal(windowOnlyPlugin(at("/split?lhWindow=1&lhSplit=dock")), undefined);
	// A main window, on a plugin view or anywhere else.
	assert.equal(windowOnlyPlugin(at("/plugins/motion/main")), undefined);
	assert.equal(windowOnlyPlugin(at("/chat/x")), undefined);
});

it("openViewInWindow opens a separate window except from a plugin view's own window", () => {
	const at = (href: string) => new URL(href, "http://fixture");
	// The split's dock window opens one, as a main window does (owner decision 22).
	assert.equal(opensPluginWindow(at("/chat/x?lhWindow=1&lhSplit=dock")), true);
	assert.equal(opensPluginWindow(at("/split?lhWindow=1&lhSplit=dock")), true);
	// A main window, on a lesson or on a plugin view shown in place.
	assert.equal(opensPluginWindow(at("/chat/x")), true);
	assert.equal(opensPluginWindow(at("/plugins/motion/main")), true);
	// A plugin view's own window navigates in place, as today.
	assert.equal(opensPluginWindow(at("/plugins/motion/main?lhWindow=1")), false);
});
