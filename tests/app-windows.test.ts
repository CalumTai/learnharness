import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { isMainWindowUrl, preferMainWindow } = require("../electron/app-windows.cjs");

const origin = "http://127.0.0.1:9000";

test("a main window's URL carries no lhWindow query", () => {
	for (const path of ["/", "/chat/chat_1", "/chat/new?mode=practice", "/plugins/motion/main"]) {
		assert.equal(isMainWindowUrl(`${origin}${path}`), true, path);
	}
});

test("a plugin window and the split's dock window are not main windows", () => {
	for (const path of ["/plugins/motion/main?lhWindow=1", "/chat/chat_1?lhWindow=1&lhSplit=dock", "/split?lhWindow=1&lhSplit=dock"]) {
		assert.equal(isMainWindowUrl(`${origin}${path}`), false, path);
	}
});

test("a window with no page yet is not known to be a main window", () => {
	assert.equal(isMainWindowUrl(""), false);
	assert.equal(isMainWindowUrl(undefined), false);
});

// Check for Updates and a second app launch act on the first window that is a main window.
const win = (path: string) => ({ url: path === "" ? "" : `${origin}${path}` });
const urlOf = (window: { url: string }) => window.url;

test("the pick passes over the dock window and plugin windows to a main window", () => {
	const dock = win("/chat/chat_1?lhWindow=1&lhSplit=dock");
	const plugin = win("/plugins/motion/main?lhWindow=1");
	const main = win("/chat/chat_1");
	assert.equal(preferMainWindow([dock, plugin, main], urlOf), main);
	assert.equal(preferMainWindow([main, dock], urlOf), main);
});

test("with no main window the pick is the first window, as before; with none, nothing", () => {
	const plugin = win("/plugins/motion/main?lhWindow=1");
	const loading = win("");
	assert.equal(preferMainWindow([plugin, loading], urlOf), plugin);
	assert.equal(preferMainWindow([], urlOf), undefined);
});
