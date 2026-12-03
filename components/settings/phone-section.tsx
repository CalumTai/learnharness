"use client";

/**
 * LOCAL PATCH (phone-mode): Settings → Phone. Turns phone mode on/off,
 * shows the link and its QR code, what is and isn't ready, and the setup
 * guide. The work happens in the desktop shell (electron/phone-mode.cjs).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckIcon, CircleIcon, CopyIcon, Loader2Icon, SmartphoneIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import qrcode from "@/components/vendor/qrcode-generator.mjs";

export interface PhoneStatus {
	enabled: boolean;
	tailscale: { installed: boolean; running: boolean; host: string | null; https: boolean; state?: string; detail?: string };
	serverRunning: boolean;
	published: boolean;
	url: string | null;
	port: number;
	busy: boolean;
	error: string | null;
	unavailable?: string;
}

export interface PhoneBridge {
	status: () => Promise<PhoneStatus>;
	start: () => Promise<PhoneStatus>;
	stop: () => Promise<PhoneStatus>;
}

const bridge = (): PhoneBridge | undefined => (typeof window === "undefined" ? undefined : (window as unknown as { lh?: { phone?: PhoneBridge } }).lh?.phone);

/** A QR code as crisp SVG squares (no canvas, scales with the theme). */
export function QrCode({ text, size = 168 }: { text: string; size?: number }) {
	const cells = useMemo(() => {
		const qr = qrcode(0, "M");
		qr.addData(text);
		qr.make();
		const n = qr.getModuleCount();
		const dark: string[] = [];
		for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push(`M${c + 2} ${r + 2}h1v1h-1z`);
		return { n: n + 4, d: dark.join("") };
	}, [text]);
	return (
		<svg role="img" aria-label={`QR code for ${text}`} width={size} height={size} viewBox={`0 0 ${cells.n} ${cells.n}`} shapeRendering="crispEdges" className="rounded-md bg-white">
			<path d={cells.d} fill="#000" />
		</svg>
	);
}

function Check({ ok, label, hint }: { ok: boolean | null; label: string; hint?: string }) {
	return (
		<li className="flex items-start gap-2 text-xs">
			{ok === null ? <CircleIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /> : ok
				? <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
				: <XIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />}
			<span>
				<span className={ok === false ? "text-foreground" : "text-muted-foreground"}>{label}</span>
				{hint && ok === false && <span className="block text-muted-foreground">{hint}</span>}
			</span>
		</li>
	);
}

