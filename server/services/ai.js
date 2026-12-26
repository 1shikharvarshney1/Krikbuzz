// Single AI file so the provider (Groq) is easy to swap later.
// Supports:
//  1) Hinglish-aware chat moderation (word-list fallback)
//  2) Non-blocking 1-line ball commentary (cached with {batter}/{bowler} placeholders)
//  3) Ask the Match phrasing (strictly grounded in code-computed facts JSON)

import { config } from '../config.js';
import { buildTemplateCommentary, getTemplatePoolForBall } from './cricket.js';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Simple cooldown after a 429 so we respect Groq free-tier limits cleanly.
let rateLimitUntil = 0;

// Placeholder commentary cache: outcomeKey -> { lines: string[], lastIndex: number }.
// Up to 5 valid lines per outcome; rotated round-robin so the same line never repeats back-to-back.
const MAX_CACHE_PER_OUTCOME = 5;
const commentaryCache = new Map();
const inFlightCommentary = new Set();

const BANNED_PATTERNS = [
  /\bidiot\b/i,
  /\bmoron\b/i,
  /\bstupid\b/i,
  /\bfuck\w*/i,
  /\bshit\w*/i,
  /\bbitch\w*/i,
  /\basshole\b/i,
  /\bbastard\b/i,
  /\bkill yourself\b/i,
  // Common Hinglish abuse patterns (keeps normal cricket banter like "yaar", "bhai", "kya shot").
  /\bchutiya\w*/i,
  /\bmadarchod\w*/i,
  /\bbhenchod\w*/i,
  /\bbc\b/i,
  /\bmc\b/i,
  /\bharami\w*/i,
  /\bkamina\w*/i,
  /\bkutta\b/i,
  /\bgandu\w*/i,
  /\blodu\w*/i,
  /\bbhosd\w*/i,
];

export function checkWordListModeration(text) {
  const normalized = String(text || '').toLowerCase();
  for (const pattern of BANNED_PATTERNS) {
    if (pattern.test(normalized)) {
      return {
        allowed: false,
        reason: 'Abusive or hateful language is not allowed.',
        source: 'wordlist',
      };
    }
  }
  return { allowed: true, reason: '', source: 'wordlist' };
}

