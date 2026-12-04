# T-Minus code audit, 2026-12-03

Audited commit: `c743a07`. No files were changed during the audit.

What this repo does: T-Minus is a static phone web app and a small Node server. It turns MBTA
predictions and schedules into leave-by times, reminders, ride alerts, widgets and public share
links, with SQLite on one Railway instance.

Load assumed: one author and a few devices, but the API is public. The abuse findings assume one
client can call it repeatedly for an hour.

Status: findings 1-3 are fixed. The rest are grouped by area below, to be planned one group at a
time in the order shown, with one commit per finding. Each finding keeps its original number and
severity (must, should or nice to fix).

## Fixed

1. **A small trip can flood the MBTA API**: fixed in `100a8f1`.
2. **Public planning and widget calls bypass the MBTA budget guard**: fixed in `2f71909`.
3. **The MBTA cache limits rows, not bytes**: fixed in `990e4ba`.

<details>
<summary>Original findings 1-3</summary>

1. **A small trip can flood the MBTA API** (`core.js:L61-L96`, `server/app.mjs:L1256-L1264`)
   - **What this is:** Every transit leg causes prediction and schedule requests when a reminder is checked.
   - **Problem:** A 14,391-byte test reminder with 180 legs was accepted and caused 360 MBTA calls in one poll. A few different trips like this can consume the API key's 1,000 requests/minute and delay real notifications.
   - **Fix:** Put a hard limit on legs per trip and string lengths in `validateConfig`, then add a per-tick outbound-call budget as a backstop. Test that an oversized trip is rejected.
   - **If we skip it:** One caller can make the server flood the MBTA and break reminders for everyone.

2. **Public planning and widget calls bypass the MBTA budget guard** (`server/app.mjs:L264-L307`, `L438-L473`, `L1013-L1046`)
   - **What this is:** The 800-call budget guard protects proxy requests, leaving capacity for the server's own reminders.
   - **Problem:** `/api/plan?now=1`, `/api/widget`, `/api/nearby` and share views call `mbta()` without that guard. Thirty different timed plans can each time up to eight three-leg candidates, about 1,440 calls before cache sharing, so reminders can still lose their reserved capacity.
   - **Fix:** Give public server-computed requests their own global budget, separate from the reminder reserve, and return 503 or 429 when it is exhausted. Test with a zero budget and confirm these endpoints stop calling the MBTA.
   - **If we skip it:** Ordinary public use, or one abusive client, can push the shared key into 429 responses and delay pushes.

3. **The MBTA cache limits rows, not bytes** (`server/app.mjs:L264-L329`, `server/store.mjs:L83-L95`)
   - **What this is:** Static `/stops`, `/routes` and `/route_patterns` responses are stored in SQLite so they survive restarts.
   - **Problem:** The cache allows 2,000 rows but has no size limit, and broad queries or different valid parameter orderings create new keys. Two thousand one-megabyte responses would leave about 2 GB in the database; a live unfiltered `/stops` response was already over 3 MB when the audit download was stopped.
   - **Fix:** Reject broad static queries where possible and enforce a byte budget for both SQLite and memory caches, not just a row count. Test with synthetic responses and confirm the cache stays below the byte limit.
   - **If we skip it:** The Railway volume can fill, causing reminder, auto-bell and share writes to fail.

</details>

The line numbers below are from `c743a07`. Recheck them when planning each group.

## Group A: server state (`server/app.mjs`, the stores, `test/server.test.js`)

4. **A polling check can overwrite a newer user action** (must; `server/app.mjs:L1325-L1360`, `L1748-L1749`)
   - **What this is:** `tick()` reads a reminder, waits on MBTA requests, then writes that same object back.
   - **Problem:** A `PUT` that arrives during the wait is overwritten. With a gated test fetch, setting `started` for "Leaving now" was lost when the tick finished, so the server can keep sending alerts for a trip the rider already started.
   - **Fix:** Store a revision with each row and make the tick's write conditional on it; on conflict, re-read and apply the check to the new state. Test the gated case and assert the `started` value survives.
   - **If we skip it:** Card tokens, dismissed cards, vehicle picks and "Leaving now" state can silently revert while a request is in flight.

