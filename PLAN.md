# Torn Shop Stock Monitor — Userscript Plan

Plan as of 2026-11-27. Exported from the planning doc for use in Claude Code.

## Notes for Claude Code

- The user works on **Windows**. Commands and paths must work there.
- Ask for approval before creating or editing each file and before running each command. Show the exact command.
- Tests use Node's built-in `node:test` only, and must **never** call the network. The stock data fixture is `test/fixtures/cityshops.json` (a real `/v2/torn/cityshops` response: 14 shops, 110 items). The purchase log fixture is `test/fixtures/userlog.json` (a real `/v2/user/log?log=4200` response: 5 shop buys, anonymised before the repo went public: entry IDs and times of day replaced).
- No API key is ever written into code, tests, docs or the command line. Tests use made-up keys and fake responses.
- Milestones 1–8 are done (milestone 8's live check confirmed a Full Access key for the log and that `from` filters). Milestone 9 is done: the Torn PDA check passed and 1.0.0 is released. The items still under "Open items" use the stand-ins listed there.

## Overview

One userscript checks Torn's city shop stock every 30 seconds and shows a popup with a shop link as soon as a watched item is back in stock. Example: watch Glue in the Print Store.

What it does:

- You pick one or more items to watch from a built-in item list.
- When a watched item goes from 0 to in stock, a popup shows: the stock now, the unit price, how many you can still buy today, the total cost, and a button that opens the shop.
- It keeps count of how many city shop items you have bought today (limit 100, across all shops) and resets at 00:00 Torn time (TCT, which equals UTC).
- It runs in desktop browsers (Tampermonkey or Violentmonkey) and on mobile (Torn PDA, or Tampermonkey on Android).

What it does not do: it never buys, clicks or fills anything for you. Buying stays manual, in line with Torn's rule against automating actions.

## What we know

One request to `GET https://api.torn.com/v2/torn/cityshops` returns every shop at once, so watching 1 or 30 items costs the same: one call per check.

| Fact | Value | Where it comes from |
| --- | --- | --- |
| Response shape | `cityshops[]` → `{id, name, items[]}`; each item `{id, name, price, stock: {current, default}}` | User's pasted response |
| Shop IDs | 100 Big Al's Gun Shop, 101 Sally's Sweet Shop, 102 TC Clothing, 103 Bits 'n' Bobs, 104 Jewelry Store, 105 Super Store, 106 Cyber Force, 107 Docks, 108 Post Office, 109 Pawn Shop, 110 Pharmacy, 111 Nikeh Performance, 112 Recycling Center, 113 Print Store | User's pasted response |
| Key level needed | Public (the lowest) for shop stock and the user's status (`/v2/user/basic`); **Full Access** for the purchase log | [torn-cargo-assistant](https://github.com/loxley314/torn-cargo-assistant); user's live check (milestone 8) |
| Auth | Header `Authorization: ApiKey <key>`, never in the URL | User's curl example |
| Server cache | Every response is cached for 29 s, so checking more often than every 30 s gains nothing | [Torn OpenAPI spec](https://www.torn.com/swagger/openapi.json) |
| Request limit | 100 requests per minute per user, across all keys | [Torn API docs](https://staticfiles.torn.com/api.html) |
| Errors | HTTP 200 with `{"error": {"code": N, "error": "..."}}`; a missing or bad key gives code 2 | Unauthenticated test call |
| Invalid-key risk | Repeated calls with an invalid key can get a temporary IP ban | [Torn API docs](https://staticfiles.torn.com/api.html) |
| Daily buy limit | 100 items per Torn day, across all East Side shops combined | [Torn wiki: City](https://wiki.torn.com/wiki/City); the user's log shows exactly 100 items bought on each of 5 days, in 3 different shops |
| Purchase log | `GET https://api.torn.com/v2/user/log?log=4200` returns only "Item shop buy" entries (log type 4200, category "Shops"); no `cat` parameter is needed | User's log response (`test/fixtures/userlog.json`) |
| Log entry shape | `{id, timestamp, details: {id: 4200, title, category}, data: {item, quantity, cost_each, cost_total, area}, params}`; `timestamp` is Unix seconds, `area` is the shop ID, newest entry first | User's log response |
| Shared stock | Shop stock is shared by all players, so it can sell out in seconds | Torn forum guides |

`GET https://api.torn.com/v2/key/info` ("Available for any key") returns the key's access type
and level, the selections it may read and its log permissions (Torn OpenAPI spec v6.22.0). The
script reads it when a key is saved and once a day.

| Endpoint | Needs |
| --- | --- |
| `/v2/key/info` | Any key |
| `/v2/torn/cityshops` | Public |
| `/v2/user/basic` | Public |
| `/v2/user/travel` | Minimal |
| `/v2/user/money` | Limited |
| `/v2/user/log` | Full (confirmed live in milestone 8) |

`/v2/user` also takes a comma-separated `selections` list, so one call can read several parts:
`GET https://api.torn.com/v2/user?selections=basic,money` returns `{ profile, money }` (confirmed
live 2026-12-01 with a Full key, also with `travel`). `profile.status` has the same shape as in
`/v2/user/basic`; `money` is `{ points, wallet, company, vault, cayman_bank, city_bank, faction,
daily_networth }` with `wallet` a plain integer of dollars. The key needs the level of the most
demanding part (money: Limited); if it is too low, the whole call fails with code 16 (confirmed
live with a Public key). The script uses this for the wallet in the alert (plan 04) and for the
travel selection (plan 08): `GET https://api.torn.com/v2/user?selections=basic,travel` (Minimal
key) adds `travel: { destination, method, departed_at, arrival_at, time_left }`, with `destination`
`"Torn"` on the way home and the times in Unix seconds (`method` and the times `null` if the user
never flew). It describes the last or current flight, so it only counts while the status is
Traveling or Abroad. `profile.status.until` is **empty while flying** (confirmed live
2026-12-01), so `arrival_at` is the only landing time.

`GET https://api.torn.com/v2/torn/{ids}/items` (Public key; `ids` one item ID or a
comma-separated list) returns `items[]` with, among others, `id`, `name`, `is_tradable` and
`value.market_price` (Torn's "Market value"; `0` for items that don't trade) (Torn OpenAPI spec
v6.22.0). The script reads only those fields, for the watched items, once an hour (plan 05).
`value.vendor`, `value.buy_price` and `value.sell_price` are deprecated and removed on
2027-01-01; the script never uses them.

Two points from the sample that shape the design:

- **Items at 0 still appear.** Glue shows `"current": 0`. So the response seems to list what each shop offers right now, including sold-out items. Cyber Force, Pawn Shop and Recycling Center come back with an empty `items` list. The user says some items and shops are missing; the catalog below handles that.
- **An item can disappear from the response.** The script treats a watched item that is missing from the response as "not offered right now": no alert, and it shows as "not listed" in the panel.

## Decisions

| Question | Decision | Affects |
| --- | --- | --- |
| Which browsers? | Desktop: Chrome or Firefox with Tampermonkey or Violentmonkey. Mobile: Torn PDA first, Tampermonkey on Android (Kiwi or Firefox) second. iOS Safari with the Userscripts app is best effort. | Compatibility |
| When do alerts work? | Only while at least one Torn page is open (it can be a background tab) and the user is not flying or abroad. A system notification is optional for when the user is in another tab. | Polling, Alert |
| One item or a list? | A watch list of any length; one item is just a list of one. | Catalog, Alert |
| How are purchases counted? | Read the activity log through the API (`/v2/user/log?log=4200`, "Item shop buy"), counting today's entries. Catches buys from any device; needs a Full Access key (confirmed in the live check). Manual +/− stays as a backup. | Purchase tracking |
| Alert only, no buying? | Yes. The script only alerts and links to the shop; it never clicks Buy or fills in a quantity. | All |

## Architecture

The script is nine small modules joined into one installable file; only the leader tab talks to Torn, and every tab can show an alert.

```
Leader tab timer (leader.js) ──check──> API client (api.js) <──request/JSON──> Torn API /v2/torn/cityshops
                                             │ stock JSON
                                             v
Purchase tracker (purchases.js) ──bought──> Core logic (core.js + catalog.js) ──results──> Shared state (localStorage)
  reads /v2/user/log every 2 min    today      merge items, decide alerts,                 stock + leader lock,
  manual +/- as backup                         work out amount and cost                    never the key
                                             │ item back in stock                               │ status
                                             v                                                  v
Sound and notification <────────────── Alert popup                                       Settings panel
  optional beep, GM_notification         stock, price, can buy, cost, Go to shop          watch list, key, interval,
                                                                                           bought today X of 100

Platform layer (platform.js), used by the API client, the settings panel and the purchase tracker:
  Torn PDA: PDA_httpGet and the PDA key   |   Tampermonkey: GM_xmlhttpRequest and GM_setValue
```

A check runs left to right across the top row, the core logic decides in the middle, and the bottom row is what the user sees. The platform layer hides the differences between Torn PDA and Tampermonkey.

## Item catalog

The item list is hardcoded once, then filled in automatically by any new item the live API shows, so a missing item never blocks the user.

1. **Hardcoded list (`catalog.js`).** Built from `test/fixtures/cityshops.json`: 14 shops, 110 items, each stored as `{itemId, name, shopId, shopName, price}`. Items the wiki lists for shops that came back empty (Cyber Force and others) are added by hand and marked `source: "wiki"`.
2. **Live merge.** On every check, any item or shop in the response that isn't in the catalog is added to a stored "extra items" list and shows up in the picker. Prices are updated from the live data, because the alert must use today's price.
3. **Keyed by item ID, not name.** IDs are stable; names like "Spray Paint : Black" have odd spacing. The picker shows names, grouped by shop, with a search box.
4. **ASCII-only source.** Two car names contain accents (Çagoutte 10-6, Papani Colé). They are written as `\u` escapes in the code, because some Torn PDA imports break on non-ASCII files.

Watch list entry: `{itemId, shopId, enabled, minStock}`. `minStock` is optional (default 1): for example, alert only when at least 50 are in stock.

## Polling and the leader tab

Only one Torn tab checks the API, every 30 seconds by default, which is 2 of the user's 100 calls a minute. The purchase log adds 1 call every 2 minutes. Since 1.2 each check starts with a status call, so about 4-5 calls a minute in total.

- **Travel and status (1.2).** Before each stock check the leader calls `GET https://api.torn.com/v2/user/basic` and reads `profile.status.state`. Shops can only be used in state `Okay`. Any other state (`Traveling`, `Abroad`, `Hospital`, `Jail`, `Federal`, ...) pauses stock checks and log reads until `status.until` (a Unix time in seconds), and for at least 5 minutes; then the status is read again. `status.until` is empty while flying; with a Minimal+ key the same call reads `travel` (plan 08), so a flight home ends 3 s after `arrival_at` (with an optional stock check 60 s before landing) and a flight out at landing abroad. The pause is kept in shared `localStorage` (`tssm.travel`), so a tab that takes over keeps it. A failed status read never holds checking back; code 16 turns the travel check off until a new key or Resume.

- **Interval.** Default 30 s, adjustable from 30 to 300 s. It can't go below 30 s, because Torn caches each response for 29 s.
- **One leader tab.** Each tab gets a random ID. The leader writes `{tabId, time}` to a lock in `localStorage` every 10 s. If the lock is older than 25 s (tab closed or frozen), another tab takes over. Results go to `localStorage` too, so every open tab shows the same status. Only stock data is shared this way, never the key.
- **Shared state between devices.** None: phone and PC each check on their own. Two devices use 4 calls a minute, still far under the limit.
- **Background tabs.** Desktop browsers slow timers in hidden tabs to about once a minute, so an alert can arrive up to about 60 s late. Mobile browsers usually pause pages in the background entirely; on mobile, alerts arrive when the Torn page or Torn PDA is in the foreground.
- **Call counter.** The panel shows calls in the last 60 s, so the user can see what this script adds next to TornTools and other scripts.
- **Pause.** A pause switch in the panel stops all checks. Checking also stops by itself when the watch list is empty or every watched item is switched off.

## Alert popup

An alert fires once when a watched item goes from out of stock to in stock. It fires again only after the item has sold out and come back.

**When it fires**

- For each watched item, it tracks the last state: `out`, `in` or `not listed`. An alert fires on the change `out`/`not listed` → `in` (and stock ≥ `minStock`).
- On the first check after a page loads, items already in stock alert too, so the user doesn't miss stock that came back while Torn was closed. This can be switched off. Moving to another Torn page isn't "closed": every tab writes the time to `tssm.seen` every 10 s and when leaving a page, and alert states are only cleared when neither that nor the leader lock is under 25 s old (since 1.2.3).
- There is no alert while the user can't buy (status not "Okay": flying, abroad, hospital, jail, ...). Since 1.2, stock checks and log reads pause too (see Travel and status below), and the alert fires once they're back in Torn if the item is still in stock. There is also no alert if today's allowance is used up (100 of 100 bought). The panel shows the item as "in stock, daily limit reached" instead. Since 1.2.1, stock checks and log reads also pause at 100 of 100 until 00:00 TCT, or until the count is set below 100 by hand; Status says "Paused: daily limit reached".
- **Snooze 10 min** silences one item, also across page changes and a reopen of Torn (since 1.2.3; before, a page change ended it). **Go to &lt;shop&gt;** snoozes the item the same way, for the same `SNOOZE_MS`, so the alert comes back if the user forgets to buy. **Dismiss for the day** (or the popup's ×, for every item in it) mutes the item until 00:00 TCT, even if it sells out and comes back meanwhile. Before this change (up to 1.2.0) Dismiss only lasted until the next sold-out and back cycle, so a short dip below min stock brought the alert back.

**What it shows (one row per item, several items share one popup)**

| Field | How it's worked out | Glue example |
| --- | --- | --- |
| Item and shop | From the catalog | Glue, Print Store |
| In stock now | `stock.current` | 640 |
| Price each | `price` from the live response | $15 |
| You can buy now | min(stock, 100 − bought today) | min(640, 100 − 20) = 80 |
| Total cost | You can buy now × price each | 80 × $15 = $1,200 |
| Allowance left | 100 − bought today | 80 of 100 |
| Checked | Time since the data was fetched | 12 s ago |
| Button | **Go to Print Store**: opens the shop page and snoozes the item | Link from the store table |

The 100 is shared by all shops. When several items alert at once, each row uses the full remaining allowance, and a footer says the allowance is shared ("80 left today, shared across all shops").

**How it looks and sounds**

- In-page popup, fixed in the top right on desktop, and a full-width bottom panel on screens under 600 px. Buttons are at least 44 px tall for tapping.
- The popup's **–** minimizes it to a 56 px rounded-square floating button in the bottom-right corner, with a badge counting the items; a click opens the popup again. The choice is kept in shared `localStorage` (`tssm.popupMin`), so every tab follows it, and cleared once no item is left, so the next alert opens in full. A new alert while minimized pulses the button (not under `prefers-reduced-motion`); sound, notification and title flash work as before.
- Optional sound: a short beep played through the browser's audio. Browsers only allow sound after the user has clicked or tapped the page once, so the panel has a **Test sound** button that also unlocks it.
- Optional system notification (desktop): uses Tampermonkey's `GM_notification`. Clicking it opens the shop link.
- The page title flashes "(!) In stock" until the user returns to the tab.

## Daily purchase tracking

The script counts today's city shop purchases from the activity log through the API, so buys on any device count. The count resets at 00:00 TCT, and the user can still correct it by hand.

**The Torn day**

- TCT is UTC, so the day key is the UTC date, for example `2026-11-27`. The count is stored as `{day, bought}`.
- On every check and every page load, if the stored day isn't today's UTC date, the count resets to 0. No timer is needed, so a sleeping laptop or a closed tab can't miss the reset.
- The panel shows the time left until reset, for example "Resets in 3 h 12 min".

**Reading the purchase log**

1. Every 2 minutes, and right before an alert is shown, the leader tab calls `GET https://api.torn.com/v2/user/log?log=4200&from=<00:00 TCT today>&limit=100`, with the key in the `Authorization` header as for every call. Log type 4200 is "Item shop buy" (category "Shops"), so no `cat` parameter is used.
2. `from` is today's 00:00 UTC as a Unix timestamp in seconds. The live check confirmed that Torn filters by `from`. The script also drops every entry whose `timestamp` is before 00:00 TCT itself, as a safety net. `limit=100` is a safe upper bound: each buy is one entry, whatever its quantity, and every entry is at least 1 item, so 100 items a day means at most 100 entries.
3. Only entries with `details.id` 4200 count. For each one the script reads `data.quantity` (never counts entries), adds them up, and saves the total as today's count. Example: two entries, 60 Glue and 1 Lanyard, make 61. `data.area` is the shop ID and `data.item` the item ID, so the panel can list today's buys by shop and item.
4. Entries come newest first. `_metadata.links.prev` points to older entries; the script never follows it, because one page covers a whole day.
5. A successful log read sets today's count. A manual change made while the log works is replaced at the next read.
6. If a log call fails, the last count stays and the panel shows how old it is.

Sample entry (from `test/fixtures/userlog.json`): 100 Empty Blood Bags (item 731) bought in the Pharmacy (area 110) at $15,000 each, $1,500,000 in total.

This adds 0.5 calls a minute, so the script uses about 2.5 of the user's 100. The log needs a Full Access key (confirmed in the live check). If the key's level is too low (code 16), counting switches to manual and the panel says so in red, naming Full Access, while stock checks carry on. The **− / +** and **Set to…** buttons stay as the backup for manual mode.

**Confirmed in the live check (2026-11-27)**

- The lowest key access level that can call `/v2/user/log?log=4200` is Full Access.
- `from` filters by time. Without it, the last 10 shop buys came back (20 Nov to 27 Nov). With `from` set 1 s after the 26 Nov buy, only the 27 Nov buy came back. With `from` at 00:00 TCT, only today's buy came back. The script's own timestamp filter stays as a safety net.

## Settings panel and API key

The key lives only in the user's own browser's userscript storage (or in Torn PDA). It's never in the code, a file or a chat.

**Where the key is kept**

| Platform | Where the key comes from | Where it's stored |
| --- | --- | --- |
| Desktop (Tampermonkey, Violentmonkey) | The user pastes it into the panel once | `GM_setValue`: the userscript manager's own storage, which Torn's page scripts can't read |
| Torn PDA | The `###PDA-APIKEY###` placeholder, which PDA fills in with the user's PDA key at run time | Not stored by the script |
| Fallback (no GM storage) | The user pastes it into the panel | `sessionStorage`, which needs entering again in each new session; the panel warns about this |

**Key rules**

- Use a dedicated key named "Shop Monitor", at Full Access if purchase counting is wanted (Public otherwise), so it can be revoked on its own.
- Format check on save: 16 letters and digits. Then one test call: code 2 means the key is rejected and not saved. A second test call to the log tells whether purchase counting will work.
- Sent only in the `Authorization` header to `api.torn.com`, through `GM_xmlhttpRequest` or `PDA_httpGet`. Never through the page's own `fetch`, never in a URL.
- Never written to logs: the logger masks it as `ABCD…` (first 4 characters).
- Test key vs production key: the panel stores one key. For testing, the user pastes the test key, then replaces it. Automated tests use made-up keys and fake responses only.

**Panel contents**

- Opened from a "Shop Monitor" row in Torn's sidebar menu (since 1.1; the floating button was removed after 1.2.1) and, on desktop, from the Tampermonkey menu.
- **Status:** last check, next check, leader tab yes/no, calls in the last 60 s, last error.
- **Watch list:** search box, items grouped by shop with stock and price from the last check, an on/off switch and optional min stock per item.
- **Today:** bought X of 100, − / + / Set to…, time until reset.
- **Options:** check interval, sound on/off with Test sound, system notification on/off, alert for items already in stock on load, pause.
- **API key** (desktop only): masked field, Save, Remove.

## Desktop and mobile compatibility

One file runs everywhere: a small platform layer picks Torn PDA's tools or the userscript manager's tools when the script starts, and the rest of the code never knows which it got.

**Script header**

```
// @match        https://www.torn.com/*
// @run-at       document-end
// @noframes
// @connect      api.torn.com
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
```

**Platform layer**

| Need | Torn PDA | Tampermonkey / Violentmonkey | Last resort |
| --- | --- | --- | --- |
| Detect | `typeof window.PDA_httpGet === 'function'` | `typeof GM_xmlhttpRequest === 'function'` | Neither found |
| API request | `PDA_httpGet(url, headers)` | `GM_xmlhttpRequest` wrapped in a Promise, 15 s timeout | `fetch` (may be blocked by torn.com's security policy) |
| Settings storage | `localStorage` (prefix `tssm.`) | `GM_getValue` / `GM_setValue` | `localStorage` |
| Key | `###PDA-APIKEY###` | Panel + `GM_setValue` | Panel + `sessionStorage` |

The script never hooks or changes Torn's own page code: purchases come from the API log, so no `unsafeWindow` is needed.

One thing to check during the build: whether `PDA_httpGet` accepts a headers argument. If it doesn't, decide with the user before going further. Torn still accepts the key as `?key=` in the URL, but keys in URLs can end up in logs, so it isn't the default.

**Layout**

- All styles are scoped under one `#tssm-root` element with its own class prefix, so they don't clash with Torn or TornTools.
- Under 600 px: the panel opens full screen and alerts show as a bottom panel. Text at least 14 px, buttons at least 44 px tall.
- Colors follow Torn's light and dark modes, using the `dark-mode` class Torn puts on the page.

## Error handling

Every response is checked for `error.code` before anything else, because Torn returns errors with HTTP 200. Key problems stop all checks at once, to avoid the IP ban for repeated invalid-key calls.

| Problem | Codes | What the script does |
| --- | --- | --- |
| Key missing or wrong | 1, 2 | Stop checking; panel shows "API key rejected" and asks for a new key |
| Key can't be used | 10 (owner in federal jail), 13 (owner inactive), 16 (access level too low), 18 (key paused) | Stop checking; show the reason |
| Too many requests | 5 | Wait 60 s, then go on; show "Torn rate limit hit" |
| IP blocked | 8 | Stop for 10 min |
| API disabled or backend error | 9, 17 | Retry with backoff |
| Daily read limit | 14 | Stop until 00:00 TCT |
| Network error, timeout, invalid JSON | none | Retry with backoff: 30 s, 60 s, 120 s, then every 5 min; back to normal after one success |
| Unknown code | other | Log it, back off like a network error |

Codes 2, 5 and 14 are confirmed (a test call and the FF Scouter source). Codes 1, 8, 9, 10, 13, 16, 17 and 18 come from Torn's usual error list and still need checking against the docs page.

Code 16 on the purchase log only switches counting to manual; stock checks go on. Every error also shows in the status line with its time, and the popup never shows stock older than 2 minutes as "in stock now".

## Testing

All logic that decides something is written as plain functions and tested in Node without any network; real Torn calls happen only in live checks the user approves.

**Automated tests (Node's built-in `node:test`, no packages to install, runs on Windows)**

| Area | What's tested |
| --- | --- |
| Response parsing | `test/fixtures/cityshops.json`, plus variants: empty shop, missing item, unknown new item, missing fields |
| Alert decisions | Out → in fires once; in → in doesn't; in → out → in fires again; `minStock`; snooze; dismiss mutes until 00:00 TCT (also through a restock and a reopen); limit reached means no alert; flying or abroad holds the alert until the user is back |
| Amounts | min(stock, remaining) and total cost, including stock 0, 100 already bought, stock above 100 |
| Torn day | UTC day key and reset just before and after 00:00 UTC, across a month end and a year end |
| Errors | Each code to the right action; the backoff steps; key masking in log lines |
| Catalog merge | New item added, price update, IDs kept, accented names escaped |
| Purchase tracking | `test/fixtures/userlog.json` and copies of it: today's quantities add up (not entries); entries before 00:00 TCT and entries with another log type are ignored; the request URL is `/v2/user/log?log=4200...` with the key in the header only; code 16 switches to manual |
| Leader tab | Lock taken, refreshed, taken over when stale, using a fake clock and fake storage |

The API client gets a fake request function in tests, so no test can call `api.torn.com`.

**Live checks (only with the user's OK, using their test key)**

- One real call to confirm the response shape and the key check.
- Desktop: Chrome + Tampermonkey, Firefox + Violentmonkey, two Torn tabs open (only one should poll).
- Mobile: Torn PDA on Android, then Tampermonkey in Kiwi or Firefox on Android.
- A real alert: watch an item that sells out and restocks often, then buy a few and check the count goes up.

## Build milestones

Nine steps, each ending in something the user can check. Ask for the user's OK before each new file and each command.

**Project layout**

```
torn-shop-monitor/
  src/header.js       userscript header (@match, @grant, @connect)
  src/platform.js     PDA vs Tampermonkey: requests, storage, key
  src/catalog.js      hardcoded shops and items
  src/core.js         pure logic: parsing, alert decisions, amounts, Torn day, errors
  src/api.js          cityshops client, backoff
  src/leader.js       one checking tab
  src/purchases.js    purchase count from the user log
  src/ui.js           panel, popup, styles
  src/main.js         wires it together
  test/*.test.js      node:test tests + fixtures/cityshops.json
  build.mjs           joins src/ into dist/torn-shop-monitor.user.js (no packages)
  README.md           install steps, decisions, gotchas
  .gitignore          dist/ build output, node_modules/, .env, local notes
```

**Steps**

1. **Set up the project.** Confirm the folder on the user's PC, git repo, `.gitignore`, README.
2. **Catalog and core logic, with tests.** Catalog from the fixture; parsing, alert decisions, amounts, Torn day. All tested offline.
3. **Platform layer and API client, with tests.** PDA/Tampermonkey detection, key storage, requests, error handling and backoff.
4. **Leader tab and polling, with tests.**
5. **UI.** Floating button, panel, watch list picker, alert popup, sound, notification.
6. **Build script.** One installable `.user.js`; ASCII check; version number in the header.
7. **Desktop live check (with the user's OK).** Their test key, two tabs, a real alert.
8. **Purchase tracking.** Built: `src/purchases.js` with tests on the log fixture, the log call in the leader tab (every 2 min and before an alert), the Today section fed from the log. Live check done: the log needs a Full Access key, and `from` filters by time. Changed from this plan: no second test call to the log when a key is saved; the first log read shows the result within seconds.
9. **Mobile check, then release 1.0.** Torn PDA and Android Tampermonkey; Greasy Fork only if the user wants it public. Built: PDA notifications off (GMforPDA's `GM_notification` is a `confirm()`), catch-up when a page becomes visible, "Running in" status row, version 1.0.0 with `@license MIT` and `@author` for Greasy Fork. `PDA_httpGet(url, headers)` confirmed from Torn PDA's `TornPDA_API.js`. Scope agreed with the user: Torn PDA on Android only; open items ship as known limits. Torn PDA check passed on 2026-11-27 (all steps, rc.2 installed from Greasy Fork, unlisted); released as v1.0.0.

Purchase tracking comes after the desktop check on purpose: everything else can be built and used before the log details arrive, with the manual +/− counter in the meantime.

## Open items

| Item | Needed by | Stand-in until then |
| --- | --- | --- |
| Store links for 8 shops (table below) | Step 5 | Popup button opens the City map (`https://www.torn.com/city.php`) |
| ~~Travel detection~~ Built in 1.2: `/v2/user/basic` status before each check (see Travel and status above). A Public key can read it (Torn spec). Not `/v2/user/travel`: that one has no `profile.status`. | Step 5 | Done |
| Missing items: any items or shops not in the sample (e.g. Cyber Force's items) | Step 2 (optional) | Live merge adds them when they appear |
| Error code list from the API docs page | Step 3 (optional) | Codes as in Error handling |

**Store links**

| Shop ID | Shop | Link |
| --- | --- | --- |
| 100 | Big Al's Gun Shop | |
| 101 | Sally's Sweet Shop | `https://www.torn.com/shops.php?step=candy` |
| 102 | TC Clothing | |
| 103 | Bits 'n' Bobs | `https://www.torn.com/shops.php?step=bitsnbobs` |
| 104 | Jewelry Store | |
| 105 | Super Store | |
| 106 | Cyber Force | |
| 107 | Docks | |
| 108 | Post Office | |
| 109 | Pawn Shop | (probably only buys) |
| 110 | Pharmacy | `https://www.torn.com/shops.php?step=pharmacy` |
| 111 | Nikeh Performance | |
| 112 | Recycling Center | (probably only buys) |
| 113 | Print Store | |

## Sources

- [Torn API docs](https://staticfiles.torn.com/api.html)
- [Torn OpenAPI spec](https://www.torn.com/swagger/openapi.json) (first 100k characters read)
- [Torn wiki: City](https://wiki.torn.com/wiki/City)
- [Torn wiki: Print Store](https://wiki.torn.com/wiki/Print_Store)
- [FF Scouter V2 source](https://greasyfork.org/en/scripts/535292-ff-scouter-v2/code)
- [Torn PDA userscripts README](https://github.com/Manuito83/torn-pda/blob/master/userscripts/README.md)
- [Torn forum: Quick Links](https://www.torn.com/forums.php?p=threads&f=61&t=16050587)
- [torn-cargo-assistant (cityshops key level)](https://github.com/loxley314/torn-cargo-assistant)
