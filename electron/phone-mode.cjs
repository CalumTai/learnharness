"use strict";
/**
 * LOCAL PATCH (phone-mode): use LearnHarness from a phone or iPad.
 *
 * The desktop server only answers its own window. Phone mode runs a second
 * copy of the same server on 127.0.0.1:47903 over the same data folder, and
 * publishes it to your tailnet with `tailscale serve` as
 * https://<this-mac>.<tailnet>.ts.net. HTTPS is required: on plain http,
 * Safari has no crypto.randomUUID and sending a message fails. Nothing is
 * exposed to the internet (serve, never funnel): only devices signed in to
 * your Tailscale account can open it.
 *
 * The on/off choice is remembered (userData/phone-mode.json): when on, phone
 * mode comes back each time the app starts, and the phone server stops when
 * the app quits.
 */
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { spawn, execFile } = require("node:child_process");

const PHONE_PORT = 47903;
const TAILSCALE_CANDIDATES = [
	"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
	"/usr/local/bin/tailscale",
	"/opt/homebrew/bin/tailscale",
];

function tailscaleBin() {
	return TAILSCALE_CANDIDATES.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) ?? null;
}

/** Run the Tailscale CLI with a hard timeout (`serve` waits forever when
 *  HTTPS certificates are not enabled for the tailnet). */
function runTailscale(args, timeoutMs = 10_000) {
	const bin = tailscaleBin();
	if (!bin) return Promise.resolve({ ok: false, code: -1, stdout: "", stderr: "Tailscale is not installed." });
	return new Promise((resolve) => {
		execFile(bin, args, { timeout: timeoutMs, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
			resolve({ ok: !error, code: error ? (error.code ?? -1) : 0, timedOut: Boolean(error && error.killed), stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
		});
	});
}

function waitUp(url, tries = 150) {
	return new Promise((resolve) => {
		const attempt = (n) => {
			const req = http.get(url, (res) => { res.resume(); resolve(true); });
			req.on("error", () => { if (n <= 0) resolve(false); else setTimeout(() => attempt(n - 1), 200); });
			req.setTimeout(2000, () => req.destroy());
		};
		attempt(tries);
	});
}

function portInUse(port) {
	return new Promise((resolve) => {
		const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: 1500 }, (res) => { res.resume(); resolve(true); });
		req.on("error", () => resolve(false));
		req.on("timeout", () => { req.destroy(); resolve(false); });
	});
}

/**
 * @param {{ app: Electron.App, log: (line: string) => void, serverEntry: () => string, dataDir: () => string, authFile: () => string }} deps
 */
