import type { LhMessage } from "./native-messages.ts";

/**
 * LOCAL PATCH (instant-open): what a session view needs first.
 *
 * - leanForView: tool results keep a second copy of every iPad/answer image
 *   in `content` (for the model); the view renders them from `details`. The
 *   view's copy drops that image data (half of a long session's bytes).
 * - recentForView: the newest learner turns, up to a byte budget, starting
 *   at a learner message so no tool result is cut from its call. The rest of
 *   the history loads right after the first paint.
 */

export function leanForView(messages: readonly LhMessage[]): LhMessage[] {
	return messages.map((m) => {
		if (m.role !== "toolResult" || !Array.isArray(m.content) || !m.content.some((c) => c.type === "image")) return m;
		return { ...m, content: m.content.map((c) => (c.type === "image" ? { ...c, data: "" } : c)) } as LhMessage;
	});
}

const sizeOf = (m: LhMessage) => { try { return JSON.stringify(m).length; } catch { return 0; } };

/** A safe place to start a slice: a learner message, or an assistant step
 * whose previous message is not an assistant (so every earlier tool call has
 * its result before the cut; results directly follow their call). */
function cutsCleanly(messages: readonly LhMessage[], i: number): boolean {
	const m = messages[i]!;
	if (m.role === "user") return true;
	if (m.role !== "assistant" || i === 0) return false;
	return messages[i - 1]!.role !== "assistant";
}

export function recentForView(messages: readonly LhMessage[], budget = 120_000): { messages: LhMessage[]; partial: boolean } {
	let bytes = 0;
	for (let i = messages.length - 1; i > 0; i--) {
		bytes += sizeOf(messages[i]!);
		if (bytes >= budget && cutsCleanly(messages, i)) return { messages: messages.slice(i), partial: true };
	}
	return { messages: [...messages], partial: false };
}
