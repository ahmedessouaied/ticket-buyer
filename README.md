# ticket-buyer

Buys one ticket from your own Shotgun account as fast as the site allows. It drives a real, headed
Chrome over the DevTools protocol, reads the rendered page, and clicks the ticket you planned for. It
never types a password, never stores a card, and never calls the Stripe API.

See [architecture.md](architecture.md) for the design and the evidence behind it.

> **Read this first.** This build has no live payment. `rehearse` and `park` are the modes. A rehearsal
> stops at the payment fence. Park mode adds the cheapest ticket to your basket and leaves Chrome open
> so you pay by hand. Nothing in this repository clicks Pay or touches your card, so it cannot charge
> you.

## What it does

```
shotgun event page (real Chrome tab)
        │
        ├─ Storage / cookies   your logged-in Shotgun session, in a dedicated Chrome profile
        │
        └─ inject script runs inside the page
              findCards()   query the DOM for ticket cards
              readPrice()   text → cents
              isSoldOut()   text → sold-out flag
              pick()        label target or cheapest live tier within budget
              click()       the chosen card, in the same task
        │
        └─ Runtime binding → Node supervisor → journal (JSONL)
```

It picks a ticket two ways. `target: { "k": "label", "label": "..." }` buys that exact tier.
`target: { "k": "cheapest" }` buys the lowest priced tier that is not sold out and is within
`maxTotalMinor`. On a price tie it stops instead of guessing.

Two things you can do with it. **Rehearse** runs the whole flow on a local page and stops at the
fence, so you see it work with zero risk. **Park** (section 5) keeps your seat in a real waiting room,
adds the cheapest ticket to your basket when the sale opens, and leaves it to you to pay. Payment is
always yours.

## Requirements

- Windows, macOS, or Linux with a desktop and Chrome installed.
- Node.js 26 or newer. Check with `node --version`. The code uses native TypeScript type stripping, so
  there is no build step and `tsc` is not needed to run it.
- A Shotgun account you control, and one event URL you want to buy a ticket for.

## 1. Clone and install

```sh
git clone https://github.com/ahmedessouaied/ticket-buyer.git
cd ticket-buyer
npm install
```

`npm install` installs `typescript` for the typecheck and `ws` for the DevTools client. Nothing else.

## 2. Create your config

```sh
cp ticket.config.example.json ticket.config.json
```

Then edit `ticket.config.json`. Every field:

| Field | What to put |
| --- | --- |
| `mode` | `"rehearse"`. Live is refused in this build. |
| `eventUrl` | The full event page URL, e.g. `https://shotgun.live/en/events/your-event`. |
| `eventId` | Any short string. It names the journal file. |
| `target` | `{ "k": "cheapest" }` or `{ "k": "label", "label": "Exact tier text" }`. |
| `cardSelector` | `null` to auto-detect cards, or a CSS selector for the ticket card element. |
| `maxTotalMinor` | Your hard budget in cents. `6000` means €60. |
| `accessCode` | A presale access code, or `null`. |
| `paymentMethodId` | A label only and is not used in this build. Leave the example value. |
| `openAt` | ISO time the sale opens, or `null`. Used to start warm-up 90 seconds before. |
| `chromePath` | `null` to auto-find Chrome, or the full path to `chrome.exe`. |
| `profileDir` | Where the dedicated Chrome profile lives. Keep it outside the repo. |
| `outDir` | Where journals, screenshots, and captures are written. |
| `port` | A fixed DevTools port, e.g. `9222`. Never `0`. |

`profileDir` is important. Use a path outside the repository, for example
`C:/Users/you/AppData/Local/ticket-buyer-profile` on Windows. That directory holds your live login
cookies and must never be committed or shared.

## 3. Open Chrome on that profile (with the debug port)

The bot does not log in and does not launch Chrome for park mode. You open Chrome yourself, on the
dedicated profile, **with the debug port**. Chrome then keeps the session and park can attach to this
window.

On Windows, start Chrome like this. Use the block that matches your shell.

cmd.exe (note the `^` line breaks):

```bat
"C:/Program Files/Google/Chrome/Application/chrome.exe" ^
  --remote-debugging-port=9222 ^
  --user-data-dir="C:/Users/you/AppData/Local/ticket-buyer-profile" ^
  https://shotgun.live
```

Git Bash or PowerShell (one line, no carets):

```sh
"/c/Program Files/Google/Chrome/Application/chrome.exe" --remote-debugging-port=9222 --user-data-dir="C:/Users/you/AppData/Local/ticket-buyer-profile" https://shotgun.live
```

In Git Bash the `^` is not a line continuation. It splits the command and you get
`--remote-debugging-port=9222: command not found`. Use the one-line form above.

On macOS:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/ticket-buyer-profile" \
  https://shotgun.live
