/*
 * An option that a command does not know is refused (1.8.1; the owner,
 * 2026-12-29: "a", to "Release Autocode 1.8.1, with one more fix? A batch
 * ran without its ceiling"). Seen live that day: `autocode batch start ...
 * --batch-usd 22` ran with no ceiling and spent $38.17: the option is
 * --usd, and the CLI said nothing of the one that it did not know.
 */
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type CliError, parseArgs } from "../../cli/src/args.ts"
import { checkOptions, wantsHelp } from "../../cli/src/options.ts"

const check = (line: string) => {
  const [command, ...rest] = line.split(" ")
  checkOptions(command!, parseArgs(rest))
}
const refused = (line: string): string => {
  try {
    check(line)
  } catch (err) {
    expect((err as CliError).code, line).toBe(2)
    return (err as Error).message
  }
  return "taken"
}

test("the option seen live is refused, with the right one named", () => {
  expect(refused("batch start J --texts F --batch-usd 22")).toBe(
    "unknown option --batch-usd (autocode batch start): did you mean --usd? " +
      "It takes --texts, --at-once, --usd, --tell; and --json, --url, " +
      "--token, --token-file, --server-id. Nothing was done.",
  )
})

test("a near name is named; a far one is not", () => {
  for (const [line, right] of [
    ["batch start J --texts F --batch_usd 22", "--usd"],
    ["batch start J --texts F --at_once 2", "--at-once"],
    ["batch start J --texts F --atonce 2", "--at-once"],
    ["batch start J --text F", "--texts"],
    ["job set J --usd 5", "--run-usd"],
    ["job set J --max-run 5", "--max-runs"],
    ["send a:b hi --reply m_1", "--reply-to"],
    ["wake set a:b n --tigger x", "--trigger"],
    ["agents --jsn", "--json"],
  ])
    expect(refused(line!), line).toContain(`did you mean ${right}?`)
  expect(refused("batch start J --texts F --ceiling 22")).toStartWith(
    "unknown option --ceiling (autocode batch start). It takes --texts,",
  )
})

test("one dash, a long dash from a copied text, or the option and its value in one word: refused as well", () => {
  const start = (...more: string[]) => {
    try {
      checkOptions("batch", parseArgs(["start", "J", "--texts", "F", ...more]))
    } catch (err) {
      return (err as Error).message
    }
    return "taken"
  }
  for (const [more, given] of [
    [["-usd", "22"], "-usd"],
    [["\u2013usd", "22"], "\u2013usd"],
    [["\u2014usd", "22"], "\u2014usd"],
    [["--usd 22"], "--usd 22"],
    [["-batch-usd=22"], "-batch-usd=22"],
  ] as [string[], string][])
    expect(start(...more), given).toStartWith(
      `unknown option ${given} (autocode batch start): did you mean --usd?`,
    )
  // a file from a pipe, and a value below zero, are none
  expect(refused("batch start J --texts -")).toBe("taken")
  expect(refused("settings set agent.x -5")).toBe("taken")
  // a message's words are its own
  expect(refused("send a:b use -usd here")).toBe("taken")
})

/*
 * The review of this fix: what was still lost without a word.
 */
const said = (command: string, ...argv: string[]): string => {
  try {
    checkOptions(command, parseArgs(argv))
  } catch (err) {
    expect((err as CliError).code, argv.join(" ")).toBe(2)
    return (err as Error).message
  }
  return "taken"
}

test("an option is no other option's value: a cap went into a description", () => {
  const set = ["set", "J", "--host", "h", "--description"]
  expect(said("job", ...set, "--run-usd", "5")).toBe(
    "--description needs a value: --run-usd looks like an option (if it is " +
      "meant as the value: --description=--run-usd). Nothing was done.",
  )
  expect(said("batch", "cancel", "b_1", "--text", "--running")).toStartWith(
    "--text needs a value: --running looks like an option",
  )
  // (also a mistyped one)
  expect(said("batch", "cancel", "b_1", "--text", "--runing")).toStartWith(
    "--text needs a value: --runing",
  )
  // a real one, and texts that only begin with dashes
  expect(said("batch", "cancel", "b_1", "--text=--running")).toBe("taken")
  for (const text of ["--- a title", "-- see below", "--usd was meant", "-5"])
    expect(said("batch", "cancel", "b_1", "--text", text), text).toBe("taken")
})

