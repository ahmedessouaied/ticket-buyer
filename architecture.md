# Shotgun.live ticket bot: architecture

Goal, buy one ticket from your own Shotgun account as fast as the site allows when a sale opens, with
the whole run unattended and started a few minutes before the sale.

Target machine is one Windows laptop with one account and one headed Chrome. Node 26 runs TypeScript
directly through native type stripping, so `node supervisor.ts` runs the file as written. `tsc` is a
type checker in the editor and CI only and never sits in the run path. Node 26 rejects `enum` under
type stripping, so the code uses discriminated unions with literal `k` fields.

This document is architecture. No code ships with it.

## 0. What speed actually means here

The goal is speed, so first place the milliseconds where they are. The intuition is that the bot wins
by clicking fast. It does not. The bot wins by noticing fast, and the click is nearly free either way.

Measured against the two feasible designs, the latency budget breaks down like this.

| Stage | Fastest achievable | Where the time goes |
| --- | --- | --- |
| Notice the sale opened | Under 16 ms if the page updates itself. 1 to 3 s if it must be reloaded | In-page observation. A 250 ms poll costs up to 250 ms. Spike 2 decides which case applies |
| Turn a notice into a click | 0.5 to 30 ms, measured | In-page `click()` took 0.5 ms; 3-step CDP mouse dispatch took 29.6 ms (Spike 1A) |
| Site accepts the cart | 400 to 600 ms | The site's own work. No bot changes this |
| Open checkout, load the card frame | 800 to 3000 ms | The site's navigation plus Stripe Elements |
| Write the fence, click pay | 5 to 15 ms | One fsync on the bot's side |
| Card authorisation | 1400 ms | Stripe and the issuer |
| Issue the ticket | 900 ms | The site's own work |

Two conclusions follow, and they set every later decision.

**Detection dominates everything the bot controls.** Going from a 250 ms poll to in-page observation
saves up to about 230 ms, and only if the page updates itself. If it needs a reload, the reload costs
more than every bot stage together, and the win comes from timing the reload, section 6.4. Every other part of the bot put together, including the entire question of how to
issue a click, is worth single-digit milliseconds. So the hot loop runs inside the page, watching the
DOM as it changes, and never asks Node whether to act.

**The click method does not matter much, so pick the fast one and keep the fallback.** Measured in
Spike 1A, synthetic `el.click()` took 0.5 ms and a 3-event CDP mouse dispatch took 29.6 ms, with both
producing identical DOM mutations. So the bot sends the fast one first and escalates to CDP only when
the faster one produces no network request or state change. Choosing CDP up front gives up ~29 ms for
nothing unless a specific control refuses synthetic clicks.

What genuinely cannot be made faster is the site. The cart round-trip, the checkout load, the
authorisation and the issue step are 3.5 to 6 seconds of work the bot waits for and cannot compress.
Against that, the bot's own share is about 35 ms. That ratio is the reason not to build an exotic fast path: the ceiling on the win is small
and the risk of a silent wrong buy is large.

Speed also has one correctness requirement. Arriving at the queue at T0 exactly, rather than two seconds
late, matters more than any millisecond inside the flow. Section 6.4 covers it.

## 1. What is known, what is inferred, and what is unknown

The most expensive bug in a bot like this is a confident wrong fact about the target. Every
site-specific claim here is labelled.

### 1.1 Known, with a source

| Fact | Source | Consequence |
| --- | --- | --- |
| `GET https://api.shotgun.live/tickets` exists, read only, organizer scoped | Shotgun's API docs | Useful for a post-purchase check, useless for buying |
| The consumer site is Next.js on Vercel with Stripe | Shotgun engineering job posts and a Vercel case study | Server actions and a Stripe iframe are the likely money path |
| Waiting rooms are configured per event through Vercel Edge Config | Vercel case study | A queue can appear with no deploy and no warning |
| Each ticket has its own sales period, which can be a time, an immediate start, or a chain after another ticket sells out | Shotgun's organizer help centre | "The sale opens at 12:00" is not always the real trigger |
| Hidden tickets unlocked by an access code exist, and organizers distribute the codes | Shotgun's organizer help centre | The strongest lever available, see section 11 |
| Carts are held for 10 minutes, reduced to 5 during some launches | Shotgun's buyer help centre | A hold is cheap to abandon, so the confirm gate costs little |
| The mobile app has a waitlist that auto-buys a resold ticket for a 15 percent fee | Shotgun's buyer help centre | Sanctioned automation, for sold-out events only |
| Chromium sets `navigator.webdriver` to true for `--enable-automation`, `--remote-debugging-pipe`, and `--remote-debugging-port=0`, and leaves it false for a specific nonzero port | Chromium source, plus a measured study at 5 runs per configuration | Section 1.4 |
| CDP `Runtime.addBinding` survives navigations and reloads, while listeners added by page script do not | CDP definition and a stock-Chrome reproduction | Section 7 |
| `Runtime.addBinding` reaches Node without a network socket, so page-script CSP `connect-src` is irrelevant | CDP definition | Section 7 |
| Apple Pay needs an Apple device. On Chrome for Windows it degrades to a QR handoff that a phone completes | Wallet vendor docs | Section 1.5 |
| Google Pay's payment sheet must open from a user gesture and then needs an interactive confirm | Web Payments docs and Stripe's integration notes | Section 1.5 |
| Chrome 158 launched with `--remote-debugging-port=9222` and a dedicated `--user-data-dir` reports `navigator.webdriver === false`, `plugins.length === 5`, and passes Shotgun with HTTP 200 | Spike 1 Probe A (measured on this machine) | Shape A launch confirmed |
| Bare Node `fetch()` carrying copied session cookies and User-Agent returns HTTP 429 (21 KB challenge page, `private, no-store`) | Spike 1 Probe B (measured on this machine) | Shape B definitively dead |
| Logged-in event documents and Next.js RSC (`text/x-component`) fetches return `x-vercel-cache: MISS`, `age: 0`, `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` | Spike 1A and Spike 2 | No stale edge cache observed on logged-in pages |
| `Page.addScriptToEvaluateOnNewDocument` fires in child `about:blank` iframes as well as the main frame (`pings: 3` per reload) | Spike 1A and Spike 2 | Inject script must guard with `if (window.top !== window) return;` |
| Event pages stream a top-level CTA button (e.g. `TICKETS NOW AT €52.50`) via RSC; icon-only controls can have empty `innerText` | Spike 1A and Spike 2 | Two-step ticket UI; match tier card container, not button text alone |

### 1.2 Unknown, and load bearing

There is no public documentation of any purchase endpoint. On this evidence:

- The reserve call, its request shape, and whether it is a server action or a REST endpoint are
  `unknown`.
- Whether a closed event page flips to buyable at T0 without a reload, or requires a reload, is
  `unknown` (Spike 2 ran on an already-open festival; one scheduled T0 countdown drop is still needed).
- The exact DOM structure of the ticket drawer/modal and checkout screen (tier cards, access-code input,
  hold timer, saved card selector, Pay button) is `unknown` until captured on a live event.
