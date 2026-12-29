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

// A text as one line with its keys masked, whole; "" when it is no text
// or says nothing.
function masked(raw: unknown): string {
  if (typeof raw !== "string") return ""
  // a text of any length is looked at up to a bound: the masks run on it.
  // Control characters go, for a terminal would act on them (taken out, not
  // made a space: a key with one inside is masked whole)
  let text = raw
    .slice(0, 20_000)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: those go
    .replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  for (const [pattern, mask] of RULES)
    text = text.replace(pattern, (...m) => mask(...(m as string[])))
  return text
}

/*
 * A failed turn's message as Autocode takes it: undefined when it is no
 * text or says nothing.
 */
export function errorText(raw: unknown): string | undefined {
  const text = masked(raw)
  if (!text) return undefined
  if (text.length <= ERROR_TEXT_MAX) return text
  return `${text.slice(0, ERROR_TEXT_MAX - 1)}…`
}

// How deep a provider's answer is looked into: a gateway's around its
// provider's, around that one's own.
const WORDS_DEPTH = 6
const WORDS_MAX = 200_000
// How many elements of an answer that is a list are looked at.
const WORDS_LIST = 20

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const words = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined

// A text that is no JSON is the provider's word itself; not a page.
const said = (value: unknown): string | undefined => {
  const plain = words(value)
  return plain && !/^[{<[]/.test(plain) ? plain : undefined
}

/*
 * What the provider itself said (1.8.1; the owner, 2026-12-28: "ф", the "a"
 * key in the Russian layout, to "Build a small 1.8.1? Six fixes for things
 * seen live today"): the innermost error message of its answer's body, as
 * OpenCode's error carries it (error.response.body). A gateway puts its
 * provider's answer into metadata.raw, as a text. Seen that day: "Provider
 * returned error" was all that an alert said, and "Exceeded maximum number
 * of images (50) allowed in the request" stood two levels below. undefined:
 * no body, none that is JSON, or one that says nothing.
 * (The review of 1.8.1: an answer that is a list says it in an element, as
 * a streaming API answers `[{"error": {...}}]`; a text that is JSON of a
 * text is that text.)
 */
export function providerWords(body: unknown, depth = 0): string | undefined {
  if (depth > WORDS_DEPTH) return undefined
  let value = body
  if (typeof value === "string") {
    const text = value.trim()
    if (!/^[{["]/.test(text) || text.length > WORDS_MAX) return undefined
    try {
      value = JSON.parse(text)
    } catch {
      return undefined
    }
    if (typeof value === "string")
      return providerWords(value, depth + 1) ?? said(value)
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, WORDS_LIST)) {
      const found = providerWords(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  const all = record(value)
  if (!all) return undefined
  const error = record(all.error)
  const raw = record(error?.metadata)?.raw ?? record(all.metadata)?.raw
  return (
    providerWords(raw, depth + 1) ??
    said(raw) ??
    words(error?.message) ??
    words(all.error) ??
    words(all.message) ??
    words(all.detail)
  )
}

// What OpenCode's message keeps at least when the provider's words are
// long.
const MESSAGE_LEAST = 200

// A text as it is compared: without case, and without the marks at its end
// (from the back: a pattern takes a second on a long row of them).
const bare = (text: string) => {
  let end = text.length
  while (end && /[\s.!?:…]/.test(text[end - 1]!)) end--
  return text.slice(0, end).toLowerCase()
}

/*
 * A failed turn's text from OpenCode's error (1.8.1): its message, then
 * what the provider said, unless one says what the other does. One line,
 * masked, at most ERROR_TEXT_MAX characters. When both do not fit,
 * OpenCode's message gives way first: the cause is in the provider's
 * words (the review of 1.8.1). undefined: nothing to say.
 */
export function failureWords(error: unknown): string | undefined {
  const e = record(error)
  if (!e) return undefined
  const message = masked(e.message)
  const words = masked(providerWords(record(e.response)?.body))
  if (!words || bare(message).includes(bare(words))) return errorText(message)
  if (!message) return errorText(`The provider said: ${words}`)
  // the message is a part of them: they alone
  if (bare(words).includes(bare(message))) return errorText(words)
  const tail = ` The provider said: ${words}`
  const room = Math.max(MESSAGE_LEAST, ERROR_TEXT_MAX - tail.length)
  const whole = `${message}${/[.!?:…]$/.test(message) ? "" : "."}`
  const head =
    whole.length > room ? `${message.slice(0, room - 1).trimEnd()}…` : whole
  return errorText(head + tail)
}
