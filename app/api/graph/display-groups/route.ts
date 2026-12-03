/**
 * LOCAL PATCH (graph-groups): GET/PUT /api/graph/display-groups — the graph
 * view's display-only session groups (data/graph/display-groups.json).
 * Every body is sanitized; nothing outside the graph view reads this.
 */
import { displayGroupsStore } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(displayGroupsStore.read());
}

export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "invalid JSON body" }, { status: 400 });
	}
	try {
		return Response.json(displayGroupsStore.write(body));
	} catch (error) {
		console.error("[graph-groups] save failed:", error);
		return Response.json({ error: "Could not save the graph groups." }, { status: 500 });
	}
}
