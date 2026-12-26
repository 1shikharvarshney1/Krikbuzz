// Single AI file so the provider (Groq) is easy to swap later.
// Supports:
//  1) Hinglish-aware chat moderation (word-list fallback)
//  2) Non-blocking 1-line ball commentary (cached with {batter}/{bowler} placeholders)
//  3) Ask the Match phrasing (strictly grounded in code-computed facts JSON)

import { config } from '../config.js';
import { buildTemplateCommentary } from './cricket.js';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Simple cooldown after a 429 so we respect Groq free-tier limits cleanly.
let rateLimitUntil = 0;

// Placeholder commentary cache: outcomeKey -> template containing {batter} and {bowler}.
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

export function isValidCachedTemplate(line) {
  if (!line || typeof line !== 'string') return false;
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (trimmed.includes('\n')) return false;
  // Must keep placeholders so a reused line never names the wrong player.
  if (!trimmed.includes('{batter}') || !trimmed.includes('{bowler}')) return false;
  // Reject any digit so a cached line can never invent a number.
  if (/\d/.test(trimmed)) return false;
  return true;
}

/**
 * 2) Non-blocking commentary generator:
 * Uses cached placeholder templates so reused lines never name the wrong player
 * or invent a number. Returns { commentary, source } or null if no upgrade needed.
 */
export async function generateBallCommentary(ball) {
  const key = getCommentaryCacheKey(ball);

  if (commentaryCache.has(key)) {
    return {
      commentary: fillCommentaryPlaceholders(commentaryCache.get(key), ball),
      source: 'cache',
    };
  }

  // Avoid firing duplicate Groq requests for the same outcome pattern concurrently.
  if (inFlightCommentary.has(key)) {
    return { commentary: buildTemplateCommentary(ball), source: 'template' };
  }

  const eventDesc = ball.isWicket
    ? `Wicket (${ball.wicketType})`
    : ball.extraType !== 'none'
      ? `${ball.extraType} extra (${ball.runsOffBat} runs off the bat)`
      : `${ball.runsOffBat} runs off the bat`;

  inFlightCommentary.add(key);
  try {
    const result = await callGroq({
      system: [
        'Write ONE crisp, exciting cricket commentary sentence for this ball outcome.',
        'You MUST use the exact literal placeholders {batter} and {bowler} instead of player names.',
        'Do NOT include any digits or numbers (no speeds, distances, overs, scores, or run counts as digits).',
        'Do NOT add quotes or extra lines.',
      ].join(' '),
      user: `Outcome: ${eventDesc}`,
      maxCompletionTokens: 300,
      timeoutMs: 5000,
    });

    if (result.ok) {
      const cleaned = result.content.replace(/^["']|["']$/g, '').trim();
      if (isValidCachedTemplate(cleaned)) {
        commentaryCache.set(key, cleaned);
        return {
          commentary: fillCommentaryPlaceholders(cleaned, ball),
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
