# Rummikub

A small multiplayer Rummikub game for playing with people you know. Google sign-in,
2–4 players per game, real-time play over websockets, and a running scoreboard
across every game you finish.

- **Server** — Node + Express + Socket.IO. It holds the authoritative game state and
  re-validates every move from scratch, so the browser can't invent tiles.
- **Client** — React + Vite. Drag tiles with a mouse or a finger; sets light up green
  or red as you arrange them.
- **Storage** — Postgres when `DATABASE_URL` is set, otherwise a local JSON file.

## Quick start (local)

```bash
npm install
cp .env.example .env      # ALLOW_DEV_LOGIN=true lets you play without Google
npm run dev               # server on :8080, client on :5173
```

Open http://localhost:5173, sign in as a guest, hit **New game**, then open a second
browser (or a private window), sign in under another name, and join with the 5-letter code.

## Deploying to Railway

1. **Create the project.** In Railway: *New Project → Deploy from GitHub repo* and pick
   this repository. Railway detects Node and uses `railway.json` (build `npm run build`,
   start `npm start`, health check `/healthz`).
2. **Add Postgres.** In the same project: *New → Database → Add PostgreSQL*. Tables are
   created automatically on first boot.
3. **Generate a domain.** Service → *Settings → Networking → Generate Domain*. Note the
   URL, e.g. `https://rummikub-production.up.railway.app`.
4. **Create Google OAuth credentials.** In the [Google Cloud Console](https://console.cloud.google.com/apis/credentials):
   *Create Credentials → OAuth client ID → Web application*. Add your Railway URL under
   **Authorised JavaScript origins**, and this under **Authorised redirect URIs**:

   ```
   https://<your-domain>/auth/google/callback
   ```

   On the OAuth consent screen, add yourself and anyone you want to play with as **Test users**
   — that is enough for a private game and avoids Google's app-verification review.
5. **Set the service variables** (Service → *Variables*):

   | Variable | Value |
   | --- | --- |
   | `GOOGLE_CLIENT_ID` | from step 4 |
   | `GOOGLE_CLIENT_SECRET` | from step 4 |
   | `SESSION_SECRET` | `openssl rand -hex 32` |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
   | `NODE_ENV` | `production` |

   `PORT` and `RAILWAY_PUBLIC_DOMAIN` are injected by Railway; you only need `PUBLIC_URL`
   if you put the app on a custom domain.
6. **Redeploy** and open the URL.

Do **not** set `ALLOW_DEV_LOGIN` in production — it is ignored when `NODE_ENV=production`,
but leaving it out keeps things unambiguous.

## The rules it enforces

- 106 tiles: two each of 1–13 in four colours, plus two jokers. Everyone starts with 14.
- A **group** is 3–4 tiles of the same number in different colours; a **run** is 3+
  consecutive numbers in one colour. Jokers stand in for anything.
- Your **opening meld** must be worth 30+ points, made only from tiles on your own rack,
  and until you've made it you may not touch sets already on the table.
- Once you're on the table you can rearrange it freely, as long as every set you leave
  behind is valid and you've played at least one tile from your rack.
- Tiles on the table stay there — you can take back only what you put down this turn.
- No valid move? Draw a tile. When the pool is empty, drawing passes instead; if everyone
  passes in a row the lowest rack wins.
- Going out scores you the sum of everyone else's remaining tiles (jokers count 30);
  they each score that as a negative. Every game is zero-sum.

One deliberate simplification: there's no three-tile penalty for a move you can't finish.
Arrange what you like and press **Undo** — nothing is committed until the server accepts it.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Server + client with hot reload |
| `npm run build` | Build the client and compile the server into `dist/` |
| `npm start` | Run the built server (serves the client too) |
| `npm test` | Rules and engine unit tests |
| `npm run test:e2e` | Plays a whole game against a running server (`ALLOW_DEV_LOGIN=true`) |
| `npm run typecheck` | Typecheck both sides |

## Layout

```
shared/rummikub.ts    rules engine + shared types (used by server and browser)
server/src/
  index.ts            express + socket.io wiring
  auth.ts             Google OAuth, session cookies
  store.ts            Postgres / JSON-file persistence
  game/engine.ts      turn order, dealing, scoring, per-player views
client/src/
  App.tsx             session, routing, socket
  components/         login, lobby, board
  useDrag.ts          pointer-based drag and drop (mouse + touch)
```
