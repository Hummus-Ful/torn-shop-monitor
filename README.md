<a id="readme-top"></a>

<div align="center">

<h1>Torn Shop Stock Monitor</h1>

<p>
  A userscript for <a href="https://www.torn.com">Torn City</a> that watches the city shops and
  tells you the moment an item you want is back in stock.
  <br />
  <strong>It only alerts. It never buys, clicks or fills in anything for you.</strong>
  <br />
  <br />
  <a href="https://greasyfork.org/en/scripts/607810-torn-shop-stock-monitor"><strong>Install from Greasy Fork</strong></a>
  &middot;
  <a href="https://github.com/Hummus-Ful/torn-shop-monitor/issues">Report a bug</a>
  &middot;
  <a href="https://github.com/Hummus-Ful/torn-shop-monitor/issues">Request a feature</a>
</p>

[![Version][version-shield]][releases-url]
[![License: MIT][license-shield]][license-url]
[![Greasy Fork][greasyfork-shield]][greasyfork-url]

</div>

<details>
  <summary>Table of contents</summary>
  <ol>
    <li><a href="#about-the-project">About the project</a>
      <ul>
        <li><a href="#features">Features</a></li>
        <li><a href="#your-api-key-and-privacy">Your API key and privacy</a></li>
        <li><a href="#built-with">Built with</a></li>
      </ul>
    </li>
    <li><a href="#getting-started">Getting started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#install-in-a-desktop-browser">Install in a desktop browser</a></li>
        <li><a href="#install-in-torn-pda">Install in Torn PDA</a></li>
        <li><a href="#updating">Updating</a></li>
      </ul>
    </li>
    <li><a href="#usage">Usage</a></li>
    <li><a href="#known-limits">Known limits</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

## About the project

City shop items sell out fast and restock at random. Instead of refreshing shop pages, Torn Shop
Stock Monitor checks the stock of every city shop through the Torn API every 30 seconds and pops
up an alert, with a button that takes you straight to the shop, as soon as a watched item is in
stock again. Buying stays manual, in line with Torn's rules.

<p align="center">
  <img src="docs/images/alert-popup.png" alt="Alert popup: Hammer in stock at Big Al's Gun Shop, with stock, price, how many you can buy, total cost and a Go to shop button" width="380" />
</p>

### Features

| Feature | What it does | Key needed |
|---|---|:---:|
| Watch list | Pick items from every city shop (search by item or shop), with an optional minimum stock | Any |
| Restock alerts | Popup with the stock, price, how many you can buy, total cost and a **Go to shop** button | Any |
| Wallet check | Shows your cash and how many you can afford: green when it is enough for everything you can buy, red with the amount to add when it isn't. An optional **Company funds** button copies the missing amount and open the page to withdraw it | Limited or Full |
| Market value | Torn's market value and the gain or loss per item, in the watch list and the alert popup (one extra call an hour; can be switched off in Options) | Any |
| Snooze or dismiss | Snooze an item for 10 minutes, or dismiss it for the day (quiet until 00:00 TCT) | Any |
| Daily purchase counter | Counts today's city shop purchases (100 a day across all shops) from your activity log, or by hand; at 100 of 100 checking pauses until 00:00 TCT | Full (log); otherwise by hand |
| Travel aware | Pauses while you are flying, abroad, in hospital or in jail. Knows the exact landing time (no calls during a flight), can check the shops 1 minute before you land, and re-reads your status every 30 minutes in hospital or jail so an early release resumes checking | Any; landing time needs Minimal or better |
| Sound, notifications and title flash | Optional beep, system notification (desktop only) and title flash | Any |
| Light on the API | Only one Torn tab checks, however many are open: about 4-5 calls a minute in total, none during a flight (Minimal key or better) | Any |
| Fits into Torn | A **Shop Monitor** row in Torn's Areas menu (desktop and mobile) opens the panel and shows a badge when an alert is open. Works in light and dark mode, and next to TornTools and T.E.S. | Any |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Your API key and privacy

- The key is stored only in your userscript manager's storage (in Torn PDA, PDA manages the
  key, its default one or a dedicated one you set; the script does not store it).
- It is sent only to `api.torn.com`, in the `Authorization` header, never in a URL, and never
  shared between tabs.
- The script calls only five Torn API endpoints: `/v2/torn/cityshops` (shop stock),
  `/v2/user/basic` (your status: Okay, flying, abroad, ...), `/v2/user/log?log=4200` (today's
  shop purchases), `/v2/key/info` (what the key is allowed to read; checked when a key is
  saved and once a day) and `/v2/torn/{ids}/items` (the market value of your watched items, once
  an hour, any key level including Public; off with **Show market value**). Nothing is sent
  anywhere else.
- When **Show how many you can afford** is on (the default) and the key can read money, the
  status call becomes `/v2/user?selections=basic,money`: the same one call, now with your wallet.
  Only the wallet amount is kept (in the browser, so every Torn tab shows it); the bank, vault,
  points and the rest of the money answer are dropped.
