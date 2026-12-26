# Architecture — Krikbuzz Live

## System Diagram

```mermaid
flowchart LR
    Client["React (Vite) Mobile-First UI"]
    LoadTest["50-Client WS Load Test"]

    subgraph Server["Single Node.js + Express Server (Render)"]
        API["REST API (/api/*)"]
        WSHub["ws Hub (/ws?matchId&since)"]
        Auth["JWT + bcryptjs + Role Guard"]
        Rate["Rate Limiter (5 msgs / 10s)"]
        Sim["Demo Simulator (<= 3s/ball, per-match lock)"]
        Cricket["Pure Cricket Engine (strike, overs, scorecard)"]
        Pred["Predictions & Leaderboard Service"]
        Stats["Deterministic Stats & Refusal Guard"]
        AI["Single-file Groq AI (server/services/ai.js)"]
    end

    Mongo["MongoDB Atlas M0 (Mongoose)"]
    Groq["Groq API (openai/gpt-oss-20b)"]

    Client -- "HTTPS /api/*" --> API
    Client -- "WSS /ws" --> WSHub
    LoadTest -- "WSS /ws (x50)" --> WSHub

    API --> Auth
    API --> Rate
    API --> Pred
    API --> Stats
    Stats --> AI
    API -- "chat moderation" --> AI
    Sim --> Cricket
    Sim -- "ball immediately" --> WSHub
    Sim -- "async commentary" --> AI
    AI -- "type: commentary" --> WSHub
    Sim -- "over end" --> Pred
    Pred -- "prediction_scored" --> WSHub

    API --> Mongo
    Sim --> Mongo
    Pred --> Mongo
    WSHub -- "replay missed balls" --> Mongo
    AI -- "reasoning_effort: low" --> Groq
```

---

## Data Model (MongoDB Atlas / Mongoose)

1. **`users`**
   - Fields: `email` (unique), `name`, `passwordHash`, `role` (`"fan" | "admin"`), `createdAt`.
   - Signup always enforces `role: "fan"`. One admin is seeded from `.env`.
2. **`matches`** (`_id: "demo"`)
   - Fields: `title`, `teamA`, `teamB`, `playersA[11]`, `playersB[11]`, `oversPerInnings` (`20`), `loop`, `lastSeq`, `innings` (`1 | 2`), `battingTeam`, `bowlingTeam`, `target`, `striker`, `nonStriker`, `bowler`, `nextBatterIndex`, `bowlerIndex`, `runs`, `wickets`, `legalBalls`, `inningsComplete`, `matchComplete`, `result`.
   - `lastSeq` is incremented atomically with `$inc` on every ball and **never resets**, surviving loop restarts, server redeploys, and 24-hour ball TTL expiration.
3. **`balls`**
   - Fields: `matchId`, `seq`, `loop`, `innings`, `over` (1-indexed), `ballInOver` (`1..6`), `batter`, `nonStriker`, `bowler`, `runsOffBat`, `extraType`, `extras`, `totalRuns`, `isLegal`, `isWicket`, `wicketType`, `dismissedPlayer`, `commentary`, `score`, `inningsComplete`, `matchComplete`, `createdAt`.
   - Indexes:
     - Unique: `{ matchId: 1, seq: 1 }`
     - Lookup: `{ matchId: 1, loop: 1, innings: 1, over: 1 }`
     - **TTL:** `{ createdAt: 1 }, expireAfterSeconds: 86400` (24 hours)
4. **`predictions`**
   - Fields: `matchId`, `loop`, `innings`, `over` (1-indexed), `userId`, `userName`, `bucket` (`"0-5" | "6-10" | "11+"`), `status` (`"pending" | "scored"`), `points` (`0 | 3 | 10`), `actualRuns`, `actualBucket`, `createdAt`.
   - Unique index: `{ matchId: 1, loop: 1, innings: 1, over: 1, userId: 1 }` (one pick per fan per over per loop).
5. **`chatmessages`**
   - Fields: `matchId`, `userId`, `userName`, `text` (max 300), `createdAt`.
   - Index: `{ matchId: 1, createdAt: -1 }`.

---

## Key Design Decisions & Trade-offs

### 1. 24-Hour TTL on `balls`
- **Why:** Keeps storage strictly bounded inside MongoDB Atlas M0's free 512 MB limit even while `"demo"` runs forever (at 1 ball every 2.5s = ~34,560 balls/day).
- **Trade-off:** Clients disconnected for more than 24 hours cannot replay balls older than 24 hours, and historical loops expire automatically. `Match.lastSeq` is stored separately on the `Match` document so sequence numbers stay strictly monotonic forever.