- Whether the waiting room is enabled for a given event is `unknown` until the event page says so.
- Whether synthetic `el.click()` works on the actual add-to-cart and checkout buttons (not just page UI
  controls, where it worked in 0.5 ms) is `unknown`, hedged by the 50 ms CDP fallback.
- Whether the bot-protection challenge appears on a high-demand drop at all is `unknown`.

**No purchase URL appears in this document, and no code should hardcode one.** Section 2 explains why
the bot does not need to know any of these.

### 1.3 How the bot identifies a ticket

There is no public ticket type identifier to put in a config file. The bot records what the page
showed you during a preflight, then compares live offers against that record. Section 5.3 gives the
type and the rule.

### 1.4 Bot protection, and why a real browser passes it

Shotgun is on Vercel, which fronts the site with Vercel's bot protection. Their documentation
describes BotID, an invisible challenge. It runs an obfuscated script on page load, collects
client-side signals, re-randomises its logic on every load to defeat replay, and attaches signed
headers to protected requests. The server calls `checkBotId()` and gets a pass or fail.

Inference, not fact. I have no evidence of which Vercel product Shotgun enabled, or whether it covers
the checkout route. A third party reports that a session browser was needed to get past Vercel bot
protection on this site. The design assumes the strongest variant and stays correct under the weakest.

What follows:

- **There is no puzzle.** No image grid, no checkbox. Nothing for a human to tap and nothing for a
  solving service to buy.
- **A genuine browser passes for free.** Headed Chrome, on your own connection, in your normal
  profile, is what the challenge expects.
- **It cannot be replayed.** Copying cookies into a bare HTTP client fails, because the challenge
  wants JS execution and mutates per load.
- **Headless loses.** A headless Chromium is what the challenge is built to catch, and the failure
  looks like an empty payload rather than an error.

The rule is short. Run a real headed browser in your own profile. Never spoof a fingerprint, rotate a
proxy, or buy a solving service. The honest browser passes for free and every cheaper imitation fails.

**A browser launched by Playwright or Puppeteer is not an honest browser.** Playwright does not pass
`--enable-automation`. It passes `--remote-debugging-pipe`, and Chromium sets `navigator.webdriver` for
the pipe, for `--enable-automation`, and for `--remote-debugging-port=0`. The flag the library avoids
is the one it uses to drive the browser.

Measured by a third party over 5 runs per configuration on Chrome 155, Playwright headed with
`channel: 'chrome'` reported `navigator.webdriver` true, as did 7 of the 10 automated configurations
tested. A specific nonzero debug port left it false in 5 of 5 runs.

So the bot launches Chrome itself, as a normal user session:

```
chrome.exe --remote-debugging-port=9222 --user-data-dir=<profile> <eventUrl>
```

Then it attaches over CDP. Port 9222 rather than port 0 is deliberate, because port 0 is what
ChromeDriver uses and Chromium treats it as automation. No pipe, no automation flag, no injected
preload bundle. You logged in to that profile by hand once, and Chrome keeps doing so.

`navigator.webdriver` is not the only signal, and checking it alone proves too little. Probe A in
section 8 does three things, not one. It compares the fingerprints against a plain tab, it performs a
logged-in navigation, and it clicks a real control on a real page. Only the third exercises what the
challenge actually measures.

**The gate that does need a human is Stripe 3D Secure.** EU rules let your bank demand authentication
on the payment. The challenge renders in an iframe from `js.stripe.com` and expects a real cardholder
action. It takes 3 to 15 seconds.

### 1.5 Credentials, personal data, and what unattended really means

Three kinds of secret stand between a script and an unattended purchase, and they resolve differently.

**The account password is never stored and never typed by the bot.** You log in by hand once in a
dedicated Chrome profile and Chrome persists the session. Every later run reuses that profile, so the
bot is never more than an already-logged-in tab. If the session is expired or challenged the bot
reports `sessionLost` and stops. It does not attempt a login, because a scripted login form is the
behaviour that triggers the account protection you least want on drop day.

The profile directory holds live authenticated cookies. It lives outside the repo, never enters
version control, and is never copied into a cache or a log.

**Card details are never stored and never typed by the bot.** The card lives in Stripe behind your
account as a saved payment method and the bot selects it. It holds no card number, no security code and
no expiry, and `PaymentChoice` has no variant that could express one.

**The bot makes no Stripe API call at all.** Reading a payment intent needs a `clientSecret`, which the
bot has no legitimate way to obtain, since it does not reimplement the page's checkout. It learns the
outcome from the page and from the ticket list. So there is no Stripe key, no publishable key and no
intent handling anywhere in this design.

**Wallets do not solve the unattended problem on Windows.** Apple Pay needs an Apple device. On Chrome
for Windows it degrades to a QR code an iPhone has to scan, which is not unattended. Google Pay's sheet
must open from a user gesture and then needs an interactive confirmation. Neither is a path a bot
completes alone.

So the ranking of payment paths for one unattended Windows laptop is short:

1. **A saved Stripe card the issuer treats as low risk.** The only realistic unattended path. No wallet,
   no phone, no extra device.
2. **A card warmed on this profile.** Buy something small in the same profile and complete the challenge
   once. Issuers are likelier to grant a frictionless exemption afterwards.
3. **Accept the miss.** Run unattended and treat a challenge as a clean loss.

**What unattended means in practice.** Two gates can require a human and they are not equal.

| Gate | Frequency | Runs unattended |
| --- | --- | --- |
| Bot protection | Rare, and avoidable by using a genuine browser | Yes |
| 3DS challenge | Common on EU cards, unpredictable | No |

The script runs unattended up to the payment, and through it when the issuer grants a frictionless
exemption. When the issuer demands a challenge, something must answer inside the hold window, which the
help centre puts at 5 to 10 minutes. If nothing does, the payment is not captured, but the bot cannot
prove that without asking you. It ends in `needsHuman` rather than claiming a clean miss. Section 4.3
says why.

Automating the challenge itself is out of scope. That is a bank authentication control, not a puzzle.

## 2. Purchase path

Two feasible shapes. Section 0 already decided the tie-breaker, so this section only records the
mechanics.

**Shape A, act through the page as it renders.** Read state from the DOM, then click. Fast, survives
deploys, and works inside cross-origin payment frames.

**Shape B, replay the site's HTTP.** Re-issue the reserve and confirm requests, from Node or from page
script, carrying the session's cookies.

The design uses A.

### 2.1 Why B is not implementable, independent of speed

- **A Next.js server action is not reproducible.** It is addressed by a build-specific id in the
  `Next-Action` header plus a React Server Components flight payload, and the id rotates on every
  deploy. Rebuilding that payload is a maintenance obligation that breaks silently, and silence is the
  worst failure at a drop.
- **Stripe Elements cannot be scripted from outside.** The card form is a cross-origin iframe from
  `js.stripe.com` that page script cannot reach into. Anything that tries must patch React internals or
  bundler closures, which cannot be tested.
- **The speed argument for B does not survive measurement.** See section 0. What B saves is a cart
  round-trip the page also has to make, not a bot-controlled stage.

### 2.2 Two click paths, fast one first

This is where the 5 ms decision lives.

**Primary, in-page.** The inject script calls `click()` on the verified control, inside the page, in the
same task as the detection that found it. No round-trip to Node, no protocol message, about 1 ms after
detection. This is the fastest possible action and it is what runs by default.

