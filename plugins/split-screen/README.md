# Split Screen

A **Split screen** button in the top bar of a lesson or practice session. It moves the question, your thinking and the message box into a second window, so the conversation can sit on one screen and the dock on another. While split, the button reads **End split** and brings the dock back. The second window has no button.

## Install into the app

Copy `plugins/split-screen/dist` to `<data>/plugins/split-screen/dist`, enable Split Screen under Settings → Community plugins, then restart the app.

## Limits

- Desktop app only. Where the app cannot open a second window, no button appears.
- Needs app 0.7.0 with the split API. On an older app the plugin does nothing.
- Drafts are not carried between windows.
- There is no Stop button in the conversation window while split.

## Tests

```bash
node --test plugins/split-screen/tests/*.test.mjs
```