- With a Minimal key or better the status call also asks for `travel`
  (`/v2/user?selections=basic,travel`, or `basic,money,travel` with the wallet): still one call,
  now with your flight's destination and landing time. Only the destination and the departure
  and landing times are kept; the travel method is dropped.

### Built with

- Plain JavaScript, no libraries or packages.
- Runs in [Tampermonkey](https://www.tampermonkey.net/),
  [Violentmonkey](https://violentmonkey.github.io/) or
  [Torn PDA](https://github.com/Manuito83/torn-pda).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Getting started

### Prerequisites

- A Torn account.
- On desktop: a browser with **Tampermonkey** or **Violentmonkey** installed.
- On a phone: **Torn PDA** (Tampermonkey or Violentmonkey in a mobile browser such as Firefox
  for Android also work).
- A Torn API key. In Torn PDA, the script uses PDA's key by default, or a dedicated key you set
  in PDA (recommended). Create one under
  [Settings > API Keys](https://www.torn.com/preferences.php#tab=api) and name it
  "Shop Monitor":
  What each key level lets the script do (a lower level still gets stock alerts; you count
  purchases by hand):

  | Feature | Public / Minimal | Limited | Full |
  |---|:---:|:---:|:---:|
  | Alerts when items are in stock. Pauses while you're travelling, abroad, in hospital or in jail | V | V | V |
  | Shows in the alert if you have enough cash to buy the stock, and how many you can afford | | V | V |
  | Counts what you bought today from your Torn activity log and stops alerting once the daily limit is reached | | | V |

  The panel's **API key** section shows this table and what your key can do.

### Install in a desktop browser

1. Open the [Greasy Fork page](https://greasyfork.org/en/scripts/607810-torn-shop-stock-monitor)
   and click **Install this script**, then confirm in Tampermonkey or Violentmonkey.
2. Open any torn.com page. A **Shop Monitor** row appears at the end of Torn's **Areas** menu.

   <img src="docs/images/sidebar-row.png" alt="Torn's Areas menu with the Shop Monitor row at the end" width="200" />

3. On the first check, the userscript manager asks to allow requests to `api.torn.com`. Choose
   **Always allow domain**. The script is not allowed to contact any other site.
4. Open the panel, paste your key into **API key** and press **Save**. The key is checked with
   one call before it is saved.
5. Tick the items you want to watch.

### Install in Torn PDA

1. In Torn PDA, install the script from the
   [Greasy Fork page](https://greasyfork.org/en/scripts/607810-torn-shop-stock-monitor). It then
   shows under **Settings > Userscripts**.
2. Open any torn.com page in PDA, open Torn's menu and tap **Shop Monitor** (at the end of the
   areas list).
3. The panel's Status section says **Running in: Torn PDA**, and the API key section shows the
   key masked. Nothing to paste in the panel: Torn PDA manages the key.
4. Optional (recommended): in Torn PDA's settings, replace PDA's default key with a dedicated
   **Full Access** key named "Shop Monitor". Purchase counting needs a Full Access key.
5. Tick the items you want to watch.

Torn PDA has no system notifications, so alerts show in the page, with the optional beep.

### Updating

Greasy Fork updates the script through your userscript manager. Your settings, watch list and key
are kept. In Torn PDA, update the script from its Userscripts settings.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Usage

**Open the panel** with the **Shop Monitor** row in Torn's Areas menu (or the mobile menu). The
side menu has five sections: **Status**, **Watch list**, **Today**, **Options** and **API key**.
The header shows the **Script status**: **OK** (green) while it is checking normally, **Snoozed**
(yellow) while an item is snoozed, **Paused** (yellow: no API key, travelling or in hospital,
paused by hand, daily limit reached, nothing watched), **Retrying** (yellow: a check failed and
will be tried again) or **Stopped** (red: the key needs fixing, then Resume). Hover it for the
full status. On phones the panel is full screen.

**Watch list.** Search for an item or a shop and tick the items you want; they move to
**Watching** at the top. Each one shows its stock, price and state. Set a **Min stock** to ignore
small restocks: stock below it counts as sold out. **Remove** stops watching an item.

<p align="center">
  <img src="docs/images/watch-list.png" alt="Watch list section: search box, two watched items with Min stock, and the Big Al's Gun Shop items below" width="700" />
</p>

**When an alert pops up** (at the bottom of the page, in every open Torn tab), it shows the stock,
price, how many you can buy now, the total cost and your allowance left:

- **Go to &lt;shop&gt;** opens that shop's page and snoozes the item like **Snooze** does, so
  the alert comes back if you forget to buy.
- **Snooze 10 min** silences that item for 10 minutes; it alerts again if it is still in stock.
- **Dismiss for the day** (or the popup's &times;) mutes it until 00:00 TCT, even if it sells
  out and comes back.
- **&ndash;** minimizes the popup to a small button in the bottom-right corner, with the number of
  items in stock; click it to open the popup again. It stays minimized in every open Torn tab
  (a new alert makes the button pulse) until no item is left, then the next alert opens in full.

**Status** shows whether checking runs, the last and next check, whether this tab is the one
checking, the API calls in the last 60 seconds and what the script is running in. When you travel
or are in hospital or jail, it says why checking is paused and when it will look again (with a
Minimal key or better: "Your status: Traveling to Torn, lands 14:05 TCT (in 4 min)");
**I'm back: check now** asks at once. If checking stopped (for example after an error),
**Resume checking** starts it again.

<p align="center">
  <img src="docs/images/status.png" alt="Status section: status OK, last check 5 s ago, next check in 25 s, this tab checks yes, 4 API calls in the last 60 s, running in a userscript manager" width="700" />
</p>

**Today** shows how many items you bought today, of 100. With a Full Access key it is read from
your activity log every 2 minutes (including buys on another device); otherwise use **&minus;**,
**+** or **Set** to keep the count yourself. At 100 of 100, checking pauses until 00:00 TCT and
starts again by itself; Status says **Paused: daily limit reached**. Setting the count below 100
starts it again at once.

**Options:**

- **Check every** N seconds, from 30 to 300 (Torn caches shop stock for about 30 seconds, so
  faster checks would not help).
- **Sound**, with a **Test sound** button. Press it once: browsers block sound until you have
  clicked the page.
- **System notification** (desktop only).
- **Alert for items already in stock when Torn opens.**
- **Check the shops 1 minute before you land in Torn** (one extra call per flight; needs a
  Minimal key or better). The popup then says "In stock: you land in Torn in 1 min", and the
  item doesn't alert a second time when you land.
- **Company funds** (off by default): when your wallet is short of what buys everything, the
  alert gets a **Company funds** button. A click copies the missing amount (plain digits) to
  the clipboard, then opens `companies.php#/option=funds`, so you can paste it
  as the withdrawal amount. The item is not snoozed: come back and use **Go to shop**. Needs
  **Show how many you can afford** and a Limited key (no wallet, no shortage to show).
  Ctrl/middle-click opens the page in a new tab and still copies the amount.
- **Pause all checks.**

**API key** shows your saved key masked, with **Remove**; paste a new key there to replace it.
The **Access** line says what the key can do, in red when it can't count purchases.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Known limits

- Alerts need an open Torn page. A background tab is fine on desktop; on phones the page must be
  in the foreground (it catches up within seconds when you come back).
- While your status is not "Okay", checking pauses until Torn says you are back (at least 5
  minutes in hospital, in jail, abroad, and during a flight with a Public key; with a Minimal key
  or better a flight ends 3 seconds after its landing time). In hospital or jail (not federal
  jail) the status is also read every 30 minutes, so an early release is noticed within 30
  minutes. Otherwise a revive or early return is only noticed then, or when you press **I'm back:
  check now**.
- Without Tampermonkey, Violentmonkey or Torn PDA the script makes no requests (it does not fall
  back to the page's own `fetch`, so Torn's page scripts can never see your key).
- A shop the API adds later opens the City map until its link is added to the script.

See the [open issues](https://github.com/Hummus-Ful/torn-shop-monitor/issues) for planned features
and known bugs.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contributing

Bug reports and ideas are welcome: open an
[issue](https://github.com/Hummus-Ful/torn-shop-monitor/issues). When reporting a bug, include
the **Running in** row from the Status section and what the Status section shows.

Building, testing, the dev preview, releases and design notes are in
[CONTRIBUTING.md](CONTRIBUTING.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## License

Distributed under the MIT License. See [LICENSE](LICENSE) for details.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contact

Project link: [github.com/Hummus-Ful/torn-shop-monitor](https://github.com/Hummus-Ful/torn-shop-monitor)

Greasy Fork: [Torn Shop Stock Monitor](https://greasyfork.org/en/scripts/607810-torn-shop-stock-monitor)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Acknowledgments

- [Torn PDA](https://github.com/Manuito83/torn-pda) for its userscript support and `PDA_httpGet`.
- The "-Fortie- Torn Enhancement Suite" script, whose approach to adding a row to Torn's sidebar
  was studied (no code was copied).
- [Best-README-Template](https://github.com/othneildrew/Best-README-Template) for this README's
  layout.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- MARKDOWN LINKS & IMAGES -->
[version-shield]: https://img.shields.io/github/v/release/Hummus-Ful/torn-shop-monitor?style=for-the-badge
[releases-url]: https://github.com/Hummus-Ful/torn-shop-monitor/releases
[license-shield]: https://img.shields.io/github/license/Hummus-Ful/torn-shop-monitor?style=for-the-badge
[license-url]: LICENSE
[greasyfork-shield]: https://img.shields.io/greasyfork/v/607810?style=for-the-badge&label=Greasy%20Fork
[greasyfork-url]: https://greasyfork.org/en/scripts/607810-torn-shop-stock-monitor
