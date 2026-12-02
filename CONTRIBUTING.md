# Contributing to Torn Shop Stock Monitor

Developer notes: project status, building, testing, the dev preview, releases, live checks,
design decisions and gotchas. For installing and using the script, see [README.md](README.md).
The full design is in [PLAN.md](PLAN.md).

Bug reports and ideas are welcome as [GitHub issues](https://github.com/Hummus-Ful/torn-shop-monitor/issues).
For code changes, fork the repo, create a `feature/...` or `bugfix/...` branch, keep `npm test`
green and open a pull request.

## Status

| Milestone | State |
| --- | --- |
| 1. Project setup | Done |
| 2. Catalog and core logic | Done, tested |
| 3. Platform layer and API client | Done, tested |
| 4. Leader tab and polling | Done, tested |
| 5. UI (panel, popup, sound, notification) | Done, tested; checked in the dev preview |
| 6. Build script (one `.user.js`) | Done, tested; built file checked in a browser with fake GM functions |
| 7. Desktop live check | Done: Chrome + Tampermonkey with a real key (key check, one leader across two tabs, handover, real alert, shop link, snooze and dismiss) |
| 8. Purchase tracking | Built, tested; checked in the dev preview. Live check done: the log needs a **Full Access** key, and `from` filters by time |
| 9. Mobile check, release 1.0 | Built, tested: PDA notifications off, catch-up when a page comes back, "Running in" status row, version 1.0.0, Greasy Fork header. Torn PDA (Android) check passed (all 11 steps, 2026-11-27, with v1.0.0-rc.2 from Greasy Fork), so `PDA_httpGet` sends the `Authorization` header. Released as v1.0.0 |
| 1.1 Sidebar entry | Done: built, tested, checked in the dev preview. Live check passed (2026-11-28, v1.1.0-rc.2 from Greasy Fork) on desktop (Tampermonkey) and Torn PDA: row at the end of the Areas list, opens the panel, badge, dark mode, works next to TornTools and T.E.S. Released as v1.1.0 |
| 1.2 Travel detection, panel redesign | Built, tested; checked in the dev preview. Status from `/v2/user/basic` before each check; not "Okay" pauses checking. Panel in the Midnight Cyan design (Design A): header with a travel status pill, side nav with one section at a time, fixed size in the middle of the screen (full screen on phones). Live check started 2026-11-28 (desktop, Tampermonkey, local build): status shows **Traveling** during a real flight (step 3); the rest of the travel check is still open. Released as v1.2.0 (2026-11-28, without a release candidate); the new panel is not yet checked on live Torn |
| 1.2.1 Daily limit pause | Built, tested; checked in the dev preview. At 100 of 100 bought (from the log or set by hand), no stock checks or log reads until 00:00 TCT; setting the count below 100 resumes at once. A leftover idle status (Paused, daily limit) now clears as soon as its reason ends, not at the next check. Released as v1.2.1 (2026-11-28); not yet checked on live Torn |
| 1.2.3 Snooze fix, script status pill | Built, tested; checked in the dev preview. Moving to another Torn page no longer counts as Torn being closed (new `tssm.seen` time), so a snooze or an alert already shown isn't repeated; a running snooze is also kept when Torn really was closed. The header pill shows the script's state instead of the travel status: Stopped (salmon) > Paused (yellow: by hand, daily limit, not Okay in Torn, no key, nothing watched) > Retrying (yellow) > Snoozed (yellow, any watched item snoozed) > OK (green, also during a check) > Starting (grey). Not yet checked on live Torn |
| Key access level | Built, tested; not yet checked on live Torn. The key's level is read from `/v2/key/info` (on Save and once a day), the API key section shows an **Access** line, and the log isn't read with a key that can't read it. Not released |
| Wallet in the alert (plan 04) | Built, tested; checked in the dev preview. With a Limited or Full key and the option on, the status call is `/v2/user?selections=basic,money` (no extra calls); the popup shows **Wallet** and caps **You can buy now** by it. Not yet checked on live Torn. Not released |
| Travel arrival (plan 08) | Built, tested; checked in the dev preview (Fly home: heads-up popup 60 s before landing, read again a few seconds after landing, no second alert). With a Minimal key or better the status call also asks for `travel` (no extra calls): exact landing time, no calls during a flight, checking resumes 3 s after landing, and option **Check the shops 1 minute before you land in Torn** (one stock call per flight home). Not yet checked on live Torn (see **Travel arrival check**). Not released |
| Market value (plan 05) | Built, tested; checked in the dev preview. Watched items show Torn's market value and the gain or loss per item in the watch list and the popup, from `/v2/torn/{ids}/items` (one call an hour for all watched items, any key; option **Show market value**). Not yet checked on live Torn. Not released |

## Install a local build

Build the script first (Node.js 22 or later, no packages):

```powershell
npm run build
```

This writes `dist/torn-shop-monitor.user.js` (not committed; `dist/` is in `.gitignore`).
The same build also writes `dist/torn-shop-monitor-uat.user.js`: identical code, only `@name` is
`Torn Shop Stock Monitor ***UAT***`. Install it as a separate script to test in your browser next to
the real one (it keeps its own settings and key storage). Turn the real script off while testing,
since both would otherwise run on the same torn.com page. The UAT file is never released.
The desktop steps were confirmed on real Torn in milestone 7 (Chrome + Tampermonkey). The Torn PDA steps were confirmed in milestone 9 (Torn PDA on Android, installed from Greasy Fork).

**Tampermonkey or Violentmonkey (desktop, Android)**

1. Open the userscript manager's dashboard and create a new script (the **+** tab).
2. Replace everything in the editor with the contents of `dist/torn-shop-monitor.user.js`, then save.
3. Open any torn.com page. A **Shop Monitor** row appears at the end of Torn's Areas menu
   (in the mobile menu on phones). On a page without Torn's sidebar, a round **Shop** button
   appears on the right instead.
4. On the first check, the manager asks to allow requests to `api.torn.com`. Choose
   **Always allow domain** (only this domain; the script's `@connect` allows nothing else).
5. Open the panel, paste a key into **API key** and press **Save**. Use a dedicated key named
   "Shop Monitor" at the lowest level that works. The key is checked with one call before it is saved.
   Counting today's purchases from the activity log needs a **Full Access** key (confirmed in the
   live check). With a lower level, stock alerts still work and the count is kept by hand; the
   Today section says so in red.
6. Tick the items to watch.

**Torn PDA**

1. In Torn PDA, open Settings > Userscripts and add a new script.
2. Paste the contents of `dist/torn-shop-monitor.user.js`. PDA fills in your PDA API key at run
   time; the script does not store it.
3. Open any torn.com page in PDA. The panel's Status section says **Running in: Torn PDA**, and
   the API key section shows the PDA key masked. Purchase counting needs PDA's key to be Full
   Access; with a lower level the count is kept by hand.
4. There is no system notification option in PDA (see Decisions); alerts show in the page with
   the optional beep.

To update, build again and replace the script's contents. Settings, the watch list and the key
stay in the userscript manager's storage (in Torn PDA: the WebView's `localStorage`).

