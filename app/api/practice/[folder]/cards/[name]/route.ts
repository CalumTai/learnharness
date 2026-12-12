/** LOCAL PATCH (practice-cards): one question-card image (marked handwriting). */
import fs from "node:fs";
import { cardImageFile } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ folder: string; name: string }> }) {
	const { folder, name } = await params;
	let file: string;
	try { file = cardImageFile(folder, name); } catch { return Response.json({ error: "Not found." }, { status: 404 }); }
	if (!fs.existsSync(file)) return Response.json({ error: "Not found." }, { status: 404 });
	return new Response(fs.readFileSync(file), { headers: { "Content-Type": name.endsWith(".jpg") ? "image/jpeg" : "image/png", "Cache-Control": "private, max-age=31536000, immutable" } });
}