**Fallback, CDP.** The trigger is that the primary click had no effect, not that the cart is slow. Node
watches `Network.requestWillBeSent` on the tab. If, 50 ms after the in-page click, the page has sent no
request and the control has not changed state, the site ignored the click and the bot escalates. If a
request did go out, the bot waits for it however long it takes and never escalates, because a second
click on top of a slow add-to-cart is a double add. A timer on the cart response cannot tell those two
cases apart, since the cart's own p95 is 600 ms.

On escalation, Node reads the control's rectangle at that moment, dispatches `Input.dispatchMouseEvent`
press and release at its centre, and rechecks. These events are trusted by the renderer and land inside
cross-origin iframes.

The escalation is bounded. One CDP attempt per attempt, then `needsHuman`. A retry loop on a buy button
is how a bot buys two tickets.

**Verification before either click.** In both paths the bot re-reads the element and confirms its label
and price match the plan, immediately before clicking. A coordinate click on a shifted layout hits the
wrong thing, so the rectangle is checked rather than trusted. Section 5.3 makes that a type.

**The pay click is not in-page.** It moves money, so it goes through Node: claim the fence, fsync it,
then click. The cart click is reversible and stays in the page. Section 7.2 gives the gate.

**Why not CDP only.** Measured in Spike 1A, 3-event CDP mouse dispatch costs ~29 ms more than in-page
`click()` (29.6 ms vs. 0.5 ms) and adds a Node hop in the hot loop. Keeping in-page primary preserves
the sub-millisecond fast path while the 50 ms network/state-change fallback covers any control that
requires a trusted event. If Unit 6 shows add-to-cart refuses synthetic clicks, switching to CDP-only is
a one-line mode change.

### 2.3 What is deliberately not done

- No patching of site JavaScript, no overwritten `fetch`, no monkey-patched React.
- No reimplementation of any request the page can make itself.
- No local HTTP server and no WebSocket. Section 7 explains the transport that replaces them.
- No headless mode and no automation library, for the reasons in section 1.4.

## 3. The latency budget

T0 is the instant the site's own flag flips, not the time printed on the event page. Figures are
estimates and section 8 replaces them with measurements. p95 unless stated.

| # | Stage | p95 ms | Owner | Bot controls it |
| --- | --- | --- | --- | --- |
| 1a | Notice the change, page updates itself | 16 | bot | yes, and it is the largest bot-owned stage |
| 1b | Notice the change, page needs a reload | 1000 to 3000 | site | only the timing of the reload |
| 2 | Verify the control | 2 | bot | yes |
| 3 | Click | 1 | bot | yes |
| 4 | Site accepts the cart | 600 | site | no |
| 5 | Waiting room | 0 to 300000 | site | no, this is the whole risk |
| 6 | Bot protection challenge | 0, invisible | site | no, no human tap needed |
| 7 | Open checkout, load the card frame | 800 to 3000 | site and Stripe | no |
| 8 | Write and fsync the fence, click pay | 15 | bot | yes |
| 9 | Card authorisation | 1400 | Stripe and issuer | no |
| 10 | 3DS, if demanded | 3000 to 15000 | issuer and human | no |
| 11 | Confirmation and issue | 900 | site | no |

Exactly one of 1a and 1b applies, and Spike 2 decides which. The bot owns about 35 ms of a path that the
site and the banks make 3.5 to 6 seconds long. That ratio is the argument for the whole design, and it
is why section 2 refuses to add complexity for an estimated 5 ms.

