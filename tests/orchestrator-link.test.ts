import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Isolated data dir: the stores are imported lazily below, after this runs.
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-orch-link-"));
import { it } from "node:test";

// LOCAL PATCH (orchestrator-link) tests.

async function setup() {
	const { changeOrchestration, startThreadFromChat } = await import("../src/server/orchestration.ts");
	const { sourceDirectory } = await import("../src/server/source-organization.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const { graphStore } = await import("../src/store/graph.ts");
	const root = sourceDirectory.change({ action: "create-folder", name: "MATH 2024", parentId: null }).createdFolderId!;
	const orch = changeOrchestration({ action: "spawn-orchestrator", folderId: root }).chatId!;
	chatStore.saveMessages(orch, [
		{ id: "u1", role: "user", content: "Split Stewart ch.15 into lectures. Exam on 18 Dec.", timestamp: 0 },
		{ id: "a1", role: "assistant", content: [{ type: "text", text: "Here is the split." }, { type: "toolCall", id: "call_p", name: "propose_threads",
			arguments: { resource: "Stewart ch.15", chunks: [{ title: "L14 — Double integrals", brief: "§15.1-15.2, Fubini" }, { title: "L15 — Polar coordinates", brief: "§15.3 only; Fubini is done in L14" }, { title: "L16 — Gaussian integral", brief: "§15.3 examples" }] } }],
			timestamp: 0 },
	] as never);
	startThreadFromChat(orch, { chunk: 1 });
	startThreadFromChat(orch, { chunk: 2 });
	const l14 = chatStore.listChats().find((c) => c.title.startsWith("L14"))!.id;
	const l15 = chatStore.listChats().find((c) => c.title.startsWith("L15"))!.id;
	// L14 has a teaching map, a quiz answered right, and a graph proposition.
	const rec = chatStore.getChat(l14)!;
	fs.writeFileSync(path.join(process.env.LH_DATA_DIR!, "chats", `${l14}.json`), JSON.stringify({
		...rec,
		tree: { nodes: [{ id: "fubini", title: "Fubini's theorem" }, { id: "type1", title: "Type I regions" }], edges: [] },
		messages: [
			{ id: "u", role: "user", content: "Let's start this part: L14.", timestamp: 0 },
			{ id: "a", role: "assistant", content: [{ type: "toolCall", id: "send", name: "send_to_user", arguments: { message: "Fubini lets you swap the order of integration on a rectangle." } },
				{ type: "toolCall", id: "q1", name: "quiz", arguments: { type: "check", nodeId: "fubini", question: "Which order is valid?", options: [] } }], timestamp: 0 },
			{ id: "r", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: JSON.stringify({ kind: "quiz", answers: [{ label: "Either" }], correct: true, confidence: 80 }) }], isError: false, timestamp: 0 },
		],
	}));
	graphStore.appendNode({ id: "n_fub", name: "Fubini's theorem", statement: "On a rectangle, iterated integrals in either order equal the double integral.", aliases: [], createdAt: "2026-12-01T00:00:00.000Z", provenance: [{ chatId: l14, messageId: "a" }] } as never);
	return { root, orch, l14, l15 };
}

