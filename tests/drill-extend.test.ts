import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.LH_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-drill-extend-"));
import { it } from "node:test";

// LOCAL PATCH (practice-orchestrator): "More like this" / "Easier" / "Harder".

it("extending a drill raises the set, queues the asks, and tells the tutor what to pose next", async () => {
	const { changeOrchestration, extendDrill, newChat } = await import("../src/server/orchestration.ts");
	const { drillSectionsFor } = await import("../src/server/practice.ts");
	const { orchestrationStore } = await import("../src/store/orchestration.ts");
	const id = newChat("D1 · 4 Dec — Line integrals", "practice");
	const state = orchestrationStore.read();
	state.threads[id] = { folderId: "f", drill: { n: 1, target: 6 }, createdAt: "x" };
	orchestrationStore.write(state);

	const first = extendDrill(id, { kind: "more" });
	assert.equal(first.target, 9);
	assert.match(first.text, /Added 3 problems like problem 1, at the same level\. The set is now 9 problems/);
	const res = changeOrchestration({ action: "extend-drill", chatId: id, kind: "harder", count: 2 });
	assert.equal(res.state.threads[id]!.drill!.target, 11);
	assert.match(res.prompt!, /a step harder/);
	const asks = res.state.threads[id]!.drill!.asks!;
	assert.deepEqual(asks.map((a) => [a.kind, a.count, a.after]), [["more", 3, 0], ["harder", 2, 3]], "the second batch queues after the first");

	const text = drillSectionsFor(id, []).join("\n");
	assert.match(text, /Set: 11 problems/);
	assert.match(text, /●○○ \/ ●●○ \/ ●●●/);
	assert.match(text, /3 more like problem 1 .*same difficulty\. 3 of them still to pose/);
	assert.match(text, /2 more like problem 1 .*one difficulty step harder\. 2 of them still to pose/);

	assert.throws(() => extendDrill(newChat("Not a drill", "practice"), { kind: "more" }), /not an exam-practice drill/);
	assert.deepEqual(drillSectionsFor("nope", []), []);
});