### 2. Zero-Gap, Zero-Duplicate WebSocket Replay & Broadcast
- `wsHub` pre-serializes every broadcast message **once** (`JSON.stringify`) before sending to the room, and maintains a **500-ball per-match in-memory ring buffer (`recentBalls`)** storing `{ seq, msg, encoded }` (pre-warmed from MongoDB on server startup in `server/index.js`).
- **Fast path (recent `since`):** If `since >= recent[0].seq`, missed balls are served straight from `recentBalls` with **0 MongoDB Atlas queries** (preventing a replay stampede when many clients connect at once). Flush is deferred by `setImmediate` so clients attaching `on('message')` right after `open` don't miss instant frames; any live balls arriving during that turn are buffered and merged strictly by `seq > entry.lastSentSeq` before flipping `state` to `'live'`.
- **Cold path (older `since`):** Concurrent DB replay queries for the same `(matchId, since)` key are **coalesced** onto one in-flight promise (`inFlightReplays`). When it resolves, `wsHub` merges `missedBalls` (from MongoDB) + `recentBalls` (covers late joiners sharing a promise started before a live ball arrived) + `entry.buffer`, deduplicates via `seq > entry.lastSentSeq`, sorts ascending, and flips `entry.state` to `'live'` synchronously (no `await` between flush and flip).
- Each replay logs `[wsHub] replay matchId=... since=... source=memory|db count=... ms=...`.
- New UI visitors load only the **current innings' balls** over HTTP (`?since=0&loop=&innings=`) and connect the WebSocket from `latestSeq` (not `0`), avoiding needless replay overhead.

### 3. Single-File Grounded AI with Deterministic Fallbacks
- All Groq calls live in `server/services/ai.js` so swapping providers only changes one file.
- Commentary is template-first (instant broadcast), then updated asynchronously as `type: "commentary"` using the ball's `seq`. Cached templates require `{batter}`/`{bowler}` placeholders, forbid invented cricket details and digits, and are topped up with outcome-only templates (4+ lines/outcome) rotated round-robin.
- Ask the Match computes exact JSON stats in code (`server/services/stats.js`), refuses predictions/unstored fields before calling Groq, and checks every number in Groq's reply via `hasOnlyKnownNumbers()`.

---

## What Breaks First at 100,000 Fans

In roughly the order they would fail on the current single-server free-tier setup:

1. **Single Node process WebSocket fan-out, RAM, and OS file descriptors**
   - 100,000 concurrent sockets exceed one small Render instance's memory (~512 MB on free tier), CPU event-loop time (100,000 `ws.send` calls per ball every 2.5s = 40,000 frames/sec), and default `ulimit -n`.
   - *Fix:* Horizontally scale stateless WS gateway nodes behind a load balancer + Redis Pub/Sub (or NATS/Kafka) fan-out bus.
2. **MongoDB Atlas M0 connection & IOPS limits**
   - 100,000 fans reconnecting after a hiccup would hammer `Ball.find({ seq: { $gt: since } })`, `GET /api/matches`, and leaderboard aggregations all at once.
   - *Fix:* Cache recent balls & match state in Redis (hot replay buffer), precompute/cache the leaderboard on over end, and upgrade DB / add read replicas.
3. **In-memory state not shared across multiple instances**
   - `rateLimit.js` (per-user chat limit), `commentaryCache`, `wsHub`'s `recentBalls` / `inFlightReplays`, and `simulator.js` promise locks live in process memory. Running 2+ server replicas would duplicate the simulator, double-rate-limit inconsistently, and maintain divergent replay caches.
   - *Fix:* Move simulator to a single dedicated worker process, move rate limiting to Redis (`INCR` + `EXPIRE`), and store shared hot-replay/commentary caches in Redis.
4. **Groq free-tier rate limits (RPM/TPM)**
   - Live chat at 100,000 fans would instantly saturate Groq moderation limits and trigger 60s cooldowns (falling back to word list).
   - *Fix:* Dedicated moderation service/batching, paid LLM tier or self-hosted small classifier, and pre-baked commentary pools.
5. **Client reconnect thundering herd**
   - A brief outage causes 100,000 clients to reconnect simultaneously.
   - *Fix:* Add random jitter to client exponential backoff + CDN caching for `GET /api/matches` and static React assets.
