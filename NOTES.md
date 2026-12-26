# Notes — Real Bugs & Fixes

A running log of real bugs hit while building **Krikbuzz Live** and how each was fixed.

---

## 1. Groq model `llama-3.1-8b-instant` shut down
- **Symptom:** Default Groq model name in config was deprecated/shut down on Groq.
- **Fix:** Switched default `GROQ_MODEL` to `openai/gpt-oss-20b` in `server/config.js`, `.env.example`, and `render.yaml`. Because `openai/gpt-oss-20b` is a reasoning model, calls pass `reasoning_effort: "low"` and generous `max_completion_tokens` (`256`–`500`) so reasoning tokens do not exhaust the output budget and return empty `message.content`.

## 2. Render build needed Vite devDependencies
- **Symptom:** On Render with `NODE_ENV=production`, `npm --prefix client install` skips `devDependencies` (including `vite` and `@vitejs/plugin-react`), breaking the client build.
- **Fix:** Updated root `package.json` build script to `npm --prefix client install --include=dev && npm --prefix client run build`.

## 3. Mobile 5-tab bar could clip `"Scorecard"` on narrow phones
- **Symptom:** Equal-width 5-column CSS grid gave each tab ~65px on a 360px phone, leaving little room for `"Scorecard"`.
- **Fix:** Switched `.tabs` in `client/src/index.css` to a flex row (`flex: 1 1 auto`) with `overflow-x: auto` so every tab label sizes to its text cleanly without clipping (and stays scrollable after adding the `Ask` tab).

## 4. AI commentary hallucinated shot details and contradicted ball outcomes
- **Symptom:** Live Groq output produced inaccurate lines such as:
  - `"nudges a single to the boundary"` (invented shot type + `"boundary"` on a single)
  - `"whistles over square leg"` (invented fielding position not present in ball data)
  - A no-ball line claiming `"no runs to be scored"` (contradicts no-ball, which always awards an extra run)
- **Root Cause:** The prompt did not forbid unstored cricket details, and validation only checked placeholders and digits.
- **Fix:**
  1. Tightened the prompt in `server/services/ai.js` to allow **only** the given outcome, `{batter}`, and `{bowler}` — forbidding shot types/directions, fielding positions, delivery pace, free hits, distances, and digits.
  2. Added `FORBIDDEN_DETAIL_PATTERNS` and `contradictsOutcome(line, ball)` in `isValidCachedTemplate()` to reject invented details and contradictions (e.g. `"boundary"` on anything other than 4 or 6; `"no runs"` on any ball where runs/extras were scored).
  3. Added regression tests in `tests/phaseC.test.js` covering all three real bad lines.

## 5. Commentary repeated the same line for singles, fours, and other outcomes
- **Symptom:** Even after caching up to 5 AI lines, some outcomes still repeated the same line.
- **Root Cause:**
  - Deterministic fallback templates in `server/services/cricket.js` only had **1 line per outcome**.
  - When Groq returned fewer than 4 valid lines (after rejecting invalid ones), the cache pool ended up with only 1–2 lines and rotated over them repeatedly.
- **Fix:**
  1. Expanded `TEMPLATE_COMMENTARY_POOLS` in `server/services/cricket.js` to **4 accurate, outcome-only lines** for every outcome (`0`, `1`, `2`, `3`, `4`, `6`, `wide`, `noball` with 0 bat runs, `noball` with bat runs, `bye`, `legbye`, `bowled`, `caught`, `lbw`, `run out`, default wicket) with round-robin rotation.
  2. In `server/services/ai.js`, topped up Groq's valid lines with matching template lines (up to 5 total, deduplicated) so every outcome always rotates through **at least 4 distinct accurate lines** with **zero extra Groq calls**.
  3. Added unit test verifying all 15 outcome variants pass `isValidCachedTemplate` and never repeat back-to-back.

## 6. Automated mobile browser verification unavailable in this environment
- **Symptom:** Attempting to launch the browser check at `390×844` failed with `Could not find DevToolsActivePort for chrome`.
- **Status:** Open / manual verification needed (documented in `README.md` under *Explicitly Untested*).

## 7. Clock skew in `createdAt`-based latency measurement during live load test
- **Symptom:** Running `loadtest/ws-loadtest.js` from Windows against `https://krikbuzz-live-4gbq.onrender.com` reported negative `createdAtToClientMs` (`-101 ms` p50) because the local clock lagged Render's server clock.
- **Fix:** The load test now reports both `fanOutSpreadMs` (clock-skew-free spread from 1st client arrival to 50th client arrival) and `createdAtToClientMs_noteClockSkew` (plus `deliveriesOver1sRawCreatedAt` and `deliveriesOver1sSkewAdjusted`).

## 8. First-ball delay caused by 50 concurrent MongoDB replay queries in `wsHub`
- **Evidence (live Render URL before fix):** Connecting 50 simultaneous WS clients to `wss://krikbuzz-live-4gbq.onrender.com/ws?matchId=demo&since=4877` (replaying 1 ball, `seq=4878`) took:
  - `openMs`: min `1057 ms`, p50 `1180 ms`, p95 `1348 ms`, max `1386 ms`
  - `replayFromOpenMs`: min `230 ms`, p50 `1110 ms`, p95 `1909 ms`, **max `2946 ms`** (spread **`2716 ms`**)
  - `totalMsFromStart`: min `1372 ms`, p50 `2317 ms`, p95 `3289 ms`, **max `4222 ms`**
- **Root Cause:** Every connecting client ran its own `Ball.find({ matchId, seq: { $gt: since } })` query against MongoDB Atlas M0 simultaneously, so 50 clients stampeded Atlas on connect. Some clients remained stuck in `state = 'replaying'` past the 2.5s simulator tick, buffering the first live ball behind their DB query. Also, `wsHub.broadcast` called `JSON.stringify(msg)` once per client instead of once per ball.
- **Fix (`server/services/wsHub.js`, `server/index.js`):**
  1. Added a 500-ball per-match in-memory `recentBalls` ring buffer, pre-warmed on server startup from MongoDB. Clients connecting with a recent `since` skip MongoDB completely (0 DB queries, `< 2 ms`).
  2. Coalesced concurrent DB replay promises keyed by `${matchId}:${since}` for older `since` values, and merged `recentBalls` + `entry.buffer` on flush (deduplicated by `seq > entry.lastSentSeq`) so late joiners sharing an in-flight DB promise never have a gap or duplicate.
  3. Serialized every broadcast message **once** (`JSON.stringify`) before the room loop and cached `encoded` inside `recentBalls`.
  4. Added replay timing log (`[wsHub] replay matchId=... since=... source=memory|db count=... ms=...`).
  5. Deferred memory-path replay flush by `setImmediate` so clients attaching `on('message')` right after `open` don't miss instant replay frames (caught when `tests/api.contract.test.js` ran fast enough to drop balls `2` and `3`).
  6. Added unit test in `tests/wsHub.test.js` verifying 20 clients hitting memory (`0` DB calls) and coalesced DB replay (`1` DB call) with zero gaps and zero duplicates.
