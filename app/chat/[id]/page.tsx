import { notFound } from "next/navigation";
import { Chat } from "@/components/chat";
import { slotsConfigured } from "@/src/core";
import { compactionInFlight, readChatHead, isTurnRunning, readSettingsRecord, turnFailure } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string; lhSplit?: string | string[] }>;
}) {
	const [{ id }, { prompt, lhSplit }] = await Promise.all([params, searchParams]);
	// LOCAL PATCH (instant-open): the cached head (title, kind, recent
	// messages); nothing is parsed here once the head is warm.
	const chat = readChatHead(id);
	if (!chat) notFound();
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	// The split screen's dock window (?lhSplit=dock, the query its split
	// store reads on the client; the first value when repeated, as
	// URLSearchParams.get reads it): rendered as the dock from the server on,
	// so its first paint is never the lesson layout.
	const splitDock = (Array.isArray(lhSplit) ? lhSplit[0] : lhSplit) === "dock";
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			// Wave D: the record IS native agent history — the client view is
				// derived app-side (core/view.ts projectView; GET serves the same
				// native messages).
				initialMessages={chat.messages}
			initialPartial={chat.partial}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={isTurnRunning(chat.id)}
			initiallyCompacting={compactionInFlight(chat.id)}
			initialSplitRole={splitDock ? "dock" : undefined}
		/>
	);
}