17. **Retrying a reminder can create duplicate pushes** (should; `server/app.mjs:L640-L657`, `index.html:L1378-L1394`)
    - **What this is:** Every `POST /api/reminders` creates a fresh UUID and row.
    - **Problem:** If the server saves a reminder but the response is lost, the user's retry creates a second row. The app only remembers the second ID, so both can send the same heads-ups and the invisible one also consumes the five-reminder cap.
    - **Fix:** Send an idempotency key for each bell attempt and enforce it server-side, returning the original ID on retry. Test two POSTs with the same key and one with a new key.
    - **If we skip it:** A normal network retry can produce duplicate notifications that the user cannot clear from the app.

16. **Two thousand share requests can block sharing for everyone** (should; `server/app.mjs:L38`, `L714-L729`, `L895-L905`, `server/store.mjs:L146-L147`)
    - **What this is:** `MAX_SHARES` is a global count of all rows in the share table.
    - **Problem:** Valid POSTs from one client can fill that count in about 67 minutes at the normal rate limit. Untouched records can remain until 12 hours plus one day, and the client can refill them, so new shares get 503 even though there is no per-user quota.
    - **Fix:** Count only live shares and add a per-IP creation limit, as the TODO already suggests. Test that expired rows do not block creation and one source cannot fill the global pool.
    - **If we skip it:** One person can turn off ride sharing for every user for more than a day.

20. **An oversized request gets a connection reset instead of the intended 413** (nice; `server/app.mjs:L339-L349`, `L506`)
    - **What this is:** `readBody()` rejects bodies over 16 KiB and immediately destroys the request socket.
    - **Problem:** A local 17 KiB POST failed with `ECONNRESET`; the caller cannot receive the `413 Body too large` response the handler tries to send. A naive fix must also avoid allocating the final buffer using the oversized byte count.
    - **Fix:** Stop buffering, reject once, drain or close after the response, and skip the final allocation. Test that a 17 KiB body receives status 413.
    - **If we skip it:** Clients and logs see a network failure instead of a useful request error.

## Group B: Windows paths (unblocks the browser tests for groups C and E)

10. **The local server and browser tests use broken Windows file paths** (should; `server/main.mjs:L57`, `server/node-deps.mjs:L9`, `test/browser/server.mjs:L8-L21`, `test/browser/fake-mbta.js:L97`)
    - **What this is:** These files turn a file URL into a path with `.pathname`.
    - **Problem:** On this Windows checkout the root is `/D:/source/...`, and `join` produces `D:\D:\source\...`; a direct read failed with ENOENT. The browser server returned 404 for `/index.html`, so `npm run test:browser` timed out before running tests.
    - **Fix:** Use `fileURLToPath()` for all three roots. Add a Windows smoke test for `readStaticFile` and run the browser suite on Windows once.
    - **If we skip it:** The documented local run and browser tests remain unusable on Windows, although Linux production and CI are unaffected.

## Group C: shares and reset (`index.html`, `share.js`, browser specs)

5. **Reset leaves server-side auto-bells and shares behind** (must; `index.html:L2556-L2563`, `L1736-L1747`, `L1656-L1676`)
   - **What this is:** "Delete all trips and settings" clears local storage and reloads the page.
   - **Problem:** It deletes the auto-bell sync marker without sending an empty schedule, so `syncAutoBells()` returns early forever and the server keeps creating bells for deleted trips. It also erases the share secret and pending revocations, leaving any live link usable until its normal end while the app can no longer authenticate a delete.
   - **Fix:** Send the empty auto-bell list and share revocations before clearing data; if offline, keep a small cleanup record and retry after reload. Test reset with both an auto-bell and a live share, including a failed first cleanup.
   - **If we skip it:** A user who asked to delete everything can keep receiving auto-belled notifications and leave a private ride link alive.

