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

- **Fan account:** Sign up from the UI or `POST /api/auth/signup` (always creates `role: "fan"`, even if `"role": "admin"` is sent).
- **Admin account:** Seeded automatically on server startup from `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` (never committed to git).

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

All AI code lives in a single file ([server/services/ai.js](file:///c:/Users/shikh/OneDrive/Desktop/AccioJobs/server/services/ai.js)) using Groq's OpenAI-compatible Chat Completions endpoint with `GROQ_MODEL` (default `openai/gpt-oss-20b`), `reasoning_effort: "low"`, and fallbacks on timeout/error/`429`/empty output:

1. **Chat Moderation:** Fast local English/Hinglish word list first, then Groq for subtle/creative Hinglish abuse while allowing normal cricket banter. Falls back to the word list if Groq fails.
2. **Ball Commentary:** Template-first broadcast (never delays the ball). Async single JSON-array Groq call per outcome pattern (max 5 lines), strictly validated for `{batter}`/`{bowler}` placeholders, zero digits, zero invented details, and zero outcome contradictions. Topped up with accurate outcome-only templates (at least 4 distinct lines per outcome, rotated round-robin, never repeating back-to-back). Sent as `type: "commentary"` with the ball's `seq`.
3. **Ask the Match:** All stats computed in code (`server/services/stats.js`). Predictions and unstored fields are refused before calling Groq. Groq only phrases the exact `FACTS` JSON; `hasOnlyKnownNumbers()` rejects any hallucinated number and falls back to the deterministic answer.

---

## Real Load Test Results (Live Render URL)

Executed via `node loadtest/ws-loadtest.js https://krikbuzz-live-4gbq.onrender.com`.

### Latest Run — After Final Redeploy (`2026-12-26T06:38:10.932Z`)

```json
{
  "target": "https://krikbuzz-live-4gbq.onrender.com",
  "timestamp": "2026-12-26T06:38:10.932Z",
  "clientsRequested": 50,
  "clientsConnected": 50,
  "wsErrors": 0,
  "durationSeconds": 25,
  "startSeq": 3903,
  "endSeq": 3914,
  "ballsObserved": 11,
  "seqRange": "3904..3914",
  "totalExpectedDeliveries": 550,
  "totalMissedBalls": 0,
  "totalDuplicates": 0,
  "totalOutOfOrder": 0,
  "gapsInObservedSeqs": [],
  "fanOutSpreadMs": {
    "p50": 27,
    "p95": 2437,
    "max": 2437
  },
  "createdAtToClientMs_noteClockSkew": {
    "p50": -143,
    "p95": 1578,
    "max": 3065
  }
}
```

- **50/50** clients connected cleanly with **0 errors**.
- **550/550** expected ball deliveries received: **0 missed**, **0 duplicates**, **0 out of order**, **0 gaps**.
- **Fan-out spread** (1st → 50th client receiving the same ball, clock-skew-free): **p50 `27 ms`**, **p95 `2437 ms`**, **max `2437 ms`** (at least one tail spike occurred over the public network / Render free tier).
- **Caveat on `createdAtToClientMs`:** p50 is negative (`-143 ms`) because the local test machine's clock lags Render's server clock; use `fanOutSpreadMs` for clock-skew-free fan-out timing.

### Previous Run (`2026-12-26T06:31:50.253Z`)

```json
{
  "target": "https://krikbuzz-live-4gbq.onrender.com",
  "timestamp": "2026-12-26T06:31:50.253Z",
  "clientsRequested": 50,
  "clientsConnected": 50,
  "wsErrors": 0,
  "durationSeconds": 25,
  "startSeq": 3751,
  "endSeq": 3762,
  "ballsObserved": 10,
  "seqRange": "3752..3761",
  "totalExpectedDeliveries": 500,
  "totalMissedBalls": 0,
  "totalDuplicates": 0,
  "totalOutOfOrder": 0,
  "gapsInObservedSeqs": [],
  "fanOutSpreadMs": {
    "p50": 4,
    "p95": 90,
    "max": 90
  },
  "createdAtToClientMs_noteClockSkew": {
    "p50": -101,
    "p95": -51,
    "max": -47
  }
}
```

- **50/50** clients connected, **500/500** deliveries received (**0 missed**, **0 duplicates**, **0 out of order**), fan-out spread **p50 `4 ms`**, **p95 `90 ms`**, **max `90 ms`**.
- Note: `seq 3762` was bowled right during the closing `GET /api/matches` snapshot after the 25-second listen window ended.
