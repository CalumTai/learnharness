import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SplitFollower } from "../components/sidebar.tsx";
import { splitStore, type SplitMessage } from "../components/split-window.ts";
import type { PluginFrontendContext } from "../src/core/plugins.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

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

async function mountFollower(role: BridgeRole, pathname: string, element: ReactNode = <SplitFollower />) {
	const fixture = await mountPluginChrome({ activate() {} }, element, {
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

// Owner decision 20: navigation that targets "this window", started in the
// dock window, acts on the conversation window; the dock window then follows
// through the usual "lesson" message.
describe("split follower: navigation started in the dock window", () => {
	/** A shortcut chord: mod plus a letter, at the window as KeyboardShortcuts hears it. */
	const press = (letter: string) => act(async () => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true });
		window.dispatchEvent(event);
	});

	it("the new-session shortcut in the dock window sends one navigate message and stays here", async () => {
		const follower = await mountFollower("dock", "/chat/chat_1", <KeyboardShortcuts />);
		try {
			const href = window.location.href;
			await press("n");
			assert.deepEqual(sent, [{ type: "navigate", path: "/chat/new" }]);
			assert.deepEqual(follower.navigations, [], "no router navigation here");
			assert.equal(window.location.href, href);
			await press("g");
			assert.deepEqual(sent, [{ type: "navigate", path: "/chat/new" }, { type: "navigate", path: "/" }], "the graph shortcut too");
			assert.deepEqual(follower.navigations, []);
		} finally { await follower.close(); }
	});

	it("the conversation window opens the path it is asked for, checking it again", async () => {
		const follower = await mountFollower("conversation", "/chat/chat_1");
		try {
			await follower.message({ type: "navigate", path: "/chat/new" });
			assert.deepEqual(follower.navigations, ["/chat/new"]);
			for (const path of ["//evil.example", "https://x", "/\\evil.example", `/${"a".repeat(2048)}`]) await follower.message({ type: "navigate", path });
			assert.deepEqual(follower.navigations, ["/chat/new"], "a path that is not this app's own route is dropped");
		} finally { await follower.close(); }
	});

	it("the dock window and an unsplit window do not act on a navigate message", async () => {
		for (const role of ["dock", "none"] as const) {
			const follower = await mountFollower(role, "/chat/chat_1");
			try {
				await follower.message({ type: "navigate", path: "/chat/new" });
				assert.deepEqual(follower.navigations, [], role);
			} finally { await follower.close(); }
		}
	});

	it("unsplit, the shortcuts navigate this window as before and send nothing", async () => {
		const follower = await mountFollower("none", "/chat/chat_1", <KeyboardShortcuts />);
		try {
			await press("n");
			await press("g");
			assert.deepEqual(follower.navigations, ["/chat/new", "/"]);
			assert.deepEqual(sent, []);
		} finally { await follower.close(); }
	});
});

/** This window's real plugin host, which PluginsProvider builds when no
 *  plugin window owner exists yet, with one plugin whose activation context
 *  the test keeps. Router pushes are recorded, never performed. */
async function mountPluginHost(role: BridgeRole) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		Node: dom.window.Node, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: RequestInfo | URL) => {
			assert.equal(String(input), "/api/plugins");
			return Response.json({ plugins: [pluginInfo()], directory: "/in-memory-plugins" });
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	let context: PluginFrontendContext | undefined;
	// The desktop bridge's plugin-window request, recorded.
	const opened: Array<[string, string]> = [];
	Object.defineProperty(dom.window, "lh", { configurable: true, value: { split: bridge, openPluginWindow: (pluginId: string, viewId: string) => { opened.push([pluginId, viewId]); } } });
	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(role === "dock" ? "http://fixture/chat/chat_1?lhWindow=1&lhSplit=dock" : "http://fixture/chat/chat_1") });
	Object.assign(dom.window, { __lhImportPlugin: async () => ({ activate(ctx: PluginFrontendContext) { context = ctx; } }) });
	splitStore();
	assert.ok(pushRole, "the store listens to the bridge");
	pushRole(role);
	sent.length = 0;
	const navigations: string[] = [];
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(href: string) { navigations.push(href); }, replace(href: string) { navigations.push(href); }, async prefetch() {} };
	const root = createRoot(dom.document.querySelector("#root")!);
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
	const restore = () => { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
	await act(async () => { root.render(<AppRouterContext.Provider value={router}><ServerEventsProvider connect={connect}><PluginsProvider>{null}</PluginsProvider></ServerEventsProvider></AppRouterContext.Provider>); });
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	if (!context) { await act(async () => { root.unmount(); }); restore(); assert.fail("the plugin activated"); }
	return {
		app: context.app, navigations, opened,
		async close() {
			await act(async () => { root.unmount(); });
			await new Promise((resolve) => setTimeout(resolve, 5));
			restore();
		},
	};
}

describe("plugin navigation started in the dock window", () => {
	it("openSession, openHome and openView ask the conversation window", async () => {
		const host = await mountPluginHost("dock");
		try {
			host.app.openSession("chat_2");
			host.app.openHome();
			host.app.openView("main");
			assert.deepEqual(sent, ["/chat/chat_2", "/", "/plugins/fixture/main"].map((path) => ({ type: "navigate", path })));
			assert.deepEqual(host.navigations, [], "no router navigation here");
		} finally { await host.close(); }
	});

	it("openViewInWindow opens the view in its own window and moves neither window (decision 22)", async () => {
		const host = await mountPluginHost("dock");
		try {
			host.app.openViewInWindow("main");
			assert.deepEqual(host.opened, [["fixture", "main"]]);
			assert.deepEqual(sent, [], "no navigate message");
			assert.deepEqual(host.navigations, []);
		} finally { await host.close(); }
	});

	it("unsplit, they navigate this window as before and openViewInWindow opens a window", async () => {
		const host = await mountPluginHost("none");
		try {
			host.app.openSession("chat_2");
			host.app.openHome();
			host.app.openView("main");
			host.app.openViewInWindow("main");
			assert.deepEqual(host.navigations, ["/chat/chat_2", "/", "/plugins/fixture/main"]);
			assert.deepEqual(host.opened, [["fixture", "main"]]);
			assert.deepEqual(sent, []);
		} finally { await host.close(); }
	});
});
