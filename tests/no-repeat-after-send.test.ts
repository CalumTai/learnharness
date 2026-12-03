import assert from "node:assert/strict";
import { it } from "node:test";
import { projectView } from "../src/core/view.ts";
import { restatesDelivered } from "../src/core/native-messages.ts";

// LOCAL PATCH (no-repeat-after-send) tests.
const send = (id: string, message: string) => ({ id, role: "assistant", stopReason: "toolUse", timestamp: 0,
	content: [{ type: "toolCall", id: `c_${id}`, name: "send_to_user", arguments: { message } }] });
const ack = (id: string) => ({ id: `r_${id}`, role: "toolResult", toolCallId: `c_${id}`, toolName: "send_to_user", isError: false, timestamp: 0, content: [{ type: "text", text: "ok" }] });
const text = (id: string, t: string) => ({ id, role: "assistant", stopReason: "stop", timestamp: 0, content: [{ type: "text", text: t }] });
const shown = (view: ReturnType<typeof projectView>) => view.flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text));

const SENT = "Yes to all three. For each session I can see its teaching map, its quiz record and its transcript. I can also leave a note for a session's tutor, or rewrite its brief.";
const REWORDED = "I can see every session in the folder and I can send notes to it. For each one I see its teaching map, its quiz record and the full transcript, and I can rewrite its brief.";

it("a reworded copy of the delivered reply, later in the same turn, is not shown again", () => {
	const view = projectView([
		{ id: "u", role: "user", content: "Can you see the sessions?", timestamp: 0 },
		send("a", SENT), ack("a"), text("b", REWORDED),
	] as never);
	assert.deepEqual(shown(view), ["Can you see the sessions?", SENT]);
});

it("new content after a send still shows, and a new turn starts fresh", () => {
	const NEW = "Separately, the L23 session hasn't been opened since Tuesday; want me to leave its tutor a note about Stokes orientation errors?";
	const view = projectView([
		{ id: "u", role: "user", content: "hi", timestamp: 0 },
		send("a", SENT), ack("a"), text("b", NEW),
		{ id: "u2", role: "user", content: "again?", timestamp: 0 },
		text("c", REWORDED),
	] as never);
	assert.deepEqual(shown(view), ["hi", SENT, NEW, "again?", REWORDED]);
});

it("restatesDelivered needs a real overlap and some length", () => {
	assert.equal(restatesDelivered(REWORDED, [SENT]), true);
	assert.equal(restatesDelivered("Done.", [SENT]), false);
	assert.equal(restatesDelivered(REWORDED, []), false);
});
