/*
 * The options that each command takes (1.8.1; the owner, 2026-12-29: "a", to
 * "Release Autocode 1.8.1, with one more fix? A batch ran without its
 * ceiling"). One that a command does not know is refused before anything is
 * done. Seen live: `batch start ... --batch-usd 22` ran with no ceiling and
 * spent $38.17, for the option is --usd and nobody said so.
 */
import { CliError, type Parsed, SWITCHES } from "./args.ts"

// What every command takes that asks the server.
const COMMON = ["json", "url", "token", "token-file", "server-id"]
// The machine's own setup asks none with a token.
const SETUP = new Set(["serve", "install", "uninstall", "plugin"])

// By command and its part ("": without one).
const OPTIONS: Record<string, Record<string, string[]>> = {
  serve: {
    "": ["id", "listen", "data", "web-dir", "poll-wait", "offline-after"],
  },
  install: { "": ["id", "listen", "data"] },
  uninstall: { "": [] },
  plugin: {
    install: [
      "url",
      "consumer-token-file",
      "consumer-token",
      "admin-token-file",
      "admin-token",
      "server-id",
      "opencode-config-dir",
      "yes",
    ],
    uninstall: ["opencode-config-dir", "yes"],
  },
  info: { "": [] },
  agents: {
    "": [],
    register: ["session", "description", "force"],
    rm: [],
    rename: [],
  },
  hosts: { "": [], rm: [] },
  links: { "": [] },
  link: { add: ["link-url", "link-token-file"], remove: [] },
  token: { rotate: ["admin", "consumer"] },
  settings: {
    "": ["agent"],
    set: ["agent", "match", "first", "last", "before"],
    unset: ["agent", "match"],
    move: ["first", "last", "before"],
  },
  history: { "": ["agent", "kind", "since", "until", "limit"] },
  costs: { "": ["match", "days"], account: [] },
  me: { "": [] },
  wakes: { "": [] },
  wake: { set: ["trigger", "text", "check", "check-timeout"], cancel: [] },
  fire: { "": ["text"] },
  send: {
    "": [
      "subject",
      "reply-to",
      "report",
      "buffer",
      "answer-by",
      "remind",
      "replaces",
    ],
  },
  messages: { "": ["from", "to"], read: [], close: ["text"] },
  inbox: { "": ["all", "match"], close: ["all", "match"] },
  answer: { "": [] },
  pause: { "": [] },
  resume: { "": [] },
  retry: { "": [] },
  model: { "": ["effort"] },
  fallback: {
    "": [],
    set: ["shift", "effort", "always"],
    rm: [],
    down: [],
    up: [],
    defaults: ["yes"],
  },
  windows: { "": [], clear: [] },
  locks: { "": [], release: [] },
  batch: {
    "": ["job"],
    start: ["texts", "at-once", "usd", "tell"],
    list: ["job"],
    show: [],
    set: ["at-once", "usd", "tell", "go-on"],
    cancel: ["text", "running"],
    save: [],
  },
  job: {
    "": [],
    set: [
      "host",
      "model",
      "prompt",
      "trigger",
      "to",
      "description",
      "variant",
      "agent",
      "timeout",
      "run-usd",
      "max-runs",
      "keep-session",
    ],
    list: [],
    run: ["text"],
    cancel: ["text"],
    runs: [],
    delete: [],
    "delete-session": [],
  },
  "stop-all": { "": [] },
  "resume-all": { "": [] },
}

/*
 * How many words each takes at the most, after its part's name; none where
 * nothing is said. One too many was left out without a word: `batch start J
 * --texts F usd=22`, or `stop-all kaggle:*`, which paused every agent.
 */
const WORDS: Record<string, number> = {
  agents: 1,
  "agents register": 1,
  "agents rm": 1,
  "agents rename": 2,
  "hosts rm": 1,
  "link add": 1,
  "link remove": 1,
  "token rotate": 1,
  "settings set": 2,
  "settings unset": 1,
  "settings move": 1,
  costs: 1,
  "costs account": 1,
  wakes: 1,
  "wake set": 2,
  "wake cancel": 2,
  fire: 2,
  send: Number.POSITIVE_INFINITY,
  answer: Number.POSITIVE_INFINITY,
  "messages read": 1,
  "messages close": 1,
  "inbox close": 1,
  pause: 1,
  resume: 1,
  retry: 1,
  // (it says itself how it is written)
  model: Number.POSITIVE_INFINITY,
  // (these say themselves how they are written)
  "fallback defaults": Number.POSITIVE_INFINITY,
  "fallback set": 2,
  "fallback rm": 1,
  "fallback down": 1,
  "fallback up": 1,
  "windows clear": 1,
  locks: 1,
  "locks release": 2,
  "batch start": 1,
  "batch show": 1,
  "batch set": 1,
  "batch cancel": 1,
  "batch save": 2,
  "job set": 1,
  "job run": 1,
  "job cancel": 1,
  "job runs": 1,
  "job delete": 1,
  "job delete-session": 1,
}

// Whose first word is an agent's ID or a pattern when it is no part.
const FREE = new Set(["agents", "costs", "locks"])
// Whose words are a text that somebody reads.
const TEXTS = new Set(["send", "answer"])
// Switches whose command looks at a value itself.
const LOOKED_AT = new Set(["token --admin", "token --consumer"])
// A rule's place, which the settings command refuses in its own words.
const PLACES = new Set(["first", "last", "before"])

const dashed = (names: string[]) => names.map((n) => `--${n}`).join(", ")

