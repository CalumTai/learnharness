/**
 * LOCAL PATCH (practice-cards): the practice folder's question cards.
 * GET lists them (first adding plain cards for concluded drill problems that
 * have none), PATCH records an Again / Got it flip, POST exports the given
 * cards as a phone-sized PDF (papers/_cards/<name>.pdf, opened like a paper).
 */
import { exportCardsPdf, fillDrillCards, practiceStore, reviewCard } from "@/src/server";

export const dynamic = "force-dynamic";

const fail = (error: unknown) => Response.json({ error: (error as Error).message }, { status: 400 });

export async function GET(_request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try {
		try { fillDrillCards(folder); } catch (error) { console.warn("[practice] drill cards:", (error as Error).message); }
		const state = practiceStore.read(folder);
		return Response.json({ cards: state.cards, topics: state.topics.map((t) => ({ id: t.id, title: t.title })), exam: state.exam?.name ?? null });
	} catch (error) { return fail(error); }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try {
		const body = (await request.json()) as { id?: unknown; result?: unknown };
		if (typeof body.id !== "string" || (body.result !== "again" && body.result !== "got")) return Response.json({ error: "Give id and result (again or got)." }, { status: 400 });
		return Response.json(reviewCard(folder, body.id, body.result));
	} catch (error) { return fail(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try {
		const body = (await request.json()) as { ids?: unknown; hideAnswers?: unknown; title?: unknown };
		const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
		const name = await exportCardsPdf(folder, ids, { hideAnswers: body.hideAnswers === true, ...(typeof body.title === "string" ? { title: body.title } : {}) });
		return Response.json({ folder, paper: "_cards", name });
	} catch (error) { return fail(error); }
}
