# TradeDadLog

Personal hub / link-in-bio for [@TradeDadLog](https://x.com/TradeDadLog): free, no-BS tools for disciplined traders.

- **Trading Journal** https://trading-jo.netlify.app/
- **Propfirm System Calculator** https://propfirm-calc.netlify.app/
- **TradingView Indicators** (coming soon)

## Stack
Vite + React + Tailwind CSS v4 + framer-motion. Bilingual (EN/ES, English default). Deployed on Netlify.

## TDL Command (`/command/`)
Private command center (owner only): landing, home with today's plan, the gate, the trade ticket, the MFP journal and the pause. ES/EN.
- Page: `public/command/` (vanilla JS, no build step). Sign-in is a Supabase email link (same project as the Trading Journal, `create_user: false`).
- API: `netlify/functions/command.mjs` at `/api/command`, owner-checked with `ownerFromToken` (same as `/api/live`). Data in Netlify Blobs store `command`; MFP trades are read-only through `_mfp.mjs` and share its hourly budget.
- Supabase must allow `https://tradedadlog.com/command/` as a redirect URL (Authentication > URL Configuration).
- v2: account guardian (MFP risk rooms from the live snapshot), news countdown with the gate closed ±10 min around high-impact USD releases (`/api/cc-news`), trade replay (5m futures bars from the session-analyst-bus, shifted to the perp entry; Lightweight Charts in `public/command/lwc.js`, Apache 2.0), cost of not following your rules and a weekly review, and phone alerts through `/command/sw.js` + `/api/push-subscribe`. Tickets are also copied to the watcher's plans (`live/plans`, id `tdlc:<id>`) so the "no plan" alert knows them.
- v3 (PRs #44 to #48):
  - Plan market selector (remembered), market context card from `/api/cc-macro` (VIX and its curve, dollar, 10Y and 2Y, breadth, NQ leaders, crypto fear and greed).
  - Discipline: the ticket asks for a plan zone and at least 1.5 R, stops at the daily max and flags improvised or against-bias trades (also enforced by the API). The gate stays closed in family blocks and while yesterday's rule-breaking trades are unreviewed. The guardian reads MFP's consistency rule from `account_rules` (kept in the live snapshot). Risk footprint weights recalibrate every Monday and a combined push is sent above 50. Setups are measured on their last 20 trades and pause when they stop working. Plan scenarios A/B are graded on 5m bars (`scen`).
  - Market: `_pulse.mjs` builds the 5-minute bias (VWAP, 20/50 cloud, day open, PDH/PDL, structure, 4H, daily) and the written day timeline from the TDL Feed rows in Blobs `tos` (`tvbar:<UTC day>:<SYM>`). Market pulse, data health (`live/health.json`) and an in-app Lab summary (`live/lab.json`) come from the trader-os-bus.
  - Journal: what the indicators showed at entry (`entry`), optional screenshot (`shot`), free-text questions answered from the trades (no AI) and the Coach agreement from the latest review (`coach`).
  - Home: 9 cards per mode to start, cards can be turned on, moved and widened (saved in settings), quotes per mode rotate every 20 s, and the watcher pushes high-impact news 15 min ahead and the night ritual at its hour.
  - Calm, supportive wording across the page and the phone alerts, in Spanish and English.
- v4 (demo parity and indicator data):
  - Every mode opens with a headline and three numbers, a live or old data pill, and a sharp move banner from Blobs `cc` `shock` (`action=shock`). Live cards show how fresh their data is; cards can be moved up, moved down or removed from their header. The gate, risk footprint, day close and cost of not following yourself are fixed.
  - Cards from the demo that were missing: cost of not following yourself (real against rules-only curve), zone alert, accounts. Gate items match the demo (closed 5m candle instead of news) with a breathing minute and an open state; a lost account closes the gate and starts a 4 h pause. Size steps up to 1.5x after 5 clean days. Monthly cap for buying accounts (`monthCap`), dismissable rule proposals (`rulesOff`), night ritual history (`ritlog`).
  - Indicators: market read from `live/market.json` (`action=market`, 3 min cache) and Scalp CC signals from `scalp-cc-bus/signals/<UTC day>.jsonl` with the measured edge from `live/edge.json` (`action=signals&fam=`). The day timeline adds VWAP crosses and the return to the day open. Reviews of today's trades also go to the Coach through `/api/tos-capture`.
  - The Lab card is compact by default; the detail opens on tap.
- v5 (exits and your rules):
  - Exit with a stop that follows price (`_trail.mjs`): 1R is the distance to the first stop seen. At +1R the stop goes to entry, then 1R behind the best price. The watcher reads the stop price from working orders and the price it already samples each minute (`_excursion.mjs`), pushes at +1R and at each new R, and the live card shows R now, best R and where the stop goes. It only reads and alerts; moving the stop needs a trading key.
  - Rules from "My trading rules" can be accepted in the rules card: no Asia, no 8 to 10 CT, close after losing an account, max 5 trades, 15 minutes between trades and the trailing exit. Accepted time and lost-account rules close the gate and the ticket (`ruleBlock`, also enforced by the API) and count in the cost of not following yourself.

## Scheduled jobs (`jobs/`)
The 13 scheduled tasks (MFP watcher, SA / Scalp CC / Trader OS bus snapshots, intraday plan, zones, bars, health, journal digest) run on GitHub Actions, not on Netlify: `.github/workflows/crons.yml` calls `node jobs/run.mjs <task>`. Public repo, so the minutes are free. Data stays in Netlify Blobs and is read through the Netlify API with the `NETLIFY_SITE_ID` and `NETLIFY_BLOBS_TOKEN` secrets; the other secrets (`SA_BUS_TOKEN`, `SCALP_BUS_TOKEN`, `TOS_BUS_TOKEN`, `MFP_API_KEY`, ...) are the same ones the Netlify functions use. Run any task by hand from the Actions tab (crons > Run workflow).

## Develop
```
npm install
npm run dev      # local dev server
npm run build    # production build to dist/
```

## Add a tool
Edit the `TOOLS` (or `CONNECT`) array near the top of `src/App.jsx`: copy one object, set `title`, `sub` (en/es), `url`, `badge` and `icon`.

Static assets (og.png, apple-touch-icon.png) live in `public/`.
