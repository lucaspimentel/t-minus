# TODO

Goal: any MBTA rider (bus, subway, light rail, commuter rail) can set up any number of trips with any
number of transit legs, without knowing GTFS IDs or the engine's internals.

Done: follow the vehicle on the route map (the share page's button, the app's locate while riding; 2026-11-19), the N-leg engine and the setup UI, including no direction step, nearby-only next legs,
rail connections in the drop-off list, multi-route legs (`also`), return trips, the
timing-leg override, collapsed rows, the trip list with one-at-a-time editing, short
route labels with MBTA color dots, a sticky picker search, boxed legs in the trip editor, stop names in the timeline, trip tracking, service worker fallbacks (5xx, 3 s
timeout, "Saved copy", reload banner), and UI affordances: loading indicators, the old-data
age, Retry / backoff / rate-limit countdown, expand hints, pressed states, Undo toasts on
the main screen and in setup, pull-to-refresh, "Tracking ✕", the ride stop list with the stop before the drop-off, and browser tests in CI against a fake MBTA API, and leave-time push reminders ("Notify me", `server/`) deployed on Railway, and accessibility (row buttons, focus kept across redraws, screen-reader announcements; see `DESIGN.md`), and the move to Railway at t-minus.lucasp.net (one origin; repo renamed to `t-minus`), and previous rides ("I got on"), "Show more rides" and "On a different train?", and stop alerts while riding (pushes before each drop-off, missed connections), and boarding from location (geofence and GPS in the iOS app; see `DESIGN.md`), and the MBTA proxy (`/api/mbta/*`: the server's key, a shared cache, stale copies when the MBTA is down), and notification updates (re-sent with "(was …)" when a time moves 2+ min), and starting a trip cancels its reminders, and the ride headline with stops and minutes left, and the ride's stops on the timeline with the vehicle, and connections: tight instead of missed while catchable, with "I'm at the stop" / "Different connection?" picks, and "I got on" in the expanded missed row (missed rows kept 5 min after leaving), and previous rides drawn like upcoming rows ("Missed · left 3 min ago", set apart by a gap), and "Track this trip" keeping reminders (leaving or boarding cancels them), and subway predictions first (no scheduled twin of an ADDED train), and subway headways when a leg has no predictions ("every 6 min", "~" times), and auto-route phase 1 (station to station on rail; one-off trips), and auto-route phase 2 (buses: the server's network, `/api/plan`; From/To in the leg picker), and auto-route phase 3 (addresses and places, "Current location", total-time ranking, itinerary rows), and live times for "Go somewhere else…" (timed candidates, ranked by arrival), and auto-route options as collapsible cards with the rows' timeline, and "Pending notifications" in setup (debug: server entries, local copies, the 24 h push log), and Declarative Web Push (Safari 18.4+ shows pushes even if the service worker fails), and a 10-min heads-up before the 5-min one, and the iOS app phase 1 (Capacitor shell on the live site, APNs, keep-awake, the TestFlight workflow; see `DESIGN.md`), and the iOS app phase 2 (a Live Activity for tracked rides: Lock Screen card and Dynamic Island, updated by the app and by APNs pushes), and the iOS app phase 3a (leave cards: a Live Activity started by the server at the 10-min heads-up, the walk card, the handoff to the ride card), and leave cards from the bell (started quietly when the reminder is set; "Leave at 7:39am" until an hour before), and "Departs in" on missed rows (amber until the vehicle leaves), and tracking folded into the bell ("🔔 Track", one at a time) with "Did you get on?" at the departure instead of boarding on its own (push actions in the iOS app), and native Datadog RUM in the iOS app (crash reporting, WebView tracking; see `DESIGN.md` "Observability"), and stop counts on the timeline's rides, and the iOS app phase 3b (the leave-times widget: Home Screen and Lock Screen, timed by the server's `/api/widget`), and one wording across surfaces (the leave-by, then the departure; "Orange Line" / "toward" on text lines, "Orange" / "→" where tight; see `DESIGN.md` "Surface wording"), and the leave card and expanded island in the medium widget's layout ("Departs in" instead of "Leave now", emoji in the compact island, a live headline countdown), and the late bell (a leave card and the question when belled past the leave-by; the walk card from the app when no card exists), and the expanded island's top row clear of the corners, "min" on the ride card, "· tight" in amber on the card, and the medium widget's single ride with "then ● Bus 132", and the widget following the belled ride, walking and the ride (the ride card in the leave card's layout with the final arrival; no Lock Screen widgets), and Yes / Missed it on the card, the expanded island and the medium widget (opening the app with the answer), and "Show fewer rides ▴" beside "Show more rides" (all the extras at once), and pull-to-refresh reloading the app when a newer version is on the server (else a data refresh), and commuter rail (setup, the planner, rows; train numbers, tracks with a push when assigned, flag stops, per-train alerts; see `DESIGN.md` "Commuter rail"), and auto-bell (days and an arrive-by time per trip; the server bells the ride 2 h ahead, an hour before its leave-by from 2026-11-24; a 60-min heads-up for every bell; see `DESIGN.md` "Auto-bell"), and the drop-off named while riding ("● Orange Line to Malden Center" on the cards and widgets; "then ● Bus 132 at 6:38pm" with the time amber or red; see `DESIGN.md` "Surface wording"), and the route map (🗺 in the header: the trip's shapes, stops, your location and its vehicles in a full-screen sheet; inline in the planner's options and the trip editor; see `DESIGN.md` "Route map"), and the route map bounded by the farthest commuter rail stations (the view's edges; locate off outside it) with a whole-map button and a back-to-the-trip icon, and the route map's base map (land, water, town and Boston neighborhood borders and names, faint subway, Silver Line and commuter rail lines; one same-origin file built by `scripts/build-basemap.mjs`; three detail tiers, 5 m inner, 30 m middle, 150 m outer (20 m and 100 m until 2026-11-10), and green areas), and one meaning per color (2026-11-08: amber at risk but catchable, red too late at your pace, gray gone; the app row past the leave-by reads "Departs in 5 min" in amber instead of "Hurry · 5 min" in red; native `late` / `nextLate` / `thenLate`; see `DESIGN.md` "Surface wording"), and rail connection tags on the board list and the planner's stop list for a route (2026-11-08), and the base map's Massachusetts towns (borders, names, coastline) across commuter rail's reach (2026-11-08), and the sheet panning and zooming out over all of it with ⤢ back to the trip (2026-11-08), and the empty main screen's map with locate on both maps (location asked only from locate; no walk from your location) (2026-11-09), and the base map's lakes from Hydro_100k (Spot Pond, the Fells reservoirs) (2026-11-09), and the base map's detailed water from MassGIS's 1:25,000 lakes layer (the Charles between its dams) (2026-11-10), and setup's Permissions in the iOS app (Notifications, Live Activities, Location, Precise Location, Allow buttons, "iOS Settings ›"; boarding detection follows Location instead of its own toggle; "Settings" on permission-off toasts) (2026-11-10), and the route maps' locate following you (a filled arrow; taps switch street, 400 m, and area, 2 km; a drag or the map buttons end it) (2026-11-10), and arrival at the stop from GPS after Leaving now, with "Walking" kept past the estimate (2026-11-10), and trip ids (per-trip state keyed by a stable id; 2026-11-10), and setup saves that keep tracking (same legs: kept, the server's copies renamed; a started trip deleted or given other legs goes on as a one-off; the rest dropped as bell off; duplicate legs noted) (2026-11-11), and the route map's incoming trains on rail legs (whole pattern, faded stations, no line) and a leg's other routes (Green branches' trains labeled by letter, a bus `also` route's faded line and buses) on the main screen's map and the sheet (2026-11-12), and the ridden vehicle at your GPS position on the route maps (blue ring, held until the MBTA position passes it; 2026-11-12), and the main screen's map panning and zooming (a drag, a pinch, ctrl+wheel; a double-tap in and a two-finger tap out on both maps; a stop's name on a tap; Hide map and "Open the full map" in a left stack) (2026-11-13), and share my ride (a live, read-only page at /r/<id> for a belled or ridden ride: Share / Sharing, the sender's name, the server's share records, the page with the map and timeline, the link preview; see `DESIGN.md` "Share my ride") (2026-11-18), and the simulator (Setup › Developer: a virtual clock with jumps and rewind, fake MBTA data replayed from a day's schedules or a test preset, the server's pushes in the page, fake location; see `DESIGN.md` "Simulator") (2026-11-15), and names for parks, lakes, ponds, rivers and harbors on the base map (2026-11-19).

The widget’s large size is done: “More rides” or the trip timeline before leaving, then the app’s timeline while walking and riding, with the stops left (2026-11-13).

## Code audit (2026-12-03)

The full repo audit is in [AUDIT.md](AUDIT.md): 20 findings. 1-3 (outbound request limits), group A (server state: 4, 16, 17, 20), group B (Windows paths: 10) and group C (shares and reset: 5, 6, 15) are fixed; group D (ride and time logic: 7, 13, 14, 18) is fixed too; left is group E.

## Rides (2026-11-10, one by one)

1. "I'm already on…": pick the vehicle on any leg (e.g. the Orange trains near you in the last
   ~30 min), later legs planned from it, earlier legs done. Today "Show previous rides" offers
   only first-leg vehicles from the last 15 min. To grill.
2. Detect a ride from scratch: with Location on and nothing tracked, match the phone against the
   shown trip's legs' vehicles and offer "On the 9:51am Orange? · Track" (an offer, not
   automatic). Today detection starts only after "Leaving now" / "At the stop". To grill.
3. Reopened on another trip, a re-planned ride's Live Activity ends too early: with the ride over
   by its stored times but moved to a later train by the server, only the shown trip waits for the
   server's answer (`catchUp`, `rideUnsure`), so the launch cleanup (`checkDismissedCards`) and
   `syncLiveActivity` end it by the old times. Found 2026-12-27 by reading the code, not reproduced;
   older than #59.

## Trip planner (point to point)

The planner builds a trip (walk, legs, transfers, walk); the existing engine times it with live
predictions and schedules. Open questions: a setup aid that saves a trip, a one-off "how do I get
there now" screen, or both; ranking (fewest transfers, total time, least walking; one result or
several); route-only or time-aware (skip routes not running now). Phase 1 (station to station on
rail), phase 2 (buses, from the server's daily network), phase 3 (addresses and places) and one
planner for saved and one-off trips ("Plan a trip", 2026-10-28) are done.

- Later, if timed options prove wrong: a full time-dependent search (every departure) instead of
  timing the route-only search's candidates.

## Setup bugs (2027-01-01, found in a code review with slowed MBTA answers)

All need slow MBTA answers; each is an async continuation in `setup.js` that doesn't check what is
open now. Reproduced by running `setup.js` on a fake DOM. Browser specs can hold the answers with
`holdAnswers` (`setup.spec.js`).

- Cancel during Save's "Checking stops…": says "Edits discarded" and throws (`saveTrip` uses `editing`
  after `checkAndPersist`), but the edit is saved anyway; with another trip opened meanwhile, its
  editor closes or shows the first trip's errors. Fix for the throws: keep `const ed = editing`, and
  after `busy = false` return with a render if `editing !== ed`. To decide: disable Cancel while
  checking, or have Cancel stop the save (check again before `persist`).
