# Krikbuzz Live

Real-time cricket match centre with WebSocket live ball streaming, zero-gap replay, over predictions, leaderboard, moderated fan chat, and grounded Groq AI features.

- **Live URL:** https://krikbuzz-live-4gbq.onrender.com
- **Stack:** React (Vite), Node.js + Express, MongoDB Atlas (Mongoose), `ws` (no Socket.IO), JWT + `bcryptjs`, Groq (`openai/gpt-oss-20b`)
- **Single Server:** One Node process serves the REST API, WebSocket (`/ws`), and built React app (`client/dist`).

---

## Exact API Contract

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{"status":"ok"}` |
| `POST /api/auth/signup` `{email,password,name}` | Public | Always creates `role: "fan"`, returns `{token,user}` |
| `POST /api/auth/login` `{email,password}` | Public | Returns `{token,user}` |
| `GET /api/matches` | Public | Returns active matches including `"demo"` (`20` overs/innings) |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` after `seq` (supports optional `&loop=&innings=` for initial UI load) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams live balls (`"type":"ball"`, monotonic integer `"seq"`) |
| `POST /api/matches/:id/predictions` `{innings,over,bucket}` | Bearer JWT | 1-indexed `over`; `bucket` is `"0-5"`, `"6-10"`, or `"11+"`; locks once over starts; unique per fan/over/loop |
| `GET /api/matches/:id/leaderboard` | Public | Live points ranking (`10` exact, `3` adjacent, `0` otherwise) |
| `POST /api/matches/:id/chat` `{text}` | Bearer JWT | Rate limit `5` msgs / `10s` (`429`); moderation blocks abuse (`422`) before saving/broadcasting |
| `POST /api/matches/:id/ask` `{question}` | Bearer JWT | Returns `{"answer":"..."}` from code-computed facts; refuses predictions and unstored data |
| `POST /api/matches/:id/simulate` | Admin JWT | Bowls one delivery immediately (`401` unauth, `403` fan) |

Helper endpoints used by the UI:
- `GET /api/matches/:id/predictions` (Bearer JWT) — active predictable over + user's recent picks
- `GET /api/matches/:id/chat` (Public) — latest 50 stored chat messages

---

## Local Setup

1. **Install dependencies:**
   ```bash
   npm install
   npm --prefix client install
   ```
2. **Create `.env`** from `.env.example`:
   ```bash
   cp .env.example .env
   ```
   Fill in `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GROQ_API_KEY`, and `GROQ_MODEL=openai/gpt-oss-20b`.
3. **Build & run (single server):**
   ```bash
   npm run build
   npm start
   ```
   Open `http://localhost:5000`.
4. **Optional dev mode (separate hot-reload terminals):**
   - Terminal 1: `npm run dev`
   - Terminal 2: `npm --prefix client run dev` (proxies `/api` and `/ws` to port `5000`)
5. **Run tests:**
   ```bash
   npm test
   ```
6. **Run 50-client WebSocket load test:**
   ```bash
   npm run loadtest
   # or against another URL:
   node loadtest/ws-loadtest.js http://localhost:5000
   ```

---

## Test Logins

- **Fan:** `fan@krikbuzz.test` / `demoFan`
- **Admin:** `admin@krikbuzz.local` / `nahibataunga`

