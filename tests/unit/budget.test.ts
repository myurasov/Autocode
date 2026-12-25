/*
 * A used-up budget (1.6.12; the owner, 2026-12-25: "yes", to "Count a
 * used-up budget as a reason to fall back"): known by the error's text,
 * since OpenCode calls a gateway's refusal a bad request.
 */
import { expect, test } from "bun:test"
import { budgetUsedUp } from "@autocode/server/budget"

test("texts that say a budget, a quota, a credit or a spending limit is used up, as providers and gateways write it", () => {
  for (const text of [
    // a LiteLLM gateway's, as OpenCode 2.4.5 gives it (measured 2026-12-25)
    "Budget has been exceeded! Current cost: 10044.24609742077, Max " +
      "budget: 10000.0",
    // seen 2026-12 through a gateway (as provider.auth)
    "Workspace monthly budget of $1000000.00 exceeded. Contact your org " +
      "admin. $1000089.36 of $1000000.00 used; resets 2027-01-01.",
    "budget_exceeded",
    "litellm.BudgetExceededError: the key's budget is gone",
    "ExceededBudget: User=me over budget. Spend=10.2, Budget=10.0",
    "ExceededTokenBudget: Current spend for token: 3.1; Max Budget for " +
      "Token: 3.0",
    "This key is over its monthly budget",
    "You have exceeded your monthly budget.",
    "The project's budget is exhausted",
    "insufficient_quota",
    "You exceeded your current quota, please check your plan and billing " +
      "details.",
    "Quota exceeded for this project",
    "The monthly quota has been exhausted",
    "Your credit balance is too low to access the Anthropic API. Please " +
      "go to Plans & Billing to upgrade or purchase credits.",
    "You have reached your specified API usage limits. You will regain " +
      "access on 2027-01-01 at 00:00 UTC.",
    "Billing hard limit has been reached",
    "billing_hard_limit_reached",
    "Insufficient credits. Add more using https://example.com/credits",
    "Insufficient Balance",
    "This request requires more credits, or fewer max_tokens. You " +
      "requested up to 256000 tokens, but can only afford 107751.",
    "Spend limit exceeded for this key",
    // the review before 1.6.12: the first two are LiteLLM's too
    "LiteLLM Virtual Key: sk-1, key_alias: me, exceeded budget for " +
      "model=big/one",
    "Exceeded budget for provider big: 10.2 >= 10.0",
    "Your team has either used all available credits or reached its " +
      "monthly spending limit.",
    "Credit limit exceeded",
    "Insufficient account balance",
    "Your monthly token budget has been exceeded",
  ])
    expect(budgetUsedUp(text), text).toBe(true)
})

test("texts that say something else: a thinking or an output budget, a limit of the request, a request that is wrong", () => {
  for (const text of [
    "`max_tokens` must be greater than `thinking.budget_tokens`",
    "thinking.budget_tokens: Input should be greater than or equal to 1024",
    "The thinking budget 0 is invalid. Please choose a value between 512 " +
      "and 24576.",
    "Thinking budget exceeded: at most 24576",
    "reasoning budget exceeded",
    "The requested max_tokens exceeds the remaining token budget",
    "The output budget of this model is exceeded",
    "budget must be a number",
    "Set a budget for this key first",
    "max_tokens: 100000 > 64000, the maximum for this model",
    "The number of tools exceeds the limit of 128",
    "Request exceeds the maximum size. Lower the budget_tokens.",
    "This model's maximum context length is 32768 tokens.",
    "No endpoints found for big/one.",
    "0 endpoints out of 3 available for this request",
    "Unknown model: opus",
    "Unprocessable Entity",
    // the review before 1.6.12: names, and limits of one request
    "Invalid schema for function 'get_budget_exceeded_report': None is " +
      "not of type 'object'",
    "Tool 'insufficient_funds_check' has no input_schema",
    "You exceeded the maximum quota of 100 tools per request",
    "thinkingBudget exceeded the maximum of 24576",
    "This request exceeds the token budget of the model",
    "",
  ])
    expect(budgetUsedUp(text), text).toBe(false)
  for (const none of [undefined, null, 42, {}])
    expect(budgetUsedUp(none)).toBe(false)
})
