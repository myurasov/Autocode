/*
 * A used-up budget (1.6.12; the owner, 2026-12-25: "yes", to "Count a
 * used-up budget as a reason to fall back"). A gateway that has a budget
 * for a key, and some providers for an account, answer HTTP 400 or 422
 * once it is used up. OpenCode gives that the type
 * provider.invalid-request, as it does to a request that is wrong in any
 * other way (measured with 2.4.5): only the error's text tells them apart.
 */

// Up to this many characters between two words of one sentence; an amount
// ("$1000000.00") does not end it.
const WITHIN = "(?:[^.!?]|[.]\\d){0,80}?"

/*
 * How providers and gateways say it. A LiteLLM gateway: "Budget has been
 * exceeded! Current cost: 10044.24, Max budget: 10000.0". OpenRouter, seen
 * 2026-12: "Workspace monthly budget of $1000000.00 exceeded."
 */
const USED_UP = [
  // budget_exceeded, "budget exceeded" (not a tool's name that has it)
  /\bbudget[\s_-]*exceeded\b/i,
  // BudgetExceededError, ExceededBudget, ExceededTokenBudget (a token is a
  // key there); "over budget"
  /\bBudgetExceeded|\bExceeded(?:Token)?Budget\b|\bover budget\b/,
  // LiteLLM again: "exceeded budget for model=...", "Exceeded budget for
  // provider ..."
  /\bexceeded budget for\b/i,
  new RegExp(
    `\\b(?:budget|quota)\\b${WITHIN}\\b(?:exceeded|exhausted|used up)\\b`,
    "i",
  ),
  // "exceeded your monthly budget", "over its budget", "exceeded your
  // current quota"
  /\b(?:exceed(?:s|ed)?|over)\W+(?:your|its|the|this)\W+(?:\w+\W+){0,3}?(?:budget|quota)\b/i,
  /\binsufficient[\s_-]*(?:account )?(?:quota|credits?|balance|funds)\b/i,
  /\brequires more credits\b/i,
  /\bused all (?:\w+ ){0,3}credits\b/i,
  /\bcredit balance is too low\b/i,
  // "You have reached your specified API usage limits", "reached its
  // monthly spending limit", "Spend limit exceeded", "Billing hard limit
  // has been reached"
  /\breached (?:your|its|the) (?:\w+ ){0,3}(?:usage|spend(?:ing)?|credit|billing) limits?\b/i,
  /\b(?:spend(?:ing)?|billing|credit)[\s_](?:hard[\s_])?limit[\s_](?:has been )?(?:exceeded|reached)\b/i,
]

// Budgets of one request, not of money: a model's thinking or output. A
// token budget is one, unless it is a period's or a key's.
const OF_A_REQUEST =
  /\b(?:thinking|reasoning|output|context)[\s_.-]*budget|\bbudget[\s_]tokens|\bper request\b|(?<!\b(?:daily|weekly|monthly|yearly|key|user|team|project|account)\s)\btoken[\s_-]+budget/i

// Whether a failed turn's text says that a budget is used up.
export function budgetUsedUp(text: unknown): boolean {
  return (
    typeof text === "string" &&
    !OF_A_REQUEST.test(text) &&
    USED_UP.some((pattern) => pattern.test(text))
  )
}