*(New signups via the UI or `POST /api/auth/signup` always receive `role: "fan"`, even if `"role": "admin"` is sent. Admin is seeded on server startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`.)*

---

## Keeping `"demo"` Running Until 31 January on Free Hosting

Render's free web service spins down after ~15 minutes without inbound HTTP traffic. To keep the live link responsive in incognito without your computer:

1. Deploy using `render.yaml` on Render (Free Web Service) connected to MongoDB Atlas **M0** (Free cluster, IP allow-list `0.0.0.0/0`).
2. Set all `sync: false` secrets in the Render dashboard (`MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GROQ_API_KEY`).
3. Create a free uptime monitor (e.g., [UptimeRobot](https://uptimerobot.com/) or [cron-job.org](https://cron-job.org/)) that sends a `GET` request to:
   `https://krikbuzz-live-4gbq.onrender.com/api/health`
   every **5 minutes**.
4. Even if Render restarts the container, `Match.lastSeq` lives in MongoDB, so `seq` **never resets** and the `"demo"` match resumes immediately.

---

## Feature Status

| Feature | Status | Notes |
| --- | --- | --- |
| JWT + bcrypt auth & fan/admin roles | Done & tested | Signup always forces `fan`; admin seeded from `.env` |
| Always-live 20-over `"demo"` simulator | Done & tested | Clamped `<= 3000ms` (default `2500ms`), no pause on innings breaks or loop restarts |
| Scoreboard, strike rotation, scorecard | Done & tested | Legal-ball overs, extras rules, full batting/bowling tables |
| WS streaming & zero-gap/zero-dupe replay | Done & tested | Live-tested with 50 concurrent WS clients (`0` missed) |
| New visitor fast load | Done | Loads current innings' balls only, connects WS from latest `seq` |
| Simulate Network Drop button | Built | Counts recovered missed balls on reconnect (manual browser check pending) |
| Over predictions & live leaderboard | Done & tested | Locks even after a wide/no-ball starts an over; unique index includes `loop` |
| Realtime chat + 429 rate limit + 422 moderation | Done & tested | Word-list + Groq Hinglish moderation before save/broadcast |
| Non-blocking AI commentary (4+ rotating lines/outcome) | Done & tested | Placeholders only, strict outcome validator, template-first + `type: "commentary"` update |
| Ask the Match (stats in code, AI phrasing) | Done & tested | Refuses predictions & unstored fields; blocks invented numbers |
| 24-hour TTL index on `balls` | Done & tested | Schema verified (`expireAfterSeconds: 86400`); `lastSeq` preserved |
| Mobile-first UI + a11y basics | Built | Responsive CSS, `role="tablist"`, `aria-live`, keyboard Escape modal (**not** yet checked in live Chrome DevTools mobile viewport from this session — see *Untested*) |

### Explicitly Untested in This Environment
- **Automated live Chrome mobile check (`390×844`):** The browser automation tool could not connect because Chrome remote debugging (`DevToolsActivePort`) was not enabled on this machine. Please verify in Chrome DevTools Device Toolbar (`390×844`) manually.
- **Live Groq API replies inside `npm test`:** Automated tests mock `fetch` or run with `GROQ_API_KEY` empty to verify fallbacks deterministically; live Groq behavior depends on your API key/quota at runtime.
- **24-hour TTL deletion wait:** The MongoDB TTL index definition (`expireAfterSeconds: 86400`) is verified in `tests/api.contract.test.js`, rather than waiting 24 real hours.

---

## AI Usage Log

### Runtime AI (in the app)

All AI code lives in a single file (`server/services/ai.js`) using Groq's OpenAI-compatible Chat Completions endpoint with `GROQ_MODEL` (default `openai/gpt-oss-20b`), `reasoning_effort: "low"`, and fallbacks on timeout/error/`429`/empty output:

1. **Chat Moderation:** Fast local English/Hinglish word list first, then Groq for subtle/creative Hinglish abuse while allowing normal cricket banter. Falls back to the word list if Groq fails.
2. **Ball Commentary:** Template-first broadcast (never delays the ball). Async single JSON-array Groq call per outcome pattern (max 5 lines), strictly validated for `{batter}`/`{bowler}` placeholders, zero digits, zero invented details, and zero outcome contradictions. Topped up with accurate outcome-only templates (at least 4 distinct lines per outcome, rotated round-robin, never repeating back-to-back). Sent as `type: "commentary"` with the ball's `seq`.
3. **Ask the Match:** All stats computed in code (`server/services/stats.js`). Predictions and unstored fields are refused before calling Groq. Groq only phrases the exact `FACTS` JSON; `hasOnlyKnownNumbers()` rejects any hallucinated number and falls back to the deterministic answer.

### How AI Was Used to Build This Project

- **What AI generated:**
  - Server architecture, Express routes, Mongoose models (`User`, `Match`, `Ball`, `Prediction`, `ChatMessage`), JWT + bcryptjs auth middleware, rate limiter, pure cricket rules/scorecard engine, simulator, WebSocket replay hub (`ws`), prediction scoring, deterministic Ask the Match stats/guards, and single-file Groq AI integration (`server/services/ai.js`).
  - React (Vite) mobile-first frontend (`client/src/*`), including scoreboard, ball feed, scorecard tables, predictions, leaderboard, chat, Ask the Match, auth modal, and WS reconnect/network-drop hook.
  - Automated unit/contract tests (`tests/*.test.js`), 50-client WS load test (`loadtest/ws-loadtest.js`), Render config (`render.yaml`), and docs (`README.md`, `ARCHITECTURE.md`, `NOTES.md`).
- **What was actually checked in this repo/session:**
  - `npm test`: `16/16` passing tests using `mongodb-memory-server` and mocked `fetch` (covering auth roles, `simulate` permissions, `balls` replay, WS replay-before-live, TTL & unique indexes, strike rotation/scorecard, prediction lock after a wide, chat `422`/`429`, 4 Ask questions, commentary validator for the 3 real bad lines, and 4+ rotating template lines across all 15 outcomes).
  - `npm --prefix client run build`: production Vite build succeeded.
  - Live WebSocket load tests (`loadtest/ws-loadtest.js`) against `https://krikbuzz-live-4gbq.onrender.com`: two 25s runs and three 60s runs (all real outputs recorded below).
  - Items **not** verified here are listed explicitly under *Explicitly Untested in This Environment*.
- **Real bugs caught and fixed (see `NOTES.md` for full details):**
  1. Deprecated Groq model `llama-3.1-8b-instant` replaced with `openai/gpt-oss-20b` (`reasoning_effort: "low"` + higher `max_completion_tokens`).
  2. Render production build needed `npm --prefix client install --include=dev` so Vite devDependencies install.
  3. Mobile tab bar changed from equal-width 5-column grid to scrollable flex row so `"Scorecard"` doesn't clip.
  4. Live AI commentary hallucinated/contradicted outcomes (`"nudges a single to the boundary"`, `"whistles over square leg"`, no-ball `"no runs to be scored"`) — fixed with stricter prompt + `FORBIDDEN_DETAIL_PATTERNS` + `contradictsOutcome()`.
  5. Repeated commentary lines when Groq returned fewer than 4 valid lines — fixed with 4+ rotating outcome-only template lines per outcome topped up into each pool with zero extra Groq calls.
  6. Automated `390×844` Chrome check blocked because `DevToolsActivePort` was unavailable on this machine (still open).
  7. Clock skew between local test machine and Render made `createdAtToClientMs` negative — added `fanOutSpreadMs` and skew-adjusted over-1s counts.

---

## Real Load Test Results (Live Render URL)

Executed via `node loadtest/ws-loadtest.js https://krikbuzz-live-4gbq.onrender.com`.

### 60-Second Investigation — 3 Consecutive Runs (No Server Code Changed)

| Run | Timestamp (UTC) | Balls | Deliveries | Missed / Dup / OOO | Spread p50 / p95 / max | Spread > 1s | Raw `createdAt` > 1s | Skew-adj > 1s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `2026-12-26T07:01:04.247Z` | 24 (`4441..4464`) | 1200 | `0 / 0 / 0` | `32 / 215 / 310 ms` | `0` (`0` balls) | `0` | `0` |
| 2 | `2026-12-26T07:02:13.312Z` | 25 (`4468..4492`) | 1250 | `0 / 0 / 0` | `35 / 307 / 522 ms` | `0` (`0` balls) | `2` | `5` |
| 3 | `2026-12-26T07:03:38.670Z` | 25 (`4502..4526`) | 1250 | `0 / 0 / 0` | `27 / 40 / 1352 ms` | `4` (`1` ball) | `4` | `4` |

**Totals across 3 runs:** `74` balls, `3,700 / 3,700` deliveries (`0` missed, `0` duplicates, `0` out-of-order, `0` gaps), `50/50` clients connected with `0` errors in every run.

**Evidence observed:**
- Run 1 crossed an innings break (`startSeq: 4440`, `20.0 ov`) with **`0` deliveries > 1 s** and max spread **`310 ms`**.
- Run 2 had tight fan-out spread (max **`522 ms`**, `0` deliveries > 1 s from first client), yet `createdAtToClientMs` reached **`1059 ms`** (`2` raw / `5` skew-adjusted > 1 s). In `server/services/simulator.js`, `Ball.create()` stamps `createdAt` before the MongoDB Atlas write round-trip completes, so an Atlas write pause inflates `createdAtToClientMs` even when WS fan-out itself is fast.
- Run 3 had one spike over 1 s spread on the **very first ball (`seq 4502`, over `9.4`, normal delivery — no wicket, no extra, not end of over)** right after opening 50 simultaneous WSS connections: `p50LagMs = 507 ms`, `p95LagMs = 1328 ms`, `maxLagMs = 1352 ms`, with 4 clients (`#2, #5, #31, #28`) clustered at `1325–1352 ms`. Every remaining ball (`4503..4526`) had tight spread (`p50 = 27 ms`, `p95 = 40 ms`).
- No client ID was repeatedly slow across runs (`repeatSlowClients` had count `1` each).
- Code observation (not yet changed): `server/services/wsHub.js` calls `JSON.stringify(msg)` once per client for `type: "ball"` instead of once per broadcast, which is minor CPU at 50 clients (not the cause of a 1.3s stepped delay).

### Earlier 25-Second Runs

- `2026-12-26T06:38:10.932Z` (after redeploy): `50/50` connected, `11` balls (`3904..3914`), `550/550` deliveries (`0` missed, `0` dup, `0` OOO), spread **p50 `27 ms` / p95 `2437 ms` / max `2437 ms`**, `createdAtToClientMs` **p50 `-143 ms` / p95 `1578 ms` / max `3065 ms`**.
- `2026-12-26T06:31:50.253Z`: `50/50` connected, `10` balls (`3752..3761`; `3762` bowled during closing snapshot), `500/500` deliveries (`0` missed, `0` dup, `0` OOO), spread **p50 `4 ms` / p95 `90 ms` / max `90 ms`**, `createdAtToClientMs` **p50 `-101 ms` / p95 `-51 ms` / max `-47 ms`**.

*Caveat:* All `createdAtToClientMs` values show clock skew (negative minimums `-135 ms` to `-143 ms`) because the local test machine's clock lags Render's server clock.