function createPhoneMode(deps) {
	const prefFile = () => path.join(deps.app.getPath("userData"), "phone-mode.json");
	const readPref = () => { try { return JSON.parse(fs.readFileSync(prefFile(), "utf8")).enabled === true; } catch { return false; } };
	const writePref = (enabled) => { try { fs.writeFileSync(prefFile(), JSON.stringify({ enabled })); } catch (e) { deps.log(`phone: could not save preference: ${e}`); } };

	let child = null;
	let busy = null; // the running start/stop, so clicks never overlap
	let lastError = null;

	async function tailnet() {
		const bin = tailscaleBin();
		if (!bin) return { installed: false, running: false, host: null, https: false };
		const res = await runTailscale(["status", "--json"], 8000);
		if (!res.ok) return { installed: true, running: false, host: null, https: false, detail: res.stderr.trim() || (res.timedOut ? "Tailscale did not answer." : "") };
		try {
			const s = JSON.parse(res.stdout);
			const host = String(s.Self?.DNSName ?? "").replace(/\.$/, "") || null;
			return {
				installed: true,
				running: s.BackendState === "Running",
				state: s.BackendState,
				host,
				https: Array.isArray(s.CertDomains) && s.CertDomains.length > 0,
				ip: s.Self?.TailscaleIPs?.[0] ?? null,
			};
		} catch {
			return { installed: true, running: false, host: null, https: false, detail: "Could not read Tailscale's status." };
		}
	}

	async function serving() {
		const res = await runTailscale(["serve", "status", "--json"], 8000);
		if (!res.ok) return false;
		return res.stdout.includes(`127.0.0.1:${PHONE_PORT}`) || res.stdout.includes(`localhost:${PHONE_PORT}`);
	}

	async function status() {
		const net = await tailnet();
		const serverUp = child !== null && await portInUse(PHONE_PORT);
		const published = net.running ? await serving() : false;
		return {
			enabled: readPref(),
			tailscale: net,
			serverRunning: serverUp,
			published,
			url: net.host ? `https://${net.host}` : null,
			port: PHONE_PORT,
			busy: busy !== null,
			error: lastError,
		};
	}

	function startServer(host) {
		const shortName = host.split(".")[0];
		const entry = deps.serverEntry();
		const proc = spawn(
			process.execPath,
			process.platform === "darwin"
				? ["--require", path.join(process.resourcesPath, "server-title-guard.cjs"), entry]
				: [entry],
			{
				cwd: path.dirname(entry),
				env: {
					...process.env,
					ELECTRON_RUN_AS_NODE: "1",
					NODE_ENV: "production",
					PORT: String(PHONE_PORT),
					HOSTNAME: "127.0.0.1", // only tailscale serve reaches it from outside
					LH_DATA_DIR: deps.dataDir(),
					LH_AUTH_FILE: deps.authFile(),
					// The phone's browser arrives with the ts.net host name.
					LH_ALLOWED_HOSTS: [host, shortName].join(","),
					LH_PHONE_SERVER: "1",
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const fwd = (buf) => buf.toString().trimEnd().split("\n").forEach((l) => l && deps.log(`phone server: ${l}`));
		proc.stdout.on("data", fwd);
		proc.stderr.on("data", fwd);
		proc.on("exit", (code, signal) => {
			deps.log(`phone server exited (code=${code} signal=${signal})`);
			if (child === proc) child = null;
		});
		child = proc;
		return proc;
	}

	function stopServer() {
		const proc = child;
		child = null;
		if (!proc) return;
		try { proc.kill("SIGTERM"); } catch { /* gone */ }
		setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* gone */ } }, 3000).unref?.();
	}

	async function doStart() {
		lastError = null;
		const net = await tailnet();
		if (!net.installed) throw new Error("Tailscale isn't installed on this Mac. Install it, sign in, then try again.");
		if (!net.running || !net.host) throw new Error(`Tailscale isn't connected on this Mac${net.state ? ` (${net.state})` : ""}. Open Tailscale and sign in, then try again.`);
		if (!net.https) throw new Error("HTTPS certificates aren't enabled for your tailnet. Turn on HTTPS in the Tailscale admin console (DNS page), then try again.");
		if (!child) {
			if (await portInUse(PHONE_PORT)) throw new Error(`Port ${PHONE_PORT} is already in use (perhaps an older phone server started by hand). Quit it, then try again.`);
			startServer(net.host);
			if (!(await waitUp(`http://127.0.0.1:${PHONE_PORT}/`))) { stopServer(); throw new Error("The phone server didn't start. See the app log for details."); }
		}
		const res = await runTailscale(["serve", "--bg", "--https=443", `http://127.0.0.1:${PHONE_PORT}`], 15_000);
		if (!res.ok) {
			stopServer();
			throw new Error(res.timedOut
				? "Tailscale didn't finish publishing the link. Check that HTTPS is enabled for your tailnet, then try again."
				: `Tailscale refused to publish the link: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
		}
		writePref(true);
		deps.log(`phone: on at https://${net.host}`);
	}

	async function doStop() {
		lastError = null;
		writePref(false);
		await runTailscale(["serve", "--https=443", "off"], 10_000);
		stopServer();
		deps.log("phone: off");
	}

	function guarded(fn) {
		if (busy) return busy;
		busy = (async () => {
			try { await fn(); }
			catch (e) { lastError = e instanceof Error ? e.message : String(e); deps.log(`phone: ${lastError}`); }
			finally { busy = null; }
		})();
		return busy;
	}

	return {
		status,
		start: () => guarded(doStart).then(status),
		stop: () => guarded(doStop).then(status),
		/** At launch: bring phone mode back if it was left on. */
		resume: () => { if (readPref()) void guarded(doStart); },
		/** At quit: stop the phone server (the tailnet link stays configured
		 *  and comes back with the app). */
		shutdown: () => stopServer(),
	};
}

module.exports = { createPhoneMode, PHONE_PORT };