6. **Cancelling while Share is loading can still publish the ride** (must; `index.html:L1632-L1650`, `L1692-L1700`)
   - **What this is:** `startShare()` waits for `POST /api/shares`, then saves the returned link and opens the share sheet.
   - **Problem:** If the rider cancels the trip during that wait, there is no local share ID to revoke. When the response arrives, the app saves a share for state that no longer exists and still offers its URL; `syncShare()` can drop the local record without deleting the server record.
   - **Fix:** Re-check that the same trip is still belled or ridden after the POST. If not, put the returned ID and secret straight into the revocation queue and do not open the share sheet. Test with a delayed POST and cancellation before release.
   - **If we skip it:** A cancelled ride can still be shared, and its live link can become orphaned on the server.

15. **An old share response can overwrite a newer ended state** (should; `share.js:L36-L48`, `L100-L104`, `L137-L139`)
    - **What this is:** Opening or foregrounding the page starts a new poll without cancelling an older one.
    - **Problem:** If the newer request draws "ended" and the older request then returns `live`, the old answer replaces it. `ended` stays true, so no new timer is scheduled and the page freezes on a live-looking ride.
    - **Fix:** Give each poll a sequence number and let only the newest response update `answer`; also abort or ignore superseded requests. Test a delayed live response completing after a newer ended response.
    - **If we skip it:** Recipients can keep watching a ride that has already ended until they reload.

## Group D: ride and time logic (mostly `core.js`, unit tests)

7. **A cancelled connecting vehicle is still treated as rideable** (must; `core.js:L1513-L1545`, `L2077-L2098`, `L2559-L2579`)
   - **What this is:** A `CANCELLED` or `SKIPPED` prediction removes that vehicle from the available list.
   - **Problem:** `trackLegs()` keeps the saved times for the cancelled trip, and `transferOutlook()` only checks whether its old departure is still in the future. A bus arriving at 7:25 with a cancelled 7:32 train keeps that train, and `ridePhase()` advances onto it at 7:32 instead of choosing the available 7:38 train.
   - **Fix:** Carry the cancellation into the tracked leg and force a re-plan even when the rider picked that vehicle; missing predictions alone should keep the existing fallback. Add a test with a cancelled next leg, both picked and unpicked.
   - **If we skip it:** The app can show a working connection, then report the rider as boarding a train that is not running.

18. **A walk that is 20 seconds late shows as on time** (should; `core.js:L3125-L3138`, `L3381-L3384`)
    - **What this is:** `walkCardState()` rounds the spare minutes before deciding whether the walk is late.
    - **Problem:** `Math.round(-1/3)` is negative zero, so the text becomes "0 min to spare" and `warn`/`late` stay false; the share page stays green while the main row can be red. Exact on-time and 20-seconds-late cases are not covered.
    - **Fix:** Decide lateness from the unrounded difference, then format a non-zero magnitude separately. Add boundary tests for 20 seconds late and exactly on time.
    - **If we skip it:** Two surfaces disagree at the moment the rider most needs a clear answer.

14. **A manual trip pick expires at the wrong time across DST changes** (should; `core.js:L1468-L1488`)
    - **What this is:** `nextWindowStart()` adds a wall-clock minute difference as elapsed milliseconds.
    - **Problem:** On spring-forward Sunday, a pick at 1:30 a.m. with another window at 3:30 a.m. holds the old trip until 4:30 a.m. EDT instead of 3:30. On fall-back Sunday it can expire an hour early.
    - **Fix:** Resolve each candidate window start to a real Boston timestamp on the relevant dates, with explicit handling for skipped and repeated times. Add spring and fall tests.
    - **If we skip it:** The app shows the wrong trip for an hour twice a year.

13. **The 3 a.m. service-day change can mark today's rides as tomorrow's** (should; `index.html:L403-L426`, `L533-L536`)
    - **What this is:** Schedules are refreshed by a 15-minute timer, not by service date.
    - **Problem:** Schedules fetched at 2:58 a.m. belong to the previous service date, while the prefetched morning schedules are in `nextDay`. At 3:01, `fillRows()` still marks those current-morning rows `nextDay`, so `targetRow()` and the bell button ignore them until the old schedule expires.
    - **Fix:** Refresh when `serviceDate(now).date` differs from the stored schedule date, and clear the stale `nextDay` interpretation. Test crossing 3 a.m. without reloading.
    - **If we skip it:** Early-morning rides can be shown as tomorrow's and cannot be tracked for up to 15 minutes each day.

