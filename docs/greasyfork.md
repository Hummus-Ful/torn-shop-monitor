Torn Shop Stock Monitor checks Torn's city shop stock every 30 seconds and shows a popup as soon as an item you watch is back in stock, with a button that opens the shop.

**It only alerts.** It never buys, clicks or fills in anything for you; buying stays manual, in line with Torn's rules.

## What it does

- Pick items to watch from a built-in list of every city shop item (search by item or shop). Optional minimum stock per item.
- When a watched item goes from sold out to in stock, a popup shows the stock, the price, how many you can still buy today, the total cost and a **Go to shop** button (it also snoozes the item for 10 min, so you're reminded if you forget to buy). Snooze 10 min, or Dismiss for the day (no more alerts for that item until 00:00 TCT).
- Counts today's city shop purchases (100 a day across all shops, resets at 00:00 TCT) from your activity log, or by hand. At 100 of 100, checking pauses (no API calls) until 00:00 TCT and starts again by itself.
- Optional beep and (desktop) system notification; the tab title flashes.
- Only one Torn tab checks the API, so several open tabs don't add calls: about 4-5 calls a minute in total, none while you're away or once you've bought your 100 for the day.

## API key

- **Torn PDA:** uses your PDA API key automatically.
- **Tampermonkey / Violentmonkey:** paste a key in the panel. Use a dedicated key named "Shop Monitor". What each key level lets the script do (a lower level still gets stock alerts; you count purchases by hand):

  | Feature | Public / Minimal | Limited | Full |
  |---|:---:|:---:|:---:|
  | Alerts when items are in stock. Pauses while you're travelling, abroad, in hospital or in jail | V | V | V |
  | Shows in the alert if you have enough cash to buy the stock, and how many you can afford | | V | V |
  | Counts what you bought today from your Torn activity log and stops alerting once the daily limit is reached | | | V |

- The key is stored only in your userscript manager's storage (or comes from Torn PDA), is sent only to api.torn.com in the `Authorization` header (never in a URL), and is never shared between tabs.

## Data use

The script only calls `https://api.torn.com/v2/torn/cityshops` (shop stock), `https://api.torn.com/v2/user/basic` (your status: Okay, flying, abroad, ...) and `https://api.torn.com/v2/user/log?log=4200` (your shop purchases, today only). Nothing is sent anywhere else.

## Known limits

- Alerts need an open Torn page (a background tab is fine on desktop; on phones, the page must be in the foreground).
- While you are flying, abroad, in hospital or in jail (any status other than "Okay"), checking pauses until your status says you're back (at least 5 minutes). In hospital or jail your status is also read every 30 minutes, so an early discharge, bail or bust resumes checking. "I'm back: check now" in the panel asks again at once.