**Greasy Fork (public release)**

The built file is ready for Greasy Fork as it is: readable code, `@license MIT`, `@author`, and
one `@connect` (api.torn.com). Greasy Fork adds its own update URL, so the header has no
`@downloadURL`/`@updateURL`.

Releases are built on GitHub (repo `Hummus-Ful/torn-shop-monitor`): pushing a tag such as
`v1.0.1` runs [.github/workflows/release.yml](.github/workflows/release.yml), which runs the
tests, builds the script and attaches `torn-shop-monitor.user.js` to a GitHub Release (tags with
a `-`, like `v1.0.0-rc.1`, become pre-releases). Greasy Fork imports the script from the release
URL, for example
`https://github.com/Hummus-Ful/torn-shop-monitor/releases/download/v1.0.0-rc.2/torn-shop-monitor.user.js`.
For a new version: raise `version` in `package.json`, commit, tag, push the tag, then on Greasy
Fork use **Update** with the new release URL (or set up sync to
`.../releases/latest/download/torn-shop-monitor.user.js`, which skips pre-releases).

The repo went public with a fresh history (one commit for milestones 1-8, one for milestone 9),
because the old history held the un-anonymised purchase log fixture. The old history is kept
only in local branches `backup/private-main` and `backup/private-milestone-9`; never push them. Keep `@name` and `@namespace` unchanged: userscript managers
identify a script by them, and changing either installs a second copy next to the old one.

## Mobile check (milestone 9)

On Torn PDA for Android, with the 1.0.0 build. Each step is a yes or no; note anything odd.

1. Install as above. The **Shop Monitor** row appears at the end of the mobile menu's areas.
2. Status shows **Running in: Torn PDA**; API key shows the PDA key masked, with no warning.
3. Tick one item and wait 30 s. Status is **OK** and Last check updates. This proves Torn PDA
   sends the `Authorization` header (`PDA_httpGet(url, headers)`). If instead it says **API key
   rejected**, PDA ignored the header: stop here and report it (the key would otherwise have to go
   in the URL, which the script avoids).
4. Open Torn's menu and tap **Shop Monitor**: the panel opens. (Before 1.1: drag the Shop button.)
5. The panel opens full screen; text is readable and buttons are easy to tap.
6. Watch an item that restocks often (or set Min stock low on one in stock and reload, with
   "alert for items already in stock" on). The popup shows at the bottom: stock, price, can buy,
   cost; **Go to <shop>** opens the right shop page.
7. Tap **Test sound** once, then wait for an alert: the beep plays.
8. **Snooze 10 min** and **Dismiss for the day** close the row; dismissed items stay quiet until
   00:00 TCT, even if they sell out and come back.
9. Switch to another app for a minute, then back to PDA. Last check updates within a few seconds
   (the catch-up on return), not after a long wait.
10. With a Full Access PDA key: buy one cheap item, then within 2 min Today shows it. With a lower
    level: Today says in red that a Full Access key is needed, and alerts still work.
11. Open a second PDA tab on Torn: only one tab checks (Status: "This tab checks" yes in one,
    no in the other), and "API calls, last 60 s" stays at about 2-3 (4-5 since 1.2).

All 11 steps passed on 2026-11-27 (v1.0.0-rc.2, installed from Greasy Fork as an unlisted script).
For a new release: merge, tag `vX.Y.Z`, and update Greasy Fork if
wanted.

