"use strict";

// Which windows are the app's main windows. A plugin view's own window and the split
// screen's dock window open on a URL carrying lhWindow; a main window never does.
// Pure: main.cjs passes each window's URL (webContents.getURL()).

/** True for a main window's URL: it parses and carries no lhWindow query. A window with no page yet ("") is not known to be one. */
function isMainWindowUrl(url) {
	try {
		return !new URL(url).searchParams.has("lhWindow");
	} catch {
		return false;
	}
}

/** The window an app-level request acts on (Check for Updates, a second launch): the first
 *  main window, else the first window as before; undefined when there is none. */
function preferMainWindow(windows, urlOf) {
	return windows.find((win) => isMainWindowUrl(urlOf(win))) ?? windows[0];
}

module.exports = { isMainWindowUrl, preferMainWindow };