## Group E: client resilience (`index.html`, `sw.js`, `setup.js`, `ui.js`, browser specs)

8. **A 5xx after install can leave the cached app with broken scripts** (must; `sw.js:L3-L9`, `L36-L39`, `L84-L89`, `index.html:L96-L102`)
   - **What this is:** The worker precaches bare files such as `core.js`, while the HTML loads `core.js?v=<hash>`.
   - **Problem:** On the first controlled reload after installation, an exact versioned request can miss the cache; a 502 response resolves `fetch()` and never enters the network-error fallback. The cached page loads, but its JavaScript requests fail. Existing tests pass because an extra controlled reload first fills the exact versioned entries.
   - **Fix:** Precache the exact stamped URLs from the same build as the HTML, and treat 5xx responses in the versioned branch as failures. Test a 502 immediately after installation without the extra warming reload.
   - **If we skip it:** During an outage or bad deploy, the offline-tolerant app can show a blank or partly loaded page.

9. **One stalled direct MBTA request blocks all refreshes** (should; `index.html:L236-L244`, `L382-L399`)
   - **What this is:** The proxy has a two-second timeout, but the direct fallback fetch has no application deadline.
   - **Problem:** If that request stays pending, `inFlight` stays true and every later refresh only sets `pending`; the page keeps old data until the browser gives up. Tests release their hanging request manually.
   - **Fix:** Add an `AbortSignal.timeout(...)` to the direct fetch and let the existing error/backoff path handle it. Test a request that never finishes and assert that refresh recovers.
   - **If we skip it:** A flaky network can freeze the answer indefinitely, which is exactly when the rider needs a current leave time.

11. **A failed rail-network load makes the planner retry in a render loop** (should; `setup.js:L170-L184`, `L751-L759`)
    - **What this is:** The planner loads route patterns when `railNet` is empty.
    - **Problem:** A failure clears `railPromise`, records an error and calls `render()`. The next render immediately starts the load again, so a persistent 503 produces repeated requests and a permanent "Loading stations..." screen.
    - **Fix:** Keep the failure in planner state and retry only from an explicit Retry button. Test one failed load, wait, and assert one request and a stable error.
    - **If we skip it:** The planner can hammer the server while never showing a usable recovery action.

12. **The map redraw registry keeps detached maps forever** (should; `ui.js:L175-L186`, `L238-L261`)
    - **What this is:** `mapWidget()` adds every widget to `basemapWidgets` so it can redraw when the base map arrives.
    - **Problem:** Once the base map is loaded, `loadBasemap()` returns immediately and never sweeps the set. Every full-map open after that adds another SVG and its closures, even after the sheet is removed.
    - **Fix:** Only register widgets while the base map is still loading, or unregister in a teardown method. Test repeated map opens and assert `basemapWidgets.size` stays constant.
    - **If we skip it:** A long-lived page grows memory as maps are opened, eventually making the app slow or unstable.

19. **Import followed by Done restores the old share name** (nice; `setup.js:L114-L115`, `L305-L312`, `L330-L355`)
    - **What this is:** Import persists the new config, including `shareName`, but the setup form has its own `shareName` variable.
    - **Problem:** The variable is not refreshed, so Done sees the old value as an edit and writes it over the imported name. Undo has the same stale-field problem.
    - **Fix:** Update `shareName` after import and Undo, and test import, then Done, then reopening setup.
    - **If we skip it:** A valid imported setting is silently lost.

Four lower-impact map and simulator findings were left out.

## Verdict

Fix the outbound-request controls and stale writes first; both can stop correct notifications for every user.

## Not checked

Real Railway, Apple, Web Push and MBTA production behavior; native Swift on a device; and the full
browser/WebKit suites, which are blocked on this Windows checkout by finding 10. Local Node
24/Windows passed 420 of 426 unit tests; the five APNs failures also reproduce with a minimal
`node:http2` client on this machine, and the other failure was an `ECONNRESET`. The same commit
passed GitHub CI on Ubuntu/Node 22. Both npm lockfiles reported no known dependency vulnerabilities.
