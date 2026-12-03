import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { emptyDisplayGroups, sanitizeDisplayGroups, type DisplayGroupsState } from "../core/display-groups.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/** LOCAL PATCH (graph-groups): data/graph/display-groups.json. */
export const DISPLAY_GROUPS_FILE = path.join(/* turbopackIgnore: true */ PATHS.graph, "display-groups.json");

export const displayGroupsStore = {
	read(): DisplayGroupsState {
		try { return sanitizeDisplayGroups(JSON.parse(fs.readFileSync(DISPLAY_GROUPS_FILE, "utf8"))); }
		catch { return emptyDisplayGroups(); }
	},
	write(raw: unknown): DisplayGroupsState {
		const state = sanitizeDisplayGroups(raw);
		fs.mkdirSync(path.dirname(DISPLAY_GROUPS_FILE), { recursive: true });
		writeFileAtomicSync(DISPLAY_GROUPS_FILE, JSON.stringify(state, null, "\t") + "\n");
		return state;
	},
};
