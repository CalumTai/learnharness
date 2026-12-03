/**
 * LOCAL PATCH (graph-groups): display-only groups for the knowledge graph.
 *
 * The graph's regions are birth-session clusters (one per session). A
 * display group merges several sessions' regions into one region with one
 * name and one colour ("Chapter 5" for L14–L16, or "MATH 2024" for a whole
 * course). This is presentation only: node provenance, chains, practice,
 * coverage and every other use of sessions are untouched — the grouping is
 * applied to the canvas feed and nowhere else. Pure and browser-safe.
 */

export interface DisplayGroup {
	id: string;
	name: string;
	/** Cluster ids (session chat ids or notes-source ids). */
	members: string[];
}

export interface DisplayGroupsState {
	version: 1;
	/** "sessions" = the normal per-session regions; "groups" = merged. */
	mode: "sessions" | "groups";
	groups: DisplayGroup[];
}

export const emptyDisplayGroups = (): DisplayGroupsState => ({ version: 1, mode: "sessions", groups: [] });

const MAX_GROUPS = 500;
const MAX_NAME = 120;

/** Sanitize anything (client body or file) into a valid state. Never throws:
 * bad entries are dropped. A session belongs to at most one group (first wins). */
export function sanitizeDisplayGroups(raw: unknown): DisplayGroupsState {
	const out = emptyDisplayGroups();
	if (!raw || typeof raw !== "object") return out;
	const r = raw as { mode?: unknown; groups?: unknown };
	if (r.mode === "groups") out.mode = "groups";
	if (!Array.isArray(r.groups)) return out;
	const taken = new Set<string>();
	const ids = new Set<string>();
	for (const g of r.groups.slice(0, MAX_GROUPS)) {
		if (!g || typeof g !== "object") continue;
		const { id, name, members } = g as { id?: unknown; name?: unknown; members?: unknown };
		if (typeof id !== "string" || !id.trim() || ids.has(id)) continue;
		if (typeof name !== "string" || !name.trim()) continue;
		const list: string[] = [];
		if (Array.isArray(members)) for (const m of members) {
			if (typeof m !== "string" || !m || taken.has(m)) continue;
			taken.add(m);
			list.push(m);
		}
		ids.add(id);
		out.groups.push({ id, name: name.trim().slice(0, MAX_NAME), members: list });
	}
	return out;
}

export interface ClusterLike { id: string; label: string | null; members: string[]; hue?: number }

/** The id a merged region carries (its colour derives from it). */
export const groupClusterId = (groupId: string) => `group:${groupId}`;

/** The clusters the canvas should draw. In "groups" mode every group with at
 * least one present member becomes ONE cluster (members unioned, labelled
 * with the group name) at the position of its first member; sessions in no
 * group keep their own region. Input order is otherwise preserved. */
export function applyDisplayGroups<T extends ClusterLike>(clusters: readonly T[], state: DisplayGroupsState | null | undefined): ClusterLike[] {
	if (!state || state.mode !== "groups" || state.groups.length === 0) return clusters.map((c) => ({ id: c.id, label: c.label, members: c.members }));
	const groupOf = new Map<string, DisplayGroup>();
	for (const g of state.groups) for (const m of g.members) groupOf.set(m, g);
	const merged = new Map<string, ClusterLike>();
	const out: ClusterLike[] = [];
	for (const c of clusters) {
		const g = groupOf.get(c.id);
		if (!g) { out.push({ id: c.id, label: c.label, members: c.members }); continue; }
		const existing = merged.get(g.id);
		if (existing) { existing.members = [...existing.members, ...c.members]; continue; }
		// Groups get evenly spread hues (golden angle) so neighbouring
		// courses never share a colour the way hashed session hues can.
		const cluster = { id: groupClusterId(g.id), label: g.name, members: [...c.members], hue: Math.round((merged.size * 137.508 + 200) % 360) };
		merged.set(g.id, cluster);
		out.push(cluster);
	}
	return out;
}

export interface FolderLike { id: string; name: string; parentId: string | null }

/** One group per TOP-LEVEL sidebar folder, holding every session placed
 * anywhere inside it (subfolders included). Only sessions present in
 * `clusterIds` are included; empty folders make no group. */
export function groupsFromFolders(
	folders: readonly FolderLike[],
	placements: Readonly<Record<string, { folderId: string | null } | undefined>>,
	clusterIds: readonly string[],
): DisplayGroup[] {
	const byId = new Map(folders.map((f) => [f.id, f]));
	const topOf = (folderId: string | null): FolderLike | null => {
		const seen = new Set<string>();
		let f = folderId ? byId.get(folderId) ?? null : null;
		while (f && f.parentId && !seen.has(f.id)) { seen.add(f.id); const p = byId.get(f.parentId); if (!p) break; f = p; }
		return f;
	};
	const groups = new Map<string, DisplayGroup>();
	for (const id of clusterIds) {
		const top = topOf(placements[id]?.folderId ?? null);
		if (!top) continue;
		const g = groups.get(top.id) ?? { id: `folder-${top.id}`, name: top.name, members: [] };
		g.members.push(id);
		groups.set(top.id, g);
	}
	// Keep the sidebar's folder order (folders array order).
	return folders.filter((f) => groups.has(f.id)).map((f) => groups.get(f.id)!);
}
