/** LOCAL PATCH (open-in-new-window): the REAL session-window code from
 * electron/main.cjs against fake Electron windows. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { describe, it } from "node:test";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainRequire = createRequire(mainFile);
const origin = "http://127.0.0.1:9000";

function shell() {
	const windows: FakeWindow[] = [];
	const external: string[] = [];
	class FakeContents extends EventEmitter {
		url = ""; factor = 1; pushes: unknown[][] = [];
		open!: (details: { url: string }) => { action: string };
		setWindowOpenHandler(handler: FakeContents["open"]) { this.open = handler; }
		send(...args: unknown[]) { this.pushes.push(args); }
		getURL() { return this.url; }
		getZoomFactor() { return this.factor; }
		setZoomFactor(factor: number) { this.factor = factor; }
	}
	class FakeWindow extends EventEmitter {
		static focused: FakeWindow | null = null;
		static getAllWindows() { return windows; }
		static getFocusedWindow() { return FakeWindow.focused; }
		webContents = new FakeContents();
		visible = true; minimized = false; bounds = { x: 100, y: 50, width: 1000, height: 700 };
		constructor(readonly options: { x?: number; y?: number; width: number; height: number; webPreferences: Record<string, unknown> }) { super(); windows.push(this); }
		loadURL(url: string) { this.webContents.url = url; }
		getNormalBounds() { return this.bounds; }
		isDestroyed() { return false; }
		isVisible() { return this.visible; }
		isMinimized() { return this.minimized; }
		restore() { this.minimized = false; }
		focus() { FakeWindow.focused = this; }
		show() {}
	}
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true, name: "LearnHarness", setName() {}, getPath: () => "/fixture", setPath() {}, requestSingleInstanceLock: () => false, quit() {},
	});
	const context = createContext({
		require: (id: string) => id === "electron" ? {
			app, BrowserWindow: FakeWindow,
			screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 800 } }) },
			session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
			shell: { openExternal: async (target: string) => { external.push(target); } },
		} : id === "node:fs" ? { readFileSync: () => "{}", mkdirSync() {}, appendFileSync() {} } : mainRequire(id),
		process: { argv: [], env: {}, platform: "darwin", on() {}, stdout: { write() {} } },
		__dirname: path.dirname(mainFile), URL, setInterval() {}, setTimeout() {},
	});
	runInContext(readFileSync(mainFile, "utf8"), context, { filename: mainFile });
	const run = (code: string) => runInContext(code, context) as unknown;
	run(`createWindow("${origin}")`);
	return { windows, external, run, focus: (win: FakeWindow) => { FakeWindow.focused = win; } };
}

describe("session windows", () => {
	it("opens an app session in its own window, offset, with isolated zoom starting at the opener's", () => {
		const s = shell();
		const first = s.windows[0]!;
		first.webContents.factor = 1.25;
		assert.equal(first.webContents.open({ url: `${origin}/chat/abc` }).action, "deny");
		assert.equal(s.windows.length, 2);
		const { options, webContents } = s.windows[1]!;
		assert.equal(webContents.url, `${origin}/chat/abc`);
		assert.deepEqual([options.x, options.y, options.width, options.height], [128, 78, 1000, 700]);
		assert.equal(options.webPreferences.zoomMode, "isolated");
		assert.equal(options.webPreferences.zoomFactor, 1.25);
		assert.equal(options.webPreferences.sandbox, true);
		assert.deepEqual(s.external, []);
	});

	it("focuses the other window already showing the session, by its live URL", () => {
		const s = shell();
		const first = s.windows[0]!;
		first.webContents.open({ url: `${origin}/chat/abc` });
		const second = s.windows[1]!;
		second.minimized = true;
		first.webContents.open({ url: `${origin}/chat/abc` });
		assert.equal(s.windows.length, 2);
		assert.equal(second.minimized, false);
		assert.equal(s.run("BrowserWindow.getFocusedWindow() === BrowserWindow.getAllWindows()[1]"), true);
		// It moved on to another session: no longer a match.
		second.webContents.url = `${origin}/chat/other`;
		first.webContents.open({ url: `${origin}/chat/abc` });
		assert.equal(s.windows.length, 3);
	});

	it("popping out the session the opener itself shows gives a second window", () => {
		const s = shell();
		s.windows[0]!.webContents.url = `${origin}/chat/abc`;
		s.windows[0]!.webContents.open({ url: `${origin}/chat/abc` });
		assert.equal(s.windows.length, 2);
	});

	it("other origins and other app pages never get an app window", () => {
		const s = shell();
		for (const url of ["https://example.com/chat/abc", `${origin}/api/chats/abc`, `${origin}/chat/a/b`, "not a url"]) s.windows[0]!.webContents.open({ url });
		assert.equal(s.windows.length, 1);
	});

	it("zoom goes to the focused window only, and is harmless with none open", () => {
		const s = shell();
		s.windows[0]!.webContents.open({ url: `${origin}/chat/abc` });
		s.focus(s.windows[1]!);
		s.run("zoomStep(currentWindow(), +1)");
		assert.deepEqual(s.windows.map((win) => win.webContents.factor), [1, 1.1]);
		s.run("applyZoom(undefined, 1)");
	});
});
