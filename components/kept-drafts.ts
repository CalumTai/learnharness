"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * LOCAL PATCH (keep-drafts): whatever is typed but not sent stays put when the
 * learner switches session, reloads or restarts the app. One localStorage
 * entry per box per session, "lh.draft.<chatId>[.<box>]", written on every
 * edit (no debounce: a quit right after a keystroke loses nothing).
 *
 * A box that belongs to one question or problem stores which one next to the
 * text, so a later question never inherits an earlier one's draft and the
 * entry is simply overwritten.
 */
const PREFIX = "lh.draft.";

export const draftSlot = (chatId: string, box?: string) => `${PREFIX}${chatId}${box ? `.${box}` : ""}`;

export function readDraftText(slot: string): string {
	try { return localStorage.getItem(slot) ?? ""; } catch { return ""; }
}

export function writeDraftText(slot: string, text: string): void {
	try { if (text.trim()) localStorage.setItem(slot, text); else localStorage.removeItem(slot); } catch { /* storage full or unavailable */ }
}

/** The draft saved for `owner` (a question or problem), or null. */
export function readOwnedDraft<T>(slot: string, owner: string): T | null {
	try {
		const saved = JSON.parse(localStorage.getItem(slot) ?? "null") as { owner?: unknown; value?: T } | null;
		return saved?.owner === owner ? saved.value ?? null : null;
	} catch { return null; }
}

export function writeOwnedDraft(slot: string, owner: string, value: unknown): void {
	writeDraftText(slot, value === null ? "" : JSON.stringify({ owner, value }));
}

/** A deleted session takes its drafts with it. */
export function forgetDrafts(chatId: string): void {
	try {
		const own = draftSlot(chatId);
		for (const key of Object.keys(localStorage)) if (key === own || key.startsWith(`${own}.`)) localStorage.removeItem(key);
	} catch { /* storage unavailable */ }
}

/**
 * Keeps a form's typed state. `value` is JSON-safe, null when nothing is
 * entered. A saved draft is handed to `restore` after mount and before paint
 * (the server's HTML cannot contain it), and only into an untouched form.
 */
export function useKeptDraft<T>(slot: string | undefined, owner: string, value: T | null, restore: (saved: T) => void): void {
	const latest = useRef({ value, restore });
	latest.current = { value, restore };
	const started = useRef<string | null>(null);
	useLayoutEffect(() => {
		if (!slot || latest.current.value !== null) return;
		const saved = readOwnedDraft<T>(slot, owner);
		if (saved !== null) latest.current.restore(saved);
	}, [slot, owner]);
	const serialized = JSON.stringify(value);
	useEffect(() => {
		if (!slot) return;
		// The first pass for an owner still sees the form from before restore.
		if (started.current !== owner) { started.current = owner; return; }
		writeOwnedDraft(slot, owner, latest.current.value);
	}, [slot, owner, serialized]);
}
