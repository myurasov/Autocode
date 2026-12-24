/*
 * A job's settings in words (1.6.7): what the server's notices and
 * refusals and the plugin's tool say of them. A setting is told under the
 * name that autocode_me job_set has for it, so that an agent can give it
 * back as it reads it.
 */

// The settings of a job by their names in the API, in the order they are
// told.
export const JOB_SETTINGS = [
  "description",
  "model",
  "variant",
  "agent",
  "prompt",
  "trigger",
  "run_usd",
  "timeout",
  "max_runs",
  "delete_session",
  "host",
  "to",
] as const
export type JobSetting = (typeof JOB_SETTINGS)[number]

// One setting of a job that changed.
export interface JobChange {
  setting: JobSetting
  from: unknown
  to: unknown
  // of a prompt: how long each text is (the texts themselves may be cut)
  from_chars?: number
  to_chars?: number
}

const NAMES: Partial<Record<JobSetting, string>> = {
  agent: "opencode_agent",
  delete_session: "keep_session",
}

// A setting's name as job_set has it.
export const jobSettingName = (setting: JobSetting): string =>
  NAMES[setting] ?? setting

// A setting's value in words; of a prompt, how long it is.
export function jobSettingText(
  setting: JobSetting,
  value: unknown,
  chars?: number,
): string {
  if (setting === "prompt")
    return `${chars ?? String(value ?? "").length} characters`
  if (setting === "delete_session") return String(!value)
  return value === null || value === undefined || value === ""
    ? "not set"
    : String(value).replace(/\s+/g, " ")
}

// "- max_runs: 14, now 10"
export function jobChangeLine(change: JobChange): string {
  const { setting, from, to, from_chars, to_chars } = change
  const was = jobSettingText(setting, from, from_chars)
  const now = jobSettingText(setting, to, to_chars)
  return (
    `- ${jobSettingName(setting)}: ` +
    (was === now ? `changed (${now}, as before)` : `${was}, now ${now}`)
  )
}
