import assert from "node:assert/strict";
import { it } from "node:test";
import { leanForView, recentForView } from "../src/core/instant-open.ts";

// LOCAL PATCH (instant-open) tests.
const big = "x".repeat(50_000);
const user = (id: string) => ({ id, role: "user", content: "hi", timestamp: 0 });
const call = (id: string) => ({ id, role: "assistant", stopReason: "toolUse", timestamp: 0, content: [{ type: "toolCall", id: `c_${id}`, name: "quiz", arguments: { question: big } }] });
const result = (id: string) => ({ id: `r_${id}`, role: "toolResult", toolCallId: `c_${id}`, toolName: "quiz", isError: false, timestamp: 0,
	content: [{ type: "text", text: "{}" }, { type: "image", data: big, mimeType: "image/png" }], details: { images: { thinking: [{ type: "image", data: "keep", mimeType: "image/png" }] } } });

it("leanForView drops only the model's copy of tool-result images", () => {
	const [r] = leanForView([result("a")] as never) as never as [{ content: { type: string; data?: string }[]; details: unknown }];
	assert.equal(r.content[1]!.data, "");
	assert.deepEqual(r.details, { images: { thinking: [{ type: "image", data: "keep", mimeType: "image/png" }] } });
});

it("recentForView keeps the newest steps within budget and never splits a call from its result", () => {
	const msgs = [user("u"), call("a"), result("a"), call("b"), result("b"), call("c"), result("c"), call("d")] as never[];
	const { messages, partial } = recentForView(msgs, 120_000);
	assert.equal(partial, true);
	const first = messages[0] as { role: string };
	assert.equal(first.role, "assistant", "starts at an assistant step");
	const ids = new Set(messages.map((m) => (m as { id: string }).id));
	for (const m of messages as { role: string; toolCallId?: string }[]) if (m.role === "toolResult") assert.ok(ids.has(m.toolCallId!.slice(2)), "its call is in the slice");
	assert.deepEqual(recentForView([user("u"), call("a")] as never[], 10_000_000), { messages: [user("u"), call("a")], partial: false });
});
