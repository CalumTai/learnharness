import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { isMainWindowUrl } = require("../electron/app-windows.cjs");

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
