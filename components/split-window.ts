import type { SidePassage } from "@/components/use-side-thread";

export type SplitRole = "unavailable" | "none" | "conversation" | "dock";

export type SplitMessage =
	| { type: "lesson"; chatId: string | null }
	| { type: "side-open"; chatId: string; sourceMessageId?: string; questionCallId?: string; passage?: SidePassage }
	| { type: "insert-link"; chatId: string; link: string };
