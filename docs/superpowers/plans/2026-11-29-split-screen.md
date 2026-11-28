# Split Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the learner move the lesson's whole bottom dock (question card, reading-thinking, message box, side questions) into a second desktop window that follows the conversation window, switched on by a Split Screen plugin's top-bar button.

**Architecture:** The Electron main process owns one split (conversation window + dock window) and relays three small messages between them. The dock window loads the real `/chat/<id>` route with `?lhWindow=1&lhSplit=dock`; `Chat` renders a dock-only layout there and omits the dock in the conversation window. A renderer store exposes the role to React and to plugins through three new `ctx.app` methods. The plugin itself is a hand-written, frontend-only module like Quick Fire.

**Tech Stack:** Electron (CommonJS main/preload), Next.js app router + React (read `node_modules/next/dist/docs/` before touching routes, per `AGENTS.md`), `node:test` via `tsx --test`, linkedom for DOM tests. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-29-split-screen-design.md` (read it first; decision numbers below refer to it).

## Global Constraints

- Roles are exactly `"unavailable" | "none" | "conversation" | "dock"`. `"unavailable"` means no desktop bridge (plain browser); the spec's three roles plus this one.
- Dock window URL: `<origin>/chat/<id>?lhWindow=1&lhSplit=dock`, or `<origin>/split?lhWindow=1&lhSplit=dock` when no lesson is open. The pathname of a lesson must stay `/chat/<id>`.
- Dock window opens at 960 x 720. Nothing about the split is persisted.
- At most one split exists. The dock is rendered in exactly one window at any time: never both, never neither.
- Closing the dock window, the dock window crashing, or pressing the button again ends the split. Closing the conversation window closes the dock window.
- `/chat/new` is not a lesson: the dock window shows "No lesson open" (exact copy).
- Plugin id `split-screen`, name `Split Screen`, `apiVersion: 1`, `version: 0.1.0`, `minAppVersion: 0.7.0`. Button labels `Split screen` and `End split`.
- New public API names: `ctx.app.toggleSplitWindow()`, `ctx.app.splitRole()`, `ctx.app.onSplitChange(listener)`.
- No second implementation of the question card or side thread. No new dependency.
- Work on the current branch `feat/motion-visualizer`; one commit per task. `plugins/*/dist` and `plugins/*/tests` are gitignored and need `git add -f`.
- `AGENTS.md`: any choice this plan does not settle is the owner's. Stop and ask; do not guess.

## Calls made in this plan (owner: correct any before approving)

- A fourth role, `"unavailable"`, so the plugin can hide its button in a plain browser.
- A citation or plan comment forwarded to the second window inserts the link into its message box **without** opening the comment popover (that popover is anchored to the transcript, which is in the other window).
- The side-question column in the second window keeps today's panel width (22rem) and has no "float" control.
- Relay messages larger than 64 KB are dropped.

## Review Focus

1. Dock window is closed or crashes mid-question: the conversation window shows its dock again within one render, with the question still pending. (Tasks 1, 5)
2. Conversation window navigates to Home, Settings, a plugin view or `/chat/new` while split: dock window shows "No lesson open", and returns to the dock when a lesson is opened again. (Task 3)
3. A side-question or citation message arrives for a lesson other than the one the dock window is showing (race during a lesson switch): it is ignored. (Task 6)
4. A window that is neither side of the split, or an untrusted sender, calls toggle/relay: nothing happens. Toggle from the dock window is ignored. (Task 1, 2)
5. Split toggled while the tutor is mid-turn: the dock window attaches to the running turn and shows "Thinking…"; no turn is sent twice. (Task 6, Task 9 manual)

---

### Task 1: Split controller (Electron, pure)

**Files:**
- Create: `electron/split-window.cjs`
- Test: `tests/split-window.test.ts`

**Interfaces:**
- Produces:
  ```js
  // electron/split-window.cjs
  createSplitController({ origin, createWindow, notify })
  // createWindow(url) -> win ; win has once("closed", fn), close(), focus(), isDestroyed(), setSize(w, h)
  // notify(win, channel, payload) sends to a renderer
  // returns:
  //   toggle(sender, chatId)   // chatId: string | null
  //   relay(sender, message)   // forwards to the peer as "lh:split:message"
  //   roleOf(win)              // "none" | "conversation" | "dock"
  //   dockUrl(chatId)          // exported for tests
  ```
  Channels sent through `notify`: `"lh:split:changed"` with the receiving window's role, `"lh:split:message"` with the relayed message.
- Valid relay messages: `{type:"lesson", chatId: string|null}`, `{type:"side-open", chatId: string, sourceMessageId?: string, questionCallId?: string, passage?: object}`, `{type:"insert-link", chatId: string, link: string}`. Chat ids match `/^[A-Za-z0-9_-]{1,128}$/`.

- [ ] **Step 1: Write the failing tests** in `tests/split-window.test.ts` using fake windows (an object with an `EventEmitter`-style `once`, `close()` that fires `"closed"`, `isDestroyed()`), a recording `createWindow` and a recording `notify`:

  - `toggle opens the dock window on the lesson`: `toggle(main, "chat_1")` → `createWindow` called once with `http://localhost:3000/chat/chat_1?lhWindow=1&lhSplit=dock`; `setSize(960, 720)`; `roleOf(main) === "conversation"`, `roleOf(dock) === "dock"`; `notify(main, "lh:split:changed", "conversation")`.
  - `toggle with no lesson opens the empty page`: `toggle(main, null)` → url `http://localhost:3000/split?lhWindow=1&lhSplit=dock`.
  - `toggle again ends the split`: second `toggle(main, …)` closes the dock; both roles `"none"`; `notify(main, "lh:split:changed", "none")`.
  - `closing the dock window ends the split`: `dock.close()` → `roleOf(main) === "none"` and main notified `"none"`.
  - `closing the conversation window closes the dock`: `main.close()` → dock `isDestroyed()`.
  - `toggle from the dock window is ignored`; `toggle from a third window while split is ignored` (no new window, roles unchanged).
  - `relay forwards valid messages to the peer only`: each of the three types from main reaches dock as `"lh:split:message"`; a message from a third window is dropped.
  - `relay drops malformed and oversized messages`: unknown `type`, non-object, bad chat id, and a 70 000-character `link` are all dropped.
  - `an invalid chat id falls back to the empty page`: `toggle(main, "../x")` → `/split?...` url.

- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/split-window.test.ts` — expect FAIL (module not found).
- [ ] **Step 3: Implement `createSplitController`** in `electron/split-window.cjs`. State is one `{ conversation, dock } | null`. Size check: `JSON.stringify(message).length <= 65536`.
- [ ] **Step 4: Run the test** — expect PASS.
- [ ] **Step 5: Commit** `feat(desktop): split controller for a detached dock window`.

### Task 2: Wire the controller into the desktop shell

**Files:**
- Modify: `electron/main.cjs` (next to the `lh:open-plugin-window` handler, ~line 880), `electron/preload.cjs` (~line 97), `components/sidebar.tsx` (the `window.lh` type, ~line 88)
- Test: `tests/file-path-preload.test.ts:81`, `tests/desktop-platform.test.ts:221`

**Interfaces:**
- Consumes: `createSplitController` (Task 1).
- Produces on `window.lh`:
  ```ts
  split?: {
    role(): Promise<"none" | "conversation" | "dock">;
    toggle(chatId: string | null): void;
    send(message: SplitMessage): void;
    onRole(cb: (role: "none" | "conversation" | "dock") => void): () => void;
    onMessage(cb: (message: SplitMessage) => void): () => void;
  }
  ```
  IPC channels: `lh:split:role` (invoke), `lh:split:toggle`, `lh:split:send` (send), `lh:split:changed`, `lh:split:message` (main → renderer).

- [ ] **Step 1: Update the two preload key-list tests** to include `"split"` in sorted position. Run them — expect FAIL.
- [ ] **Step 2: Add the `split` bridge** to `electron/preload.cjs`, following the `subscriptions.onChange` listener/unsubscribe pattern.
- [ ] **Step 3: Register the three `ipcMain` handlers** in `electron/main.cjs`. Each applies the same guard as `lh:open-plugin-window` (`trustedAppWindows.has(...)` and `trustedSender(...)`) before calling the controller. `createWindow` passed to the controller is the existing `createWindow`; `notify` is `(win, channel, payload) => { if (!win.isDestroyed()) win.webContents.send(channel, payload); }`.
- [ ] **Step 4: Add the `split` member to the `window.lh` type** in `components/sidebar.tsx`, with `SplitMessage` imported from Task 3's module (create the type there first if doing tasks in order: Task 3 Step 3).
- [ ] **Step 5: Run** `npm run typecheck` and the two tests — expect PASS.
- [ ] **Step 6: Commit** `feat(desktop): expose the split bridge to trusted windows`.

### Task 3: Renderer split store, following, and the empty page

**Files:**
- Create: `components/split-window.ts`, `app/split/page.tsx`
- Modify: `components/sidebar.tsx` (`AppShell`, ~line 1290)
- Test: `tests/split-window-store.test.ts`

**Interfaces:**
- Consumes: `window.lh.split` (Task 2).
- Produces (`components/split-window.ts`):
  ```ts
  export type SplitRole = "unavailable" | "none" | "conversation" | "dock";
  export type SplitMessage =
    | { type: "lesson"; chatId: string | null }
    | { type: "side-open"; chatId: string; sourceMessageId?: string; questionCallId?: string; passage?: SidePassage }
    | { type: "insert-link"; chatId: string; link: string };
  export function createSplitStore(env: { bridge?: Window["lh"]["split"]; search: string }): SplitStore;
  export interface SplitStore {
    role(): SplitRole;
    subscribe(listener: () => void): () => void;
    toggle(chatId: string | null): void;
    send(message: SplitMessage): void;
    onMessage(listener: (message: SplitMessage) => void): () => void;
    dispose(): void;
  }
  export function splitStore(): SplitStore;           // window singleton, lazily created
  export function useSplitRole(): SplitRole;          // useSyncExternalStore; server snapshot "unavailable"
  export function splitLessonId(pathname: string): string | null;
  export function dockPath(chatId: string | null): string;
  ```
- Initial role: `"dock"` synchronously when `search` contains `lhSplit=dock`; `"unavailable"` with no bridge; otherwise `"none"` until `bridge.role()` resolves.

- [ ] **Step 1: Write the failing tests** with a fake bridge:
  - `no bridge is unavailable and toggle does nothing`.
  - `the dock window knows its role before the bridge answers`: `search: "?lhWindow=1&lhSplit=dock"` → `role() === "dock"` immediately.
  - `role follows the bridge`: `onRole` callback `"conversation"` → `role() === "conversation"` and subscribers called once; a repeated identical role does not notify.
  - `splitLessonId`: `"/chat/chat_1"` → `"chat_1"`; `"/chat/new"`, `"/"`, `"/settings"`, `"/plugins/motion/main"`, `"/split"` → `null`.
  - `dockPath`: `dockPath("chat_1") === "/chat/chat_1?lhWindow=1&lhSplit=dock"`; `dockPath(null) === "/split?lhWindow=1&lhSplit=dock"`.
  - `messages reach listeners and stop after unsubscribe`.
- [ ] **Step 2: Run** — expect FAIL. **Step 3: Implement** `components/split-window.ts`. **Step 4: Run** — expect PASS.
- [ ] **Step 5: Add `app/split/page.tsx`**: a client page rendering a centered, muted `No lesson open` line and nothing else (read the Next docs for the page file convention first).
- [ ] **Step 6: Add a `SplitFollower` component in `components/sidebar.tsx`, mounted once in `AppShell`.** Role `"conversation"`: on mount and on every `usePathname()` change, `send({ type: "lesson", chatId: splitLessonId(pathname) })`; also send once when the role becomes `"conversation"`. Role `"dock"`: on a `"lesson"` message whose `dockPath(chatId)` differs from the current location, `router.replace(dockPath(chatId))`. Renders nothing.
- [ ] **Step 7: Run** `npm run typecheck` and `npm test` — expect PASS.
- [ ] **Step 8: Commit** `feat: split store, lesson following and the empty dock page`.

### Task 4: Plugin API methods

**Files:**
- Modify: `src/core/plugins.ts` (~line 367), `components/plugin-manager.ts` (host interface ~line 79, `app` object ~line 478), `components/plugins.tsx` (host wiring ~line 85)
- Regenerate: `docs/plugin-api/*` via `node scripts/build-plugin-api-reference.mjs`; SDK via `node scripts/build-plugin-types.mjs`
- Modify: `docs/plugin-authoring.md` (one row in "Choose the extension point", one paragraph under "Frontend lifecycle and navigation")
- Test: `tests/plugin-split-api.test.ts`

**Interfaces:**
- Consumes: `splitStore()` (Task 3).
- Produces on `PluginFrontendContext.app`, with doc comments:
  ```ts
  /** Open the detached dock window for this window's lesson, or end the split. No-op when splitRole() is "unavailable" or "dock". */
  toggleSplitWindow(): void;
  /** Which side of a split this window is. "unavailable" without the desktop bridge. */
  splitRole(): "unavailable" | "none" | "conversation" | "dock";
  /** Called after splitRole() changes. Returns an unsubscribe; also ends with this activation. */
  onSplitChange(listener: () => void): () => void;
  ```
- Host seam on the manager's host object: `split?: { role(): SplitRole; toggle(): void; subscribe(listener: () => void): () => void }`. Without it the methods behave as `"unavailable"`.

- [ ] **Step 1: Write the failing tests**, modelled on `tests/plugin-window-only.test.ts` (capture `ctx` in the fake module's `activate`):
  - `without a host split seam the role is unavailable and toggle is a no-op`.
  - `splitRole and toggleSplitWindow reach the host seam`.
  - `onSplitChange fires on host changes and stops after unsubscribe`.
  - `onSplitChange stops when the plugin is disabled`: `reconcile([])` then a host change does not call the listener.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** in the three files; in `plugins.tsx` the seam's `toggle` calls `splitStore().toggle(splitLessonId(window.location.pathname))`. **Step 4: Run** — PASS.
- [ ] **Step 5: Regenerate docs and SDK**, edit `docs/plugin-authoring.md`, run `npm run typecheck` and `npm test` (the generated-docs freshness test, if present, must pass).
- [ ] **Step 6: Commit** `feat: plugin API for the split window`.

### Task 5: Conversation window while split

**Files:**
- Modify: `components/chat.tsx` (dock render ~2096-2210, `openSideThread` ~1052, cite wiring ~1017-1031 and ~2003, side thread render ~2222-2258), `components/citation-actions.ts`
- Test: `tests/citation-actions.test.ts` (extend), `tests/chat-split-conversation.test.tsx`

**Interfaces:**
- Consumes: `useSplitRole`, `splitStore` (Task 3).
- Produces:
  - `createCiteAction` and `commentOnPlanNode` accept optional `forward?: (link: string) => void`. When given: the action is visible with no composer, calls `forward(link)` and does not call `openEditor`.
  - Pure helper in `components/split-window.ts`: `sideOpenMessage(chatId: string, args: SideThreadOpenArgs): SplitMessage` (drops `anchor`, keeps `sourceMessageId`, `questionCallId`, `passage`).

- [ ] **Step 1: Write the failing tests**
  - `citation-actions`: `a forwarding cite action sends the link and opens no editor`; `a forwarding plan comment sends the link`; `the forwarding cite action is visible without a composer`.
  - `sideOpenMessage keeps the passage and source and drops the anchor`.
  - `chat-split-conversation` (render `Chat` the way `tests/chat-dev-render.test.tsx` does, with the store role forced to `"conversation"`): no `[data-testid="composer"]`, `[data-testid="question-dock"]` or `[data-testid="side-thread-panel"]` in the tree; `[data-testid="dock-spacer"]` height is `24px`; side-conversation buttons are still present. With role `"none"` the composer is present (guards the anti-goal).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** In `Chat`, when `useSplitRole() === "conversation"`:
  - do not render `DockOverlay`, `SideThreadPanel` or `SideThreadPopover`; render the existing scroll-to-bottom button on its own at the bottom of the transcript column; fix the spacer at 24px;
  - `openSideThread(args)` sends `sideOpenMessage(chatId, args)` instead of opening locally;
  - the cite action and `commentOnPlanNode` get `forward: link => splitStore().send({ type: "insert-link", chatId, link })`;
  - `MalformedQuestion` Retry and `ThreadProposalCard` are untouched (decision 11).
- [ ] **Step 4: Run** the new tests and `npm test` — PASS.
- [ ] **Step 5: Commit** `feat: conversation window hands its dock to the split window`.

### Task 6: Dock window layout

**Files:**
- Modify: `components/chat.tsx` (`Chat` return ~1675, turn-status block ~2060-2088, `DockOverlay` ~2447 and its root ~2967), `components/use-side-thread.ts` (`SideThreadOpenArgs`, reducer `open`), `components/side-thread.tsx` (`SideThreadBody` float control)
- Test: `tests/use-side-thread.test.ts` (extend), `tests/chat-split-dock.test.tsx`

**Interfaces:**
- Consumes: `useSplitRole`, `splitStore().onMessage` (Task 3); `INSERT_CITATION_EVENT`, `citeInput` (existing).
- Produces:
  - `SideThreadOpenArgs.mode?: "popover" | "panel"`; the reducer's `open` uses `action.mode ?? state?.mode ?? "popover"`.
  - `DockOverlay` prop `layout?: "overlay" | "fill"` (default `"overlay"`).

- [ ] **Step 1: Write the failing tests**
  - `use-side-thread`: `open with mode panel starts in panel mode`; `open without mode keeps the previous default`.
  - `chat-split-dock` (role forced to `"dock"`): the tree has `[data-testid="composer"]` and no `[data-testid="user-message"]`, `[data-testid="plan-chip"]` or transcript rows; the dock root carries `data-dock-layout="fill"` and no inline `max-width`; a failed-send `error` renders `[data-testid="retry-failed-turn"]`; an in-flight turn renders the pending-turn indicator; a `side-open` message for this `chatId` renders `[data-testid="side-thread-panel"]`; the same message with another `chatId` renders none (Review Focus 3); an `insert-link` message for this `chatId` dispatches `INSERT_CITATION_EVENT` on the composer with that link and no `onInserted`; a pending teach-phase check with `requiresReveal` renders `[data-testid="reading-thinking-field"]` and the card collapsed, while a pending probe renders expanded (decision 12).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** When the role is `"dock"`, `Chat` returns a two-column flex layout at `h-dvh`: left column (scrolls vertically, `flex-1 min-w-0`) holds, top to bottom, the turn-status block (extract the existing compacting / `PendingTurnIndicator` / `openingError` / error+Retry JSX into one local component used by both layouts) and `<DockOverlay layout="fill" …>` with the same props as today; right column is `SideThreadPanel` when `sideThread.state` exists. Keep `DockOverlay` inside the existing `Conversation` (stick-to-bottom) provider so `isAtBottom` stays true and the scroll-fold never triggers. Do not render `TopBar` content, transcript messages, plan marginalia, `SelectionToolbar` or `CitationCommentPopover`; keep a 60px draggable top band so the window can be moved.
  - `layout="fill"`: root is in normal flow (not `absolute`), no gradient band, no `max-w-[46rem]`; `DOCK_W` and the adaptive layout's available width are the left column's measured width; `data-dock-layout="fill"` on the dock root.
  - Every `openSideThread` call passes `mode: "panel"`; `SideThreadBody` gets no `onFloat`, and hides that control when it is absent.
  - Subscribe to `splitStore().onMessage`: `side-open` and `insert-link` are handled only when `message.chatId === chatId`.
- [ ] **Step 4: Run** the new tests, `npm test`, `npm run typecheck`, `npm run lint` — PASS.
- [ ] **Step 5: Commit** `feat: dock-only lesson layout for the split window`.

### Task 7: Split Screen plugin

**Files:**
- Create: `plugins/split-screen/dist/manifest.json`, `plugins/split-screen/dist/main.js`, `plugins/split-screen/README.md`
- Test: `plugins/split-screen/tests/main.test.mjs`

**Interfaces:**
- Consumes: `ctx.app.toggleSplitWindow`, `splitRole`, `onSplitChange`, `ctx.registerAction`, `ctx.placeAction` (Task 4).
- Manifest: the Global Constraints values, `"main": "main.js"`, description `Move the question, your thinking and the message box to a second window.` No `backend`, no `styles`.
- Action id `toggle-split`, placement id `toggle-split`, `location: "top-bar"`, `sessions: ["teaching", "practice"]`.

- [ ] **Step 1: Write the failing tests** with a fake `ctx` that records registrations and lets the test change the role:
  - `role none places a "Split screen" action`; running it calls `toggleSplitWindow` once.
  - `role conversation shows "End split"` after a split change (the old action/placement disposers were called; exactly one action and one placement remain).
  - `role dock places nothing`; `role unavailable places nothing`.
  - `an app without the split API places nothing and does not throw` (`ctx.app.splitRole` undefined).
- [ ] **Step 2: Run** `node --test plugins/split-screen/tests/*.test.mjs` — FAIL.
- [ ] **Step 3: Implement `activate(ctx)`**: a `sync()` function disposes the current action and placement, then, for roles `none` and `conversation`, registers the action with the matching `name` and places it. Call `sync()` once and from `onSplitChange`.
- [ ] **Step 4: Run** — PASS. **Step 5: Write the README** in the Quick Fire README's shape: what it does, install path (`<data>/plugins/split-screen/dist`), limits (desktop app only; needs app 0.7.0 with the split API; drafts are not carried between windows; no Stop button in the conversation window while split).
- [ ] **Step 6: Commit** (`git add -f` the `dist` and `tests`) `feat: add the Split Screen plugin`.

### Task 8: Quick Fire stays out of the conversation window

**Files:**
- Modify: `plugins/quick-fire/dist/main.js` (`turn-started` handler ~line 115), `plugins/quick-fire/README.md`
- Test: `plugins/quick-fire/tests/split.test.mjs`

- [ ] **Step 1: Write the failing tests** (same fake-`ctx` style as the existing card tests):
  - `no card in the conversation window of a split`: `splitRole()` returns `"conversation"`, a `turn-started` for the lesson on screen opens no card.
  - `the card shows in the dock window`: role `"dock"` → card opens.
  - `a card on screen is removed when this window becomes the conversation side`.
  - `apps without splitRole behave as before`.
- [ ] **Step 2: Run** `node --test plugins/quick-fire/tests/*.test.*` — FAIL.
- [ ] **Step 3: Implement**: `const conversationSide = () => ctx.app.splitRole?.() === "conversation";` gate the `turn-started` branch on it, and `ctx.app.onSplitChange?.(() => { if (conversationSide()) hide(); })` with its disposer cleaned up alongside `stopEvents`. Add one README line.
- [ ] **Step 4: Run** — PASS. **Step 5: Commit** (`git add -f`) `feat(quick-fire): show only in the dock window during a split`.

### Task 9: Verify in the running desktop app, then package

**Files:**
- Create: `plugins/split-screen/split-screen-plugin-0.1.0.zip` (untracked, like the other plugin zips); refresh `plugins/quick-fire/quick-fire-plugin-0.1.0.zip`

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run lint` all pass.
- [ ] **Step 2:** Start `npm run desktop:dev` against a scratch data directory (never the owner's real data), with `split-screen` and `quick-fire` copied into `<scratch>/plugins/` and enabled.
- [ ] **Step 3: Walk through and record the result of each check:**
  1. Top-bar "Split screen" opens a 960 x 720 window; the conversation window's dock disappears; the button reads "End split".
  2. A probe question appears open in the dock window; answering it shows the turn live in the conversation window.
  3. A teach-phase check waits closed with the reading-thinking box; Enter opens it.
  4. A passage's side-question button in the conversation window opens the thread as the right-hand column of the dock window.
  5. Citing selected text and commenting on a plan step put a link in the dock window's message box.
  6. Switching lesson, then Home, then back: the dock window follows and shows "No lesson open" on Home.
  7. Splitting while the tutor is mid-turn: the dock window shows "Thinking…" and the turn finishes once.
  8. Closing the dock window returns the dock; "End split" does the same; closing the conversation window closes the dock window.
  9. Quick Fire's card appears only in the dock window.
  10. A Coding Questions or Drawing Pad question (if installed in the scratch profile) renders and submits in the dock window.
- [ ] **Step 4:** Build both zips with the same layout as the existing Quick Fire zip (`<id>/dist/…` and `<id>/README.md`).
- [ ] **Step 5:** Report results to the owner. Do not copy anything into the installed app or rebuild it without the owner's say-so.
