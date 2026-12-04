import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { emptyPractice, parsePractice, type PracticeState } from "../core/practice.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** LOCAL PATCH (practice-orchestrator): data/practice/<folderId>.json plus
 * data/practice/<folderId>/papers/<paperId>/ for generated PDFs. A corrupt
 * file refuses writes (never silently resets the learner's map). */
export const PRACTICE_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "practice");

const safe = (id: string) => {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid practice folder id.");
	return id;
};

export const practiceFile = (folderId: string) => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, `${safe(folderId)}.json`);
export const paperDir = (folderId: string, paperId: string) => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, safe(folderId), "papers", safe(paperId));

export const practiceStore = {
	read(folderId: string): PracticeState {
		let raw: string;
		try { raw = fs.readFileSync(practiceFile(folderId), "utf8"); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyPractice();
			throw error;
		}
		return parsePractice(JSON.parse(raw));
	},
	write(folderId: string, state: PracticeState): void {
		const valid = parsePractice(state);
		fs.mkdirSync(PRACTICE_DIR, { recursive: true });
		writeFileAtomicSync(practiceFile(folderId), JSON.stringify(valid, null, "\t") + "\n");
		emit("sources-changed", {});
	},
	/** Read, change, write in one step. */
	update<T>(folderId: string, change: (state: PracticeState) => T): T {
		const state = practiceStore.read(folderId);
		const out = change(state);
		practiceStore.write(folderId, state);
		return out;
	},
};
