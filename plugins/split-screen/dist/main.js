// Split Screen: a top-bar button that moves the lesson's dock into a second window.
const NAMES = { none: "Split screen", conversation: "End split" };

export function activate(ctx) {
	const app = ctx.app;
	if (typeof app?.splitRole !== "function" || typeof app.toggleSplitWindow !== "function") return;

	let disposeAction = null;
	let disposePlacement = null;

	function clear() {
		disposePlacement?.(); disposePlacement = null;
		disposeAction?.(); disposeAction = null;
	}

	// The action name is a static string, so it is registered again whenever the role changes.
	function sync() {
		clear();
		const name = NAMES[app.splitRole()];
		if (!name) return;
		disposeAction = ctx.registerAction({ id: "toggle-split", name, run: () => app.toggleSplitWindow() });
		disposePlacement = ctx.placeAction({ id: "toggle-split", actionId: "toggle-split", location: "top-bar", sessions: ["teaching", "practice"] });
	}

	sync();
	if (typeof app.onSplitChange === "function") ctx.cleanup(app.onSplitChange(sync));
	ctx.cleanup(clear);
}
