import { inAgentShell } from "./connect.ts"

// Whether somebody can answer here: a terminal that also shows the question,
// and no agent's shell.
export function canAsk(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !inAgentShell())
}

// A yes or a no, typed at the terminal.
export async function asks(question: string): Promise<boolean> {
  process.stdout.write(question)
  for await (const line of console) return /^y(es)?$/i.test(line.trim())
  return false
}
