/**
 * LOCAL PATCH (practice-orchestrator): GET a generated paper, answer key or
 * marked scan (PDF) from data/practice/<folder>/papers/<paper>/<name>.
 * The desktop app opens these in the PDF app instead; this serves the
 * browser and phone.
 */
import fs from "node:fs";
import path from "node:path";
import { paperDir } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ folder: string; paper: string; name: string }> }) {
	const { folder, paper, name } = await params;
	if (!/^[A-Za-z0-9_-]+\.pdf$/.test(name)) return Response.json({ error: "Not found." }, { status: 404 });
	let file: string;
	try { file = path.join(paperDir(folder, paper), name); } catch { return Response.json({ error: "Not found." }, { status: 404 }); }
	if (!fs.existsSync(file)) return Response.json({ error: "Not found." }, { status: 404 });
	return new Response(fs.readFileSync(file), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "no-store" } });
}
