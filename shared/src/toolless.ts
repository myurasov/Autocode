/*
 * The providers on which a session may have none of Autocode's tools (1.6.0;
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
 *
 * 1.8.4: another OpenCode plugin for the same provider passes them all. So
 * the name alone settles nothing: it is so unless a folder's plugin of ours
 * says otherwise (server/src/provider-tools.ts).
 */

export const TOOLLESS_PROVIDERS: readonly string[] = ["cursor"]

// A model's provider: the first part of its ID as OpenCode writes it.
const providerOf = (model: string) => model.slice(0, model.indexOf("/"))

// Whether a model (provider/model) is on such a provider: one of the list
// above, or of those where they are missing on a machine.
export function toolless(
  model: unknown,
  providers: readonly string[] = TOOLLESS_PROVIDERS,
): boolean {
  return (
    typeof model === "string" &&
    model.indexOf("/") > 0 &&
    providers.includes(providerOf(model))
  )
}

// The packages that are known to give such a provider's models OpenCode's
// tools, Autocode's among them (1.8.4).
const TOOL_PACKAGES: readonly string[] = ["cursor-opencode-provider"]

/*
 * Whether the package that serves a model passes them, by its name in
 * OpenCode's list: `aisdk:NAME`, `aisdk:NAME@VERSION`, or the address of a
 * file in the package's own `dist` folder. A folder of that name further up
 * may hold another package, and so may an alias (`NAME@npm:OTHER`).
 */
export function passesTools(name: unknown): boolean {
  if (typeof name !== "string") return false
  const plain = name.replace(/^aisdk:/, "")
  const bare = (part = "") => part.replace(/(?<=.)@[^@:/]*$/, "")
  if (!plain.startsWith("file:")) return TOOL_PACKAGES.includes(bare(plain))
  // (nothing that could lead out of that folder again, or hide a scope)
  if (/[?#]|%(2[ef]|40|5c)|\/\.\.?(\/|$)/i.test(plain)) return false
  const [file, dist, folder, above = ""] = plain.split("/").reverse()
  return (
    !!file &&
    dist === "dist" &&
    !above.startsWith("@") &&
    TOOL_PACKAGES.includes(bare(folder))
  )
}

/*
 * What the owner is told of a substitute on such a provider. `on`: the
 * machines where the tools are missing, when they are there on others.
 */
export function toollessWarning(model: string, on: string[] = []): string {
  return (
    (on.length ? `On ${on.join(", ")} ` : "") +
    `${model} is on the provider ${providerOf(model)}, where a session ` +
    "has none of Autocode's tools: an agent that goes on with it " +
    (on.length ? "there " : "") +
    "still gets Autocode's prompts, but cannot answer a message, write to " +
    "you, set a wake, take a lock or ask for an approval."
  )
}