```

In that window, log in to Shotgun normally. Open your event page and confirm you are signed in. Leave
the window open, because park attaches to this same window. Do not use your everyday Chrome profile,
and do not open the same profile twice, because Chrome refuses one profile in two windows.

The `--remote-debugging-port=9222` part is what lets park talk to this tab. Without it, Chrome opens
normally and `npm run park` fails with `ECONNREFUSED`. The `port` in your config must match this
number.

If you skip the login, the bot sees the public, logged-out page. On a sold-out event that page shows
no prices at all, so cheapest mode has nothing to pick.

## 4. About the card (read before a live run)

The bot never sees, stores, or types your card. When you pay, you select a card that is **already saved
in Stripe** under your Shotgun account, inside the checkout page, and you confirm Pay yourself.

There is no "add my card to the Chrome profile" step. Card entry happens inside Stripe's iframe on the
checkout page, and this build never reaches that page on its own. Park mode stops once the ticket is in
your basket. You open checkout and pay by hand. A bank 3D Secure challenge needs you within the hold
window, and only you can answer it.

To prepare for a drop:

1. Save a card to your Shotgun/Stripe account through a normal, manual checkout once.
2. Warm the card on this profile by completing one small real purchase in the same profile, so your
   issuer is likelier to grant a frictionless 3D Secure exemption later.

None of this matters for a rehearsal, which never reaches payment.

## 5. Park in a waiting room (the drop-day mode)

Park mode waits with you in the waiting room, adds the cheapest buyable ticket to your basket when the
sale opens, then stops and leaves Chrome open so you finish payment by hand. It never pays, never
reloads, and never closes the tab.

Use it on a real drop:

1. Open Chrome with the debug port on your dedicated profile, on the event page. Use the command from
   section 3, but swap the URL for your event, for example
   `"https://shotgun.live/en/events/your-event"`. Log in if needed and get into the waiting room. Leave
   that window open.
2. Set `mode` to `"park"` in your config, and set `maxTotalMinor` to your hard budget.
3. In another terminal:
   ```sh
   npm run park -- ticket.config.json
   ```
4. Leave it. When the sale opens it clicks the cheapest live tier into your basket and prints
   `TICKET IN BASKET`. Go to the Chrome window and complete payment inside the hold window (10 minutes
   on most drops).

Park attaches to the tab you already have open. It does not open a new one and does not reload, so your
queue position is kept. `PARK_DEADLINE_MIN` (default 120) caps how long it waits.

### What park prints, and what it means

Park logs every step with a timestamp, so you can follow it and see where it stops.

| Line | Meaning |
| --- | --- |
| `config ...: mode=park target=... budget=...` | It read your config. Check the budget and target here. |
| `connecting to Chrome on 127.0.0.1:9222 ...` | Trying the debug port. |
| `ERROR cannot reach Chrome on port ...` | Chrome is not on that port. Fix the port or restart Chrome with it. Exit code 4. |
| `ERROR no open tab matches...` | No `shotgun.live` tab is open in that window. Open one. Exit code 5. |
| `attached to tab ...` | It found your tab and connected. |
| `phase -> armed / warming` | Startup phases. |
| `watcher armed` | The script is installed. |
| `the watcher booted in the page` | The script is running on the current page. |
| `phase -> watching` | It is now waiting for the sale. |
| `page: N cards, M live, cheapest ...` | Current state, printed when it changes. More cards means the page is loading. |
| `heartbeat: watching, Ns left` | Every 30 s, so you know it is alive. |
| `CLICKED "..." 45.00 EUR` | It added a ticket to your basket. |
| `TICKET IN BASKET` banner | Go pay now. |
| `REFUSED: ...` | It saw tickets but would not click (over budget, price tie, moved). The reason is printed. |
| `TIMEOUT ...` | The wait window ended with no ticket. Chrome stays open. |

Add `--verbose` to log every 250 ms cycle instead of only when the page changes:
`npm run park -- ticket.config.json --verbose`.

Exit codes. `0` means it finished (parked or timed out). `2` means the config is not `park` mode.
`4` means the port is unreachable. `5` means no matching tab. Any other number is a crash; the
`FATAL ...` line says why.

The local check for park mode, with no real site, is the same idea on a stub page. It ends in `parked`
and leaves Chrome running.

## 6. Run a rehearsal

Run it end to end on a local page you control, so you see a full pass with no real site:

```sh
npm run rehearse
```

It starts a local event page, launches Chrome on a temporary profile, runs the supervisor through the
state machine, and prints the final phase. A pass ends in `rehearsed`. It never clicks Pay.

## 7. Capture the real event's tiers

Before pointing the bot at a real event, record what the page shows, so you can pick an exact label
or confirm cheapest mode sees the tiers:

```sh
npm run capture -- ticket.config.json
```

It opens the event in your logged-in profile, lists priced candidates with their selectors, and writes
`capture.json` and `capture.png` to `outDir`. Read the candidates, then set `target` in your config.
For a sold-out event it will report zero priced candidates, which is correct.

## 8. Dry run the real event

```sh
npm start -- ticket.config.json --dry-run
```

This prints the attempt id, the resolved target, and the exact Chrome command it would run, without
launching. Use it to confirm your config parses and points at the right URL and profile.

## 9. Checks

```sh
npm test
npm run typecheck
```

`npm test` runs the unit tests. `npm run typecheck` runs the TypeScript checker over `src` and `test`.
Both must pass before you trust a run.

## Troubleshooting

- **`config.mode must be 'rehearse', 'park' or 'live'` or `live mode is disabled`.** Set `mode` to
  `"rehearse"` to try the flow safely, or `"park"` for a real waiting room. Live is not in this build.
- **`park.ts needs config.mode "park"`.** You ran `npm run park` with a config still set to
  `"rehearse"`. Change `mode` to `"park"`.
- **`no open tab matches; open the event page in the profile first`.** Park attaches to a tab that is
  already open. Start Chrome with the debug `port` and the event page open, then run park.
- **Chrome did not answer on the port.** Another Chrome is using that `port`, or Chrome did not
  start. Close other Chrome windows using the same `--user-data-dir`, or change `port`.
- **`no config at ticket.config.json`.** You have not copied the example yet, or you passed the wrong
  path. The `--` before the path is `npm`'s separator, keep it.
- **Zero priced candidates on capture.** The event is sold out, or you are logged out. Log in to the
  profile first.
- **`sessionLost`.** Your Shotgun session expired. Log in again in the profile by hand. The bot will
  not type a password.

## What is deliberately not included

No live purchase. No password entry. No card storage. No Stripe API call. No headless mode and no
automation library, because a genuine headed Chrome is what Shotgun's bot protection expects. See
section 1.4 of [architecture.md](architecture.md).