- Closing setup while stop names load, then reopening it: the old view's `loadNames().then(render)`
  draws over the new one and can replace an open editor. Fix: a `closed` flag set in `close()`,
  checked first in `render`.
- A route picked, then Back before its stops load: twice throws (`chooseRoute` sets `picker.error` on
  null); once, in a new leg, the picker later jumps from "Add a leg" to "Where do you get off?".
  Fix: in `chooseRoute`, keep the picker it opened and stop after the `await` (and in the `catch`)
  if `picker` is another one.
- A closed leg picker's "nearby" answer lands in the picker open now (the planner's "From", or
  another trip's new leg): `done` in `openPicker` checks only `legIdx == null`. Fix (not tried):
  remember which previous leg the picker's nearby is for, and compare it in `done`.

## iOS app (see `IOS.md`)

- Answer "Did you get on?" from the card or the widget without opening the app (App Intents
  running in the background: the server answers, turning the leave card into the ride card and
  driving it; the app catches up at its next open). Today Yes / Missed it open the app.
- Show the target ride's timeline in the app while walking (the large widget shows it; the app
  shows only the list and the bar).

## Surface consistency (2026-11-17 screenshots, one by one)

1. Medium widget (2026-11-17 screenshot, belled ride): no legs bar and an empty band between the
   vehicle line and "then ● Bus 132 · arrive 6:52pm", while the large widget showed the same
   followed ride ("Next: leave 6:32pm"). Checked 2026-11-22: the medium view draws the bar (the
   "Belled (legs bar)" preview, run 80); a belled `widgetView` answer decodes into `WidgetView`
   (every required field present); the app's `syncWidget` reloads every size when the bell
   changes. Likely cause: `widgetFollow` returns a 'bell' follow only when `followTarget` finds the
   target's key (its first leg's `tripId`) in the server's rows, else null, and the answer falls
   back to the plain leave times (same ride on top, no `bar`, no "Next:"). Each size fetches on its
   own, so one size can get a followed answer and another a plain one. `shareFollow` already
   rebuilds a missing row from the saved legs (`fallback`); the widget could do the same. The band
   stays with the bar drawn (the medium layout puts the "then" line and the bar at the bottom).
   May not be a bug: build 76 (both the bar and "Next:") was uploaded at 5:02pm that day, the
   widget's requests switched from build 73 to 76 between 5:11pm and 5:24pm, and the screenshot
   is from 5:29pm, so the medium size may have still shown a timeline from the old build. Recheck
   on a current build with a belled ride (medium and large side by side) before changing anything.

