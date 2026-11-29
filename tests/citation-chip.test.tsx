import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { CitationActionsContext, CitationChip, PlanNodeChip } from "../components/citation-chip.tsx";
import type { TutorCitation } from "../src/core/citations.ts";

const citation: TutorCitation = { version: 1, chatId: "c", messageId: "m", text: "the derivatives multiply", start: 0, end: 24, prefix: "", suffix: "" };
function documentFor(node: React.ReactNode) {
	return parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
}

describe("CitationChip", () => {
	it("composer variant offers the source and an add-comment pencil", () => {
		const document = documentFor(<CitationChip citation={citation} variant="composer" contentEditable={false} />);
		const buttons = [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
		assert.deepEqual(buttons, ["View cited tutor text: the derivatives multiply", "Add comment to citation"]);
	});

	it("labels with the comment and switches the pencil to editing", () => {
		const document = documentFor(<CitationChip citation={{ ...citation, comment: "I thought they add" }} variant="composer" />);
		assert.match(document.body.textContent!, /I thought they add/);
		assert.ok(document.querySelector('button[aria-label="Edit citation comment"]'));
	});

	it("without a comment editor the composer chip still opens its source but has no pencil", () => {
		const document = documentFor(<CitationActionsContext.Provider value={{ commentsEditable: false }}><CitationChip citation={citation} variant="composer" contentEditable={false} /></CitationActionsContext.Provider>);
		const buttons = [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
		assert.deepEqual(buttons, ["View cited tutor text: the derivatives multiply"]);
	});

	it("transcript variant has no pencil", () => {
		const document = documentFor(<CitationChip citation={citation} variant="transcript" />);
		assert.equal(document.querySelector('button[aria-label="Add comment to citation"]'), null);
		assert.ok(document.querySelector('[data-testid="citation-chip"]'));
	});
});

describe("PlanNodeChip", () => {
	const planNode = { version: 1 as const, kind: "plan-node" as const, chatId: "c", messageId: "m", nodeId: "n", title: "Roots" };
	it("composer variant edits its comment", () => {
		const document = documentFor(<PlanNodeChip planNode={planNode} variant="composer" contentEditable={false} />);
		const buttons = [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
		assert.equal(buttons.length, 2);
		assert.match(buttons[0]!, /^Edit comment on plan node Roots/);
		assert.equal(buttons[1], "Add comment to plan node");
	});

	it("without a comment editor the composer chip only opens the node's card", () => {
		const document = documentFor(<CitationActionsContext.Provider value={{ commentsEditable: false }}><PlanNodeChip planNode={planNode} variant="composer" contentEditable={false} /></CitationActionsContext.Provider>);
		const buttons = [...document.querySelectorAll("button")];
		assert.equal(buttons.length, 1);
		assert.match(buttons[0]!.getAttribute("aria-label")!, /^Comment on plan node Roots/);
		assert.equal(buttons[0]!.getAttribute("aria-expanded"), "false");
	});
});

describe("CitationQuoteCard", () => {
	it("shows the full quote, the comment and a Go to source button", async () => {
		const { CitationQuoteCard } = await import("../components/citation-chip.tsx");
		const document = documentFor(<CitationQuoteCard citation={{ ...citation, text: "line one\nline two", comment: "why?" }} onOpenSource={() => {}} />);
		assert.equal(document.querySelector("blockquote")!.textContent, "line one\nline two");
		assert.match(document.body.textContent!, /why\?/);
		assert.equal(document.querySelector("button")!.textContent, "Go to source");
	});
});
