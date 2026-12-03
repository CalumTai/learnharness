"use client";

/**
 * LOCAL PATCH (graph-groups): the graph's display groups — merge several
 * sessions' regions into one named region ("Chapter 5", "MATH 2024").
 * Display only: practice, links, coverage and every other use of sessions
 * keep the real sessions. Saved server-side (data/graph/display-groups.json)
 * so every device shows the same groups.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayersIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { emptyDisplayGroups, groupsFromFolders, sanitizeDisplayGroups, type DisplayGroupsState, type FolderLike } from "@/src/core";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { Hint } from "@/components/ui/hint";

export function useDisplayGroups() {
	const [state, setState] = useState<DisplayGroupsState>(emptyDisplayGroups);
	const [loaded, setLoaded] = useState(false);
	useEffect(() => {
		let cancelled = false;
		fetch("/api/graph/display-groups")
			.then((r) => (r.ok ? r.json() : null))
			.then((body) => { if (!cancelled && body) setState(sanitizeDisplayGroups(body)); })
			.catch(() => { /* keep the empty state: plain session regions */ })
			.finally(() => { if (!cancelled) setLoaded(true); });
		return () => { cancelled = true; };
	}, []);
	const save = useCallback((next: DisplayGroupsState) => {
		const clean = sanitizeDisplayGroups(next);
		setState(clean);
		void fetch("/api/graph/display-groups", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(clean) })
			.catch((error) => console.error("[graph-groups] save failed", error));
	}, []);
	return { state, save, loaded };
}

