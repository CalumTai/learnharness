import type { LhMessage } from "../../src/core/native-messages.ts";

/** Synthetic lesson records shared by the split-screen window tests, so a
 *  dock-window absence and its lesson-layout presence are checked on the
 *  very same transcript. */

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (id: string, content: unknown[], stopReason: "stop" | "toolUse"): LhMessage =>
	({ id, role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content }) as LhMessage;
const toolResult = (toolCallId: string, toolName: string, details?: unknown): LhMessage =>
	({ id: `r-${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 1 }) as LhMessage;

/** A presented plan (plan_init with its tree) and then a pending question:
 *  the lesson layout shows the plan marginalia beside the question. */
export const plannedQuestion: LhMessage[] = [
	assistant("plan", [
		{ type: "text", text: "Here is the plan." },
		{ type: "toolCall", id: "pi", name: "plan_init", arguments: { mermaid: "graph TD\n  roots[Roots] --> factoring[Factoring]\n" } },
	], "toolUse"),
	toolResult("pi", "plan_init", { ok: true, tree: { nodes: [{ id: "roots", title: "Roots" }, { id: "factoring", title: "Factoring" }], edges: [{ from: "roots", to: "factoring" }], version: 1 } }),
	assistant("question", [
		{ type: "text", text: "A synthetic passage about roots." },
		{ type: "toolCall", id: "pending", name: "explain", arguments: { question: "Explain the result", correctAnswer: "Fixture" } },
	], "toolUse"),
];
