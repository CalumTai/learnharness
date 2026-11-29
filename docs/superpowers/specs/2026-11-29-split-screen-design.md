# Split Screen: design

Date: 2026-11-29. Status: awaiting owner approval.

## Intent

Let the learner put the lesson on two screens: the tutor conversation in the
normal app window, and everything they type into (question card, thinking
while reading, message box, side questions) in a second desktop window that
can sit on another monitor.

## Decisions made by the owner

1. **Two separate desktop windows**, not two panes in one window.
2. **Built as a small app change plus a thin plugin.** The second window shows
   the app's own dock components, not a re-drawn copy.
3. **The whole bottom dock moves** to the second window: question card,
   practice problem card, reading-thinking box, "Ask or explore first" link and
   the normal message box. The conversation window becomes a read-only
   transcript with nothing at the bottom.
4. **Side questions open in the second window.** Clicking a passage's
   side-question button in the conversation window opens that thread in the
   second window. It takes space only while a thread is open.
5. **Second-window layout is side by side:** dock on the left filling the
   window, reading-thinking above the question; an open side question is a
   column on the right. With no side question open, the dock has full width.

   ```
   +--------------------------+--------------+
   | Thinking while reading   | Side question|
   | [......................] | (only while  |
   |                          |  one is open)|
   | QUESTION                 |              |
   |  ( ) option A            |  thread...   |
   |  ( ) option B            |              |
   |  Your thinking [.......] |              |
   |              [ Submit ]  | [ask......]  |
   +--------------------------+--------------+
   ```

6. **Reading-thinking keeps today's rule:** shown while a teach-phase check
   waits behind its reveal, gone with the question.
7. **The second window follows the conversation window.** It always shows the
   dock of whichever lesson the conversation window is on. On Home, Settings
   or a plugin screen it shows a quiet "No lesson open" note. It stays open
   until closed.
8. **On/off is a top-bar button only.** A "Split screen" button in a lesson's
   top bar opens the second window; pressing it again or closing the second
   window ends the split and the dock returns to the conversation window.
   Nothing is remembered across app launches. No keyboard shortcut.
9. **The plugin reaches the app through a new public plugin API method**
   (`ctx.app.toggleSplitWindow()`), following the precedent of
   `ctx.app.openViewInWindow()` (commit 0aae2aa6).
10. **Quick Fire shows in the second window only** during a split.
11. **Transcript actions are forwarded.** While split, citing selected text
    into the message and commenting on a plan step land in the second
    window's message box. The Retry button on a malformed question and the
    start buttons on thread proposals keep sending their turn from the
    conversation window, as today.
12. **Card folding in the second window:** the card is always fully open,
    except a teach-phase check, which still waits closed with the
    reading-thinking box until the learner opens it. Scroll position in the
    conversation window has no effect on the card.
13. **Closing the conversation window ends the split** and closes the second
    window. The next app window starts unsplit.
15. **Passage links in the second window act in the conversation window.**
    "Show in the lesson" on a side-question passage and a click on a
    citation chip scroll the conversation window to the passage and
    highlight it, switching lesson first when the citation is from another
    lesson.
16. **Turn status lasts the whole turn in the second window:** "Thinking…"
    until the reply starts, then a quiet "Tutor is replying…" line until
    the turn settles.
17. **A file dropped on the conversation window while split goes to the
    second window's message box.**
