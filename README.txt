ACTION TRACKER: private click analytics for Chrome
==================================================

INSTALL (about 1 minute)
1. Unzip this folder somewhere permanent (for example Documents/action-tracker).
   Chrome loads it from that spot, so do not delete it afterward.
2. Open chrome://extensions
3. Turn on "Developer mode" (top right).
4. Click "Load unpacked" and pick the action-tracker folder.
5. Pin it: click the puzzle icon in the toolbar, then the pin next to Action Tracker.

START TRACKING A SITE
1. Open the web app you want to track.
2. Click the Action Tracker icon, then "Track this site".
3. Chrome asks for permission to read that one site. Click Allow.
   Tracking starts right away, no reload needed.
You can also add sites (including *.example.com for all subdomains) in Dashboard > Settings.

HOW A CLICK BECOMES AN "ACTION"
After every click it watches for a short window (1.5s by default) and labels the result:
  Saved       the app sent data to its server (POST, PUT, PATCH, DELETE)
  Loaded      the app fetched data from its server
  Navigated   the URL or page changed
  UI change   the page changed without a server call (menus, tabs, modals)
  Dead click  nothing happened (kept separately so you can see the dead click rate)
Analytics and telemetry calls (Google Analytics, Pendo, Segment, Sentry, etc.) are ignored,
so they never turn a dead click into an action. Add your own noise in Settings > Ignore these requests.

TIME ON APP (counted like Pendo)
Time is counted in active minutes. A minute counts when it has a click, a field focus,
a value change, a form submit or a page load on a tracked site. Idle minutes and
background tabs never count, and several tabs of the same site in one minute count once.
Shown as minutes, or hours and minutes once past an hour (for example 45m, 2h 15m).
Export it from Settings > Export time on app (CSV).

PRIVACY
All data stays in this browser (chrome.storage). Nothing is sent anywhere.
Typed text is never recorded. Clicks into text fields are skipped.
Numbers and emails in button labels are masked by default ("Order 48213" becomes "Order #").

DASHBOARD
Actions per day (or per hour for Today or a single picked day), a weekday by hour heatmap,
top actions, top pages,
the server calls your clicks triggered, dead and rage clicks, page views, and a searchable event log.
Dead clicks, rage clicks and page views are tracked on their own and never counted in Actions.
A page view is a page load or an in-app move to a different address (like Pendo); only the page
name is stored, never the query string. Page views are yours only (not tracked for the checker).
Custom dates: the From and To boxes next to the range buttons show what you're looking at.
Change either one for any range (same date in both = one day, shown per hour). The < > arrows
move the whole window back or forward by its own length. Clicking Today, 7 days, etc. goes
back to the normal ranges.
Export CSV for Sheets or SQL. Export and import JSON backups.

UPDATING
Replace the files in the folder, then click the reload arrow on the extension card at
chrome://extensions. Your data is kept.