**The contract.** Only bot-owned time is under contract, measured from evidence the bot does not
produce. Stage 1a to 3 runs from the `Network.responseReceived` timestamp of the response that carried
the open flag (or the reload's response, under 1b) to the in-page click, and must land under 25 ms
p95. Stage 8 runs from the checkout's pay control becoming enabled to the pay click, and must land under
25 ms p95. Site stages are recorded, never under contract. The MutationObserver callback runs as a
microtask right after the DOM mutation, so the 16 ms frame is an upper bound on stage 1a, not a floor.

**The queue dominates everything.** Stage 5 is unbounded and is the only stage that can consume a whole
attempt. When the waiting room is on, the bot's 35 ms is irrelevant and position decides the outcome.
That is the honest answer to losing every drop, and no engineering changes it.

**What buys the most milliseconds, ranked.** This ordering is the design.

1. If the page needs a reload, the first reload timed to the clock's earliest possible T0 rather than a
   fixed timer. Up to about 1 s.
2. If the page updates itself, in-page observation instead of polling. Up to about 230 ms.
3. Everything decided before T0, so no choice costs time at T0.
4. The access code submitted during warm-up, so a hidden presale ticket is already visible.
5. In-page click before CDP click. An estimated 5 ms.

Items 1 and 2 are mutually exclusive, and whichever applies is the only large term.

## 4. State machine

### 4.1 Phases

| Phase | Meaning | Money |
| --- | --- | --- |
| `setup` | Plan being built, preflight running | none |
| `armed` | Plan frozen, budget set, consent recorded | none |
| `warming` | Tab open, logged in, event page loaded, code submitted | none |
| `watching` | Watching the rendered page for the sale-open signal | none |
| `queueing` | In the waiting room, position held | none |
| `selecting` | Offer visible, target matched | none |
| `reserving` | Add to cart clicked, awaiting the cart | none |
| `reserved` | Cart visible with a live hold | none |
| `paying` | Fence drafted, not clicked | none |
| `awaitingHuman` | A challenge is on screen | none yet |
| `submitting` | Pay clicked, outcome unknown | unknown |
| `authorized` | The page confirmed the payment | captured |
| `issuing` | Waiting for the ticket to appear | captured |
| `issued` | Order and ticket present | correct |
| `capturedUnissued` | Captured, no ticket | captured, unresolved |
| `declined` | The page showed an explicit failure | none |
| `expired` | The hold lapsed before any click | none |
| `rehearsed` | Reached the fence in rehearse mode, never clicked | none |
| `abandoned` | Killed before the fence | none |
| `missed` | Sold out, or queue too long | none |
| `needsHuman` | Ambiguity the bot will not resolve | depends |

### 4.2 The happy path and the human edge

```mermaid
stateDiagram-v2
    [*] --> setup
    setup --> armed: preflight green
    armed --> warming: T0 minus 90s
    warming --> watching: page loaded, code accepted
    watching --> queueing: queue page seen
    watching --> selecting: flag open, target matched
    watching --> needsHuman: target ambiguous
    queueing --> selecting: queue drained
    selecting --> reserving: target matched
    reserving --> reserved: cart visible
    reserved --> paying: consent, before expiry
    paying --> submitting: pay clicked
    paying --> rehearsed: rehearse mode
    submitting --> awaitingHuman: challenge on screen
    awaitingHuman --> submitting: human finished
    submitting --> authorized: payment confirmed
    authorized --> issuing
    issuing --> issued: ticket present
    issuing --> capturedUnissued: 60s spent
    capturedUnissued --> issued: late issuance
    issued --> [*]
    rehearsed --> [*]

    reserving --> needsHuman: no cart
    submitting --> declined: explicit failure
    awaitingHuman --> needsHuman: challenge gone, no confirmation
    reserved --> expired: hold lapsed
    watching --> missed: sold out
    queueing --> missed: queue too long
    paying --> abandoned: killed
```

### 4.3 Transitions that matter

| From | Trigger | Guard | To |
| --- | --- | --- | --- |
| `setup` | preflight green | logged in, card present, clock bounded | `armed` |
| `armed` | T0 minus 90 s | always | `warming` |
| `warming` | page loaded, code accepted | offer renders | `watching` |
| `watching` | flag open, queue page seen | none | `queueing` |
| `queueing` | queue drained | none | `selecting` |
| `watching` | flag open, target matched | total within budget | `selecting` |
| `watching` | target ambiguous | two or more label matches | `needsHuman` |
| `selecting` | target matched | total within budget | `reserving` |
| `reserving` | cart visible, hold live | total within budget | `reserved` |
| `reserving` | no cart after both click paths | 1 CDP attempt spent | `needsHuman` |
| `reserved` | consent present, not killed | before expiry minus 1 s | `paying` |
| `reserved` | expiry reached | now past the hold expiry | `expired` |
| `paying` | rehearse mode | mode is `rehearse` | `rehearsed` |
| `paying` | live mode | mode is `live`, cart total matches the fence | `submitting` |
| `submitting` | challenge on screen | none | `awaitingHuman` |
| `awaitingHuman` | challenge gone, still processing | none | `submitting` |
| `awaitingHuman` | challenge gone, confirmation shown | none | `authorized` |
| `awaitingHuman` | challenge gone, no confirmation | none | `needsHuman` |
| `submitting` | confirmation shown | none | `authorized` |
| `submitting` | explicit failure shown | none | `declined` |
| `submitting` | no confirmation after 20 s | none | stay, read the ticket list in a second tab, never reload the checkout |
| `authorized` | always | none | `issuing` |
| `issuing` | ticket and order reference present | none | `issued` |
| `issuing` | 60 s spent | none | `capturedUnissued` |
| `capturedUnissued` | ticket appears | none | `issued` |
| any | sold out before a cart | none | `missed` |
| any before the fence | kill | fence not dispatched | `abandoned` |

Properties that hold by construction rather than by guard.

- `declined`, `abandoned`, `missed`, `expired`, `rehearsed` have no outgoing edges.
- `submitting` cannot return to `paying`, because the click already happened.
- `capturedUnissued` cannot reach `reserved` or `paying`, because a second charge is never the remedy.
- `awaitingHuman` cannot click twice. It resumes the same purchase.

**Why a timed-out challenge does not end in `expired`.** `expired` means the hold lapsed and no payment
was attempted, which is provable. A challenge that times out is different. A click was dispatched and
the outcome was never confirmed, so the honest evidence is "maybe charged". So the bot reports
`needsHuman` with a `challengeTimedOut` blocker carrying the amount, the timestamp and a screenshot, and
you check your statement. That costs an occasional false alarm and it never hides a charge.

### 4.4 Crash recovery

`reconcile()` runs before anything else on every start, and no new attempt begins until it reports no
unresolved money.

| Crashed in | True on disk | Recovery |
| --- | --- | --- |
| `setup`, `armed` | Plan | Re-measure the clock, resume |
| `warming`, `watching` | Plan, warm profile | Reload the same tab |
| `queueing` | Queue cookie in the profile | Reload the same tab. Never open a second, it forfeits position |
| `selecting` | Nothing | Re-read the page, re-match |
| `reserving` | Click maybe already sent | Reload, read the cart. Cart present, go to `reserved` |
| `reserved` | Cart and expiry | Expired, go to `expired`. Live, go to `paying` |
| `paying` | Fence drafted, not dispatched | Safe. Nothing left the machine |
| `awaitingHuman` | Fence dispatched | Reload. A live challenge stays here, a gone one goes to `needsHuman` |
| `submitting` | Fence dispatched | Read the ticket list in a second tab. Reload the checkout only if Chrome died too. Never click again |
| `authorized`, `issuing` | Receipt | Keep reading the ticket list for 60 s |
| `issued` | Order | Terminal. Verify once, stop |
| `capturedUnissued` | Receipt | Reconciler only, then file a claim |

The rule everywhere. After an ambiguous crash, ask the site before reading your own journal.

### 4.5 Captured but not issued

The one outcome the design cannot prevent.

The site took the money and no ticket appeared, either because its post-payment step errored under load
or because the item sold out between hold and capture. Both are real.

The bot reads the ticket list 5 times over 60 s, then every 10 s for 10 minutes. Late issuance is common
and costs nothing to wait for. After that it freezes the attempt and generates a support message holding
the order reference, the amount, the timestamp and a screenshot. Then it stops.

It never retries the purchase and never tries a second ticket type. You paid once and are owed one ticket
or one refund, and only a human can get either.

## 5. Data model

### 5.1 Ownership

| State | Owner |
| --- | --- |
| Phase | journal |
| Whether money moved | the confirmation page, then your statement |
| Whether a ticket exists | the site's ticket list |
| Session, cookies, token | the Chrome profile, copied by nobody |
| Queue position | the site's cookie, read only |
| Whether the sale is open | the rendered page |
| Clock bounds | the clock module, measured twice per run |
| Human consent to charge | the arm record, immutable |

### 5.2 Primitives

```ts
declare const eurBrand: unique symbol
export type Eur = { readonly [eurBrand]: true; readonly minor: number }

export function eur(minor: number): Eur {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error('bad amount')
  return { minor } as Eur
}

export type Iso = string & { readonly iso: unique symbol }
export type Ms = number & { readonly ms: unique symbol }

export type AttemptId = string & { readonly attempt: unique symbol }
export type EventId = string & { readonly event: unique symbol }
export type OrderId = string & { readonly order: unique symbol }
export type TicketId = string & { readonly ticket: unique symbol }
export type FenceId = string & { readonly fence: unique symbol }
```

There is no quantity type, no ticket type identifier and no client secret anywhere in the model. One
ticket is a property of the bot, no public ticket identifier exists, and the page owns the Stripe
handoff.

Amounts stay branded because adding a price to anything else is the mistake this bot can least afford.

### 5.3 The ticket target and the click box

The bot records what the page showed at preflight and compares live offers against it.

```ts
export interface TicketTarget {
  readonly label: string      // visible name, compared exactly, including case
  readonly ordinal: number    // position among types on the page, evidence only
  readonly observedAt: Iso
}

export interface Offer {
  readonly label: string
  readonly unitPrice: Eur
  readonly remaining: number | null   // null when the page does not say
  readonly box: Box                   // where the control sits, for the click
  readonly asOf: Iso
}

export interface Box {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export type TargetMatch =
  | { readonly k: 'exact'; readonly offer: Offer }
  | { readonly k: 'noMatch'; readonly seen: readonly Offer[] }
  | { readonly k: 'ambiguous'; readonly candidates: readonly Offer[] }
```

The matching rule, in order.

1. Keep offers whose label equals `target.label` exactly. Case and whitespace matter, because a near
   match is how a bot buys the wrong tier.
2. If exactly one survives and its price is within `plan.maxTotal`, that is `exact`.
3. If more than one survives, `ambiguous`. The bot stops.
4. If none survives, `noMatch`. The bot keeps watching until its deadline, then ends as `missed`.

`box` exists because the click targets a coordinate. Before clicking, in either click path, the bot
re-reads the element at the centre of that box and confirms its label and price still match. That check
costs about 2 ms and it is what makes a coordinate click safe when a layout shifts.

### 5.4 The plan

Nothing in the plan changes after `armed`.

```ts
export interface Plan {
  readonly attemptId: AttemptId
  readonly eventId: EventId
  readonly eventUrl: string
  readonly target: TicketTarget
  readonly accessCode: string | null
  readonly payment: PaymentChoice
  readonly maxTotal: Eur
  readonly mode: RunMode
  readonly armedAt: Iso
}

export type PaymentChoice =
  | { readonly k: 'savedCard'; readonly methodId: string }
  | { readonly k: 'manual'; readonly note: 'human will pay' }

export interface ArmConsent {
  readonly attemptId: AttemptId
  readonly maxTotal: Eur
  readonly signedAt: Iso
  readonly ack: 'no-refund-on-dated-tickets'
}
```

`ArmConsent` is the proof that a charge was authorised in advance. The bot will not dispatch a fence
without it.

`PaymentChoice` has no wallet variant. Section 1.5 gives the reason.

### 5.5 What the page showed

```ts
export interface Hold {
  readonly total: Eur
  readonly expiresAt: Iso | null   // null when the page shows no timer
  readonly asOf: Iso
}

export interface Receipt {
  readonly charged: Eur
  readonly reference: string      // the reference the page displays
  readonly confirmedAt: Iso
  readonly asOf: Iso
}

export interface IssuedOrder {
  readonly orderId: OrderId
  readonly reference: string
  readonly ticket: TicketId
  readonly asOf: Iso
}
```

### 5.6 The fence

The single record written before money can move.

```ts
export type Fence =
  | { readonly k: 'draft'; readonly fenceId: FenceId; readonly attemptId: AttemptId
      readonly amount: Eur; readonly writtenAt: Iso }
  | { readonly k: 'dispatched'; readonly fenceId: FenceId; readonly attemptId: AttemptId
      readonly amount: Eur; readonly writtenAt: Iso; readonly clickedAt: Iso }
  | { readonly k: 'confirmed'; readonly fenceId: FenceId; readonly attemptId: AttemptId
      readonly amount: Eur; readonly confirmedAt: Iso }
  | { readonly k: 'failed'; readonly fenceId: FenceId; readonly attemptId: AttemptId
      readonly amount: Eur; readonly failedAt: Iso }
```

There is no value meaning "maybe charged". Ambiguity is the absence of `confirmed` or `failed`, and the
two outcomes are separate variants so a match on the union narrows to the right amount of certainty.

The fence carries no idempotency key and no processor identifier. With shape A there is no request for
the bot to make idempotent, and no intent it can read. An unresolved fence is reconciled by reading the
ticket list.

### 5.7 What the journal stores

```ts
export type Durable =
  | { readonly k: 'setup'; readonly plan: Plan }
  | { readonly k: 'armed'; readonly plan: Plan; readonly consent: ArmConsent; readonly openAt: OpenAt }
  | { readonly k: 'warming'; readonly plan: Plan }
  | { readonly k: 'watching'; readonly plan: Plan; readonly lastProbeAt: Iso }
  | { readonly k: 'queueing'; readonly plan: Plan; readonly since: Iso }
  | { readonly k: 'selecting'; readonly plan: Plan; readonly offer: Offer }
  | { readonly k: 'reserving'; readonly plan: Plan; readonly offer: Offer
      readonly path: ClickPath; readonly tries: 1 | 2 }
  | { readonly k: 'reserved'; readonly plan: Plan; readonly hold: Hold }
  | { readonly k: 'paying'; readonly plan: Plan; readonly hold: Hold
      readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly k: 'awaitingHuman'; readonly hold: Hold
      readonly blocker: Extract<Blocker, { k: 'challenge' }>
      readonly fence: Extract<Fence, { k: 'dispatched' }> }
  | { readonly k: 'submitting'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'dispatched' }> }
  | { readonly k: 'authorized'; readonly hold: Hold; readonly receipt: Receipt
      readonly fence: Extract<Fence, { k: 'confirmed' }> }
  | { readonly k: 'issuing'; readonly hold: Hold; readonly receipt: Receipt; readonly tries: number }
  | { readonly k: 'issued'; readonly order: IssuedOrder; readonly receipt: Receipt }
  | { readonly k: 'capturedUnissued'; readonly receipt: Receipt; readonly remedy: Remedy }
  | { readonly k: 'declined'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'failed' }> }
  | { readonly k: 'expired'; readonly hold: Hold }
  | { readonly k: 'rehearsed'; readonly hold: Hold; readonly fence: Extract<Fence, { k: 'draft' }> }
  | { readonly k: 'missed'; readonly reason: 'soldOut' | 'queueTooLong' }
  | { readonly k: 'abandoned'; readonly at: Iso }
  | { readonly k: 'needsHuman'; readonly blocker: Blocker; readonly evidence: readonly Evidence[] }

export type ClickPath = 'inPage' | 'cdp'

export interface Evidence {
  readonly kind: 'html' | 'screenshot' | 'journal' | 'har'
  readonly ref: string
  readonly asOf: Iso
}

export type Blocker =
  | { readonly k: 'challenge'; readonly holdExpiresAt: Iso | null }
  | { readonly k: 'challengeTimedOut'; readonly holdExpiresAt: Iso | null
      readonly clickedAt: Iso; readonly amount: Eur }
  | { readonly k: 'clickRefused'; readonly path: ClickPath; readonly box: Box }
  | { readonly k: 'amountMismatch'; readonly expected: Eur; readonly actual: Eur }
  | { readonly k: 'sessionLost' }
  | { readonly k: 'botChallenge' }
  | { readonly k: 'ambiguousTarget'; readonly candidates: readonly Offer[] }

export type Remedy =
  | { readonly k: 'polling'; readonly until: Iso; readonly checks: number }
  | { readonly k: 'claimFiled'; readonly claimId: string; readonly filedAt: Iso }

export type OpenAt =
  | { readonly k: 'payload'; readonly at: Iso; readonly observedAt: Iso }
  | { readonly k: 'typed'; readonly at: Iso }
  | { readonly k: 'unknown' }

export type RunMode = { readonly k: 'rehearse' } | { readonly k: 'live' }
```

`Durable` is what reaches disk. There is no separate runtime-only phase type, because nothing in the
model is ephemeral. The client secret is gone, the cookie jar stays in Chrome, and click coordinates live
in `Offer`, which is evidence rather than a secret.

Three narrowing rules the shape enforces.

- `plan.mode` travels intact from `setup` through `paying`, so `paying` checks `mode` directly from the
  frozen plan before choosing `rehearsed` vs. `submitting`.
- `declined` requires `Fence` narrowed to `failed`, and `authorized` requires `confirmed`. The compiler
  rejects pairing a decline with a confirmation.
- `awaitingHuman` narrows `blocker` to `Extract<Blocker, { k: 'challenge' }>`, rejecting pre-click
  blockers like `sessionLost` or `ambiguousTarget`.

**Rehearse mode is enforced by the type, not by a comment.** `paying` carries the fence as `draft`, and
only the live path can turn it into `dispatched`. A rehearsal therefore cannot produce a dispatched
fence, which makes the leak check in section 9.4 a mechanical grep rather than a promise.

### 5.8 The journal

```ts
export interface AttemptEvent {
  readonly seq: number
  readonly attemptId: AttemptId
  readonly at: Iso
  readonly monotonicMs: Ms
  readonly body:
    | { readonly t: 'phase'; readonly to: Durable }
    | { readonly t: 'fence'; readonly fence: Fence }
    | { readonly t: 'observation'; readonly note: string }
}

export function project(events: readonly AttemptEvent[]): Durable
```

Append only, one writer, and `seq` is a total order because there is one process. `project` is pure so it
replays in a test.

What is not stored. The cookie jar stays in the Chrome profile and is never copied. No card data exists.
Page HTML is stored only as a screenshot reference on failure, because a journal full of markup is a
journal you cannot read.

## 6. The clock

A Windows laptop is not a sale clock. After a resume `w32time` can be 2 seconds out, and the quartz
oscillator drifts 20 to 50 ppm, which is 72 to 180 ms per hour.

Authority order:

1. The rendered page, which is the only thing that says whether a sale is open.
2. The `Date` header on a response fetched from page script.
3. The ISO timestamp in the event payload.
4. The local wall clock.

The bot never fires on 4. It only uses the clock to decide when to start watching.

### 6.1 Bounds, not a median

The `Date` header truncates to the second, so a sample gives an interval rather than a point. The bounds
must stay asymmetric, because the request took time to travel each way.

```
for each sample, taken from page script:
  t0 = performance.now() before the request
  t1 = performance.now() after the response
  d  = Date.parse(response.headers.date)
  lo = d        - t1     // the header was stamped no later than the response arrived
  hi = d + 1000 - t0     // and no earlier than the request left
```

An earlier draft used `d - mid` and `d + 1000 - mid`, which assumes a symmetric round trip. On an RTT
spike that inverts, producing `lo > hi`. The asymmetric form cannot invert, because `t1 >= t0` always
holds.

Intersect across samples, then stop.

```
offset_lo = max(lo_i)
offset_hi = min(hi_i)
```

### 6.2 Sampling policy

Two rounds per run, not a loop. One about ten minutes before T0 with 20 jittered samples, one about two
minutes before with 10 more.

The jitter is load bearing. Samples spaced at an exact 500 ms beat against the 1000 ms truncation window
observe only two header values, which leaves a 500 ms bound from any number of samples. Simulated over
3000 runs, exact spacing never improves on 500 ms, while jittered spacing converges as predicted.

With jitter the width after `n` samples is about `1000 * 2 / (n + 1)` ms. In simulation, 20 samples gives
85 ms and 10 gives about 150 ms. Both are enough to schedule a warm-up and nowhere near enough to fire,
which is why the page decides the open.

**Why not poll every 60 s overnight.** That is 1,200 requests per hour from your account before the drop
starts, competing for the same rate limits the bot needs at T0. Two rounds before the drop is the whole
budget.

Between rounds, compare the intervals. If they do not overlap, the OS clock stepped, so widen the warm-up
window by the gap. Do not treat a small gap as failure, because drift between rounds is expected and only
a gap larger than the drift bound matters.

### 6.3 Two traps

Edge Config propagates the open flag without a deploy, so the propagation delay to your edge is unknown.
Watching the rendered page absorbs that, and watching a timestamp does not.

A reserve refused for being early can burn a rate limit or, on some queue implementations, hand you a
worse position. The bot never acts early on a guess.

### 6.4 Arriving at T0 when the page needs a reload

This applies only if Spike 2 on a scheduled T0 drop shows the page does not flip by itself. A reload is a
read, not a reserve, so it may run early without the risk above. Because `offset = server_time - mono`,
converting server `T0` to local `performance.now()` subtracts the offset: the earliest local instant T0
can have passed on the server is `T0 - offset_hi`. The bot reloads first at `T0 - offset_hi`, then once a
second until the page shows the sale or 60 s have passed. With a clock width of about 150 ms, the first
reload lands within 150 ms of the true T0 instead of up to a full timer period after it.

Spike 1A and Spike 2 observed `x-vercel-cache: MISS`, `age: 0`, and
`Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` on logged-in event pages, so
edge staleness is unlikely. If a drop-day response ever does arrive with a cache hit and an `Age` older
than the time since T0, the bot retries after a 300 ms floor (never a tight zero-delay loop) so it stays
safely inside rate limits.

## 7. Concurrency and transport

Three actors: the supervisor in Node, the injected page script, and the reconciler.

### 7.1 Transport, with no socket

An earlier draft ran a local WebSocket on `127.0.0.1`. That is redundant once CDP is attached, and it
would be blocked anyway, since a page-script `WebSocket` is subject to the site's CSP `connect-src`.

Two CDP mechanisms replace it, and CDP is not subject to page CSP.

- **Page to Node: `Runtime.addBinding`.** Node registers a binding name, the inject script calls it with
  a string, and Chrome emits `Runtime.bindingCalled`. A binding registered without an execution context
  survives navigations and reloads in stock Chrome.
- **Node to page: `Runtime.evaluate`.** Node reads state or issues a command.

**Surviving navigation and ignoring iframes.** Bindings survive reloads. Page listeners do not, because
they belong to the old document's context. So the inject script is registered once with
`Page.addScriptToEvaluateOnNewDocument`, which Chrome runs in every new document before the page's own
scripts. Because Chrome also runs it inside child `about:blank` and third-party iframes (confirmed in
Spike 1A and Spike 2, which saw 3 boots per reload), the inject script immediately exits if
`window.top !== window` and guards on the binding existing.

That is the whole injection lifecycle: one call registering the script, one call registering the binding,
and the platform handles every navigation in between.

**The hot loop does not talk to Node.** Detection and the in-page click happen inside the page, in one
task. Node is told afterwards, over the binding, so the journal reflects what happened. A local CDP round
trip costs only 1 to 2 ms, so this is not where the 230 ms of section 3 comes from. That comes from
observing instead of polling. Keeping Node out of the cart click saves the 1 to 2 ms and removes a
process boundary from the one path where a stall would be fatal.

### 7.2 Shared state, eliminated rather than locked

**One process.** A named mutex on Windows plus a bound port on `127.0.0.1:47615`. A second launch exits
with a message. Chrome refusing to open the same `--user-data-dir` twice is a free second guard.

**One writer.** Only the supervisor appends to the journal. The page never writes.

**The one real race, two clicks.** Two clicks can be attempted, the in-page one and the CDP fallback, so
the guard is explicit. The in-page path reports its click over the binding before awaiting anything, and a
second report for the same attempt is dropped by `seq`. The CDP fallback only fires after the in-page
click has been observed to produce no request and no state change within 50 ms, never while a request it
caused is in flight.

**The pay click is gated by Node.** The cart click is in-page because a stray cart is harmless. The pay
click is not, so it never runs from page script. Node claims the fence, fsyncs it, then dispatches the
click.

```ts
function claimForDispatch(s: State): Fence | null {
  if (s.phase.k !== 'paying') return null
  s.phase = { k: 'submitting', hold: s.phase.hold, fence: dispatch(s.phase.fence) }
  return s.phase.fence
}
```

The phase moves to `submitting` before the `await`, so a second caller sees `submitting` and returns
`null`. The fence reaches disk between the in-memory claim and the click. With the journal file already
open, the fsync and the click together cost 5 to 15 ms, which is stage 8 in section 3.

**No webhooks.** The bot exposes no endpoint, so a payment has exactly one observer, the page it drives.

### 7.3 Alerting a human inside the hold window

A challenge can appear with 5 to 10 minutes of hold remaining, and the human may be in another room. Three
signals fire together, because any one of them can be missed.

1. **An audible alarm on a loop**, distinct from any system sound, continuing until the process exits.
2. **A Windows toast notification**, so the alert survives a muted speaker.
3. **The console switches to a countdown**, showing seconds left and the amount.

The laptop must not be muted and must not sleep. That is an operational precondition, checked by Unit 12.

## 8. Build order

Each unit ends in a check against the real site. The first two can invalidate the design for the price of
an afternoon.

**Spike 1, the probes that can kill the design.** *Completed (pass).*

Probe A (launch honesty and drive): passed on Chrome 158 (`--remote-debugging-port=9222`, dedicated
profile outside the repo). `navigator.webdriver === false`, `plugins.length === 5`, `HTTP 200` on a
logged-in Shotgun festival page, `Runtime.addBinding` survived reload (exposing the need for a
`window.top !== window` guard against 2 `about:blank` iframes), and both click paths worked (`0.50 ms`
for synthetic `el.click()`, `29.60 ms` for 3-step CDP mouse dispatch, both triggering 2 DOM mutations).

Probe B (bare HTTP replay): bare Node `fetch()` with copied session cookies and User-Agent returned
`HTTP 429` (21 KB challenge page, `private, no-store`). Shape B is confirmed dead; Shape A is confirmed.

**Spike 2, the sale-open signal.** *Partially completed.*

Initial passive capture on an already-open festival page confirmed `x-vercel-cache: MISS`, `age: 0`,
`Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`, zero idle background polling,
and a two-step UI where Next.js RSC streams a top-level CTA button (`TICKETS NOW AT €52.50`) before the
tier list opens. Still to capture before full implementation:

- One passive run across a scheduled T0 countdown drop (settles Stage 1a auto-flip vs. Stage 1b reload
  and whether a waiting room appears).
- One read-only walkthrough of the ticket drawer/modal and checkout screen (stopping before Pay) to
  record real selectors for tier cards, prices, access-code input, hold timer, saved card, and Pay button.

**Unit 3, clock.** The asymmetric estimator from section 6, 20 jittered samples then 10 more ten minutes
later.

Check two things. The first round reports a width of 120 ms or less. And a deliberately stepped OS clock,
moved by 5 seconds between rounds, produces non-overlapping intervals that exceed the drift bound. Do not
require the two rounds to overlap on an unmodified machine, because drift alone can separate them.

**Unit 4, preflight and ticket identity.** The logged-in profile, a saved card, the budget, the consent,
and the `TicketTarget` captured by clicking the type you want.

Check three things. The session classifies correctly across three runs including one after 24 hours idle.
The target round-trips, so matching the live page returns `exact`. And a deliberately wrong label returns
`noMatch` rather than a near match.

**Unit 5, watcher.** The inject script, reporting over the binding, with no Node round-trip in the loop.

Check: stage 1a to 3 under 25 ms p95 on a real low-demand drop, measured from the
`Network.responseReceived` timestamp of the flag-carrying response to the click report, never from the
bot's own detection timestamp; the reload count per drop matching section 6.4 when the page needs
reloads; and the inject script still alive after three navigations.

**Unit 6, click path.** On a cheap real event, run the in-page click and record whether the cart appears.
Then force the in-page path to fail and confirm the CDP fallback fires within 50 ms.

Check: the cart total matches the offer price; the CDP fallback produces a cart when the in-page click is
suppressed; the fallback does not fire when the add-to-cart request is artificially delayed by 2 s; and
a deliberately moved element causes both paths to refuse rather than click at stale
coordinates.

**Unit 7, fence and reconcile.** Force a delay inside `submitting` and kill at 20 different offsets.

Check: every restart lands in `authorized`, `declined` or `needsHuman`, with zero double charges.

**Unit 8, the unattended gate.** Force a challenge in test mode, then let it lapse with nobody present.

Check two things. The bot reaches `awaitingHuman` with the countdown shown, the alarm and toast fire, and a
resumption does not click again. Then, with no human, it ends in `needsHuman` with a `challengeTimedOut`
blocker carrying the amount and timestamp. It must not claim `expired`, because it cannot prove no charge.

**Unit 9, one live ticket.** Low-demand real event, budget cap enforced.

Check: one ticket, one charge, `issued` with an order reference.

**Unit 10, double-buy guard.** Run two attempts at the same event back to back, and start a second process
while the first is armed.

Check: the second process exits on the mutex, and the second attempt refuses to arm because the account
already holds a ticket for that event.

**Unit 11, capture without issue.** Test mode, fail the checkout after a successful confirmation.

Check: `capturedUnissued` reached, the claim text holds the order reference and amount, and no retry
purchase was attempted.

**Unit 12, the real run.** A real drop you want, armed the night before with only `openAt` set.

Check four things. The process reaches `watching` with a warm tab and fresh clock bounds. It detects the
open with no input, and stage 1a to 3 and stage 8 each land under 25 ms. It reaches `issued`, or `needsHuman` with a
`challengeTimedOut` blocker and no ticket. A hang, a prompt waiting on input, or a charge without a ticket
are failures.

**Unit 13, the rehearsal ladder.** Section 9.

## 9. How to prove it before the big day

Most of the bot is testable offline. Identification, transitions, projection, reconciliation and the clock
bounds are pure functions over data.

The parts that cannot be tested offline matter most. Bot protection, the sale-open signal, the click
acceptance, the queue and real latency are the `unknown`s in section 1.2.

Rehearsal on real drops is free only because `RunMode` exists. Without it every rehearsal costs a ticket.

### 9.1 Five tiers

| Tier | What it proves | Cost per run | Needs the site |
| --- | --- | --- | --- |
| Offline, `node:test` | Every pure function | none | no |
| Recorded | Parsers and the matcher against captured pages | none | no, after capture |
| Simulated, CDP `Fetch` interception | Fault injection ("test mode" for Units 7, 8, 11: kills in `submitting`, 3DS timeout, `capturedUnissued`) | none | no |
| Live, `rehearse` | Detection, click, cart, queue, timing, protection | none, no payment dispatched | yes |
| Live, `live` | The whole path including money and real 3DS | one ticket | yes |

### 9.2 What belongs in the offline suite

| Target | Forbidden behaviour | Required behaviour |
| --- | --- | --- |
| Matcher | A label one character off matches | Returns `noMatch`; exact label within budget returns `exact` |
| Matcher | Two tiers sharing the label match | Returns `ambiguous`; single tier above budget returns `noMatch` |
| Transitions | A kill after the click is accepted | A kill before the fence reaches `abandoned` |
| Transitions | `declined` accepts an outgoing edge | Every terminal refuses all outgoing edges |
| Rehearse mode | `paying` produces a `dispatched` fence in `rehearse` | It produces `rehearsed` with a `draft` fence |
| Narrowing | `declined` paired with `confirmed`, or pre-click blocker in `awaitingHuman` | Type-checked to `failed` and `challenge` only |
| Projection | A truncated journal invents a phase | A complete journal returns the last phase |
| Clock | Twenty evenly spaced samples narrow the bound | Twenty jittered samples narrow it below 120 ms |
| Clock | A sample pair with `t1 < t0` is accepted, or reload uses `T0 + offset_lo` | Inverted bounds rejected; reload schedules at `T0 - offset_hi` |
| Click box | A box whose centre no longer holds the label is clicked | It returns `clickRefused` |
| Fence | A second dispatch from the same phase is created | The second call returns `null` |

Two rules. Never assert on a private helper, and never compute an expected value with the code under test.
Where a test needs a page, store the raw HTML as a fixture and parse it.

### 9.3 The rehearsal ladder

| # | Run | Mode | Entry condition | A pass looks like |
| --- | --- | --- | --- | --- |
| 1 | Probes A and B, and Spike 2 | none | none | Fingerprints clean, a click path works, flag path and drawer DOM found |
| 2 | Any event on sale now | `rehearse` | Tier 1 to 3 green | Reaches `reserved`, then `rehearsed` |
| 3 | A real drop, event you do not want | `rehearse` | Run 2 passed | Detects the open with no input, stage 1a to 3 recorded |
| 4 | Two more drops, different organizers | `rehearse` | Run 3 passed | Same result twice, which is the first evidence it is not luck |
| 5 | A drop with the queue on | `rehearse` | Such an event is found | Reaches `queueing` and drains, or ends `missed` cleanly |
| 6 | One cheap paid event (€2 to €10) | `live` | Runs 2 to 4 passed | Proves Stripe Elements, confirmation, ticket list, and warms your card for 3DS |
| 7 | The target drop | `live` | Runs 3 to 6 passed | `issued`, or `needsHuman` with no ticket and no charge |

Run 2 is available today and is the first live exercise of the click path. Run 5 is hardest to schedule,
since you need an event popular enough to queue. Start looking early, because it is the only run that
tests the stage that beats you.

### 9.4 The checks that catch a silent wrong buy

- **Wrong tier.** Match against a recorded page from the same event after the organizer adds a second tier
  with the same label. It must return `ambiguous`.
- **Wrong coordinates.** Move the ticket card with injected CSS, then click. The bot must refuse.
- **Double charge.** In the CDP fault-injection tier, kill at 20 offsets inside `submitting`. Every
  restart lands in `authorized`, `declined` or `needsHuman`, and the ticket list never shows two tickets.
- **Rehearse leak.** Grep every rehearsal journal for a fence in `dispatched`. There must be none.
- **Wrong event.** Arm against one event, point the URL at another. The bot must refuse on event id
  mismatch.

### 9.5 Choosing the runs

Pick drops you would be mildly annoyed to miss, not devastated. A mid-sized show by an artist you like but
would not travel for has a real queue and a real cart, and costs nothing.

Avoid events oversubscribed by an order of magnitude. You would be practising a click under conditions
where the cart is impossible anyway. A drop that takes 40 seconds to sell out teaches more than one that
takes 4.

For Run 6 (cheap live rehearsal), spend as little as possible on a real paid event (€2 to €10) so you
actually exercise Stripe Elements and warm your card for 3DS. A free (€0) registration event is still
useful for testing confirmation detection and the double-buy guard at zero cost, but it bypasses Stripe.

### 9.6 What cannot be proven before the day

- **That your issuer grants frictionless on the day.** It is per transaction and depends on signals
  nobody outside the bank sees.
- **That Shotgun does not ship a page change that morning.** Unfalsifiable in advance. The mitigation is
  that a changed page fails closed, as a missed sale rather than a wrong buy.
- **That the queue is short.** Runs 3 to 5 measure detection and cart. They cannot measure a queue on an
  event that has not gone on sale.

## 10. Limits

- **A long queue beats this.** Position is assigned by the site and the bot has no lever on it.
- **A challenge stops the hot path.** It needs you present. On Windows there is no wallet that completes
  unattended, so a saved low-risk card is the only path.
- **Automated purchasing is probably not permitted.** Shotgun's terms likely prohibit it. The penalty is
  account closure, which also loses tickets you already bought. EU distance-selling rules do not cover
  dated event tickets, so once charged there is no cooling-off period and no refund right.
- **Bot protection is not evaded and not attempted.** A Chrome launched by hand in your own profile and
  attached over CDP is a genuine browser. If it is challenged anyway, this design fails and there is no
  plan B inside these constraints. Assist mode is the fallback: the bot keeps the clock and alerts you at
  the observed open, and you click.
- **A page change mid-drop breaks it**, though it fails closed rather than buying something wrong.
- **A canvas-rendered ticket list defeats the click path**, because there is no element to verify.
- **Money is not recovered automatically.** `capturedUnissued` ends with you filing a claim.
- **A timed-out challenge ends in `needsHuman`**, not a clean miss, because the bot cannot prove no charge.
- **One account, one ticket, one event at a time.** Section 12 gives the legal reason this is a refusal.
- **The queue, the Edge Config delay and the deploy frequency are unmeasured.**

## 11. What wins when you lose

1. **Pre-register on every event you want.** One click, and the only way to get a notification when sales
   open.
2. **Find the presale.** Organizers run hidden tickets unlocked by an access code and distribute codes by
   newsletter, Instagram or the artist. Presale sells before the public drop, often to a tenth of the
   audience.
3. **Use the app waitlist for sold-out events.** The app auto-buys a resold ticket and charges your saved
   card with no confirmation step, for a 15 percent fee. It is sanctioned by the product and it is the only
   mechanism that converts patience into a ticket.
4. **Then run the bot**, for the drops where preparation is not enough.

The bot is the fourth item, not the first. The first three are free and they win more often.

## 12. What this bot is not allowed to become

**No resale.** French law, article 313-6-2 of the code pénal, punishes selling or offering for sale access
tickets to a cultural or live show *de manière habituelle* without the organizer's authorization, at
15,000 euros, rising to 30,000 on a repeat offence. Occasional resale between individuals falls outside
that offence. At scale it does not. EU Directive 2019/2161, Annex I point 23a, in force since 28 May 2022,
also treats it as unfair in all circumstances for a trader to resell event tickets it bought using
automated means that circumvent purchase limits or other purchase rules.

**No multi-account, no purchase-limit circumvention.** The EU rule targets automated means used to exceed
the limits a seller imposes. One ticket on one account cannot exceed any limit. That is why section 5
binds every attempt to one account, one Chrome profile and a single ticket, and why no quantity field
exists.

**No sale of the tool.** Distributing it as a service for other people's purchases turns every argument
above into a commercial one.

What the design allows is one ticket, one account, you in the seat. Section 5's types enforce that rather
than leaving it to behaviour.
