# PoE Advanced Trade

A desktop app to search the **Path of Exile 2** trade site, with one extra trick: you can search for
**several items at once** and set requirements for their **total stats**. For example: a body armour with
at least 1000 evasion, gloves with 200 energy shield and a belt with 100 life, where the three together
give 36 Dexterity, 50% Fire Resistance and 30% Cold Resistance. The app finds the cheapest combinations.

The search form works like the one on pathofexile.com/trade2, so you can also paste a trade site link and
keep refining it.

## How to install and run (Windows)

1. **Download this app.** At the top of this page click the green **Code** button, then
   **Download ZIP**. Open the downloaded ZIP and extract it to a folder you like
   (for example `Documents\poe-advanced-trade`).
2. **Start it.** Open that folder and double-click **`start.bat`**.
   - The first time, it downloads what the app needs (a minute or two). After that it opens right away.
   - You don't need to install anything else. If Node.js is not on your computer, the app downloads its
     own copy into the `.runtime` folder inside the app folder. Nothing is installed on Windows and no
     admin rights are needed; deleting the app folder removes it.
   - If Windows shows "Windows protected your PC", click **More info** → **Run anyway**.
     This happens with any script downloaded from the internet.

The app opens in its own window. Keep the black console window open while you use it; closing it
closes the app.

### Log in

The app works with your Path of Exile account, so the first screen is the login. Click
**Log in with Steam**: a pathofexile.com window opens; log in exactly as you do on the site. When you are
done the window closes by itself and the app opens. Next time you start it, you are still logged in.

Your session stays only on your computer and is only sent to pathofexile.com. To leave, click your
account name at the top right → **Log Out**.

## macOS and Linux

In a terminal:

```bash
git clone https://github.com/Gabryelryba/poe-advanced-trade.git
cd poe-advanced-trade
./start.sh
```

If Node.js 18 or newer is not installed, `start.sh` downloads its own copy into `.runtime/`, like on
Windows (it needs `curl` and `tar`, which come with macOS and most Linux systems).

## Updating

Download the ZIP again (or run `git pull` if you cloned it) and start it the same way. Your login and
saved searches are kept outside the app folder, so you don't lose them.

## Using it