const newId = () => `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

export function GraphGroupsControl({
	state,
	onChange,
	sessions,
	folders,
	placements,
}: {
	state: DisplayGroupsState;
	onChange: (next: DisplayGroupsState) => void;
	/** The graph's session regions (unmerged): id, label, node count. */
	sessions: { id: string; label: string | null; size: number }[];
	folders: readonly FolderLike[] | undefined;
	placements: Readonly<Record<string, { folderId: string | null } | undefined>> | undefined;
}) {
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const popupLayer = usePopoverDismiss(rootRef, open, () => setOpen(false), { layerRootRef: panelRef });

	const groupOf = useMemo(() => {
		const m = new Map<string, string>();
		for (const g of state.groups) for (const id of g.members) m.set(id, g.id);
		return m;
	}, [state.groups]);
	const sorted = useMemo(
		() => [...sessions].sort((a, b) => (a.label ?? a.id).localeCompare(b.label ?? b.id, undefined, { numeric: true, sensitivity: "base" })),
		[sessions],
	);
	const sizeOf = useMemo(() => new Map(sessions.map((s) => [s.id, s.size])), [sessions]);

	const assign = (sessionId: string, groupId: string) => {
		const groups = state.groups.map((g) => ({ ...g, members: g.members.filter((m) => m !== sessionId) }));
		const target = groups.find((g) => g.id === groupId);
		if (target) target.members.push(sessionId);
		onChange({ ...state, groups });
	};
	const addGroup = () => {
		const name = draft.trim();
		if (!name) return;
		onChange({ ...state, mode: "groups", groups: [...state.groups, { id: newId(), name, members: [] }] });
		setDraft("");
	};
	const fromFolders = () => {
		if (!folders || !placements) return;
		const made = groupsFromFolders(folders, placements, sessions.map((s) => s.id));
		const taken = new Set(state.groups.flatMap((g) => g.members));
		const names = new Set(state.groups.map((g) => g.name.toLowerCase()));
		const add = made
			.map((g) => ({ ...g, members: g.members.filter((m) => !taken.has(m)) }))
			.filter((g) => g.members.length > 0 && !names.has(g.name.toLowerCase()));
		onChange({ ...state, mode: "groups", groups: [...state.groups, ...add] });
	};
	const grouped = state.mode === "groups";

	return (
		<div ref={rootRef} className="graph-chrome-fade-in relative shrink-0 rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur">
			<Hint label="Group sessions into chapters or courses (display only)" side="bottom">
				<button
					type="button"
					aria-expanded={open}
					data-testid="graph-groups"
					onClick={() => setOpen((o) => !o)}
					className={`flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors hover:bg-accent ${grouped ? "text-foreground" : "text-muted-foreground"}`}
				>
					<LayersIcon className="size-3" />
					{grouped ? "Groups" : "Sessions"}
				</button>
			</Hint>
			{open && (
				<div
					ref={panelRef}
					style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
					className="absolute right-0 top-full mt-2 flex max-h-[70vh] w-80 flex-col gap-2 rounded-xl border bg-card/95 p-2.5 text-xs shadow-lg backdrop-blur"
				>
					<div className="flex items-center justify-between gap-2">
						<span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Regions show</span>
						<div className="flex rounded-lg border p-0.5" role="radiogroup" aria-label="Regions show">
							{(["sessions", "groups"] as const).map((mode) => (
								<button
									key={mode}
									type="button"
									role="radio"
									aria-checked={state.mode === mode}
									data-testid={`graph-groups-mode-${mode}`}
									onClick={() => onChange({ ...state, mode })}
									className={`rounded-md px-2 py-0.5 capitalize ${state.mode === mode ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`}
								>
									{mode}
								</button>
							))}
						</div>
					</div>
					<p className="text-[11px] leading-snug text-muted-foreground">
						Only changes how the graph is drawn: one colour and one name per group. Practice, links and progress still use the real sessions.
					</p>
					<div className="flex gap-1.5">
						<input
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={(e) => { if (e.key === "Enter") addGroup(); }}
							placeholder="New group, e.g. Chapter 5"
							aria-label="New group name"
							className="h-7 min-w-0 flex-1 rounded-lg border bg-background px-2 outline-none placeholder:text-muted-foreground focus:border-ring"
						/>
						<button type="button" onClick={addGroup} disabled={!draft.trim()} className="flex h-7 items-center gap-1 rounded-lg border px-2 hover:bg-accent disabled:opacity-50">
							<PlusIcon className="size-3" />Add
						</button>
					</div>
					<button
						type="button"
						onClick={fromFolders}
						disabled={!folders?.length}
						className="h-7 rounded-lg border px-2 text-left text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
					>
						Make a group for each sidebar folder (e.g. MATH 2024)
					</button>
					{state.groups.length > 0 && (
						<div className="flex flex-col gap-1">
							{state.groups.map((g) => (
								<div key={g.id} className="flex items-center gap-1.5">
									<input
										defaultValue={g.name}
										aria-label="Group name"
										onBlur={(e) => {
											const name = e.target.value.trim();
											if (name && name !== g.name) onChange({ ...state, groups: state.groups.map((x) => (x.id === g.id ? { ...x, name } : x)) });
											else e.target.value = g.name;
										}}
										onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
										className="h-6 min-w-0 flex-1 rounded-md border bg-background px-1.5 outline-none focus:border-ring"
									/>
									<span className="shrink-0 tabular-nums text-muted-foreground">
										{g.members.length} sess. · {g.members.reduce((n, m) => n + (sizeOf.get(m) ?? 0), 0)} nodes
									</span>
									<button
										type="button"
										aria-label={`Delete group ${g.name}`}
										onClick={() => onChange({ ...state, groups: state.groups.filter((x) => x.id !== g.id) })}
										className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
									>
										<Trash2Icon className="size-3" />
									</button>
								</div>
							))}
						</div>
					)}
					<div className="mt-1 border-t pt-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Sessions</div>
					<div className="-mr-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto pr-1">
						{sorted.map((s) => (
							<label key={s.id} className="flex items-center gap-1.5">
								<span className="min-w-0 flex-1 truncate" title={s.label ?? s.id}>{s.label ?? s.id}</span>
								<select
									value={groupOf.get(s.id) ?? ""}
									onChange={(e) => assign(s.id, e.target.value)}
									disabled={state.groups.length === 0}
									className="max-w-32 shrink-0 rounded-md border bg-background px-1 py-0.5 text-foreground"
								>
									<option value="">Own region</option>
									{state.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
								</select>
							</label>
						))}
					</div>
				</div>
			)}
		</div>
	);
}