- Deferred (2026-11-24): the departure ("Departs in") and riding countdowns count to exact vehicle
  times and could drift between surfaces the same way the leave-by did; revisit if it shows up.

## Slow browser tests (2027-01-01)

Two specs run close to the 60 s test limit and time out when the machine is busy (four spec files
at a time in the cloud sandbox), before and after the setup refresh. With two at a time they took
50 s and 40 s. Both jump the page clock a long way with `tickTo`, which fires every timer on the way.

- `ios-app.spec.js` "a ride card whose ride is over (another trip shown)": 7:12 to 10:00 in one jump.
- `share.spec.js` "the recipient's page": 7:00 to 8:52 in three jumps, with two pages open.
- Likely fix, not tried: `hopTo` for those jumps (`helpers.js`; 10 s hops, each due timer once per hop).

## Ideas (2026-11-06, to grill one by one)

- UI refresh of the top of the main screen. Mockups first.

## Deferred

- Route map: the surface arterials 1A, 9, 16 and 28, left out when the other highways were added
  (2026-12-30): about +6 KB gzipped, and more competition with the transit lines.
- One trip at a time: a location-detected start is lost if the app is killed while its "Replace?"
  dialog is open (`boardingPending` consumed it); a ride the native code posted stays on the server
  up to 3 h.