// The part of the command that is meant, and what it takes; null: a part
// that there is not, which the command itself says.
function partOf(command: string, args: Parsed) {
  const parts = OPTIONS[command]!
  const word = args.words[0]
  if (word !== undefined && Object.hasOwn(parts, word))
    return { name: `${command} ${word}`, own: parts[word]!, words: 1 }
  const own = parts[""]
  if (own && (word === undefined || FREE.has(command)))
    return { name: command, own, words: 0 }
  // (a command without parts: its words are its own)
  if (own && Object.keys(parts).length === 1)
    return { name: command, own, words: 0 }
  return {
    name: command,
    own: [...new Set(Object.values(parts).flat())],
    words: null,
  }
}

// How many letters two names differ by.
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          row[j]! + 1,
          next[j - 1]! + 1,
          row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      )
    row = next
  }
  return row[b.length]!
}

// The option that was probably meant: the same but for dashes, a slip of a
// letter or two, or a name that has the other's words (batch-usd, usd).
function near(name: string, taken: string[]): string | undefined {
  const words = (x: string) => x.toLowerCase().split(/[-_]/).filter(Boolean)
  const flat = (x: string) => words(x).join("")
  const slip = (x: string) =>
    distance(flat(x), flat(name)) <= (flat(name).length > 5 ? 2 : 1)
  const within = (a: string[], b: string[]) =>
    a.length > 0 && a.every((w) => b.includes(w))
  return (
    taken.find((x) => flat(x) === flat(name)) ??
    taken.find(slip) ??
    taken.find(
      (x) => within(words(x), words(name)) || within(words(name), words(x)),
    )
  )
}

/*
 * The words that were meant as options: with one dash, with a long one from
 * a copied text, or with the value in the same quotes. Not those after a
 * lone --, nor the value of a setting. Of a message, whose words are its
 * own, only one of the command's options with its value beside other words.
 */
function oddWords(command: string, args: Parsed, own: string[]): string[] {
  const words = args.words.slice(0, args.literal)
  if (TEXTS.has(command))
    return words.length > 2
      ? words.slice(1).filter((w) => own.some((o) => w.startsWith(`--${o} `)))
      : []
  return words.filter(
    (w, i) =>
      /^[-\u2013\u2014]+[a-z]/i.test(w) &&
      !(command === "settings" && words[0] === "set" && i === 2),
  )
}

const COUNTS = ["no words", "one word", "two words"]

/*
 * Refuses what the command does not take. An unknown command is not looked
 * at: main says that there is none.
 */
export function checkOptions(command: string, args: Parsed): void {
  if (!Object.hasOwn(OPTIONS, command)) return
  const { name, own, words } = partOf(command, args)
  const refuse = (why: string): never => {
    throw new CliError(why, 2)
  }
  const most = WORDS[name] ?? 0
  const tooMany = () => {
    const extra = words === null ? undefined : args.words[words + most]
    if (extra !== undefined)
      refuse(
        `autocode ${name} takes ${COUNTS[most]}: "${extra}" is too many. ` +
          "Nothing was done." +
          (name === "settings set"
            ? " A value with spaces goes in quotes."
            : ""),
      )
  }
  // (a mistyped part, `agents regster ID --session S`: that is said first)
  if (FREE.has(command) && words === 0) tooMany()
  const common = SETUP.has(command) ? [] : COMMON
  const taken = [...own, ...common]
  const bare = args.bare ?? []
  const odd = oddWords(command, args, own)
  for (const given of [
    ...Object.keys(args.flags),
    ...args.switches,
    ...bare,
    ...odd,
  ]) {
    const word = odd.includes(given)
    if (!word && taken.includes(given)) continue
    if (command === "settings" && PLACES.has(given)) continue
    const meant = near(
      word ? given.replace(/^[^a-z]+/i, "").split(/[\s=]/)[0]! : given,
      taken,
    )
    refuse(
      `unknown option ${word ? "" : "--"}${given} (autocode ${name})` +
        (meant ? `: did you mean --${meant}? ` : ". ") +
        (own.length
          ? `It takes ${dashed(own)}` +
            (common.length ? `; and ${dashed(common)}` : "")
          : common.length
            ? `It takes ${dashed(common)}`
            : "It takes none") +
        ". Nothing was done." +
        (TEXTS.has(command)
          ? " A text with an option in it goes in quotes; one that begins " +
            "with it, after -- as well."
          : ""),
    )
  }
  // the next option taken for the value: `--description --run-usd 5` set a
  // job with no cap
  for (const flag of args.apart ?? []) {
    const value = args.flags[flag]!
    if (/^--[a-z][\w-]*(=\S*)?$/i.test(value))
      refuse(
        `--${flag} needs a value: ${value} looks like an option (if it is ` +
          `meant as the value: --${flag}=${value}). Nothing was done.`,
      )
  }
  if (bare[0] !== undefined) refuse(`--${bare[0]} needs a value`)
  for (const flag of Object.keys(args.flags))
    if (SWITCHES.has(flag) && !LOOKED_AT.has(`${command} --${flag}`))
      refuse(`--${flag} takes no value`)
  tooMany()
}

/*
 * Whether it asks for help (1.8.1: `stop-all --help` paused every agent).
 * With a text that somebody is to read it does not.
 */
export function wantsHelp(command: string, args: Parsed): boolean {
  const words = args.words.slice(0, args.literal)
  const help = args.switches.has("help")
  if (!TEXTS.has(command)) return help || words.includes("-h")
  return help
    ? args.words.length <= 1
    : args.words.length <= 2 && words.at(-1) === "-h"
}

// A number that was typed ($5 too); one that is none is refused here: JSON
// has no word for it but null, which is "none" for the server.
export function numberOf(flag: string, typed: string): number {
  const text = typed.trim()
  if (!text) throw new CliError(`--${flag} needs a number`, 2)
  const n = Number(text.replace(/^\$/, ""))
  if (!Number.isFinite(n))
    throw new CliError(`--${flag} ${text} is no number`, 2)
  return n
}