test("a word too many is refused: it was left out without a word", () => {
  expect(said("stop-all", "kaggle:*")).toBe(
    'autocode stop-all takes no words: "kaggle:*" is too many. Nothing was ' +
      "done.",
  )
  expect(said("stop-all", "help")).toContain('"help" is too many')
  expect(said("batch", "start", "J", "--texts", "F", "usd=22")).toBe(
    'autocode batch start takes one word: "usd=22" is too many. Nothing was ' +
      "done.",
  )
  for (const [command, ...argv] of [
    ["job", "set", "J", "run-usd=5"],
    ["job", "run", "J", "do", "this"],
    ["resume-all", "now"],
    ["pause", "a:b", "a:c"],
    ["settings", "set", "agent.compact_at", "90%", "max", "500000"],
    ["wake", "cancel", "a:b", "one", "two"],
    ["agents", "regster", "a:b", "--session", "s"],
    ["history", "a:b"],
    ["me", "status"],
  ] as [string, ...string[]][])
    expect(said(command, ...argv), argv.join(" ")).toContain("too many")
  // what each takes at the most
  for (const [command, ...argv] of [
    ["agents", "a:*"],
    ["agents", "register", "a:b", "--session", "s"],
    ["agents", "rename", "a:b", "a:c"],
    ["costs", "account", "a:b"],
    ["locks", "release", "gpu:0", "a:b"],
    ["wake", "set", "a:b", "n", "--trigger", "t", "--text", "x"],
    ["settings", "set", "agent.x", "5"],
    ["fire", "me", "n"],
    ["batch", "save", "b_1", "out"],
    ["model", "a:b", "p/m"],
    ["send", "a:b", "as", "many", "words", "as", "it", "takes"],
    ["answer", "ib_1", "yes", "do", "it"],
  ] as [string, ...string[]][])
    expect(said(command, ...argv), argv.join(" ")).toBe("taken")
})

test("a text or a value that begins with a dash: after --, or as it is where it is one", () => {
  expect(parseArgs(["a:b", "--", "--usd", "-h", "--"]).words).toEqual([
    "a:b",
    "--usd",
    "-h",
    "--",
  ])
  expect(said("send", "a:b", "--", "--usd=5 is the cap")).toBe("taken")
  expect(said("wake", "cancel", "a:b", "--", "-x")).toBe("taken")
  expect(said("settings", "set", "agent.x", "-abc")).toBe("taken")
  expect(said("send", "a:b", "--usd=5 is the cap")).toEndWith(
    "A text with an option in it goes in quotes; one that begins with it, " +
      "after -- as well.",
  )
  // an option and its value in one word is no part of a message
  expect(said("send", "a:b", "hi", "--subject Foo")).toStartWith(
    "unknown option --subject Foo (autocode send): did you mean --subject?",
  )
  expect(said("send", "a:b", "--subject was wrong")).toBe("taken")
})

test("--all=false is not --all", () => {
  expect(said("inbox", "close", "--all=false")).toBe("--all takes no value")
})

test("without a value too, and where a command has no option of its own", () => {
  expect(refused("stop-all --dry-run")).toBe(
    "unknown option --dry-run (autocode stop-all). It takes --json, --url, " +
      "--token, --token-file, --server-id. Nothing was done.",
  )
  // a known one without its value: as before
  expect(refused("batch start J --texts")).toBe("--texts needs a value")
  // and one that takes none
  expect(refused("batch cancel b_1 --running=yes")).toBe(
    "--running takes no value",
  )
  expect(refused("info --json=1")).toBe("--json takes no value")
})

test("each part of a command has its own: what another part takes is refused", () => {
  for (const line of [
    "batch list --usd 5",
    "batch show b_1 --texts F",
    "batch cancel b_1 --go-on",
    "job run J --run-usd 5",
    "job runs J --text x",
    "wake cancel a:b n --text x",
    "messages read m_1 --text x",
    "messages --text x",
    "settings --match a:*",
    "costs account a:b --days 3",
    "agents a:* --session s",
    "fallback rm M --always high",
    "plugin uninstall --url U",
    "link remove S --link-url U",
    // the machine's own setup asks no server with a token
    "install --token T",
    "serve --server-id X",
  ])
    expect(refused(line), line).toStartWith("unknown option --")
  // an unknown part: the command itself says what there is
  expect(refused("batch strat J --texts F --usd 5")).toBe("taken")
  expect(refused("batch strat J --batch-usd 5")).toStartWith("unknown option")
  // and an unknown command as well
  expect(refused("bacth start --usd 5")).toBe("taken")
})

