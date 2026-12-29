/*
 * A small argument parser: positional words, --flag value, --flag=value and
 * boolean switches.
 */

export const SWITCHES = new Set([
  "json",
  "force",
  "help",
  "all",
  "keep-session",
  // token rotate --admin | --consumer
  "admin",
  "consumer",
  // send owner TEXT --report
  "report",
  // send ... --buffer, --remind (1.7.0)
  "buffer",
  "remind",
  // batch cancel --running, batch set --go-on (1.8.0)
  "running",
  "go-on",
  // fallback defaults --yes, plugin install --yes
  "yes",
  // settings set and move: a rule's place (1.6.13)
  "first",
  "last",
])

export class CliError extends Error {
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message)
  }
}

export interface Parsed {
  words: string[]
  flags: Record<string, string>
  switches: Set<string>
  // options at the end that are no switch and have no value (1.8.1: whether
  // the command knows them is said first)
  bare?: string[]
  // options whose value was the next word, not after an equals sign
  apart?: string[]
  // where the words after a lone -- begin: those are no options
  literal?: number
}

export function parseArgs(argv: string[]): Parsed {
  const words: string[] = []
  const flags: Record<string, string> = {}
  const switches = new Set<string>()
  const bare: string[] = []
  const apart: string[] = []
  let literal: number | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ""
    if (arg === "--") {
      literal = words.length
      words.push(...argv.slice(i + 1))
      break
    }
    // (an option's name has no space: a text in quotes may begin with one)
    if (!arg.startsWith("--") || /^[^=]*\s/.test(arg)) {
      words.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    const name = arg.slice(2, eq > 0 ? eq : undefined)
    if (eq > 0) flags[name] = arg.slice(eq + 1)
    else if (SWITCHES.has(name)) switches.add(name)
    else {
      const value = argv[i + 1]
      if (value === undefined) {
        bare.push(name)
        break
      }
      flags[name] = value
      apart.push(name)
      i++
    }
  }
  return {
    words,
    flags,
    switches,
    ...(bare.length ? { bare } : {}),
    ...(apart.length ? { apart } : {}),
    ...(literal === undefined ? {} : { literal }),
  }
}
