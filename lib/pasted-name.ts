/** LOCAL PATCH (paste-attachments): the file name a pasted file is saved under. */
import path from "node:path";

/** A safe file name: letters, digits, dot, dash, underscore, space. */
export function pastedName(raw: string | null, type: string | null, now = new Date()): string {
	let name = "";
	try { name = decodeURIComponent(raw ?? ""); } catch { name = ""; }
	name = path.basename(name).replace(/[^\w.\- ]+/g, "_").replace(/^[.\s]+/, "").slice(-80).trim();
	const ext = type === "image/png" ? ".png" : type === "image/jpeg" ? ".jpg" : type === "image/gif" ? ".gif" : type === "image/webp" ? ".webp" : type === "application/pdf" ? ".pdf" : "";
	if (!name || name === "image.png" || name === "image") name = `Pasted ${now.toTimeString().slice(0, 8).replace(/:/g, ".")}${ext}`;
	else if (!path.extname(name) && ext) name += ext;
	return name;
}