## Travel check (1.2)

With the 1.2.0 build and a real key (Public is enough), on desktop or Torn PDA. Keep the panel
open on the Status section. A trip to Mexico is the shortest. Each step is a yes or no.

1. In Torn (status Okay): Status is **OK**, there is no "Your status" or "Travel check" row, and
   "API calls, last 60 s" is about 4 (status + stock every 30 s, plus the log every 2 min).
2. Optional: have an alert open (an item in stock), then take off. The popup closes.
3. Take off. Within 30 s Status says **Not checking: Traveling to Mexico (shops need status
   Okay)**, "Your status" says **Traveling, ends in N min**, and **Next check** matches Torn's own
   landing time. This confirms `status.until` is the landing time in Unix seconds.
   **Wrong (live check 2026-12-01):** `status.until` is empty while flying, so 1.2 shows only
   **Traveling** and re-reads the status every 5 minutes. Fixed by plan 08 for Minimal+ keys
   (landing time from `travel.arrival_at`); see **Travel arrival check**.
4. A minute later, "API calls, last 60 s" is **0**: no calls during the flight. **Not in 1.2**
   (one status call every 5 minutes, see step 3); true with plan 08 and a Minimal+ key.
5. After landing abroad (within a few seconds of the landing time): Status shows Torn's
   description (for example **In Mexico**), "Your status" says **Abroad**, and Next check is at
   most 5 min away. About one call every 5 minutes.
6. Press **I'm back: check now** while abroad: one status call, and the pause carries on.
7. With a second Torn tab open: both show the same pause; only one says "This tab checks: yes".
8. Fly back. "Your status" says **Traveling** with the return time; no calls during the flight.
9. Back in Torn: within about 30 s of landing, Status is **OK**, stock checks run again, and an
   item that is in stock (and wasn't dismissed) alerts.
10. Optional: in hospital or jail, the same pause shows with Torn's description and release time.

## Travel arrival check

With the plan 08 build and a Minimal or Full key, on desktop or Torn PDA. Keep the panel open on
the Status section. A trip to Mexico is the shortest. Each step is a yes or no. (The combined
call's shape, `destination: "Torn"` on the way home and code 16 for a Public key were already
confirmed live on 2026-12-01; these steps check the built code.)

1. Take off: "Your status" says **Traveling to Mexico, lands HH:MM TCT (in N min)** and the time
   matches Torn's own landing time. A minute later, "API calls, last 60 s" is **0**, and it stays
   0 for the whole flight. (Fixes steps 3 and 4 of the Travel check.)
2. Abroad: "Your status" says **Abroad in Mexico**.
3. Fly home with a watched item in stock (or one with a low min stock): about 1 minute before
   landing, the popup says **(!) In stock: you land in Torn in 1 min**; "API calls, last 60 s"
   shows 2.
4. After landing: Status **OK** within a few seconds; no second beep for the same item.

## Development

Needs Node.js 22 or later (for `node --test` with a glob). No packages to install.

```powershell
npm test
```

```powershell
npm run build
```

```powershell
npm run gen:catalog
```

`npm run build` runs [build.mjs](build.mjs), a small bundler with no packages: each `src/` file
gets its own function scope and imports become lookups on the module they come from, so files
can keep private helpers with the same name. It takes the version from `package.json` into the
`@version` header line and stops the build if the output isn't ASCII-only, doesn't contain the
Torn PDA key placeholder exactly once, or doesn't parse. To release a new version, raise
`version` in `package.json` and build.

`npm test` runs every `test/**/*.test.js` file with Node's built-in `node:test`.
`npm run gen:catalog` rebuilds the generated block of `src/catalog.js` from
`test/fixtures/cityshops.json` (local files only).

### Dev preview (no Torn calls)

```powershell
node scripts/serve.mjs
```

Then open http://127.0.0.1:5178/dev/preview.html. The page runs the real script on a fake Torn
page with a fake API that answers from the fixture. Buttons on the page restock or sell out
Glue, simulate errors (key rejected, rate limit, network), add fake shop buys to a fake activity
log, make the next log reply "access level too low" (code 16), set the fake status (Okay, flying,
abroad, hospital) and switch dark mode. A fake Torn
sidebar (same class-name patterns as torn.com, made-up hashes) shows the **Shop Monitor** row;
**Redraw sidebar** replaces it like a React re-render, **Remove sidebar** shows the fallback
button, and under 600 px a **Menu (mobile)** button opens the fake mobile menu. The server only
listens on 127.0.0.1 and only serves `dev/`, `dist/`, `src/` and `test/`.

http://127.0.0.1:5178/dev/userscript.html loads the **built** file instead, with fake `GM_*`
functions in place of Tampermonkey (run `npm run build` first). Both preview pages share the
browser storage of 127.0.0.1:5178, so a "key rejected" stop in one shows in the other; use
**Reset** on the page to start clean.

If a source file ever gets a non-ASCII character, fix it with:

```powershell
node scripts/ascii-escape.mjs src/core.js src/view.js
```

### Layout

```
src/header.js       userscript header (@match, @grant, @connect)
src/catalog.js      hardcoded shops and items (generated block + hand-written parts)
src/core.js         pure logic: parsing, catalog merge, alert decisions, amounts, Torn day, errors
src/platform.js     Torn PDA vs Tampermonkey: requests, storage, key
src/api.js          cityshops, purchase log, status and key info client, key test
src/purchases.js    purchase log: URL, parsing, today's count, the 2-minute tracker
src/travel.js       status (/v2/user/basic): parsing, pause planning, the shared tracker
src/keyinfo.js      key access level (/v2/key/info): parsing, capabilities, the daily tracker
src/market.js       market value of watched items (/v2/torn/{ids}/items): parsing, text, the hourly tracker
src/leader.js       leader-tab lock, shared state, polling loop
src/view.js         pure view logic: panel/popup data, HTML strings, styles (tested in Node)
src/sidebar.js      "Shop Monitor" row in Torn's sidebar menu (desktop and mobile), badge, watcher
src/ui.js           DOM layer: sidebar row, panel, popup, sound, title flash
src/main.js         createApp() wiring (tested with a fake UI) and boot() for the browser
scripts/gen-catalog.mjs   catalog generator
scripts/ascii-escape.mjs  rewrites non-ASCII characters as \u escapes
scripts/serve.mjs   local server for the dev preview
dev/                dev preview page with a fake API
test/*.test.js      tests; test/fixtures/cityshops.json is a real /v2/torn/cityshops response
                    and test/fixtures/userlog.json a real /v2/user/log?log=4200 response
                    (anonymised: entry IDs and times of day replaced)
test/support/       network guard, fakes (storage, clock), fixture helpers
```

Source files are ES modules so Node can test them directly. The build script (milestone 6)
joins them into one file and removes the `import`/`export` lines.

## Decisions

- **Tests never touch the network.** Every test file first imports `test/support/no-network.js`,
  which makes `fetch`, `http`, `https`, `net`, `tls` and `dns.lookup` throw. The API client and
  the poller get a fake request function. Keys in tests are made up (`TestKey000000001`).
- **The key goes only in the `Authorization: ApiKey ...` header**, and the platform layer refuses
  any URL that doesn't start with `https://api.torn.com/`. The logger masks the key as `ABCD...`.
  Shared `localStorage` state holds stock and status only, never the key (there is a test for this).
- **No page `fetch` fallback.** PLAN.md lists `fetch` as a last-resort transport, but its key
  rules say the key never goes through the page's own `fetch` (Torn's page scripts could see it).
  The stricter rule wins for now: without Tampermonkey, Violentmonkey or Torn PDA, the script
  makes no requests and says so. *Open: confirm with the user.*
