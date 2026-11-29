import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SplitFollower } from "../components/sidebar.tsx";
import { splitStore, type SplitMessage } from "../components/split-window.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

type Bridge = NonNullable<NonNullable<Window["lh"]>["split"]>;
type BridgeRole = Parameters<Parameters<Bridge["onRole"]>[0]>[0];

// The window's split store is a singleton bound to the first bridge it sees:
// one fake bridge for the file, each test pushing its role before mounting.
const sent: SplitMessage[] = [];
let pushRole: ((role: BridgeRole) => void) | undefined;
let deliver: ((message: SplitMessage) => void) | undefined;
const bridge: Bridge = {
	role: () => new Promise<BridgeRole>(() => {}),
	toggle() {},
	send: (message) => { sent.push(message); },
	onRole: (listener) => { pushRole = listener; return () => { pushRole = undefined; }; },
	onMessage: (listener) => { deliver = listener; return () => { deliver = undefined; }; },
};

async function mountFollower(role: BridgeRole, pathname: string) {
	const fixture = await mountPluginChrome({ activate() {} }, <SplitFollower />, {
		pathname,
		prepareDom(dom) {
			const saved = [Object.getOwnPropertyDescriptor(dom.window, "lh"), Object.getOwnPropertyDescriptor(dom.window, "location")] as const;
			Object.defineProperty(dom.window, "lh", { configurable: true, value: { split: bridge } });
			Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${pathname}`) });
			splitStore();
			assert.ok(pushRole, "the store listens to the bridge");
			pushRole(role);
			sent.length = 0;
			return () => {
				for (const [key, descriptor] of [["lh", saved[0]], ["location", saved[1]]] as const) {
					if (descriptor) Object.defineProperty(dom.window, key, descriptor); else Reflect.deleteProperty(dom.window, key);
				}
			};
		},
	});
	return {
		...fixture,
		async message(message: SplitMessage) { await act(async () => { deliver!(message); }); },
	};
}

describe("split follower: a dock window that loads late", () => {
	it("the dock window asks for the conversation window's lesson once when it mounts", async () => {
		const follower = await mountFollower("dock", "/split");
		try {
			assert.deepEqual(sent, [{ type: "lesson-request" }]);
			await follower.render(<SplitFollower />);
			assert.deepEqual(sent, [{ type: "lesson-request" }], "not again on a re-render");
		} finally { await follower.close(); }
	});

	it("the conversation window answers with the lesson it is on", async () => {
		const follower = await mountFollower("conversation", "/chat/chat_1");
		try {
			sent.length = 0;
			await follower.message({ type: "lesson-request" });
			assert.deepEqual(sent, [{ type: "lesson", chatId: "chat_1" }]);
		} finally { await follower.close(); }
	});

	it("an unsplit window neither asks nor answers", async () => {
		const follower = await mountFollower("none", "/chat/chat_1");
		try {
			await follower.message({ type: "lesson-request" });
			assert.deepEqual(sent, []);
		} finally { await follower.close(); }
	});
});
