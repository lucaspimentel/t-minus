# DESIGN.md — T-Minus (repo: t-minus)

Status: N-leg engine and setup UI implemented. API verified against live data (2026-09-30).

## Problem

For a recurring multi-leg MBTA trip (bus + subway), the pain is not route planning.
It is answering one question at any moment:

> "When do I need to leave to catch the next viable transit departure, with minimal waiting?"

The motivating commute (also the unit tests' fixture, `test/fixtures/bus-orange.json`):

- **Home → office**: 132 bus inbound → Oak Grove → Orange Line → State
- **Office → home**: Orange Line from State → Oak Grove → 132 bus outbound

The 132 (Redstone Shopping Center ↔ Malden Center) passes Oak Grove mid-route on
Washington St; Oak Grove is not a terminal or busway stop for it. Weekday headways
(2026-09-30 schedule):

| Service | Headway |
|---|---|
| 132 inbound toward Oak Grove | 18-34 min AM peak, ~60 min midday, 30-45 min PM, ~60 min evening; first 06:03, last 23:32 |
| 132 outbound at Oak Grove | 30-49 min AM, ~60 min midday, 28-42 min PM; first 05:32, last 23:03 |
| Orange Line (peak) | 3-5 min (avg ~4.6) |

The infrequent leg (here the bus) constrains the trip; the app detects it automatically.

## Decisions

| Topic | Decision |
|---|---|
| Form factor | Static files, no build step, no dependencies (the optional push server in `server/` is the only backend; see Notifications): `index.html` (markup, CSS, UI/fetch/timers), `setup.js` (setup view), `core.js` (pure logic ES module, unit tested), PWA `manifest.json` + `sw.js` |
| Target device | Phone first; installable PWA (add to home screen) |
| Hosting | The Railway service (`server/`) at `https://t-minus.lucasp.net/`: the app's files and its API under `/api/` on one origin (see Hosting) |
| API calls | Through the server's MBTA proxy (`/api/mbta/*`, its key and a shared cache; see "MBTA data caching"), then direct from the browser to `api-v3.mbta.com` after an error or 2 s (CORS verified: `access-control-allow-origin: *`) |
| API key | Not needed: the proxy uses the server's key. The optional key field in settings is used only for direct calls (the proxy unreachable or refusing), sent as the `x-api-key` header, never in the URL (URLs end up in RUM and traces; the header costs a CORS preflight, which the MBTA allows, on this fallback path only). Stored in `localStorage` on the app's own origin (`t-minus.lucasp.net`; on GitHub Pages it was the shared `lucaspimentel.github.io` origin) |
| Persistence | `localStorage` per browser; sharing = app URL + self-serve config |
| Default config | None: first run opens the setup view |
| Trips | Any number of named trips, each with any number of transit legs; optional time window per trip picks the trip shown |
| Refresh | Adaptive: fetch every 60s when the next `leave_by` is ≤ 15 min away, else every 120s. Local 1s countdown tick. Manual refresh button (also polls the main map's vehicles, 2026-12-10: see "Status line"). Paused while hidden; refetch on `visibilitychange` to visible |
| Departures shown | Next `departureCount` departures (config, 1-8, default 4) |
| Config editing | Full-screen setup view (gear button) with route and stop pickers (no direction step); JSON only via Export/Import |
| Extras | Service-impacting alerts; live data on every leg; schedule fallback for missing predictions; next-service-day fill |
| Auto-bell | Per trip: days and an arrive-by time; the server bells the ride an hour before its leave-by (see "Auto-bell") |
| Deferred | See `TODO.md` (default times estimated from stop coordinates, ferry, skipping an auto-bell day) |

## Surface wording (2026-10-27)

The same ride on every surface follows CLAUDE.md "UI rules". Which time each phase shows (done,
2026-10-27): the leave-by while there's time to walk; from the leave-by on, or once walking, the
first vehicle's departure, counted down to (the app row's hurry state and the widget's and the
leave card's "Departs in 7 min · 7:48am", 2026-10-29; the app row said "Hurry · 5 min" until
2026-11-08). "Leave now" is only in the bell's push and the compact island's word.

Colors (2026-11-08; CLAUDE.md "UI rules"): amber is at risk but catchable (the 3 min before the
leave-by, past it until the last chance, a tight connection); red is too late at your pace (past
the last chance while the vehicle hasn't left, a late walk, a missed or no connection); gray is
gone. The app row, the ride bar, the leave, walk and ride cards, the Dynamic Island and both
widgets switch at the same moments. Native views read `late` (RideState and widget entries:
the headline and note red), `nextLate` (RideState) / `thenLate` (widget entries: the whole "No
connection after" line red), and show the leave card's `gone` phase muted; older builds (54 and
before) ignore them and keep amber (`warn`, `nextWarn`, `thenWarn` and `thenState` are
unchanged).

The legs bar (2026-11-13, mockups accepted): the same bar on the leave, walk and ride cards, the
expanded Dynamic Island and the medium widget (a followed ride only: the belled ride, walking, the
transfer, riding, the final walk; not the leave times, not "Did you get on?"). See "Legs bar".

Transfers (2026-11-17; `transferText`): the app's timelines (rows, the ride card, timed
auto-route options) and the large widget's say the transfer's walk and the time to spare:
"Walk 2 min · 4 min early", "Walk 5 min · 0 min early", "Walk 5 min · 2 min short";
"Transfer · 6 min early" without a walk; "~4 min early" before a headway leg. Durations and the
spare follow the times as shown (2026-11-22; `shownMinutes`, `rideMinutes`): both times are cut to
their minute, as `formatTime` drops the seconds, so "6:16pm → 6:31pm" is always "15 min" and
arriving 6:31pm, walking 5, boarding 6:39pm is "3 min early" (they were rounded down from the exact
gap, which gave "14 min" and "2 min early" beside the same times). The tight and missed colors and
the connection logic keep the exact times. The source
badge sits on a leg's "toward" line, else its ride line; the large widget tags only legs not yet
boarded.

Cancelled connections (2026-12-26): a later leg's vehicle the MBTA marks CANCELLED / SKIPPED reads
like a missed one, with its own word: "Then Orange Line toward Forest Hills at ~7:38am (cancelled
7:32am)" (the app), "Cancelled 7:32am" (the ride card's note, in the transfer), "7:33am Orange Line
cancelled" · "Next: Orange 7:39am · arrive 8:06am" (the push). With no vehicle left, every surface
says "No connection after 7:31am", once, in red.

A ridden vehicle that skips the drop-off (2026-12-26) says "Not stopping at State" ("your stop"
when the stop has no name), red, in place of the headline and countdown on every surface; the
compact island says "Skipped"; no connection line and no arrival. The push: "Not stopping at
State" · "Orange Line skips your stop".

A stuck ride's timeline (the ride card, the large widget, the share page; `stuckRide`,
`timelineSteps`) keeps no time that no longer holds: no arrival; with a skipped drop-off, none at
that stop; held with no connection, none on the leg that can't be boarded or those after it, nor its
ride time; the transfer beside either says "Walk 3 min" or "Transfer", without spare time. The
same holds while still riding toward a connection that is gone (2026-12-27): the ridden vehicle
keeps its times, the arrival is hidden on every surface (the cards', island's and widgets'
"arrive …" too), the share's headline is "No connection after 7:31am" with the rider shown aboard,
and the times return if a connection appears. A leg that can't be boarded has no source badge
("EVERY 6 MIN", "SCHEDULED"), riding or in the transfer; its line name and stops stay.

Vehicle names and headsigns (`lineLabel` + `toward` on full text lines, `vehicleArrow` on tight
ones):