- **`minStock`:** stock below `minStock` counts as "out", so 0 -> 10 -> 60 with `minStock: 50`
  alerts once, at 60.
- **Held alerts:** when an alert can't be shown (snoozed, travelling, 100 of 100 bought), the item
  stays "not yet alerted" and alerts on the first check after the hold ends, if still in stock.
  At 100 of 100, checking is paused as well (see **Daily limit pause**).
- **Travel and status pause (1.2).** Shops can only be used in status `Okay`. Before each stock
  check the leader reads `profile.status` from `/v2/user/basic` (one more call per check, about
  4-5 calls a minute in total). Any other state (Traveling, Abroad, Hospital, Jail, Federal, ...)
  pauses stock checks and log reads until `status.until`, and for at least 5 minutes; then the
  status is read again. No calls happen during the pause when its end is known; `status.until` is
  empty while flying (confirmed live 2026-12-01), so without the `travel` selection (Public key)
  a flight is re-read every 5 minutes. Plan 08 fixes this for Minimal+ keys (see **Exact landing
  time from `travel`**). The pause lives in shared
  `localStorage` (`tssm.travel`, only state, description and until; never the name), so every
  tab shows it and a tab that takes over keeps it. The panel shows Torn's own description
  ("Traveling to Mexico") and an **I'm back: check now** button (the same as Resume).
- **An open alert closes on take-off.** Its items go back to "not yet alerted", so they alert
  again after the trip if still in stock. Dismissed items stay dismissed. An item that sold out
  and came back during the trip alerts once, if it is in stock when you're back.
- **A failed status read never holds checking back**: the stock check runs as if you were Okay.
  Key errors still stop checking through the stock call right after it. **Code 16** on the
  status (not expected: a Public key can read it)
  turns the travel check off (status row "Travel check: Off") until a new key is saved or
  Resume is pressed; alerts then also show while away, as before 1.2.
- **Failed status reads are shown.** Every failed read in a row is counted, and the status panel
  shows "Travel check: Failing (N in a row): <error>" until a read works again. Without it, a
  broken status check would look exactly like "you are Okay".
- **No cap on long pauses.** A revive, jail bust or early return isn't seen until `until` (or 5
  min) is reached; **I'm back: check now** asks at once.
