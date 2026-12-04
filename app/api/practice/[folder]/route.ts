/**
 * LOCAL PATCH (practice-orchestrator): GET the practice state of one
 * practice folder (weakness map, plan, papers) for the dashboard card.
 */
import { practiceStore } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	try { return Response.json(practiceStore.read(folder)); }
	catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