async function callGroq({ system, user, maxCompletionTokens = 300, timeoutMs = 5500 }) {
  if (!config.groqApiKey) return { ok: false, reason: 'no_key' };
  if (Date.now() < rateLimitUntil) return { ok: false, reason: 'rate_limited_cooldown' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.groqApiKey}`,
      },
      body: JSON.stringify({
        model: config.groqModel,
        // openai/gpt-oss-20b is a reasoning model: use low effort + generous token budget
        // so reasoning tokens never starve message.content into an empty reply.
        reasoning_effort: 'low',
        max_completion_tokens: maxCompletionTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: controller.signal,
    });

    if (res.status === 429) {
      rateLimitUntil = Date.now() + 60_000;
      return { ok: false, reason: 'rate_limited' };
    }
    if (!res.ok) {
      return { ok: false, reason: `http_${res.status}` };
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      return { ok: false, reason: 'empty_reply' };
    }
    return { ok: true, content };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1) Chat moderation: word-list first (fast + free), then Groq for subtle/Hinglish abuse.
 * Falls back cleanly to word-list if Groq times out, fails, or hits rate limit.
 */
export async function moderateChatMessage(text) {
  const local = checkWordListModeration(text);
  if (!local.allowed) return local;

  const result = await callGroq({
    system: [
      'You are a chat moderator for a live Indian cricket match app.',
      'Block slurs, insults, threats, harassment, sexually explicit remarks, and Hinglish/Hindi abuse (even with creative spelling).',
      'Allow normal enthusiastic cricket banter in English or Hinglish (e.g. "kya shot yaar", "bhai bowling mast hai", "dropped catch oh no", "umpire wake up").',
      'Reply ONLY with JSON: {"allow":true} or {"allow":false,"reason":"short polite reason"}',
    ].join(' '),
    user: String(text || '').slice(0, 300),
    maxCompletionTokens: 256,
    timeoutMs: 4500,
  });

  if (!result.ok) {
    return { allowed: true, reason: '', source: `wordlist_fallback:${result.reason}` };
  }

  try {
    const jsonMatch = result.content.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : result.content);
    if (parsed.allow === false) {
      return {
        allowed: false,
        reason: String(parsed.reason || 'Message blocked by moderation.').slice(0, 140),
        source: 'groq',
      };
    }
    return { allowed: true, reason: '', source: 'groq' };
  } catch {
    return { allowed: true, reason: '', source: 'wordlist_fallback:bad_json' };
  }
}

export function getCommentaryCacheKey(ball) {
  if (ball.isWicket) return `wicket:${ball.wicketType || 'out'}`;
  if (ball.extraType && ball.extraType !== 'none') {
    return `extra:${ball.extraType}:${ball.runsOffBat || 0}`;
  }
  return `runs:${ball.runsOffBat || 0}`;
}

export function fillCommentaryPlaceholders(template, ball) {
  return template.replaceAll('{batter}', ball.batter).replaceAll('{bowler}', ball.bowler);
}

// Reject invented details we never store in ball data:
// shot types/directions, fielding positions, delivery pace/type, free hits, distances, etc.
const FORBIDDEN_DETAIL_PATTERNS = [
  // Fielding positions
  /\bsquare leg\b/i,
  /\bfine leg\b/i,
  /\bshort leg\b/i,
  /\bleg slip\b/i,
  /\bslip\b/i,
  /\bgully\b/i,
  /\bpoint\b/i,
  /\bcovers?\b/i,
  /\bmid[\s-]?off\b/i,
  /\bmid[\s-]?on\b/i,
  /\bmid[\s-]?wicket\b/i,
  /\blong[\s-]?off\b/i,
  /\blong[\s-]?on\b/i,
  /\bthird man\b/i,
  /\bcow corner\b/i,
  /\bdeep\b/i,
  /\bsilly\b/i,
  /\bfielder\b/i,
  /\bkeeper\b/i,
  /\bwicket[\s-]?keeper\b/i,
  // Shot types and directions
  /\bnudg\w*/i,
  /\bdriv\w*/i,
  /\bpull\w*/i,
  /\bhook\w*/i,
  /\bsweep\w*/i,
  /\bcut(s|ting)?\b/i,
  /\bflick\w*/i,
  /\bglanc\w*/i,
  /\bloft\w*/i,
  /\bslog\w*/i,
  /\bpunch\w*/i,
  /\bslash\w*/i,
  /\bwhistl\w*/i,
  /\bedg(e|es|ed|ing)\b/i,
  /\bclip\w*/i,
  /\bsmack\w*/i,
  /\bdefend\w*/i,
  /\boff[\s-]?side\b/i,
  /\bleg[\s-]?side\b/i,
  /\bon[\s-]?side\b/i,
  /\bstraight down\b/i,
  /\bdown the ground\b/i,
  /\bthrough the gap\b/i,
  /\bover the top\b/i,
  /\binfield\b/i,
  // Pace, delivery traits, invented rules/measurements
  /\bfree hit\b/i,
  /\byorker\b/i,
  /\bbouncer\b/i,
  /\bdoosra\b/i,
  /\bgoogly\b/i,
  /\binswinger\b/i,
  /\boutswinger\b/i,
  /\bslower\b/i,
  /\bpace\b/i,
  /\bswing\w*/i,
  /\bseam\w*/i,
  /\bspin\w*/i,
  /\bturn(s|ed|ing)?\b/i,
  /\bkm\/h\b/i,
  /\bmph\b/i,
  /\bmet(er|re)s?\b/i,
  /\byards?\b/i,
  /\bpads?\b/i,
  /\bstumps?\b/i,
];

function contradictsOutcome(line, ball) {
  const text = line.toLowerCase();
  const isWicket = Boolean(ball.isWicket);
  const extraType = ball.extraType || 'none';
  const runsOffBat = ball.runsOffBat || 0;
  const totalRuns =
    ball.totalRuns !== undefined ? ball.totalRuns : runsOffBat + (ball.extras || 0);

  // "boundary", "rope(s)", "fence" only valid on 4 or 6 off the bat (not singles, wides, dots, wickets).
  const isBoundary = !isWicket && (runsOffBat === 4 || runsOffBat === 6);
  if (!isBoundary && /\b(boundary|boundaries|rope|ropes|fence)\b/.test(text)) {
    return true;
  }

  // "six" / "maximum" / "stands" only valid on a 6.
  if (runsOffBat !== 6 && /\b(six|maximum|stands|crowd)\b/.test(text)) {
    return true;
  }

  // "four" only valid on a 4.
  if (runsOffBat !== 4 && /\bfour\b/.test(text)) {
    return true;
  }

  // "single" only valid on 1 run off the bat with no extras.
  if (!(extraType === 'none' && runsOffBat === 1) && /\bsingle\b/.test(text)) {
    return true;
  }

  // "double" / "two runs" only valid on 2 runs off the bat with no extras.
  if (!(extraType === 'none' && runsOffBat === 2) && /\b(double|couple|two runs)\b/.test(text)) {
    return true;
  }

  // "triple" / "three runs" only valid on 3 runs off the bat with no extras.
  if (!(extraType === 'none' && runsOffBat === 3) && /\b(triple|three runs)\b/.test(text)) {
    return true;
  }

  // "dot" / "no run(s)" / "scoreless" / "nothing scored" strictly forbidden when ANY run is scored
  // (including wides, no-balls, byes, legbyes!).
  const isTrueDot = !isWicket && extraType === 'none' && totalRuns === 0;
  if (
    !isTrueDot &&
    /\b(dot ball|dot|no run|no runs|scoreless|nothing scored|zero runs|unscored|without scoring)\b/.test(
      text
    )
  ) {
    return true;
  }

  // Wicket words only valid on an actual wicket.
  if (
    !isWicket &&
    /\b(wicket|out|dismissed|departs|gone|breakthrough|walks back|strikes)\b/.test(text)
  ) {
    return true;
  }

  // Extra type words must match the actual extra.
  if (extraType !== 'wide' && /\bwide\b/.test(text)) return true;
  if (extraType !== 'noball' && /\bno[\s-]?ball\b/.test(text)) return true;
  if (extraType !== 'legbye' && /\bleg[\s-]?bye\b/.test(text)) return true;
  if (extraType !== 'bye' && /\bbye\b/.test(text) && !/\bleg[\s-]?bye\b/.test(text)) return true;

  return false;
}

export function isValidCachedTemplate(line, ball = null) {
  if (!line || typeof line !== 'string') return false;
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (trimmed.includes('\n')) return false;
  // Must keep placeholders so a reused line never names the wrong player.
  if (!trimmed.includes('{batter}') || !trimmed.includes('{bowler}')) return false;
  // Reject any digit so a cached line can never invent a number.
  if (/\d/.test(trimmed)) return false;
  // Reject invented shot types, directions, fielding positions, pace, free hits, etc.
  if (FORBIDDEN_DETAIL_PATTERNS.some((re) => re.test(trimmed))) return false;
  // Reject lines that contradict the actual ball outcome.
  if (ball && contradictsOutcome(trimmed, ball)) return false;
  return true;
}

function pickRotatedLine(pool, ball) {
  if (!pool || pool.lines.length === 0) return null;
  const nextIndex =
    pool.lines.length === 1 ? 0 : (pool.lastIndex + 1) % pool.lines.length;
  pool.lastIndex = nextIndex;
  return fillCommentaryPlaceholders(pool.lines[nextIndex], ball);
}

function parseCommentaryArray(content) {
  const jsonMatch = content.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]);
      if (Array.isArray(arr)) {
        return arr.map((item) => String(item || '').replace(/^["']|["']$/g, '').trim());
      }
    } catch {
      // Fall through to single-line handling.
    }
  }
  return [content.replace(/^["']|["']$/g, '').trim()];
}

/**
 * 2) Non-blocking commentary generator:
 * Fetches up to 5 strict, outcome-only placeholder templates in ONE Groq call per outcome
 * to respect rate limits. Validates every line against invented details and contradictions,
 * rotates round-robin so the same line is never used twice in a row, and falls back cleanly
 * to buildTemplateCommentary when lines are rejected or Groq fails.
 */
export async function generateBallCommentary(ball) {
  const key = getCommentaryCacheKey(ball);
  const existingPool = commentaryCache.get(key);

  if (existingPool && existingPool.lines.length > 0) {
    return {
      commentary: pickRotatedLine(existingPool, ball),
      source: 'cache',
    };
  }

  // Avoid firing duplicate Groq requests for the same outcome pattern concurrently.
  if (inFlightCommentary.has(key)) {
    return { commentary: buildTemplateCommentary(ball), source: 'template' };
  }

  const extraRuns = ball.extras || 0;
  const batRuns = ball.runsOffBat || 0;
  const eventDesc = ball.isWicket
    ? `Wicket (${ball.wicketType}), zero runs scored`
    : ball.extraType === 'noball'
      ? `No-ball extra (one extra run awarded, plus ${batRuns} run(s) off the bat; total ${batRuns + extraRuns} run(s) scored)`
      : ball.extraType === 'wide'
        ? `Wide extra (${extraRuns} extra run awarded; total ${extraRuns} run(s) scored)`
        : ball.extraType !== 'none'
          ? `${ball.extraType} extra (${extraRuns} run(s) scored)`
          : batRuns === 0
            ? `Dot ball (zero runs scored)`
            : `${batRuns} run(s) off the bat`;

  inFlightCommentary.add(key);
  try {
    const result = await callGroq({
      system: [
        'Write 5 short, varied cricket commentary sentences for ONLY the given outcome.',
        'Use ONLY the outcome and the exact literal placeholders {batter} and {bowler}.',
        'STRICT RULES: Do NOT invent any shot type, shot direction, fielding position, delivery pace, free hit, distance, score, over, or other detail.',
        'Do NOT include any digits or numbers.',
        'Do NOT contradict the outcome (e.g., never mention "boundary" unless 4 or 6; never say "no runs" on a wide, no-ball, bye, legbye, or scoring ball).',
        'Reply ONLY with a JSON array of 5 strings.',
      ].join(' '),
      user: `Outcome: ${eventDesc}`,
      maxCompletionTokens: 500,
      timeoutMs: 5500,
    });

    if (result.ok) {
      const candidates = parseCommentaryArray(result.content);
      const uniqueValid = [];
      const seen = new Set();

      for (const candidate of candidates) {
        if (uniqueValid.length >= MAX_CACHE_PER_OUTCOME) break;
        if (!isValidCachedTemplate(candidate, ball)) continue;
        const norm = candidate.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        uniqueValid.push(candidate);
      }

      if (uniqueValid.length > 0) {
        // Top up with accurate outcome-only templates if Groq returned fewer than 4 valid lines,
        // so every outcome ALWAYS rotates through >= 4 distinct lines with zero extra Groq calls.
        const fallbackPool = getTemplatePoolForBall(ball);
        for (const tpl of fallbackPool) {
          if (uniqueValid.length >= MAX_CACHE_PER_OUTCOME) break;
          if (seen.has(tpl.toLowerCase())) continue;
          seen.add(tpl.toLowerCase());
          uniqueValid.push(tpl);
        }

        const pool = { lines: uniqueValid, lastIndex: -1 };
        commentaryCache.set(key, pool);
        return {
          commentary: pickRotatedLine(pool, ball),
          source: 'groq',
        };
      }
    }

    return null;
  } finally {
    inFlightCommentary.delete(key);
  }
}

export function extractNumbers(text) {
  return String(text || '').match(/\d+(?:\.\d+)?/g) || [];
}

/**
 * Verifies every number spoken by the AI actually appears in the facts JSON
 * (or the user's own question). Prevents hallucinated numbers.
 */
export function hasOnlyKnownNumbers(answer, factsJson, question = '') {
  const allowed = new Set([...extractNumbers(factsJson), ...extractNumbers(question)]);
  const allowedValues = new Set([...allowed].map((n) => Number(n)));

  const used = extractNumbers(answer);
  for (const numStr of used) {
    if (!allowed.has(numStr) && !allowedValues.has(Number(numStr))) {
      return false;
    }
  }
  return true;
}

/**
 * 3) Ask the Match phrasing:
 * Receives exact facts computed in code and only asks Groq to phrase them cleanly.
 * Falls back to deterministicAnswer on timeout, failure, 429, empty reply, or invented number.
 */
export async function phraseMatchAnswer({ question, facts, deterministicAnswer }) {
  const factsJson = JSON.stringify(facts);

  const result = await callGroq({
    system: [
      'You are Krikbuzz Live match assistant.',
      'Answer the user question in 1-2 short sentences using ONLY the exact FACTS JSON provided.',
      'NEVER invent, guess, estimate, or calculate any new number.',
      'Every number you write must come directly from FACTS.',
      'If FACTS does not contain the answer or the question asks for a prediction, reply exactly: "I cannot answer that from the stored match data."',
    ].join(' '),
    user: `QUESTION: ${question}\nFACTS: ${factsJson}`,
    maxCompletionTokens: 500,
    timeoutMs: 6000,
  });

  if (!result.ok) {
    return { answer: deterministicAnswer, source: `fallback:${result.reason}` };
  }

  const reply = result.content.trim();
  if (!hasOnlyKnownNumbers(reply, factsJson, question)) {
    return { answer: deterministicAnswer, source: 'fallback:invented_number' };
  }

  return { answer: reply, source: 'groq' };
}

export function resetAiCachesForTest() {
  commentaryCache.clear();
  inFlightCommentary.clear();
  rateLimitUntil = 0;
}