- **Search Items...**: type an item name or base type, or leave it empty and use the filters.
- **Stat Filters**: same groups as the trade site (And, Not, If, Count, Weighted Sum).
- **+ Add Item**: adds another item to the search. With two or more items, **Total Stat Filters**
  show up: what all the items must reach together.
  - **Pseudo** stats are the totals the trade site computes for an item from every source
    (e.g. *+# total to Dexterity* includes Dexterity and "all Attributes").
  - **Explicit**, **Implicit** and the others count only that exact modifier.
- **Import**: paste a pathofexile.com/trade2 link to load that search into the current item.
- **Saved Searches** (top right): give the current search a title and save it; the list lets you **Load**
  or **Delete** them. Loading fills the form and doesn't run it, so it spends no searches until you press
  Search. Saving with a title that already exists updates that search.
- Your search form is saved. Results are not, because prices and listings change: when you reopen the
  app (or log in again) with a saved search, it tells you and runs that search again with current listings.
- You stay logged in between runs. The site keeps a login for about 30 days; a few days before it ends
  the app shows **Session ends in N days · Log in again** at the top.

## Good to know

- The trade site limits how many searches each computer can make (about 30 every 5 minutes).
  A multi-item search uses several of them. If you go over, the site blocks searches for a few minutes,
  for the app and for the site in your browser. The app waits before hitting the limit, but avoid
  running many big searches back to back.
- The multi-item search is not exhaustive: it looks at the best ~30–70 candidates per item.
  **Combination options → Depth: Deep** looks at more, at the cost of more searches.
- This is a fan-made tool. It is not affiliated with or endorsed by Grinding Gear Games.

## Troubleshooting

- **"Could not download Node.js"** or **Installation failed**: check your internet connection and run
  `start.bat` again. If it keeps failing, install Node.js LTS from <https://nodejs.org> and try again;
  the app then uses that one.
- **Log in window stays on the "verify you are human" page**: complete the check in that window.
  If it keeps reloading, close the window and try again.
- **Searches say the rate limit was exceeded**: wait the few minutes shown and try again.

---

## For developers

No build step: the app is plain Node.js (server and search logic) plus a static page, wrapped in
Electron for the desktop window and the Steam login.

```bash
npm install
npm start          # desktop app (Electron)
npm run server     # browser only: open http://localhost:8787 (log in by pasting POESESSID)
npm test
```

Optional environment variables: `PORT` (default 8787), `POE_CONTACT` (contact added to the User-Agent,
as GGG asks of tools), `POESESSID` (session cookie instead of logging in through the app).

### Layout

- `server.js`: local HTTP server; forwards searches to the trade API and serves `public/`.
- `multi.js`: multi-item search (candidates per item, total stats, cheapest combinations).
- `ratelimit.js`: follows the `X-Rate-Limit-*` headers, including the counts the site reports.
- `desktop/`: Electron window and the Steam login window.
- `public/`: the page (search form built from the site's own filter catalog).
- `scripts/launch.js`: `npm start`; makes sure the Electron binary was downloaded, then runs it.
- `start.bat` / `start.sh`: one-click start. They use Node.js 18+ if installed; otherwise they download
  the latest Node.js LTS from nodejs.org into `.runtime/` (`scripts/get-node.ps1` on Windows), verified
  against the official `SHASUMS256.txt`.

### How it works

- Search routes (`/api/search`, `/api/fetch`, `/api/multi`) answer 401 without a session; the page then
  shows the login screen. The site's static data (`/api/data/*`) and `/api/import` don't need it.
- `POST /api/search` → `POST /api/trade2/search/poe2/<league>` (search id and up to 100 item ids)
- `GET /api/fetch` → `GET /api/trade2/fetch/<ids>?query=<id>` (10 items at a time)
- `POST /api/multi` → multi-item search, streamed as NDJSON (progress, then the result)
- `POST /api/import` decodes a site link: the search is in the URL as gzip JSON in base64url (`H4sI...`)
- Leagues, stats, items and filters are cached in `.cache/` for 6 hours.
- Multi-item search: for each item it fetches cheap candidates that give at least one of the total stats
  (`count` group) and ranks candidates by the weighted sum of the totals (`weight` group, each stat
  weighted by 1/minimum). If no combination closes, it searches for the items with the most of whatever is
  missing (`sort: stat.<id>`). Prices are converted to Exalted Orbs with the site's currency exchange,
  then one item per slot is combined (depth-first search pruned by price and by totals).

### Steam login

On pathofexile.com the Steam button goes through `steamcommunity.com` and back; the site then creates the
session (`POESESSID` cookie). The login page is behind a Cloudflare check, so it can't be scripted.
The desktop app opens pathofexile.com in its own window; when the account page loads, it reads
`POESESSID` from that window, hands it to the local server and closes the window. The login window keeps
its cookies, so the session is renewed in the background on start; if the site says it has expired, the
app logs out and shows the login screen.

On Linux (including WSLg) Chromium blocklists the GPU, which turns WebGL off and makes Cloudflare's check
loop; the app turns the GPU blocklist off there. If the login gets stuck, `.cache/login-debug.log` lists
the pages the login window went through (no query strings, no cookies).

### Where data is stored

- Session: `~/.config/poe2-trade/session.json` (outside the app folder, readable only by your user).
- Search form: `~/.config/poe2-trade/state.json` (results are never saved; the search runs again).
- Saved searches (with titles): `~/.config/poe2-trade/saved-searches.json`.
- Window size and position: `~/.config/poe2-trade/window.json`.

### Session lifetime (no refresh token)

The trade site's login is only the `POESESSID` cookie; there is no OAuth token and no refresh token.
Measured on the site: the cookie lasts 30 days from login, and later requests neither rotate its value nor
extend its expiry. So the app stores the cookie's real expiry with the session (30 days when pasted by
hand), treats it as logged out after that, checks the session with the site on start and every 6 hours,
and offers **Log in again** in the last 3 days. Logging in again while still logged in would keep the
old cookie, so that button logs out first.
