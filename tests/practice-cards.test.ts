import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-cards-"));
import { it } from "node:test";

// LOCAL PATCH (practice-cards): question cards from drills and papers.

/** A plain 40×20 PNG (white) via resvg. */
async function png(w = 400, h = 200): Promise<Buffer> {
	const { Resvg } = await import("@resvg/resvg-js");
	return Buffer.from(new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fff"/><path d="M10,10 L${w - 10},${h - 10}" stroke="#000"/></svg>`).render().asPng());
}

it("reads a drill's problems, handwriting and conclusions", async () => {
	const { drillProblems } = await import("../src/server/practice-cards.ts");
	const img = (await png()).toString("base64");
	const messages = [
		{ role: "assistant", content: [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "(a) Define. (b) Prove.", modelSolution: "(a) Def. (b) Proof." } }] },
		{ role: "toolResult", toolCallId: "p1", toolName: "problem", isError: false, content: [] },
		{ role: "custom", customType: "practice-thinking", details: { problemCallId: "p1", text: "", images: [{ type: "image", data: img, mimeType: "image/png" }] } },
		{ role: "custom", customType: "practice-thinking", details: { problemCallId: "p1", text: "retry", images: [{ type: "image", data: img, mimeType: "image/png" }] } },
		{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "movedOn", verdict: "ε and δ swapped", missClass: "execution" } }] },
		{ role: "toolResult", toolCallId: "c1", toolName: "conclude", isError: false, content: [] },
		{ role: "assistant", content: [{ type: "text", text: "## Problem 1: (a) 5/5, (b) 2/5" }] },
		{ role: "assistant", content: [{ type: "toolCall", id: "bad", name: "problem", arguments: { statement: "x" } }] },
		{ role: "toolResult", toolCallId: "bad", toolName: "problem", isError: true, content: [] },
		{ role: "assistant", content: [{ type: "toolCall", id: "p2", name: "problem", arguments: { statement: "Q2", modelSolution: "A2" } }] },
	];
	const out = drillProblems({ messages } as never);
	assert.equal(out.length, 2, "the failed pose is skipped");
	assert.equal(out[0]!.pages.length, 2);
	assert.equal(out[0]!.conclude?.verdict, "ε and δ swapped");
	assert.match(out[0]!.feedback, /Problem 1/);
	assert.equal(out[1]!.n, 2);
	assert.equal(out[1]!.conclude, undefined);
});

it("reads the marks out of the tutor's message", async () => {
	const { marksFromFeedback } = await import("../src/server/practice-cards.ts");
	assert.deepEqual(marksFromFeedback("## Problem 4: (a) 4/5, (b) 3.5/5, total 7.5/10\n\nYou got…"), { marks: 7.5, max: 10 });
	assert.deepEqual(marksFromFeedback("## Problem 5: 5/10 ((a) 4/5, (b) 1/5)"), { marks: 5, max: 10 });
	assert.deepEqual(marksFromFeedback("## Problem 1: (a) 5/5, (b) 2/5"), { marks: 7, max: 10 });
	assert.deepEqual(marksFromFeedback("## Problem 3: (a) 5/5, (b) 4/5 after hints. Total 9/10"), { marks: 9, max: 10 });
	assert.equal(marksFromFeedback("Nice work."), null);
});

it("cuts a part out of a page with the marks drawn on", async () => {
	const { markedCrop } = await import("../src/server/practice-cards.ts");
	const { checkImageDimensions } = await import("../src/agent/tools/learner-image-dimensions.ts");
	const out = await markedCrop({ bytes: await png(800, 1000), mime: "image/png" }, [{ page: 1, x: 50, y: 30, kind: "cross" }], 20, 60);
	const d = checkImageDimensions(out, "image/png");
	assert.equal(d.width, 800);
	assert.ok(Math.abs(d.height / d.width - 0.5) < 0.02, `a 40% band of a 1.25 page is 0.5 wide: ${d.width}×${d.height}`);
});

it("saves a drill's cards, keeps flips across a re-save, and lists them for the orchestrator", async () => {
	const { practiceStore } = await import("../src/store/practice.ts");
	const { reviewCard, cardsDir } = await import("../src/server/practice-cards.ts");
	const { cardsStateText } = await import("../src/core/practice.ts");
	const F = "folder_c";
	practiceStore.update(F, (s) => {
		s.cards.push({ id: "card_1", source: { kind: "drill", chatId: "chat_d", title: "D1 · 5 Dec — Defs", problem: 3 }, part: "b", question: "Q", modelAnswer: "A", marks: 4, max: 5, feedback: "f", mistakes: [{ type: "setup", note: "P0 ∈ D missing" }], images: [], createdAt: "2026-12-05T10:00:00Z" });
	});
	reviewCard(F, "card_1", "again");
	const c = practiceStore.read(F).cards[0]!;
	assert.deepEqual({ again: c.review?.again, got: c.review?.got, last: c.review?.last }, { again: 1, got: 0, last: "again" });
	const text = cardsStateText(practiceStore.read(F).cards);
	assert.match(text, /1 cards, 1 with lost marks/);
	assert.match(text, /Marked "Again"[\s\S]*D1 Problem 3\(b\): 4\/5 · setup: P0 ∈ D missing/);
	assert.ok(cardsDir(F).endsWith(path.join("practice", F, "cards")));
	assert.throws(() => cardsDir("../x"));
});

it("serves cards and flips through the API", async () => {
	const { GET, PATCH } = await import("../app/api/practice/[folder]/cards/route.ts");
	const params = { params: Promise.resolve({ folder: "folder_c" }) };
	const list = await (await GET(new Request("http://x"), params)).json() as { cards: { id: string }[] };
	assert.equal(list.cards.length, 1);
	const ok = await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ id: "card_1", result: "got" }) }), params);
	assert.equal(ok.status, 200);
	assert.equal((await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ id: "card_1", result: "maybe" }) }), params)).status, 400);
	const { GET: IMAGE } = await import("../app/api/practice/[folder]/cards/[name]/route.ts");
	assert.equal((await IMAGE(new Request("http://x"), { params: Promise.resolve({ folder: "folder_c", name: "../../x.png" }) })).status, 404);
});

it("typesets cards for the phone", async () => {
	const { cardsTex } = await import("../src/server/practice-latex.ts");
	const tex = cardsTex([{ id: "c", source: { kind: "paper", paperId: "p", title: "Paper 1", n: 2 }, part: "a", question: "Let $f(x)=x^2$. (a) Find $f'$.", modelAnswer: "(a) $f'(x) = 2x$ [2]", marks: 1, max: 2, feedback: "Chain rule.", mistakes: [{ type: "algebra", note: "dropped the 2" }], images: ["c-1.png"], createdAt: "x" }], { title: "Cards", hideAnswers: false, has: () => true });
	assert.match(tex, /a5paper/);
	assert.match(tex, /Paper 1 \\textperiodcentered\{\} Q2\(a\) \\textperiodcentered\{\} \\color\{markred\}1\/2/);
	assert.match(tex, /\\work\{c-1\.png\}/);
	assert.match(tex, /\\item dropped the 2/);
	assert.match(tex, /\\cardlabel\{Model answer\}/);
	assert.doesNotMatch(cardsTex([], { title: "x", hideAnswers: true, has: () => true }), /Model answer/);
});