it("sessions see the course plan, other sessions' coverage and the tools; the orchestrator sees coverage for all", async () => {
	const { linkContextFor, readSessionFromChat, askOrchestratorFromChat, messageOrchestratorFromChat, messageSessionFromChat } = await import("../src/server/orchestration-link.ts");
	const { orchestrationStore } = await import("../src/store/orchestration.ts");
	const { orch, l14, l15 } = await setup();

	const child = linkContextFor(l15);
	assert.equal(child.role, "session");
	const text = child.sections.join("\n\n");
	assert.match(text, /Course plan[\s\S]*1\. L14 — Double integrals  \(session: L14/);
	assert.match(text, /2\. L15 — Polar coordinates  ← THIS SESSION/);
	assert.match(text, /3\. L16 — Gaussian integral  \(not started yet\)/);
	assert.match(text, /What the other sessions[\s\S]*## L14[\s\S]*▶ Fubini's theorem|✓ Fubini's theorem/);
	assert.match(text, /Propositions learned \(1\): Fubini's theorem/);
	assert.match(text, /questions: 1 asked, 1 right, 0 wrong/);
	assert.doesNotMatch(text, /## L15/, "a session's overview leaves itself out");

	const top = linkContextFor(orch);
	assert.equal(top.role, "orchestrator");
	assert.match(top.sections.join("\n"), /Coverage across your sessions[\s\S]*## L14[\s\S]*## L15/);

	// Reading another session: header + transcript, page or query.
	const read = readSessionFromChat(l15, { session: "L14" });
	assert.match(read, /Brief: §15\.1-15\.2, Fubini/);
	assert.match(read, /\[TUTOR\] Fubini lets you swap[\s\S]*\(quiz on fubini\) Which order is valid\?[\s\S]*\[LEARNER ANSWERED\] Either \(correct\), confidence 80/);
	assert.match(readSessionFromChat(l15, { session: l14, query: "swap order" }), /excerpt\(s\) matching[\s\S]*swap the order/);
	assert.throws(() => readSessionFromChat(l15, { session: "nope" }), /No session "nope"/);

	// Asking the orchestrator returns its plan and conversation and logs the question.
	const ask = askOrchestratorFromChat(l15, { question: "What does L16 cover?" });
	assert.match(ask, /3\. L16 — Gaussian integral \(not started\)\n   Brief: §15\.3 examples/);
	assert.match(ask, /\[LEARNER\] Split Stewart ch\.15[\s\S]*Exam on 18 Dec/);
	assert.match(messageOrchestratorFromChat(l15, { message: "Learner wants more polar practice in L16." }), /Sent to the orchestrator/);
	const inbox = linkContextFor(orch).sections.join("\n");
	assert.match(inbox, /Notes from your sessions[\s\S]*asked: What does L16 cover\?[\s\S]*more polar practice/);

	// The orchestrator steers a session: note + new brief.
	assert.match(messageSessionFromChat(orch, { session: "L15", message: "Fubini is done; recap it in one line.", brief: "§15.3 polar only." }), /replaced its brief and left the note/);
	assert.equal(orchestrationStore.read().threads[l15]?.brief, "§15.3 polar only.");
	assert.match(linkContextFor(l15).sections.join("\n"), /Notes from the orchestrator for this session[\s\S]*recap it in one line/);
	assert.throws(() => messageSessionFromChat(l15, { session: "L14", message: "hi" }), /Only a folder orchestrator/);
	assert.throws(() => askOrchestratorFromChat(orch, { question: "x" }), /not in a folder with an orchestrator/);
});

it("chats outside an orchestrated folder get nothing; overlaps are detected across sessions", async () => {
	const { linkContextFor, overlapsAcross } = await import("../src/server/orchestration-link.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const loose = chatStore.createChat("Loose").id;
	assert.deepEqual(linkContextFor(loose), { sections: [], scope: null, role: null });
	const o = overlapsAcross([
		{ id: "a", title: "L14", plan: [{ title: "Fubini's theorem on rectangles", status: "visited" }], propositions: ["Fubini's theorem"] },
		{ id: "b", title: "L15", plan: [{ title: "Fubini theorem rectangles recap", status: "upcoming" }], propositions: ["Fubini's theorem", "Polar area element"] },
	]);
	assert.ok(o.some((x) => /fubini s theorem.*L14 \| L15/.test(x)));
	assert.ok(o.some((x) => /Fubini's theorem on rectangles.*~.*Fubini theorem rectangles recap/.test(x)));
});

it("agents in an orchestrated folder get the link tools by role", async () => {
	const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
	const { chatStore } = await import("../src/store/chats.ts");
	const { jobStore } = await import("../src/store/jobs.ts");
	const { createFauxCore } = await import("@earendil-works/pi-ai");
	const faux = createFauxCore({});
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const chatId = chatStore.createChat("link pin").id;
	const ctx = { chatId, chatStore, deliver: () => {}, jobStore, spawn: () => {} };
	const names = (a: ReturnType<typeof createProberAgent>) => a.state.tools.map((t) => t.name);
	const asked: string[] = [];
	const child = createProberAgent(ctx, { engine, chatId, folderLayer: { instructions: [], orchestrator: false, link: { role: "session", readSession: () => "r", askOrchestrator: ({ question }) => { asked.push(question); return "plan"; }, messageOrchestrator: () => "sent" } } });
	assert.ok(["read_session", "ask_orchestrator", "message_orchestrator", "probe_done"].every((n) => names(child).includes(n)));
	assert.ok(!names(child).includes("message_session"));
	await child.state.tools.find((t) => t.name === "ask_orchestrator")!.execute("c1", { question: "What's next?" }, new AbortController().signal);
	assert.deepEqual(asked, ["What's next?"]);
	const orch = createProberAgent(ctx, { engine, chatId, folderLayer: { instructions: [], orchestrator: true, link: { role: "orchestrator", readSession: () => "r", messageSession: () => "ok" } } });
	assert.ok(["read_session", "message_session", "propose_threads"].every((n) => names(orch).includes(n)));
	assert.ok(!names(orch).includes("ask_orchestrator"));
	const plain = createProberAgent(ctx, { engine, chatId });
	assert.ok(!names(plain).includes("read_session"));
});
