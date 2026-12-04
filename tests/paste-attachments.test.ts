import assert from "node:assert/strict";
import { it } from "node:test";
import { pastedName } from "../lib/pasted-name.ts";

// LOCAL PATCH (paste-attachments) tests.
it("names pasted files safely, giving screenshots a time and an extension", () => {
	const at = new Date(2026, 11, 4, 18, 5, 9);
	assert.equal(pastedName("image.png", "image/png", at), "Pasted 18.05.09.png");
	assert.equal(pastedName(null, "image/png", at), "Pasted 18.05.09.png");
	assert.equal(pastedName(encodeURIComponent("Week 3 notes.pdf"), "application/pdf", at), "Week 3 notes.pdf");
	assert.equal(pastedName(encodeURIComponent("../../etc/passwd"), "", at), "passwd");
	assert.equal(pastedName(encodeURIComponent("graph"), "image/jpeg", at), "graph.jpg");
	assert.equal(pastedName("%E0%A4%A", "image/png", at), "Pasted 18.05.09.png", "bad encoding falls back");
});