- Follow the vehicle (2026-11-19): following the incoming vehicle before boarding; faster share
  polling.
- Share my ride: native boarding with the page closed doesn't reach the share (the page assumes boarding
  at the departure); an Open Graph image for the link preview.
- Share my ride (code review, 2026-11-18): the share sheet can fail on iOS after a slow POST (the
  user activation expires before `navigator.share`; the link is then only shown in a toast);
  `shareLive` asks for vehicle positions before it knows the share is over; the native
  "missed" verdict skips the share's end and Undo (decide in `setEnRoute` instead of at each call
  site).

- Trip picker as a custom popover menu (2026-11-12: a native select for now): the trips with a
  check on the shown one, a divider, "Plan a trip…"; then the one-off trip's Save and Remove move
  into it from the banner.

- Default times to/from the stops and transfer times estimated from stop coordinates
  (a walking estimate; the user can change it, e.g. when getting a ride).
- Auto-bell: skip a day in advance (working from home, a holiday): "Skip Thu, Nov 5" for every
  trip that day. Today: let it bell, then turn the bell off.
- Route map: keep a saved trip's From/To points on the phone only (not in the config sent to
  the server), so the sheet and the main screen's map draw both end walks with their markers
  (2026-11-09: planner options only for now).
- Ferry (see `DESIGN.md` "Commuter rail", ferry note: realtime exists; no station links, few
  canonical patterns, loop routes).