- **Snooze** silences an item for 10 minutes, then alerts again if it is still in stock. Moving to
  another Torn page, or closing and reopening Torn, doesn't end it (up to 1.2.2 it did: the new
  page cleared old alert states, snooze included, and the alert came back on the first check).
  **Dismiss for the day** (or the popup's ×, for every item in it) mutes the item until 00:00 TCT
  and cancels any snooze. Restocks, dips below min stock and missing readings don't undo it, and
  neither does closing and reopening Torn (today's mutes and running snoozes are kept when old
  alert states are cleared). After 00:00 TCT the item alerts on the first check if it is in stock.
  Why: before, Dismiss lasted only until the next sold-out-and-back cycle, so one reading below
  min stock (a dip, or an API hiccup) brought the alert back over and over.
- **Shared schedule.** The next check time, backoff count and stop reason live in shared
  `localStorage`, so a tab that takes over as leader continues the schedule (no burst of calls),
  and a stop for a rejected key holds in every tab until the user saves a new key. This matters
  because repeated invalid-key calls can get an IP temporarily banned.
- **Alerts in every tab, sound once.** The leader tab decides alerts and writes the active alert
  to shared `localStorage`; every Torn tab shows the popup from there. The beep and the system
  notification come from the leader tab only, so they happen once. Snooze or Dismiss in any tab
  applies everywhere.
- **"Torn was closed" means no live leader lock and no Torn page seen for 25 s.** Every tab writes
  the time to `tssm.seen` every 10 s and when it leaves a page (the leader lock alone isn't
  enough: leaving a page releases it, and only the leader writes it). When a page loads with
  neither one fresh, old alert states are cleared so items already in stock alert again
  (switchable). Moving to another Torn page, or another Torn tab being open, keeps them, so
  neither repeats alerts. Why: up to 1.2.2 only the lock was checked, so every page change in
  the leader tab counted as Torn being closed, and a snooze or an alert already shown came back.
- **Sold-out items leave the popup** on the next check. The popup is never shown for stock older
  than 2 minutes as "In stock now"; it says "Stock when checked" instead.
- **Key check on save:** format first (no call), then one test call, and at most one test every
  5 seconds, to avoid repeated invalid-key calls. The key field is emptied right after Save.
- **UI never touches Torn's page:** it only adds its own `#tssm-root` element. All text from the
  API or storage is HTML-escaped (tested with a malicious item name).
- **Shop links:** every shop's own torn.com page is in `SHOP_LINKS` in `src/catalog.js`
  (Big Al's is `bigalgunshop.php`, the rest are `shops.php?step=...`). A shop the API adds later
  opens the City map until its link is added.
- **Catalog** is keyed by shop ID + item ID, never by name. The source stays ASCII-only:
  `Çagoutte 10-6` and `Papani Colé` are written as escapes (a test checks this).
- **Purchase count from the activity log.** The leader tab reads
  `/v2/user/log?log=4200&from=<00:00 TCT>&limit=100` every 2 minutes while checking runs, and once
  more right before an alert if the last read is older than 30 s, so "You can buy now" is right
  even after buying on another device. It adds up `data.quantity` (never the number of entries)
  of today's entries. Torn filters by `from` (confirmed in the live check); the script also drops
  entries before 00:00 TCT itself, as a safety net.
  Log calls count in "API calls, last 60 s". The Today section lists today's buys by shop and item.
- **The log result replaces the count.** A manual +/-/Set change made while the log works is
  replaced at the next read (the panel says so). If a read fails, the last count stays and the
  panel shows the error; reads back off like stock checks but never more often than every 2 min.
- **Code 16 (or another key problem) on the log switches counting to manual**, and the script
  stops reading the log until a key is saved, **Resume** is pressed or **Try the log again** is
  pressed. Stock checks carry on. The list of buys is hidden while counting by hand, because it
  would not match a hand-kept count. For code 16 the Today section says, in red, that a Full
  Access key is required (the lowest level that can read the log, found in the live check).
- **Full Access key trade-off.** A Full Access key can read everything on the account, which is
  more than stock checks need. It is still only stored in the userscript manager's storage and
  only sent to api.torn.com in the header. If you would rather not use one, a Public key works
  for alerts and you count by hand.
- **No extra log call when saving a key.** PLAN.md suggested a second test call on save; the
  leader reads the log within seconds anyway and the Today section shows the result, so the extra
  call was left out.
- **No log reads while paused, idle or stopped**, the same as stock checks.
- **Daily limit pause.** Once today's count is 100 of 100, either from the log or set by hand,
  the leader makes no stock checks and no log reads until 00:00 TCT. Status reads "Paused: daily
  limit reached (100 of 100 bought). Resumes at 00:00 TCT", and Next check shows the time left to
  the reset. The stored count belongs to one TCT day, so it counts as 0 after the reset and
  checking starts again by itself. Setting the count below 100 by hand (− or Set) starts it again
  at once. The status changes as soon as the count does, without waiting for the next 5 s tick.
  The log can only go up within a day, so there is nothing to gain from reading it at 100.
  Your own **Pause** still shows as "Paused" when both apply.
- **No system notifications in Torn PDA.** PDA may load GMforPDA, whose `GM_notification` is a
  blocking `confirm()` dialog, and whose `GM_registerMenuCommand` doesn't exist. On PDA the script
  never uses either; the notification option is hidden. Storage and requests on PDA use
  `localStorage` and `PDA_httpGet`, never GMforPDA's stand-ins (a test covers this).
- **Catch-up when a page comes back.** Phones pause background pages, so the leader lock goes
  stale and the next tick could be up to 5 s away. When a Torn page becomes visible, it runs one
  heartbeat at once: it takes over a stale lock and checks if a check is due. It never checks
  early, so the call rate is unchanged.
- **"Running in" status row** names the platform (Torn PDA, userscript manager, or none), to make
  mobile checks and bug reports easier.
- **Release 1.0 known limits** (kept on purpose): travel detection was a stand-in that always said
  "not travelling" (fixed in 1.2); error codes 1, 8, 9, 10, 13, 16, 17 and 18 aren't checked against Torn's docs
  page yet; there is no page-`fetch` fallback without a userscript manager.
- **Sidebar row instead of the floating button (1.1).** `src/sidebar.js` adds a **Shop Monitor**
  row to Torn's "Areas" menu (`[class*="areas___"]`) and to the mobile menu
  (`#fly-out-panel [class*="areasMobile"]`), appended at the **end of the list**. Torn's class names end in a hash that changes with Torn releases, so menus are found by
  partial class name and rows by their `nav-...` ids. The row is built from **empty copies** of a
  Torn row's own elements (row > areaRow > link > icon wrap + name), so it looks like Torn's rows
  in light and dark mode, with our own shop icon filled with Torn's icon gradient. Torn's
  `active...` (current page) and `attention...` classes are not copied. Clicking it opens or
  closes the panel and never navigates. A badge shows the number of items in the alert popup, or a
  red "!" when checking has stopped.
- **The row is put back after Torn redraws the sidebar** (React): a `MutationObserver` on the page
  re-checks 250 ms after changes, plus a repair check every 5 s. A check only looks for our row, so
  it is cheap, and our own insert can't loop.
- **The row is appended once and never moved.** Rows that Torn or other scripts (TornTools,
  Fortie) add later may end up below it; that's fine. Keeping it last by moving it back was tried
  and dropped: it moved too much, and two scripts that both force "last" keep swapping places.
  After a redraw the row is appended again, so it is at the end again then.
- **No floating button (removed after 1.2.1).** Until then a draggable floating button showed
  where no sidebar row could be reached. The sidebar row covers desktop and mobile (Torn PDA
  included), so it was removed. Where no row can be shown, the panel opens from the
  Tampermonkey menu on desktop; alert popups still show on every page. A `buttonPos` value saved
  by older versions is left in storage and not used.
- **Approach cross-checked** against a saved torn.com page (desktop, dark mode) and the
  "-Fortie- Torn Enhancement Suite" script on Greasy Fork, which does the same (that script has no
  license, so only the approach was used, no code). Unlike it, we don't copy the Home row's
  `active` class, which made its entry look like the current page.

- **Key levels table.** The API key tab shows what each key level unlocks (`KEY_LEVELS_TABLE` in
  `src/view.js`). The same table is in README.md and docs/greasyfork.md; change all three
  together, and the wording follows `capabilities()` in `src/keyinfo.js`.

  | Feature | Public / Minimal | Limited | Full |
  |---|:---:|:---:|:---:|
  | Alerts when items are in stock. Pauses while you're travelling, abroad, in hospital or in jail | V | V | V |
  | Shows in the alert if you have enough cash to buy the stock, and how many you can afford | | V | V |
  | Counts what you bought today from your Torn activity log and stops alerting once the daily limit is reached | | | V |

- **Key access level from `/v2/key/info`.** Any key can read it, so the script knows up front
  what the key may read and makes no more calls that are bound to fail with code 16.
  - **Save** now tests the key with `/v2/key/info` instead of the shop stock. It is still exactly
    one call, and its answer is stored, so no second one follows.
  - Capabilities come from the response's `selections` lists first, with the key type as a
    fallback. Anything unknown (not read yet, a Custom key without lists) counts as allowed, and
    the code 16 handling stays as the safety net.
  - The result is stored per device in the platform settings (`keyInfo`) with `keyTag`, a short
    non-reversible hash that says which key it belongs to, never the key. The player, faction and
    company IDs in the response are not stored.
  - The leader reads it once per key and again after 24 h, never while paused, idle, stopped or
    away. A failed read never holds stock checks back; it is retried after at least 5 minutes.
    After code 1 or 2 it isn't asked again until a new key or **Resume**, so a refused key adds no
    repeated calls while the next stock check is still to come.
  - Only the log is gated. A key not allowed to read it is counted by hand without any log call,
    and the log is tried again when the answer changes. Status reads are not gated: every key can
    read `/v2/user/basic`, and a wrong list would silently switch travel detection off.
- **Wallet from the status call (plan 04).** The alert shows the wallet and caps **You can buy
  now** by it ("37 (wallet)", or "0: not enough cash on hand").
  - No extra calls: the status read before every check asks `/v2/user?selections=basic,money`
    instead of `/v2/user/basic` when the **Show how many you can afford** option is on (default)
    and the key can read money (`capabilities().money`: Limited, Full or a Custom key with
    `money`). Without that, the URL stays exactly `/v2/user/basic`, so nothing changes for lower
    keys or with the option off.
  - Only `money.wallet` is kept, in `tssm.travel` (`extra: { wallet, walletAt }`), because every
    tab shows it. Vault, bank, points, faction and networth are dropped when parsing.
  - The wallet never blocks or delays an alert: the user can take cash out of the bank. It is used
    only when read in the last 5 minutes (`WALLET_FRESH_MS`); older, it counts as unknown.
  - The Wallet line is compared with the cost of everything stock and allowance allow
    (`fullCost = min(stock, allowance left) x price`), not with the whole allowance, so 5 in stock
    with 80 left never asks for cash that can't be spent. Enough: green (`tssm-ok`)
    "$250,000 · enough for all 80". Not enough: red (`tssm-warn`) "$1,000 · add $200
    for all 80" (`walletShort`). Nothing to buy (no stock, 100 of 100) or no price: the plain
    amount, no colour. With several items each row is checked against the whole wallet, as they
    are bought one at a time.
  - Fallback: if the combined call answers code 16 (confirmed live for a Public key: the whole
    call fails, no partial body) or comes back without `profile.status`, the tracker retries once
    with `/v2/user/basic`, counts that retry in "API calls, last 60 s", and asks basic only
    (`extrasOff`) until Save, Resume or a change in the key info. Travel detection never depends
    on the wallet.
  - `statusUrl(extras)` and the `extra` part of `parseUserStatus` are the shared foundation for
    plan 08 (travel arrival), which only adds its `travel` selection.
- **Exact landing time from `travel` (plan 08).** `status.until` is empty while flying, so the
  landing time comes only from the `travel` selection (`arrival_at`, Unix seconds).
  - No extra calls: when the key can read travel (`capabilities().travel`: Minimal or higher),
    the status read asks `/v2/user?selections=basic,travel` (`basic,money,travel` with the
    wallet). The same fallback as for the wallet applies: code 16 or a body without
    `profile.status` means one retry with `/v2/user/basic` and basic only (`extrasOff`) until
    Save, Resume or a change in the key info; then a flight is re-read every 5 minutes as before.
  - Only `destination`, `departedAt` and `arrivalAt` (ms) are stored, in `tssm.travel`
    (`extra.travel`); `method` and `time_left` are dropped (`arrival_at` doesn't drift).
  - Flying home (`destination: "Torn"`): the next status read is 3 s after landing
    (`LANDING_GRACE_MS`), with no 5-minute floor, as the time is exact. Flying out: no reads until
    landing abroad (and at least 5 minutes); abroad keeps the 5-minute re-check, as there is
    nothing to buy abroad in the city shops.
  - The panel's "Your status" row and the pill tooltip say "Traveling to Torn, lands 14:05 TCT
    (in 4 min)" (TCT = UTC) or "Abroad in Mexico"; the Status line keeps Torn's own description.
- **Landing heads-up (plan 08).** Option **Check the shops 1 minute before you land in Torn** (on
  by default, `landingHeadsUp`; disabled with "Needs a Minimal key or better" when the key can't
  read travel).
  - Why one stock check 60 s before landing (`LANDING_LEAD_MS`): the user lands in a minute and
    can go to the shop at once, instead of waiting for the first check after landing. It costs
    one stock call per flight home; no log read, since nothing can be bought from the city shops
    in the air, so the count from before the flight is still right.
  - The read at that time still says Traveling. The poller then runs the normal stock check and
    calls `onResult(parsed, at, { preLanding: { arrivalAt } })`; `decideAlerts` runs as if the
    user were here (`travelling: false`). The alert stores `preLandingAt` so the popup header says
    "(!) In stock: you land in Torn in 1 min" until the landing time.
  - Items that alert count as notified as usual, so they don't alert a second time on landing
    while still in stock.
  - `onAway` isn't called on that path: it would clear the alert the check is about to show and
    re-arm its items. If the user is still Traveling after landing (a delay), the next read calls
    `onAway` as usual, which closes the popup and re-arms the items.
  - Once per flight: `preLandingDoneFor` (the flight's `arrivalAt`) in `tssm.travel`, so a tab
    takeover or Resume in between doesn't repeat it; a new flight has another `arrivalAt`.
  - After the heads-up, `nextCheckAt` is the landing time + 3 s whatever the result (a stop error
    still stops checking as usual).
- **Market value from `/v2/torn/{ids}/items` (plan 05).** The watch list and the popup show
  Torn's market value next to the shop price: "Market $4,950 · +$2,450 each".
  - One call reads every watched item (comma-separated IDs, at most 100 per call, sorted so the
    URL is stable for Torn's 29 s cache), so watching 1 or 30 items costs the same. The item
    market endpoints (`/v2/market/{id}/itemmarket`, `/itemhistory`) were not used: one call per
    item.
  - Read at most once an hour by the leader while checking runs (option **Show market value**,
    on by default), after the stock check; none while paused, idle, stopped, away or at the
    daily limit. A newly watched item makes it due at once, so its value shows at the next check.
    Each request counts in "API calls, last 60 s".
  - Watched (switched-on) items only. Values live in shared `tssm.market`, so every tab shows
    them; the key never does. Unwatched rows never show a value, so the shop lists don't look
    half-filled.
  - Only `id`, `is_tradable` and `value.market_price` are read (`0` means no market value).
    The deprecated value fields (removed by Torn on 2027-01-01) are never used; a test checks
    `src/market.js` never names them. Untradable items show "Not tradable".
  - A failed read keeps the old values and waits at least 15 minutes (backoff after that); it
    never affects stock checks. Key problems are left to the stock check, which stops checking.
  - `formatNumber`/`formatMoney` moved to `core.js` (market.js needs them and view.js imports
    market.js); view.js re-exports them.

## Gotchas
- **The script stays off the attack page** (`page.php?sid=attack&user2ID=...`). The header's
  `@exclude https://www.torn.com/page.php?sid=attack*` covers userscript managers; `boot()` also
  returns at once there (`isExcludedPage()` in `src/main.js`), because Torn PDA may not honour
  `@exclude`, and the check works whatever order the URL parameters are in. `@exclude` (a glob)
  is used rather than `@exclude-match`, as managers treat `?query` in match patterns differently.
- **Torn's mobile menu selector** `#fly-out-panel [class*="areasMobile"]` came from the Fortie
  script (the saved torn.com page was desktop only); the Torn PDA live check (1.1) confirmed the
  row shows there. If Torn's markup changes, the row won't show there; update the selector in
  `src/sidebar.js` (`MENUS`).

- **`\u` escapes written by Claude Code's file tool were turned into the real characters**
  (`…` became `...` as one character, `×` became a multiplication sign). The source looked
  fine in the tool but wasn't ASCII. This went unnoticed in `src/core.js` from milestone 2 until
  `test/source.test.js` (milestone 5) checked every source file. Lesson: rely on the ASCII test,
  and run `scripts/ascii-escape.mjs` after writing source with escapes. It happened again in
  milestone 8 (a curly apostrophe in `src/purchases.js` and `src/view.js`); the ASCII test caught
  it at once.
- **Sound needs a user interaction in the leader tab.** Browsers block audio until the user has
  clicked or tapped that page once. Normal use of Torn counts; **Test sound** also unlocks it.

- **Torn PDA key placeholder.** PDA replaces the literal placeholder text everywhere in the script,
  so it must appear exactly once (in `src/platform.js`). A test counts it. Don't write it out in
  comments or other files under `src/`.
- **`PDA_httpGet` with headers.** Torn PDA's own `userscripts/TornPDA_API.js` defines
  `PDA_httpGet(url, headers = {})` (headers optional "for backwards compatibility") and resolves to
  `{ status, statusText, responseText, responseHeaders }`, which is what the script uses. No minimum
  PDA version is given: on a very old PDA that ignores headers, Torn answers code 2 and the script
  stops at once as "API key rejected" (no repeated calls). Confirmed on a real phone in the milestone 9 check (step 3 passed).
- **Torn PDA can't take a pasted script here; Greasy Fork is the way in.** Testing builds go to
  Greasy Fork as an unlisted script from a GitHub pre-release (`vX.Y.Z-rc.N` tag). A tag pushed
  before GitHub Actions was allowed on the repo never ran its workflow (`v1.0.0-rc.1`); pushing a
  new tag fixed it.
- **Two tabs at the exact same moment** can both write the leader lock; each reads back the lock
  and the last write wins, so at worst one extra call happens. The shared next-check time keeps
  this from repeating.
- **Line endings:** git on Windows converts LF to CRLF on checkout. Tests that compare generated
  text normalise line endings first.
- **Error codes** 1, 8, 9, 10, 13, 16, 17 and 18 still need checking against Torn's API docs page.
- **`status.until` is a Unix time in seconds, not a duration** (hospital or jail release). It is
  **empty while flying** (confirmed live 2026-12-01, flight from China to Torn), so it is not the
  landing time: that comes only from `travel.arrival_at` (plan 08). `0` or `null` (as when abroad
  or flying) means "no end time": ask again in 5 minutes. A small positive value (before 2001) is
  read as seconds from now, in case Torn ever sends a duration.
- **Hospital and jail can end before `status.until`** (early discharge, revive, bail, bust).
  `planAway` keeps `resumeAt` at the release time and adds `recheckAt` (now + 30 min, Hospital
  and Jail only, when that is before `resumeAt`). The leader wakes at the earlier of the two; the
  wake-up reads the status first and only goes on to the shops if it says Okay, so a recheck while
  still inside is one status call and nothing else. Federal is left out (it does not end early).
- **`travel` holds the last flight even when Okay.** Its `destination` and times are only used
  while the status is Traveling or Abroad; when Okay they describe an old flight and are ignored.
  A user who never flew gets `method`, `departed_at` and `arrival_at` as `null`.
- **At the heads-up read the new plan has no `preLandingAt`.** `planAway` only sets it while it is
  in the future, and the read made at that moment is at or after it. The poller therefore uses
  the `preLandingAt` planned by the previous read for the same flight (same `arrivalAt`).
- **A Public key can read `/v2/user/basic`** (Torn's OpenAPI spec: "Requires public access
  key"), so travel detection works with every key level. The code 16 handling stays as a safety
  net only.
- **The status is in `/v2/user/basic`, not `/v2/user/travel`.** `/v2/user/travel` returns only
  `{ travel: { destination, method, departed_at, arrival_at, time_left } }` (Minimal key), with no
  `profile.status`. The first 1.2 build called it; every read failed, checking carried on, and
  the status stayed OK during a real flight. Fixed by switching to `/v2/user/basic` and showing
  failed reads in the panel. Lesson: check a response shape against Torn's spec
  (https://www.torn.com/swagger/openapi.json) before building on it.
