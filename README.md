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

## Develop
```
npm install
npm run dev      # local dev server
npm run build    # production build to dist/
```

## Add a tool
Edit the `TOOLS` (or `CONNECT`) array near the top of `src/App.jsx`: copy one object, set `title`, `sub` (en/es), `url`, `badge` and `icon`.

Static assets (og.png, apple-touch-icon.png) live in `public/`.
