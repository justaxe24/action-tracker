# Action Tracker

Private, Pendo style usage analytics for Chrome. Action Tracker logs the clicks that actually did something on the web apps you choose, measures time on app the same way Pendo does (active minutes), and shows it all in a private dashboard. Nothing leaves your browser.

**Version:** 1.9.0 · **Platform:** Chrome (Manifest V3, Chrome 111+)

## What it does

- **Classifies every click by its result:** Saved (the app sent data), Loaded (the app fetched data), Navigated, UI change, or Dead click. Rage clicks (3+ on the same thing within 1 second) are flagged.
- **Time on app, counted like Pendo:** a clock minute counts once when it has a click, focus, value change, form submit or page load on a tracked site. Idle minutes and background tabs never count.
- **Pastes and dropdown choices** count as actions, without storing what was pasted or picked.
- **Page views:** page loads and in-app address changes, page name only.
- **Areas:** pages grouped into areas by link (for example B2B, POS, Sync), viewable alone or in any combination.
- **Automation as a source:** an optional Python bridge tracks a Playwright automation script as a separate "Checker" source, so manual and automated work can be compared.
- **Dashboard:** KPIs, actions and time per day or hour, weekday by hour heatmap, top pages, top actions, server calls behind clicks, dead and rage clicks, page views, searchable event log, custom date ranges.
- **Slate Grey Glass theme:** frosted dark glass dashboard and popup with ice blue bars and highlights, with dark text on selected items for contrast.
- **Exports:** CSV (events, time on app per minute) and JSON backup and restore.

## Install

1. Keep this folder somewhere permanent (Chrome runs the extension from it).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick this folder.
4. Open the app you want to track, click the Action Tracker icon, then **Track this site**, and allow the permission prompt.

To update: replace the files, then click reload on the extension card. Data is kept.

## Privacy

- All data stays in `chrome.storage` on this computer. No server, no account.
- Typed text, pasted content and dropdown choices are never stored.
- Numbers and emails in button labels are masked by default ("Order 48213" becomes "Order #").
- Analytics and telemetry requests (Google Analytics, Pendo, Segment, Sentry and others) are ignored when deciding what a click did.

## Files

| File | Role |
|---|---|
| `manifest.json` | Extension config |
| `hook.js` | Runs in the page; reports the app's network requests and address changes |
| `content.js` | Click, focus, change, submit and paste watcher; decides each action's result; marks active minutes |
| `background.js` | Registers the watcher on approved sites only, batches and stores records, retention |
| `shared.js` | Settings, storage helpers, page name cleanup |
| `popup.html/.js` | Track this site, pause, today's numbers |
| `dashboard.html/.css/.js` | Dashboard, event log, settings |
| `ui.css` | Shared styles |
| `glass.css` | Slate Grey Glass theme (dashboard and popup) |
| `README.txt` | Full user guide |

## Docs

See `README.txt` for the full user guide, and the PRD in Notion (Chrome Extension Product Roadmap > Action Tracker).
