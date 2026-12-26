# Notes — Real Bugs & Fixes

A running log of real bugs hit while building **Krikbuzz Live** and how each was fixed.

---

## 1. Groq model `llama-3.1-8b-instant` shut down
- **Symptom:** Default Groq model name in config was deprecated/shut down on Groq.
- **Fix:** Switched default `GROQ_MODEL` to `openai/gpt-oss-20b` in `server/config.js`, `.env.example`, and `render.yaml`. Since `openai/gpt-oss-20b` is a reasoning model, calls now pass `reasoning_effort: "low"` and generous `max_completion_tokens` (`256`–`500`) so reasoning tokens do not exhaust the output budget and return empty `message.content`.

## 2. Mobile 5-tab bar could clip `"Scorecard"` on narrow phones
- **Symptom:** Equal-width 5-column CSS grid gave each tab ~65px on a 360px phone, leaving little room for `"Scorecard"`.
- **Fix:** Switched `.tabs` in `client/src/index.css` to a flex row (`flex: 1 1 auto`) with `overflow-x: auto` so every tab label sizes to its text cleanly without clipping (and stays scrollable as more tabs like `Ask` were added).

## 3. AI commentary hallucinated shot details and contradicted ball outcomes
- **Symptom:** Live Groq output produced inaccurate lines such as:
  - `"nudges a single to the boundary"` (invented shot type + `"boundary"` on a single)
  - `"whistles over square leg"` (invented fielding position not present in ball data)
  - A no-ball line claiming `"no runs to be scored"` (contradicts no-ball, which always awards an extra run)
- **Root Cause:** The prompt did not forbid unstored cricket details, validation only checked placeholders and digits, and only 1 line was cached per outcome (causing repetitive commentary).
- **Fix:**
  1. Tightened the prompt in `server/services/ai.js` to allow **only** the given outcome, `{batter}`, and `{bowler}` — forbidding shot types/directions, fielding positions, delivery pace, free hits, distances, and digits.
  2. Added `FORBIDDEN_DETAIL_PATTERNS` and `contradictsOutcome(line, ball)` in `isValidCachedTemplate()` to reject invented details and contradictions (e.g. `"boundary"` on anything other than 4 or 6; `"no runs"` on any ball where runs/extras were scored). Rejected lines are never cached and fall back to deterministic templates.
  3. Upgraded `commentaryCache` to hold up to **5 valid lines per outcome**, fetched in a single JSON-array Groq call per outcome pattern (saving free-tier rate limits), rotating round-robin so the same line is never used twice in a row.
  4. Updated fallback templates in `server/services/cricket.js` to remove invented phrasing (`"drives"`, `"launches"`, `"pads"`).
  5. Added regression tests in `tests/phaseC.test.js` covering all three reported bad lines and the 5-line rotation cap.