18. **Citation and plan-step chips in the second window show no pencil.**
19. **Plugin top-bar buttons during a split:** the lesson's plugin buttons
    (for example Drawing Pad's Draw) appear in the second window's top
    strip. In the conversation window, buttons of plugins that feed an
    answer are hidden while split.
20. **Navigation shortcuts pressed in the second window act on the
    conversation window**; the second window follows as usual.
21. **Shortcuts of answer-feeding plugins (Drawing Pad) do nothing in the
    conversation window while split**; they work in the second window.
22. **A plugin opening its own window from the second window gets a real
    separate window**, as it does unsplit.
14. **The margin plan diagram is hidden in both windows while split.** The
    top-bar plan chip still opens the full plan.

## Goals

- Every question type works in the second window exactly as in the dock
  today, including plugin question types (Coding Questions, Drawing Pad),
  dictation, LaTeX, confidence, "Your thinking", and "Ask or explore first".
- An answer or message sent from the second window appears in the
  conversation window live, using the existing cross-window turn events
  (`turn-started`, `turn-settled`, `record-changed`, `side-chats-changed`).
- Ending the split by any route (button, closing the window, the window
  crashing, quitting) leaves the conversation window with a working dock.

## Non-goals

- Two panes inside one window.
- Remembering the split or the second window's position between launches.
- A keyboard shortcut, a settings page, or a stacked/automatic layout.
- A browser (non-desktop) version. Without the desktop bridge the button is
  not shown.
- More than one second window, or a second window pinned to one lesson.
- Moving the transcript, plan chip, top bar or sidebar.

## Anti-goals

- The dock missing from both windows at once, at any moment the learner
  could need it.
- The dock live in both windows at once (two places to answer one question).
- A second, parallel implementation of the question card or side thread.

## Constraints found in the code

- `components/chat.tsx` renders the dock as `DockOverlay`, an overlay sibling
  of the transcript scroller; a `dock-spacer` in the transcript reserves its
  height. The scroll-to-bottom button lives inside the overlay.
- The side thread renders as `SideThreadPanel` (a right-hand `aside`) or
  `SideThreadPopover` (anchored to a passage element), driven by
  `useSideThread`.
- A lesson can already be open in two windows: turns begun elsewhere are
  announced and each view refetches the saved record.
- `electron/main.cjs` already opens same-origin extra windows for plugin
  views (`lh:open-plugin-window`, `?lhWindow=1`), which hides the sidebar and
  loads only the owning plugin (`onlyPlugin` in `components/plugins.tsx`).
- Question, reading-thinking and side-question drafts live in memory per
  window (`session-core.ts`, `use-side-thread.ts`); they are not shared.

## Approaches considered

- **A. App change plus thin plugin (chosen).** The second window loads the
  real lesson route in a dock-only mode; the conversation window hides its
  dock while split. Real components, all question types work. Cost: edits to
  `components/chat.tsx` and Electron window code that must be re-merged with
  upstream.
- **B. Self-contained plugin.** A plugin view redraws the question card and
  side thread over the app's private HTTP endpoints. No app change, but it
  duplicates the card, breaks with endpoint changes, and cannot host plugin
  question types. Rejected by the owner.
- **C. Two panes in one window.** Rejected: the owner wants different screens.

## Design

### App (host) changes

- **Dock-only lesson mode.** A lesson opened as the second window renders
  only the dock column and, when a side thread is open, the side-thread
  column to its right. No transcript, top-bar title/chips, sidebar or plan
  marginalia. All enabled plugins load in this window (unlike a plugin-view
  window), because question renderers are needed.
- **Conversation window while split.** `DockOverlay` stays mounted but is
  hidden and inert (so unsent drafts survive the split, per the drafts call
  below); the transcript uses the freed height. The scroll-to-bottom button stays
  available. Side-thread panel/popover are not rendered here; passage
  side-question buttons remain and forward the request to the second window.
- **Split lifecycle** is owned by the Electron main process, which knows
  when the second window exists. Both windows learn the state from it, so a
  closed or crashed second window always returns the dock.
- **Following.** The conversation window reports its current lesson (or
  none); the second window navigates to match, or shows "No lesson open".
- **Side question hand-off.** The conversation window sends the request
  (source passage, and any selected quote the existing open call carries) to
  the second window, which opens the thread in panel form in its right
  column. A side question started from the second window's own message box
  opens in the same column.

### Plugin API additions

On `PluginFrontendContext.app` (types in `src/core/plugins.ts`, SDK and
generated docs regenerated):

- `toggleSplitWindow(): void` — owner decision 9.
- `splitRole(): "none" | "conversation" | "dock"` — which side this window is.
- `onSplitChange(listener: () => void): () => void` — fires when the role
  changes.

### Split Screen plugin (`plugins/split-screen`)

Same packaging as Quick Fire (`dist/manifest.json`, `dist/main.js`, README,
tests, zip). Frontend only. Registers one action placed in the top bar of
teaching and practice lessons: label "Split screen" when the role is `none`,
"End split" when it is `conversation`. It is not placed in the second
window. No settings, no backend.

### Quick Fire change

The card is not shown while this window's `splitRole()` is `conversation`.

## Calls I made (owner has not ruled on these; correct any of them)

- **API names** `splitRole` and `onSplitChange`, and the role words
  `none` / `conversation` / `dock`.
- **Plugin id and name:** `split-screen`, "Split Screen". Button labels
  "Split screen" / "End split".
- **Practice lessons are included**, since the whole dock moves.
- **Drafts are not carried across.** Text typed but not sent in the
  conversation window's dock before splitting stays in that window and
  reappears when the split ends; the second window starts empty.
- **Second window opens at 960 x 720**, same as plugin windows.
- **Dock placement in the second window:** content starts at the top and the
  column scrolls if it is taller than the window. The adaptive question
  layout treats the dock column's width as its limit instead of the
  transcript width.
- **Everything else `DockOverlay` holds moves with it:** the stats bar with
  the model control, the dictation strip, the setup prompt, queued-message
  lines and the Stop button. The conversation window has no Stop button
  while split. Plan marginalia is hidden during a split (decision 14).
- **Turn status in the second window.** Because it has no transcript, the
  second window shows, above the dock: the "Thinking…" indicator, the
  compaction notice, and a failed-send error with its Retry button. A send
  that fails in the second window is reported there, not in the
  conversation window.
- **`/chat/new` is not a lesson for following.** The second window shows
  "No lesson open" and the new-lesson page keeps its own message box.
- **Keyboard shortcuts act on the window that has focus.** Shortcuts that
  focus or act on the dock do nothing in the conversation window while split.

## Left to the builder

- The exact route/query for dock-only mode and the "No lesson open" screen.
- The transport between windows (Electron IPC, BroadcastChannel, or both),
  within the lifecycle rule above.
- How `Chat` is divided so the dock-only window does not mount transcript
  rendering it does not show.
- How the button label changes: `PluginAction.name` is a static string, so
  either re-register the action on `onSplitChange` or extend the action
  contract. Prefer re-registering.
- The dock-only route must keep `/chat/<id>` as its pathname (mode in the
  query): Quick Fire detects its lesson with
  `ctx.app.pathname().endsWith("/" + chatId)`. Quick Fire must feature-detect
  `splitRole` so it still runs on apps without it.
- `DockOverlay` reads `useStickToBottomContext`; the dock-only window needs
  a stand-in that reports "at bottom" so decision 12 holds.
- The Electron main process has no notion of a "conversation window" today
  (only `trustedAppWindows`); the split state must record which window
  started it, for decision 13.
- Test layout, following the repo's existing plugin-window and dock tests.
