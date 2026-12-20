/*
 * The providers on which a session has none of Autocode's tools (1.6.0;
 * the owner, 2026-12-19: "implement 2,3,6", of "warn when a row's
 * substitute is on a provider where Autocode's tools are absent, as on
 * Cursor"). Found 2026-12-18 on his question whether Autocode is present
 * there: in 195 steps on that provider's models all 6,390 tool calls were
 * the provider's own, and a live probe listed no autocode_ tool and no
 * OpenCode tool. The provider runs the model with its own tools; its
 * plugin passes on only the tools of plugins named in OpenCode's config,
 * and without the session they are called from. An agent there still
 * gets Autocode's prompts (they are typed into its session), and cannot
 * act on them.
 */

export const TOOLLESS_PROVIDERS: readonly string[] = ["cursor"]

// A model's provider: the first part of its ID as OpenCode writes it.
const providerOf = (model: string) => model.slice(0, model.indexOf("/"))

// Whether a model (provider/model) is on such a provider.
export function toolless(model: unknown): boolean {
  return (
    typeof model === "string" &&
    model.indexOf("/") > 0 &&
    TOOLLESS_PROVIDERS.includes(providerOf(model))
  )
}

// What the owner is told of a substitute on such a provider.
export function toollessWarning(model: string): string {
  return (
    `${model} is on the provider ${providerOf(model)}, where a session ` +
    "has none of Autocode's tools: an agent that goes on with it still " +
    "gets Autocode's prompts, but cannot answer a message, write to you, " +
    "set a wake, take a lock or ask for an approval."
  )
}