test("help is asked for with --help or -h, and never with a message's words", () => {
  const asks = (line: string) => {
    const [command, ...rest] = line.split(" ")
    return wantsHelp(command!, parseArgs(rest))
  }
  for (const line of [
    "stop-all --help",
    "stop-all -h",
    "batch start --help",
    "fire a:b -h",
    "fire --help",
    "send --help",
    "send -h",
    // (with no text yet)
    "send a:b -h",
    "send a:b --help",
    "answer ib_1 -h",
  ])
    expect(asks(line), line).toBe(true)
  for (const line of [
    "stop-all",
    "send a:b see -h",
    "send a:b try --help",
    "agents help",
  ])
    expect(asks(line), line).toBe(false)
})

/*
 * The list of options is written by hand: every one that the CLI's code
 * reads and every one that its help and the reference show is in it.
 */
test("every option in the help and in the reference's tables is taken by its command", () => {
  const root = join(import.meta.dir, "..", "..")
  const help = readFileSync(join(root, "cli/src/main.ts"), "utf8")
  const usage = /const USAGE = `([\s\S]*?)`\n/.exec(help)![1]!
  const lines: string[] = []
  // (a command's lines: two spaces, then those that go on)
  for (const l of usage.split("\n")) {
    if (/^ {2}[a-z]/.test(l)) lines.push(l.trim())
    else if (/^ {5,}\[?-*\[?--|^ {5,}\[/.test(l) && lines.length)
      lines[lines.length - 1] += ` ${l.trim()}`
  }
  const reference = readFileSync(join(root, "reference.md"), "utf8")
  for (const m of reference.matchAll(/^\| `autocode ([^`]+)`/gm))
    lines.push(m[1]!.replaceAll("\\|", "|"))
  let seen = 0
  for (const l of lines) {
    // (what the help says after two spaces is no part of the command)
    const call = l.split(/ {2,}/)[0]!
    const words = call.split(/[ |[\]]+/).filter((x) => /^[a-z-]+$/.test(x))
    const [command, sub] = words.filter((x) => !x.startsWith("-"))
    for (const m of call.matchAll(/--([a-z-]+)/g)) {
      const name = m[1]!
      const args = parseArgs([])
      if (sub) args.words.push(sub)
      args.flags[name] = "x"
      const said = (() => {
        try {
          checkOptions(command!, args)
          return "taken"
        } catch (err) {
          return (err as Error).message
        }
      })()
      expect(said, call).not.toContain("unknown option")
      seen++
    }
  }
  expect(seen).toBeGreaterThan(120)
})

test("every option that the code reads is taken by some command", () => {
  const dir = join(import.meta.dir, "..", "..", "cli", "src")
  const read = new Set<string>()
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const code = readFileSync(join(dir, f), "utf8")
    for (const m of code.matchAll(
      /(?:flags|\bf)(?:\.([a-z]+)\b|\["([a-z-]+)"\])|switches\.has\("([a-z-]+)"\)/g,
    ))
      read.add((m[1] ?? m[2] ?? m[3])!)
  }
  expect(read.size).toBeGreaterThan(40)
  // (a part that there is not takes what any part of its command does)
  const commands =
    "serve install plugin info agents link token settings history costs " +
    "wake fire send messages inbox model fallback batch job"
  const takes = (command: string, sub: string, name: string) => {
    const args = parseArgs([sub])
    args.flags[name] = "x"
    try {
      checkOptions(command, args)
      return true
    } catch (err) {
      return !(err as Error).message.startsWith("unknown option")
    }
  }
  for (const name of read)
    expect(
      commands
        .split(" ")
        .some((c) => ["-", "register"].some((sub) => takes(c, sub, name))) ||
        name === "help",
      name,
    ).toBe(true)
})
