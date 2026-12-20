/*
 * The text of a failed turn's error (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6", of "The error's text sent with its type"): OpenCode's
 * message as the plugin sends it with the type and as the server keeps it.
 * One line, what looks like a key masked, at most ERROR_TEXT_MAX characters.
 * The plugin and the server both run it: a report may come from a plugin
 * that is not ours. The masks are best effort: a key that a provider or a
 * gateway echoes must not reach an alert.
 */

export const ERROR_TEXT_MAX = 500

const MASK = "[masked]"

// What a key is made of, where one is looked for by its place.
const VALUE = "[^\\s\"',;&<>()\\[\\]{}]+"

// A value that is a key rather than a word of the sentence: it has a
// digit, or it is long.
const keyLike = (value: string) => /\d/.test(value) || value.length >= 16

// Names whose value is a key: one that ends with one of these (sig: a
// signed URL's).
const NAMES = "[A-Za-z0-9_-]*(?:key|token|secret|password|passwd|signature|sig)"
// What stands between a name and its value: = or :, also as a URL writes =.
const IS = "(?:[:=]|%3[Dd])"

// A word of a sentence rather than a credential ("Bearer token expired").
const plain = (value: string) => value.length < 8 || /^[A-Za-z]+$/.test(value)

// Base64 rather than a word: a digit, +, / or =, or a capital inside it.
const encoded = (value: string) =>
  /[\d+/=]/.test(value) || /[a-z][A-Z]/.test(value)

/*
 * A long run of what keys are made of is one when it has letters and
 * digits and is dense: a name made of words ("claude-opus-5-5-...") has
 * more of - and _ than one in sixteen characters.
 */
const dense = (run: string) =>
  /[A-Za-z]/.test(run) &&
  /\d/.test(run) &&
  (run.match(/[_-]/g)?.length ?? 0) <= run.length / 16

type Rule = [RegExp, (...m: string[]) => string]

const RULES: Rule[] = [
  // a URL's user and password (the review before 1.6.0: a gateway's
  // text may echo the address it was asked at)
  [
    /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:]+:[^\s/@]+@/gi,
    (_all, scheme) => `${scheme}${MASK}@`,
  ],
  // an Authorization header's credential, after its scheme too: Bearer,
  // Basic, or any other word (Token, ApiKey)
  [
    new RegExp(
      `\\b(authorization["']?\\s*[:=]\\s*["']?)` +
        `([A-Za-z][A-Za-z0-9_-]*\\s+)?(${VALUE})`,
      "gi",
    ),
    (all, lead, scheme, value) => {
      if (!scheme) return keyLike(value) ? `${lead}${MASK}` : all
      // no scheme at all: the credential, then a word of the sentence
      if (keyLike(scheme.trim())) return `${lead}${MASK} ${value}`
      return /^basic\s/i.test(scheme) || !plain(value)
        ? `${lead}${scheme}${MASK}`
        : all
    },
  ],
  // what follows Bearer, unless it is a plain word
  [
    new RegExp(`\\b(Bearer\\s+)(${VALUE})`, "gi"),
    (all, lead, value) => (plain(value) ? all : `${lead}${MASK}`),
  ],
  // what follows Basic, when it is base64 and no word
  [
    /\b(Basic\s+)([A-Za-z0-9+/]{8,}={0,2})(?![A-Za-z0-9+/=])/g,
    (all, lead, value) => (encoded(value) ? `${lead}${MASK}` : all),
  ],
  // a cookie's value
  [
    new RegExp(`\\b((?:set-)?cookie["']?\\s*:\\s*[^=\\s;]+=)(${VALUE})`, "gi"),
    (_all, lead) => `${lead}${MASK}`,
  ],
  // a name that holds a key, then = or :, then its value
  [
    new RegExp(
      `(?<![A-Za-z0-9_-])(${NAMES}["']?\\s*${IS}\\s*["']?)(${VALUE})`,
      "gi",
    ),
    (all, lead, value) => (keyLike(value) ? `${lead}${MASK}` : all),
  ],
  // words with a known key's start
  [
    new RegExp(
      "\\b(?:" +
        "(?:sk|pk|rk|nvapi)-[A-Za-z0-9_-]{8,}|" +
        "gh[pous]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|" +
        "xox[a-z]-[A-Za-z0-9-]{8,}|" +
        "AIza[A-Za-z0-9_-]{16,}|" +
        "(?:hf|fw)_[A-Za-z0-9]{16,}|" +
        "ac[acls]_[A-Za-z0-9_-]{8,}" +
        ")",
      "g",
    ),
    () => MASK,
  ],
  // a JSON Web Token
  [
    /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+)?/g,
    () => MASK,
  ],
  // long runs: 40 of what keys are made of, 32 hex digits
  [/[A-Za-z0-9_+=-]{40,}/g, (run) => (dense(run) ? MASK : run)],
  [/[0-9a-fA-F]{32,}/g, (run) => (dense(run) ? MASK : run)],
]

/*
 * A failed turn's message as Autocode takes it: undefined when it is no
 * text or says nothing.
 */
export function errorText(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  // a text of any length is looked at up to a bound: the masks run on it
  let text = raw.slice(0, 20_000).replace(/\s+/g, " ").trim()
  if (!text) return undefined
  for (const [pattern, mask] of RULES)
    text = text.replace(pattern, (...m) => mask(...(m as string[])))
  if (text.length <= ERROR_TEXT_MAX) return text
  return `${text.slice(0, ERROR_TEXT_MAX - 1)}…`
}
