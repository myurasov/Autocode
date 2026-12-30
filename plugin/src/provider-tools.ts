/*
 * Whether a session on Cursor's models has Autocode's tools here (1.8.4; the
 * owner, 2026-12-30: "to be clear, models on oficcial cursor plugin stil
 * cant use autocode toools"). Two OpenCode plugins register that provider:
 * one runs Cursor's own agent, with its tools alone, the other gives the
 * model OpenCode's tools, Autocode's among them. OpenCode's list of models
 * names the package that serves each, and only a known package counts. A
 * call of one of Autocode's tools is no proof (the review): it may have
 * begun before the owner changed the plugin.
 */
import { passesTools, TOOLLESS_PROVIDERS } from "@autocode/shared"

// Of the providers that may lack the tools, those that have them: every
// model of theirs comes from a package that passes them.
export function toolProviders(models: any[]): string[] {
  return TOOLLESS_PROVIDERS.filter((provider) => {
    const own = models.filter((m) => m?.providerID === provider)
    return own.length > 0 && own.every((m) => passesTools(m.package))
  })
}
