/** LOCAL PATCH (keep-drafts): typed-but-unsent text survives leaving a session. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { act, useState } from "react";
import { draftSlot, forgetDrafts, readDraftText, readOwnedDraft, useKeptDraft, writeDraftText, writeOwnedDraft } from "../components/kept-drafts.ts";

/** linkedom has no Storage; keys are own properties, as in a browser. */
const methods = {
	getItem(this: Record<string, string>, key: string) { return Object.hasOwn(this, key) ? this[key]! : null; },
	setItem(this: Record<string, string>, key: string, value: string) { this[key] = value; },
	removeItem(this: Record<string, string>, key: string) { delete this[key]; },
	clear(this: Record<string, string>) { for (const key of Object.keys(this)) delete this[key]; },
};
const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { window, document, localStorage: Object.create(methods), IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => localStorage.clear());

let type!: (value: string) => void;
function Box({ slot, owner }: { slot: string; owner: string }) {
	const [text, setText] = useState("");
	type = setText;
	useKeptDraft<string>(slot, owner, text || null, setText);
	return <p>{text}</p>;
}
async function open(owner: string, slot = draftSlot("a", "question")) {
	const host = document.createElement("div");
	const root = createRoot(host);
	await act(async () => root.render(<Box key={owner} slot={slot} owner={owner} />));
	return { text: () => host.textContent, type: (value: string) => act(async () => type(value)), leave: () => act(async () => root.unmount()) };
}

describe("kept drafts", () => {
	it("comes back after leaving, and goes once cleared", async () => {
		let box = await open("q1");
		await box.type("half an answer");
		await box.leave();
		box = await open("q1");
		assert.equal(box.text(), "half an answer");
		await box.type("");
		await box.leave();
		box = await open("q1");
		assert.equal(box.text(), "");
		assert.equal(Object.keys(localStorage).length, 0);
	});

	it("never leaks into another question or session", async () => {
		const box = await open("q1");
		await box.type("for q1");
		await box.leave();
		assert.equal((await open("q2")).text(), "");
		assert.equal((await open("q1", draftSlot("b", "question"))).text(), "");
		assert.equal(readOwnedDraft(draftSlot("a", "question"), "q1"), "for q1");
	});

	it("deleting a session removes its drafts only", () => {
		writeDraftText(draftSlot("a"), "x");
		writeOwnedDraft(draftSlot("a", "question"), "q", "y");
		writeDraftText(draftSlot("ab"), "keep");
		forgetDrafts("a");
		assert.equal(Object.keys(localStorage).length, 1);
		assert.equal(readDraftText(draftSlot("ab")), "keep");
	});

	it("unreadable storage is an empty draft", () => {
		localStorage.setItem(draftSlot("a", "question"), "{broken");
		assert.equal(readOwnedDraft(draftSlot("a", "question"), "q"), null);
	});
});