export function PhoneSection() {
	const [status, setStatus] = useState<PhoneStatus | null>(null);
	const [working, setWorking] = useState<"start" | "stop" | null>(null);
	const [copied, setCopied] = useState(false);
	const available = bridge() !== undefined;

	const refresh = useCallback(async () => {
		const b = bridge();
		if (!b) return;
		try { setStatus(await b.status()); } catch { /* window closing */ }
	}, []);
	useEffect(() => {
		void refresh();
		const t = setInterval(() => void refresh(), 5000);
		return () => clearInterval(t);
	}, [refresh]);

	const act = async (op: "start" | "stop") => {
		const b = bridge();
		if (!b) return;
		setWorking(op);
		try { setStatus(await b[op]()); } finally { setWorking(null); }
	};

	const on = Boolean(status?.enabled && status.serverRunning && status.published);
	const ts = status?.tailscale;

	return (
		<div className="flex flex-col gap-4 text-sm" data-testid="phone-section">
			<p className="text-xs text-muted-foreground">
				Use LearnHarness from your iPhone or iPad, with the same sessions, graph and progress as this Mac. The link only works on devices signed in to your own Tailscale account. Nothing is put on the public internet.
			</p>

			{!available ? (
				<p className="rounded-lg border p-3 text-xs text-muted-foreground">Phone mode is controlled from the LearnHarness desktop app.</p>
			) : status?.unavailable ? (
				<p className="rounded-lg border p-3 text-xs text-muted-foreground">{status.unavailable}</p>
			) : (
				<div className="flex flex-col gap-3 rounded-lg border p-3">
					<div className="flex items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<SmartphoneIcon className="size-4 text-muted-foreground" />
							<span className="font-medium">Phone mode</span>
							<span className={`rounded-full px-2 py-0.5 text-[11px] ${on ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>
								{on ? "On" : status?.enabled ? "Starting…" : "Off"}
							</span>
						</div>
						{status?.enabled ? (
							<Button type="button" size="xs" variant="outline" disabled={working !== null} onClick={() => void act("stop")} data-testid="phone-stop">
								{working === "stop" && <Loader2Icon className="size-3 animate-spin" />}Turn off
							</Button>
						) : (
							<Button type="button" size="xs" disabled={working !== null} onClick={() => void act("start")} data-testid="phone-start">
								{working === "start" && <Loader2Icon className="size-3 animate-spin" />}Turn on
							</Button>
						)}
					</div>

					{status?.error && <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{status.error}</p>}

					<ul className="flex flex-col gap-1">
						<Check ok={ts ? ts.installed : null} label="Tailscale installed on this Mac" hint="Install it from tailscale.com/download, then sign in." />
						<Check ok={ts ? ts.running : null} label={ts?.host ? `Tailscale connected as ${ts.host}` : "Tailscale connected"} hint="Open Tailscale from the menu bar and sign in. If it says connected but phones can't reach it, quit and reopen Tailscale." />
						<Check ok={ts ? ts.https : null} label="HTTPS certificates enabled for your tailnet" hint="Tailscale admin console → DNS → turn on MagicDNS and HTTPS Certificates." />
						<Check ok={status ? status.serverRunning : null} label="Phone server running" />
						<Check ok={status ? status.published : null} label="Link published to your tailnet" />
					</ul>

					{on && status?.url && (
						<div className="flex flex-wrap items-center gap-4 border-t pt-3">
							<QrCode text={status.url} />
							<div className="flex min-w-0 flex-1 flex-col gap-2">
								<span className="text-xs text-muted-foreground">Scan with your phone's camera, or open:</span>
								<code className="break-all rounded-md bg-muted px-2 py-1 text-xs">{status.url}</code>
								<Button type="button" size="xs" variant="outline" className="self-start" onClick={() => {
									void navigator.clipboard?.writeText(status.url!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
								}}>
									<CopyIcon className="size-3" />{copied ? "Copied" : "Copy link"}
								</Button>
							</div>
						</div>
					)}
				</div>
			)}

			<div className="flex flex-col gap-2">
				<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Set up (once)</h3>
				<ol className="flex list-decimal flex-col gap-1.5 pl-5 text-xs text-muted-foreground">
					<li><span className="text-foreground">On this Mac:</span> install Tailscale (tailscale.com/download) and sign in.</li>
					<li><span className="text-foreground">On your iPhone/iPad:</span> install Tailscale from the App Store and sign in with the <em>same</em> account.</li>
					<li><span className="text-foreground">Turn on HTTPS:</span> in the Tailscale admin console (login.tailscale.com → DNS), enable MagicDNS and HTTPS Certificates. Phones need HTTPS to send messages.</li>
					<li><span className="text-foreground">Here:</span> press Turn on. When every line above has a tick, the link and QR code appear.</li>
					<li><span className="text-foreground">On the phone:</span> switch Tailscale on, then scan the QR code (or open the link in Safari). The first load can take a few seconds.</li>
					<li><span className="text-foreground">Optional:</span> in Safari, Share → Add to Home Screen, for an app icon that opens straight in.</li>
				</ol>
				<h3 className="mt-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Good to know</h3>
				<ul className="flex list-disc flex-col gap-1.5 pl-5 text-xs text-muted-foreground">
					<li>Phone mode runs inside the app: the Mac must be awake with LearnHarness open. It turns itself back on when you reopen the app.</li>
					<li>Don't type in the same session on the Mac and the phone at the same time; use one device per session at a time.</li>
					<li>Only one VPN can be on at a time on iPhone. Turn other VPN apps (for example Surfshark) off while you use Tailscale. On the Mac, if the link stops loading after a VPN connects, quit and reopen Tailscale.</li>
					<li>Turn off removes the link from your tailnet and stops the phone server.</li>
				</ul>
			</div>
		</div>
	);
}
