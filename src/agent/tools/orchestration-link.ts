import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { cardItemSchema, markSchema, slowTool } from "./practice-orchestrator.ts";
import { ASK_ORCHESTRATOR_TOOL, EXTEND_DRILL_TOOL, SAVE_CARDS_TOOL, VIEW_WORK_TOOL, MESSAGE_ORCHESTRATOR_TOOL, MESSAGE_SESSION_TOOL, READ_SESSION_TOOL } from "../../core/orchestration.ts";

/** LOCAL PATCH (orchestrator-link): tools that let a folder's orchestrator
 * and its sessions read each other and exchange notes. The server closes
 * over the chat id; these only shape the calls. */

export interface LinkCallbacks {
	role: "orchestrator" | "session";
	readSession: (input: { session: string; page?: number; query?: string }) => string;
	askOrchestrator?: (input: { question: string }) => string;
	messageOrchestrator?: (input: { message: string }) => string;
	messageSession?: (input: { session: string; message?: string; brief?: string }) => string;
	/** LOCAL PATCH (practice-orchestrator): drill sessions only. */
	extendDrill?: (input: { kind?: "more" | "easier" | "harder"; count?: number }) => string;
	/** LOCAL PATCH (practice-cards): drill sessions in an Exam Practice folder. */
	saveCards?: (input: any) => Promise<string>;
	viewWork?: (input: { problem?: number }) => Promise<{ text: string; images: { data: string; mimeType: string }[] }>;
}

const viewWorkSchema = Type.Object({
	problem: Type.Optional(Type.Integer({ minimum: 1, description: "Problem number in this drill (default the current one)." })),
});
const saveCardsSchema = Type.Object({
	problem: Type.Optional(Type.Integer({ minimum: 1, description: "Problem number in this drill (default the current one)." })),
	cards: Type.Array(cardItemSchema(false), { minItems: 1 }),
	annotations: Type.Optional(Type.Array(markSchema, { description: "Your red marks on the handwriting: page as in view_work, x/y percent of the full page from the grid. tick/cross at a line, circle or underline the wrong bit, a short note, the score." })),
});

function wrap<T>(run: (input: T) => string) {
	return async (input: T) => {
		try { return run(input); }
		catch (error) { return { ok: false, error: (error as Error).message }; }
	};
}

const readSchema = Type.Object({
	session: Type.String({ description: "The session: its session id (from the coverage sections in your prompt) or its title." }),
	page: Type.Optional(Type.Integer({ minimum: 1, description: "Transcript page, 1 = the beginning. Each page is about 30,000 characters." })),
	query: Type.Optional(Type.String({ description: "Words to search for. Returns the matching parts of the transcript instead of a page." })),
});

const askSchema = Type.Object({
	question: Type.String({ description: "What you (or the learner) want to know from the orchestrator, e.g. \"What will the session after this one cover?\"" }),
});

const noteSchema = Type.Object({
	message: Type.String({ description: "The note, written for the orchestrator. Self-contained, one short paragraph." }),
});

const messageSessionSchema = Type.Object({
	session: Type.String({ description: "The session: its session id (from the coverage overview) or its title." }),
	message: Type.Optional(Type.String({ description: "A note for that session's tutor, e.g. what another session already covered, what to skip, or what the learner asked for." })),
	brief: Type.Optional(Type.String({ description: "The session's COMPLETE new brief (replaces the old one). Omit to keep it. Empty string clears it." })),
});

const extendDrillSchema = Type.Object({
	kind: Type.Optional(Type.Union([Type.Literal("more"), Type.Literal("easier"), Type.Literal("harder")], { description: "more = same difficulty; easier / harder = one step down / up. Default more." })),
	count: Type.Optional(Type.Integer({ minimum: 1, maximum: 6, description: "How many problems to add (default 3)." })),
});

export function orchestrationLinkTools(cb: LinkCallbacks): AgentTool<any>[] {
	const tools: AgentTool<any>[] = [{
		name: READ_SESSION_TOOL,
		label: READ_SESSION_TOOL,
		description: "Read another session in this folder: its brief, teaching map with progress, and its actual transcript (the learner's words, the tutor's explanations, questions and how they were answered). Page through it, or pass a query to get only the matching parts.",
		parameters: readSchema,
		execute: serverExecute(READ_SESSION_TOOL, readSchema, wrap(cb.readSession)),
	}];
	if (cb.role === "session" && cb.askOrchestrator && cb.messageOrchestrator) {
		tools.push({
			name: ASK_ORCHESTRATOR_TOOL,
			label: ASK_ORCHESTRATOR_TOOL,
			description: "Ask this folder's orchestrator about the course: the full plan with every session's brief, the folder instructions, and the orchestrator's whole conversation with the learner come back for you to answer from. Use it when the learner asks about course structure, what another or a later session covers, or something they told the orchestrator. The question is also passed on to the orchestrator.",
			parameters: askSchema,
			execute: serverExecute(ASK_ORCHESTRATOR_TOOL, askSchema, wrap(cb.askOrchestrator)),
		}, {
			name: MESSAGE_ORCHESTRATOR_TOOL,
			label: MESSAGE_ORCHESTRATOR_TOOL,
			description: "Send a short note to this folder's orchestrator, which plans the sessions: e.g. the learner wants a topic added to a later session, this session covered something beyond its brief, or the learner is struggling with a prerequisite another session should revisit.",
			parameters: noteSchema,
			execute: serverExecute(MESSAGE_ORCHESTRATOR_TOOL, noteSchema, wrap(cb.messageOrchestrator)),
		});
	}
	if (cb.extendDrill) {
		tools.push({
			name: EXTEND_DRILL_TOOL,
			label: EXTEND_DRILL_TOOL,
			description: "Add problems to this drill when the learner asks for more of the current kind of problem (\"more like this\", \"harder ones\", \"keep going\"). Raises the set total the learner sees; the new problems are like the current one and come next.",
			parameters: extendDrillSchema,
			execute: serverExecute(EXTEND_DRILL_TOOL, extendDrillSchema, wrap(cb.extendDrill)),
		});
	}
	if (cb.viewWork && cb.saveCards) {
		const viewWork = slowTool(VIEW_WORK_TOOL, "See the learner's handwriting for a problem of this drill with a percent grid, to place your marks and cut out each part's working before save_question_cards.", viewWorkSchema, cb.viewWork);
		const saveCards = slowTool(SAVE_CARDS_TOOL, "Save the question cards for a problem you just marked (right before conclude): one card, or one per self-contained part with the shared setup copied into each. Each card = the question, the learner's handwriting cut to that part with your red marks, and the model answer. The learner flips through them later and exports them as a PDF.", saveCardsSchema, cb.saveCards);
		if (viewWork) tools.push(viewWork);
		if (saveCards) tools.push(saveCards);
	}
	if (cb.role === "orchestrator" && cb.messageSession) {
		tools.push({
			name: MESSAGE_SESSION_TOOL,
			label: MESSAGE_SESSION_TOOL,
			description: "Leave a note for one session's tutor and/or replace its brief, to steer what it covers (e.g. skip what another session already taught, or add what the learner asked for). The tutor sees it from its next reply; nothing is started.",
			parameters: messageSessionSchema,
			execute: serverExecute(MESSAGE_SESSION_TOOL, messageSessionSchema, wrap(cb.messageSession)),
		});
	}
	return tools;
}
