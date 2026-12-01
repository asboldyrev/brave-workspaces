# Brave Workspaces

A Manifest V3 side-panel extension. **Version 0.5.1 is a technical preview.**

## Install

1. Download the `feat/initial-extension` branch, unpack it.
2. Go to `brave://extensions`, enable Developer mode, choose Load unpacked.
3. Select a root bookmarks folder. Direct subfolders are groups; direct URL bookmarks are their entries.

## Implemented

- Bookmark-backed groups, add URLs, import from Yandex share links (`ya.cc/t` or full URL), optional pasted HTML, and manual URL list.
- Pinned groups with search and scroll, locally bundled Lucide icons.
- Bookmark URLs/titles update for links opened through the sidebar.
- **New, experimental live switching**: each normal Brave window keeps its own home tabs. Click a group, enable the experimental switch, then click **Switch to this group**. The first activation opens bookmarks; subsequent switches transfer existing tab objects to a minimized holding window and back. Click **Return to home tabs** for the window's original tab set. An active shared group is transferred from a previous window rather than duplicated.
- Runtime switching state is in `chrome.storage.session`, so tab IDs are not reused across browser restarts.

## New in 0.5.1: optional live bookmark synchronization

**Off by default.** Enable **Synchronization of tabs and bookmarks (experimental)** in the panel only after testing on a disposable group.

- When an existing shared workspace is opened, browser tabs are matched by URL to individual bookmark IDs.
- A new navigated HTTP(S) tab created in the currently active shared workspace generates a bookmark.
- Navigating within a managed tab updates its bookmark URL and page title.
- Moving an active workspace tab inside its browser window updates bookmark order.
- Closing a managed shared tab deletes its bookmark, after a recovery record is persisted in `chrome.storage.local`. Use Brave's native **Ctrl+Shift+T** to reopen a real tab. The extension sees the new tab, assigns it to the currently active shared workspace and consumes a matching journal entry. The old fallback restore button, now at the bottom under **Additional: tab recovery**, also opens a real browser tab.
- Closing an entire browser window **does not** delete its group's bookmarks. Home tabs, pinned tabs, internal pages and tabs not linked to bookmarks are not deleted.
- Switching between groups moves existing tabs rather than closing them. A tab ID → bookmark ID map is stored in `chrome.storage.session`, so it is cleared after a browser restart.

This initial engine does not yet reconcile *external bookmark edits* with live tabs, browser-restored tab instances, or all manual cross-window tab moves. If bookmarks from a selected group are deleted manually or Brave crashes, the reconciliation may need more work. Keep backups before enabling, and test with disposable bookmarks.

## Critical warnings

- Live switching is opt-in and **not yet production ready**. **Test with disposable tabs.** The holding window is a real Brave window. Do not close it while using live switching; use the normal browser window and the sidebar to return home. The browser may still suspend background pages. Window close/restart, user dragging/moving tabs manually, pinned or special internal pages, and crashes can require manual recovery from the holding window.
- Closing tabs in linked shared workspaces **does delete bookmarks when experimental synchronization is enabled**. A local recovery journal is provided, but not guaranteed against complete data loss or sync failures. Ctrl+Shift+T is handled by Brave, not intercepted by the extension; restored tabs are assigned by observed URL and active window/workspace. Chrome does not provide an unambiguous restore flag, so URL matching is best effort.
- A side-panel entry click still opens that bookmark in a new tab; use the separate **Switch to this group** button to test group switching.
- The initial home tab collection includes supported normal web pages; pinned tabs and internal pages stay visible across switches.
- Only one browser session's live tab objects are preserved; restarting the browser may reload tabs based on bookmarks. The experimental mode does not promise background execution.

## Permissions

`bookmarks`, `storage`, `tabs`, `windows`, `sidePanel`, and host permissions limited to `browser.yandex.ru` and `ya.cc` for Yandex import.

## Third party

Lucide SVGs under ISC license; see `LUCIDE-LICENSE.txt`.