| Surface | Vehicle | Headsign (first leg) |
|---|---|---|
| Notifications (reminders, ride alerts) | "Orange Line" | "toward Malden" |
| Leave, walk and ride cards (Lock Screen, expanded island; 2026-10-29 the widget's layout, the ride card 2026-10-31) | "Orange Line" | "toward Malden" ("→" where it doesn't fit) |
| Ride bar (`enRouteStatus`: "Tracking Orange Line 6:16pm toward Malden", 2026-11-21; "Orange" before), the app's expanded row | "Orange Line" | "toward Malden" while tracking (none in the bar's boarding question: "Did you get on the 6:16pm Orange Line?") |
| App card leg strip | "Orange" | none (the expanded row has it) |
| Widget Home Screen (small, medium; 2026-10-29; large 2026-11-13) | "Orange Line" | "toward Forest Hills" ("→" where it doesn't fit) |
| Large widget's timeline (2026-11-13) | the app's timeline: "Bus 132 · 6 stops · 17 min" | "toward Malden" under each upcoming ride (none on done or ridden legs; dropped first when it doesn't fit), with the leg's SCHEDULED / LIVE / EVERY 6 MIN tag beside it (2026-11-17; on the ride line once the toward line is dropped) |
| Connection lines ("then ● Bus 132 at 6:38pm"), Dynamic Island | "Orange" | none |
| Riding: ride card, expanded island, the widget's sizes (2026-11-06) | "Orange Line" | the drop-off instead: "to Malden Center" ("to 🚩 Malden Center" at a flag stop) |
| Riding: the app's timeline, the ridden leg (2026-11-06) | "Orange Line" | none (the leg's last row names the drop-off) |
| Route map: vehicle badges (2026-11-07) | "OL", "132" (the island's compact label); a Green branch's letter "B", a bus `also` route's "117" (2026-11-12) | none |
| Route map: stop labels and the caption (a tapped stop's label on the main map, 2026-11-13) | the stop's name ("Oak Grove", "Main St @ South St") | none |
| Route map: the follow button and its question (2026-11-19) | "Follow Bus 132" / "Follow the Orange Line" (`rideFollow`: the bus's tight form, rail's line) | none |
| Route map: pin labels (2026-11-09) | the place's name to its first comma ("243 Condor St", "Current location") | none |

Commuter rail (2026-11-01) follows the same two forms: "Haverhill Line" on text lines,
"CR Haverhill" where tight, "CR" as the compact island badge, 🚆. Its assigned track goes before
the headsign so a cut line keeps it: "Haverhill Line · Track 5 toward Haverhill" ("→ Haverhill"
on the cards and widget); the bar while tracking has none (2026-11-21: "Tracking Haverhill Line
7:44am toward Haverhill"). The train number ("Train 2317 · Track 5") is in the expanded row only;
a flag stop reads "Malden Center · Flag stop" there and "Haverhill Line · Flag stop" on the ride
card. See "Commuter rail".

Later legs keep their headsign in the expanded row only; no headsign: the vehicle alone ("Bus
132"). Red, Blue and Green follow Orange ("Green Line B" / "Green B"). The Dynamic Island's
compact badge stays the route's short label ("132", "OL"). Widget times carry no weekday
("Leave 5:57am", "arrive 12:08am" late at night; 2026-10-29: "Thu" overflowed the medium rows);
the app's keep it.

Reminder notifications: the heads-ups (60, 10 and 5 min) come before the leave-by, so their body is
the vehicle and the arrival, "Bus 132 toward Malden · arrive ~8:25am" (moved: "Bus 132 toward
Malden · leave by 7:36am (was 7:39am)"); "Leave now", sent at the leave-by, names the departure,
"Bus 132 toward Malden at 7:48am".

## Data sources and fallback

Each leg time shown carries a source badge:

| Badge | Meaning |
|---|---|
| live | From `/predictions` |
| scheduled | From `/schedules`; no prediction exists for that trip yet |

- **Per leg**: merge predictions and schedules per vehicle `trip` id; the prediction wins
  when present. A leg's badge is its board stop's source (the time the rider must catch). In a
  timeline the badge sits on the leg's "toward" line, else its ride line (2026-11-17).
  Bus predictions exist only for trips in progress or about to start, so with 30-60 min
  headways later buses are usually scheduled. Observed Orange prediction horizon: ~65 min
  (late evening sample).
- **Subway: predictions first** (`predictionsFirst`, `tripVehicles`). The MBTA's Real-Time
  Display Guidelines take subway countdowns from predictions (headways, not scheduled times,
  when there are none). A running train the MBTA can't match to its scheduled trip is predicted
  under another trip id with `schedule_relationship: "ADDED"`, and its scheduled trip gets no
  prediction (see MBTA API usage), so merging by trip id showed the same train twice. On a leg
  whose routes are all subway (`isSubwayRoute`: Red, Orange, Blue, Mattapan, Green-B/C/D/E),
  scheduled vehicles from now (or the earliest live time) to the latest live time are dropped;
  schedules fill in before and after. Buses are unchanged (scheduled times are the guidelines'
  fallback there). The app (rows, previous rides, the ride card) and the server's stop alerts
  use the same rule.
- **Subway headways** (`subwayHeadway`, `tripVehicles`, `legTime`). When a subway leg's
  predictions were fetched but list no vehicle at all (an outage, before the first train), the
  guidelines show headways instead of scheduled times. Its vehicles are tagged with `every`:
  the smallest and largest gap between the scheduled departures at the boarding stop in the next
  60 min ("6", or "8–13"; 0-min gaps from branches at the same minute ignored). The badge reads
  "every 6 min" (scheduled style) in the timeline and, when it's the shown leg, the collapsed row.
  The leg's own times are marked "~", and so is everything computed from them: "Arrive" and
  "arrive ~" when it's the last transit leg, the outlook line, the transfer headline, "Walking ·
  arrive ~", "Tracking …", the ride card's train choices, reminder text, and stop alerts (the
  ride's legs carry `every` to the server, which also tags its own re-plans). The headline and
  "Leave" stay plain, as do predicted times on other legs. Not tagged (SCHEDULED, plain): fewer
  than two departures in the hour (the last trains; the next service day's rows), and legs
  whose predictions weren't fetched (offline). A single predicted train ends it (predictions
  first); a ride leg that becomes predicted drops `every` (`trackLegs`).
- **Next service day**: when today's schedule window reaches the end of the service day
  and today's data yields fewer than `departureCount` rows (late evening, after the last
  vehicle), fetch the next service day's schedules (03:00-12:00) for every leg and fill the
  remaining rows from them. Next-day data is cached separately from today's because GTFS
  trip IDs repeat across days. Times on a different calendar date than now show the weekday
  ("Thu 6:03am").
- **Service-day change** (03:00): the prefetched next day becomes today's at once
  (`rollServiceDay`: the rows drop their next-day mark, so they can be belled), and the app
  refetches whenever the stored schedules are of another service date.

## Leave-by computation

A trip is walk/transfer minutes around one or more transit legs (`tripShape`):
`walkBefore` (before the first transit leg), `transfers[i]` (between transit legs `i` and
`i+1`; a missing transfer leg counts as 0), `walkAfter` (after the last transit leg).
Despite the name, a `walk` leg is any time spent getting to or from the stops (walking, a
ride, etc.); setup labels them "Walk to first stop" and "Walk from last stop" (and a transfer
leg "Transfer", or "Transfer to leg N").

### The leave-by is a whole minute

`tripRows` (and `shareFollow`'s rebuilt row) cut the leave-by to the minute the app shows
(`toMinute`, 2026-11-24): "6:05pm" truncates seconds, so a countdown to 6:05:50 on one surface and
6:05:10 on another read "36 min" and "35 min" beside the same "6:05pm" (2026-11-17). Every
countdown, heads-up, phase switch, saved reminder and move check uses the cut value, so surfaces
that lag by a poll still agree. `firstDep`, `lastChance`, `eta` and the vehicle times stay exact.
With no slack the leave-by can now precede the last chance by up to 59 s: a short amber "Departs in"
window before the red one.

### Timing leg

The transit leg leave-by is based on (`pickTimingLeg`), recomputed whenever schedules are
fetched:

1. A per-trip `timingLeg` override wins.
2. Otherwise the leg with the longest average headway in the loaded schedule window
   (`averageHeadway`; fewer than 2 departures = Infinity, i.e. the leg barely runs).
3. Hysteresis: the previous choice is kept unless the new candidate's headway is at least
   1.5× the previous leg's, so the timing leg doesn't flip between refreshes.

Schedules only (not predictions) feed this, so live data can't make it flicker. For the
example commute the 132 is the timing leg in both directions.

### Chaining (`tripRows`)

For each timing-leg vehicle in departure order (up to `departureCount` rows):

1. **Legs before it**, working backwards: the **latest** vehicle whose arrival is at or
   before the next leg's departure minus the transfer time (minimal waiting).
2. **First leg reachability**: the first vehicle's `last_chance` (below) must be after `now`;
   this is the same for every trip, whichever leg is the timing leg. Otherwise the departure
   is **missed** while `now < first_leg.departure + 5 min`; only the most recent missed
   departure is kept. It leads the list and counts toward `departureCount` (1 missed + 3
   upcoming at 4); with `departureCount` 1 there is no missed row.
3. **Legs after it**, working forwards: the **earliest** vehicle departing at or after the
   previous leg's arrival plus the transfer time.
4. If any leg has no feasible vehicle, the departure is skipped (e.g. the first bus of the
   day, which leaves before the first train arrives).

```
last_chance = first_leg.departure - walkBefore      (arrive at the stop as it leaves)
leave_by    = last_chance - stop_slack
eta         = last_leg.arrival + walkAfter
```

Stop slack (`stopSlackMinutes`, default 1) applies to the first leg of every trip, whichever
leg is the timing leg, so every trip gets the same green/amber/red sequence. With 0 slack,
`leave_by == last_chance` and there is no red phase.

Example (office → home, 17:00, walk 10, transfer 5): for the 17:40 bus, the latest train
arriving at Oak Grove by 17:35 is the 17:16 from State, so `leave_by = 17:05`
(17:16 - 10 walk - 1 slack).

### Trip ids (2026-11-10)

Each trip has a random, stable `id` (`trips[].id`). Everything kept per trip is keyed by it:
the en-route state, the bell's reminders (`<id>/<row key>`), the cache and timing leg, the
manual pick and the last trip used, the ride and leave cards, the server's auto-bells and bells
(`tripRef`), the widget's request and state, and the boarding session. Until then these were
keyed by the trip's position, with its name checked to tell a changed trip (a rename dropped its
state). References to a trip id are named `tripRef` (`tripId` is the MBTA's trip).

The first load of a config without ids gives its trips ids and starts clean: the en-route
state, reminders, manual pick, last trip, ride and leave card records and the auto-bell copy
are cleared, and the server's reminders and stop alerts they named are deleted (with the ride
card in the iOS app). A ride or bell under way at that moment is lost; the auto-bells are sent
again by id. Builds and stored widget requests from before keep working only once the app
rewrites them (the widget's request: at the next open).

**Setup saves keep tracking (2026-11-11).** A save in setup (a trip saved, deleted, moved or
imported, or Undo) used to clear every trip's en-route state, which ended a ride and left its
stop alerts and reminders on the server. Now each trip id with state is looked at
(`setupSavePlan`, `core.js`), comparing its transit legs (`legsKey`: route, `also`, direction,
board and alight stops; names, walks, transfers, windows and labels don't count):
- Still saved with the same legs: kept (a rename, other walks, the window, auto-bell, a new
  position). When the trip changed, the server's copies get it: `PUT /rides/:id` and
  `PUT /reminders/:id { trip, tripName }` (the new name in Pending notifications; walks and
  transfers time the stop alerts and leave alerts). A changed timing leg applies at once.
- Started (a ride, "Leaving now", "At the stop") and deleted or with other legs: the ride goes
  on as the one-off, a copy of the trip as it was (old name). Deleted, it keeps the trip's id
  (setup's Undo brings the saved trip back and the one-off is absorbed into it); with other legs
  the saved trip keeps the id and the one-off gets a new one, its state moved to it. Only one
  can: a ride before a started trip, then the trip shown, then the latest; an untracked one-off
  is replaced.
- Anything else (a bell, cached data) of a trip deleted or with other legs is dropped as with
  bell off: its reminders deleted on the server and their leave cards ended
  (`dropTripState`).

The manual pick and the last trip used stay while their trip exists; the trip shown stays when
it has en-route state.

### Trip selection (`pickTrip`)

1. A manual switch (`{ id, setAt }` in `localStorage`, the trip's id) holds until the next time any
   trip's window starts after it was set (forever if no trip has a window).
   Window starts are Boston wall-clock times (`nextWindowStart`), so DST changes don't move them:
   in the repeated fall hour the first occurrence after the pick counts, and a start in the skipped
   spring hour counts as 3:00 (as the window itself is read), not 3:30.
2. Otherwise a location match (`pickByLocation`): among trips with `near: true` and stored
   first-stop coordinates, the nearest first stop within 1 km of the phone that is at least 2×
   closer than any such trip with a different first stop (shared first stop: list order).
3. Otherwise the first trip whose `window` contains now (`to < from` crosses midnight;
   `from == to` is the whole day; overlapping windows: first in the list wins).
4. Otherwise the last trip used (its id; so a location pick sticks after walking away).

A one-off trip (below) comes before all of these while it exists, unless another trip was
picked by hand after it was made (`shownTrip`; the iOS widget uses it without step 2).

### One-off trip ("Plan a trip…" → "See departures")

- "Plan a trip…" (named "Go somewhere else…" until 2026-10-28) is the trip picker's last item,
  after the trips and a separator (2026-11-12; a button under the trip buttons from 2026-10-12,
  before that at the end of the list); choosing it leaves the shown trip selected. It opens the planner (see Setup view); a timed option's "See departures" makes a one-off trip (`t-minus:one-off`,
  `{ trip, at }`), labeled from the route list like a saved trip but never written into the saved
  config. It gets its own trip id (a new one for each plan) and is shown after the saved trips
  (`withOneOff`); it works like any trip: rows, tracking, reminders, stop alerts.
- The trip picker names it "Oak Grove → State (one-off)". While it is shown, a banner under the
  header (a bordered card, 2026-10-13, chosen from three mockups: the old plain line and the
  "Leaving now" bar below it didn't line up), reads "One-off trip: not saved" with Save and "✕" (Remove).
- Save: it becomes the last saved trip at once (same name, no time window; same trip id, so its
  state carries over), toast "Trip saved". ✕ (Remove): its reminders, en-route state and stop
  alerts are dropped, toast with Undo (restores them). A new plan replaces it (asking first if it
  is under way: "One trip at a time"). It is removed by itself when its ride is over (Done on the
  ride card, or the ride ending; while another trip is shown, 30 min later, or once it is shown
  again).
- A setup save also makes one: a started trip deleted or given other legs goes on as a one-off
  (see "Trip ids").
- Saving a trip with the same legs as another saved trip goes through with a note: "Trip saved ·
  same legs as 'Oak Grove → State'" (Save on the banner, or the planner's "Save trip" from the
  main screen), "Same legs as 'Oak Grove → State'" under setup's trip list.

Location is requested only when some trip has `near` (choosing "When I'm near its first
stop" in the trip screen triggers the permission prompt): `getCurrentPosition` (low accuracy,
fix up to 5 min old, 10 s timeout) on launch and on return to the foreground, not while the
app stays open. The fallback trip shows first and the app switches when the fix arrives; it
never switches away from a trip with an active "Leaving now" / "At the stop". Denied or
unavailable: fallback, and the status line adds "Location off".

### Previous and more rides

- "Show previous rides ▾" (top of the list, when there are any): one row per first-leg vehicle
  that left in the last 15 min (`previousRides`, `PREVIOUS_MINUTES`), oldest first, drawn like
  upcoming rows (gray): "Missed · left 3 min ago 5:41pm" (the missed row's headline; the vehicle
  is in the leg strip), the first leg's badge and "arrive 6:43pm ▾", with a 22px gap after the
  last one. Expanded: the timeline from boarding (no Leave or walk to the stop)
  and [I got on] in the footer. Each has the earliest connections after it; a vehicle with no
  connection is left out. For a frequent first
  leg (Orange every ~5 min before the 132), the train actually taken is often not the row's.
  While open, the missed row is hidden once its first vehicle has left (it's listed here then);
  a missed ride still to leave ("Departs in 6 min") stays. Once its first vehicle has
  left, the expanded missed row also has "I got on" in its footer (the same ride as here).
- "I got on" starts tracking that ride as boarded at its departure (`{ kind: 'track', ride:
  { legs, boardedAt } }`; the card may open past the first leg), with "Tracking started · Undo".
- "Show more rides ▾" (bottom): 4 more rows per tap (`departureCount` + 4n), hidden when no
  more rows are in the fetched schedules. Once any are added, "Show fewer rides ▴" sits beside it
  (alone when no more can be added): it removes all the extras, scrolls to the top and focuses
  "Show more rides". Both reset when the shown trip changes or the app
  reopens. Neither makes requests (the per-leg vehicles already polled).

### Countdown states

| State | Condition | Display |
|---|---|---|
| Green | `now < leave_by - 3 min` | "Leave in 12 min", leave-by time on the right |
| Amber | `leave_by - 3 min <= now < leave_by` | "Leave in 2 min" (the color carries the urgency) |
| Hurry | `leave_by <= now < last_chance` | Amber "Departs in 5 min" (to the first departure), first-leg departure on the right (2026-10-27: the leave-by, then the departure, on every surface; CLAUDE.md "UI rules"). Red "Hurry · 5 min" (state `red`) until 2026-11-08 |
| Missed | `last_chance <= now < first_leg.departure + 5 min` | Red "Departs in 2 min" at full size (can no longer be reached at your pace, still to leave; `.departs`, 2026-10-21, like the leave card; screen readers hear the same; amber until 2026-11-08), then gray and smaller "Missed · left 3 min ago"; first-leg departure on the right |
| Hidden | `now >= first_leg.departure + 5 min` | Row removed |

Only the target row is green (2026-11-04, the same in every mode): the ride the app answers with,
the first row still to catch (green, amber, hurry or en route; `targetRow`), or the belled one.
Later rows in the green state are neutral (no state bar, the text color). Amber (amber,
hurry) and red (missed, still to leave) show on any row at their thresholds, the belled row
included (its outline stays green).

A missed row's collapsed line shows the first leg (the one missed) instead of the timing leg.
Live predictions disappear once a vehicle leaves its stop, so the last live times seen while
the app is open are kept per trip (`rememberLive`/`withRemembered`, dropped 30 min after
departure) and saved across reloads (`t-minus:last-live`, `storeLive`/`loadLive`, 2026-10-13),
keyed by the trip's transit legs (routes, stop, drop-off) so a reordered or edited trip never
gets another's; a reload keeps a late bus's missed row on its live time. An ADDED train
(no schedule) that has left is added back from that memory, live, so its scheduled twin stays
out.

A cancelled belled ride (2026-12-26) stays in the list as a muted row, "Cancelled · 7:12am" with
its leg strip (no badge, bell or "I got on"; not a button), until 5 min after its departure
(`cancelledRowShown`). It sits outside the rows that are targeted, counted or keep the screen on.
A cancelled ride that wasn't belled drops out as before.

A rider who didn't see that row gets a notice instead (2026-12-27), "Your 7:12am bus was
cancelled" ("train" for a train), muted, above the list, with a ✕ to dismiss it: from 5 until 30
min after the departure (`cancelledNoticeShown`), never with the row. None once the row was drawn
on a visible page (also before the departure), or after ✕: both set the entry's `seen`, kept when
the same cancellation is recorded again. After 30 min there is just the list.

### En route ("Leaving now" / "At the stop")

For leaving earlier or later than leave-by. A bar under the header always offers
[Leaving now] [At the stop]; while active it reads "Walking · at the stop ~9:25am"
[At the stop] [Cancel] or "At the stop since 9:23am" [Cancel]. "Walking" stays past the
estimate: "since" only once arrival is recorded, by the tap, the geofence or GPS (2026-11-10;
"At the stop since ~9:24am" beside [At the stop] claimed an arrival from an estimate).

- At-stop time: tap + `walkBefore` ("Leaving now"), or the tap ("At the stop"; replaces the
  estimate when tapped while walking), or the arrival from GPS while walking in the iOS app
  ("Boarding from location", `gpsArrival`).
- Today's rows: a ride is reachable if its first vehicle departs at or after the at-stop time
  (no stop slack). Reachable rows read "Departs in 6 min" (to the first leg's departure,
  shown on the right; the vehicle is in the leg strip; 2026-11-04, was "Bus 132 in 6 min"); the
  first is highlighted green (the target, `targetRow`, as in the normal list), later ones neutral. No leave-by. Unreachable rides follow the
  missed rules (one gray row, missed immediately if the at-stop time is after it leaves).
  Next-day rows are not shown (the list may be shorter than `departureCount`).
- The highlighted ride is the target, re-taken every tick while it's reachable
  (`advanceEnRoute`). Before boarding the mode ends 30 min after the first tap, or on Cancel.
- **The bell (2026-10-22; tracking folded into it):** one button in expanded rows (except
  next-day rows and rides already gone), "🔔 Track", filled green "🔔 Tracking" when on
  (`aria-pressed`; tap again: off, no confirm). On, it pins that departure as the target
  (`pinTarget`, `bell: true`) and sets its reminders (see Notifications) where they work
  (`canNotify`: the server, push, permission not refused; else "Notifications are off: tracking
  in the app only." under the button, plus "Add to Home Screen to get them." without push). One
  bell at a time across all trips: a new one ends the other trip's (its pin, reminder, card and
  share), asking first if that trip is under way ("One trip at a time").
  The pin is never re-taken and has no 30-min cap. From the normal list it starts
  `kind: 'track'`: rows keep their leave-by countdowns, the pinned row has a green outline (and,
  collapsed, a small bell when a reminder is set), and the bar reads "Tracking Bus 132 7:40am toward
  Malden" [Leaving now] [At the stop] [Cancel] (both keep the pin; Cancel turns the bell off, with
  "Tracking cancelled · Undo"). In every mode the pinned row is the highlighted target instead of
  the first reachable one (in the normal list too, 2026-11-04; amber/red stay amber/red under the outline). Bell off drops only the pin (`unpinTarget`): plain tracking ends;
  "Leaving now" / "At the stop" stays and the highlight goes back to the first reachable ride.
- **Boarding question:** a pinned departure boards on its own only after "Leaving now" / "At the
  stop" with an at-stop time on or before it. Otherwise, at its departure (live, else scheduled)
  the state gets `asking: { dep }` and the bar reads "Did you get on the 7:40am Bus 132?" [Yes]
  [Missed it] (the departed row keeps its outline). Yes boards it from the departure
  (`answerBoarding`; stop alerts already passed are skipped); "Missed it" drops the pin (plain
  tracking ends). Unanswered, it closes `ASK_MINUTES` (30) after the departure
  (`enRouteActive`). The push at the departure asks the same (see Notifications). Saved pins
  from before the bell are dropped at load (`migrateEnRoute`).
- In the iOS app, location can tell the stop, the vehicle boarded, a missed one and getting off
  (see "Boarding from location" under "iOS app").
- **Cancelled connections (2026-12-26):** a prediction that is explicitly `CANCELLED` or `SKIPPED`
  (`mergeTrips` keeps it as `{ cancelled: true }`, with `whole: true` for `CANCELLED`; a prediction
  that merely disappears means nothing; a live time for the same trip at the same station wins over
  the record, in either order, e.g. skipped on one platform and predicted on another) flags a later
  leg not yet boarded (`trackLegs`: leg `cancelled`; up to `CANCEL_LATE_MIN` = 2 after its
  departure for the boarding stop). A `CANCELLED` drop-off (the whole trip) flags it at any later
  time while the boarding was only assumed (the app was closed past the departure), unless a look
  with current, live data already saw the rider past that leg (leg `rode: true`, `planRide`,
  2026-12-27): a rider seen on the final walk isn't taken back by a late record. A boarding the
  rider is known to have made (left and picked, or got off) is never cancelled or skipped by
  `CANCELLED`. The flag stays until a live prediction returns. The connection is then re-planned like a missed one, the rider's own pick
  included (`transferOutlook`), and the ride keeps a note (`cancelled: { [leg]: { dep, label,
  trips } }`); a later leg cancelled too is re-planned at once, and announced when it is next. A
  cancelled vehicle isn't offered again from the schedule (`withoutCancelled`); if it comes back
  live and 2+ min sooner it is taken again (`EARLIER_MIN`), unless the rider picked another. Each
  restored vehicle leaves the note's `trips` on its own; the note's time goes when the latest one
  is back, or when the ride switches to a vehicle leaving no later than the cancelled one.
  With nothing left, cancelled or missed, the ride holds in the transfer until its old ETA
  ("No connection after 7:31am" as the headline), then is over, without "Arrived".
  A look up to 60 min after the old ETA (`REPLAN_AFTER_MIN`) still re-plans it (the limit: trip
  ids repeat every day).
  `planRide` is the one place that folds this, for the app, the server, the widget, shares and
  the native engine.
- **Boarding is assumed after a re-plan (2026-12-27)**, whether the connection was cancelled,
  missed or found after "No connection": once the first vehicle the rider could catch has left,
  they are on it, on every surface, and stay on it ("On a different train?" corrects it). If that
  vehicle is cancelled too, the ride is re-planned again.
  - A re-plan searches from when the connection was needed (previous arrival + transfer), not
    from now, so a look long afterwards finds the vehicle the rider took, not the next one. It
    also re-plans from the new phase when the replacement has already left (`planRide`).
  - `ride.since: { leg, at }` is when the rider was last seen waiting for that leg: written by a
    look with current data while there's no connection or the leg's vehicle hasn't left
    (`applyOutlook`), and by "Missed it" and a pick of a vehicle that hasn't left (`missLeg`,
    `switchLeg`). A search never starts before it, so a train first listed after it left, or one
    that left while the rider was seen on the platform, is never assumed. Looks under 2 min apart
    count as continuous and search from now. Old data (the app's after a reload, the native
    engine's) writes neither `since` nor `rode`. For the same leg it never moves back (a look
    rounds it down to the minute, which would put it before a "Missed it" tap).
  - Cancelled trips stay in `cancelled[leg].trips` after boarding (the words go, the ids stay).
  - Reopened after the stored arrival, the ride may be over or re-planned to a later train: not
    known before the server's answer and the first data or error (`rideUnsure`). Until then there is
    no bar and no card, and its Live Activity isn't ended; then its card shows, or it is over.
  - A followed ride's record on the server carries all this. The app asks for it
    (`GET /rides/:id`) at launch and on return after 60 s or more, before re-planning or ending
    the ride itself, waiting at most 3 s (`catchUp`; the card stays on screen, and nothing is
    posted over the record meanwhile); no answer: it plans by itself. The record is taken only if
    the app's ride didn't change while it was asked. Each trip is asked about on its own (another
    trip picked meanwhile is asked at once), and a return to the app while a question from before
    is still out asks again after it. A change the server hasn't heard of yet (another vehicle,
    `picked`, or "Got off", `off`: `syncLegs`) is sent with a `PUT`, and until it has landed the
    record isn't asked or named (`rideTold`), so the app, the widget and a share keep the
    change; the native engine's changes made with the page closed are sent the same way, and its
    widget request names the record again only once the app has opened. The widget and share pages
    use the record by `rideId` (see "Widget" and "Share my ride"). The schedules asked for reach
    back to the boarding, at most 3 h (`rideBackMinutes`; same number of requests).
  - Limits: without notifications or a Live Activity the server has no record, so a surface that
    looks only now and then depends on what the MBTA still lists (with both the cancelled record
    and the prediction gone, the schedule can offer the cancelled train again, and an unscheduled
    replacement disappears); such a look doesn't know when a replacement was first listed. A
    stop-level `SKIPPED` record is ignored from 2 min after the departure, so an unfollowed,
    closed ride returns to the planned train then. For an unfollowed ride with no `rode` mark, a
    `CANCELLED` record that arrives after the ride ended moves it to the next train. A departed
    vehicle is judged by its scheduled times. "On a different train?" lists only recent
    departures, so a much later correction isn't offered.
- Boarding is assumed when the target's first vehicle departs (live or scheduled time) while
  it was reachable: its legs (trip id + times) become the ride, and a trip card replaces the
  list and the bar:
  - Headline by phase (`ridePhase`, `rideHeadline`): "Bus 132 · 9 stops · 4 min" (stops left once
    the vehicle's stop list is loaded, else "Bus 132 · 4 min"; minutes count down to the leg's
    live drop-off arrival, which the timeline shows); with only the drop-off left, "Next stop:
    get off", or "Get off here" while stopped there (`getOffText`); in the transfer (before
    leg i departs), a departure row's headline: "Orange in 9 min" with "7:31am" on the right
    (amber, with the card's edge, when the connection below is tight; red when it's missed or
    none, 2026-11-08, the outlook line too); "Walking · arrive 7:56am" (after the last arrival), "Arrived
    ~7:56am" (5 min, with Done), then back to the list.
  - The timeline (no first walk) with the current step bold; it ends with the arrival time
    (no separate "arrive" line under the headline).
  - Riding: on the ridden leg's bar, between its line and its drop-off row (`rideStopRows`):
    the vehicle, as a dot in the route's color, on an "At Downtown Crossing" row while stopped
    at a stop (which isn't listed), else just above the next stop (none while stopped at the
    drop-off). Until it leaves the boarding stop (approaching or stopped there), the dot is on the
    boarding stop's own row instead, and the bar has no vehicle row. Then the stops left with predicted times, small dots on the bar: all of them up
    to 5 (counting the drop-off), else the next 2, "… N more" (at least 2), and the stop before the drop-off
    (the cue to get ready; `shownStops`). The drop-off is the leg's own bold row. Tapping "… N
    more" lists every stop ("Show fewer" collapses) for the rest of that leg. From
    `/predictions?filter[trip]=<id>&include=stop,vehicle` (`rideStops`; only remaining stops
    are returned; the drop-off matches the leg's `alight` or a child platform of it; the list
    starts after the boarding stop, the leg's `stop` or a child platform of it, which stays
    predicted while the vehicle pulls in: 2026-11-10, a ride started then listed Airport twice).
    The headline's count, the Live Activity and the stop alerts use the same list. Fetched on
    every poll while riding, and right away when a ride starts; while they still show the vehicle
    at the boarding stop, refetched alone every 15 s for up to 3 min after boarding that leg
    (`legBoardedAt`: the ride's start, a later leg's departure; `boardingRefetchDue`, 2026-11-18), so the vehicle's row moves onto the bar within
    about 15 s of its leaving; no data (trip id changed, request failed) shows no stops and no vehicle.
  - Leg times refresh every tick by trip id from the per-leg predictions already polled
    (`trackLegs`): live entry, then remembered live times, then the leg's own stored live
    time (the ride is saved with it; also on the server, which has no memory), then schedules,
    then the stored plan: a late bus that has left keeps its live times, LIVE, after a reload. A departed vehicle has no board entry and keeps its stored departure. No extra
    requests.
  - Next connection (riding leg i, or in the transfer before leg i+1): needed = leg i's
    arrival + transfer, margin = leg i+1's departure − needed (`transferOutlook`,
    `outlookText`): "Then Orange Line toward Forest Hills at 7:31am · 4 min to spare" ("at", 2026-11-06), "· tight" (under 2 min, amber;
    also a negative margin: the transfer time is an estimate, and the rider may make it).
    Missed only when it's impossible: leg i+1 leaves before leg i arrives, or before now. That
    re-plans legs i+1… to the earliest feasible chain after `needed` (never an earlier
    vehicle, also when `needed` has passed; see "Boarding is assumed after a re-plan") and reads "Then Orange 7:36am (missed 7:31am)" until that leg is boarded
    (`ride.missed`); no chain: "No connection after 7:26am", plan kept. No extra requests (the
    per-leg vehicles already polled). (Before 2026-10-08 a negative margin counted as missed:
    at Oak Grove with time to spare, the 6:40pm bus was dropped for the 7:06pm.)
    In the transfer the headline already names the vehicle and its time, so the line drops them:
    "Toward Forest Hills · 4 min to spare" / "· tight" / "(missed 7:31am)" (the line, "Orange
    Line", without a headsign); "No connection after …" as is.
  - A working connection still switches to a catchable vehicle leaving 2+ min sooner
    (`EARLIER_MIN`; not one that already left), e.g. the planned train fell behind a delayed
    earlier one: legs i+1… are re-planned from it, silently ("Then Orange 7:31am · 4 min to
    spare", or "· tight"). The 2-min gain keeps jittery predictions from flipping the plan; once
    switched, it only moves later again through the missed-connection path. Not for a vehicle
    the rider picked or was located aboard (the ride is re-sent to the server when this changes,
    `syncLegs`) (`picked`, set by `switchLeg`, cleared by `onVehicle` on any other
    change): a pick is only replaced once it's impossible.
  - The next leg, picked by the rider (`connectionChoices`: up to 4 of its vehicles other than
    the planned one): while riding, "Different connection?" / "Keep this connection" lists
    those leaving from the current leg's arrival; in the transfer, "Different train?" /
    "Different bus?" lists those leaving from now, preceded by the ones that already left, as
    "On a different train?" lists them (`otherVehicles`: after the previous leg's arrival, in
    the last 15 min, up to 4; the rider caught an earlier one than planned, 2026-11-03;
    picking one starts that leg), and "I'm at the stop" (only when one
    leaves before the planned one) takes the first from now. Picking re-plans the later legs (`switchLeg`);
    the new trip ids reach the server's stop alerts (`PUT /rides/:id`), which keep the pick
    the same way.
  - "On a different train?" ("On a different bus?" on a bus or Silver Line leg; riding; open:
    "I'm on this one", apart from the transfer's "Keep this train"): the leg's other
    vehicles that left in the last 15 min (`otherVehicles`, up to 4, earlier or later than the
    assumed one; on a later leg only those leaving after the previous leg's arrival, even under
    the transfer time, as a tight connection is kept; none: no button); picking one moves the leg to it and re-plans the later legs (`switchLeg`).
  - "Missed it" for 2 min after each boarding: on the first leg, back to "At the stop" now; on
    a later leg, that leg's next vehicle (not the missed one) and the earliest connections
    after it (`replanFrom`), or "No later connection." "Cancel trip" ends tracking.
- Cancel (the bar) or "Cancel trip" (the trip card; named apart from the connection choices) ends the mode at once (the list returns) and shows a
  bottom toast "Tracking cancelled · Undo" for 5 s (a tap elsewhere on it dismisses it; a new start
  of tracking removes it); Undo restores the saved state (switching back to its trip if needed). "Done" after arrival has no undo.
- Stored per trip id in `localStorage` (`t-minus:en-route`; kept across setup saves while the
  trip keeps its legs: "Trip ids"). Polls every 60 s while active.

Screen stays on (Screen Wake Lock, `keepAwake`) while the app is open and any upcoming row is
within `wakeMinutes` (default 10, 0 = off) of its leave-by, until its last chance. While a
ride is tracked (`keepAwakeRiding`, 2026-10-19): the whole time on a vehicle and during
transfers, not on the final walk; "Screen on while riding" in setup's Ride settings
(`wakeRiding`, default on) turns it off, independently of `wakeMinutes`. (Before: only the last 2 min before a drop-off
or a transfer departure, which rarely helped, since the screen had usually auto-locked by then
and a locked screen pauses the page.) The app must be on screen when the ride starts. The OS
releases the lock while the page is hidden; it is re-requested on the next render (and on a
tap, for browsers that want a gesture). Nothing happens where the API is missing or refused.
- **The belled or targeted ride cancelled (2026-12-26):** when its first vehicle is explicitly
  CANCELLED or SKIPPED at the boarding stop, or before the departure at the drop-off
  (`firstCancelled`; a ride that merely disappears keeps the 3-poll wait), the bell goes off at the
  first poll showing it and stays off if the ride returns. "Leaving now" / "At the stop" goes on to
  the next catchable ride, with a fresh 30 minutes (`cancelTarget`); plain tracking and an open
  "Did you get on?" end. The app never assumes boarding of it or asks about it: after a reload it
  waits for the first answer before boarding anything, and it keeps the ride
  (`t-minus:cancelled`, `keptCancelled`, 30 min past the departure) so the schedule's copy of the
  trip isn't offered again once the MBTA drops the record.
  **The server is asked first (2026-12-27):** the server remembers a cancelled belled ride by its
  reminder's id until the end of the service day. At launch, on return after 60 s or more, and
  when the shown trip changes, a belled ride past its departure is checked (`catchUp`,
  `GET /reminders/:id`, at most 3 s) before anything boards it or asks about it (the native
  boarding action waits too, and the walk card isn't ended meanwhile). Cancelled: no question,
  never boarded; the muted row or the notice shows. Not cancelled, unknown or unreachable: as
  before. The widget and a share get the same answer by the state's `bellId`.
  A tapped "Yes" / "Missed it" (the push's actions, the card's and the widget's buttons, and the
  bar's) waits for that answer too, then applies to the question as it then stands, also with
  another trip shown when the app came back (the question then comes from the clock until the
  trip's data is in). Cancelled: nothing is boarded, and no "Question closed".
  Known limits: the question remains only when the server is unreachable or didn't know (it was
  down throughout, or lost its database); a bus that merely disappears from the MBTA's data (the
  server's "Ride cancelled" after 3 missing polls) isn't remembered, since it may have run; a
  belled trip that isn't the shown one isn't polled by the app, so only the server notices while
  it isn't shown; a cancellation first seen just after an assumed boarding doesn't undo it
  ("Missed it" is offered for 2 min).
- **The ridden vehicle skips the drop-off (2026-12-26):** an explicit `SKIPPED` record at the
  drop-off of the vehicle being ridden sets the leg's `skipped` (`CANCELLED` doesn't), newly only
  until 2 min (`CANCEL_LATE_MIN`) after the leg's arrival, so a late record doesn't take a finished
  leg back; only a live prediction there clears it. The headline says so, the card turns red, the connection line and
  "Different connection?" go away ("On a different train?" and "Cancel trip" stay), no new route is
  offered. The ride stays "riding" past the old arrival and ends at the old ETA, never "Walking" or
  "Arrived"; getting off (seen from location) moves it on as usual.

### One trip at a time (2026-12-23)

Starting a second trip left the first one's ride on the server, and its stop alerts kept coming.
Now tracking is one trip at a time.

- **Under way** (`tripUnderWay`): riding or transferring, or "Leaving now" / "At the stop" until
  that expires. Not under way: a bell only, its boarding question, the final walk, arrived, done.
  A trip not shown is judged by the clock (`enRouteByClock`: its target's departure boards it or
  opens the question).
- **The question:** starting tracking on another trip while one is under way asks first, before
  anything changes: the bell, "Leaving now", "At the stop", "I got on", Yes to "Did you get on?"
  (the bar, the push action, the card's or widget's answer) and a location-detected start at the
  page. Picking a trip never asks, nor do actions on the trip under way itself. A dialog
  "Replace Home to office?" with where the rider is ("You're riding it now." / "You're on your way
  to the stop." / "You're at the stop.") and what stops ("Its alerts, Live Activity and shared
  link will stop.", only what is running; `replaceTripText`), Replace and Cancel (focused).
  Cancel, Escape and the backdrop change nothing. Replace ends the old trip, then does what was
  tapped; if that no longer applies, the old trip goes on and a toast says why ("That ride has left"
  for the bell, "Question closed" for Yes, "That ride is over" for "I got on", "Your tracked ride
  has left" for "Leaving now" / "At the stop"). A start arriving while it's open closes it (as
  Cancel) and is taken instead. While it's open
  the shown trip doesn't switch and a location-detected start waits. Cancelling one undoes it
  (`boardingUndo`) and deletes a ride the native code posted.
- **Ending a trip** is what Cancel trip does: stop alerts, reminders, Live Activity, leave/walk
  card, share (`ended`). The other trips with only a bell, or a ride walking or arrived, are
  ended without asking when the new tracking starts.
- **"See departures"** for a new one-off asks only if the existing one-off is under way (Cancel
  stays in the planner). A saved trip under way: no question, as making a one-off tracks nothing.
- **Undo:** none after Replace, except "I got on", whose "Tracking started · Undo" also brings the
  replaced trip back (state, reminders, share; its trip shown if it was under way). An older Undo
  toast goes with the new start.
- **Server-set auto-bells** may sit beside a ride under way until the rider acts on one.
- **Leftovers:** a ride or "Leaving now" / "At the stop" on a trip not shown is cleared
  `LEFTOVER_MIN` (30) after its end (`leftoverTrips`; at launch, once a minute, and before a start
  of tracking), with no `DELETE`: the server ends its own. A one-off goes with its ride (its share
  forgotten, not ended).

### Display

- Look (2026-11-26, from the Astryx neutral theme, applied by hand in `app.css`; no Astryx code
  runs in the app): Figtree (400/600/700, Latin, self-hosted in `fonts/`, OFL; precached by
  `sw.js`, served immutable), Astryx's grays (`--bg` #f4f4f4/#121212: lighter than Astryx's #f1f1f1 so green and amber text on the page stay at 4.5:1, `--card` #fff/#1b1b1b,
  `--text` #1b1b1b/#fff, `--muted` #666/#9e9e9e: lighter than Astryx's #474747 in light so gone
  rows still read gray), 10 px controls and 12 px cards. Filled buttons (`--fill`, no border): the
  header's ↻ and ⚙, the en-route bar's. Text buttons (no border or background, 44 px tall): "Show
  map", "Show previous rides", "Show more rides". Badges are filled (`--badge`, lighter than `--fill` in light for contrast; LIVE keeps its green border).
  The rides are one divided list (CSS only, on `#rows`' adjacent `.row`s): touching rows share a
  1 px divider and only the run's ends are rounded; the previous rides are their own card (the
  22 px gap starts a new run). The state is a 3 px bar at the row's left edge (an inset shadow,
  `--bar`; until 2026-11-26 a 6 px left border): green on the target, amber (amber, hurry), red
  (missed, still to leave; the ride card's red), gray (missed, previous); none on later rows or an
  arrived ride card. Chosen from mockups (Astryx components, then plain HTML: dot, color only,
  bar; one list or two), 2026-11-26. No Astryx packages remain in the repo (installed for the
  mockups, removed the same day): the values above are the reference.
- Pinned header (2026-11-15): the header row (trip picker, ↻, ⚙) sticks at the top while
  everything below it (the en-route bar, alerts, the map, the rows) scrolls. It is always sticky:
  turning sticky only once scrolled (tried 2026-11-16 against a header left unpainted after a load)
  made it flicker on the first scroll (2026-11-17).
  The page always opens at the top (`history.scrollRestoration = 'manual'`; setup's "Reload app"
  scrolls up first): a reload from far down setup restored that scroll in the iOS app, and the page
  came up half unpainted, the header missing, until a scroll (2026-11-17). Its padding reaches
  under the status bar (`safe-area-inset-top`, the iOS app's), so nothing scrolls behind the
  clock. No bar or separator: as in iOS 26's scroll edge effect, the header's own page-color
  background covers it down to its bottom edge (its bottom padding keeps content clear of the
  controls; the main header's is 8 px with a 4 px margin, so the en-route bar's -4px top margin
  stays out from under it) and, once the page is scrolled (`html.scrolled`), a 20 px `::after`
  strip below it fades what passes under (a plain gradient; at the top it would cover the first
  card). No `backdrop-filter` or mask: they can leave WebKit regions unpainted, and the app once
  showed a blank top half after launch (2026-11-16). No pseudo-element behind the controls: a `z-index: -1` background
  was painted over them after a reload in the iOS app (2026-11-15). Setup's
  header and the leg picker's top use the same fade. On the main screen `scroll-padding-top` keeps
  focus scrolls below the header; not in setup, where iOS, unable to scroll the picker's sticky
  search below the padding, panned the whole view up for the keyboard (2026-11-15). The
  pull-to-refresh indicator sits above the fade. The map and the en-route bar stay unpinned (the rows would get too little room).
- Per departure: countdown/state with the leave-by time right-aligned ("Leave in 12 min   8:04am";
  a countdown too long for the time to fit beside it steps down 28 → 24 → 20px, `fitHeads`, and
  only then lets the time wrap, as a next-day "Thu 10:26am" at 360 px does),
  then, collapsed, a leg strip (the timeline's gray rail laid out horizontally: short stubs
  for the walks at both ends, evenly spaced colored dots with short labels, "─● Bus 132 ──●
  Orange ─"), then the source badge (LIVE/SCHEDULED, or "every 6 min" for a subway leg with no predictions; of the timing leg; the first leg on missed
  and en-route rows) and "arrive 8:56am" right-aligned under the time; routes and departures
  only when expanded. All times use the compact "8:04am" form (`formatTime`), with the weekday prefixed
  across dates. Tapping a row replaces the summary with a timeline under a divider:
  "Walk 5 min · 1 min early at the stop" (the slack part only when > 0; no first walk on
  en-route rows), each leg's stops and ride, the transfer's walk and time to spare
  (`transferText`, 2026-11-17: "Walk 5 min · 4 min early", "Transfer · 6 min early" without a
  walk, "Walk 5 min · 2 min short" when the gap is shorter than the walk, "~4 min early" before a
  headway leg; minutes from the shown times (2026-11-22; before that rounded down from the exact gap):
  the gap is the next departure − the previous arrival, the walk the trip's transfer minutes; until 2026-11-17 "9 min to transfer", the gap alone), and
  "Walk 10 min" (`timelineSteps`), then an "Arrive 8:56am" line (a gray node). No Leave node
  (2026-11-17: the row's header has the leave-by; until then a "Leave 8:04am" line came first);
  tap again to collapse. Layout
  (`renderTimeline`, shared with the ride card): each stop once and Arrive as nodes on
  the rail with their times in one right-aligned column; each stop a hollow node ("Wyoming Ave @ Fellsway E 7:08am"); each ride as a bar in its route's
  color from its first node to its last (drawn in pieces, so it ends at the node even when a
  name wraps), with "Orange Line · 13 stops · 15 min" between the two stops (`rideLine`; `lineLabel`: the
  vehicle's label, `vehicleLabel` for legs on several routes, plus "Line" for subway lines,
  "Green Line B") and "toward Forest Hills SCHEDULED" below it (`toward`: the trip's headsign, from
  `include=trip`; left out without one, and on the leg being ridden). The source badge sits on
  the toward line (2026-11-17; before, after the minutes on the ride line), on the ride line
  only for a leg without one, so every leg's lines have the same shape. The stop count ("1 stop"; stops after boarding, the
  drop-off included) comes from the leg's trip stop list, `/schedules?filter[trip]=…&filter[date]=…`
  (`tripStopsQuery`), counted from the board stop to the drop-off with child platforms matched to
  their stations (`tripStopCount`). It is fetched only when a row is expanded, one request per leg,
  kept in memory per trip and service date (a failure retries after a minute, while expanded);
  until it lands, or without it, the line shows minutes only. A leg whose trip isn't in its
  schedules (an ADDED or prediction-only train) counts on the scheduled trip closest in time that
  serves both stops (`stopCountTrip`; none: minutes only). Auto-route options get theirs from the
  plan (legs' `stops`). Walks and transfers on a dotted gray rail with a walking figure
  (walks over 0 min, every transfer) and short text ("Walk 5 min · 4 min early"). Stop names come
  from the `include=stop` records the schedule and prediction responses already carry
  (`stopNames`, `fields[stop]=name,parent_station`; a parent station takes its platform's
  name; no extra requests); until known they show "—". Long names are cut with "…"; tapping a
  stop shows it in full (kept across re-renders) without collapsing the row. On the ride
  card, what's done is dimmed (muted text; faded nodes, bars and walking figures) and the current step is bold (riding: the ride and its
  drop-off; transfer: the transfer and the next boarding stop; walking: the last walk and
  Arrive). The ride card shows Arrive but no Leave.
  A muted ▾ at the bottom-right of a collapsed row
  (after the arrival) hints at this; expanded rows show ▴ in the same corner, on the "Track
  this trip" line. The expanded row is remembered
  by the timing vehicle's trip id while the page is open. One at a time (2026-11-09): expanding a
  row collapses the other (tapping the open one collapses it), and the page scrolls so the tapped
  row stays where it was on screen (`keepInPlace`) when the collapsed one was above it. The
  planner's option cards work the same way.
- Pressed feedback: buttons darken and shrink to 97% while pressed; rows only darken (an
  inset overlay, `--press`). iOS's gray tap highlight is off.
- Status line (per trip; at the bottom, centered just above the version since 2026-10-12, errors
  included): "Loading…" until that trip's first fetch completes ("Still
  loading… (MBTA is slow)" after 5 s; the list stays empty, "No upcoming departures found."
  only after a completed fetch), then "Updated 8:04pm" ("Updated 8:04pm (25 min ago)" in
  amber once older than two poll intervals, e.g. back in the app before the refresh lands;
  rows unchanged), or "Stale (…) · last updated …" /
  "Error: …" from that trip's own last fetch, followed by an underlined "Retry" (hidden while a
  fetch runs). After a failure the next attempt is automatic in 10 s, 20 s, 40 s, … up to the
  normal poll interval (`retryDelayMs`). A 429 shows "Rate limited · retry in 40 s" instead,
  counting down to the next whole minute + 1 s (`rateLimitDelayMs`; the keyless limit resets
  on whole minutes, and `x-ratelimit-reset` isn't exposed to the page), then retries. The ↻ icon spins during every fetch (polls
  included), stopping at the end of a full turn (0.8 s); with reduced motion it dims instead.
  Map note (2026-12-10): ↻, a pull and Retry also poll the main map's `/vehicles` (one per leg, in
  parallel with the data; `pollMainVehicles({ force })`). The poll is skipped when the map is hidden,
  the sheet or setup is open, the view is zoomed out with no ride of yours, or the last good poll is
  under 5 s old (`VEHICLE_REFRESH_MIN_MS`, the proxy's cache; a failed poll isn't cached, so it is
  never skipped while the note shows), and it restarts the 10 s timer. ↻ and the pull's "Refreshing…"
  wait for it. Background refreshes don't poll vehicles. A failed leg in any main-map poll, regular
  or forced, adds an amber note after the time: "Updated 8:04pm · Map: vehicles unavailable", or
  "Map: rate limited" if any leg got a 429 (`vehicleNote`), with Retry (= ↻). The map keeps the failed
  leg's last positions. The note clears on the next poll where every leg answers, and when polling
  stops (map hidden, trip switched, setup open, zoomed out with no ride); it hides behind a rows'
  error and returns once they recover. It isn't the rows' error: no backoff, `lastError` untouched.
  The sheet's polls don't set or clear it; closing the sheet polls the main map at once.
- Pull-to-refresh (the Home Screen app has no browser pull): a downward drag that starts with
  the main list scrolled to the top moves the list down at half the finger's speed (`pullOffset`,
  up to 110 px), revealing a thin ↓ arrow and "Pull down to refresh"; past 64 px the arrow turns
  to ↑ (150 ms rotation, instant with reduced motion) and reads "Release to refresh". Released
  there, it runs the same forced refresh as ↻ and holds a 48 px gap with a spinning ring and
  "Refreshing…" until the header ↻ stops (`whenIdle`; a pull during a refresh joins it; the map's
  vehicles are polled too, 2026-12-10).
  Updates (2026-10-31): the release also fetches the page (`pageIsNewer`, as the update check);
  a newer version reads "Updating…" and reloads the app (`location.reload()`; trips, the bell and
  rides are stored, only view state resets), else the data refresh is all (also when the check
  fails). With the update banner already showing: "Pull down to update" / "Release to update" /
  "Updating…", reloading without the check. ↻ stays a data refresh. The move, end and cancel
  listeners go on the touched element, not `document`: the once-a-second redraw can replace it
  mid-pull, and a removed element's touch events don't bubble (seen 2026-10-31 as a frozen pull in
  the specs). Upward
  or sideways drags, drags that start scrolled down, and setup are left as ordinary scrolling.
  `overscroll-behavior-y: none` on `html` turns off iOS's rubber-band bounce everywhere, so the
  two don't move at once.
- Route labels are short: rail by line ("Orange", "Green B", "Mattapan"), Silver Line as
  "Silver SL1", other buses as "Bus 132" / "Bus CT3". The dot is the route's MBTA color
  (yellow for buses, gray for the Silver Line). Setup uses the same labels and dots in the
  trip list, leg summaries, and route picker; the timing dropdown keeps full names.
  The route picker follows each label with the route's ends: a bus's long name, or a rail line's
  `direction_destinations` ("Forest Hills - Oak Grove"); search matches the ends too.
- Trip picker (2026-11-12, mockups accepted): a native select for any number of trips (until
  then two buttons for two trips, a dropdown for three or more, hidden with one), card style with
  a line chevron like the header icons (`appearance: none`; the browsers' arrows differ). Its
  items: the trips, a separator (`<hr>` in the select: Chromium 119+, Safari 17+; skipped
  elsewhere), "Plan a trip…". The header: the picker, ↻ and the setup gear; the map button
  (2026-11-07) went with the main screen's map (Route map). A custom popover menu is in TODO.md.
  Markers (2026-11-12, mockups accepted; `tripMarker`): a trip's name starts with "🔔 " while
  belled (also after "Leaving now" / "At the stop", and for the server's auto-bells), and with
  the ridden leg's mode emoji while its ride is under way (the compact island's `modeEmoji`: 🚌
  🚇 🚊 🚆; ⛴ for a ferry; 🔔 otherwise): the leg just left during a transfer, the last leg on
  the final walk, until the ride is done. A start without the bell has none. The closed picker
  shows it too (the selected option's text); the picker is rebuilt when a marker changes.
- Alerts above the list: only alerts active now whose `informed_entity` matches a
  configured route **and** (stop, or no stop given), with service-impacting effects
  (e.g. `DELAY`, `DETOUR`, `SUSPENSION`, `SHUTTLE`, `STOP_CLOSURE`, `STATION_CLOSURE`,
  `CANCELLATION`, `SERVICE_CHANGE`). Excludes `STATION_ISSUE`, `ELEVATOR_CLOSURE`,
  `ESCALATOR_CLOSURE`, and future-dated alerts. Stop matching matters: route-level
  queries return line-wide Orange alerts (e.g. Jackson Square platform work).
- Timestamp of last successful fetch; stale indicator if fetch fails.

### Accessibility (VoiceOver and keyboard)

- **Rows:** each row's head (with the collapsed summary) is a `<button class="row-toggle"
  aria-expanded>`, named by `rowAriaLabel` ("Leave in 5 min, 7:04am, Bus 132, Orange, scheduled, arrive 7:50am": the
  collapsed row's visible text in order, which axe 4.14's label-content-name-mismatch requires, with
  spaces between the spans so their words don't run together; plus
  ", reminder set"). A tap anywhere on the row still toggles it (the button's click bubbles to
  the row). Track, Notify, and the ride card's controls are buttons of their own. Setup's leg
  buttons likewise: "Change leg 1, Bus 132 toward Malden · Main St → Oak Grove" (the › hidden).
- **Focus across the redraw:** the rows are rebuilt every second, so focusable controls carry
  `data-focus` (`row:<key>`, `track:<key>`, `notify:<key>`, `ride:<label>`, `bar:<label>`) and
  `setRows` refocuses the same one after the rebuild. Keyboard focus shows a 2 px ring
  (`:focus-visible`, the text color).
- **Announcements** (`#announce`, a visually hidden polite `role=status`):
  - status problems, once each as they appear (`statusProblem`: error, Stale, Rate limited,
    the save notice, Location off, Saved copy); not "Updated …" nor the retry countdown;
  - the first row's leave state changing (green → amber → hurry → missed), e.g. "Departs in 5 min ·
    7:08am" (the departure); a new first row (one left, another trip) only resets the baseline.
  - The "New version available" card is a `role=status` too; toasts already were.
- A visually hidden `<h1>T-Minus</h1>` names the page.
- `test/browser/a11y.spec.js` runs axe (`@axe-core/playwright`) on the main list, an expanded
  row, setup (list, editor, picker) in both themes, the ride card, and the no-trips screen, and
  checks the row buttons, focus, and announcements. After Cancel on the "Replace <trip>?" dialog,
  focus returns to the tapped button (found again by `data-focus`: the rows are redrawn). One rule is off: `meta-viewport` (iOS
  ignores `user-scalable=no` for pinch zoom, and `maximum-scale=1` stops its zoom when focusing
  an input).
- Contrast: text passes WCAG AA 4.5:1 in both themes. The light theme's green (`#1b7f45`) and
  amber (`#a35f00`) are darker than the dark theme's; the accent as text uses `--accent-text`
  (`#a85a00` in light), while `#ed8b00` fills (with dark text) stay.

### Route map (2026-11-07)

The trip drawn at true positions, in addition to the timeline (mockups accepted 2026-11-07).
Web app only (the PWA and the iOS app's WebView); no native surface shows it.

- **Where:** the main screen's map (2026-11-12, mockups accepted): the shown trip at the top of
  the list, above the rows, the empty message ("No upcoming departures found") or the ride card;
  26% of the screen's height, 160-300 px (`clamp`, `svh`); no caption or credit line ("Location
  off" / "Outside the map" show under it when they apply; the base map's credit is in the sheet).
  The dot, the legs' vehicles, and the corner buttons (2026-11-12, mockups accepted): on the left,
  **Hide map** (an up chevron) and under it **Open the full map** (diagonal outward arrows); on the
  right, locate and the fit button. (On 2026-11-13 Open the full map was the right stack's last;
  moved left that day, mockup accepted.) **It pans and zooms (2026-11-13):** a one-finger drag pans, a
  pinch zooms, with the sheet's range and limits (below); ctrl+wheel (a trackpad pinch) zooms, a
  plain wheel scrolls the page; a double-tap zooms in, a two-finger tap out (both maps, below).
  A lift ends its finger wherever it lands (2026-12-11, both maps): the marks are redrawn on each
  fix and poll, and on iOS a finger lifted after its stop, leg or vehicle was redrawn went unseen,
  so every later one-finger drag zoomed against it until the map was rebuilt; the lift is now heard
  on the replaced mark too, and a first finger down drops any whose lift never came.
  Page scrolls and pull-to-refresh start only outside it. A tap on a stop shows its name as a
  label on the map (no caption), until a tap elsewhere; a single tap waits 250 ms for a second.
  Its stops aren't buttons (dozens of Tab stops before the rows): the sheet has them. Until
  2026-11-13 it was a picture (no pan or zoom), a tap opened the sheet, and Hide map was the
  right stack's last button. Hidden, it's a "Show map ▾"
  button in its place (one setting on the phone, `t-minus:mapHidden`, for every trip and state),
  with no vehicle polls and no location watch; shown again, it draws at once and polls at once.
  While riding it stays above the ride card: the ridden legs faded, your vehicle marked, the view
  fitted to the rest of the ride (`routeMapModel`'s `fitFrom`: the legs from the one you're on,
  the end walk; redrawn when the phase changes; the sheet too from 2026-11-12).
  **One view for both (2026-11-12):** the main map and the sheet share the shown trip's view, in
  memory only: the fit (the first view, trip or trip + me, below), locate's follow (with its
  level), or a moved view (its center and meters per pixel). The sheet opens with the main map's;
  closing it carries the sheet's back. A fit or follow is recomputed at each map's size; a moved
  view keeps its center and scale within that map's limits (on a phone the two are as wide, so
  the sheet shows more north-south). Kept across Hide map / Show map; the first view again on a
  trip change, a reload, or a ride phase change (an open sheet too, and follow ends). The sheet's
  selected stop isn't carried. Until 2026-11-12 the sheet opened at its fit and ended the main
  map's follow. "Open the full map" opens a full-screen sheet with the shown
  trip: the map from the top, **Close the full map** (inward arrows, the mirror of Open the full
  map) in its top-left corner, focused on opening (Escape closes too), and the trip's name
  centered at the top, level with the buttons, as bare text with a halo in the background color,
  truncated between the two stacks (until 2026-11-13 a header row above the map held the name and
  a "Done" text button); the trip doesn't switch while it's open. Focus returns to
  the button after the keyboard (Enter, Space); after a tap, nothing is focused (focusing the trip
  picker opened its menu on iOS, 2026-11-12). Until 2026-11-13 a tap on the map opened it, and
  "Open the full map" was a text button shown only while focused. Kept across the once-a-second redraw; replaced when the
  shown trip changes, closed without trips. Before: the map button in the header (a folded-map
  outline; the 🗺 emoji until 2026-11-09) opened the sheet, and from 2026-11-09 the main screen
  drew the map only with no rows, under the message, filling the space down to the footer (at
  least 250 px), with "Tap for the full map" and the credit under it.
  Setup draws the same map inline, as a static picture fitted to the trip: above an expanded
  planner option's timeline, and under the legs in the trip editor (redrawn when a leg changes).
  Setup's maps don't pan or zoom (2026-11-08: the planner's map did, the editor's didn't; both
  are pictures now, so the page scrolls over them).
- **Drawing:** an SVG outline with no street map (equirectangular, north up, in meters from the
  first boarding stop). Each leg is its route's shape (`route_patterns` with
  `representative_trip.shape`), trimmed to its boarding and drop-off stops, in the route's
  color; its stops are small dots, the ends larger and labeled. An intermediate stop is drawn
  only with room for its dot (`stopsToShow`, rechecked on zoom; 2026-11-07: the small setup maps
  were a string of bus-stop dots): 12 px or more from the last stop drawn when that is a large
  ring (a leg end or transfer, the previous leg's at a merged one), 10 px from the last small dot
  on its leg, and 12 px from its leg's next end (a ring's edge, 7.5, plus a dot's, 4.25; two dots'
  edges, 8.5; 2026-11-17, 14 px before, which hid Haymarket after State); a selected stop always. Two leg ends within 250 m are
  one transfer: one dot when they share a name, else the next leg's label only ("Oak Grove", not
  "Washington St opp Oak Grove Sta"). Transfer walks are dashed. Start and end pins (2026-11-09, mockups
  accepted): teardrops, green (`#1e8e3e`) at the start and red (`#d93025`) at the end in both
  themes, a fixed size in pixels, above the legs and stops and below the vehicles and the dot;
  decorative (not tappable, hidden from screen readers). The fit makes room for them and their
  labels (`fitView`'s pixel `boxes` with the map's width, refit until it settles). In the sheet, a tap (or Enter) on
  a stop shows its name in the caption (a tap waits 250 ms for a second, 2026-11-13; the nearest
  drawn stop to the tap, since the 14 px hit circles of dots 10 px apart overlap, 2026-11-17); pinch, drag
  or the wheel zoom and pan; a double-tap zooms in 2× about the point and a two-finger tap (two
  fingers down and up without moving) out 2×, eased like the fit button, a moved view
  (2026-11-13, both maps; `doubleTap`, `twoFingerTap`, `TAP_ZOOM`), from 150 m across
  out to the whole bound in one view: the farthest commuter rail stations (the base map's `reach`,
  the commuter rail stops' box) 2 km more on each side, united with the trip's fit (`areaRect`,
  `viewLimits`). The view's edges stay inside the bound (`edges`, `clampView`); zoomed all the way
  out, the bound fits and the long axis is centered, showing base map past it (about 104 × 175 km
  on a phone). 2026-11-09, mockup accepted; from 2026-11-08 the view's center could go anywhere
  in the box 5 km more, which showed blank card color past it; before that it stopped one
  trip-size past the trip and at twice its width, short of the outer towns. Without the base map,
  the old limits (the center within the fit grown by its size, out to twice its width).
  **Two fits (2026-11-12):** the trip (while riding, the rest of the ride), and trip + me, the
  trip with your location: only with a known position inside the bound, and at least 1.1× as
  wide as the trip's (`ME_MIN`; else the two would look the same). The **first view** is trip + me
  while it's at most 1.5× as wide (`ZOOMED_OUT`), else the trip, so far from the trip the route
  isn't drawn tiny (`mapFits`, `firstFit`). Until 2026-11-12 the fit always took you in.
  At a fit (not moved), the view follows the changes (a new position, the shapes arriving, a ride
  phase change), eased in 250 ms like back to the trip (a move under 2 px skipped; at once with
  Reduce Motion); the first drawing and a size change jump. A choice from the fit button holds
  even when the first-view rule flips; with trip + me gone, the trip.
  **Corner buttons** (top right, 40 px, card style, SVG icons, top to bottom): locate (below);
  the fit button (2026-11-12, `fitTap`): from a moved view (a pan, pinch, locate, the whole map) it
  goes to the first view; at one fit, to the other. Shown while the two fits differ or the view
  is moved; its label and icon name the next tap: "Show the whole trip" (a route in frame
  corners; ⤢ until 2026-11-09) or "Show the trip and my location" (the same with a filled dot in
  the top-left corner, mockup accepted 2026-11-12). Eased in 250 ms (`easeView`; at once with
  Reduce Motion); a tap ends follow. Until 2026-11-12 it only went back to the one fit, shown
  once the view moved; and on the sheet only, the whole map ("Show the whole map", a folded map;
  2026-11-09), shown once the base map is in and while the view isn't all the way out, eases out
  to the whole bound (`wholeView`) the same way. A pan or pinch during an ease takes over. Marks keep their size in pixels; lines their width.
- **Walks at the ends:** planner options draw dashed walks from the place's point (an address or
  "Current location", held in memory only) and to it, with the end's pin at the place, labeled
  with its name to the first comma (`placeLabel`: "243 Condor St", "Current location") on the
  side away from the walk (2026-11-09); a short walk can hide under the pin. Saved trips keep no
  place coordinates (the config reaches the server), so there is no last walk. Without a walk at
  an end (a station, a saved trip) the pin's tip is on the first boarding or last drop-off
  stop's dot, unlabeled (the stop's label names it). The start pin fades once the first leg is
  finished, like the leg. No walk from the phone's location
  (2026-11-09: the sheet drew one before boarding; the dot alone now, in the trip + me fit:
  `routeMapModel`'s `fitAlso`, `fits`).
- **Location (the sheet and the main screen's map, 2026-11-09):** never asked for on its own.
  Already granted (the Permissions API): the dot, live (`watchPosition`, cleared on close; the
  main screen's map clears it in the background and while hidden, 2026-11-12). Not
  granted: no dot until locate. Locate (an arrow, the top corner button) asks the first time
  (`getCurrentPosition`, then the watch); from the first position it **follows you** (2026-11-10):
  - **Taps:** the first zooms to the street, 400 m across the map's width, centered on you; each
    tap while following switches to the area (2 km) and back (`FOLLOW_SPANS`). After a pinch, the
    tap goes to the level farther from the current width (under 1200 m, the area;
    `nextFollowLevel`). After follow ended, a tap starts again at the street.
  - **Following:** each new position recenters at the follow width, eased like back to the trip
    (250 ms, at once with Reduce Motion); a move under 2 px is skipped (`viewAt`, `viewShiftPx`).
    The view's limits hold near the bound's edge (you can be off center there). A pinch, the
    wheel, a double-tap or a two-finger tap keeps following at its zoom, about you. A lost position (a watch error) keeps it: the
    map stays until the next one.
  - **Ends on:** a drag (on either map); the fit button; the whole map; a ride phase change (not boarding while following you: it goes on to the vehicle, below); the main screen's
    map replaced; your position leaving the bound. It goes on into the sheet at the same level
    and back to the main map when the sheet closes (2026-11-12; until then the sheet opening and
    closing ended it).
  - **Button:** an outline arrow, filled while following (`aria-pressed`); its label names the
    next tap: "Center on my location", "Zoom out to the area", "Zoom in to the street". Back to
    the trip shows while following (on the picture too).
  - **Follow your vehicle (2026-11-19; mockups accepted the same day):** while riding, the map can
    keep the ridden vehicle centered. In the app the locate button takes it over: walking or waiting
    it is the arrow and follows you as above; while riding (`mapState`'s `follow`, from
    `rideFollow(leg)`) it is the vehicle's glyph, a bus or a train (the vehicle's own route decides:
    a Green Line leg's train, the Silver Line's bus), outline off and filled while following
    (`aria-pressed`), with the labels "Follow Bus 132" / "Follow the Orange Line" (the tight
    vehicle form, no headsign) and then the level labels above. The target is the ride marker
    (`rideMarker` through `rideFollowTarget` on the map model): your fix snapped onto the line when it counts, else the
    MBTA's position, recentered on where it is drawn (eased, as locate; the glide's frames move the
    view between answers, below). The first tap's level is the
    mode's: a bus 400 m, rail 2 km (`rideFollow().level`); later taps toggle (`nextFollowLevel`).
    **Boarding while following you** carries the follow on to the vehicle at the mode's first level
    (the map holds until the vehicle has a position); **alighting** ends it with the first view (the ride phase
    change), and so do "Missed it" and Cancel trip (the ride is gone). A lost position keeps the
    follow on and the map still. Outside the bound doesn't disable the button while riding (the
    vehicle is what it follows). The first tap while riding with the location never asked
    (`followAsk`) shows a dialog in the share dialogs' style (`#follow-ask`): "Follow Bus 132" /
    "Follow the Orange Line", "With your location, the map places the bus where you are. Without
    it, the map uses the MBTA's position, which can lag up to a minute." and "Use my location"
    (the prompt, then follow uses your fix when it counts) or "Just follow Bus 132" (no prompt;
    stored under `t-minus:follow-vehicle`, so later taps follow without asking). Cancel, Escape and
    the backdrop answer nothing: it asks again. After "Use my location" the OS remembers; a granted
    or a denied permission (the Permissions API) never asks (denied follows the vehicle). The
    share page has the same follow as its own button (below), without the question: it never uses
    the phone's location.
  - Until 2026-11-10 one tap centered on you with the whole trip still in view (`centerOn`),
    eased the same way (2026-11-09). **Outside the bound**
  (2026-11-09; `insideReach`, `outsideMap`; once the base map is in): your position is left out
  of the fit and not drawn, and locate is disabled ("Center on my location (outside the map)")
  until the live position is back inside; a tap whose answer is outside doesn't move the map and
  shows "Outside the map" in the caption line (like "Location off", only after a locate tap).
  Vehicles glide between answers (below); nothing else on the maps is animated (follow's recenters
  are locate's ease; from 2026-11-12, refits at a fit too). Denied: "Location off" in the caption
  line, only after that tap; the button stays (the iOS app also toasts "Location is off for
  T-Minus · Settings", "Permissions in setup"). Until 2026-11-09 the sheet asked on opening and
  showed "Location off" whenever denied. `mapLocation` in `index.html`.
- **Live while open (the sheet; the main screen's map too):** the phone's location as above, and every
  vehicle on the legs' routes and directions (`/vehicles`, `vehiclesQuery`, every 10 s), as a
  round marker in the route's color ("132", "OL"), between the boarding and drop-off stops, and
  on a bus leg from the line's first stop to the drop-off (buses coming toward your stop, full
  color; none past the drop-off; 2026-11-09) (within 150 m of the shape, updated in the last
  90 s). Its point shows the direction of travel:
  the route line's direction where the vehicle sits on it (`pathHeading`), not the MBTA's
  `bearing` (missing or stale at stops); the label stays upright (2026-11-09; a rectangular badge
  before). The belled or tracked ride's vehicle is larger and outlined. Once riding, finished
  legs fade.
- **Vehicles glide between answers (2026-11-21):** a vehicle is drawn where it was drawn last,
  easing along its route to the answer's point over 2 s (cubic ease-out, `vehicleGlide`, `glideAt`,
  `VEHICLE_GLIDE_MS`), its pin turning at the route's bends (`headingAtAlong`), instead of stepping
  there with each poll. A new answer mid-glide retargets from where it is drawn, for another 2 s;
  an answer with the point it is already heading to (a redrawing poll, the location's fixes) leaves
  the running glide alone. Its progress along the route is kept with the point drawn last (a loop
  or an out-and-back route passes a point twice). It is drawn at the answer at once (a snap) for:
  the first drawing and a vehicle that comes back; a move backwards along the route (the GPS hold's
  included) or more than 1 km forwards (`VEHICLE_GLIDE_MAX_METERS`); another route shape, stretch or
  origin (`pathKey`: a hash of every point, so a moved bend counts); a new leg or trip; Reduce
  Motion, which each frame asks again too, so turning it on mid-glide snaps the marker and its
  active follow camera together, keeping the follow's zoom; back from the
  background and the sheet closing (`snapVehicles`: the main map stops polling vehicles while the
  sheet is open, so its vehicles can be an answer or more behind by the time it closes). A
  vehicle's state (the route it sits on, the answer it heads to, the point drawn last) is kept
  across answers by id, leg, trip and route shape, and dropped when it leaves the map. The ride
  marker's fix and the MBTA's position are one vehicle on one progress basis (`routeMapModel` puts
  both on the line the leg's vehicles sit on, the whole pattern on a bus leg: the fix is projected
  on the stretch and the stretch's start added, no second projection), so a switch between them is a
  plain move: forwards it glides, backwards it snaps like any other. Following the ridden vehicle,
  the camera moves with where it is drawn, at the follow's zoom, and an ease already on its way (a
  follow tap, a zoom) tracks the same point instead of the answer it started with: it ends where the
  vehicle is drawn at that moment, so the glide's frames take the view over without a jump (one
  writer to the view at a time), and a drag still ends the follow. Basemap names are reselected as
  the follow view moves, including its final position, so names entering the view appear without
  waiting for another answer. A frame whose clock has not moved
  draws nothing (the simulator's pause), and the glide goes on when the clock does. No new requests,
  and no change to the GPS hold, freshness or boarding rules.
- **Your vehicle at your position (2026-11-12):** MBTA positions lag (subway: track circuits; the
  10 s poll, the proxy's 5 s cache, up to 90 s old), so while riding the ridden leg's vehicle is
  drawn at the phone's GPS fix, snapped onto the leg's stretch, heading along the line there, and
  drawn on that leg's vehicles' line at their progress (2026-11-21: the fix projected on the stretch,
  the stretch's start on the whole pattern added; a forward switch between the two glides, a
  backward one snaps) (`rideMarker`, `routeMapModel`'s `ride`; `rideLegStops` in `index.html`, shared with the ride card). Both maps (the main screen's, the sheet); nothing
  else uses it (stop counts, cards, widgets and alerts stay on predictions). A fix counts when its
  accuracy is 50 m or better, it's at most 10 s old, within 75 m of the line, the vehicle has left
  the boarding stop (the ride's stops, as the timeline's vehicle row; or, 2026-11-18, its MBTA
  position on the map is fresh (90 s), within 150 m of the stretch and more than 50 m past the
  boarding stop along it: `vehicleLeftBoarding`, `RIDE_LEFT_METERS`; a ride starts at the departure,
  often with the stops still at the boarding stop, and the marker lagged up to a poll) and its MBTA position is
  within 1 km (a missed train stays on its MBTA position). Drawn with a blue ring and halo (the
  location dot's blue, both themes) and without the dot. With no fix that counts (underground,
  coarse), the last point holds, still blue, until the MBTA position passes it along the line or
  60 s go by, then today's marker and the dot: it never moves back (a fix behind the held point
  keeps the point). Each map keeps its hold (`rideHold`) and hands it over with the view, the
  vehicles too (`mapSnap`: the sheet opens with the main map's vehicles and hold). The ride's vehicle not in `/vehicles`: no marker of yours, the dot shows. No new
  requests; it moves with each fix (`mapLocation` keeps the fix's accuracy and time).
- **Zoomed out (2026-11-09):** with the view more than 1.5× wider than the chosen fit (2026-11-12:
  trip or trip + me; the first view while moved; until then the one fit)
  (`zoomedOut`, `ZOOMED_OUT`), only your ride's vehicle shows; back to the trip or zooming back in shows the
  others. With no ride of yours on the map (none belled or tracked; the empty-screen map), the
  10 s `/vehicles` poll is skipped while zoomed out and runs at once on zooming back in, unless
  the last one is under 10 s old.
- **A bus leg's whole line (2026-11-09):** a bus leg (the Silver Line too, `isBusRoute`) with a
  shape is drawn end to end along its pattern (`splitPath`): the parts before the boarding stop
  and after the drop-off at 35% (like finished legs, beneath every leg's stretch), and the
  pattern's other stops as faded dots (tappable for their names on the sheet; thinned like
  intermediate stops). On every map (the sheet, the main screen's, setup's). The view still fits
  your stretch, walks and location only. A leg drawn from its stops (no shape) stays trimmed.
- **Incoming trains (2026-11-12):** on the main screen's map and the sheet (`incoming`), a rail
  leg (subway, the Green branches, Mattapan, commuter rail, ferries: every leg `isBusRoute`
  rejects) uses its whole pattern too: trains from the line's first stop to the drop-off (coming
  toward your station; none past the drop-off), and the pattern's other stations as faded dots
  (tappable for their names on the sheet). No line is drawn outside the stretch: the base map's
  faint line is the track. The fit stays on your stretch. Setup's maps (planner options, trip
  editor) keep the trimmed rail leg.
- **A leg's other routes (2026-11-12):** on the same two maps, each `also` route's pattern
  serving the boarding stop and then the drop-off: a bus route's whole line faded (as a bus leg's
  ends) with its stops; a rail route's (Green B/C/D/E) stations outside the stretch, no line.
  Each vehicle goes on its own route's pattern (`/vehicles` `relationships.route`); one without
  a route, or whose route has no pattern, on the leg's. A stop or station is drawn once (same id
  or parent station). Labels: a Green branch's train its letter ("B"), a bus `also` route's bus
  its route ("117"), everything else the island's label ("OL", "132", "CR"). Yours (belled or
  riding) is outlined, a belled train still coming toward your station too.
- **Data:** a leg's route and each `also` route, each with its own shapes (the map draws the
  main route first and redraws when the others arrive). The pattern is the one serving the
  boarding stop and then the drop-off (by id or parent station): canonical first, then the most typical, then MBTA sort order. Kept on the phone as
  `t-minus:shapes:<route>/<dir>` (`trimShapesDoc`: patterns with their polyline and stop ids,
  stops with name, position and parent; 132 toward Malden 7.6 → 4 KB, Orange toward Forest Hills
  5.8 → 2.9 KB), 7 days like the stop lists. Without a shape (the MBTA down, nothing kept):
  straight lines through the leg's stops from setup's kept stop list, else its two ends from
  the loaded times, with no message.
- **Privacy:** positions never leave the phone; shape and vehicle requests carry the route and
  direction only.
- **Code:** geometry in `core.js` ("route map": `decodePolyline` / `encodePolyline`,
  `pickPattern`, `trimPath`, `vehiclesOnStretch`, `rideMarker`, `vehicleRouteLabel`, `fitView` / `zoomView` / `panView`, the two fits' `mapFits` / `firstFit` / `fitChoice` / `fitTap`, `sameView`, locate's `nextFollowLevel` / `viewAt`,
  `routeMapModel`, `basemapLayers`, `basemapNames`, `rideLines`, `rideStopBoxes`); the SVG, gestures and the sheet in
  `index.html` (`mapWidget`, `openMapSheet`, `routeMapEl` for setup, `loadBasemap`); the base
  map's build in `scripts/build-basemap.mjs` with its geometry in `scripts/basemap-geo.mjs`
  (`cleanName`, `groupNear`, `labelSpot` for feature names).

**Base map** (2026-11-07, mockups accepted 2026-11-07): a minimal Boston map behind all three
maps (the sheet, the planner's options, the trip editor).

- **Layers, bottom to top:** water; land (the towns clipped to the shoreline, merged into one
  outline); green areas (parks and reservations, 2026-11-09, mockups of two shades: `--map-green`,
  #e4efdc light, #25362a dark), with lakes and wide rivers cut out in the water color above
  them and narrow rivers as thin water lines; town borders, dashed (only edges two towns share, never the coastline); Boston
  neighborhood borders, dotted; the other highways (2026-12-30, below), then interstates (2026-12-23,
  below); faint lines in their route colors: commuter rail (1.5 px, 35%),
  then the Silver Line, then rapid transit (2.5 px, 30%); town names (small caps) and Boston
  neighborhood names (italic), muted; water and park names (2026-11-19, mockups accepted: italic 10 px,
  water `--map-water-name` #2f5f86 light / #7fa8c9 dark, parks `--map-green-name` #3d6b35 /
  #8fbf86; at least 5.3:1 on water, green and land in both themes); then the trip as before. Colors: `--map-water`,
  `--map-land`, `--map-green`, `--map-line` in both themes. Faint lines use `stroke-opacity`, not `opacity`:
  a translucent element is composited as a layer, which left seams between Chromium's raster
  tiles over the land (faded legs too).
- **Interstates** (2026-12-23, mockups accepted; a first test of highways as points of
  reference): a gray line, 2 px (`--map-road`, #b4bac2 light, #59616c dark), one per direction
  (they merge at the trip's zoom and separate from about 3 km across), and a blue shield (#3f6296,
  white number; not a plain pill, which reads as a bus badge: there is a Bus 93). On every map, no
  setting. At most one shield per interstate in view (`roadShields`): at the free spot nearest the
  view's middle, then it stays there through pans, zooms and redraws while that spot is visible and
  free, otherwise it moves along the road, or hides with no free spot. Names win over shields, where
  they are drawn (a moved town name where it moved to, 2026-12-29); so
  do the trip's main stops, the pins and their labels (`mapObstacles`), the corner buttons and the
  title. They also keep off the part of the trip you ride and its drawn intermediate stops, 2 px
  clear, as the town names do (2027-01-01: I-93's sat under the Orange Line; every shield, here and
  below): a kept spot the line comes to cover is left for the clear one nearest the middle, or the
  shield hides and the road's line stays. They may sit under a bus line's faded ends and other
  transit lines. Vehicles and your position don't move a shield (they'd make it jump). The faint
  Silver Line is also gray, lighter than the interstates.
- **Other highways** (2026-12-30): Routes 1, 2, 3, 24 and 128, gray 1.5 px lines (`--map-road`)
  beneath the interstates. US 1 from the Tobin Bridge to I-95/128 in Peabody (through Saugus; no
  Norwood side, no Rhode Island), US 3 from I-95 in Burlington to New Hampshire, MA 3 from I-93 in
  Braintree to the Cape, 2 and 24 their full freeway length in the map's box (2's stretches that
  aren't freeway, Concord and two in the west, filled from secondary roads) and 128 from Peabody
  to Gloucester. US 3 and MA 3 are different roads, so a road is identified by type and number
  (`u3`, `s3`) and two "3" shields can show at once. No road is drawn twice: stretches along an
  interstate are cut out (within 20 m for 500 m or more, so a crossing isn't; or up to a line's
  end) and the cut ends joined to the interstate as drawn (an end within 60 m, or within 600 m
  with nothing else ending there). 128's stretch shared with I-95 (Canton to Peabody) is never
  drawn; the file has it only to place shields. Shields: a white US shield for 1 and US 3, a white
  rounded rect for 2, MA 3, 24 and 128 (white, stroke #59616c, text #22262c, in both themes), at
  every zoom, at most one per road in view. Priority: names, stops, pins, buttons and title; then
  the interstates' shields, which the new ones never move; then the new ones (`highwayShields`).
  A new shield never sits on an interstate line: with no clear spot in view it hides (its line
  stays); it keeps its spot while that is visible and free (off the line you ride too). One
  exception, the 128 pair: while the 95 shield is on the shared stretch, 128 sits directly beside
  it, right if free, else left ("free" includes off the line you ride, 2027-01-01; keeping that
  side while the 95 shield keeps its spot); it is placed first and wins over a kept spot on 128's
  own line. With 95 elsewhere, hidden or with no room beside it, 128 goes on its own
  Peabody-Gloucester line, or hides. 95 never moves for 128.
- **Names** (2026-12-29: zoomed out, about 60 names crowded the map and hid the transit lines;
  placing was by area with a 2 px gap): towns, then neighborhoods, water and parks. Towns go from
  the largest 2020 population to the smallest (tie: area), and while the view is over 60 km
  across, towns under 15,000 people are left out. Boston's neighborhoods only while the view is
  under 10 km across, and the name "Boston" only above that. Each name is at least 22 px from
  every name placed before it, at every zoom, and off the trip's main stops, the pins, the tapped
  stop and their labels (`mapObstacles`: a town makes room on a tap). A town also keeps 2 px off
  the part of the trip you ride (the legs, finished ones too, drawn 5 px wide) and that part's
  drawn intermediate stops (the shields keep off the same line and stops, one test: `offRide`);
  when its own point is taken, it tries 8 directions at 6 px, then at 12 px (up, down, right,
  left, then the diagonals), and is left out if none is free. Names may
  still cross a bus line's faded ends and their stops, other transit lines, roads, vehicles and
  your position. A name whose own point puts it over the map's edge, a corner button or the title
  is left out without trying to move it, and a moved name keeps off those too. Placed again on
  every frame of a pan, pinch or glide, with no memory of earlier spots (if names prove jumpy, the
  fallback is to choose the spots only when the map stops). The shields' check of the ridden line
  adds a few hundredths of a ms per frame on real rides (2027-01-01, sandbox CPU; 3-4 ms in all
  for a line running on I-95 itself, 110 km across). A cached `basemap.json` without populations
  orders towns by area, with no minimum. Other names are never moved, and may cross
  the ridden line and its intermediate stops.
  Boston's neighborhoods only (Cambridge's official ones are planning names).
  **Water and parks** (2026-11-19, mockups accepted): lakes, ponds, wide rivers, harbors and bays,
  parks and reservations, at any zoom but only while the feature is at least as wide on screen as
  its name (its east-west extent in meters, `span`; so the Common shows under about 3 km across,
  the Public Garden under about 1.5 km, Lynn Woods at 20 km; a river's merged pieces span its
  length, so "Charles River" shows zoomed out); placed after towns and neighborhoods, water before
  parks, larger first, only in free space: 22 px from other names (a town over the Fells keeps it
  hidden) and off the main stops, pins, labels, buttons and title. The same rule on
  all three maps.
- **Coverage, three tiers** (2026-11-09; every layer follows its tier): **inner**, 5 m, a fixed
  rect each edge 1 km past an anchor: Boston College (west), Fields Corner (south), Wonderland
  (east) and the 132's Main St @ South St (north), about 16 × 21 km (`INNER` in the build);
  **middle**, 30 m (20 m until 2026-11-10), the rest of the bus stops' box padded by 1 km (Bedford to Hull, Brockton to
  Beverly), land, water, green, borders and names; the inner and middle pieces are clipped to
  rects that share edges exactly, so they abut in one path with no gap and no evenodd hole;
  green only in these two; **outer**, coarse, 150 m (100 m until 2026-11-10), over the commuter rail stops' box padded by 0.3°:
  Massachusetts towns' land (their shoreline), borders and names (2026-11-08:
  the sheet showed blank land and no names north of Danvers; mockups of 100 m and 200 m, 100 m
  chosen), the land of Rhode Island, New Hampshire and Connecticut (no towns), and lakes over 1 km²;
  no rivers; the faint lines keep the middle tier's 30 m there. Outside it, the card color.
- **Sources (public domain):** MassGIS towns (`Basemaps/Mass_Towns_Yellow_Lines_and_Labels`),
  detailed lakes and wide rivers (`AGOL/Massachusetts_Water_Features_NoLabels` layer 6, "Lakes and
  Ponds", 1:25,000 USGS with MassDEP additions, 20,000 m² or more; 2026-11-10: Hydro_100k drew the
  Charles between the Museum of Science dam and the locks as land), the outer tier's lakes over
  1 km² (`AGOL/Hydro_100k`, USGS 1:100,000, clipped outside the middle rect so they abut the
  detailed ones without overlapping; 2026-11-09: `Hydro_Major`'s hand-picked set had no Spot Pond
  nor the Middlesex Fells reservoirs) and narrow rivers (`AGOL/Hydro_Major`;
  Hydro_100k's adds three times the streams), the City of Boston's BPDA neighborhoods (data.boston.gov),
  US Census population estimates (2026-12-29: `sub-est2023_25.csv`, the county subdivisions' rows,
  `SUMLEV` 061, `ESTIMATESBASE2020`; names matched without " town", " city" or " Town city", and the
  build stops if a town has no match),
  US Census TIGERweb states (the coarse land of RI, NH and CT) and Primary Roads (interstates,
  `RTTYP='I'` with a plain number: the I-93 HOV lanes are left out; all four states, so they go on
  past the state line; 5, 30 and 150 m by tier; the other highways' freeway stretches, `RTTYP` U
  and S) and Secondary Roads (their gaps: US 1 from Revere north, Route 2 in Concord and the
  west, 128 into Gloucester; 2026-12-30; Alt, Bypass, Connector and Business routes left out;
  each road clipped to rects in the build's `HIGHWAYS`, and the build stops if one of the six is
  missing), the MBTA V3 API (extents, line shapes),
  MassGIS open space (`AGOL/openspace`, Protected and Recreational OpenSpace; green areas: full
  public access, any purpose but agriculture, water supply, flood control and underwater, so the
  Public Garden, filed as "Other", stays; a site is the parcels sharing a town and name, kept
  when they total 20 acres or more, then merged into one outline; a paged query, ~9,300 parcels). MassGIS asks
  for the credit "MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts
  EOTSS": the file carries one credit line, shown under the sheet's map once the base map is
  drawn (and in README).
  **Feature names** (2026-11-19): `NAME` of the 1:25,000 lakes (the ones drawn) and of the outer
  tier's Hydro_100k lakes labeled outside the middle rect; `SITE_NAME` of open-space sites of 50
  acres or more (any purpose, cemeteries and golf courses included; school grounds and well fields
  skipped) plus a must-have list (Boston Common, Public Garden, Jamaica Pond Park, Olmsted Park, The
  Riverway, Christopher Columbus Park, Danehy Park; the ones under 20 acres also join the green
  fill), and Castle Island placed by hand (filed under Old Harbor Reservation); harbors and bays
  placed by hand with a nominal width (Boston Harbor, Dorchester Bay, Quincy Bay, Massachusetts
  Bay, Broad Sound, Nahant Bay, Lynn Harbor, Hingham Bay, Fort Point Channel, Salem Sound, Beverly
  Harbor, Cape Cod Bay, Plymouth Bay, Gloucester Harbor). Same-name pieces within 100 m merge into
  one label across towns (`groupNear`; the Fells spans five towns), at the label point of its
  largest piece (`labelSpot`). Names cleaned (`cleanName`): title case, piece suffixes (" II"),
  notes ("[W.B.]") and " CR" dropped, overrides in the build (`NAME_FIX`: "Lynn Woods", "Mount
  Auburn Cemetery"; "Back Bay", the Fens' water, has none: it's the neighborhood). A park whose name
  holds a water name within 300 m is dropped ("Jamaica Pond Park", "Charles River Reservation").
- **File:** `basemap.json` at the repo root (interstates in `roads`, `{ n: '93', p: [polyline] }`,
  9 KB, ignored by older pages: 255 KB, 149 KB gzipped on 2026-12-23; the other highways in
  `highways`, `[{ n, k: 'u' | 's', p: [polyline], shared?: { n: '95', p } }]` (`shared`: 128's
  stretch along I-95, 0.9 KB), 4.6 KB, a key apart since older pages would draw `roads` entries
  as interstates, with blue shields; they ignore `highways`, and a file without it or with a
  garbled one draws interstates only: 262 KB, 152 KB gzipped, 2 KB more than without, on
  2026-12-30; each town in `names` has its
  2020 population, `pop`, ignored by older pages: 258 KB, 150 KB gzipped on 2026-12-29; feature names in `features`, `{ n, k: 'w' | 'p', lat,
  lon, a, m }`, apart from `names`: older pages draw an unknown `k` in `names` as a town; 510 names,
  41 KB, 246 KB, 143 KB gzipped on 2026-11-19), built by `NODE_USE_ENV_PROXY=1 node
  scripts/build-basemap.mjs` (~1 min keyless, about 7 paced MBTA requests) and committed; rebuild
  when the sources change. Rings and lines are Google polylines (precision 5), simplified per
  tier (5 m inner, 30 m middle, 150 m outer; 20 m and 100 m until 2026-11-10; before 2026-11-09 one detailed tier at 10 m, and
  25 m before that, which turned the piers into spikes at the sheet's zoom), with `reach` (the
  commuter rail stops' box, for the sheet's pan and zoom limits), `inner` (the inner rect, for
  reference) and `green`: 204 KB, 133 KB gzipped (2026-11-10, 5 / 30 / 150 m); 234 KB, 153 KB
  gzipped at 5 / 20 / 100 m with detailed water from the 1:25,000 lakes layer (lakes 43 KB of it); 140 KB gzipped with Hydro_100k's lakes, 2026-11-09 (three
  tiers and green areas, green 75 KB of it); 94 KB gzipped with one 10 m tier and no green; 75 KB gzipped at 25 m
  with Hydro_100k's lakes; 69 KB
  gzipped before them, 2026-11-08; 42 KB with Massachusetts coarse land only and no outer towns,
  2026-11-07).
- **Loading:** fetched the first time a map opens (a plain same-origin GET: nothing about the
  rider), kept in memory; the maps draw as before until it arrives, then redraw. A failure is
  retried at the next map opening. The server serves it `no-cache` with an ETag; the service
  worker keeps it like any same-origin file (not in `SHELL`, not stamped: a rebuild alone doesn't
  change the footer version). Its paths are projected once per map origin, not on each redraw.

## Configuration schema

```json
{
  "departureCount": 4,
  "stopSlackMinutes": 1,
  "apiKey": "",
  "trips": [
    {
      "name": "Home to office",
      "window": { "from": "00:00", "to": "12:00" },
      "timingLeg": 0,
      "autoBell": { "days": [2, 4], "arriveBy": "10:00" },
      "legs": [
        { "kind": "walk", "minutes": 5 },
        { "kind": "transit", "route": "132", "direction_id": 1, "stop": "15999", "alight": "5991",
          "label": "Bus 132", "color": "FFC72C" },
        { "kind": "transfer", "minutes": 5 },
        { "kind": "transit", "route": "Orange", "direction_id": 0, "stop": "place-ogmnl", "alight": "place-state",
          "label": "Orange", "color": "ED8B00" },
        { "kind": "walk", "minutes": 10 }
      ]
    }
  ]
}
```

- A trip has at most 8 transit legs and 4,000 characters as JSON (`validateConfig`): the server
  makes 2 MBTA requests per transit leg on each check.
- `departureCount`, `stopSlackMinutes`, `wakeMinutes`, `wakeRiding` (boolean), `apiKey`: optional, app-wide.
- `shareName`: optional text (up to 40 characters), the name on shared rides ("Share my ride"); unset until asked.
- `trips[].id`: the trip's id (`t` + 8 base36 characters, `newTripId`), set by the app: a new
  trip gets one when saved, a trip without one on load (`withTripIds`). Export leaves ids out
  and Import gives new ones, so they stay on one phone. See "Trip ids".
- `trips[].window`: optional `HH:MM` range; `to` may be `24:00`.
- `trips[].near`: optional `true` (show when near the first stop); exclusive with `window`.
  Neither: shown only when chosen (or as the last used trip).
- `legs[].lat`, `legs[].lon` (transit): board stop coordinates, set by setup at save time
  (`locateLegs`; only the first leg's are used).
- `trips[].timingLeg`: optional, 0-based index among the trip's **transit** legs; pins the
  timing leg.
- Transit legs: `route`, `direction_id` (0/1), board `stop`, `alight` stop (both required;
  parent station IDs such as `place-state` or child platform IDs both work). Optional `label`
  and `color` (6-digit hex) are written by setup on every save from `/routes`
  (`labelLegs`/`shortRouteLabel`); without them rows show the route ID and no dot.
- Optional `also`: other route ids that make the same ride (same `direction_id`, same stops),
  e.g. `"route": "Green-B", "also": ["Green-C", "Green-D", "Green-E"]` from Government Center
  to Park Street. Any of them counts: schedules and predictions are fetched with
  `filter[route]=Green-B,Green-C,…` (no extra requests), alerts and the stop check cover them
  all. `label` is what the routes share ("Green"; "Bus 136/137" for buses, `commonLabel`) and
  `routeLabels` maps each route to its own label; each vehicle keeps its route
  (`relationships.route`, `vehicleRoute`), so the timeline, ride card, and bar say "Green D"
  (`vehicleLabel`) while the row strip says "Green".
- Old configs (two `commutes` with `bottleneck`/`connection`/`filler` roles and
  `directionCutoff`) fail validation and are ignored; they must be rebuilt.

### Setup view (`setup.js`)

- Opened from the gear button, and automatically on first run (no valid config). Polling
  pauses while it is open.
- List screen (2026-12-31; before, one long form with every setting on it): "Setup" and Done,
  which only closes setup (nothing is left to save), then two groups of rows.
  - **Trips:** a row per saved trip (name, time window or "Near first stop", route chain like
    "● Bus 132 → ● Orange", the auto-bell line, ›), then "+ Plan a trip" as the group's last row.
    "Edit" in the group's header (then "Done") puts ↑/↓ and a delete button (trash; "Trip deleted
    · Undo") on each row instead of opening it. Edit mode ends on leaving the list.
  - **More:** rows with a chevron: Ride settings, Permissions (iOS app only; value "All on",
    amber "Location off" or "2 off", or "Not set"; "Permissions in setup"), Data ("Export,
    import, reset"), Developer.
- Sub-screens (a Back button; no swipe):
  - **Ride settings:** Departures shown (1-8), Early at the stop (0-60 min), Screen on before
    leave-by (0-120 min, 0 = "Off"), "Screen on while riding" (a switch) and "Your name" (for
    shared rides).
  - **Data:** Export (once a trip is saved), Import (with its text box), and "Delete all trips and
    settings" (see Reset).
  - **Developer:** MBTA API key, "Reload app" (reloads the page, e.g. to pick up a new version in
    the installed PWA), then "Send test notification in 10 s", "Pending notifications" and
    "Boarding log", then the Server card and the Simulator.
  - Back from Pending notifications and the Boarding log returns to Developer. The list, the
    editor and Developer keep their scroll position.
  - Back also returns focus to the row that opened the screen, without scrolling: the More row,
    the editor's Options or leg row, "+ Add transit leg", Developer's row, the planner's From or
    To. Save and Cancel return to the trip's row, or to "+ Plan a trip" for a new trip (a return
    trip: the row of the trip it came from). A row that no longer exists gets nothing. After a
    tap or click a button focused by a redraw shows no focus ring (`data-quiet`, on setup's root);
    after a key press it does.
- **Settings save at once** (app-wide fields, `saveSettings`): each change is stored immediately.
  A typed field (a number, the name, the API key) commits when it loses focus, and also before
  any change of screen, on Done, and when the page is hidden, so a tap on Back while it is
  focused keeps what was typed (`commitDrafts`). A changed setting hides only a pending
  "Trips replaced" toast (see Undo toasts), and the auto-bells are sent 1 s after the last such
  change, without asking for notifications (`onSave`'s `settings`).
- **Number control:** "− value +" (44 px each). The value can be tapped and typed (numeric
  keyboard); typed and stepped values are kept within the field's range (`clampNumber`,
  `stepNumber`), an emptied field keeps its value, and ↑/↓ keys step it. Focus stays on the
  control through redraws.
- One planner for every new trip (2026-10-28; before: "+ Add trip (auto-route)" and "+ Add trip
  (manual)" in setup, "Set up a trip" opening the manual editor on first run, and "Go somewhere
  else…" as a second, timed mode): titled "Plan a trip", opened from setup's "+ Plan a trip"
  (`origin: 'setup'`), the trip picker's "Plan a trip…" and the empty main screen's "Plan a trip"
  (`origin: 'main'`). It always asks for live times (`now=1`, see "Live times"). A timed option
  has "See departures" (a one-off trip on the main screen, from either origin) and "Save trip"
  (the trip editor, prefilled); an untimed one (the rail-only fallback, or the server's `none` /
  `timedError` under "Nothing runs in the next 2 hours." / "Times unavailable.") only "Save trip".
  The prompt reads "Pick one to see its departures or save it" (any timed option) or "Pick one to
  save it". Under the options (or the no-way message), "No good way? Build it by hand" opens an
  empty trip editor. Cancel, and Save or Cancel in a trip it started, go back to where it was
  opened: the setup list, or the main screen (closed; a saved trip is shown there, as if picked).
- The planner's search: From and
  To (each picked in the leg picker: a station, or a route then its stop, see "Auto-route with buses"),
  minutes to the first and from the last stop (5 and 5), then up to 3 ways. Rail only, in the
  browser (phase 1, and the fallback without the server; `planRoutes`): "● Orange → ● Red",
  "1 transfer at Downtown Crossing · 12 stops". The search runs in the browser over the rail
  network (no requests beyond loading it): at most 2 transfers, each leg a `legBetween` (Green
  branches serving both stations in one leg), no route ridden twice in one direction, changes
  within one station, no station passed twice (no riding past a change and back). Ranked by
  transfers, then stops, then the change stations' names; an option with more transfers is shown
  only if it rides fewer stops than every option with fewer. None: "No way on the subway with 2
  transfers or fewer." (e.g. Mattapan to Wonderland needs 3). "Save trip" opens the trip
  editor (`planToForm`: "Oak Grove → Kendall/MIT", 3 min to change within a station, no time
  window) to review and save.
- Trip screen (tap a row, "Save trip" in the planner, or "Build it by hand"): groups of rows,
  "Add return trip" and "Delete trip" last (saved trips only; "Delete trip" also for the only
  trip: the config keeps `trips: []` and the settings). Cancel discards the edits; Save checks
  and stores the whole config right away, then returns to the list (a new trip from a planner
  opened on the main screen: to the main screen).
- No trips (none saved, or the last one deleted): one home base, the main screen's empty state:
  "No trips set up yet", the help line (`NO_TRIPS_HELP`: "Plan your commute, and T-Minus tells
  you when to leave."), a full-width "Plan a trip" (44 px) and "Import trips" (a secondary button: the card
  background and border, like setup's buttons, in both themes);
  no en-route bar, ↻ or pull-to-refresh.

  | Path | Lands on |
  |---|---|
  | First launch; launch with `trips: []`; Reset | the empty main screen |
  | "Plan a trip" | the planner; its Cancel returns to the empty main screen |
  | "Import trips" | setup's Data screen with the import box open |
  | Deleting the last trip (in setup) | the setup list: "No trips yet. " + the help line, an orange "+ Plan a trip" |
  | Done with no trips | the empty main screen (settings alone are saved as `trips: []`) |
- Reordering and deleting trips also save right away.
- Waiting lines (2026-10-29): setup's "…ing" status lines ("Finding ways…", "Loading stations…",
  "Searching places…", "Checking stops…" while saving, …) show the pull-to-refresh ring before the
  text (`waitLine`; hidden from screen readers; still and faded with reduced motion). Button labels
  ("Deleting…", "Finding your location…") and the main screen's status line stay plain.
- Reset (setup's Data screen): "Delete all trips and settings" asks to confirm ("Delete all
  trips and settings?", no Undo), cancels pending reminders on the push server, removes every
  `t-minus:*` key except the API key (kept as `{ trips: [], apiKey }`), and reloads to
  the empty main screen. It also ends the rides' stop alerts, a live share, and removes the phone's
  auto-bell schedules on the server. What those need is kept until the server acknowledges it:
  `t-minus:push-deletes`, `t-minus:share` (the secret and the
  pending DELETEs, the live share's included, reason `stopped`), the `t-minus:auto-bells` marker (its next
  sync sends the empty list) and the iOS app's `t-minus:apns-token`. The next launch sends them, and each
  return to the app until they get through (nothing is sent from the page that reloads).
- Undo toasts (the main screen's bottom toast, 5 s): Cancel with edits → "Edits discarded ·
  Undo" (reopens the editor with the form; messages and pickers not restored; a generated
  return trip counts as edited); Delete trip (no confirm dialog; in the editor or the list's
  edit mode) → "Trip deleted · Undo"; removing a leg → "Leg removed · Undo" (while that editor
  is open; it puts the leg back and keeps edits made since, including a "Leave-by based on"
  choice); Import over existing trips → "Trips replaced · Undo" (trips and settings). A later
  save of the trips, "Save" or an import starting to check stops, and leaving setup, hide the
  toast. A changed setting hides only "Trips replaced": "Trip deleted" Undo restores the trips
  and keeps the settings. No Undo restores a cleared "Leaving now" / tracking state.
- Trip editor order: a Name group; a Route group ("Walk to first stop", each leg as a row (dot,
  "Bus 132 toward Malden Center", board stop, "to <drop-off>", ›), "Transfer" between legs,
  "Walk from last stop", "+ Add transit leg"); the route map; an Options group of rows that open
  sub-screens, with their value on the right: "When to show", "Leave-by based on" (2+ legs),
  "Auto-bell" (where available); then "Add return trip" / "Delete trip". A sub-screen edits the
  form only: the trip's Save stores it and Cancel discards it. "When to show" has During a time
  window (with From / Until), When I'm near its first stop, and Never (only when chosen). Picking
  the window again brings back its last times while that editor is open (kept in editor state,
  never stored or exported; a trip that had none starts at 6:00am-12:00pm). A trip
  with no legs shows a dashed box "No legs yet. Add the bus or train you take first." with a
  filled accent "+ Add transit leg", and Save is disabled until a leg exists. A new trip's
  name is suggested from its stops ("Oak Grove → State", first board stop → last drop-off)
  until one is typed; an empty name saves as "Trip N". Generated names all use " → " (this
  suggestion, and auto-route and one-off trips via `optionToForm`); saved names are not migrated.
- Legs: tap the row to edit it. "Edit" in the Route group's header (then "Done") puts ↑/↓ and a
  delete button on each leg instead; "Remove leg" is also in the "Change leg" screen. A leg on
  several routes has its route checkmarks ("Take Green-B") as rows directly under it.
- The editor works on a form model (`tripToForm` / `formToTrip` in `core.js`) and writes
  canonical legs back, omitting zero-minute walks and transfers.
- Leg picker: the header, context line, and search box stick together at the top while the
  list scrolls under them, faded as under the main header (so iOS's scroll for the keyboard
  can't slide the search under the header). One search box ("Search stations or routes") finds rail stations
  (`searchStations`, each with its lines) and routes (`searchRoutes`). Without typing, a first
  leg lists the rail lines and "Show all routes"; a later leg lists the stations (within 300 m)
  and routes near the previous drop-off (see next-leg suggestions).
- Station-first (subway and light rail): From station → To station. The To list
  (`reachableFrom`) holds the stations reachable without a transfer, under "● Orange toward
  Forest Hills" headings (one per line color and direction; "Green toward Boston College /
  Cleveland Circle / …"), from the canonical route patterns, so branches never mix (no Ashmont →
  Quincy); on a line with branches each station says which stop there ("Kenmore · Green
  B/C/D", "Copley · Green (any)"). The pick
  makes the leg with every route that passes both stations in order (`legBetween`): Government
  Center → Park Street is Green-B plus `also` C, D, E, with no extra step. Stop ids are parent
  stations. A later leg whose previous leg ended at a rail station opens on the To list from it
  ("From Downtown Crossing · Change"; Change leads to the search) when another line leaves from
  there; otherwise (Oak Grove after the Orange Line) on the nearby stations and routes, so the
  buses there show (without the line just ridden, or a station served only by it). The To list
  ends with "Buses near <station>" when buses stop within ~300 m (`NEARBY_RADIUS`). A new leg leaves out the
  routes of the leg before it (`withoutArrived`: a group goes only when all its routes were
  ridden, so Green-B to Kenmore still lists C and D), with "Hidden: the line you arrived on." and
  "Show Blue Line" at the end; typing a search lists everything. The "Near …" routes after a bus
  leg leave out that bus ("Show all routes" lists it). In the trip editor, a leg on
  several routes has a checkbox per route; unchecking drops it (`trimRoutes`; one always stays,
  re-pick the leg to restore one).
- Route-first (buses, or a rail line picked from the search): route → board stop → drop-off stop;
  no direction step (both directions' stop lists are loaded). The board list (`boardGroups`)
  has the stops served both ways first (most subway stations, direction 0's order), then each
  direction's own stops under "toward <direction_destinations>" (the two sides of a bus
  street). A direction's last stop can't be boarded, so a terminus is listed only under the
  direction leaving from it (Malden Center: "toward Redstone"). The drop-off list (`alightGroups`) has, per direction serving the board stop, the
  stops after it under "toward …"; at the end of a line there is one group. The drop-off pick
  sets `direction_id`. Then other routes that also go from the board stop to the drop-off in
  that direction (`findAlso`: `/routes?filter[stop]` at both stops, then each candidate's stop
  list in order, `servesInOrder`) are offered as "Also take" checkboxes, all checked; checked
  ones are saved as `also`. Without candidates the leg is done right away. For a rail route the
  drop-off list keeps only stations the network says are reachable on that route (its
  per-direction stop list merges the Red Line's branches).
- Connections in the drop-off list: each stop is followed by the rail lines (route types 0
  and 1: Red, Mattapan, Orange, Blue, Green B–E) at it: for a rail station, the lines listing
  that station (State and Government Center are ~155 m apart but separate stations); for
  other stops (street bus stops have no parent station), each station within 200 m tags only
  the list's nearest stop to it, and none when the station itself is in the list
  (`stopConnections`, `CONNECTION_METERS`, per direction list): "Washington St opp Oak Grove Sta
  ● Orange", but not Glen Rock Rd or 14 Summer St a block away. The leg's own route is left out; branches of a line (same color) merge as "Green
  D/E" (`commonLabel`); two or more commuter rail lines are "Commuter Rail" (2026-11-02: South
  Station's twelve made one tag wider than the screen, and iOS enlarged every font on the page;
  `text-size-adjust: 100%` and wrapping tags guard against the next one). One line keeps its
  name ("CR Fitchburg"). The board list ("Where do you board?") and the planner's From / To
  stop list for a route tag their stops the same way (2026-11-08; they had none): per direction
  (`groupConnections`: each side of a street gets the stations near it, a stop served both ways
  once), and a planner row standing for both sides lists each line once (`rowConnections`).
- Rail network (`railNetwork`): one `/route_patterns?filter[route]=<rail routes>&filter[canonical]=true
  &include=representative_trip.stops` request (~100 KB; 18 patterns, each branch and direction,
  stations in order via the platforms' `parent_station`), cached in `localStorage`
  (`t-minus:rail-network`; `keptCopy`: used at once, refreshed in the background after 7 days). It drives station search, station-first legs, and the
  connections (`railStopsFrom`). If it fails, the search shows routes only and no connections. A new leg's transfer time defaults to 3 min within the
  same station, else 5 (`defaultTransferMinutes`).
- Next-leg suggestions: adding a leg after another lists only the routes serving stops within
  ~300 m of the previous drop-off (`/stops?filter[latitude]&filter[longitude]&filter[radius]=0.003`,
  then `/routes?filter[stop]=...`). This uses the stop's location because street bus stops have
  no parent station (bus stop `5991` at Oak Grove is not linked to `place-ogmnl`). After the
  route is chosen, the board stop nearest the previous drop-off (`nearestStop`, either
  direction) is preselected and the picker goes straight to the drop-off step; Back reaches the full list.
  Without a search, the route list holds only those nearby routes ("Finding routes nearby…"
  while loading) and a "Show all routes" button; a search covers every route, and a failed or
  empty lookup shows the full list.
- "Show nearby" (the first leg only; opt-in, asked each time, nothing remembered): a tap asks
  for the position (`getCurrentPosition`, the permission prompt on first use), then lists
  what is within ~800 m (`NEARBY_ME_METERS`; `filter[radius]=0.0072`): stations (from the rail
  network) and routes, each nearest first with its distance (`formatDistance`). The API's
  `/routes?filter[stop]` doesn't say which stop a route uses, so route distances come from the
  next hour's `/schedules?filter[stop]=<nearby stops>` (`routeDistances`; verified 2026-10-05:
  Malden ~200 records / ~50 KB, downtown ~780 / ~210 KB). The push server does that work
  (`GET /nearby?lat&lon` → `{ routes: [{ id, meters }] }`, a few KB, with the server's key; the
  nearby stop list is cached a day per ~50 m cell, a stop set's routes and schedules for the
  hour, in memory); setup asks it first (3 s timeout) and on any failure, or without a push
  server, makes the 3 requests itself. A rail line falls back to its nearest
  station, and a route with no trip in that hour shows "—" at the end. Choosing a route then
  sorts its boarding stops nearest first with distances (`byDistance`); the direction
  sections stay, ordered by their nearest stop (at Malden Center the 101's busway stop is in
  one direction's own section). A station leads to the usual drop-off list. Denied or
  unavailable location shows "Location is off for this app." / "Couldn't get your location."
  under the button and leaves the list as is. Back from the nearby list returns to the plain
  first-leg list.
- "Leave-by based on": per trip with 2+ legs, "Automatic (currently <route>)" (the
  app's live choice) or a pinned leg (`timingLeg`). Moving or removing legs keeps the pin on
  the same leg.
- "Add return trip" (`reverseTrip`): opens a new trip, saved after the original, with legs
  reversed, directions flipped, board/drop-off and the times to/from the stops swapped,
  transfers kept between the same legs, no window. A reversed stop not served in the new
  direction (a bus stop across the street) is replaced by the nearest stop that is, and the
  replacements are listed for review. For the example commute this reproduces the real
  return trip (`5991 → 9326`, `15999 → 15979`).
  Its name: a name that is the stops' suggestion (or blank) is suggested again from the
  reversed stops; "A → B" or "A to B" (exactly one separator) becomes "B → A" (`returnName`);
  any other name gets " (return)".
  While the stop lists load, the request is dropped if the editor was left or is busy (a leg
  picker or Save); a walk typed meanwhile doesn't carry into the return trip.
- Existing legs show stop names from the per-route/direction `/stops` docs, which Save then
  reuses for `checkStops` (only the edited trip's stops are checked).
- Save errors appear on the trip screen; nothing is saved until they're fixed.
- Export copies the saved config JSON to the clipboard (falls back to a read-only textarea);
  Import replaces all trips after the same checks as Save (`validateConfig`, `checkStops`),
  keeping the typed API key when the pasted JSON has none.

### Save-time check against the API

Saving the config first checks its shape (`validateConfig`), then its stops against the
API (`checkStops`). For each route/direction pair, `/stops?filter[route]&filter[direction_id]&include=child_stops`
returns the stops in trip order. The check fails when:

- the pair has no stops (unknown route or invalid `direction_id`);
- a `stop` or `alight` ID is neither a listed stop nor a child platform of one;
- `stop` is not before `alight` (usually a wrong `direction_id`).

Failures block the save. If the API can't be reached, the config is saved with a
"couldn't verify stops" warning.

Errors (from both checks) name the trip (`tripLabel`): `Trip "Office to home": route 132:
stop "99999" is not served ...`, with the 1-based position added when the name is missing
(`Trip 2`) or shared (`Trip 2 "Home"`). Leg references stay JSON-style (`legs[1].stop`). The
trip screen drops the edited trip's own label.

### Verified IDs

| Entity | ID | Notes |
|---|---|---|
| Route 132 | `132` | Redstone Shopping Center ↔ Malden Center Station |
| 132 direction 0 | Outbound | toward Redstone Shopping Center |
| 132 direction 1 | Inbound | toward Malden Center Station |
| `Wyoming Ave @ Fellsway E`, inbound | `15999` | Stop IDs differ per side of street |
| `Wyoming Ave @ Fellsway E`, outbound | `15979` | |
| Oak Grove, 132 inbound | `5991` | "Washington St opp Oak Grove Sta" |
| Oak Grove, 132 outbound | `9326` | "Washington St @ Oak Grove Station" |
| Orange direction 0 | South | toward Forest Hills |
| Orange direction 1 | North | toward Oak Grove |
| Oak Grove station | `place-ogmnl` | Parent station; child `70036` |
| State station | `place-state` | Parent station; children `70022` (southbound), `70023` (northbound) |

Route 132 has exactly one route pattern per direction (typicality 1): every trip serves
every stop, so no headsign or short-turn filter is needed.

## MBTA API usage

Base: `https://api-v3.mbta.com` (V3 API, JSON:API format, GTFS/GTFS-Realtime based).

- Per transit leg, predictions / schedules for its board and alight stops:
  `/predictions?filter[route]=R&filter[direction_id]=D&filter[stop]=<stop>,<alight>&include=stop,trip`
  `/schedules?...same...&filter[date]=YYYY-MM-DD&filter[min_time]=HH:MM&filter[max_time]=HH:MM`
  Pair rows by `relationships.trip.data.id`.
- Parent-station filters work, but rows come back with **child** stop IDs; map them
  via `include=stop` → `relationships.parent_station`.
- At a terminal (e.g. Oak Grove for the Orange Line) predictions carry `arrival_time` only;
  `departure_time` is null. Arrival is used at the alight stop, departure at the board stop.
- Alerts: `/alerts?filter[route]=<trip routes>&filter[datetime]=NOW`, then filter
  client-side by effect and `informed_entity` stop.
- Stops (save-time check): `/stops?filter[route]=R&filter[direction_id]=D&include=child_stops`.
- Query strings contain literal `[` `]`; `curl` needs `-g` to test them.
- Sparse fieldsets (`fields[schedule]=…`) limit attributes only; `relationships` (route, trip,
  stop) still come back. Multi-route legs rely on `relationships.route`.
- Platform (child) stops carry their station's name ("70036" → "Oak Grove"), so the timeline's
  stop names come from `include=stop` with `fields[stop]=name,parent_station`.
- Directions come from `include=trip` with `fields[trip]=headsign` on the same predictions and
  schedules (verified 2026-10-04: 132 "Malden" / "Redstone", Orange "Forest Hills" / "Oak
  Grove"; schedules carry it too). One small included record per trip; no extra requests.
- Bus route patterns (verified 2026-10-11): none is `canonical`; `typicality: 1` marks the
  typical ones (334 of 582, every bus route has at least one). Representative trips of bus
  patterns aren't in current schedules (`/schedules?filter[trip]=` returns nothing for them).
- `schedule_relationship` on predictions (API reference): `ADDED` is "an extra trip that was
  added in addition to a running schedule"; the best practices page adds that a prediction may
  have no `schedule` when "we know a vehicle is running on the route" but can't match it to a
  scheduled trip. Observed 2026-10-09 10:05pm at State toward Oak Grove: scheduled 77822004 at
  10:09pm had no prediction, `ADDED-1584988985` was predicted at 10:09:05pm (the same train);
  77822012 (scheduled 10:14pm) was predicted at 10:21pm under its own id.
- `stop_sequence` is not a stop count (checked 2026-10-25): Orange trips go 1, 10, 20, …; Red
  skips 110 → 130 at the branch; Green-E jumps (… 110, 580, …); buses are consecutive. Counts use
  positions in the trip's ordered stop list. `/schedules?filter[trip]=` needs the trip's own
  service date in `filter[date]` (another day's returns `[]`).
- Rail station order per branch: `/route_patterns?filter[route]=<rail>&filter[canonical]=true
  &include=representative_trip.stops` (18 patterns; one per branch and direction). The
  per-direction `/stops` lists merge branches (Red: Ashmont and Braintree).

### Rate limits and request budget

Keyless limit is **20 requests/minute** (`x-ratelimit-limit: 20`, reset window 60s). Through
the proxy, the app shares the server's key (1,000/min; the proxy allows 120/min per IP), so the
keyless limit applies only to direct calls when the proxy is unreachable. The budget below
still holds, to stay well inside it either way:

- Per poll: one `/predictions` request per transit leg of the shown trip.
- Schedules: one request per transit leg on load, on trip change, and every 15 min; also when the
  stored ones are of an earlier service date (past 03:00; a prefetched next day takes over first,
  and is refetched on its usual 15 min).
- Alerts: one request every 5 min.
- While riding a tracked trip: one `/predictions?filter[trip]=…` request per poll (60 s); while
  the ridden leg's stops show the vehicle at the boarding stop, one more every 15 s, up to 3 min
  after boarding that leg (2026-11-18; at most ~12 extra per leg, also across reloads).
- Boarding from location (the iOS app's native code, with GPS on): `/vehicles` for the current
  leg every 10 s, `/predictions` per leg every 60 s, `/schedules` per leg every 30 min, all
  through the proxy (its 5 s cache for `/vehicles`): ~8 requests a minute per phone.
- Route map (2026-11-07): one `/route_patterns` (`shapesQuery`) per leg's route and direction
  the first time, kept on the phone for 7 days like the stop lists (planner and editor maps
  too), and on the main screen's map and the sheet one per `also` route and direction too
  (2026-11-12; the first time only, kept 7 days); one `/vehicles` per leg every 10 s (6 a minute per leg, 12 for a 2-leg trip) from the
  main screen's map whenever it's shown (2026-11-12; until then only while the sheet was open,
  or the map of an empty screen) or from the sheet while open (the main map pauses: never
  both), through the proxy (its 5 s `vehicles` cache, 120/min per IP); a manual refresh adds one
  per leg (2026-12-10: not within 5 s of a good poll; the 10 s timer restarts). None while the map is
  hidden, setup is open, the app is in the background, or zoomed out with no ride of yours on it. Keyless and direct (the
  proxy unreachable), a 2-leg trip's polls with the list's come near the 20-a-minute limit; a
  429 only skips a round, and "Hide map" stops them.
- The simulator (debug, "Simulator"): a replayed day's schedules once per leg and date, a ride's
  full stop list once per trip, static lists (stops, routes, shapes, the planner's network) once
  per simulator, all kept in IndexedDB; every poll goes to its fake data, none to the MBTA.
- Route map's base map: one same-origin `basemap.json` per page load when a map first opens
  (the main screen's, at load since 2026-11-12; revalidated, 304 when unchanged); no MBTA
  requests.
- Expanding a row: one `/schedules?filter[trip]=…` per transit leg for its stop counts, once per
  trip and service date (memory); collapsed rows cost nothing. The request asks for the stop
  times too (2026-11-13: `stop_sequence,arrival_time,departure_time`).
- The iOS widget (`POST /api/widget`, the server's key; 503 when the public budget is used up): 2 requests per transit leg per reload
  (shared cache). The large size (2026-11-13) adds, for "Trip timeline" and followed rides, one
  `/schedules?filter[trip]=…` per leg of the shown ride, once per trip and service date (kept on
  the server, up to 500 trips): about 2 per new first ride on a 2-leg commute, a dozen a commute
  at most. Small, medium and "More rides" add none.
- Share my ride (2026-11-18): a link's page is timed once per 15 s however many look (≤ 4 computes
  a minute per link): each compute is `/predictions` and `/schedules` per leg, `/vehicles` per leg,
  the ridden vehicle's stops (`/predictions`) and the legs' stop counts (`/schedules`, kept), all
  through the shared cache (often shared with the sharer's own polls): about 20 MBTA calls a minute
  worst case for a 2-leg trip, fewer in the cache. The page itself: 3 GETs a minute, one
  `/route_patterns` per leg route through the proxy per load, `basemap.json` once. A link
  preview is one compute. The sharer's app: at most one PUT every 4 s, only when its state changes.
- Legs bar stop shares (2026-11-13): for the shown trip's belled or ridden ride, the same
  `/schedules?filter[trip]=…` per transit leg, once per service date: the in-memory copy is shared
  with an expanded row's stop counts, and the shares (`stopsAt`, one `at` array per leg) are kept on
  the phone for the service day (`t-minus:stop-shares`, the latest 4 trips, by the trip's legs),
  so a reload costs none. A failure is retried after a minute while the ride is followed. The
  shares go to the server with the ride (`ride.legs[].at`, ≤ 80 per leg), the reminder
  (`stopsAt`, POST, or one PUT once they arrive) and the widget's request (`legs[].at`); none
  from the server or the widget itself. The server keeps them on re-planned legs by position.
- Schedule window: from 30 min ago (for missed rows, with the 15-min refresh) to
  max(6 h, 90 min × `departureCount`) ahead; once it reaches
  22:00 it is extended to the end of the service day (28:00).
- Next service day schedules: one request per transit leg, only when today has fewer than
  `departureCount` rows; at most once an hour.
- Setup: one `/routes` request (also the source of the stored route labels and colors), one
  `/stops` request per route/direction pair (choosing a route loads both directions; 4 for the
  example); Save and "Add return trip" reuse them. Both are kept on the phone (`keptCopy`,
  localStorage `{ at, data }` under `t-minus:routes` and `t-minus:stops:<route>/<dir>`)
  like the rail network: a later session uses the copy and makes no request; past 7 days it
  still uses the copy at once and fetches a fresh one in the background for next time; with
  the API down, setup works from the copies. Stop lists are kept trimmed (`trimStopsDoc`: ids,
  names, coordinates, child ids; no `included` records): Orange 321 → 27 KB, Red 422 → 35 KB,
  132 23 → 6 KB (measured 2026-10-06). Adding a leg after another costs 2 more (nearby stops, their routes); "Show nearby" costs 1
  request to the push server (which makes the 3 below with its key, fewer when cached), or 3
  without it (nearby stops, their routes, the next hour's schedules there). The drop-off
  list's connections and station-first legs use the rail network: one `/route_patterns`
  request, kept on the phone the same way. A station-first leg costs nothing more. Choosing a drop-off costs 2 (`/routes` at both stops) plus one
  `/stops` per other route serving both (e.g. 3 for the Green branches).
- Auto-route: the server's network costs 3 MBTA requests a day under its key (`/routes`,
  `/route_patterns`, the midday `/schedules` sample); stop searches and plans cost none. The
  phone sends one `/api/plan` per From/To pair; picking From/To costs what the manual leg
  picker does (setup's `/routes` and `/stops` copies, "Show nearby"). Without the server,
  the rail network only (above). Place search (`/api/places`) costs no MBTA requests: one per
  paused query to the server, which asks Photon (or Nominatim) unless cached. Timed options
  (the planner, `now=1`): `/predictions` and a 2-hour `/schedules` per distinct leg of
  up to 8 candidates under the server's key and cache (~20-40 requests, fewer when shared or
  cached), answers cached 30 s; the phone refreshes once a minute while the list is open.

A 2-leg trip polls at ≤ 2 req/min (60s) plus a load burst of about 5-7 requests; a 4-leg trip
≤ 4 req/min. Rapid reloads can still hit the limit (seen in testing with ~8 fresh loads in a
minute). A key raises the limit to 1,000 req/min (per MBTA docs, not tested).

## Notifications (leave-time reminders and stop alerts)

iOS wakes a Home Screen app only with Web Push from a server (no scheduled local
notifications; page timers stop in the background), so reminders come from a small Node
service on Railway (`server/`), which also serves the app (see Hosting).

- **App:** reminders come with the bell (see En route), shown only once `SERVER_API` is set in
  `index.html` (`/api`, same origin), for today's rows whose leave-by is ahead (a bell set later
  pins only).
  - Turning the bell on asks for notification permission, subscribes the service worker
    (`pushManager.subscribe` with the server's VAPID key from `GET /vapid`), and posts the ride.
  - Reminders are kept in `localStorage` (`t-minus:reminders`, keyed by trip and row, `bell:
    true`, with the departure `dep`) until the boarding question closes. Entries from before the
    bell ("Notify me", no `bell`) are deleted at load.
  - The bell going off (off, Cancel, an answer, the question closing, boarding) deletes the
    trip's reminders (`DELETE`, the card ends). "Leaving now" / "At the stop" with the bell on
    sends `PUT /reminders/:id { started: { atStop } }` instead: no more leave alerts, the card
    becomes the walk card, and the server asks at the departure only if the at-stop time misses
    it. Starting a trip without the bell (boarding, "I got on") cancels its reminders with
    `?reason=started`; Undo of "I got on" or Cancel posts them again (those still ahead).
  - Without the Push API (iOS outside the Home Screen app), the bell pins only, with the hint.
  - **In the iOS app (2026-10-18; see "iOS app"):** `native` (`window.Capacitor?.isNativePlatform()`)
    switches the push code to Capacitor's PushNotifications plugin: `requestPermissions()` and
    `register()` give the APNs device token (stored as `t-minus:apns-token`, lowercase hex), and
    the subscription posted everywhere is `{ endpoint: 'apns:<token>' }`. Each subscribe
    registers again (iOS may change the token); no device token within 10 s is an error. The
    permission state comes from `checkPermissions()` at start and `TMinus.permissionsStatus()` on
    return to the app ("Permissions in setup"; `notifyPermission()` replaces
    `Notification.permission`). The screen stays on through the app's plugin
    (`TMinus.keepAwake({ on })`, called only when the wanted state changes) instead of the Screen
    Wake Lock. Registration, permission and plugin errors also go to the server's app log
    (`POST /log` with a random device id, `t-minus:device`); setup's "Pending notifications" adds
    "This app · last 24 h": the device token's last 8 characters and those lines. No service
    worker is registered in the app, and the Home Screen hints never show.
  - Errors show a toast with Retry.
- **Push:**
  - The service worker shows `{ title, body, tag, renotify }`. The body names the first vehicle and
    its direction, then the arrival before the leave-by ("Bus 132 toward Malden · arrive ~7:57am")
    or the departure at it ("Leave now": "Bus 132 toward Malden at 7:08am"; `reminderText`,
    "Surface wording"). The tag is the row key, so a later push
    for the same ride replaces the earlier one.
  - **Updates (`UPDATE_MIN` = 2):** a sent notification is re-sent with its tag when its time
    moves 2+ min from the one it showed (smaller moves are prediction jitter), with the old time:
    "(was 7:02am)". `renotify` is true for first sends and earlier times, false for later ones
    (Android replaces quietly). Safari/iOS shows a same-tag notification beside the old one
    (WebKit bug 258922), so there the service worker closes the old one first
    (`getNotifications({ tag })`); iOS has no quiet replacement, so later times may still buzz.
    No cap on updates.
  - **Cancelled connection (2026-12-26):** once per cancelled vehicle of the next leg, "7:33am
    Orange Line cancelled" · "Next: Orange 7:39am · arrive 8:06am" (tag `ride:<id>:plan`), whether
    the server or the app re-planned first; a moved replacement updates it. A re-posted ride
    carries its note, so an old cancellation isn't pushed again. No replacement: the "No
    connection after" push.
  - **Belled ride cancelled (2026-12-26):** "Ride cancelled · <trip>" with "Next: Bus 132 toward
    Malden · leave by 7:19am" (past that leave-by, or walking: "Next: Bus 132 toward Malden at
    7:40am"), or "Open the app for the next one." with no next ride. Sent at any time until the
    departure; at or after it nothing is sent and nothing is asked. The server is the only sender:
    the app, having seen it first, DELETEs the reminder with `?reason=cancelled`, which marks it for
    the next check. With a leave card, the card gets the alert (and ends 2 min later) instead; only
    if that fails does the notification go out.
    - The next ride is never a bus the app knew was cancelled: the bell's request carries them
      (`dropped`: `[{ tripId, dep }]`, each until 30 min after its departure).
    - The MBTA unreachable: tried for 2 min or until the leave-by, whichever is first, and at least
      twice (20 s apart); then sent without a next ride. No second push when it answers again.
    - A card that can't be ended (APNs failing) is tried again every 20 s until 30 min after the
      departure or its token is dead (`endCancelledCard`). The reminder is kept for that alone
      (`ending`): not listed, not counted, no MBTA requests, no more notifications.
      The same for a card started moments ago whose token hasn't come yet, and after Delete or
      Clear in "Pending notifications".
  - **Skipped drop-off (2026-12-26):** one push ("Not stopping at State" · "Orange Line skips your
    stop", tag `ride:<id>:<leg>`), no heads-up or get-off alert for it, and an urgent card update. A
    restored stop brings the normal alerts back; skipped again pushes nothing.
  - Tapping a notification focuses or opens the app.
  - **Declarative Web Push (2026-10-15):** every push (reminders, stop alerts, test) is sent in
    the W3C declarative format (`declarativePush` in `server/app.mjs`):
    `{ web_push: 8030, mutable: true, notification: { title, body, tag, renotify, navigate, lang, data: { kind } } }`.
    Safari 18.4+ (iOS Home Screen apps) can show it without the service worker, so a worker that
    iOS kills or that fails no longer drops the push (or counts against the subscription).
    `mutable`: the worker still runs first (Safari passes `event.notification`, no data; other
    browsers deliver the JSON) and shows it as above, keeping the same-tag close; Safari shows
    the proposed notification only if the worker fails. `navigate` is `PUBLIC_URL`
    (default `https://t-minus.lucasp.net/`). The message also carries the plain
    `{ title, body, tag, renotify }` at the top level for workers installed before the change
    (removable once they've updated). The badge (`app_badge`) is not used.
  - **APNs (the iOS app, 2026-10-18; see "iOS app"):** a subscription `{ endpoint: 'apns:<hex
    device token>' }` is stored and capped like a Web Push one; its pushes are built by
    `apnsPush` (same fields): `aps.alert` `{ title, body }`, `apns-collapse-id` = the tag
    (tags over 64 bytes hashed, SHA-256 base64url), and `interruption-level: time-sensitive` with
    the default sound (priority 10), or `passive` without sound (priority 5) for quiet updates
    (`renotify: false`). `server/apns.mjs` sends them over one HTTP/2 session with an ES256
    provider token (reused 50 min, renewed on `ExpiredProviderToken`) and a 10-min expiration;
    410 `Unregistered` and 400 `BadDeviceToken` / `DeviceTokenNotForTopic` count as a 410 (the
    entry is dropped). Configured by `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC`,
    `APNS_HOST` (`server/README.md`). Connections (2026-10-20): one idle for 4 min is replaced
    before use (a push 10 min after the last one hung on a connection dropped on the way); a push
    that times out (10 s) or whose stream closes unanswered drops the connection and is tried once
    more on a new one. Any push (APNs or Web Push) that hasn't finished in 30 s fails, so a stuck
    send can't stop the server's loop (that night it held all reminders for an hour, until a
    restart).
  - **Live Activity in the app (Phase 2; see "iOS app"):** each tracked ride starts one
    (`TMinus.liveActivityStart({ tripName, state })` → `{ id }`; stored as `t-minus:activity`);
    while the app is open, `liveActivityUpdate` when `liveActivityState` changes (never twice the
    same); Done, Cancel, a replaced or finished ride end it at once (`liveActivityEnd`). Its push
    token (the `activityToken` event) goes to the server with the ride (`syncRideAlert`, which now
    posts also when only the activity needs following: `alerts: false`, the device token
    registered without a permission prompt). iOS refusing (Live Activities off) or a plugin error
    goes to the app log, once per ride. A ride on another trip keeps its activity until it ends or
    is replaced ("One trip at a time").
  - **Deletes are queued** (`t-minus:push-deletes`): a `DELETE` of a reminder or a followed ride is
    kept until the server answers (ok, 404 or 410), sent again every 30 s while the app is open,
    across reloads; dropped after 12 h, at most 50. A ride's `POST` waits while its own `DELETE` is
    out (the server answers the same id for the same trip and boarding time: an Undo), and a ride's
    `DELETE` waits while its `POST` is; an id that comes back is taken off the queue. A server bell
    whose `DELETE` is queued isn't adopted again.
  - **A ride that can't be finished (2026-12-26):** the server ends the card at the old ETA with
    its last state (never "Arrived") and dismisses it at once; the widget follows only until that
    ETA.
    A skipped drop-off's payload has `phase: 'skipped'` (the native card then colors its headline
    by `late`; no app build needed), with no countdown, stops or arrival.
  - **Live Activity pushes (Phase 2, server side):** a
    followed ride may carry `activity: { token }` (the activity's own APNs push token, hex; by
    `POST /rides` or later by `PUT /rides/:id`, whose fields are now each optional: `ride`,
    `activity`, `alerts`, and `trip` / `tripName` from a setup save: same legs only, else 400
    "trip has other legs") and `alerts: false` (followed only for the activity: no notifications).
    Each poll builds the card with `liveActivityState` (`core.js`, shared with the app: phase,
    title, countdown end `until`, stops left, route color and island label, drop-off line, next
    connection line, `warn` for a missed or no connection, per-leg progress, `soon` for the
    countdown's last 80 s, shown as "<1 minute"; times in Unix seconds) and sends it (`apnsActivityPush`: `apns-push-type: liveactivity`, topic
    `<APNS_TOPIC>.push-type.liveactivity`, `event: update`, `stale-date` 2 min after the countdown's end) only when it
    changed. Priority 10 (iOS budgets these) only when it turns to "Next stop: get off" / "Get off
    here" or to a warning; else 5. When the ride is over: `event: end` with "Arrived ~<eta>" and a
    `dismissal-date` 5 min after the ETA. A failed send is retried next poll and shown in the
    push log; a dead token (410) drops the activity, and the ride too when its alerts are off.
    "Pending notifications" shows the activity's sends, title and last error (not the token).
  - **Leave cards (Phase 3a, server side; see "iOS app"):** a reminder may carry `startToken` (the
    app's push-to-start token, hex; `POST /reminders`, or `PUT /reminders/:id`, which also takes
    `activity: { token }`, the card's own token, sent by the app's native code, and `trip` /
    `tripName` from a setup save, same legs only; no Origin, 404 for a ride). At the reminder's first check (`leaveCardStarts`; `POST` sets `nextPollAt` now, the
    loop ticks every 5 s; 2026-10-24, before then at the 10-min heads-up), the server sends
    `event: start` to the start token (`attributes-type: RideAttributes`, `attributes: { tripName,
    reminderId }`, `input-push-token: 1`, priority 10), quietly: an `alert` without `sound`
    (push-to-start carries one), "Leave at 7:39am · Home to office" while early (below), else the
    heads-up's text. A reminder set more than 8 h before its leave-by (`LEAVE_CARD_MAX_MIN`, from
    `createdAt`; iOS ends a Live Activity after 8 h) starts at the 10-min heads-up instead, with
    the heads-up as its alert (and sound), instead of the notification. Existing reminders got
    theirs at their first check after the deploy. While a card exists, a check is scheduled at
    leave-by − 60 min (`LEAVE_CARD_EARLY_MIN`) for the quiet switch from "Leave at" to the
    countdown; a move of 2+ min while early is a quiet update (`rem.sent.quiet`), and a card
    without its token sends no "update" notification for a move only the card showed.
    "Pending notifications" lists alerting sends only, so the switch isn't listed. Once the card's token arrives, the 5-min
    heads-up, a moved leave-by and "Leave now" go to the card as updates with an `alert` (priority
    10), not as notifications; small changes ("<1 minute") as quiet updates. Past the leave-by the
    reminder stays: "Departs in" from the last chance (priority 10), then at the departure the
    boarding question (below) as a quiet update (`askActivityState`), ended unanswered. "Ride cancelled": an update with its alert, then an end dismissed 2
    min later. Fallbacks: no start token, a failed start (not retried), no card token yet, or a
    failed card send: the notification as before; a dead token (410) is dropped. Bell off
    (`DELETE /reminders/:id`) and "Clear all" end the card at once; `DELETE …?reason=started` (the
    trip started) keeps it for the app's walk card. The push log lists starts, alerts and ends
    ("Live Activity: …"); "Pending notifications" shows the card (sends, title, error, whether its
    token arrived) and, past the leave-by, "Did you get on?" at the departure, then "Question
    closes".
  - **Boarding question (2026-10-22):** a reminder is kept past "Leave now" (with or without a
    card) until the departure (`rem.seen`: the row as last seen), then sends `kind: 'board'`
    "Did you get on the 7:48am Bus 132?" / "Home to office · tap to answer" (same tag; APNs:
    `aps.category: 'board'` and `reminderId`), open `ASK_MINUTES` (30): then the card ends and the
    reminder is dropped. Answering in the app deletes it (`DELETE`, the card ends). With
    `started` (`PUT`): no leave alerts or card updates; at the departure, asked only if
    `atStop > firstDep`, else dropped quietly. The iOS app registers the `board` category with
    two foreground actions, `yes` ("Yes") and `missed` ("Missed it"); the PushNotifications
    plugin's `pushNotificationActionPerformed` applies the answer (switching to the bell's
    trip). Web push has no actions: tapping opens the app, where the bar asks.
- **Test notification:** setup's Developer screen has a "Notifications" group with "Send test
  notification in 10 s" (hidden without `SERVER_API`; disabled with the Home Screen hint
  without push). It subscribes like the bell, posts to `POST /test-push`, and toasts "Test
  notification in 10 s. Lock the phone to check." The server sends "Test notification" / "Push
  works. Sent 7:41am." from its loop (so up to 5 s late); it keeps pending tests in memory only
  (lost on restart), one per subscription, at most 100.
- **Pending notifications (debug, 2026-10-13):** a second row in that group
  (no request until opened; disabled without push) opens a screen (Back, ↻; loaded on open and ↻
  only):
  - **On the server · checked 7:24am:** a card per reminder or followed ride for this phone
    (`POST /pending` with the current subscription; none: "No notifications set up on this
    phone."). Each card shows:
    - the kind ("Leave reminder", "Stop alerts · riding"), the trip and its vehicle;
    - each push already sent, with ✓ or "✕ failed: 410 gone", and the next one with its time
      (`nextPush`: the heads-up at leave-by − 5 min, then "Leave now"; a ride's heads-up "when
      3 stops are left", then "get off" ~2 min before the arrival; "Nothing more to send");
    - details: leave-by and the row key, or the legs' trip ids and times, and the last check;
    - "Not saved on this phone." when the app has no copy, and Delete.
  - **Only on this phone:** the app's copies the server doesn't have (saved reminders, the
    rides' alert ids), amber, with Delete for the local copy.
  - **Sent · last 24 h:** the phone's push log, newest first, failures included.
  - **Clear all pending** (after a confirm): `POST /pending/clear` and the local copies; the log
    stays.
  - Deleting a ride's alerts turns them off for that ride (`alert: { off: true }`, not posted
    again); the ride card offers "Turn on stop alerts" to post it again.
- **Server (`server/app.mjs`):**
  - **Endpoints** (under `/api/`; `GET /health` also at the root, for Railway's health check):
    `GET /vapid`, `GET /health` (`{ ok, reminders, commit }`; `commit`: the deployed commit), `POST /reminders`, `DELETE /reminders/:id`,
    `POST /test-push`, `POST /rides`, `PUT /rides/:id`, `DELETE /rides/:id` (stop alerts and Live Activities),
    `GET /rides/:id` (`{ ride }`, the followed ride as re-planned; 404 for an unknown id; the
    unguessable id authorizes it, as for `PUT` and `DELETE`; no MBTA request),
    `GET /reminders/:id` (`{ cancelled }`: was this belled ride cancelled, known until the end of
    the service day; an unknown id answers false, so it reveals nothing; no MBTA request),
    `POST /pending` and `POST /pending/clear` (setup's "Pending notifications": this phone's
    entries without the subscription keys, each with `nextPush`, and its push log; POST so the
    push endpoint stays out of URLs), `POST /log` and `POST /log/read` (the iOS app's
    diagnostics per device: 24 h, newest 200), and `GET /nearby` (setup's "Show nearby").
  - **What a reminder holds:** the subscription, the trip (checked with `validateConfig`), its
    slack, the timing leg, the row key (the timing-leg vehicle's trip id) and leave-by. Leave-by
    must be ahead and within 12 h. `POST /reminders` takes an optional `requestId`, one per bell
    attempt: the app's Retry sends it again, and a `requestId` this phone already has returns that
    reminder's `{ id, headsUps }` with 200 instead of a second reminder (also at the 5-reminder cap).
    An optional `firstTrip` (the first vehicle's trip id) lets a cancellation already there at the
    first check be told apart even when another leg times the row.
  - **Polling:** each reminder polls `/predictions` (and `/schedules`, cached 15 min) for its
    legs with the same `legQuery` as the page. It rebuilds rows (`rowsFromDocs`) and finds its
    key.
  - **Decisions (`reminderStep`):**
    - Heads-ups go out 60, 10 and 5 min before leave-by (`HEADS_UP_MINS`; 10 added 2026-10-15,
      60 on 2026-11-03 with auto-bell: "Leave in 60 min · Home to office"; on a leave card it
      is the switch from "Leave at" to the countdown, with an alert, and it ends "(was …)"),
      except those whose time had passed when the reminder was set (`headsUps`, the ones still
      due). Heads-ups passed together (a late poll) send once. Reminders stored before then have
      `headsUp` (the 5-min one; `remHeadsUps`).
    - "Leave now" goes out at leave-by. All times follow the row as predictions change.
    - After the first heads-up, a leave-by moved 2+ min from the one last sent (`rem.sent`) sends
      an update with the same tag: "Leave in 7 min · Home to office" / "Bus 132 toward Malden ·
      leave by 7:07am (was 7:04am)". A heads-up due after such a move carries the same
      "· leave by … (was …)" instead of the arrival.
    - A row missing 3 polls in a row (cancelled, or the connection no longer works) sends "Ride
      cancelled" and ends the reminder. MBTA errors don't count; they retry in 20 s.
    - A reminder 5 min past leave-by with no row just expires (`MISSED_MINUTES`; never after
      its row is gone, since leave-by is before the first departure).
  - **Poll timing:** every 60 s while leave-by is more than 20 min away, then every 20 s, and
    always at each heads-up and the leave time (`reminderPollMs`). The loop runs every 5 s.
  - **Request budget (author's key, 1,000 req/min):** about 3 requests/min per leg per
    reminder, plus schedules every 15 min.
  - **Limits:**
    - Same origin only: a request whose `Origin` isn't this host gets 403 (no CORS).
    - 30 API requests/min per IP (the app's files don't count).
    - 5 active reminders per push subscription.
    - A 16 KB body (413; the rest is read and dropped, so the answer arrives).
    - A 404/410 from the push service drops the reminder.
- **Stop alerts (a tracked ride, followed by the server):**
  - **App:** every tracked ride (boarding detected, "I got on", a "Did you get on?" Yes) is posted
    (`POST /rides` with the trip, its legs and `boardedAt`) once notifications are allowed;
    the en-route state keeps `alert: { id, tripIds }`. The server keeps one ride per device,
    trip and `boardedAt`: a second `POST` returns the first one's id (200) with its legs,
    `alerts` and activity token updated, and what was sent kept (the iOS app's native boarding
    and its page posted the same ride 93 ms apart, 2026-11-12: two of each stop alert). New trip ids ("On a different train?",
    "Missed it", the app's own re-plan) send `PUT /rides/:id` (404: posted again); Cancel,
    Done, a replaced ride or the ride ending sends `DELETE`; Undo posts it again. Until
    permission is granted, the ride card shows "Turn on stop alerts" (hidden when denied,
    without the Push API or without `SERVER_API`); its tap is the permission prompt.
  - **Server (`checkFollowed`, every 20 s):** the legs' predictions and schedules →
    `trackLegs` → `ridePhase` → `transferOutlook` (a missed connection is re-planned and
    stored, as in the app); while riding leg i, the vehicle's remaining stops
    (`rideStopsQuery`, `rideStops`) → `rideAlertStep`.
  - **Pushes (`rideAlertText`), per leg, transfers included:** "3 stops to Oak Grove" /
    "Orange Line · arrive 5:56pm" when the stops left drop to 3 (skipped if the leg started
    with 3 or fewer); "Next stop: Oak Grove · get off" / "Then Bus 132 toward Redstone at 6:26pm ·
    25 min to spare" (last leg: "Arrive ~6:43pm") with the drop-off next, or 2 min before the
    arrival without a stop list; "Missed the 6:26pm Bus 132" / "Next: Bus 132 6:54pm · arrive
    7:11pm" once per missed departure (an earlier-vehicle switch is silent); "No connection
    after 6:01pm" once. Tags `ride:<id>:<leg>` (get off replaces the heads-up) and
    `ride:<id>:plan`. Always shown, even with the app open.
  - **Updates (2+ min, see Push):** the heads-up's arrival ("· arrive 7:43am (was 7:41am)",
    until the get off); the get off's next departure (the outlook line plus "(was 7:31am)",
    until that leg is ridden; not after a missed connection on it); the missed alert's
    replacement departure ("Next: Orange 7:42am (was 7:39am) · arrive …", until another miss).
    `alert` keeps the values sent (`sent[leg].arr`, `sent[leg].nextDep`, `missedNext`).
  - **Ends:** walking or later, 3 h after boarding, `DELETE`, or a 404/410 from the push
    service. On the last walk the record is kept until 5 min past the ETA (`keptUntil`), so the
    app, the widget and a share still read the ride as re-planned: no pushes, card updates or
    MBTA requests, and it is left out of "Pending notifications", the 5 per subscription and the
    auto-bell's "riding this trip". A `PUT` or a re-post judges it again at the next tick (the
    ended card gets no second "Arrived"). Whenever a record goes by itself, its shares keep the
    ride as last followed. Rides share the reminders table (`kind: 'ride'`) and the 5-per-subscription cap;
    validation is `checkRide` (one leg per transit leg, the ride ending within 6 h).
  - **Budget:** (transit legs + 1) requests per 20 s per ride, about 9/min for a 2-leg trip.
- **Storage:** `server/store.mjs` keeps the reminders in SQLite (`node:sqlite`, no dependency) at
  `$DATA_DIR/reminders.db` on a Railway volume: columns for what the server queries (`id`,
  `endpoint`, `next_poll_at`) and the whole reminder as JSON (`body`), so its shape can change
  without a migration. Writes are per row; a tick's update never inserts, so a reminder deleted
  while the tick waited on the MBTA stays deleted. Each reminder carries a `rev` in its JSON, and an
  update writes only over the revision it read: a change the app made while the tick waited on the
  MBTA is kept, the row stays due, and the next tick checks it from the new state. The old `reminders.json` was not imported.
  Cancelled belled rides are in `cancelled_bells` (2026-12-27): a reminder id and its expiry (3
  a.m. after the service day, `serviceDayEnd`), nothing else about the ride; written when the
  server sees an explicit `CANCELLED` or `SKIPPED` (`cancelledNow`) or the app or native code says
  so (`DELETE …?reason=cancelled`), pruned by the tick.
  Every push sent (reminders, stop alerts, tests; failures with their status) is logged in
  `push_log` (endpoint, time, kind, ref, trip name, title, body, ok, error): kept 24 h, the
  newest 50 per phone. Each check also stores `lastCheckAt` on its entry.
- **Deployment:** Railway service sourced from `lucaspimentel/t-minus` @ `main`. Deploy
  settings (build `npm ci --prefix server`, start `node server/main.mjs`, health check
  `/health`, watch paths `server/**`, `core.js`, `index.html`, `setup.js`, `sw.js`,
  `manifest.json`, `basemap.json` and `icons/**`) live in the service's Railway settings, not
  the repo. Setup steps are in `server/README.md`. `web-push` is the only dependency, in
  `server/package.json`; the app has none.

## Hosting

- **One origin:** the Railway service serves the app at `https://t-minus.lucasp.net/` (a custom
  domain) and its API under `/api/`, so the app's requests to its server are same-origin.
- **The app's files:** an allowlist from the repo root (`/` → `index.html`, `core.js`,
  `app.css`, `ui.js`, `share.js`, `setup.js`, `sw.js`, `manifest.json`, the three icons, `basemap.json`; the share page at `/r/<id>` (`share.html`, served only there); the simulator's `sim.js`,
  `sim-page.js`, `sim-mbta.js`, `sim-presets.js`, and `server/app.mjs` and
  `server/memory-store.mjs`, which it runs in the page); anything else is a 404. Read once
  per process and kept in memory, with a content-hash `ETag` (304 on `If-None-Match`).
- **`Cache-Control`** (staging: `no-store` for all; see "Staging"): `no-cache` for the page, `sw.js` and `manifest.json` (revalidated each
  time); `public, max-age=31536000, immutable` for `?v=<hash>` modules and styles; a day for icons. The
  page also gets `nosniff`, `no-referrer` and `x-frame-options: DENY`.
- **History:** the app was on GitHub Pages (`lucaspimentel.github.io/mbta-leave-by/`) until
  2026-10-06; it moved here in two steps (a "moved" banner on the Pages copy, then the repo
  rename to `t-minus` and Pages off). Storage is per origin, so trips moved by Export/Import,
  and the key prefix changed from `mbta-leave-by:` to `t-minus:`.

## Staging (2026-11-15)

For quick UI checks in Safari on iOS (it renders differently from Chrome in the sandbox), and in
the iOS app's WebView (see "In the iOS app"); not for pushes: in Safari it's viewed in the
browser, never installed.

- **Where:** `https://staging.t-minus.lucasp.net/`, Railway's `staging` environment in the same
  project: the `t-minus` service only (no Datadog agent), sourced from the `staging` branch.
  Unlike prod it doesn't wait for CI and has no watch paths (every push deploys), no volume (its
  store is lost on each deploy) and no dd-trace (start `node server/main.mjs`).
- **Deploy:** `npm run staging` (`scripts/staging.mjs`) force-pushes `HEAD` to `staging`, after
  checking for uncommitted changes and a stale stamp; Railway deploys it in 1-2 min. The
  script then polls `/api/health` every 10 s until its `commit` (`RAILWAY_GIT_COMMIT_SHA`) is
  `HEAD`, then checks that the page's footer version is the checkout's (exit 1 after 5 min with
  the last commit seen; `--no-wait` skips it). The footer alone wasn't enough: it changes only with
  the shell files, so a commit touching only other files matched before its deploy.
- **`APP_ENV=staging`** (`createApp`'s `env`):
  - every static file is sent `Cache-Control: no-store`, so a reload shows the last deploy;
  - `/sw.js` is a stand-in (`STAGING_SW`) that clears the caches and unregisters itself: the
    app registers `sw.js` as usual, and nothing is served from a stale cache;
  - `/api/config` has `env: "staging"` (`null` elsewhere); the app shows "STAGING" in the
    header's top padding (`#env-tag`, no layout change) and prefixes the tab title.
- **Variables:** `APP_ENV=staging`, `DRY_RUN=1` (pushes are logged, not sent),
  `PUBLIC_URL=https://staging.t-minus.lucasp.net/`, VAPID keys (any pair; the server needs them to
  start), `MBTA_API_KEY` shared with prod; no APNs, RUM or `DD_*` variables.
- **In the iOS app (2026-11-16):** for how the page renders and behaves in the app's WKWebView;
  native surfaces (Live Activities, the widget, pushes, boarding) stay on production.
  - **The switch:** iOS Settings › T-Minus › Server (`Settings.bundle`, key `server`:
    `production` by default, or `staging`) is the source of truth, reachable even when a staging
    deploy shows a blank page. Setup › Developer › Server (the app only; `serverGet` /
    `serverSet` on the TMinus plugin; the card is missing on builds without them) sets it too and
    reloads at once; a change in iOS Settings applies when the app returns to the foreground.
  - **2 hours:** staging ends 2 h after the app first sees it (`serverStagingSince`); the setting
    goes back to production and the next foreground loads it. The card says "On staging until
    3:40pm".
  - **How:** `MainViewController.instanceDescriptor()` sets Capacitor's `serverURL` to the staging
    host (`ServerSwitch`), so the bridge and plugins work there as on production; switching
    replaces the bridge with a new one (`BridgeHost.reloadIfServerChanged`, a new SwiftUI view id). The
    native calls (`LiveActivityObserver.baseURL`, boarding, RUM's `/api/config`) and the widget
    keep the bundled production URL.
  - **The page on staging** (`isStagingHost`, known at once): its plugins go through
    `stagingPlugins` (core.js): Live Activity starts, updates, ends and the start token, the
    widget, boarding (setting, arm, disarm, undo, location authorization) and push registration
    fail as "unimplemented" (the page's path for builds without a method: no toast, at most a log
    line on staging's server); the Live Activity lists are empty and `boardingPending` has no
    action, so the page's startup cleanup can't end production's cards. Permissions, location
    status, keep-awake, Settings, listeners and the switch go through. Staging's storage is its
    own: trips are set up there by hand (or the simulator's presets).

## Observability (Datadog, 2026-10-24)

- **Server APM:** `dd-trace` (the server's second runtime dependency), loaded only by the Railway
  start command (`node --import ./server/node_modules/dd-trace/initialize.mjs`: the package is
  under `server/` and the command runs from the repo root), so local runs and `npm test` never
  load it and `app.mjs` keeps no npm imports. Service `t-minus-api`, env `prod`, version the
  deployed commit (`DD_VERSION=$RAILWAY_GIT_COMMIT_SHA`). Traces go to a Datadog agent in the same
  Railway project (`datadog-agent-rust`, the serverless-compat image) over private networking;
  Railway has none built in, and Node's tracer has no agentless mode.
- **Browser RUM:** off unless the server has the RUM IDs (`GET /api/config` → `rum.web`; the ID
  and client token are public by design). After the first render the app fetches the config,
  then loads `datadog-rum.js` (v7, US1) asynchronously from Datadog's CDN; the service worker
  ignores cross-origin requests, so it's never cached, and any failure leaves the app without
  RUM. Service `t-minus-web`, version the footer hash, 100% of sessions, no Session Replay,
  resources on, user interactions and long tasks off (`rumInitOptions` in `core.js`).
- **RUM ↔ APM:** same-origin `/api/` requests carry `datadog` and `tracecontext` headers
  (`allowedTracingUrls`), so a resource (an `/api/mbta/*` call, a reminder) links to its server
  trace.
- **Location:** boarding from location sends no coordinates or distances anywhere (RUM, traces,
  the app log): they stay in the native code's on-device log.
- **The MBTA key:** never in a URL. The server and the app's direct fallback send it as
  `x-api-key`; RUM's `beforeSend` also strips `api_key` from resource and view URLs.
- **Budget:** `/api/config` is one same-origin request per page load, outside the MBTA budget;
  the iOS app adds one native request per launch.
- **Native iOS RUM** (`Observability.swift`, first in TestFlight build 21): `dd-sdk-ios` 3.20.0 (SPM, App target only: Core,
  RUM, CrashReporting, WebViewTracking), US1, service `t-minus-ios`, env `prod`, version
  `<marketing>-<build>` (e.g. `1.0-21`), 100% of sessions, consent granted. No native view or
  action tracking (the only native UI is the web view), no background events. Crash reporting
  without dSYM upload (unsymbolicated).
  - IDs: `/api/config`'s `rum.ios`, cached in UserDefaults. A cached pair starts RUM at launch;
    the fetch then saves a new pair (or, on the first launch, starts RUM); `ios` null clears the
    cache (off from the next launch); a failed fetch keeps it. A changed pair applies from the
    next launch.
  - WebView tracking for `t-minus.lucasp.net`, set up in `capacitorDidLoad` (before the first page
    load): the page's browser SDK (still started by `startRum` with `rum.web`) forwards its views,
    resources and errors to the native session over the bridge. On the first launch the page
    already on screen stays on the web app until it reloads.
  - Native `URLSession` requests to the site are tracked automatically with `datadog` and
    `tracecontext` headers, so they link to `t-minus-api` traces. Today that is the leave-card
    token `PUT` (`LiveActivityObserver`) and the `/api/config` fetch; the APNs and ride-card
    tokens go through the page.
  - Errors: APNs registration failure, a leave-card token given up after 3 tries (never the token
    itself), and a failed `liveActivityStart`. Background launches (a leave card's push-to-start)
    report nothing.

## MBTA data caching (investigation, 2026-10-06)

The question: should the push server cache MBTA data in its SQLite database for the app? Goals:
fewer keyless rate-limit hits (the server has a key, 1,000 req/min), faster setup, smaller
payloads, and resilience when the MBTA API is slow or down. Constraints if built: open to
anyone using the app (per-IP limits, an allowlist of paths and parameters so the key serves
nothing else), static data revalidated daily, stale copies served with their age when the MBTA
fails (predictions never older than ~2 min), and the app falls back to the MBTA directly when
the server fails.

**Measured** (live, keyless, 2026-10-06 ~11pm ET; sizes uncompressed, the wire is gzip at
~1/10; latency is the median from the sandbox):

| Request (class) | Size | Latency | Notes |
|---|---|---|---|
| `/predictions` leg, 132 / Orange (realtime) | 1.8 / 10.7 KB | ~50 ms | every 60–120 s per leg while open |
| `/predictions?filter[trip]` riding (realtime) | 14 KB | ~55 ms | every 60 s while riding (15 s while boarding, ≤3 min per leg) |
| `/schedules` leg, 6.5 h, 132 / Orange (service day) | 2.7 / 24 KB | 50–75 ms | every 15 min per leg |
| `/alerts` (minutes) | 1.4 KB | ~45 ms | every 5 min |
| `/routes`, setup (static) | 65 KB (6 KB gz) | ~50 ms | once per setup session |
| `/stops` route+direction, 132 / Orange (static) | 23 / 321 KB (2 / 26 KB gz) | 50 / 150 ms | Orange is big: `include=child_stops` brings every entrance and node |
| `/route_patterns`, rail network (static) | 112 KB (10 KB gz) | ~280 ms | already kept in `localStorage` for 7 days |
| nearby `/stops` 300 m / 800 m Malden / 800 m downtown (static) | 3 / 11 / 22 KB | ~50 ms | |
| `/routes?filter[stop]` near Malden / downtown (static) | 2.7 / 6 KB | ~50 ms | |
| `/schedules` next hour near Malden / downtown ("Show nearby") | 62 / 227 KB | 255 / 920 ms | the only slow request |

- **Conditional requests:** no `ETag`; every response has `Last-Modified` and
  `cache-control: max-age=0, private, must-revalidate`. `If-Modified-Since` returns 304 only
  sometimes: the API runs several instances whose `Last-Modified` differs by up to ~30 s for
  the same data (13:58:22 / :47 / :51), and an instance that loaded later answers 200. Static
  data's `Last-Modified` was 2026-10-05 ~9:58am ET while the GTFS zip
  (`cdn.mbta.com/MBTA_GTFS.zip`, 25 MB) was last released 2026-10-02: the API reloads its data
  daily. So daily revalidation matches the source, and a revalidation costs a full response
  about half the time (cheap at these sizes).
- **Rate limit:** keyless responses carry `x-ratelimit-limit: 20`; the API root answers 406
  (no feed version endpoint).

**Volume** (from the code's cadence: a 2-leg trip open ~2 h a day, two ~30-min rides
tracked, two reminders): app ~290 requests/day (predictions ~160, riding ~60, alerts ~24,
schedules ~16, load bursts ~30); server ~145 per reminder (legs polled every 60 s, every 20 s
in the last 20 min, plus schedules), ~290/day. About 85% is realtime, which a cache can only
share when two clients ask the same thing within seconds (the app and its own reminder do).
Steady use is ~1–2 requests/min; only bursts (several reloads, setup) approach the keyless 20/min.

**Options:**

- **(A) Read-through proxy, `GET /mbta/<allowlisted path>?…`** on the push server: SQLite
  rows keyed by path and query; TTL by class (static: revalidate daily with
  `If-Modified-Since`; schedules: until the 15-min refresh; alerts: 60 s; predictions: 10 s);
  on MBTA failure, the last copy with an `X-Data-Age` header. The app calls it first and falls
  back to the MBTA after an error or ~2 s. Gains: keyless users stop hitting 20/min (the
  server's 1,000/min covers ~400 concurrently open apps at ~2 req/min, more with sharing);
  the app and its reminder share predictions; outages show old data instead of errors. Costs:
  the server becomes part of every poll (an extra hop to Railway; not measured), abuse handling for a
  public proxy, the service worker and the app's own cache layered on top, and every new query
  needs an allowlist entry. Size: tiny (hundreds of rows, a few MB).
- **(B) Digest endpoints:** `GET /nearby?lat&lon` (stations and routes with distances, ~2 KB
  instead of up to 227 KB and 920 ms), `GET /network` (the built rail network). The biggest
  payload and latency win, for an action used a few times per setup.
- **(C) No server:** keep static data in `localStorage` like the rail network: route list and
  each route's stop lists for 7 days (or until the API's `Last-Modified` moves), so a setup
  session after the first costs only the requests it has never made. Covers "faster setup"
  for repeat use; does nothing for rate limits or outages of realtime data.

**Status:** all three are done: (C) route and stop lists kept on the phone, trimmed, refreshed
in the background; (B) the server's nearby digest (`/nearby` only; see "Show nearby"); (A) the
proxy (2026-10-08), below.

**The proxy, as built** (`GET /api/mbta/<path>?<params>`, `server/app.mjs`; the allowlist and
cache classes in `core.js`):

- **Who:** every phone, for every MBTA request (main screen and setup, `api()` in
  `index.html`). The app calls the MBTA directly, with its saved key if any, after any proxy
  error or 2 s; a 503 or 404 (kill switch, budget guard, an older server) also skips the proxy
  for 10 min.
- **Cache:** keyed by path and sorted parameters (`mbtaCacheKey`); concurrent requests share
  one MBTA call. The server's own requests (reminders, stop alerts, nearby) use the same cache
  with fresh copies only, so the app and a reminder for the same leg share predictions.

  | Class | Paths | Fresh | Stale copy served up to | Kept in |
  |---|---|---|---|---|
  | predictions | `/predictions` | 10 s | 2 min | memory |
  | alerts | `/alerts` | 60 s | 15 min | memory |
  | schedules | `/schedules` | 15 min | 24 h (the key holds `filter[date]`) | memory |
  | static | `/routes`, `/stops`, `/route_patterns` (2026-11-07: also `filter[direction_id]` and `fields[shape]`, the route map's shapes) | a day, then revalidated (`If-Modified-Since`) | no limit | SQLite `mbta_cache` |

  Memory and SQLite each hold at most 2,000 copies and 32 MB of JSON text, the oldest dropped
  first (memory: also past a copy's stale limit, pruned each tick; SQLite is pruned on each write).
- **MBTA failures** (error, timeout, 5xx, 429): a stale copy within its limit, with
  `x-data-age` (seconds); none: 502. An MBTA 4xx is passed through, not cached. The app sets
  the data's time back by the age (`Updated 5:41pm (3 min ago)`) and adds "MBTA down" (amber).
- **Abuse limits:** the allowlist (paths, parameter names, values ≤ 2,000 chars, no
  `api_key`; `/stops` needs `filter[route]` or a point with a radius of at most 0.01°, and
  `/route_patterns` needs `filter[route]`; otherwise 400), same origin (`Sec-Fetch-Site` or `Origin` from elsewhere: 403),
  120 requests/min per IP (429 with `Retry-After`; the app goes direct), and a budget guard:
  past 800 MBTA calls in a minute, misses get 503 (copies are still served), keeping the rest
  of the key's 1,000/min for reminders and stop alerts. The server's own calls (reminders, stop
  alerts, auto-bell) stop at 1,000 a minute (the key's limit); a refused check retries in 20 s.
  Three tiers in all: public server-computed answers (`/api/widget`, `/api/nearby`,
  `/api/plan?now=1`, shares) stop at 600 a minute (the widget and nearby answer 503 `Busy`; the
  plan returns the untimed options with `timedError`; shares show the saved legs moved on by the
  clock), the proxy at 800, the server's own calls at 1,000.
- **Kill switch:** `MBTA_PROXY=off` (Railway variable): `/api/mbta/*` answers 503 and the app
  goes direct.

**Recommendation:** not worth a general cache for one user with a key: realtime dominates and
the setup data is small on the wire. In order, if more people use the app keyless:
1. (C) client-side caching of `/routes` and `/stops` (an hour of work, no server).
2. (B) `/nearby` on the server (removes the one slow, large request).
3. (A) the proxy, for keyless users' polls and outage resilience, once there are users
   without a key; start with schedules and predictions (the rate-limit cost), then static.

## PWA

- `manifest.json`: name, icons, `display: standalone`, start URL.
- `sw.js`: network-first for same-origin files, revalidating with the server
  (`cache: 'no-cache'`) rather than trusting the browser's HTTP cache; precaches the
  app shell. `api-v3.mbta.com` and the server's `/api/` (reminders, the MBTA proxy) are never
  cached. `basemap.json` (the route map's base map) is cached the same way, on its first fetch,
  not precached. The fonts (`fonts/`, 2026-11-26) are served from the cache like `?v=` modules. The cache is the fallback when the server
  answers 5xx (4xx is shown as is), takes over 3 s (the request keeps running and still
  updates the cache), or is unreachable. The 5xx and timeout fallbacks match exactly (with the
  `?v=` query) so a new page never gets an old module; offline ignores the query. Versioned
  modules (`?v=<content hash>`) are immutable, so a cached exact match is served without a
  request (a slow server delays only the page, not each module).
- When the page itself came from the cache, the status line adds "Saved copy". If the late
  network page then differs from it, the "New version available" card appears (above the footer version, with a full-width 44 px
  orange Reload button; neutral text, since it is not an error); if it's
  the same, "Saved copy" clears. The page asks the service worker (`nav-status` message) on
  load; the service worker also posts to open pages when the late response arrives.
- Update check: a Home Screen app resumed from the background keeps running the page it
  loaded. On each return to the app (`visibilitychange`, at most once a minute) and every 30
  min while it is open, the page fetches `./` (`cache: 'no-store'`; the service worker saves
  it, so Reload is quick) and compares its footer version (`pageVersion`, `isNewerPage`). A
  different one shows the same "New version available" card; no automatic reload.
  One request to the app's host, none to the MBTA; offline or the 3-s cache fallback reads as
  no update.
- `index.html` imports `core.js?v=<content hash>` and `setup.js?v=<content hash>`, and
  `setup.js` imports `core.js?v=<content hash>` (`npm run stamp`; a unit test enforces all
  three), so a new page can never run against a stale cached module. Mixing the two once left the
  app stuck on "Loading…" (missing export → module never ran). The hash is computed with
  LF line endings so Windows checkouts and CI agree.
- The main screen's footer shows "Version <date> · <hash>": a hash of the shell files
  (`index.html` without the version, `core.js`, `setup.js`, `sw.js`, `manifest.json`) and the
  date `npm run stamp` last changed it (a unit test enforces the hash), to tell whether the
  installed app has updated.
- If the module has not started within 5 s, the page shows "The app failed to start" with a
  Reload button instead of staying on "Loading…".
- Polling pauses while the page is hidden (browsers throttle background timers
  anyway); the `visibilitychange` refetch covers returning to the app.

## iOS app (Phase 1, 2026-10-19; Phase 2, Live Activities, 2026-10-20; Phase 3a, leave cards, 2026-10-20; Phase 3b, widget, 2026-10-26)

A native shell around the web app, for what a Home Screen PWA can't do (Live Activities,
widgets; APNs instead of Web Push). Plan for the later phases (leave-time Live Activity, widget): `IOS.md`.

- **Shape:** Capacitor 9 (WKWebView + plugins; SwiftUI entry point, `App.swift`), project in `ios/`. The WebView loads the live site
  (`server.url` `https://t-minus.lucasp.net` in `capacitor.config.json`; staging by a switch, see "Staging"), so pushes to `main`
  update the app with no new build; `SERVER_API` stays `/api` (same origin, no CORS). The app has
  its own `localStorage`: trips move with setup's Export / Import. A bundled "Can't reach
  T-Minus" page with Retry (`ios/www/index.html`, `server.errorPath`) shows when the site doesn't
  load. The PWA stays supported (Android, browsers); on the author's iPhone the app replaces it
  (two subscriptions would send every reminder twice).
- **Native code (thin):** `AppDelegate` forwards the APNs registration to Capacitor's
  PushNotifications plugin (`presentationOptions` banner, sound, list: alerts show with the app
  open); `TMinusPlugin.keepAwake({ on })` sets `isIdleTimerDisabled`, registered by
  `MainViewController`; `Observability` starts Datadog RUM from `AppDelegate` and WebView
  tracking from `MainViewController` (see Observability). The web side of push, screen-on and the app log: Notifications, "In the iOS
  app"; the server side: Notifications, "APNs".
- **App:** "T-Minus" on the Home Screen; "T-Minus Boston Commute" in App Store Connect and
  TestFlight ("T-Minus" was taken; "MBTA" left out, since the MassDOT license bars using its
  trademarks). Bundle ID `net.lucasp.tminus` (App ID with Push Notifications and Time Sensitive
  Notifications), SKU `tminus`, iOS 18, iPhone only. Entitlements: `aps-environment` production,
  time-sensitive. Location text for nearby stops and "near" trips; `ITSAppUsesNonExemptEncryption`
  false (no export-compliance question per build). Icon: `icons/icon.svg` at 1024 px, no alpha
  channel. Launch screen in the app's background colors (light / dark).
- **Project without a Mac:** generated by `npx cap add ios --packagemanager SPM` (runs on Linux)
  and committed; `npx cap sync ios` regenerates the gitignored parts (`ios/App/App/public`, the
  copied config) and `CapApp-SPM/Package.swift`. New files and build settings go in with the
  `xcodeproj` Ruby gem. `experimental.ios.spm.swiftToolsVersion` is `6.0`: `cap sync` writes
  `.iOS(.v18)` from the deployment target, which the default 5.9 manifest can't declare.
- **Builds:** `.github/workflows/ios.yml`, manual (`workflow_dispatch`), the `xcode-27` image (Xcode 27, which
  Capacitor 9 needs); free (public repo). `xcodebuild archive` is signed ad hoc (it carries the
  entitlements; automatic signing at archive time needs a development profile, which needs a
  registered device); `-exportArchive` with automatic signing and an App Store Connect API key
  (Admin, so Xcode creates the distribution certificate and profile in Apple's cloud) re-signs
  it; a check fails the run if the signed app lacks `aps-environment`; a second export uploads to
  TestFlight. Build number: the run number. Secrets: `ASC_KEY_P8`, `ASC_KEY_ID`,
  `ASC_ISSUER_ID`, `APPLE_TEAM_ID` (GitHub); the APNs key: Railway variables. On failure the
  Xcode distribution logs are an artifact.
- **Distribution:** TestFlight, internal testing (the author). A build expires 90 days after
  upload (build 2: 2026-10-19), so run the workflow before then if nothing native changed.
- **Deploys:** Railway's watch paths are an allowlist (`server/**`, the shell files, `basemap.json`, `icons/**`),
  so `ios/` and `capacitor.config.json` never trigger a deploy.

### Live Activity for tracked rides (Phase 2, 2026-10-20)

- **What:** every tracked ride ("I got on", detected boarding, a "Did you get on?" Yes) shows on the Lock
  Screen and in the Dynamic Island while it lasts, stop alerts or not (iOS Settings → T-Minus →
  Live Activities is the only off switch). Notifications are unchanged, "3 stops to …" included.
- **Card, 2026-10-31 (the build after 41; mockups accepted 2026-10-31):** the leave card's
  layout (`LeaveBody`), the same lines as the widget following the ride (`rideCardFields`,
  `core.js`): riding, "Get off in 5 stops · 9 min" (the countdown to the drop-off after the stop
  count), "Get off next stop · 2 min", "Get off here", "Get off in 9 min" without a stop list;
  the line "● Orange Line toward Oak Grove" with the trip's arrival ("arrive 7:21pm", the item
  the old card lacked; none while there's no connection, 2026-12-27); the connection "then ● Bus 132 6:38pm · 4 min to spare" ("· tight",
  "(missed 6:38pm)" amber; "No connection after 6:31pm"; the headline stays white while riding).
  The transfer: "Bus 132 in 6 min · 6:38pm", the line, the note "4 min to spare" / "tight" /
  "Missed the 6:38pm" (amber, the headline too; from 2026-11-08 and the build after 54, a missed
  or no connection is red, `late`, and tight stays amber). The final walk: "Arrive in 5 min · 7:21pm";
  then "Arrived · 7:21pm". The compact island: the mode emoji and "5 stops", "next", "here", or
  the countdown (no stop list, the transfer, the walk). The leave and walk cards also show the
  later legs ("then ● Bus 132"); the question reads "Did you get on? · left 6:15pm" with the
  arrival on the line. The old fields (`title`, `sub`, `next`) are still sent.
- **The drop-off while riding (2026-11-06, mockups accepted 2026-11-06; build 54):** the line
  names the drop-off instead of the headsign, which matters only before boarding: "● Orange Line
  to Malden Center" (`dropOff`; a commuter rail flag stop "to 🚩 Malden Center", the flag before
  the name so a long one can't cut it; without a stop list, the old line). The arrival moves to the third line:
  "then ● Bus 132 at 6:38pm" with "arrive 7:52pm" on its right (the spare is gone: the time is
  amber when tight, red when missed, `thenState`; "No connection after 6:31pm" amber, red from 2026-11-08 with `nextLate`), or
  "Arrive 7:21pm" alone on the last leg. The medium widget matches; the small one reads "● Bus
  132" / "to Washington St opp…" / "arrive 6:52pm" (the arrival amber or red). The app's timeline
  drops the ridden leg's "toward" line: its last row names the drop-off, once per surface.
  `nextWarn`, `headsign` and `right` keep their meaning for older builds.
- **Yes / Missed it (2026-10-31):** the question on the Lock Screen card, the expanded island and
  the medium widget has [Yes] (blue) [Missed it] in place of the legs bar (the widget: in place of
  its bottom row, the arrival moved to the line's end). Each is a link,
  `tminus://answer?a=yes|missed&dep=<s>` (the asked departure: the card's `askDep`, the widget
  entry's `dep`), that opens the app: the scene delegate hands it to `TMinusPlugin` (kept until the
  plugin loads on a cold start), whose `answer` event switches to the bell's trip and answers as
  the bar does when the question for that departure is open (`askAnswerMatches`: within
  `ASK_MATCH_MIN`, 5 min, of it); otherwise (closed, answered, another departure) "Question
  closed". The compact island and the small widget keep a plain tap (opens the app).
- **Legs bar (2026-11-13, mockups accepted; build 66):** the route map's look on a straight line (`LegsBar`, `RideViews.swift`).
  Transit legs only, joined with no gap, each as wide as its share of the riding time (at least
  8%), 5 pt in its route's color; the part ahead at 50% opacity, the part behind full (light and
  dark alike), the ridden leg advancing on its own (iOS's timer progress; the previews fill it
  statically). The timer bar masks the route color at the line's full 5 pt, its own track masked
  out (2026-11-14, build 70: the ridden leg had drawn taller than the others); its moving front
  edge keeps a slight rounding. Rings like the map's stops (`.map-stop`): the ends and a transfer
  large (radius 6,
  stroke 3, one shared ring at a transfer, in the arriving leg's color), the stops between small
  (radius 3.5, stroke 1.5), hollow and faded ahead, filled once passed; the card's own color
  fills the hollow centers (the island's black). A stop closer than 12 pt to its leg's
  start ring (while none is drawn yet) or end ring, or than 10 pt to the last dot drawn, is skipped
  (2026-11-17, 14 pt before, which hid Haymarket after State), as the map's `stopsToShow`. The start ring fills at the first
  departure, a transfer ring at the arriving leg's arrival, the end ring at the last arrival;
  the ridden leg's stops fill by the stops left (`stops`, so the dots agree with "Get off in 5
  stops": the stops between minus those still ahead), else by time; a done leg's are all filled,
  a leg ahead's none. Stops sit where their scheduled times fall in the leg (`legs[].at`, 0..1
  shares of dep → arr, one per stop between boarding and drop-off, 3 decimals; `tripStopShares`).
  One stop pattern per leg applies to every departure of it, so a short turn or an express
  variant can place a dot slightly off (the fill is clamped). No `at` (an older server, no stop
  list on the phone, an auto-bell the app hasn't opened since): only the end and transfer rings.
  The same bar on the expanded island and the medium widget. Payload: `legs[].at` is optional
  (older builds ignore it); a card state over 3,500 bytes (APNs takes 4 KB) loses every `at`
  (`fitCard`). Where the shares come from: "Legs bar stop shares" under Rate limits and request
  budget.
- **Bar before 2026-11-13:** segments with a 4 pt gap, a gray track, no rings.
- **Card before 2026-10-31** (`ios/App/TMinusWidgets/RideViews.swift`, in the app's light / dark colors with the
  route's color as the dot): the trip name; a headline like the ride card's ("Orange · 4 stops",
  "Next stop: get off", "Bus 132" in the transfer (sub line "Toward Malden · 8:02am · 3 min to
  spare", "· tight" in amber), "Missed the 8:02am · next 8:14am" in amber, "No
  connection after …", "Walking", "Arrived ~8:25am") with a countdown; the drop-off line with the
  time first ("Get off 8:24am at …", so a long stop name is cut, not the time); the next
  connection or "Arrive ~…" (amber when it warns, "· tight" / missed / none, via `nextWarn`; the
  headline stays white while riding a tight connection; until build 38 the line was always white,
  seen 2026-10-29); a progress bar with one segment per leg, sized by its riding time (at
  least 8%), filling on its own while ridden.
- **Countdown:** whole minutes, counted down by iOS without updates ("12 min", rounded down;
  a live date range from now in abbreviated minutes, as the leave card and the widgets; "12
  minutes" until the build after 38, committed 2026-10-30, not yet uploaded. Until build 35 a date
  formatted against the draw time, which didn't tick: seen 2026-10-29 as "Leave in 59 minutes"
  beside the compact island's live "55 min"), then "<1 min" from the last 80 s (`soon`
  in the content: iOS can't say "<1 minute" itself, and the times aren't accurate to the second;
  80 s leaves the server's 20-s poll time to deliver it before "0 minutes"; also shown past the
  time instead of "−1 minute").
  On the dimmed Always-On screen the Lock Screen card's headline drops the countdown and shows
  the time ("Departs 9:43am", "Leave 7:39am", "Get off in 5 stops"; "<1 min" kept): iOS dashes
  self-ticking date text at reduced luminance ("Departs in – min", seen 2026-11-05). From
  build 52.
- **Dynamic Island:** expanded content margins 24 pt at the sides, 14 top, 18 bottom (the
  defaults let the rounded corners clip the route label and the last line). Compact: the route's dot and label (`islandLabel`: "OL", "GL B", "132",
  "SL1"; 🚶 on the final walk), then the stops left, or the countdown when stops don't apply (no
  stop data, a transfer, the final walk); expanded: the trip name and "T-Minus" on top, then the
  Lock Screen card's body, same fonts (until build 35 the top row was the
  compact parts, "● OL … 8 stops", repeating the headline; seen 2026-10-29). The top row is inset
  10 pt more than the body on its outer sides: the corners beside the camera are rounder and
  clipped the "O" of "Office → Home" on build 38 (fix committed 2026-10-30, not yet uploaded);
  minimal: the route's dot.
- **Content:** `liveActivityState` (`core.js`) builds it for both the app (local updates) and the
  server (pushes), so both show the same; `RideState` (`ios/App/Shared`) decodes it (Unix seconds:
  ActivityKit would read a pushed Date as seconds since 2001; fields added later are optional).
- **Lifecycle:** the app starts it (`TMinus.liveActivityStart`; one at a time), updates it while
  open when the content changes, and ends it at once on Done, Cancel or a replaced ride. Its push
  token goes to the server with the ride, which pushes updates while the app is closed and an end
  with "Arrived ~<eta>" dismissed 5 min after the ETA (details: Notifications, "Live Activity
  pushes"). iOS ends any Live Activity after 8 h; rides end at 3 h.
- **Native pieces:** the widget extension `TMinusWidgets` (`net.lucasp.tminus.widgets`, embedded
  in the app; added with the `xcodeproj` gem; Xcode's automatic signing registered its App ID);
  `RideAttributes` (ActivityKit, the trip name) in both targets; `TMinusPlugin`'s
  `liveActivityStart` / `Update` / `End` and the `activityToken` event; `Info.plist`:
  `NSSupportsLiveActivities` and frequent updates.
- **Previews without a Mac:** every `ios` workflow run compiles the views for macOS
  (`ios/Previews/Render.swift`, `swiftc`) and renders sample states (light, dark, the island) to
  the `live-activity-previews` artifact; `upload` off renders only these. macOS can't draw the
  timer progress in a still image, so the previews fill the ridden segment statically.
- **Builds:** first on TestFlight as build 6; build 14 has the minute countdown and the
  proportional segments. The export check also requires the embedded extension.

### Leave cards (Phase 3a, 2026-10-20)

- **What:** a reminder set in the app (the bell) becomes a Live Activity at once (quietly; at its
  10-min heads-up when set more than 8 h ahead; 2026-10-24, no new build: web and server only),
  started by the server's push (push-to-start, iOS 17.2+) even with the app closed, in
  the ride card's layout. One card per reminder. iOS Settings → T-Minus → Live Activities off:
  notifications as before. The 10-min / 5-min / "Leave now" and moved-time notifications go to the
  card (as its alerts) while it has its update token; otherwise they are sent as before.
- **Content** (`leaveActivityState`, `core.js`; mockup accepted 2026-10-20): more than 60 min
  before the leave-by (`'early'`), "Leave at 7:39am" with no countdown, the first vehicle, "Arrive
  8:25am"; moved then: amber "Leave at 7:36am" with "Moved (was 7:39am) · arrive 8:25am", a
  quiet update; at 60 min a quiet update to the countdown. Then "Leave in 9 minutes"
  (counting down to the leave-by, "<1 minute" at the end), the first vehicle ("Bus 132 toward
  Malden"; its departure time only from the leave-by on, 2026-10-27), "Leave by 7:39am · arrive
  8:25am"; a moved leave-by in amber with "Leave by 7:36am (was 7:39am)"; "Leave now · departs in
  7 minutes" (amber, to the departure) with "Bus 132 toward Malden at 7:48am" and "Arrive
  8:25am"; "Departs in 2 minutes" (amber, to the departure; red from 2026-11-08, `late`: past
  the last chance), the same two lines;
  at the departure "Did you get on?" / "Bus 132 toward Malden left at 7:48am" / "Tap to answer"
  (island "Got on?"; tap opens the app), ended when answered or after 30 min. "Ride cancelled"
  / "Open the app for the next one.", dismissed after 2 min. The legs bar shows the trip, empty.
- **Walk margin** (`walkCardState`; the share page follows): late is decided from the unrounded
  difference. Spare time rounds down and lateness up: 40 s to spare is "0 min to spare", 20 s late
  "1 min late" (red), exactly on time "0 min to spare".
- **Dynamic Island:** compact: the route's dot and label, then the countdown alone, "9 min"
  ("<1 min" in the last 80 s; amber past the leave-by, red past the last chance, 2026-11-08; the
  walk card's in white, red when late (amber in build 54 and before): it
  counts down to the departure, not a walk), or the word when there's none ("Leave 7:39am" early,
  "Leave now", "Got on?"); expanded: the card. 2026-10-29: "Leave 28 minutes" stretched the
  island across the screen, hiding the clock, so the word moved to the expanded view and the
  countdown got a fixed width (sized for "59 min") so the island doesn't resize as it counts
  down. It ticks on its own (iOS 18's live date range in abbreviated minutes); it may differ
  by a minute from the other surfaces' (seen once: 40 vs 39), accepted.
  (Before 2026-10-24 the walk card showed a walking figure, which read as "walk 10 minutes".)
- **Layout (2026-10-29, build 35; the phone showed three surfaces disagreeing, mockups accepted):**
  the leave and walk cards follow the medium Home Screen widget, on the Lock Screen and in the
  expanded island alike: the trip name and "T-Minus" (muted); "Leave in 28 min · 7:39am" (a live
  countdown, "1h 14m" an hour+ ahead instead of "Leave at", "<1 min" at the end; the time
  smaller); "● Bus 132 toward Malden   arrive 8:25am" ("→" where "toward" doesn't fit; the
  arrival never cut); a note only for extra state ("Moved (was 7:36am)" amber, the walk card's
  "At the stop ~7:45am · 3 min to spare", "Open the app for the next one."); the legs bar. Past
  the leave-by: "Departs in 7 min · 7:48am" (amber; red past the last chance, 2026-11-08), no
  "Leave now"; the walk card the same (red when late). "Did you get on?" / "● Bus 132 toward
  Malden   left 7:48am"; "Missed · left 7:48am" (muted by its `gone` phase from the build after
  54; amber before);
  "Ride cancelled" (no vehicle line). The expanded island's top row is the trip name and
  "T-Minus" (it repeated the route and the countdown or time beside the headline). Compact
  island: "🚶 28 min" to the leave-by ("🚶 7:39am" an hour+ ahead), the vehicle's emoji past it
  ("🚌 7 min" amber; `modeEmoji`: 🚌 bus and Silver Line, 🚇 Red / Orange / Blue, 🚊 Green and
  Mattapan; the walk card too), "Got on?", nothing once missed or cancelled; fixed width (sized
  for "🚌 59 min"). Emoji only there. The state adds `head`, `countTo`, `headTime`, `long`,
  `headsign`, `right`, `note`, `emoji`; builds before 35 ignore them and keep the layout above.
- **Walk card:** "Leaving now" / "At the stop" with the bell mark its reminder `started` (without
  the bell, a reminder is deleted with `?reason=started`) and the app takes over the card (`TMinus.liveActivityList`, by `reminderId`): "Departs in 6
  min · 6:15pm" (`head`; builds before 35 show the `title` "Bus 132 in 6 minutes"), "At the stop ~7:45am · 3 min to spare" ("since 7:45am" once arrival is recorded: the tap, the geofence or GPS, not the estimate passing, 2026-11-10; "2 min late" in
  red, 2026-11-08; amber in build 54 and before), "Arrive 8:25am" (`walkActivityState`; on both cards "~" only when a leg is a headway estimate), updated by the app while open, no alerts.
  A missed departure turns it into the boarding question (app and server). Boarding ends it just before the ride card starts; Cancel or the vehicle leaving end it. Opened mid-walk, the app keeps the card until its first fetch has the rows (it ended the card at once, its ride not found in the empty rows, 2026-11-12). Known
  limit: with the app closed it isn't updated (stale 2 min after its countdown; ended at the next
  open).
- **Late bell (2026-10-30; seen 2026-10-29: belled at 12:18 for a 12:16 leave-by, nothing
  came):** the bell is offered until the departure, and so is its reminder: past the leave-by the
  app posts it with the ride's departure (`dep`), accepted until then and marked `late`. A late
  reminder never sends "Leave now"; with a start token and 80 s or more left (`LIVE_SOON_MS`) the
  server starts the leave card quietly at "Departs in 8 min · 12:27pm" (start alert "Departs in 8
  min · <trip>", no sound), then the card follows the row as after "Leave now" (back to "Leave
  in" if a delay puts the leave-by ahead again) and the departure asks "Did you get on?". Under
  80 s, or without a start token: only the question. Undo of a start and new start tokens also
  count until the departure. Web and server only (build 38 has everything).
- **Walk card without a leave card (2026-10-30):** "Leaving now" / "At the stop" with the bell
  and no card to keep (the server's start failed or never came): the app starts the walk card
  itself (`liveActivityStart`, no reminder id), updated and ended as the adopted one; the ride
  card's start replaces it at boarding.
- **Bell off** ends the card (the app and the server); cards whose reminder is gone are ended
  when the app opens (their token may never have reached the server).
- **Native pieces:** `RideAttributes.reminderId` (set on server-started cards; app-started ride
  cards have none, and starting a ride card ends only ride cards); `RideState.island` (the
  island's word) and `join` (" " in "Leave in 9 minutes"); `LiveActivityObserver` (App target,
  started at launch, also in the background launch after a start push): keeps the push-to-start
  token (`TMinus.liveActivityStartToken`, the `startToken` event) and sends each leave card's token
  to `PUT /api/reminders/<reminderId>` (`server.url` from the bundled Capacitor config, 3 tries).
  Builds without these methods: the app posts reminders without a start token, nothing logged.
- **Previews:** the `ios` workflow also renders `leave-card-<theme>.png` (every state, the early
  "Leave at" ones included, and the island; the compact islands are picked by name).
- **Build:** TestFlight build 15. Only the phone tests push-to-start and the background token
  send.
- **Cancelled (2026-12-26):** "Ride cancelled" on the card with the next ride's line, ended 2 min
  later. A walk card the app started itself shows it and is ended by the app: it is stored
  (`t-minus:cancelled-cards`, `{ id, cancelledAt }`) and ended on the first render or launch 2 min
  on, so a suspended or closed page doesn't leave it; it doesn't stand in the way of a new card.

### Swiped-away cards (2026-11-03)

A card that is gone (swiped away; also ended by iOS) still has its push token, and APNs accepts
pushes to it: the leave card's heads-ups went out as card alerts nobody saw (2026-11-03, a card
the app had ended at launch: no notification at all that morning). So:

- **Detection (native, the build after 46):** `LiveActivityObserver` watches every card's state;
  `.dismissed` (not for cards the app ended itself, `liveActivityEnd`) is recorded for the web app
  (`TMinus.liveActivityDismissed()` → `{ activities: [{ id, reminderId }] }`), and a leave card's
  goes to the server as `PUT /api/reminders/<id> { cardDismissed: true }` (retried like its
  token). Cards gone while the app wasn't running count at its next launch (the cards it saw are
  kept, `knownActivities`). A new leave card for the same reminder clears its record.
- **Server:** `cardDismissed` marks the card gone (`card: { tried, dismissed }`): the reminder's
  next steps (heads-ups, "Leave now", "Did you get on?") are notifications, and the card isn't
  started again by itself. Pending notifications shows "card dismissed".
- **"Show again":** on each open (launch, return), a toast "Lock Screen card closed · Show again"
  while the card still applies: the ride's card while riding (also on build 46: an update that
  finds no card marks it `gone`, and later updates stop), or the belled ride's leave card before
  its departure (not once the trip started). The ride card: a new one from the app. The leave
  card: `PUT /api/reminders/<id> { restartCard: true }` → a new start push at the next check
  (past the leave-by, as a late bell's card); 409 while asking, after "Leaving now" / "At the
  stop", or without a start token.
- **Ended cards count as dismissed** (the native code can't tell a swipe from an end by push or
  by iOS), so the ride card's toast needs its ride to be on: the ride's trip still has that ride
  and it isn't done (`activityRideOn`). Otherwise the card is ended and forgotten, with no toast.
  Only the shown trip's ride was pruned, so last evening's ride on the other trip stayed stored,
  and its server-ended card came back each morning as "Lock Screen card closed" (2026-11-13;
  leftover rides are cleared too since 2026-12-23, "One trip at a time").
- A swipe is for that ride only: the next bell or ride gets its card.

### Boarding from location (2026-11-06)

The iOS app can tell from the phone's location which vehicle the rider got on, a missed one, and
getting off (`core.js` "Boarding from location", `BoardingLocation.swift`). The PWA doesn't.

- **Setting:** none since 2026-11-10 (the "Detect boarding with location" toggle is gone; its
  `t-minus:boarding-location` is ignored). Detection runs whenever Location is While Using or
  Always: the page sends `boardingSetting({ on, defaults })` from the location status at start,
  when it changes, and on return to the app. While Using: GPS after "Leaving now" / "At the stop"
  only. Always: also the stop's geofence. Location off or not asked: no detection. Only setup's
  Permissions "Allow" (While Using, then Always) and the route map's locate ask for Location; the
  hint under Location says what each level does ("Permissions in setup").
- **At the stop (Always):** a belled ride's boarding stop gets a ~100 m geofence
  (`GEOFENCE_METERS`), counted from leave-by − 15 min (`GEOFENCE_BEFORE_MIN`) to the departure +
  `ASK_MINUTES`. Only an entry from outside counts (inside when it starts, e.g. home next to the
  stop, doesn't). An entry marks "At the stop" (`geofenceEntered`, the same state as the tap, so
  boarding is assumed at the departure as today; toast "At the stop (location) · Undo").
- **At the stop (GPS, While Using, 2026-11-10):** while walking after "Leaving now", two
  consecutive usable fixes (accuracy ≤ 50 m) within 50 m of the boarding stop
  (`ARRIVE_STOP_METERS`) after a usable fix outside it (starting next to the stop doesn't count)
  mark "At the stop" at the first of the two fixes (`gpsArrival`). It replaces the estimate,
  earlier or later (a ride between the two becomes reachable, or missed). Same state as the tap,
  toast "At the stop (location) · Undo"; once per walk (an Undo isn't taken again, sig
  `arrive:<at>`). The web app without the iOS app keeps the estimate until the tap.
- **GPS:** high accuracy, in the background too (the blue indicator), from "Leaving now" /
  "At the stop" (tapped or the geofence) until the ride is over or its last walk starts
  (`boardingWants`). A ride without either (the bell's question answered Yes, "I got on") isn't
  followed.
- **Matching** (`matchVehicle`): the leg's vehicles that left in the last 15 min or leave in the
  next 30 (the planned one, earlier, later), their positions from `/vehicles` (route and
  direction, every 10 s through the proxy). A vehicle that stays within 75 m of the phone
  (`MATCH_METERS`) for 2+ position updates over 30 s (bus) or 60 s (train: positions update every
  15–35 s), while the phone is 100 m+ from the stop, is the one boarded. Two trains side by side at
  Oak Grove (11 m apart) differ only once one leaves: the one leaving with the phone. A stopped
  train's position can be minutes old: positions are deduplicated by update time and compared
  with the phone's fix at that time (within 20 s). Fixes worse than 50 m are ignored; no fix
  (underground) is no verdict: today's behavior applies.
- **What a match does** (each with Undo; an undone verdict isn't applied again):
  - Boarding is still assumed at the departure. A match within 10 min of it confirms it
    (nothing shown) or switches the leg (`switchLeg`, later legs re-planned): "On the 7:26am
    Orange, not the 7:32am · Undo". At the first leg and at each transfer.
  - Missed: the planned vehicle 200 m+ past the stop after being at it, the phone still at the
    stop: `missLeg` (first leg: back to "At the stop", the next departure; a later leg: its
    next vehicle) and "Missed the 7:08am Bus 132 · Undo".
  - Got off (once matched): the vehicle 150 m+ from a phone that is still or walking, for 2
    updates. At the planned drop-off of an earlier leg: that leg's `off` time, the transfer
    starts ("Got off at Oak Grove"). At the last drop-off with a walk after: `off`, the walk
    starts at once and GPS stops ("Got off at State"); the ride still ends at the arrival + the
    walk. Without a walk: the ride ends ("Got off at State · ride ended"). Anywhere else: the ride
    ends ("Got off · ride ended").
  - A leg's `off` ends it in `ridePhase` (also on the server, which stores legs as posted, and
    in the widget's state). Older builds ignore it.
- **The app closed:** the native code runs core.js's `nativeBoardingStep` in a JSContext (a
  geofence event can relaunch the app without its page). The page arms it (`TMinus.boardingArm`:
  `boardingSession`, the trip and its id (`tripRef`; the geofence is `tminus-stop-<tripRef>`), its en-route state, the cards, the bell's reminder and window,
  never a position) whenever that changes, and sends `CORE_JS`, the URL of the `core.js` it
  imports (stamped with its hash): the native code fetches it when it changed, strips `export`,
  and keeps a copy for relaunches. An auto-bell's leave card starting with the page closed arms
  it from the server's bell (`POST /bells`, with the page's last trips and subscription). With
  the page closed, the native code also boards at the departure (as the page does) and keeps the
  server and the card in step: `PUT /reminders/<id> { started }` at the geofence, `POST /rides`
  at boarding with the leave card's token (it becomes the ride card: iOS doesn't let an app start
  a Live Activity in the background), `PUT` / `DELETE /rides/<id>` after a switch, a miss or
  getting off, and quiet card updates (no alert), and the widget's followed state (2026-11-14:
  `Widget` below, "With the app closed"). With the page open, the page does all that
  itself.
- **The page:** a start on a trip while another is under way asks first ("One trip at a time").
  The `boarding` event (or, at an open, `boardingPending`) gives the latest action;
  it applies when computed from the trip's current state (or the one before earlier actions taken
  while closed: `boardingBase`), while its ride is still on, with its toast for 5 s and Undo
  (`boardingUndo`).
- **Privacy:** coordinates and distances stay on the phone: none in requests (the queries carry
  route, direction and stops), RUM, traces or the server's app log. They go only to the
  on-device log: setup's "Boarding log" (7 days, newest first, Copy).
- **CI:** an `ios` run with `upload` off also compiles the app target (the only Swift compile
  check; no `swiftc` in the cloud sandbox).
- **Cancelled (2026-12-26):** with the app closed, the native step doesn't board a cancelled
  target: it drops it, goes on to the next ride and hands the page the cancelled one with the
  change. It keeps the trip id, so the schedule's copy isn't taken up again. The page's own list of
  cancelled first vehicles goes with the session (`dropped`: trip id and departure); re-arming adds
  to the engine's list, and each entry is forgotten 30 min after its departure.
- **The ride as re-planned (2026-12-27):** the engine keeps it in its session (`planRide`), as
  the server does, so a later look still finds the rider on the replacement. The page is told only
  with a change of the engine's own, which it accepts from the state it armed (`armed`).

### Permissions in setup (2026-11-10, build 58)

The iOS app shows its permissions on their own setup screen, "Permissions" under More (the PWA
shows none of it). The row on the list says "All on"; in amber what is off ("Location off"), or
"2 off" when several are; else "Not set" when one has not been asked yet
(`permissionsSummary`).

- **Rows:** Notifications (On, Off, or "Allow" while iOS hasn't asked: the bell's prompt and
  registration, so the first bell won't ask again), Live Activities (On / Off), Location (Always,
  While Using, Off, or "Allow": While Using, then Always), Precise Location (On / Off; "—" while
  Location isn't allowed). Off values are amber and bold (a setup warning, not a ride state).
- **Location hint** under its row: not asked, "Lets T-Minus tell which bus or train you got on.
  Your location stays on this phone."; While Using, "Detects arriving at the stop after Leaving
  now, and which bus or train you got on. Allow Always to detect arriving at a belled ride's stop
  without tapping Leaving now." (2026-11-10, with arrival from GPS); Always, "Detects
  arriving at the stop of a belled ride, which bus or train you got on, and getting off."; Off,
  "Location is off for T-Minus."
- **"iOS Settings ›"** at the end: the app's page in iOS Settings (`TMinus.openSettings`,
  `UIApplication.openSettingsURLString`). There are no toggles of our own for permissions.
- **States:** `TMinus.permissionsStatus()` → `{ notifications: 'authorized' | 'denied' |
  'notDetermined' | 'provisional', liveActivities, location, precise }`, read when setup opens and
  on return to the app (from iOS Settings: the rows, the boarding setting and the bell's
  permission update). A build without it has no Permissions row.
- **"Settings" on toasts:** a toast whose error is "notifications are off for this app in
  Settings" (the bell, the test notification, stop alerts, auto-bell) offers "Settings" instead of
  Retry, and the route map's locate refused shows "Location is off for T-Minus · Settings" (the
  toast sits above the map sheet). In the app with these methods only; elsewhere Retry, and the
  map only says "Location off".

### Widget (Phase 3b, 2026-10-26)

- **What:** "Leave times", the shown trip's next leave-bys on the Home Screen (small, medium;
  large from 2026-11-13, below); mockups accepted 2026-10-26. Tap opens the app. The Lock Screen sizes (rectangular, inline,
  circular) were removed 2026-10-31 (the build after 41): the leave, walk and ride cards are the
  Lock Screen's, kept current by pushes, where the widget lagged them within iOS's reload budget
  (seen 2026-10-27 and 2026-10-29).
- **Legs bar (2026-11-13, build 66):** the medium size draws the cards' bar under a followed ride's lines
  (not the leave times, not "Did you get on?"). The answer carries the ride's `legs` once
  (`[{ color, dep, arr, at? }]`, Unix seconds) and its entries say `bar` (and `stops`, the stops
  left, while riding); the bar is drawn at the entry's own moment (entries change at each stop
  and leg), the ridden leg advancing by its timer. `WIDGET_LEG_KEYS` carries `at`: the app's
  stop shares reach the server's rows by position (`widgetFollow`).
- **Following the ride (2026-10-31; CLAUDE.md "UI rules": one answer):** the widget shows what
  the app follows (`widgetState`, the one en-route state: a ride first, then the boarding
  question, "Leaving now" / "At the stop", the bell; states over by the clock come last, so a
  finished ride doesn't hide a live bell), on that state's trip whatever the trip
  choice: the belled ride only (its leave-by, then "Did you get on? · left 6:15pm" for
  `ASK_MINUTES`); walking, the walk card's "Departs in 6 min · 6:15pm" with "At the stop ~6:13pm
  · 2 min to spare" (red when late, 2026-11-08; amber before); riding, the ride card's lines (Live Activity above): "Get
  off in 5 stops · 9 min", the line with the arrival, the connection on its own line on the
  medium size (the arrival on the small one amber when it's tight, red when missed or
  none, `thenState` / `thenLate`); the transfer, the
  final walk, "Arrived" for 5 min; then leave times. The request carries the state (the trip's
  id, the kind, the at-stop time, the target's key and legs, the question, the
  ride's legs with their trip ids, times to the minute so polls don't rewrite it); the app
  rewrites it when the state changes. The server applies the app's rules (`widgetFollow`): a
  walking target that leaves boards it if the at-stop time was in time, else asks (pinned) or
  drops it; each state ends as in the app (30 min after the tap, `ASK_MINUTES`, 5 min after the
  arrival). A ride's legs are refreshed by trip id (`trackLegs`), a missed connection re-planned
  (`transferOutlook`), and the ridden vehicle's stops read (`rideStops`, 1 request); the answer
  has an entry per minute and per predicted stop (a stop counts until 30 s after its predicted
  departure, `last`, as `rideStops` keeps it for the cards and the island; 2026-11-14: dropping it
  at its arrival showed one stop fewer than the island, "8 stops" against "9") and asks
  again every 5 min, at each stop once 3 are left (the same moments), and at each leg's departure and arrival.
  Entries carry their own `long`, `headsign`, `color`, `arrive`, `note`, `then`, `thenText` and
  `thenWarn` (row -1).
- **With the app closed (2026-11-14, the build after 67):** the page is the one that writes the
  request, so a ride that native boarding started with the page closed left the widget on the bell
  (then "Did you get on?", then leave times) until the app was opened. Now each change native
  boarding makes (at the stop, boarded, another vehicle, missed, got off, the ride's end) replaces
  only the stored request's `state` (`closedAppActions` → `{ type: 'widget', state }`, as
  `widgetState` would write it; null: leave times, also for a state with no ride or target, which
  the server would refuse) and reloads the widget, only when the state the widget reads changed.
  The page stays the writer while open. Known gap: that state carries no stop shares (`at`), so the
  legs bar has no stop dots until the app is opened.
- **Cancelled connections** (2026-12-26): the request's legs carry `cancelled` (and the state's
  `ride.cancelled` notes), and `planRide` on the server re-plans them the same way. While the
  server follows the ride, the state also carries its record's id (`rideId`), and the server
  answers from the record (the same boarding and legs only), so re-plans made while the app was
  closed show (2026-12-27).
- **Which trip:** the main screen's choice without the location match (`shownTrip`, `core.js`):
  the one-off trip unless another was picked by hand since, the manual pick until the next window
  start, the trip whose window contains now, else the last used.
- **Data:** the app writes the widget's request (`widgetRequest`: the trips with the one-off last,
  the stop slack, the one-off's time, the manual pick, the last used) to a shared keychain item
  (group `<team>.net.lucasp.tminus.shared`, `TMinus.widgetSave`) when it changes, which also reloads the
  widget. Each reload posts it to `POST /api/widget` (stateless; validated like reminders' trips),
  which picks the trip and times it with predictions and schedules through the shared cache (the
  timing leg from schedules, `scheduleTimingLeg`; 6 upcoming rows, missed ones left out; once
  today's service runs out, the next service day's first rows): 2 MBTA requests per transit leg
  (+1 per leg late at night), fresh copies only. The answer (`widgetView`) is text, not times to
  format: `rows` (one line each) and `entries`, each shown from its `at`.
- **Entries** (2026-10-27: the leave-by, then the departure, as everywhere; CLAUDE.md "UI
  rules"): per row, more than 60 min before the leave-by "Leave 5:12pm" with no countdown (a
  next-day row: "No more today" / "First 5:12am"); then "Leave 7:42am" / "in 9 min", one entry a
  minute (rounded down like the page's; iOS's own countdown formats can't say "9 min"); from the
  leave-by "Departs" / "in 7 min" (amber; from the last chance red, `late`, 2026-11-08: an entry
  at the last chance, the same countdown) until the departure (2026-10-29: no "Leave now" until
  the last chance, as the leave card; the circular size shows "7m", not "now"); then the next row. Past the leave-by the vehicle line gets the departure ("Bus
  132 → Malden at 7:48am") and the medium's first row shows it in amber. Entries run 2 h ahead at most;
  past the last one (`end`), "Open T-Minus" / "for new times". No trips: "Plan a trip in
  T-Minus"; no rows: "No more today".
- **Sizes (before 2026-10-29; Lock Screen sizes until 2026-10-31):** small: the trip name, the title and countdown, the first vehicle ("Bus 132 → Malden") and
  the arrival; medium: the countdown only (`head`: "Leave in 9 min", "Leave in 1h 06m" an hour+
  out, "Departs in 2 min"; the leave-by isn't repeated), then the
  entry's row and the next two in one format (leave-by, "Bus 132", "arrive 8:37am"; no headsign or
  weekday, 2026-10-29; "~" on a headway
  estimate; build 25 shows the small's title and count instead; only the route column gives way,
  shrinking then truncating, so long text can't widen the view and clip both sides, as late-night
  "Thu" times did on build 26); rectangular: the name, "Leave
  7:42am", "in 9 min · Bus 132" (past the leave-by: "Bus 132 at 7:48am"; no headsign); inline: "132 Leave 7:42am" (the time, not the
  countdown); circular (2026-10-26, after the phone showed a bare "38 / 132"): "38m" over "Bus
  132" ("Orange" for the Orange Line) in a ring, open at the bottom like the system's gauge, full
  an hour before the leave-by and empty at it (drawn by hand so the previews show it); the time
  with no ring more than an hour out; past the leave-by the minutes to the departure ("7m").
- **Reloads:** at the answer's `refresh` (10 min, or the next leave-by or last chance if sooner;
  iOS's budget is roughly 40-70 a day), and from the app: when it rewrites the request, when its
  shown next ride's leave-by, departure or arrival changes (to the minute), and on each return to
  the app, so the widget doesn't lag the app's live times. A failed request keeps the last
  answer (saved in the widget's own storage) and retries in 10 min.
- **Native pieces:** `LeaveWidget` (+ `LeaveWidgetViews`, SwiftUI only) in `TMinusWidgets`;
  `WidgetData` (the answer's Codable shape, the keychain item, the timeline) in both targets; the
  keychain group in both targets' entitlements (the `ios` workflow fails without it in the signed
  app or the extension). Keychain sharing, not an App Group: the CI's API key can't register App
  Groups (401 on `/appGroups`); profiles already allow the team's keychain groups. Builds without
  `widgetSave`: nothing written, nothing logged.
- **Home Screen layouts (2026-10-29, build 31 on; the phone cut "Orange → Forest H…"):** small:
  the trip name, the countdown ("Leave in 5 min"; "Departs in 2 min" amber past the leave-by, red past the
  last chance), its
  time under it ("12:17am", the leave-by; "12:20am", the departure), then ● "Orange Line" and
  "toward Forest Hills" on up to two lines; no arrival. Medium: "Leave in 5 min · 12:17am", ●
  "Orange Line toward Forest Hills" ("→" where it doesn't fit) with the first ride's arrival, then
  the next two rides (leave-by, arrival), naming their vehicle in short form only where it differs
  from the first's ("● Red → Braintree", a several-route leg's "Green D"). The answer adds per row
  `long` and `headsign` and per entry `headTime`; answers without them (and older builds, which
  ignore them) keep the layouts above. 2026-10-30 (the build after 38; the phone still cut "→ Oak
  Gr…" beside the arrival, and a differing next ride cut its own headsign): the medium shows one
  ride: the countdown with its time, ● "Orange Line toward Oak Grove" full width, and at the bottom
  its later legs in short form ("then ● Bus 132 · ● Red", cut at the end; none for a one-leg
  trip) with "arrive 7:21pm" (never cut). The answer adds per row `then` ([{ label, color }]). 2026-10-31: the small size adds the
  arrival under the direction (one line each); the medium size puts a note or the connection on
  its own line above the bottom row.
- **Large size (2026-11-13; mockups accepted):** a third size with one option, "Show" (long-press
  → Edit Widget; `AppIntentConfiguration`, the same `kind`, so placed widgets stay): "More rides"
  (the default) or "Trip timeline", for its leave times only; small and medium ignore it. Each
  state has the medium's caption and headline (same colors), then:
  - Leave times, More rides: the medium's lines, then "Later", the next 5 rides (leave-by, the
    vehicle in short form only where it differs from the first ride's, arrival).
  - Leave times, Trip timeline (and the bell's ride when it's the only row): the app's expanded
    row timeline without the Leave node (the headline has the leave-by): the first walk, each
    leg's boarding stop and drop-off with their times in a right-aligned column, the ride lines
    ("Bus 132 · 6 stops · 17 min", "toward Malden" under each), the transfer ("Walk 5 min · 4 min
    early"), the final walk, Arrive; "Next: leave 7:57am" under it when it fits, "Updated 7:33am"
    on the same line at the right (2026-11-17).
  - Badges (2026-11-17): each leg not yet boarded (leave times, the bell, walking, the question,
    the next leg in the transfer and while riding) carries the app's source badge in small caps
    ("SCHEDULED", "LIVE", "EVERY 6 MIN"; muted outline: the widget's theme has no green) beside
    its "toward" line, or its ride line without one.
  - Next ride (2026-11-17): the bell's leave and departs entries and walking say "Next: leave
    11:16am" under the timeline (the first catchable ride after the followed one in today's rows;
    `widgetNextRide`), or "Last ride today" when there's none and today's rows reach the end of
    service uncut (else nothing). Not on "Did you get on?" or once riding. "Updated 8:20am" at
    the right: the answer's time (`updated`), so a saved copy shown after a failed fetch keeps its own.
  - Walking, "Did you get on?" ([Yes] [Missed it] below), riding, the transfer and the final
    walk: the app's ride card timeline (en route: no first walk), with no vehicle line above it
    (the timeline names the vehicle): done steps dimmed, the current one bold (riding: the ride
    and its drop-off; the transfer: the walk and the next boarding stop; the final walk and
    Arrive), and while riding the vehicle just above the next stop (on the boarding stop's node
    until it leaves; never "At …": not known between reloads) and the stops left with their times
    (`shownStops`: all up to 5, else the next 2, "… N more", the stop before the drop-off). The
    stops left and the vehicle move on the entries the widget already has at each stop.
  - Arrived and the messages: the medium's layout. An answer without a timeline (an older
    server, a saved copy) also falls back to the medium's layout.
  - Each fact once: the timeline leaves out the time the headline names (the boarding stop's from
    "Departs in", walking and the question; the next boarding stop in the transfer; the drop-off
    while riding; Arrive on the final walk).
  - Too tall (3 legs, long names; `timelineVariants`): first "Next: leave" (or "Last ride
    today") goes, then "Updated", then the "toward" lines (the badges move to the ride lines),
    then the text is 10% smaller, then whole steps are cut, done ones first, then
    the upcoming ones nearest before Arrive, each run as one "⋯" row; never the current step or
    Arrive.
  - Data: the widget posts to `/api/widget?size=large&show=timeline|rides` (the same body) and
    keeps its own saved copy. The answer adds optional fields only then (other requests' answers
    are unchanged): `timeline` (core.js `widgetTimeline`: rows `walk` / `stop` / `ride` / `end`,
    text and times already formatted) on each leave row the entries show (with `show=timeline`)
    and on the view for a followed state, and per entry `tl` (`widgetTimelineMarks`: `done`, `current`, `hide`, and
    `along`, the stops left and the vehicle). 2026-11-17: ride rows' `source` (`sourceText`), the
    view's `updated` ("8:20am"), and in the bell's and walking states each entry's `nextRide`
    (not the question's); builds before these fields show none of them. Stop counts come from each leg's trip stop list
    (`tripStopsQuery`), the count kept on the server per trip, service date and stops (`legStopCounts`, up to 500;
    a failed fetch: minutes only, tried again at the next reload); "More rides" needs none.
- **Previews:** the `ios` workflow also renders `widget-<theme>.png` (the leave-time samples and
  every followed state, small and medium) and `widget-large-<theme>.png` (every large state, the
  overflow and the fallback; 2026-11-17 the badges, Next / Last ride today, Updated, their
  overflow, and old answers without them).
- A cancelled belled ride (2026-12-26): the widget shows leave times again; walking, the next ride
  (also when "Did you get on?" was open), for at most 30 min after the cancelled departure.
  The state's `bellId` (the reminder's id, with a bell and no ride) lets the server answer so also
  once the MBTA has dropped the record (2026-12-27). A bus known cancelled is left out of its times:
  that belled one, and the app's, sent with the request (`dropped`: `{ [trip id]: [{ tripId, dep }] }`,
  each until 30 min after its departure).
- A skipped drop-off (2026-12-26): the followed ride's entries show "Not stopping at …" in red, no
  countdown, until the old ETA.

## Commuter rail (2026-11-01)

Commuter rail (route type 2) is a mode like the others: setup's route and station lists, the
rail network (`loadRailNetwork`: canonical patterns, one per branch, all stops), nearby, and the
planner's network (`/api/plan`, `HOP_KMH` 60 km/h without a midday sample) ask for types
`0,1,2,3`. Its stations share the subway's parent ids (`place-north`, `place-sstat`,
`place-bbsta`, `place-mlmnl`), so transfers need nothing new. Excluded everywhere:
`CR-Foxboro` (Foxboro Event Service: stadium events only, fare class "Special";
`EXCLUDED_ROUTES`). The first-leg default list stays the subway (twelve lines would bury it);
commuter rail comes up by typing a station or line. All lines share one color, so a station's
next-leg groups are per line for commuter rail (`reachableFrom`), not per color, and a station
tapped in a group rides that group's line (`legBetween`'s `only`: North Station to Malden Center
is the Orange Line or the Haverhill Line, by the list it was tapped in). Setup's kept
copies are keyed `t-minus:routes:2` and `t-minus:rail-network:2` (the older, rail-only copies
are removed).

- **Timing:** not subway (`isSubwayRoute`): schedules until predictions appear (only for trains
  already given a vehicle, about 1-2 hours ahead), then live. The 6-hour schedule window and the
  next-day fill cover the long gaps (every 2 hours on weekends).
- **Two routes:** a trip can belong to two lines (a Franklin trip also on the Providence line);
  its records land on the same trip and stop in `mergeTrips` (counted once), and the vehicle is
  named by the leg's own route. `rideStops`, `tripStopCount` and the planner's sample skip the
  second copy.
- **Pickup and drop-off** (schedules' `pickup_type` / `drop_off_type`; predictions inherit the
  schedule's): 1 at the board stop (no pickup) or at the alight stop (no drop-off) leaves the
  trip out; 3 (tell the crew) is a flag stop: "Malden Center · Flag stop" (amber) in the
  timeline, "Haverhill Line · Flag stop" on the ride card. Commuter rail only.
- **Track:** the prediction's stop is the track's platform (`BNT-0000-05`, `platform_code`
  "5") once dispatch assigns it; until then the station's no-track stop (`BNT-0000`, `NEC-2287`),
  which is also what schedules name. A track counts only as a real-time assignment: the
  predicted platform has a code and the scheduled stop it replaces has none. Where the
  schedule's stop already is a platform ("Track 1 (All Trains)" at Malden Center) it's no news
  and isn't shown. Kept on the ridden leg once assigned (`trackLegs`).
- **Train number** (the trip's `name`, "2317"): the expanded row only.
- **Per-train alerts** (an alert whose `informed_entity` names a `trip`, "Train 2501 is 5-10
  minutes behind"): left out of the line's alert list (`filterAlerts`) and shown on that train's
  expanded row and, as the `note`, on the leave and ride cards while it's the belled or ridden
  train (another note, "Moved (was …)", wins). From the app's `/alerts` and from the predictions'
  `include=alerts` (`predictionQuery`; `/schedules` answers 400 to it), so the server needs no
  request of its own.
- **Track push:** a belled ride's track, from the reminder's own predictions (no extra polling):
  "Track 5" / "Now Track 7 (was 5)", body "Haverhill Line toward Haverhill at 7:48pm", kind
  `track`, tag `<key>:track` (a change replaces the earlier one, not the reminder). With a leave
  card it's the card's alert instead. Until the departure question; none while riding.
- **Requests:** none added; the leg queries ask for `platform_code`, the trip `name`, the
  pickup types and (predictions) the alerts as sparse fields.
- **iOS:** every new text travels in existing fields (`label`, `emoji`, `long`, `headsign`,
  `note`); no build needed.

Ferry (route type 4, deferred; checked 2026-11-01): predictions and vehicles exist while boats
run (East Boston, Charlestown; no vehicle label or occupancy), but ferry stops (`Boat-*`) have
no parent stations, so no link to the subway (Long Wharf to Aquarium would be a walk by
distance); most routes have no canonical pattern (only F6 and F7), so the rail network's query
would miss them; and the loop routes (F6, F7, F10) don't fit two directions.

## Auto-bell (2026-11-03)

A trip can be belled automatically on chosen weekdays: "arrive by 10:00am on Tue and Thu".

- **Setup:** the trip editor's Auto-bell sub-screen (its Options row is shown where the bell can
  notify: the server and push): a checklist of the seven days (Monday first) and "Arrive by". No
  days: off. Saved as the trip's
  `autoBell: { days: [2, 4] (0 = Sunday), arriveBy: "HH:MM" }` (`validAutoBell`). Setup's trip
  list adds "🔔 Tue Thu · by 10:00am" (`autoBellLabel`). Return trips don't copy it.
- **To the server:** `PUT /api/auto-bells { subscription, startToken?, stopSlackMinutes, trips:
  [{ tripRef, tripName, trip, autoBell }] }` (`autoBellTrips`; `tripRef`: the trip's id; at most 10), the phone's whole set
  (empty: none; Reset keeps the marker so the empty list still goes). The app sends it when it changes (stored as `t-minus:auto-bells`, with the
  subscription and the start token) and at least daily, at launch and on return, and 1 s after a
  changed setting in setup (the stop slack); from setup's Save of a trip it may ask for
  notifications. Stored per phone in the `auto_bells` table; a trip sent
  again with the same id keeps the day it last belled (`lastDate`; a row from before trip ids,
  with `index`, by its name), and its lookup (`pending`, done or failing) while its trip, days,
  time and stop slack are unchanged (the daily resend costs no MBTA request); otherwise the lookup
  is redone. The reply's `next: [{ tripRef,
  at }]` says when each schedule's next step (lookup or bell) is due; nothing reads it but the tests.
- **When** (2026-11-24; before then 2 h before the target, which left a 74-min trip by 10:30am
  belled at 8:30am, leave by 9:16am: 46 min), in two steps (`autoBellNext`'s `phase`), Boston time:
  - Lookup: `AUTO_BELL_LOOKUP_MIN` (240) before the target on a chosen day, not before 03:00 for
    a target from 03:00 on (the schedules before then are the previous service day's). Saved
    later than that but before the target: at once. Nothing is sent; the looked-up ride is kept
    as `pending: { date, leaveBy }`.
  - Bell: `AUTO_BELL_WARN_MIN` (60) before that leave-by; already past: at the lookup itself.
  - The server loop checks due schedules each tick. A row stored without `pending` is looked up
    when it comes due.
- **Which ride:** today's rows (as the widget's, 100 of them: 4 h of a 3-min headway; the 6-h
  schedule window reaches 2 h past the target) → the last arrival (`eta`, walk included) at or
  before the target, else the earliest after it, late in red (`autoBellRow`). At the bell it is
  picked again from fresh rows (live predictions): a leave-by moved earlier can leave under an
  hour. Then a reminder exactly as the app's bell posts it, marked `auto: { tripRef, dep, legs }`,
  with every heads-up (`autoBellHeadsUps`; the bell's own `headsUpsDue` would drop the 60-min one
  at exactly leave-by − 60): the leave card starts with "Leave in 60 min", then the other
  heads-ups, "Leave now", "Did you get on?". The MBTA failing at the lookup: tried again after
  `RETRY_MS` (20 s), doubling up to `AUTO_BELL_RETRY_MAX_MIN` (10) apart (`autoBellRetryAt`;
  `pending: { date, failed }` counts the failures); still failing `AUTO_BELL_FALLBACK_MIN` (120)
  before the target, picked and belled in one step, then (as the bell) tried every `RETRY_MS`
  until the target.
- **Not belled** that day: this phone already has a bell (one at a time; a manual bell stays),
  or rides that trip (by its id), both checked at the bell; or no ride at all (at the lookup or
  the bell); or its schedule was replaced or removed while the bell's check waited. Each is logged.
- **In the app:** `POST /api/bells { subscription }` lists the server's bells (`adoptBells`, at
  launch and on return; `tripRef: null` for one from before trip ids, deleted): each is pinned on its trip and kept as that trip's reminder, as if
  belled here; one already under way on that trip keeps its state and the server's bell is
  deleted. In the iOS app this runs before the launch's cleanup of leave cards whose reminder it
  doesn't know (2026-11-03: the auto-bell's card, started at 8:30am, was ended when the app
  opened); without an answer from the server the cleanup is skipped. It may sit beside a ride under way
  until the rider acts on one ("One trip at a time"). From then on it is a manual bell: it stays on its ride, a manual bell elsewhere
  replaces it, bell off cancels that day only.
- **Widget:** it follows the bell once the app has opened (its request comes from the app); the
  leave card shows it from the start.
- Deferred: skipping a day in advance (`TODO.md`).
- A cancelled auto-belled ride goes like any belled one (2026-12-26): the server's check reads the
  reminder's legs, the app adopts the bell and drops it, and `/bells` no longer lists it.

## Share my ride (2026-11-18)

A live, read-only page for one ride, for anyone with its link (no app, no account). The sender's
share sheet gets only the URL (`https://…/r/<id>`); the page says the rest.

- **Who can share, and when (bell first):** a belled ride (Share beside Tracking in the expanded
  belled row; the en-route bar is unchanged), walking after "Leaving now" / "At the stop" (a belled
  ride keeps its share) and riding (Share in the ride card's buttons, belled or not; gone once
  arrived). Rows without the bell have no Share; walking without the bell none either. While a link is
  live the button is green and reads "Sharing"; its tap opens a sheet (title "Sharing this trip until
  30 min after you arrive": "Share link again" (the same link), "Stop sharing", Cancel). The first share
  asks for "Your name" (optional; `shareName` in the config, also in setup's Ride settings; a blank name
  is kept: asked once; up to 40 characters, emoji sequences fine, no control characters: the dialog
  refuses them, and a saved name that isn't valid is dropped at load, not the trips). One share at a time: sharing again (any trip) ends the device's other link
  (`replaced`, once the new share is accepted: a refused POST leaves the live one). Hidden in the simulator (its server is in the page: a link to it can't be opened).
  The iOS app's WebView has `navigator.share`; without it the link is copied ("Link copied").
  A cancelled first share sheet ends the share again.
- **What the link follows:** the trip's ride, as the app's state changes (`followState`, the widget's
  `state` shape): a missed connection re-planned, "Different train?" / "Different connection?" picks,
  the bell moved to a later ride of the trip, "Leaving now" / "At the stop" after the bell.
  Ends at once: a cancel or bell off while Share is still waiting for the server (the new link is
  deleted and the share sheet doesn't open), "Missed it" (the question's, and the ride card's: the page says "Missed Bus 132
  7:36am"), the bell off, Cancel trip (its Undo resumes the link: the server revives an `ended` share
  within a minute), Stop sharing, Reset (Delete all trips and settings), a one-off trip's ✕ removal (Undo resumes), the shared trip deleted or
  its state without the bell or a ride, or the trip ended by tracking another one (a Replace, or the
  bell moved to another trip: "One trip at a time"). Ends later: 30 min after the
  arrival as tracked (`SHARE_AFTER_MIN`; the server times it in `shareLive` from the ride's live legs, so
  a late train keeps the link; at most 12 h from creation, `endsAt`). A state that simply goes away
  (the ride done, the question timed out) never ends the share: the server carries the page on by the
  clock, and the app forgets it (no more changes: a later ride of the same trip never reaches the old link). A one-off whose ride is over (removed by itself, or "Done") keeps its
  share: the app forgets it without a `DELETE`, and the server ends it 30 min after the arrival. No answer at "Did you get on?": the page assumes the rider is on board
  ("not confirmed") until the app says so, however long ago; "Missed it" ends it.
- A ride that can't be finished (no connection left, 2026-12-26): the page says so as its headline
  ("No connection after 7:31am", red, never "Arrived"; also while still on the vehicle before,
  2026-12-27), the link preview is the page's title and
  that line, and the share ends at the old ETA (no 30 min after).
- **The page (`share.html`, `share.js`):** "Lucas shared a ride" with a green Live pill (blank name:
  "Shared ride"); the route map (the trip's shapes, its stops, the MBTA positions of the ride's own vehicles only,
  the one ridden and those expected on the later legs, `ownVehicles`, 2026-12-22: an expected one shows once the MBTA
  lists it on that trip; never the phone's location, nothing stored; a follow button below back to the trip, 2026-11-19: while the
  rider is on a leg whose vehicle has a position, the bus or train glyph (`rideFollow`, "Follow Bus 132" /
  "Follow the Orange Line", filled while following) keeps the map on that vehicle's MBTA position per
  answer, at 400 m for a bus and 2 km for rail, then toggles the levels; tapped, never automatic; a
  drag, back to the trip or alighting ends it; a lost position holds the map; Route map "Follow your vehicle"); a ride card in the app's look: the headline
  "Arrives in 47 min · 7:57am" (rounded down, no "~": that marks a headway estimate; "Arrived 7:58am" after the arrival), the phase line
  ("Leaves at 7:30am for Bus 132 at 7:36am", "Walking to Main St @ South St for Bus 132 at
  7:36am", "On Bus 132 · 2 stops to Washington St opp Oak Grove Sta", "Changing at Oak Grove for
  Orange at 7:41am", "Walking from State"), a muted "not confirmed", and the timeline (read-only;
  the Arrive row has no time: the headline has it; the ridden leg's stops on its bar). Colors as the
  cards: green; amber (the bell past its leave-by, a tight connection); red (past the last chance, a
  late walk, a missed or no connection); the text color once arrived. Footer "Updated 7:10am · the link
  ends 30 min after arrival" (on a ride that can't be finished, only "Updated 8:20am": the link ends
  at the old ETA). It reads the server every 20 s while visible (only the newest look's answer counts: an older one
  arriving late is dropped) and words the answer every
  second (`shareView`, the one wording function: the server uses it for the link preview too). Ended:
  "This ride has ended" (an unknown or purged id the same; "Missed Bus 132 7:36am" after a miss), no
  map, no polling; after an end the rider can undo (Cancel trip, a one-off's removal: reason `ended`)
  the page asks on until an answer is more than a minute (`SHARE_RESUME_MS`, by the server's clock)
  past the end, so an Undo brings the ride back. Redrawn every second, it keeps keyboard focus on the
  same control (`data-focus`). The trip's name and its From/To are never sent (`shareTrip` allowlists the legs).
- **Link preview (Open Graph):** the server fills `share.html`'s `{{ogTitle}}` / `{{ogDescription}}`:
  "Lucas · arrives 7:57am" (blank name: "Shared ride · …"), "Live on T-Minus"; ended or unknown: "This ride
  has ended". `noindex` (meta and `X-Robots-Tag`), `no-store`, `no-referrer`, `x-frame-options: DENY`.
  The preview is a snapshot from when the link is fetched.
- **Why a separate page:** `index.html`'s module has dozens of load-time side effects (storage
  migration, native listeners, the service worker, RUM, timers) and reads the viewer's own `t-minus:`
  storage on the same origin. `share.html` imports `core.js` and `ui.js` (the timeline, route map
  widget and base map, moved out of `index.html`, DOM only) and links `app.css` (the page's whole style
  block). It has `<base href="/">` (the link's path is `/r/<id>`), no manifest, no service worker (the
  app's worker skips `/r/`), no RUM.
- **Server (`server/app.mjs`; SQLite `shares` table, memory store in the simulator):** a share is its own
  record (no push subscription needed): `{ id, owner, trip (shareTrip), state, name, slack, createdAt,
  updatedAt, endsAt, expiresAt, end }`. `id`: 16 random bytes, base64url (22 characters). `owner`: the
  hash of the device's secret (32 random bytes, `t-minus:share`'s `secret`, returned once by the first
  `POST`; every change carries it as `Authorization: Bearer`). Routes: `POST /api/shares`
  (`{ trip, state, name?, slack?, secret? }`, the state with the bell or a ride: `shareRequestError`),
  `PUT /api/shares/:id` (`state`, `trip` with the same legs, `name`, `slack`, `resume`: 401 bad secret,
  410 ended), `DELETE /api/shares/:id?reason=stopped|ended|missed&leg&dep` (idempotent),
  `GET /api/shares/:id` (public: the answer) and `GET|HEAD /r/:id` (the page). `GET` times the answer
  with the widget's code (`widgetDocs`, `followRide`, `shareFollow`): live `{ v, at, name, trip, slack,
  follow, walkAfter, names, counts, points, vehicles, mine }`, ended `{ v, at, name, status: 'ended',
  end }`; memoized 15 s per link (a look that was waiting on the MBTA when the app changed or ended the share
  is timed again, never written over the change); the MBTA down: the saved legs, moved on by the clock.
  The app sends a change only after its own `DELETE`s have returned (an Undo's resume can't overtake
  them). A `DELETE` the server didn't acknowledge (offline, 5xx) stays in `KEY_SHARE`'s `pending` and is sent
  again every 30 s until it is (404/401 settle it); an Undo drops it. Looks that arrive together share one
  timing of the answer (`shareInflight`; a change or end drops it); `GET /r/<id>` counts against the IP's
  and the link's limits, and over them serves the page with the plain preview ("Lucas shared a ride",
  "Live on T-Minus") without timing anything. Records are
  kept 24 h past the end, then pruned. A PUT or DELETE reads the record again after checking the secret. Limits: a link 120 looks and 20 changes a minute (429 with
  `retry-after`), 2000 live shares (503; ended records and those past their end don't count), 10 new shares an hour per IP (429), the IP's 30 a minute.
  A followed ride's state carries `rideId`: the page shows the server record's ride (never the id
  itself, which no public answer holds), and when the followed ride's record goes (5 min past the
  ETA, or with the push subscription or card gone), its shares keep the final ride (2026-12-27).
- **App (`index.html`):** `KEY_SHARE` `{ secret, share: { id, tripRef, sig, tripJson, sentAt, resume,
  retryAt } | null, pending: [{ id, reason, leg, dep, retryAt }] }`; `syncShare` (from each render) PUTs the changed state at most every 4 s, retries after 30 s,
  and ends the share where the rider does; `endShare`, `resumeShare`, `startShare`.
- **Request budget:** see "Rate limits and request budget".
- **Deploy:** the Railway watch paths (service settings, not the repo) must include `app.css`, `ui.js`, `share.html` and `share.js`, or a push touching only them doesn't deploy.
- **Known gaps:** native boarding with the page closed doesn't reach the share until the page opens (the
  page assumes boarding at the departure meanwhile); share tokens appear in request paths (traces); no
  Open Graph image.
- A share of a belled ride that is cancelled ends: "This ride was cancelled" (2026-12-26), by the
  app (`DELETE …?reason=cancelled`) or by the server's own look, also from its memory of the
  cancellation (the state's `bellId`, 2026-12-27).
- A skipped drop-off (2026-12-26): the page's headline and link preview say "Not stopping at …"
  (red, no phase line), and the link ends at the old ETA.

## Remaining unknowns

- Daytime Orange prediction horizon (only a late-evening sample was taken). The schedule
  fallback covers any gap.
- Weekend/holiday 132 schedules were not inspected; the app reads them from the API.

## Development

- Unit tests: `npm test` (runs `node --test test/*.test.js`; Node 24+): the pure logic in
  `core.js`.
- Browser tests: `npm run test:browser` (Playwright, Chromium only, phone viewport, New York time):
  `test/browser/*.spec.js` cover the main list, en route / ride card, setup (and its screens:
  `setup-screens.spec.js`), the planner,
  commuter rail, the route map, notifications and stop alerts, auto-bell, the MBTA proxy, RUM,
  the iOS app's web side, pull-to-refresh, the update check, accessibility (axe), and the
  service worker fallbacks. The app runs as is, served by `test/browser/server.mjs` (which can also
  fail, stall, or go down on purpose); MBTA requests are answered by a fake API
  (`fake-mbta.js`, over `sim-mbta.js`, which the simulator shares) from scenarios (trips with stop times, optional live delays, alerts) plus
  recorded route/stop lists for setup (`test/browser/fixtures/`, refreshed by
  `scripts/record-fixtures.mjs`). The page clock is faked; specs move it with `tick` /
  `tickTo`. The devDependencies are `@playwright/test`, `@axe-core/playwright` and the Capacitor packages
  for the iOS app (`npx cap sync ios`); the app itself has none.
- WebKit layout checks (2026-11-15): `npm run test:webkit` (CI job `webkit`, blocking) runs
  `test/browser/webkit-layout.spec.js` in Playwright's WebKit as iPhone SE (320 px) and iPhone 17
  Pro Max (440 px), light theme, through the same fake API. In each state (rows, expanded row,
  ride bar and card, setup, planner, picker) `layout-checks.js` fails on: horizontal overflow; clipped
  text (`scrollWidth` over `clientWidth`, or content spilling past an `overflow:visible` box);
  overlapping parts of a row; and tap targets under 44 x 44 px (the border box plus an absolutely
  positioned `::before`/`::after` hit area; an input inside a label counts as the label; a row's head
  button counts as the row). Exceptions: ellipsis on purpose (`.step.stop .n`, `.step.mid .n`,
  `.map-title`); hidden, `aria-hidden`, SVG and `.sr-only` elements; `.step.stop`, a reveal toggle for
  an ellipsized name, not an action. Touch targets under 44 px that have room get an invisible
  `::before` hit area no taller than the gaps around them; the rest are 44 px tall (ride bar, fields,
  checkboxes, links); `#rows` is a one-column grid
  with `minmax(0, 1fr)`, so a long stop name in an expanded timeline can't widen the list (it did at
  320 px). This is WebKit's emulation, not iOS Safari, with other fonts: checking on the phone via
  staging stays the final check.
- Push server: `test/server.test.js` (part of `npm test`) runs `server/app.mjs` against a fake
  MBTA, a recording sender, a temp store, and a fake clock. Locally:
  `npm --prefix server ci`, then `node server/main.mjs` with the env vars from
  `server/README.md` (`DRY_RUN=1` logs pushes instead of sending them).
- Local run: the push server (`node server/main.mjs` with the env vars from `server/README.md`)
  serves the app and `/api`; open `http://localhost:8790/`.
- Deploy: Railway redeploys on pushes to `main` that touch its watch paths.
- Icons: `icons/icon.svg` is the source; PNGs are rendered from it.

## Simulator (debug, 2026-11-15)

Share my ride is hidden while it runs: the server is in the page, so a link to it can't be opened elsewhere.

Pretend to be on a ride that isn't happening, on the phone: a virtual clock that can rewind and
fast-forward, fake MBTA data, the server's pushes and the boarding engine run in the page.
Grilled and mocked up 2026-11-14 (the bar and setup's card as in the mockups).

- **Start:** Setup › Developer › Simulator (a button: the card loads nothing until opened; opening
  setup costs no requests). Saved trip: a trip, a date (any; the next weekday by
  default) and one of that day's rides (from the date's real schedules: "7:46am Bus 132 → 8:02am
  Orange · arrive 8:26am"), started 15 min before its leave-by or at it. Test preset: one of the
  browser specs' situations (on time, a late bus with a tight connection, a missed connection,
  an earlier train, a cancelled train, a commuter rail track), with its own trip (the user's
  trips are hidden). Start reloads the page into the simulator, playing at 1×. In the simulator
  the card says it's running.
- **Leaving:** ✕ on the SIM bar reloads into the real app with "Simulator ended · Undo" for 5 s
  (Undo comes back paused at the same time); after that the simulator's data is deleted. It
  otherwise survives reloads and relaunches, coming back paused.
- **The clock (`sim.js`, a plain script before the app's module; inert unless
  `t-minus-simctl` says on):** replaces `Date` with a virtual clock and runs `setTimeout` /
  `setInterval` on virtual time, so the app's polls, redraws and timers follow it. 1×, 10×, 60×;
  intervals at most 4 times a real second (the redraw at 60×). Paused, `Date` stands still and
  timers run in real time (toasts hide, spinners spin); hidden, it pauses. Toasts always last 5
  real seconds.
- **The bar** (fixed at the bottom, dashed in the accent, above the map sheet, below toasts):
  the day and time with seconds, playing or paused, the speed; −5m, −1m, play/pause, +1m, +5m,
  the speed (1× → 10× → 60×). Open (▴): "Jump to" the current ride's leave-by, each departure
  ("Bus 132"), each transfer (its stop's short name, "Malden", else "Transfer") and the arrival
  (`simJumpTargets`; the current ride: the one ridden, else the belled one, else the target row,
  `simCurrentRide`); per leg of that ride "+2 min late", "Cancel", "Earlier one"; Location (Off,
  Home, Stop, On vehicle, Got off); "Pushes (N)" with the pushes sent so far.
- **Forward and rewind:** forward moves the clock (due timers fire at once). Back restores the
  latest snapshot at or before the target (`pickSnapshot`) and reloads, the clock at the target
  (playing if it was): snapshots are taken at the start, before every jump, at every change of
  the trip's step (`simPhaseKey`: tracking, leaving, at the stop, the question, riding leg i,
  transfer, walking, arrived), after a change or location, and every 60 virtual s while
  playing; the last 200 are kept. A snapshot holds the simulator's keys, the in-page server's
  store, the changes, the location and the pushes. The restored keys are written by `sim.js` at
  the reload, before the app reads them (the old page could still write until it unloaded).
- **Its own state:** the app's keys under `t-minus-sim:` (the config copied in at the start;
  setup edits change the copy), the rest in IndexedDB `t-minus-sim`. The iOS app's native side
  is off (as on the web: no Live Activity, widget, keep-awake or native GPS); RUM is off (the
  iOS app's native RUM keeps running). The real trips, bells, server entries and caches stay as
  they were.
- **Fake data (`sim-mbta.js`, shared with the browser tests' fake API):** schedules,
  predictions, a ride's stops, vehicles and alerts at the virtual time; stops, routes, shapes
  and the rail network go to the real MBTA (through the proxy; time-independent). Replay: a
  leg's whole service day of real schedules (`scenarioFromSchedules`) and a ride's full stop
  list, each fetched once when first asked for (so other trips, setup edits and after midnight
  work too). Trips are live from 60 min before their first stop (`liveWithinMin`); vehicles
  move between stop coordinates by time (`vehicleAt`) and go on past the last stop for 2 min.
  Changes (`applyTweaks`, a log replayed in order): "+2 min late" adds 2 min to every stop the
  vehicle hasn't passed (again for +4); "Cancel" skips the stops not yet passed; "Earlier one"
  adds a vehicle 3 min before (`EARLIER_BY_MIN`, more than `EARLIER_MIN`), predictions only.
- **The server in the page:** `server/app.mjs` (no Node imports; Node's hashing, gzip and file
  reads come from `server/node-deps.mjs`) on `server/memory-store.mjs`, the virtual clock and the
  fake data, polled every 15 virtual s; requests reach it through a small req/res adapter.
  Reminders, heads-ups, stop alerts, the boarding question and auto-bell run as in production;
  a push shows as a "SIM push · title · body" toast and in the bar's list (Live Activity
  payloads only listed). The planner's `/api/plan` goes there too (timed with the fake data);
  place search and "Show nearby" go to the real server.
- **Fake location:** Home (300 m north of the boarding stop), Stop (the current leg's boarding
  stop), On vehicle (the ride's vehicle), Got off (stays where it was: the vehicle's spot, else
  the drop-off). The page runs the native code's boarding engine (`nativeBoardingStep`) on these
  fixes, so arrival at the stop, the vehicle boarded, a missed one and getting off work, on the
  web too.
- A preset's cancelled stops answer `SKIPPED` with no times in a trip's own stop list too
  (`filter[trip]`), as in the leg predictions (2026-12-26); a scenario trip with `wholeCancelled`
  answers `CANCELLED` there.

## Auto-route with buses (phase 2)

Phase 1 (station to station on rail, in the browser) is in Setup view. Phase 2 adds bus stops
as From/To and buses as legs (built 2026-10-11; decided the same day):

- **Network data:** `/route_patterns` for every bus and rail route with
  `include=representative_trip.stops` (stops in order, names, coordinates), as the rail network
  already does. Bus routes have no canonical patterns (`canonical: false` on all of them, verified
  2026-10-11), so buses use the typical ones (`typicality: 1`): 334 of 582 patterns, covering
  all 152 bus routes (34 route/directions have more than one, e.g. branches); rail keeps
  `canonical: true`. One request: 3.0 MB (340 KB gzipped), 6,772 stops. No GTFS zip (24.6 MB,
  mostly per-trip stop times; a parser and a nightly job for data this needs only a little of).
- **Ride minutes:** representative trips have no current schedules (0 of 222 asked, verified
  2026-10-11), so run times come from one `/schedules` request for all routes on the next
  weekday, 11:00-13:00 (verified for buses: 10.6 MB, 416 KB gzipped, 5 s, 1,447 trips on 132 routes),
  `fields[schedule]=departure_time,stop_sequence`: per route and direction, the median minutes
  between consecutive stops over the trips that serve both. Routes with no midday trips (the 20
  peak-only and express ones) fall back to distance along the stops at a typical speed (bus
  ~13 km/h, light rail ~18, subway ~30).
- **Where:** the server (`transit` in `server/app.mjs`) builds the network on first use and daily
  after (3 requests: `/routes` types 0,1,3, `/route_patterns`, `/schedules`; `transitNetwork`)
  and keeps it in memory (~870 KB as JSON; built in ~0.6 s). A failed rebuild keeps the old network
  and retries in 10 min; a build without the ride-time sample (distance only) is retried in 10 min
  too; no network at all: 503. Endpoint (rate-limited like the rest of `/api`):
  - `GET /api/plan?from=&to=` (stop or station ids, up to 4 comma-separated per side, or a point
    `@lat,lon`, phase 3): `{ from, to (names; null for a point), options }` (`planTrips`;
    cached per pair until the next network, a point rounded to ~10 m). Measured on live data:
    40-700 ms per plan between stops, 0.1-1.8 s from and to points.
  - `GET /api/places?q=` (phase 3, below).
  The phone downloads nothing large.
- **Search:** rounds of legs (RAPTOR-style) over the patterns, at most 2 transfers (3 legs).
  - A leg rides one pattern from a stop to a later stop. Other routes whose patterns serve both
    stops in the same direction ride along in `also` (like Green branches today, e.g. 116/117).
  - A station counts as all its platforms.
  - Transfers: the same stop or station (3 min), or a walk between stops up to 250 m (minutes =
    max(3, ⌈meters / 80⌉), straight-line distance). Never a walk from one station to another:
    it leaves the fare gates and costs a new fare (Melrose to Kenmore listed Orange to Chinatown,
    a 165 m walk to Boylston, then Green, over Haymarket or North Station); Downtown Crossing to
    Park Street is joined inside the gates, but its 185 m walk only shows when no option on the
    same lines changes within one station (Orange → Green: Haymarket or North Station first).
  - No route on two legs, in either direction and riding along included (Harvard to Logan listed
    Red → SL1 riding along to World Trade Center → SL1 again). No station (or stop) passed
    twice, by station, not platform: Revere Beach to a 132 stop north of Oak Grove listed Blue past State to
    Government Center, then a 156 m walk back to State for the Orange Line.
  - Routes riding along on a leg match by station too: the Green branches each have their own
    westbound platform at Park Street, so Wonderland to Park Street listed Green-B, -C and -D as
    three options; now one leg, "Green-C/B/D/E".
  - Ranked by total estimated minutes (phase 3; before, fewest transfers came first, and a 52-min
    one-change trip ranked above a 44-min two-change one): walks to and from a point, rides
    (bus minutes × 1.25: traffic makes buses less reliable, so of two ways equal on paper the one
    with more subway ranks first; State to a 132 stop north of Oak Grove: Orange to Oak Grove then the 132,
    over the 132 from Malden Center), transfer times, plus 5 min per transfer. Walks between stops count twice: riding one more
    stop to the one by the station beats getting off a stop early to walk 124 m (seen live at
    Oak Grove).
  - Each change also adds its expected wait to the ranking: half the gap between the route's
    departures at that stop in the midday sample (2 hours), capped at 30 min; 30 min too when the
    sample has none (peak-only and overnight routes, e.g. the 171; was 10). The shown "~N min" leaves waits out (the 132 runs hourly at midday: every
    option ending with it would read ~30 min longer). Davis to a 132 stop north of Oak Grove listed three
    96/89 → 101 → 132 chains (~42–45 min on paper, the 96 and 101 every 20–40 min); with waits:
    89 → Orange → 132 (Malden, Oak Grove), then Red → Orange → 132.
  - One option per route chain (a line's branches as one: Green-B and Green-D are both Green) and
    change stations (the best ranked). A change at a bus stop
    counts as the station within 250 m of it, else as any bus stop: the 96 → 101 changes at
    several Medford Sq stops are one option; Orange → 132 via Malden Center and via Oak Grove
    are two. (Before: Orange → 132 via Oak Grove was listed twice, walking 95 m or 198 m.)
  - An option with more transfers than one ranked above it, and no faster (total minutes shown),
    is left out: State to a 132 stop north of Oak Grove listed Orange → 137/131 → 132 (~42 min) under
    Orange → 132 (~37).
  - A leg's stops are named by their station when they have one (rail platforms, busway berths).
  - Each option is a card like a main-list row (2026-10-13, from mockups; before: text
    itinerary rows). Collapsed (all, at first): "~54 min" and the route strip ("● Bus 132 —
    ● Orange"). A tap expands it (one option at a time, like the rows) to the timeline the rows use (`optionSteps` → `renderTimeline`,
    passed to setup as `timeline`): Leave, the walk, each ride's bar from its boarding stop to its
    drop-off, "Walk 3 min to transfer" ("Transfer" in a station), the walk, Arrive; untimed, no
    times, durations or badges. Timed options keep their Leave node and word transfers as the
    rows do ("Walk 3 min · 4 min early", "Transfer · 6 min early"; `transferText`, 2026-11-17). The card's buttons pick it ("See departures" when timed, "Save
    trip"). The total includes the walks (a point end's from the
    option, else the field's). The rail-only fallback's options show their stop count instead of
    minutes. Legs carry `stopName` / `alightName` and `stops` (ridden, from the pattern: "Orange
    Line · 13 stops" on the timeline; no extra requests).
- **Picking From/To:** the planner shows From and To as buttons; each opens the manual leg
  picker in plan mode (`picker.planField`), titled "From" / "To", Back to the planner. Its search
  ("Search stations or routes") lists Stations (rail line tags) and Routes, never bus stop names
  (searching every stop by name was too noisy: "State" matched 1344 Hyde Park Ave and Broadway @
  Bay State Rd). A station sets the field. A route opens its stop list ("From: where do you
  board?" / "To: where do you get off?"; both directions, then "Toward … only"; To leaves out each
  direction's first stop, `dropOffGroups`, as From leaves out the last); a stop sets the field,
  tagged with that route. The stop list pairs the two sides of a street into one row (`stopPairs`):
  "Wyoming Ave @ Fellsway E · both sides"; a stop without a partner reads "· toward Redstone Shopping
  Center only". A pair: the same name once "opp"/"opposite" is read as "@", a leading house
  number dropped and the two streets in either order (`normalStopName`), within 150 m; or any
  stop of the other direction within 25 m (the same spot, named for different cross streets:
  "Summer St @ Lincoln St" / "Summer St @ Chestnut St", 13 m). Each stop pairs once, with the
  nearest. The row shows the "@" name; search matches either. Measured over all bus routes'
  typical patterns (2026-10-12): 55% of one direction's 5,016 stops pair (identical names only:
  19%; normalized names: 41%); 60 m by distance alone would pair 66% but joins different corners
  ("Massachusetts Ave @ Trowbridge St" with "Mt Auburn St @ Putnam Ave", 49 m), and names alone
  join loop stops 3.5 km apart (route 1, "Massachusetts Ave @ Albany St"). A pair is sent as both
  ids (`from=15979,15999`; up to 4 per side) and the planner boards (or gets off) on whichever
  side the route needs; the saved leg names that side. The manual leg picker keeps per-direction
  lists (the side you board decides the direction there).
  "Show nearby stops and stations" (renamed from "Show nearby" in phase 3, in both pickers) works as on a first leg (stations, then routes, with
  distances; a route's stops nearest first). The rest is phase 1's: "Save trip" opens
  the pick in the trip editor (`optionToForm`: the walk's minutes as the transfer), "See
  departures" makes a one-off trip. The walk fields read "Walk to first stop" / "Walk from last
  stop".
- **Without the server** (unreachable, an error, or no push server configured): phase 1's
  rail-only search plans between two stations, and a bus stop says "Needs the T-Minus server.".
- Not in phase 2: addresses (phase 3, below), ferry (commuter rail since 2026-11-01: route
  types 0,1,2,3, its hops at 60 km/h without a sample), time-aware search (a route not
  running now is still offered; the trip's rows then show no departures).

## Live times in the planner

Built 2026-10-12 (grilled with mockups: layout C chosen of three). The route-only search can't
see that the 132 runs hourly at midday or that the 171 runs only early mornings; a one-off trip
is for now, so its options are timed (since 2026-10-28 in setup's planner too: one planner).

- **Server:** `GET /api/plan?…&now=1&wb=&wa=&slack=` (the walk fields at a stop or station end,
  the stop slack setting). Up to 8 candidates from `planTrips`, each made a trip
  (`optionToForm`, `formToTrip`; a point end's walks from the option) and timed with the
  reminders' engine: per distinct leg, `/predictions` and the next 2 hours of `/schedules`
  (`TIMED_WINDOW_MIN`), then `rowsFromDocs` timed on the last leg and its first row not missed
  (catchable leaving now: walk and slack). On the last leg, earlier legs take the latest vehicle
  that still makes it: the first live check (6:20pm, State to Main St) left at 6:25 for a 6:31
  Orange and waited at Oak Grove for the 7:33 132. No departure within 2 hours: dropped. `timedOptions` ranks the rest by
  arrival, then fewer transfers, then the search's order (rail favored); each gets `leave`
  (leave-by), `arrive` and `deps` ([{ dep, arr, source, headsign? }] per leg); `timed: true`. All dropped: the
  untimed 3 with `none`; the MBTA failing or the public budget used up: the untimed 3 with `timedError` (not cached).
  Answers are cached 30 s per pair, walks and slack.
- **App:** the planner always asks (before 2026-10-28 setup's planner stayed untimed; a saved
  trip keeps only the route; the rail-only fallback stays untimed). "Finding ways…" until
  the timed answer; the best 3 as cards (2026-10-13, from mockups: arrival first, collapsible
  like the rows): "Arrive 2:31pm · ~39 min", "Leave 1:52pm (in 4 min)" ("Leave now" once due),
  the route strip and the first ride's LIVE / SCHEDULED badge. Expanded: the main list's
  timeline with each stop's time, "Orange Line · 8 stops · 18 min LIVE / toward Forest Hills", "7 min to
  transfer" (the wait between vehicles, as on the rows), then "See departures" and "Save trip". The times are as of
  the answer, not refreshed (2026-10-13: a 60 s refresh was removed after a closed search's timer
  redrew it over a later one; the list is for picking, and the picked trip's rows stay live).
  Changing From or To, or reopening, asks again. "Nothing runs
  in the next 2 hours." / "Times unavailable." above the untimed options. Picking works as
  before (the one-off trip's own rows time it).

## Addresses and places (phase 3)

Built 2026-10-12 after a spike (MassGIS, Photon and Nominatim on 6 addresses and 12 places, then
point → stops → plan on the live network) and two grill rounds with mockups.

- **Geocoder:** Photon (komoot's public instance, OSM data) through the server, Nominatim when
  Photon fails or finds nothing usable. Photon found 11 of 11 places it answered (Fenway Park,
  MGH, Logan, MelroseWakefield Hospital, Whole Foods Medford…) and full addresses; Nominatim
  missed "Melrose-Wakefield Hospital"; MassGIS (the state's address points, no key) is exact for
  full addresses but finds no place names, ignores the area in its suggestions ("600 Main St Mel":
  Mashpee, Hyannis, Wareham) and scored the Malden 600 Main Street as high as the Melrose one.
  Photon's public instance answers in ~1.5-4 s (measured 2026-10-12; the server waits 6 s).
  600 Main St, Melrose isn't in OSM as an address: Photon returns only bus stops there, and
  Nominatim's "Main Street · street, Melrose" is the fallback.
- **Endpoint:** `GET /api/places?q=` (3-100 characters): `{ places: [{ name, detail, lat, lon }] }`,
  up to 5, near Boston (Photon: `lat/lon` 42.36,-71.06 and a bbox of the MBTA area, `limit=15`,
  no `lang`: `lang=en` lost Fenway Park; Nominatim: `viewbox`, `bounded=1`, at most 1 request a
  second, its usage policy). Stops, stations, platforms and shelters are left out (the picker
  lists stations and routes itself); the same name and detail once. `detail`: the street address
  and town, "street, Boston", "neighborhood, Boston", or the town for a bare address. Cached per
  lowercased query for a day (500 queries; an empty answer isn't cached); 502 when both fail.
  The searched text goes to Photon (or Nominatim) and is never logged.
- **Stops near a point** (`pointEnds`): the nearest stop of each pattern within 800 m (per
  pattern, not per route: a route's nearest stop can be where one of its patterns ends), walk
  minutes = ⌈meters × 1.3 / 80⌉ (straight line × 1.3 for streets). Each start's walk counts in
  the ranking (a 1-min walk to an earlier stop beats a 9-min walk to a later one) and comes back
  as the option's `walkBefore` / `walkAfter`. Each starting stop keeps its own "places passed"
  (riding from one may pass another).
- **Picker (plan mode):** the search reads "Search stations, routes, places"; with 3+ characters
  and a 300 ms pause, Places load under Stations and Routes ("Searching places…", "No places
  found.", "Place search is unavailable right now."), each "Fenway Park · 4 Jersey Street,
  Boston". From's and To's lists start with "Current location · plan from (to) where you are"
  (the browser's location; "Location is off for this app." when denied; To added 2026-10-12). A place is `@lat,lon` with its name.
- **Planner:** a point end has no walk field (its walk comes with each option); the trip is
  named "Fenway Park → State", "Current location" by the first (From) or last (To) stop's name. Only stops and legs
  are saved, no coordinates. Without the server: "Needs the T-Minus server.".
- Live (2026-10-12): 600 Main St, Melrose → Fenway Park: 137 → Orange → Green, ~53-56 min;
  350 Washington St, Malden → MGH: Orange to North Station or Orange → Red to Charles/MGH,
  ~31-33 min; Harvard Square → Logan: Red → SL1, ~44 min; 24 Beacon St → Encore: Orange → 109,
  ~29 min.

## Future extensions

- Deferred items in `TODO.md`.
- Arrive-by target (highlight the latest departure that makes a target time).
