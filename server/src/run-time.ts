/*
 * What a job's run is told of its time limit (spec: "And how long it has";
 * 1.6.14; the owner, 2026-12-27: "yes", to "Should job runs also be told how
 * much time they have left?"). Its first prompt names the hour of its end;
 * into its running turn it is told when half and three quarters of its time
 * are over; the last call comes in time to finish with what it has, and
 * starts a turn when the run is at rest.
 */
import { formatDuration, localTime } from "@autocode/shared"

// A run's time limit when its job names none.
export const DEFAULT_TIMEOUT = 3_600_000

// How a line of its last reply begins with which a run without Autocode's
// tools says that it failed (1.8.3).
export const RUN_FAILED = "RUN FAILED:"

export const RUN_TIME = "time left"
// how far a run was told (runs.time_told)
export const TIME_HALF = 1
export const TIME_LATE = 2
export const TIME_LAST = 3

/*
 * The last call: a tenth of the limit before its end, LAST_MOST_MS at most;
 * earlier for a run with slow steps (`lead`, what it needs to finish), a
 * quarter of the limit at most.
 */
const LAST_SHARE = 0.1
const LAST_MOST_MS = 30 * 60_000
const LAST_SLOW_SHARE = 0.25

export function timeLevel(limit: number, age: number, lead = 0): number {
  const last = Math.min(
    limit * LAST_SLOW_SHARE,
    Math.max(Math.min(limit * LAST_SHARE, LAST_MOST_MS), lead),
  )
  if (limit - age <= last) return TIME_LAST
  if (age >= limit * 0.75) return TIME_LATE
  return age >= limit * 0.5 ? TIME_HALF : 0
}

// The hour of a run's end, with its day when that is another than today's.
export function stopHour(at: number, now: number, tz: string): string {
  const hour = localTime(at, tz)
  const day = localTime(now, tz).slice(0, 10)
  return hour.startsWith(day) ? hour.slice(11) : hour
}

/*
 * The note's facts, and what to do then. The hour, not how long that is,
 * for it may be read many minutes after it was written. `knew`: the limit it
 * was told before, when that is another.
 */
export function timeFacts(
  level: number,
  limit: number,
  hour: string,
  knew?: number,
): string {
  const of = formatDuration(limit)
  if (knew !== undefined)
    return (
      `The time limit of this run is ${of} now (it was ` +
      `${formatDuration(knew)}): it is stopped at ${hour}.`
    )
  if (level === TIME_LAST)
    return `This run is stopped at ${hour} (its time limit is ${of}).`
  return level === TIME_LATE
    ? `Three quarters of this run's time limit of ${of} are over: it is ` +
        `stopped at ${hour}.`
    : `Half of this run's time limit of ${of} is over: it is stopped at ` +
        `${hour}.`
}

// (`bare`: it has no `finish`, and its last reply is its result: 1.8.3)
export function timeAdvice(level: number, bare = false): string {
  if (level === TIME_LAST)
    return (
      "Start nothing new: " +
      (bare
        ? "end your turn now with your whole result as your last reply"
        : "call autocode_me action=finish now with your whole result") +
      ", also what you had already given, and say in it what is " +
      "missing. A run that is stopped counts as failed."
    )
  return level === TIME_LATE
    ? "Go on with what matters most, and " +
        (bare
          ? "end your turn with your result as your last reply "
          : "call autocode_me action=finish with your result ") +
        "before that: it is stopped whatever it does then, " +
        "and counts as failed."
    : RUN_PLAN
}

// What a run is told that has enough left of both its limits.
export const RUN_PLAN = "Go on with your work, and plan the rest with that."

/*
 * How long a run's steps take: the middle one of its last STEPS_KEPT, so
 * that one long wait in a command makes no slow run. None is known before
 * STEPS_LEAST of them. In memory: after a restart of the server they are
 * learned anew.
 */
const STEPS_KEPT = 5
const STEPS_LEAST = 3

export class Pace {
  private readonly runs = new Map<
    string,
    { at: number | null; steps: number[] }
  >()

  private of(run: string) {
    const known = this.runs.get(run)
    if (known) return known
    const fresh = { at: null as number | null, steps: [] as number[] }
    this.runs.set(run, fresh)
    return fresh
  }

  // A turn of the run started: its first step begins (what it waited for
  // since its last turn was no step).
  started(run: string, now: number) {
    this.of(run).at = now
  }

  // A step of its own ended, and the next one begins.
  step(run: string, now: number) {
    const pace = this.of(run)
    if (pace.at !== null) pace.steps.push(now - pace.at)
    if (pace.steps.length > STEPS_KEPT) pace.steps.shift()
    pace.at = now
  }

  usual(run: string): number {
    const steps = this.runs.get(run)?.steps ?? []
    if (steps.length < STEPS_LEAST) return 0
    return [...steps].sort((a, b) => a - b)[(steps.length - 1) >> 1]!
  }

  // The runs that work: the others are forgotten.
  keep(runs: Set<string>) {
    for (const run of this.runs.keys())
      if (!runs.has(run)) this.runs.delete(run)
  }
}
