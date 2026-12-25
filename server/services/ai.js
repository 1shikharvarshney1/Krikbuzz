// Single AI file so the provider (Groq) is easy to swap later.
// Phase (b) provides the word-list moderation fallback.
// Phase (c) will add Groq calls for moderation, commentary (with placeholder cache), and ask.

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
      return { allowed: false, reason: 'Abusive or hateful language is not allowed.', source: 'wordlist' };
    }
  }
  return { allowed: true, reason: '', source: 'wordlist' };
}

export async function moderateChatMessage(text) {
  return checkWordListModeration(text);
}
