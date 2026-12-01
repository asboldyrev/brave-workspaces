# Brave Workspaces

A Manifest V3 side-panel extension. **Version 0.4.0 is a technical preview.**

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

## Critical warnings

- Live switching is opt-in and **not yet production ready**. **Test with disposable tabs.** The holding window is a real Brave window. Do not close it while using live switching; use the normal browser window and the sidebar to return home. The browser may still suspend background pages. Window close/restart, user dragging/moving tabs manually, pinned or special internal pages, and crashes can require manual recovery from the holding window.
- Closing tabs in shared workspaces still **does not delete bookmarks**, deliberately, until a recovery journal and consistent multi-window reconciler exist. Bookmark list order and arbitrary browser tab additions are not yet fully synchronized. No Ctrl+Shift+T integration yet.
- A side-panel entry click still opens that bookmark in a new tab; use the separate **Switch to this group** button to test group switching.
- The initial home tab collection includes supported normal web pages; pinned tabs and internal pages stay visible across switches.
- Only one browser session's live tab objects are preserved; restarting the browser may reload tabs based on bookmarks. The experimental mode does not promise background execution.

## Permissions

`bookmarks`, `storage`, `tabs`, `windows`, `sidePanel`, and host permissions limited to `browser.yandex.ru` and `ya.cc` for Yandex import.

## Third party

Lucide SVGs under ISC license; see `LUCIDE-LICENSE.txt`.
