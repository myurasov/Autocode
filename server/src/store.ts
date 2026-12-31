/*
 * The server's SQLite database: the schema as numbered migrations, and opening
 * it with missing migrations applied.
 */

import { Database } from "bun:sqlite"
import { AutocodeError } from "@autocode/shared"

// Numbered migrations: entry N (0-based) takes the database from version N to N
// + 1. Never edit a released one; a later tier appends.
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE server (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE tokens (
    hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('admin', 'consumer', 'session')),
    session_id TEXT,
    created_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  CREATE INDEX tokens_session ON tokens (session_id);
  CREATE TABLE hosts (
    id TEXT PRIMARY KEY,
    machine TEXT NOT NULL,
    directory TEXT NOT NULL,
    instance TEXT NOT NULL,
    opencode_version TEXT NOT NULL DEFAULT '',
    plugin_version TEXT NOT NULL DEFAULT '',
    online INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL REFERENCES hosts (id),
    directory TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX sessions_host ON sessions (host_id);
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE REFERENCES sessions (id),
    description TEXT NOT NULL DEFAULT '',
    registered_at INTEGER NOT NULL,
    last_active INTEGER NOT NULL
  );
  CREATE TABLE settings (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (scope, key)
  );
  CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    agent TEXT,
    host TEXT,
    session TEXT,
    data TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX history_at ON history (at);
  CREATE INDEX history_agent ON history (agent, at);
  CREATE TABLE instructions (
    id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL REFERENCES hosts (id),
    type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    sent_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    acked_at INTEGER,
    result TEXT
  );
  CREATE INDEX instructions_pending ON instructions (host_id, acked_at);
  `,
  // 2: the OpenCode process a host runs in (its kind and process ID).
  `
  ALTER TABLE hosts ADD COLUMN process_kind TEXT NOT NULL DEFAULT '';
  ALTER TABLE hosts ADD COLUMN process_pid INTEGER;
  `,
  // 3: whether a host can set its sessions' shell values (NULL: not said).
  `
  ALTER TABLE hosts ADD COLUMN shell_values INTEGER;
  `,
  /*
   * 4 (tier 0b): turn status, pauses, wakes, the injection queue, injections,
   * messages and the owner's inbox.
   */
  `
  ALTER TABLE sessions ADD COLUMN busy INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN turn_started_at INTEGER;
  ALTER TABLE sessions ADD COLUMN idle_since INTEGER;
  ALTER TABLE sessions ADD COLUMN last_outcome TEXT;
  ALTER TABLE sessions ADD COLUMN last_error TEXT;
  ALTER TABLE sessions ADD COLUMN turn_event_at INTEGER;
  ALTER TABLE sessions ADD COLUMN inject_pending_at INTEGER;
  ALTER TABLE instructions ADD COLUMN expires_at INTEGER;
  ALTER TABLE agents ADD COLUMN paused TEXT NOT NULL DEFAULT '';
  ALTER TABLE agents ADD COLUMN last_injection_at INTEGER;
  CREATE TABLE wakes (
    agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    trigger TEXT NOT NULL,
    check_cmd TEXT,
    end_at INTEGER,
    anchor INTEGER NOT NULL,
    next_at INTEGER,
    idle_fired_for INTEGER,
    idle_last_at INTEGER,
    check_failures INTEGER NOT NULL DEFAULT 0,
    set_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_fired_at INTEGER,
    PRIMARY KEY (agent_id, name)
  );
  CREATE INDEX wakes_next ON wakes (next_at);
  CREATE TABLE queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('wake', 'message')),
    wake TEXT,
    text TEXT,
    check_cmd TEXT,
    fired_by TEXT,
    extra TEXT,
    message_id TEXT,
    created_at INTEGER NOT NULL,
    check_instruction TEXT,
    check_sent_at INTEGER,
    check_output TEXT
  );
  CREATE INDEX queue_agent ON queue (agent_id, id);
  CREATE TABLE injections (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    reasons TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]',
    text TEXT NOT NULL,
    instruction_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    settled_at INTEGER,
    error TEXT
  );
  CREATE INDEX injections_open ON injections (created_at)
    WHERE settled_at IS NULL;
  CREATE INDEX injections_agent ON injections (agent_id, created_at);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'delivered', 'read')),
    created_at INTEGER NOT NULL,
    delivered_at INTEGER,
    read_at INTEGER
  );
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  CREATE TABLE inbox (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'alert')),
    agent_id TEXT,
    message_id TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    answer TEXT
  );
  CREATE INDEX inbox_open ON inbox (closed_at, created_at);
  `,
  // 5 (tier 0b2): a waiting wake keeps its trigger, so its prompt can say
  // what it was after a one-time wake is gone.
  `
  ALTER TABLE queue ADD COLUMN trigger TEXT;
  `,
  // 6 (tier 0b3): an agent's error state (its last turn failed) and its
  // retries; the unused retry backoff setting gives way to retry_interval
  // and retry_attempts.
  `
  ALTER TABLE agents ADD COLUMN error TEXT;
  ALTER TABLE agents ADD COLUMN error_since INTEGER;
  ALTER TABLE agents ADD COLUMN error_at INTEGER;
  ALTER TABLE agents ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN retry_at INTEGER;
  DELETE FROM settings WHERE key = 'retry';
  `,
  /*
   * 7 (tier 0c): locks and semaphores. An entry is an agent's hold on a lock
   * or its place in the lock's queue (arrival order: its ID). No foreign key
   * to agents: unregistering releases the agent's entries itself, so the next
   * in the queue are granted.
   */
  `
  CREATE TABLE locks (
    name TEXT PRIMARY KEY,
    max INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE lock_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lock TEXT NOT NULL REFERENCES locks (name) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    held INTEGER NOT NULL DEFAULT 0,
    ttl INTEGER NOT NULL,
    queued_at INTEGER NOT NULL,
    granted_at INTEGER,
    expires_at INTEGER,
    UNIQUE (lock, agent_id)
  );
  CREATE INDEX lock_entries_expiry ON lock_entries (held, expires_at);
  CREATE INDEX lock_entries_agent ON lock_entries (agent_id);
  `,
  /*
   * 8 (tier 0c, the owner 2026-11-05): when each session token was last used,
   * so that one unused for 30 days is revoked (a running job keeps its own).
   */
  `
  ALTER TABLE tokens ADD COLUMN used_at INTEGER;
  UPDATE tokens SET used_at = created_at WHERE kind = 'session';
  `,
  /*
   * 9 (tier 0d): questions, permission prompts and approvals ("asks"). `ref`
   * is OpenCode's form or permission request ID (none for an approval);
   * `body` the JSON of what is asked; `routed` where it went (owner; auto
   * or approve, the mode's value that answered at once, called auto_answer
   * and allow since migration 30; job:<name> until its run starts;
   * agent:<id>); `notes` the escalations (JSON list).
   */
  `
  CREATE TABLE asks (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('question', 'permission', 'approval')),
    agent_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    host_id TEXT,
    ref TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    routed TEXT NOT NULL DEFAULT 'owner',
    notes TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'open'
      CHECK (state IN ('open', 'answered', 'rejected', 'expired', 'gone')),
    answer TEXT,
    answered_by TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    UNIQUE (session_id, ref)
  );
  CREATE INDEX asks_open ON asks (state, created_at);
  CREATE INDEX asks_agent ON asks (agent_id, state);
  `,
  /*
   * 10 (tier 0e): each agent's spend per day (the server's zone), the last
   * step's context and the model's window, a compaction asked for, a turn
   * cut by a lost OpenCode, and the day a cap warning or pause was made.
   */
  `
  CREATE TABLE costs (
    agent_id TEXT NOT NULL,
    day TEXT NOT NULL,
    usd REAL NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (agent_id, day)
  );
  ALTER TABLE agents ADD COLUMN context_tokens INTEGER;
  ALTER TABLE agents ADD COLUMN context_limit INTEGER;
  ALTER TABLE agents ADD COLUMN compact_wanted INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN cut_at INTEGER;
  ALTER TABLE agents ADD COLUMN cap_warned TEXT;
  ALTER TABLE agents ADD COLUMN cap_day TEXT;
  `,
  /*
   * 11 (tier 0f): jobs (the owner's: a host, a model, a prompt, a trigger,
   * a destination, limits) and their runs (an ID <job>:<start to the minute>,
   * who started it, its session, state, result and cost).
   */
  `
  CREATE TABLE jobs (
    name TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    host_id TEXT NOT NULL,
    model TEXT NOT NULL,
    variant TEXT,
    agent TEXT,
    prompt TEXT NOT NULL,
    trigger TEXT NOT NULL,
    next_at INTEGER,
    dest TEXT NOT NULL DEFAULT 'owner',
    timeout_ms INTEGER NOT NULL,
    run_usd REAL,
    delete_session INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    job TEXT NOT NULL,
    started_by TEXT NOT NULL,
    extra TEXT,
    session_id TEXT,
    state TEXT NOT NULL CHECK (state IN
      ('starting', 'running', 'succeeded', 'failed', 'skipped')),
    reason TEXT,
    result TEXT,
    cost REAL NOT NULL DEFAULT 0,
    instruction_id TEXT,
    ask_id TEXT,
    removed INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE INDEX runs_job ON runs (job, started_at);
  CREATE INDEX runs_state ON runs (state);
  `,
  /*
   * 12 (the review of 0d to 0f): an ask's form may be a Subagent's (its own
   * session), its answer's instruction is followed to its ack; a run keeps
   * its start (how), its whole result, and a cost of all its days; a job its
   * schedule's anchor; settings removed by the simplifications go.
   */
  `
  ALTER TABLE asks ADD COLUMN form_session TEXT;
  ALTER TABLE asks ADD COLUMN answer_instruction TEXT;
  ALTER TABLE runs ADD COLUMN how TEXT;
  ALTER TABLE runs ADD COLUMN spawn_host TEXT;
  ALTER TABLE runs ADD COLUMN spawned_at INTEGER;
  ALTER TABLE runs ADD COLUMN remove_pending INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE jobs ADD COLUMN anchor_at INTEGER;
  ALTER TABLE agents ADD COLUMN cap_override TEXT;
  ALTER TABLE agents ADD COLUMN compacting INTEGER NOT NULL DEFAULT 0;
  DELETE FROM settings WHERE scope = 'server'
    AND key IN ('tools', 'total_usd', 'keep_failed', 'restart_opencode');
  `,
  /*
   * 13 (tier 0g): each agent ID's spend in total, kept when its days are
   * trimmed and when it unregisters; filled from the days kept so far. An
   * agent told that a compaction comes next.
   */
  `
  CREATE TABLE cost_totals (
    agent_id TEXT PRIMARY KEY,
    usd REAL NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    first_day TEXT NOT NULL
  );
  INSERT INTO cost_totals (agent_id, usd, steps, first_day)
    SELECT agent_id, SUM(usd), SUM(steps), MIN(day) FROM costs
    GROUP BY agent_id;
  ALTER TABLE agents ADD COLUMN compact_notified INTEGER NOT NULL DEFAULT 0;
  `,
  /*
   * 14 (Phase 1, the owner 2026-11-08): messages reach an agent only in a
   * prompt, whole: a copy is queued, then delivered; no read state, so read
   * copies are delivered ones (their read_at goes). inline_limit is no
   * setting any more.
   */
  `
  CREATE TABLE messages_new (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'delivered')),
    created_at INTEGER NOT NULL,
    delivered_at INTEGER
  );
  INSERT INTO messages_new (id, send_id, from_id, to_id, to_spec, subject,
      reply_to, body, mime, size, state, created_at, delivered_at)
    SELECT id, send_id, from_id, to_id, to_spec, subject, reply_to, body, mime,
      size, CASE state WHEN 'read' THEN 'delivered' ELSE state END,
      created_at, COALESCE(delivered_at, read_at)
    FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  DELETE FROM settings WHERE key = 'inline_limit';
  `,
  /*
   * 15 (the owner, 2026-11-08): an agent's model, from its last step. A
   * message may be dropped (its agent unregistered before a prompt carried
   * it: the final review), so the state's CHECK widens. The steps already
   * counted are kept (a batch sent again after a restart counts once).
   */
  `
  ALTER TABLE agents ADD COLUMN model TEXT;
  CREATE TABLE messages_new (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'delivered', 'dropped')),
    created_at INTEGER NOT NULL,
    delivered_at INTEGER
  );
  INSERT INTO messages_new SELECT * FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  UPDATE messages SET state = 'dropped'
    WHERE state = 'queued' AND to_id != 'owner'
      AND to_id NOT IN (SELECT id FROM agents);
  CREATE TABLE cost_steps (
    step TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  );
  `,
  /*
   * 16 (the owner, 2026-11-09): one final state, read, however a copy got
   * there (read_via: a prompt to an idle session, a steer into a running
   * turn, the agent's read or wait, the owner's inbox). Delivered copies are
   * read via prompt; the owner's are read once their inbox item closed, else
   * queued.
   */
  `
  CREATE TABLE messages_new (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'read', 'dropped')),
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    read_via TEXT
      CHECK (read_via IN ('prompt', 'steer', 'read', 'wait', 'inbox'))
  );
  INSERT INTO messages_new (id, send_id, from_id, to_id, to_spec, subject,
      reply_to, body, mime, size, state, created_at, read_at, read_via)
    SELECT m.id, m.send_id, m.from_id, m.to_id, m.to_spec, m.subject,
      m.reply_to, m.body, m.mime, m.size,
      CASE
        WHEN m.state != 'delivered' THEN m.state
        WHEN m.to_id != 'owner' THEN 'read'
        WHEN i.closed_at IS NOT NULL THEN 'read'
        ELSE 'queued'
      END,
      m.created_at,
      CASE
        WHEN m.state != 'delivered' THEN NULL
        WHEN m.to_id != 'owner' THEN m.delivered_at
        ELSE i.closed_at
      END,
      CASE
        WHEN m.state != 'delivered' THEN NULL
        WHEN m.to_id != 'owner' THEN 'prompt'
        WHEN i.closed_at IS NOT NULL THEN 'inbox'
        ELSE NULL
      END
    FROM messages m
    LEFT JOIN (SELECT message_id, MAX(closed_at) AS closed_at FROM inbox
               WHERE message_id IS NOT NULL GROUP BY message_id) i
      ON i.message_id = m.id;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  `,
  /*
   * 17 (the owner, 2026-11-09, rc2): a run's cost counts for whom it was for,
   * its bill_to: the agent that set its job (jobs.created_by), else the agent
   * that started it (up a chain of runs), the agent that asked (an ask's run),
   * else job:<name> (the owner's or a schedule's). Each run's own spend is in
   * run_costs (the Jobs page, run_usd); the spend kept under run IDs moves to
   * their bill_to's rows, once. An approval of a job an agent set keeps its
   * definition (asks.job_def) until the owner answers; it does not make the
   * agent wait.
   */
  `
  ALTER TABLE jobs ADD COLUMN created_by TEXT;
  ALTER TABLE runs ADD COLUMN bill_to TEXT;
  ALTER TABLE asks ADD COLUMN job_def TEXT;
  CREATE TABLE run_costs (
    run_id TEXT NOT NULL,
    day TEXT NOT NULL,
    usd REAL NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, day)
  );
  UPDATE runs SET bill_to = CASE
      WHEN how = 'ask' THEN (SELECT agent_id FROM asks WHERE asks.id = runs.ask_id)
      WHEN how IN ('owner', 'schedule') THEN 'job:' || job
      ELSE started_by
    END;
  UPDATE runs SET bill_to = 'job:' || job WHERE bill_to IS NULL;
  UPDATE runs SET bill_to = (SELECT p.bill_to FROM runs p
      WHERE p.id = runs.bill_to) WHERE bill_to IN (SELECT id FROM runs);
  UPDATE runs SET bill_to = (SELECT p.bill_to FROM runs p
      WHERE p.id = runs.bill_to) WHERE bill_to IN (SELECT id FROM runs);
  UPDATE runs SET bill_to = (SELECT p.bill_to FROM runs p
      WHERE p.id = runs.bill_to) WHERE bill_to IN (SELECT id FROM runs);
  UPDATE runs SET bill_to = 'job:' || job WHERE bill_to IN (SELECT id FROM runs);
  INSERT INTO run_costs (run_id, day, usd, steps)
    SELECT c.agent_id, c.day, c.usd, c.steps FROM costs c
    WHERE c.agent_id IN (SELECT id FROM runs);
  INSERT INTO costs (agent_id, day, usd, steps)
    SELECT r.bill_to, c.day, SUM(c.usd), SUM(c.steps) FROM costs c
    JOIN runs r ON r.id = c.agent_id GROUP BY r.bill_to, c.day
    ON CONFLICT (agent_id, day) DO UPDATE SET usd = usd + excluded.usd,
      steps = steps + excluded.steps;
  INSERT INTO cost_totals (agent_id, usd, steps, first_day)
    SELECT r.bill_to, SUM(t.usd), SUM(t.steps), MIN(t.first_day)
    FROM cost_totals t JOIN runs r ON r.id = t.agent_id GROUP BY r.bill_to
    ON CONFLICT (agent_id) DO UPDATE SET usd = usd + excluded.usd,
      steps = steps + excluded.steps,
      first_day = MIN(first_day, excluded.first_day);
  DELETE FROM costs WHERE agent_id IN (SELECT id FROM runs);
  DELETE FROM cost_totals WHERE agent_id IN (SELECT id FROM runs);
  `,
  /*
   * 18 (Phase 2; the owner, 2026-11-09): recovery from a blocked reply. How
   * far an agent's recovery from blocked replies has come: 0 none, 1 retried,
   * 2 compacted (then retried); a turn that succeeds starts it over.
   * filter_compacting: its compaction went out, the retry follows its turn;
   * filter_instruction: that compaction's instruction, until the plugin
   * answers it (a failed one tells the owner).
   */
  `
  ALTER TABLE agents ADD COLUMN filter_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN filter_compacting INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN filter_instruction TEXT;
  `,
  /*
   * 19 (the owner, 2026-11-10): "replace "read" status on messages with
   * "processed"": the state, and its when and how (processed_at,
   * processed_via; the ways are the same: prompt, steer, read, wait, inbox).
   */
  `
  CREATE TABLE messages_new (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'processed', 'dropped')),
    created_at INTEGER NOT NULL,
    processed_at INTEGER,
    processed_via TEXT
      CHECK (processed_via IN ('prompt', 'steer', 'read', 'wait', 'inbox'))
  );
  INSERT INTO messages_new (id, send_id, from_id, to_id, to_spec, subject,
      reply_to, body, mime, size, state, created_at, processed_at,
      processed_via)
    SELECT id, send_id, from_id, to_id, to_spec, subject, reply_to, body,
      mime, size, CASE state WHEN 'read' THEN 'processed' ELSE state END,
      created_at, read_at, read_via
    FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  `,
  /*
   * 20 (the owner, 2026-11-17: "add col in agents tab for model effort"):
   * the variant of an agent's model (high, max...), from its last step. And
   * the compaction that is out (the review before 1.0.0): its instruction,
   * and whether the agent asked for it, so that one OpenCode could not do is
   * known and is not taken for done. And a run keeps the time limit and the
   * cap it started with: read from its job alone, they were gone with a job
   * deleted under its run (the documentation pass before 1.0.0).
   */
  `
  ALTER TABLE agents ADD COLUMN effort TEXT;
  ALTER TABLE agents ADD COLUMN compact_instruction TEXT;
  ALTER TABLE agents ADD COLUMN compact_asked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN timeout_ms INTEGER;
  ALTER TABLE runs ADD COLUMN run_usd REAL;
  `,
  /*
   * 21 (the owner, 2026-11-17: "why i see claude-agent/fable for this agent
   * (why it doesnt say fable 5.2)?"): the name of an agent's model as
   * OpenCode's model list has it, beside its ID.
   */
  `
  ALTER TABLE agents ADD COLUMN model_name TEXT;
  `,
  /*
   * 22 (the owner, 2026-11-17: "i want models/efforts tho be shown in the
   * same way on agents and jobs tabs"): each model's name by its ID, as the
   * agents' steps say it. A job's model has no session of its own to say
   * its name, and an agent's row goes when it unregisters. The names the
   * agents hold go in.
   */
  `
  CREATE TABLE model_names (
    model TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );
  INSERT INTO model_names (model, name)
    SELECT model, MAX(model_name) FROM agents
    WHERE model IS NOT NULL AND model_name IS NOT NULL AND model_name != ''
    GROUP BY model;
  `,
  /*
   * 23 (1.1.0; the owner, 2026-11-20: "implement 1-3, 5, 6, 7", from the
   * review of real sessions): a wake's own time limit for its check, so that
   * a check may do the routine pass; a waiting run carries it.
   */
  `
  ALTER TABLE wakes ADD COLUMN check_timeout_ms INTEGER;
  ALTER TABLE queue ADD COLUMN check_timeout_ms INTEGER;
  `,
  /*
   * 24 (1.1.0; the owner, 2026-11-20): what each wake costs. The prompt
   * that started a session's turn (an injection's ID; none for a turn the
   * owner or OpenCode started), and per agent, wake name and day: how often
   * the wake fell due, how often its check skipped it, the turns its
   * prompts started, and those turns' steps and dollars.
   */
  `
  ALTER TABLE sessions ADD COLUMN turn_cause TEXT;
  CREATE TABLE wake_stats (
    agent_id TEXT NOT NULL,
    name TEXT NOT NULL,
    day TEXT NOT NULL,
    due INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 0,
    usd REAL NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (agent_id, name, day)
  );
  `,
  /*
   * 25 (1.1.0; the owner, 2026-11-20): an agent is renamed in place, and
   * its old ID forwards to the new one (a message to it, a fire by it)
   * until somebody registers the old ID again.
   */
  `
  CREATE TABLE agent_aliases (
    old_id TEXT PRIMARY KEY,
    new_id TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  `,
  /*
   * 26 (1.1.0; the owner, 2026-11-20): a message to the owner may be marked
   * as a report (it needs no answer); its Inbox item carries the mark.
   */
  `
  ALTER TABLE messages ADD COLUMN report INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE inbox ADD COLUMN report INTEGER NOT NULL DEFAULT 0;
  `,
  /*
   * 27 (1.1.0-rc2; the owner, 2026-11-21: "ok, lets build it!"): exact
   * attribution of a wake's cost. The work that outlives its turn (a
   * background command, a Subagent), by its session and a ref, with the
   * prompt that had started the session's turn then (an injection's ID;
   * none for work that the owner's turn started).
   */
  `
  CREATE TABLE turn_work (
    session_id TEXT NOT NULL,
    ref TEXT NOT NULL,
    cause TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (session_id, ref)
  );
  `,
  /*
   * 28 (1.1.0-rc3; the owner, 2026-11-21: "is it possible to account for
   * session cost before it was first registered?"): when a session's
   * earlier steps were filed, at its first registration. A session is
   * accounted for once.
   */
  `
  ALTER TABLE sessions ADD COLUMN accounted_at INTEGER;
  `,
  /*
   * 29 (1.1.0-rc5; asked for by a project, wake_mode): a periodic wake an
   * agent set that waits for the owner's approval, kept with its ask
   * (asks.wake_def), as a job's is (job_def). It does not make the agent
   * wait. And wakes.end_at is used again, for the end of a trigger
   * (`until`): what the first versions left there (a wake's own `end`,
   * dropped on 2026-11-07 and never cleared) goes, or it would end a live
   * wake at the first tick (the review before 1.1.0-rc5).
   */
  `
  ALTER TABLE asks ADD COLUMN wake_def TEXT;
  UPDATE wakes SET end_at = NULL;
  `,
  /*
   * 30 (1.1.0-rc6; the owner, 2026-11-22: "lets rename: "approve" to
   * "allow" "auto" to "auto_answer" "off" to "deny""): three values of the
   * five mode settings have new names (RENAMED_VALUES in the shared
   * settings), and what the database holds takes them: the server-wide
   * values; the rules and each agent's values, which are compact JSON as
   * JSON.stringify writes it, so a key and its value stand as
   * "key":"value" (inside a text a quote is escaped, so a text that quotes
   * one is not touched); and how an ask that a setting answered at once
   * was routed. `off` of the other settings stays, and so do an answer's
   * words and the history of the past.
   */
  `
  UPDATE settings SET value = '"auto_answer"'
    WHERE scope = 'server' AND key = 'question_mode' AND value = '"auto"';
  UPDATE settings SET value = '"allow"'
    WHERE scope = 'server' AND key = 'permission_mode' AND value = '"approve"';
  UPDATE settings SET value = '"allow"'
    WHERE scope = 'server' AND key = 'approval_mode' AND value = '"approve"';
  UPDATE settings SET value = '"allow"'
    WHERE scope = 'server' AND key = 'job_mode' AND value = '"approve"';
  UPDATE settings SET value = '"deny"'
    WHERE scope = 'server' AND key = 'job_mode' AND value = '"off"';
  UPDATE settings SET value = '"allow"'
    WHERE scope = 'server' AND key = 'wake_mode' AND value = '"approve"';
  UPDATE settings SET value = '"deny"'
    WHERE scope = 'server' AND key = 'wake_mode' AND value = '"off"';
  UPDATE settings SET value =
    replace(replace(replace(replace(replace(replace(replace(value,
      '"question_mode":"auto"', '"question_mode":"auto_answer"'),
      '"permission_mode":"approve"', '"permission_mode":"allow"'),
      '"approval_mode":"approve"', '"approval_mode":"allow"'),
      '"job_mode":"approve"', '"job_mode":"allow"'),
      '"job_mode":"off"', '"job_mode":"deny"'),
      '"wake_mode":"approve"', '"wake_mode":"allow"'),
      '"wake_mode":"off"', '"wake_mode":"deny"')
    WHERE scope IN ('rules', 'agent');
  UPDATE asks SET routed = 'allow' WHERE routed = 'approve';
  UPDATE asks SET routed = 'auto_answer' WHERE routed = 'auto';
  `,
  /*
   * 31 (1.1.0-rc7; the owner, 2026-11-27: "implement 1, 8, 9, 6"). Costs by
   * kind and by cause: per agent, day (empty: all days, kept past
   * history_days), cause (what started the turn) and own-or-Subagent, the
   * steps, turns, dollars, the dollars and tokens of the four kinds, and
   * the reload (the context part of each turn's first step); the cause of
   * a session's turn and how many of its own steps the turn has had; the
   * cause of the turn that started a work; a wake's reload. turn_steps
   * is 0 only while a turn that was counted for an agent waits for its
   * first step: a session of before the upgrade, and a turn that runs at
   * it, wait for none. The kind of the last turn event that was applied,
   * beside its time, so that a server that restarted knows a turn's start
   * that is sent again. And the model that answered a claude-agent
   * session, with the one asked for.
   */
  `
  CREATE TABLE cost_parts (
    agent_id TEXT NOT NULL,
    day TEXT NOT NULL,
    cause TEXT NOT NULL,
    sub INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 0,
    usd REAL NOT NULL DEFAULT 0,
    input_usd REAL NOT NULL DEFAULT 0,
    output_usd REAL NOT NULL DEFAULT 0,
    cache_read_usd REAL NOT NULL DEFAULT 0,
    cache_write_usd REAL NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    reload_usd REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (agent_id, day, cause, sub)
  );
  ALTER TABLE sessions ADD COLUMN turn_kind TEXT;
  ALTER TABLE sessions ADD COLUMN turn_steps INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE sessions ADD COLUMN turn_event_kind TEXT;
  ALTER TABLE turn_work ADD COLUMN kind TEXT;
  ALTER TABLE wake_stats ADD COLUMN reload_usd REAL NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN answered_model TEXT;
  ALTER TABLE agents ADD COLUMN requested_model TEXT;
  `,
  /*
   * 32 (1.2.0; the owner, 2026-11-28: "1 token file on each side", "2
   * every agent"): a link between two servers, so that an agent writes to
   * SERVER/AGENT under its own name. `links`: the other server's ID, its
   * URL, the hash of the token both share (the token itself is a file in
   * the data folder), the last contact, why the last try failed and when,
   * the tries that failed in a row and when the next is due (one clock
   * per link). `link_outbox`: a copy that waits for a server that was not
   * reached, until it expires. A copy handed over is `processed` via
   * `link`: one more way, which takes a rebuild of `messages` (as in 14
   * to 19). A message from a linked server needs no column: its from_id
   * is SERVER/AGENT. And a run keeps the model and the variant (effort)
   * that its job had when it started (the owner, 2026-11-28: "also,
   * display model/effort in runs table"); the runs from before say none.
   */
  `
  CREATE TABLE links (
    server TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    contact_at INTEGER,
    error TEXT,
    error_at INTEGER,
    failures INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER
  );
  CREATE TABLE link_outbox (
    message_id TEXT PRIMARY KEY,
    server TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX link_outbox_server ON link_outbox (server, created_at);
  CREATE TABLE messages_new (
    id TEXT PRIMARY KEY,
    send_id TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    to_spec TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    reply_to TEXT,
    body TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'processed', 'dropped')),
    created_at INTEGER NOT NULL,
    processed_at INTEGER,
    processed_via TEXT CHECK (processed_via IN
      ('prompt', 'steer', 'read', 'wait', 'inbox', 'link')),
    report INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO messages_new (id, send_id, from_id, to_id, to_spec, subject,
      reply_to, body, mime, size, state, created_at, processed_at,
      processed_via, report)
    SELECT id, send_id, from_id, to_id, to_spec, subject, reply_to, body,
      mime, size, state, created_at, processed_at, processed_via, report
    FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_to ON messages (to_id, state, created_at);
  CREATE INDEX messages_at ON messages (created_at);
  ALTER TABLE runs ADD COLUMN model TEXT;
  ALTER TABLE runs ADD COLUMN variant TEXT;
  `,
  /*
   * 33 (1.2.1; the owner, 2026-11-28: "3 yes"): a run from before 1.2.0
   * gets its job's model and variant where that is exact: the job is still
   * there and was last set before the run started (a job set in the run's
   * own millisecond does not count). A skipped run never ran. Every other
   * older run keeps none: its job is gone or was set again.
   */
  `
  UPDATE runs SET
    model = (SELECT j.model FROM jobs j WHERE j.name = runs.job),
    variant = (SELECT j.variant FROM jobs j WHERE j.name = runs.job)
  WHERE model IS NULL AND state != 'skipped'
    AND EXISTS (SELECT 1 FROM jobs j
      WHERE j.name = runs.job AND j.updated_at < runs.started_at);
  `,
  /*
   * 34 (1.3.0; the owner, 2026-11-29: "separate settings into groups - for
   * the server and for agents ... and prefix each one with server.,
   * agent., etc."): every setting's name has its group in front, and what
   * the database holds takes the new names: the keys of the server's rows
   * (the server's own settings, and the agents' settings set for all
   * agents); and the keys inside the rules and inside each agent's values,
   * which are compact JSON as JSON.stringify writes it, so a key stands as
   * "key": (inside a text a quote is escaped, so a text that quotes a name
   * is not touched). The names are those of schema 33, written out here: a
   * migration never goes by what the settings are called later. History
   * keeps what it recorded. And what an agent was last told of its
   * settings, while that differs from what holds (settings_told, JSON): an
   * agent that is not active is told of a change inside its next turn.
   */
  `
  UPDATE settings SET key = 'agent.' || key
    WHERE scope = 'server' AND key IN (
      'min_interval', 'max_tool_wait', 'question_mode', 'auto_answer_text',
      'permission_mode', 'approval_mode', 'wake_mode', 'job_mode',
      'check_timeout', 'check_timeout_max', 'check_output', 'compact_at',
      'expire_after', 'daily_usd', 'cap_warn', 'retry_interval',
      'retry_attempts', 'filter_recovery');
  UPDATE settings SET key = 'server.' || key
    WHERE scope = 'server' AND key IN (
      'timezone', 'listen', 'history_days', 'host_expire_after',
      'report_close_after');
  UPDATE settings SET value =
    replace(replace(replace(replace(replace(replace(replace(replace(replace(
    replace(replace(replace(replace(replace(replace(replace(replace(replace(
      value,
      '"min_interval":', '"agent.min_interval":'),
      '"max_tool_wait":', '"agent.max_tool_wait":'),
      '"question_mode":', '"agent.question_mode":'),
      '"auto_answer_text":', '"agent.auto_answer_text":'),
      '"permission_mode":', '"agent.permission_mode":'),
      '"approval_mode":', '"agent.approval_mode":'),
      '"wake_mode":', '"agent.wake_mode":'),
      '"job_mode":', '"agent.job_mode":'),
      '"check_timeout":', '"agent.check_timeout":'),
      '"check_timeout_max":', '"agent.check_timeout_max":'),
      '"check_output":', '"agent.check_output":'),
      '"compact_at":', '"agent.compact_at":'),
      '"expire_after":', '"agent.expire_after":'),
      '"daily_usd":', '"agent.daily_usd":'),
      '"cap_warn":', '"agent.cap_warn":'),
      '"retry_interval":', '"agent.retry_interval":'),
      '"retry_attempts":', '"agent.retry_attempts":'),
      '"filter_recovery":', '"agent.filter_recovery":')
    WHERE scope IN ('rules', 'agent');
  ALTER TABLE agents ADD COLUMN settings_told TEXT;
  `,
  /*
   * 35 (1.4.0; the owner, 2026-12-05: "for each job and run show its
   * prompt"): a run keeps the prompt its session was sent, whole: the job's
   * prompt as it was then, the starter's text, an ask's, the closing line.
   * A run from before has none: what it was told is not known any more.
   * And the recovery of a session whose effort is no longer offered (the
   * owner, the same day: "i want to impolement an automatic recovery for
   * such failures"): model_step is the step reached in the agent's present
   * failure (1 the plugin is to look at the model, 2 it was asked);
   * model_instruction that look's instruction, until the plugin answers.
   */
  `
  ALTER TABLE runs ADD COLUMN prompt TEXT;
  ALTER TABLE agents ADD COLUMN model_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN model_instruction TEXT;
  `,
  /*
   * 36 (1.4.0, the review before its release; for the Graph tab, the
   * owner, 2026-12-05: "a tab that will show a diagram of how agents are
   * \"connected\" to each other through messages"): an open Graph tab asks
   * every 10 seconds who wrote to whom, and when first (graph.ts). With no
   * index for it SQLite read every message, its text too, and sorted them;
   * and it answers nobody else meanwhile, so with hundreds of thousands of
   * messages the server stalled at each refresh. This index holds all
   * that the question reads, in its order: the messages are not touched.
   */
  `
  CREATE INDEX messages_from ON messages (from_id, to_id, created_at);
  `,
  /*
   * 37 (1.4.3; the owner picked these from the open points, 2026-12-05:
   * "address 1, 2, 3 ..."). What the server kept in memory, and so lost at
   * every restart (a deploy), is kept here:
   * - agents.measured: when an agent's model became another since the
   *   last step that said what it holds, the model that context was
   *   measured on and the window the agent had then, as JSON {on, window}
   *   (1.4.1: costs.ts);
   * - agents.lowered: a smaller window that a turn's start said for the
   *   model the agent has, not taken yet, as JSON {model, limit, at};
   * - sessions.failed_at: when the session's turn failed, until a turn of
   *   it ends another way; sessions.turn_unstarted: its running turn
   *   started right after that with nothing to start it (1.4.2, OpenCode's
   *   empty turn after a failed one: hosts.ts).
   * With them agents.model_told: the model an agent was last told while a
   * change of it waits for the agent's next turn (the notice does not wake
   * an agent that is not active), as JSON {model}. And an index for the
   * runs' payer: every view of an agent sums its runs' spend, and read the
   * whole table for it (the review of 1.2.2, left then).
   */
  `
  ALTER TABLE agents ADD COLUMN measured TEXT;
  ALTER TABLE agents ADD COLUMN lowered TEXT;
  ALTER TABLE agents ADD COLUMN model_told TEXT;
  ALTER TABLE sessions ADD COLUMN failed_at INTEGER;
  ALTER TABLE sessions ADD COLUMN turn_unstarted INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX runs_bill_to ON runs (bill_to);
  `,
  /*
   * 38 (1.5.0; the owner, 2026-12-12: "i want to implement the ability to
   * auto switch the model and/or provider after X retries (or when itc
   * certail model or provider are down)", "instead of per-agent fallback
   * models list i want per-model"): the model fallback (fallback.ts).
   * - fallbacks: a row says which model takes a model's place (substitute),
   *   by how many steps the agent's effort moves (shift, -2 to 2), and what
   *   an agent without an effort gets (effort; none: the substitute's
   *   default). With it the model's state: down_since, down_by (autocode
   *   or owner), down_error (the error it went down with), alert (the
   *   Inbox item of the outage).
   * - agents.model_failures: its failed turns in a row on the model it
   *   has; fallback_step: 1 the switch is due, 2 the plugin was asked, 3
   *   it could not be made (not asked again until the agent is well), 4
   *   the plugin was asked to set its home again; fallback_instruction:
   *   that question; fallback_to: what was asked, as JSON.
   * - agents.home_model, home_effort, away_since: the model and effort an
   *   agent that is away had, and since when it is away; home_tries: how
   *   often it went home and failed there (its wait doubles with each);
   *   home_trial: it is home again and no turn has worked there yet;
   *   home_at: a return that could not be made is not tried before then.
   */
  `
  CREATE TABLE fallbacks (
    model TEXT PRIMARY KEY,
    substitute TEXT NOT NULL,
    shift INTEGER NOT NULL DEFAULT 0,
    effort TEXT,
    down_since INTEGER,
    down_by TEXT,
    down_error TEXT,
    alert TEXT,
    updated_at INTEGER NOT NULL
  );
  ALTER TABLE agents ADD COLUMN model_failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN fallback_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN fallback_instruction TEXT;
  ALTER TABLE agents ADD COLUMN fallback_to TEXT;
  ALTER TABLE agents ADD COLUMN home_model TEXT;
  ALTER TABLE agents ADD COLUMN home_effort TEXT;
  ALTER TABLE agents ADD COLUMN away_since INTEGER;
  ALTER TABLE agents ADD COLUMN home_tries INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN home_trial INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN home_at INTEGER;
  `,
  /*
   * 39 (1.5.2; the owner, 2026-12-13, of an alert that an agent's effort
   * was no longer offered: "but im pretty sure max is still offrered for
   * that endpoint"; and his "yes" to setting it back): the effort's way
   * back (effort-back.ts).
   * - agents.lost_model, lost_effort, lost_now, lost_at: the model an
   *   agent lost an effort on, the effort it had, the one the look set
   *   (none: the model's default), and when; lost_tried: when the way
   *   back was last tried (the loss itself at first); lost_tries: how
   *   often it was not offered yet (the wait doubles with each);
   *   lost_instruction: the question to the plugin that is out.
   */
  `
  ALTER TABLE agents ADD COLUMN lost_model TEXT;
  ALTER TABLE agents ADD COLUMN lost_effort TEXT;
  ALTER TABLE agents ADD COLUMN lost_now TEXT;
  ALTER TABLE agents ADD COLUMN lost_at INTEGER;
  ALTER TABLE agents ADD COLUMN lost_tried INTEGER;
  ALTER TABLE agents ADD COLUMN lost_tries INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN lost_instruction TEXT;
  `,
  /*
   * 40 (1.6.0; the owner, 2026-12-19: "implement 2,3,6", of "The error's
   * text sent with its type").
   * - agents.error_message: what OpenCode said of the agent's last failed
   *   turn, as the plugin sent it (one line, masked, at most 500
   *   characters); NULL when it sent none, and when the error state ends.
   * - agents.overflow: 1 when that text says the session's context was
   *   too long for its model ("A context that is too long: compact, then
   *   retry"): the steps of its recovery are the blocked reply's
   *   (filter_step, filter_compacting, filter_instruction).
   * - model_windows: a model's window as it was learned from what the
   *   model refused (windows.ts). held_tokens: the largest context it is
   *   known to have taken; refused_tokens, refused_at, refused_agent: a
   *   refusal that is remembered and has taught nothing yet (the context
   *   its session held); window, learned_by (text, twice), learned_at:
   *   the learned window; alert: the owner's alert about it.
   * - fallbacks.always: the effort that every agent gets on a row's
   *   substitute, in place of the shift ("let a row name the effort on
   *   the substitute, for providers whose efforts have their own names").
   * - fallback_down: Autocode's mark of a model ON A MACHINE ("a model
   *   marked down per machine"): since, the error it went down with,
   *   and the owner's alert about it. The owner's mark by hand stays on
   *   the model's row (fallbacks.down_since, down_by 'owner'), for the
   *   whole server. A mark of Autocode's from before, which was on the
   *   row too, moves to the machines of the agents that are away from
   *   the model, with its alert (several marks may carry one alert: it
   *   closes with the last of them); one with no agent away is dropped,
   *   and its alert closed here.
   * - jobs.max_runs (the owner, 2026-12-19: "cant we just allow multiple
   *   runs of the same job in parallel?"): the most runs of a job that
   *   work at the same time; 1, as it was for every job before.
   */
  `
  ALTER TABLE agents ADD COLUMN error_message TEXT;
  ALTER TABLE agents ADD COLUMN overflow INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE fallbacks ADD COLUMN always TEXT;
  ALTER TABLE jobs ADD COLUMN max_runs INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE model_windows (
    model TEXT PRIMARY KEY,
    held_tokens INTEGER NOT NULL DEFAULT 0,
    refused_tokens INTEGER,
    refused_at INTEGER,
    refused_agent TEXT,
    window INTEGER,
    learned_by TEXT,
    learned_at INTEGER,
    alert TEXT
  );
  CREATE TABLE fallback_down (
    model TEXT NOT NULL,
    machine TEXT NOT NULL,
    since INTEGER NOT NULL,
    error TEXT,
    alert TEXT,
    PRIMARY KEY (model, machine)
  );
  INSERT INTO fallback_down (model, machine, since, error, alert)
    SELECT f.model, h.machine, f.down_since, f.down_error, f.alert
    FROM fallbacks f
    JOIN agents a ON a.home_model = f.model
    JOIN sessions s ON s.id = a.session_id
    JOIN hosts h ON h.id = s.host_id
    WHERE f.down_since IS NOT NULL
    AND COALESCE(f.down_by, 'autocode') <> 'owner'
    GROUP BY f.model, h.machine;
  UPDATE inbox SET closed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
    WHERE kind = 'alert' AND closed_at IS NULL AND id IN (
      SELECT f.alert FROM fallbacks f
      WHERE f.down_since IS NOT NULL AND f.alert IS NOT NULL
      AND COALESCE(f.down_by, 'autocode') <> 'owner'
      AND NOT EXISTS (
        SELECT 1 FROM fallback_down d WHERE d.model = f.model
      )
    );
  UPDATE fallbacks
    SET down_since = NULL, down_by = NULL, down_error = NULL, alert = NULL
    WHERE down_since IS NOT NULL
    AND COALESCE(down_by, 'autocode') <> 'owner';
  `,
  /*
   * 41 (1.6.4; the owner, 2026-12-22: "repeat 3 times, forcefully compact
   * after"): a turn that goes on past agent.compact_at.
   * - agents.compact_steps: the steps of the agent's own session since its
   *   last compaction notice. After five of them, with the turn still
   *   running, the notice is said again, three times; five after the last
   *   the session is compacted in the middle of the turn.
   *   agents.compact_notified, a flag before, is the number of notices of
   *   this pass now (1 to 4): one that was told before the upgrade has
   *   had one.
   * - agents.compact_forced: the compaction that is out went INTO the
   *   running turn: it is done when OpenCode says that it ended, not when
   *   a turn ends.
   * agents.compacting may be 2 from now: OpenCode said that the compaction
   * ended, and its turn still runs (it is done at that turn's end, or as
   * the turn starts that follows it in the same execution).
   */
  `
  ALTER TABLE agents ADD COLUMN compact_steps INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN compact_forced INTEGER NOT NULL DEFAULT 0;
  `,
  /*
   * 42 (1.6.6; the owner, 2026-12-23: "give it 1 minute by def,
   * configurable. make sure jobs with time limits set stricktly enforce
   * them."): a run's end is the end of its session's work. A run that ends
   * while a turn runs in its session (it called finish inside a step, or
   * it failed at its time limit) has a last turn, which nothing watched
   * through 1.6.5.
   * - runs.turn_open: 1 while the run's last turn runs. A run whose
   *   session's removal waits for its turn's end has one.
   * - runs.stopped_at: when Autocode first stopped the run's session after
   *   its end (a run's view: stopped).
   * - runs.stop_tries: the interrupts sent to stop the run's session (the
   *   one at its time limit is the first); runs.stop_tried_at: the last
   *   one's time. One that did not take is sent again a minute later.
   * - An index on runs.session_id: each step's cost and each turn's start
   *   and end ask for the run of a session, and read every run for it.
   */
  `
  ALTER TABLE runs ADD COLUMN turn_open INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN stopped_at INTEGER;
  ALTER TABLE runs ADD COLUMN stop_tries INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN stop_tried_at INTEGER;
  UPDATE runs SET turn_open = 1 WHERE remove_pending = 1;
  CREATE INDEX runs_turn_open ON runs (turn_open) WHERE turn_open = 1;
  CREATE INDEX runs_session ON runs (session_id);
  `,
  /*
   * 43 (1.6.7; the owner, 2026-12-23: "we should be able to see all
   * information about our jobs.", "yes" to: an agent reads its job whole
   * and does not overwrite an edit of the owner's unseen; a failed run's
   * session is kept for a day):
   * - jobs.changed_by: who changed the job last, "owner" or an agent; for
   *   the jobs there are, as History has it (null: it has none left).
   * - agents.owner_edits: the settings of its jobs that the owner changed
   *   and the agent has not seen since (owner-edits.ts). Which ones the
   *   owner changed before is not on record: a job of an agent's that the
   *   owner set last counts as edited in every setting, so that the agent's
   *   next job_set does not undo that unseen. Nothing is told of it.
   * - runs.delete_session: whether the job deleted its sessions when the
   *   run started, for a job that is deleted under its run; the runs that
   *   work get it from their job as it is now.
   * - runs.drop_at: when the session of a failed run is deleted. The
   *   sessions that are still kept, of jobs that delete theirs, get the
   *   run's end plus a day; not one in which a turn began after the run's
   *   end, nor one that is an agent's. For a job that is gone its other
   *   runs say it: one that succeeded and whose session was removed, and
   *   none whose session was kept.
   */
  `
  ALTER TABLE jobs ADD COLUMN changed_by TEXT;
  ALTER TABLE agents ADD COLUMN owner_edits TEXT;
  ALTER TABLE runs ADD COLUMN drop_at INTEGER;
  ALTER TABLE runs ADD COLUMN delete_session INTEGER;
  UPDATE jobs SET changed_by = (
    SELECT COALESCE(json_extract(h.data, '$.by'), 'owner') FROM history h
    WHERE h.kind = 'job.set' AND json_extract(h.data, '$.name') = jobs.name
    ORDER BY h.id DESC LIMIT 1);
  UPDATE agents SET owner_edits = (
    SELECT json_group_object(j.name, json_object('at', j.updated_at,
      'fields', json('{"description":{"told":true},"model":{"told":true},' ||
        '"variant":{"told":true},"agent":{"told":true},' ||
        '"prompt":{"told":true},"trigger":{"told":true},' ||
        '"run_usd":{"told":true},"timeout":{"told":true},' ||
        '"max_runs":{"told":true},"delete_session":{"told":true},' ||
        '"host":{"told":true},"to":{"told":true}}')))
    FROM jobs j WHERE j.created_by = agents.id AND j.changed_by = 'owner')
  WHERE EXISTS (SELECT 1 FROM jobs j
    WHERE j.created_by = agents.id AND j.changed_by = 'owner');
  UPDATE runs SET drop_at = ended_at + 86400000
  WHERE state = 'failed' AND removed = 0 AND session_id IS NOT NULL
    AND ended_at IS NOT NULL
    AND (EXISTS (SELECT 1 FROM jobs j
        WHERE j.name = runs.job AND j.delete_session = 1)
      OR (NOT EXISTS (SELECT 1 FROM jobs j WHERE j.name = runs.job)
        AND EXISTS (SELECT 1 FROM runs o WHERE o.job = runs.job
          AND o.state = 'succeeded' AND o.removed = 1)
        AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.job = runs.job
          AND o.state = 'succeeded' AND o.removed = 0)))
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = runs.session_id
      AND (s.deleted_at IS NOT NULL OR s.turn_started_at > runs.ended_at))
    AND NOT EXISTS (SELECT 1 FROM agents a
      WHERE a.session_id = runs.session_id);
  UPDATE runs SET delete_session = (
    SELECT j.delete_session FROM jobs j WHERE j.name = runs.job)
  WHERE state IN ('starting', 'running');
  CREATE INDEX runs_drop ON runs (drop_at) WHERE drop_at IS NOT NULL;
  `,
  /*
   * 44 (1.6.8; the owner, 2026-12-23: "message autocode engineer to
   * implement that", of a way to end a run): runs.state may be `cancelled`,
   * a run that somebody ended before its time, or whose session was deleted
   * in OpenCode. SQLite cannot change a CHECK in place: the table is built
   * anew, with its rows, their row IDs (the lists go by them) and indexes.
   */
  `
  CREATE TABLE runs_new (
    id TEXT PRIMARY KEY,
    job TEXT NOT NULL,
    started_by TEXT NOT NULL,
    extra TEXT,
    session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('starting', 'running',
      'succeeded', 'failed', 'cancelled', 'skipped')),
    reason TEXT,
    result TEXT,
    cost REAL NOT NULL DEFAULT 0,
    instruction_id TEXT,
    ask_id TEXT,
    removed INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    how TEXT,
    spawn_host TEXT,
    spawned_at INTEGER,
    remove_pending INTEGER NOT NULL DEFAULT 0,
    bill_to TEXT,
    timeout_ms INTEGER,
    run_usd REAL,
    model TEXT,
    variant TEXT,
    prompt TEXT,
    turn_open INTEGER NOT NULL DEFAULT 0,
    stopped_at INTEGER,
    stop_tries INTEGER NOT NULL DEFAULT 0,
    stop_tried_at INTEGER,
    drop_at INTEGER,
    delete_session INTEGER
  );
  INSERT INTO runs_new (
    rowid, id, job, started_by, extra, session_id, state, reason, result,
    cost, instruction_id, ask_id, removed, started_at, ended_at, how,
    spawn_host, spawned_at, remove_pending, bill_to, timeout_ms, run_usd,
    model, variant, prompt, turn_open, stopped_at, stop_tries, stop_tried_at,
    drop_at, delete_session
  ) SELECT
    rowid, id, job, started_by, extra, session_id, state, reason, result,
    cost, instruction_id, ask_id, removed, started_at, ended_at, how,
    spawn_host, spawned_at, remove_pending, bill_to, timeout_ms, run_usd,
    model, variant, prompt, turn_open, stopped_at, stop_tries, stop_tried_at,
    drop_at, delete_session
  FROM runs;
  DROP TABLE runs;
  ALTER TABLE runs_new RENAME TO runs;
  CREATE INDEX runs_job ON runs (job, started_at);
  CREATE INDEX runs_state ON runs (state);
  CREATE INDEX runs_bill_to ON runs (bill_to);
  CREATE INDEX runs_turn_open ON runs (turn_open) WHERE turn_open = 1;
  CREATE INDEX runs_session ON runs (session_id);
  CREATE INDEX runs_drop ON runs (drop_at) WHERE drop_at IS NOT NULL;
  `,
  /*
   * 45 (1.6.9; seen live on 2026-12-24: the owner went on in an ended run's
   * session, and two turns of theirs were stopped as the run's work):
   * runs.taken_at, when somebody first typed into the run's session after
   * the run's end. The session is theirs from then on. Not for the sessions
   * that somebody went on in before: no record tells their turns from the
   * run's own (a run's first prompt counts as `owner` in turn_kind, and so
   * do the turns that its work begins).
   */
  `
  ALTER TABLE runs ADD COLUMN taken_at INTEGER;
  `,
  /*
   * 46 (1.6.10; the owner, 2026-12-24: "yes" to an alert once a day for
   * each model whose calls use tokens and have no price, and one for calls
   * that fail and start again): the steps with tokens and $0 by day,
   * machine (each has its own prices), model and the one they count for,
   * with the time of the last; the day on which the owner was last told of
   * a model on a machine, with that alert; and of the failing calls of a
   * job (job:NAME) or an agent on a model.
   */
  `
  CREATE TABLE unpriced (
    day TEXT NOT NULL,
    machine TEXT NOT NULL,
    model TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    steps INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, machine, model, agent_id)
  );
  CREATE TABLE unpriced_told (
    machine TEXT NOT NULL,
    model TEXT NOT NULL,
    day TEXT NOT NULL,
    alert TEXT NOT NULL,
    PRIMARY KEY (machine, model)
  );
  CREATE TABLE failing_told (
    who TEXT NOT NULL,
    model TEXT NOT NULL,
    day TEXT NOT NULL,
    alert TEXT NOT NULL,
    PRIMARY KEY (who, model)
  );
  `,
  /*
   * 47 (1.6.13; the owner, 2026-12-26: "yes", to a run that stays open while
   * a command of its own still runs): how many commands a run waits for,
   * and when the turn that left them at work ended; and when an OpenCode
   * that started after that turn said hello: the commands are gone, and
   * the run is still to be told. For a run that goes on after a compaction
   * that it ended its turn for (the owner, 2026-12-26: "b"): compact_state,
   * 1 told of one (or asked for it), 2 its turn ended for it, 3 a prompt
   * brought it on (costs.ts); compact_since, its steps since the last one,
   * while they are counted, and compact_fails, how many in a row did not
   * help. cost_told (the owner, 2026-12-26: "job runs should know about
   * their spending as they go"): the last mark of its cost that it was told;
   * cost_cap: the cap that it was told since it began with run_usd (0: none).
   * A run that was told of a compaction before the upgrade is told.
   */
  `
  ALTER TABLE runs ADD COLUMN waits INTEGER;
  ALTER TABLE runs ADD COLUMN waits_at INTEGER;
  ALTER TABLE runs ADD COLUMN waits_lost INTEGER;
  ALTER TABLE runs ADD COLUMN compact_state INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN compact_since INTEGER;
  ALTER TABLE runs ADD COLUMN compact_fails INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cost_told REAL NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN cost_cap REAL;
  UPDATE runs SET compact_state = 1 WHERE state = 'running' AND id IN
    (SELECT id FROM agents WHERE compact_notified > 0 OR compact_wanted = 1);
  `,
  /*
   * 48 (1.6.14; the owner, 2026-12-27: "yes", to a run that is told how much
   * time it has left): how far it was told (time_told: 1 half of it is over,
   * 2 three quarters, 3 the last call), and the time limit it was told since
   * it began with timeout_ms.
   */
  `
  ALTER TABLE runs ADD COLUMN time_told INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN time_limit INTEGER;
  `,
  /*
   * 49 (1.7.0; the owner, 2026-12-27: "a", to buffered messages and a reply
   * deadline): a message that is not urgent (its place in the queue: later);
   * when its sender wants an answer, whether the receiver is to be reminded
   * and was, and when that ended (an answer, a close, or the sender told),
   * with the answer's ID.
   */
  `
  ALTER TABLE messages ADD COLUMN buffered INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN answer_by INTEGER;
  ALTER TABLE messages ADD COLUMN remind INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN reminded INTEGER;
  ALTER TABLE messages ADD COLUMN answer_done INTEGER;
  ALTER TABLE messages ADD COLUMN answer_id TEXT;
  CREATE INDEX messages_answer ON messages (answer_by)
    WHERE answer_by > 0 AND answer_done IS NULL;
  ALTER TABLE queue ADD COLUMN later INTEGER NOT NULL DEFAULT 0;
  `,
  /*
   * 50 (1.8.0; the owner, 2026-12-27: "a", to batches of runs): a list of
   * texts for one job, each a run (`run_id` once it started; `dropped`: it
   * never does; `over`: its last turn too; `told`: a notice had its line). `stopped`: why the rest is
   * not started; `holds`: why nothing new starts for now, and `go_on_at`:
   * failures before that hold it no more; `offline_at`: since when its job's
   * folder is not open, `offline_told`: its starter knows; `seen`: how many
   * were over at the last look for a step to tell.
   */
  `
  CREATE TABLE batches (
    id TEXT PRIMARY KEY,
    job TEXT NOT NULL,
    started_by TEXT NOT NULL,
    how TEXT NOT NULL,
    total INTEGER NOT NULL,
    at_once INTEGER,
    usd REAL,
    tell TEXT,
    state TEXT NOT NULL DEFAULT 'working'
      CHECK (state IN ('working', 'held', 'over')),
    stopped TEXT,
    holds TEXT,
    go_on_at INTEGER,
    offline_at INTEGER,
    offline_told INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    ended_at INTEGER
  );
  CREATE INDEX batches_open ON batches (created_at) WHERE state != 'over';
  CREATE TABLE batch_runs (
    batch TEXT NOT NULL REFERENCES batches (id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    text TEXT NOT NULL,
    run_id TEXT,
    dropped INTEGER NOT NULL DEFAULT 0,
    over INTEGER NOT NULL DEFAULT 0,
    told INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (batch, n)
  );
  ALTER TABLE runs ADD COLUMN batch TEXT;
  ALTER TABLE runs ADD COLUMN batch_n INTEGER;
  `,
  /*
   * 51 (1.8.1; the owner, 2026-12-28: "ф", the "a" key in the Russian
   * layout, to "Build a small 1.8.1? Six fixes for things seen live
   * today"): runs.error_message: what OpenCode and the provider said of the
   * failed turn that ended a run. Its agent is gone by then, and its alert
   * and its starter's notice said only the error's type.
   */
  `
  ALTER TABLE runs ADD COLUMN error_message TEXT;
  `,
  /*
   * 52 (1.8.4; the owner, 2026-12-30: "to be clear, models on oficcial
   * cursor plugin stil cant use autocode toools"): of the providers whose
   * sessions may have none of Autocode's tools, those that have them in a
   * host's folder, as its plugin said (a JSON list; null: nothing said;
   * provider-tools.ts). runs.bare: whether a run was told at its start that
   * it has none (null: a run from before).
   */
  `
  ALTER TABLE hosts ADD COLUMN tool_providers TEXT;
  ALTER TABLE runs ADD COLUMN bare INTEGER;
  `,
  /*
   * 53 (1.9.0; the owner, 2026-12-31: "wake should run when it is scheduled
   * at"): agents.last_wake_at: when a prompt last carried a wake of its;
   * queue.check_outputs: what the checks of a waiting wake said, run by run
   * (check-outputs.ts; it was one text), and queue.ready_at: since when
   * nothing but its delivery is left of a waiting wake.
   * injections.delivered_at: when OpenCode put a prompt into the turn that
   * ran; runs.held_at: since when a run that gave its reply is held only by
   * something of its own that waits.
   */
  `
  ALTER TABLE agents ADD COLUMN last_wake_at INTEGER;
  ALTER TABLE injections ADD COLUMN delivered_at INTEGER;
  ALTER TABLE runs ADD COLUMN held_at INTEGER;
  ALTER TABLE queue ADD COLUMN ready_at INTEGER;
  ALTER TABLE queue RENAME COLUMN check_output TO check_outputs;
  UPDATE queue SET check_outputs = CASE
    WHEN check_cmd IS NULL AND check_outputs <> '' THEN
      json_object('left', 0, 'runs', json_array(json_object(
        'at', created_at, 'until', created_at, 'n', 1,
        'text', check_outputs)))
    END;
  UPDATE queue SET ready_at = created_at, check_instruction = NULL,
      check_sent_at = NULL
    WHERE kind = 'wake' AND check_cmd IS NULL;
  `,
]

export function schemaVersion(db: Database): number {
  return (db.query("PRAGMA user_version").get() as { user_version: number })
    .user_version
}

export function openStore(
  path: string,
  migrations: string[] = MIGRATIONS,
): Database {
  const db = new Database(path, { create: true, strict: true })
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA synchronous = NORMAL")
  db.exec("PRAGMA busy_timeout = 5000")
  db.exec("PRAGMA foreign_keys = ON")
  const current = schemaVersion(db)
  if (current > migrations.length) {
    db.close()
    throw new AutocodeError(
      "db_newer",
      `the database at ${path} is at schema ${current}, ` +
        `newer than this autocode knows (${migrations.length})`,
      500,
    )
  }
  for (let version = current; version < migrations.length; version++) {
    const sql = migrations[version] ?? ""
    try {
      db.transaction(() => {
        db.exec(sql)
        db.exec(`PRAGMA user_version = ${version + 1}`)
      })()
    } catch (err) {
      db.close()
      throw err
    }
  }
  return db
}
