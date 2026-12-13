/*
 * The demo's world, built from two files beside it. data.js (DEMO_DATA):
 * the invented agents, hosts, links and 14 days of messages between them
 * (who wrote to whom, and when). theme.js (DEMO_THEME): what those agents do
 * and say: the descriptions, the messages' subjects and texts, the Inbox,
 * the wakes' names, the jobs and the locks. The clock is the demo's Monday,
 * 09:12; the data's last day is that Monday. Every visit sees the same world:
 * a seeded generator picks what the data leaves open.
 */
window.DEMO_WORLD = function buildWorld(base) {
  'use strict';
  const D = window.DEMO_DATA;
  const MIN = 60000;
  const DAY = 864e5;
  const iso = (ms) => new Date(ms).toISOString();
  const day0 = new Date(base);
  // A clock time ("07:04", "09:08:50") of the demo's Monday, or of the day
  // so many days before it, in milliseconds.
  const ms = (clock, back = 0) => {
    const [h, m, s = 0] = clock.split(':').map(Number);
    return new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() - back, h, m, s).getTime();
  };
  const at = (clock, back = 0) => iso(ms(clock, back));
  // A time of the data: [days before the Monday, clock time].
  const when = (t) => (t ? Math.min(base, ms(t[1], t[0])) : null);
  // The day (YYYY-MM-DD) so many days before the demo's Monday.
  const day = (back) => {
    const d = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() - back);
    const two = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  };
  // Dollars of the days before today and today, oldest first.
  const week = (...usd) => usd.map((v, i) => ({ day: day(usd.length - 1 - i), usd: v }));
  // A day so many days after the demo's Monday, as people write it: "Sat 16 Jan".
  const dateIn = (days) =>
    new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
      .format(new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + days))
      .replace(',', '');
  const RUN = (job, clock, back = 0) => `${job}:${at(clock, back).slice(0, 16)}`;

  let seed = D.seed ?? 1130;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const n = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const hex = (k) => Array.from({ length: k }, () => '0123456789abcdef'[Math.floor(rnd() * 16)]).join('');
  const cents = (v) => Math.round(v * 100) / 100;
  const sum = (list) => cents(list.reduce((s, v) => s + v, 0));
  const groupOf = (id) => (id.includes('/') ? id.slice(id.indexOf('/') + 1) : id).split(':')[0];
  const leafOf = (id) => id.split(/[:/]/).pop();

  // The models' names as OpenCode lists them, and the efforts each offers.
  const MODELS = {
    'anthropic/claude-opus-5-5': ['Claude Opus 5.5', ['low', 'medium', 'high', 'xhigh', 'max']],
    'amazon-bedrock/claude-opus-5-5': ['Claude Opus 5.5', ['low', 'medium', 'high', 'xhigh', 'max']],
    'claude-agent/fable': ['Fable', ['low', 'medium', 'high', 'xhigh', 'max']],
    'openai/gpt-5': ['GPT-5', ['minimal', 'low', 'medium', 'high', 'xhigh']],
    'anthropic/claude-sonnet-5-5': ['Claude Sonnet 5.5', ['low', 'medium', 'high']],
    'anthropic/claude-haiku-5-5': ['Claude Haiku 5.5', ['low', 'medium']],
    'amazon-bedrock/claude-sonnet-5-5': ['Claude Sonnet 5.5', ['low', 'medium', 'high']],
    'anthropic/claude-opus-4-1': ['Claude Opus 4.1', ['low', 'medium', 'high']],
    'openai/gpt-5-mini': ['GPT-5 mini', ['minimal', 'low', 'medium', 'high']],
    ...(D.models ?? {}),
  };
  // OpenCode's price of a model, in dollars per million tokens (input,
  // output), and the models it calls deprecated: the model form's list shows
  // both (1.4.4).
  const PRICES = {
    'anthropic/claude-opus-5-5': [5, 25], 'amazon-bedrock/claude-opus-5-5': [5, 25],
    'anthropic/claude-sonnet-5-5': [3, 15], 'amazon-bedrock/claude-sonnet-5-5': [3, 15],
    'anthropic/claude-haiku-5-5': [1, 5], 'anthropic/claude-opus-4-1': [15, 75],
    'openai/gpt-5': [1.25, 10], 'openai/gpt-5-mini': [0.25, 2],
  };
  const DEPRECATED = new Set(['anthropic/claude-opus-4-1']);
  const modelOf = (id) => {
    if (MODELS[id]) return [id, MODELS[id][0]];
    const name = id
      .split('/')
      .pop()
      .split('-')
      .map((w) => (/^(gpt|glm|qwen)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
      .join(' ')
      .replace(/(\d) (\d)/g, '$1.$2');
    MODELS[id] = [name, ['low', 'medium', 'high']];
    return [id, name];
  };

  const h = {
    at, ms, iso, day, dateIn, RUN, base, MIN, DAY, when, n, pick, hex, cents,
    data: D, leafOf, groupOf,
    agent: (id) => D.agents.find((a) => a.id === id),
    spentToday: (id) => {
      const a = D.agents.find((x) => x.id === id);
      return a ? a.days[a.days.length - 1] : 0;
    },
  };
  const T = window.DEMO_THEME(h);
  const describe = T.describe ?? {};

  // ------------------------------------------------------------ hosts, agents
  const pids = new Map();
  const pidOf = (machine) => {
    if (!pids.has(machine)) pids.set(machine, n(1200, 92000));
    return pids.get(machine);
  };
  const hosts = D.hosts.map((x) => ({
    id: x.id,
    machine: x.machine,
    directory: x.directory,
    online: x.online,
    process_kind: x.kind,
    process_pid: pidOf(x.machine),
    shell_values: true,
    opencode_version: '2.4.5',
    plugin_version: '1.5.0-demo',
    last_seen: x.online
      ? iso(base)
      : iso(when(x.seen) ?? Math.min(base - 20 * MIN, ...D.agents.filter((a) => a.host === x.id).map((a) => when(a.active) ?? base))),
  }));

  // An agent's last message in the data: when it was last active, if the
  // data gives no time before the Monday's 09:12.
  const lastMsg = new Map();
  for (const [back, clock, from, to] of D.messages) {
    const t = ms(clock, back);
    for (const id of [from, to]) if (!(lastMsg.get(id) >= t)) lastMsg.set(id, t);
  }
  const activeOf = (a) => {
    const t = when(a.active);
    return t !== null && t < base ? t : (lastMsg.get(a.id) ?? base - n(5, 90) * MIN);
  };
  const agents = D.agents.map((a) => {
    const [model, model_name] = modelOf(a.model);
    const host = hosts.find((x) => x.id === a.host);
    const days = a.days;
    const today = days[days.length - 1] ?? 0;
    const busy = a.status === 'working';
    return {
      id: a.id,
      description: describe[a.id] ?? '',
      model,
      model_name,
      effort: a.effort ?? null,
      host: a.host,
      directory: host ? host.directory : null,
      session: `ses_${hex(12)}`,
      registered: true,
      registered_at: iso(when(a.registered) ?? base - 14 * DAY),
      last_active: busy ? iso(base) : iso(activeOf(a)),
      paused: a.status === 'paused' ? (T.paused?.[a.id] ?? (a.cap !== null && today >= a.cap ? 'cap' : 'owner')) : null,
      error:
        a.status === 'error'
          ? {
              type: T.errors?.[a.id] ?? 'provider.overloaded',
              retries: n(1, 3),
              since: iso(Math.min(activeOf(a), base - 2 * MIN)),
              next_retry: iso(base + n(20, 50) * 1000),
            }
          : null,
      cycle: busy ? [n(30, 60), n(25, 70), n(0, 59)] : null,
      busy_until: 0,
      cost: {
        today_usd: today,
        total_usd: sum(days),
        context: a.context ?? null,
        compact_at: a.compact_at ?? null,
        context_limit: a.limit ?? null,
      },
      week: week(...days.slice(-7)),
      days: week(...days),
    };
  });

  // Agents that unregistered: what they spent, spread over the days they wrote.
  const counts = new Map();
  for (const [back, , from, to] of D.messages)
    for (const id of [from, to]) {
      const c = counts.get(id) ?? new Map();
      c.set(back, (c.get(back) ?? 0) + 1);
      counts.set(id, c);
    }
  const gone = D.gone.map((g) => {
    const [model, model_name] = modelOf(T.goneModels?.[g.id]?.[0] ?? pick(D.agents).model);
    const per = counts.get(g.id) ?? new Map();
    const usdOf = (back) => cents((per.get(back) ?? 0) * (0.08 + rnd() * 0.16));
    const all = Array.from({ length: 14 }, (_, i) => usdOf(13 - i));
    const home =
      hosts.find((x) => D.agents.some((a) => a.host === x.id && groupOf(a.id) === groupOf(g.id))) ?? hosts[0];
    return {
      id: g.id,
      description: describe[g.id] ?? '',
      model,
      model_name,
      effort: T.goneModels?.[g.id]?.[1] ?? pick(['low', 'medium', 'high']),
      host: null,
      directory: home.directory,
      session: `ses_${hex(12)}`,
      registered: false,
      registered_at: null,
      last_active: iso(when(g.last)),
      paused: null,
      error: null,
      cycle: null,
      busy_until: 0,
      cost: { today_usd: 0, total_usd: sum(all), context: null, compact_at: null, context_limit: null },
      week: week(...all.slice(-7, -1), 0),
    };
  });

  // --------------------------------------------------------------- messages
  const roleOf = (id) => D.roles?.[id] ?? null;
  const kindOf = (id) =>
    id === 'owner' ? 'owner' : id.includes('/') ? 'remote' : id.startsWith('job:') ? 'job' : agents.some((a) => a.id === id) ? 'agent' : 'gone';
  /*
   * What a message is about, from who writes to whom: the owner, a job's
   * run and a linked server first, then the roles (the data's word for
   * what an end does), then whether the two share a group. A theme writes
   * templates for these topics; one it lacks falls back to team or cross.
   */
  const BY_ROLE = {
    watcher: 'moved', tester: 'ci', reviewer: 'review', writer: 'draft', researcher: 'findings',
    ops: 'machines', dashboard: 'numbers', assistant: 'errand',
  };
  const defaultTopic = (from, to) => {
    if (to === 'owner') return 'report';
    if (from === 'owner') return 'ask';
    if (kindOf(from) === 'job') return 'result';
    if (from.includes('/') || to.includes('/')) return 'handover';
    if (roleOf(from) === 'coordinator') return 'plan';
    if (roleOf(to) === 'coordinator') return 'status';
    return BY_ROLE[roleOf(from)] ?? (groupOf(from) === groupOf(to) ? 'team' : 'cross');
  };
  const topicOf = (from, to) => (T.topic ? T.topic(from, to, { roleOf, kindOf, groupOf, leafOf }) : null) ?? defaultTopic(from, to);
  // What the theme's talk falls back on, by the kind of pair that writes.
  const GENERIC = {
    team: [
      (x) => ['Status', `Where are you with ${x.doing}?`, `On it: ${x.doing}. Nothing blocks me.`],
      (x) => [`Done: ${x.mine}`, `${x.mine[0].toUpperCase() + x.mine.slice(1)} is done. Anything else from me today?`, 'Thanks. Not today.'],
      (x) => ['A question', `Before I go on with ${x.mine}: do you need anything from me first?`, 'No, go on.'],
    ],
    cross: [
      (x) => ['A hand, please', `Could you look at ${x.doing} when you have a moment? It blocks ${x.mine}.`, 'Looked: it is fixed on my side.'],
      (x) => ['FYI', `For ${x.doing}: ${x.mine} changed this morning. Nothing for you to do.`, 'Noted.'],
    ],
    report: [
      (x) => [`${x.weekday}: done`, `Done today: ${x.mine}. Nothing waits for you.`, 'Thanks.'],
      (x) => ['A decision for later', `When you have a minute: ${x.mine} can go two ways. I wait for your word.`, 'Go the safer way.'],
    ],
    ask: [
      (x) => ['This week', `This week, ${x.doing} first, please.`, 'Understood.'],
      (x) => ['A question', `How is ${x.doing} going?`, `Fine: ${x.doing} is on track.`],
    ],
    handover: [
      (x) => ['Handover', `${x.mine[0].toUpperCase() + x.mine.slice(1)} is ready on my side. Over to you.`, 'Got it, thanks.'],
      (x) => ['Status', `Where are you with ${x.doing}?`, 'Half done; tomorrow.'],
    ],
    result: [(x) => ['Result', `The run is done: ${x.doing}. Nothing failed.`, 'Thanks.']],
  };
  const TALK = { ...GENERIC, ...(T.talk ?? {}) };
  const DOING = T.doing ?? {};
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const list = D.messages.map(([back, clock, from, to, flags, state]) => ({
    t: ms(clock, back),
    from,
    to,
    reply: !!(flags & 1),
    report: !!(flags & 2),
    state: state ?? 'processed',
  }));
  list.sort((x, y) => x.t - y.t);
  const waiting = new Map();
  const turns = new Map();
  for (const m of list) {
    m.id = `m_${hex(20)}`;
    if (m.reply) {
      const asked = waiting.get(`${m.to} ${m.from}`)?.pop();
      if (asked) {
        m.subject = asked.subject.startsWith('Re: ') ? asked.subject : `Re: ${asked.subject}`;
        m.text = asked.answer;
        m.answers = asked;
        continue;
      }
    }
    const topic = topicOf(m.from, m.to);
    const talk = TALK[topic] ?? (groupOf(m.from) === groupOf(m.to) ? TALK.team : TALK.cross);
    const key = `${m.from} ${m.to}`;
    const k = turns.has(key) ? turns.get(key) + 1 : n(0, talk.length - 1);
    turns.set(key, k);
    const d = new Date(m.t);
    const x = {
      k, n, pick, from: m.from, to: m.to, fromLeaf: leafOf(m.from), toLeaf: leafOf(m.to),
      int: (lo, hi) => n(lo, hi).toLocaleString('en-US'),
      usd: (lo, hi) => (lo + rnd() * (hi - lo)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      sha: () => hex(7),
      doing: pick(DOING[m.to] ?? DOING[m.from] ?? ['the usual']),
      mine: pick(DOING[m.from] ?? DOING[m.to] ?? ['the usual']),
      weekday: DAYS[d.getDay()],
      back: Math.round((ms('00:00') - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / DAY),
    };
    if (T.more) Object.assign(x, T.more(x, m));
    const [subject, text, answer] = talk[k % talk.length](x);
    m.subject = subject;
    m.text = text;
    m.answer = answer ?? 'Noted.';
    const q = waiting.get(key) ?? [];
    q.push(m);
    waiting.set(key, q);
  }
  // The theme's own texts for chosen messages: the nth newest of a pair's.
  for (const o of T.overrides ?? []) {
    const of = list.filter((m) => m.from === o.from && m.to === o.to && !m.reply).reverse();
    const m = of[o.nth ?? 0];
    if (!m) continue;
    if (o.subject) m.subject = o.subject;
    if (o.text) m.text = o.text;
    if (o.state) m.state = o.state;
    if (o.answer) {
      const r = list.find((x) => x.answers === m);
      if (r) {
        r.subject = `Re: ${m.subject}`;
        r.text = o.answer;
      }
    }
  }
  const via = (to) => (to === 'owner' ? 'inbox' : to.includes('/') ? 'link' : rnd() < 0.75 ? 'prompt' : rnd() < 0.7 ? 'steer' : 'read');
  const messages = [
    ...list.map((m) => [m.id, iso(m.t), m.from, m.to, m.subject, m.text, m.state, m.state === 'processed' ? via(m.to) : null, m.report]),
    ...(T.notices ?? []),
  ]
    .map(([id, created, from, to, subject, text, state, how, report]) => ({
      id, created_at: created, from, to, subject, text, size: text.length, state,
      processed_via: how ?? null,
      processed_at: how ? iso(Date.parse(created) + 20000) : null,
      report: report || undefined,
    }))
    .sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at));

  // ------------------------------------------------------------------ Inbox
  const inbox = [
    ...(T.inbox ?? []),
    ...messages
      .filter((m) => m.to === 'owner' && m.state === 'queued')
      .map((m) => ({
        id: m.id, kind: 'message', report: m.report, agent: m.from, created_at: m.created_at,
        title: m.subject, body: m.text,
      })),
  ];

  // ------------------------------------------------------------------ wakes
  const durationOf = (s) => {
    const m = /^(\d+)\s*(s|m|h|d)$/.exec(s ?? '');
    return m ? Number(m[1]) * { s: 1000, m: MIN, h: 60 * MIN, d: DAY }[m[2]] : null;
  };
  // The times of a cron expression from `from` to `to`, in the page's zone.
  function cronTimes(expr, from, to) {
    const f = expr.trim().split(/\s+/);
    if (f.length !== 5) return [];
    const field = (s, lo, hi) => {
      const set = new Set();
      for (const part of s.split(',')) {
        const [r, st] = part.split('/');
        const step = st ? Number(st) : 1;
        const [a, b] = r === '*' ? [lo, hi] : r.includes('-') ? r.split('-').map(Number) : [Number(r), st ? hi : Number(r)];
        for (let v = a; v <= b; v += step) set.add(v);
      }
      return set;
    };
    const [mi, ho, dm, mo, dw] = [field(f[0], 0, 59), field(f[1], 0, 23), field(f[2], 1, 31), field(f[3], 1, 12), field(f[4], 0, 7)];
    if (dw.has(7)) dw.add(0);
    const out = [];
    const days = Math.ceil((to - from) / DAY) + 1;
    for (let b = days; b >= -1; b--) {
      const d = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() - b);
      if (!dm.has(d.getDate()) || !mo.has(d.getMonth() + 1) || !dw.has(d.getDay())) continue;
      for (const hh of [...ho].sort((x, y) => x - y))
        for (const mm of [...mi].sort((x, y) => x - y)) {
          const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime();
          if (t >= from && t < to) out.push(t);
        }
    }
    return out;
  }
  const lastActive = new Map(agents.map((a) => [a.id, Date.parse(a.last_active)]));
  // a trigger's dates come as days after the Monday: {D+1} is Tuesday
  const dated = (trigger) => trigger.replace(/\{D([+-]\d+)\}/g, (_, k) => day(-Number(k)));
  for (const a of D.agents) for (const w of a.wakes ?? []) w.trigger = dated(w.trigger);
  const wakes = [];
  for (const a of D.agents) {
    const own = a.wakes ?? [];
    const named = T.wakes?.[a.id] ?? [];
    const agent = agents.find((x) => x.id === a.id);
    const weekUsd = agent.week.reduce((s, b) => s + b.usd, 0);
    own.forEach((w, i) => {
      const [name, text, check, limit, by] = named[i] ?? [`wake-${i + 1}`, 'Go on with the next open item.'];
      const born = Date.parse(agent.registered_at);
      const set = Math.min(base - 2 * MIN, born + n(2, 40) * MIN);
      const trig = w.trigger.replace(/\s+until .*$/, '');
      let fired = null;
      let due = 0;
      const since = Math.max(set, base - 7 * DAY);
      let m;
      if ((m = /^every (\S+)/.exec(trig))) {
        const step = durationOf(m[1]) ?? 60 * MIN;
        due = Math.floor((base - since) / step);
        const lastDue = set + Math.floor((base - set) / step) * step;
        fired = lastDue > set ? lastDue - (w.check ? n(0, 3) * step : 0) : null;
      } else if ((m = /^cron "([^"]+)"/.exec(trig))) {
        const times = cronTimes(m[1], since, base);
        due = times.length;
        fired = times.length ? times[times.length - 1] : null;
      } else if (/^idle /.test(trig)) {
        due = /repeat/.test(trig) ? n(8, 90) : n(1, 7);
        fired = lastActive.get(a.id) - n(5, 60) * MIN;
      } else if (/^fire-only/.test(trig)) {
        due = n(0, 2);
        fired = due ? base - n(2, 30) * 60 * MIN : null;
      }
      if (fired !== null && fired <= set) fired = null;
      const runs = w.check ? Math.min(due, Math.max(due ? 1 : 0, Math.round(due * (0.03 + rnd() * 0.17)))) : due;
      const perTurn = Math.max(0.04, Math.min(3, weekUsd / Math.max(8, runs * 3)));
      const usd = cents(runs * perTurn);
      wakes.push({
        agent: a.id,
        name,
        trigger: w.trigger,
        text,
        check: w.check ? (check ?? 'scripts/check.sh') : null,
        check_timeout: limit ?? null,
        set_by: by ?? a.id,
        updated_at: iso(set),
        last_fired_at: fired === null ? null : iso(fired),
        week: {
          usd,
          turns: runs,
          due,
          skipped: due - runs,
          reload_usd: cents(usd * ((/^cron/.test(trig) ? 0.46 : /^idle/.test(trig) ? 0.17 : 0.24) + (((name.length * 7 + runs) % 9) - 4) * 0.02)),
        },
        passes: null,
      });
    });
  }

  // ------------------------------------------------------------- jobs, runs
  const job = (spec) => {
    const owner = spec.host ? null : agents.find((a) => a.id === spec.near) ?? agents[0];
    const hostId = spec.host ?? owner.host;
    const hx = hosts.find((x) => x.id === hostId);
    const [model, model_name] = modelOf(spec.model ?? owner?.model ?? agents[0].model);
    return {
      name: spec.name, description: spec.description, host: hostId, machine: hx.machine, directory: hx.directory,
      model, model_name, variant: spec.variant ?? null, agent: null, prompt: spec.prompt,
      trigger: spec.trigger, to: spec.to, timeout: spec.timeout ?? '15m', run_usd: spec.run_usd ?? 1,
      created_by: spec.by ?? null, delete_session: true,
    };
  };
  const jobs = (T.jobs ?? []).map(job);
  const DELETED_JOBS = Object.fromEntries((T.deletedJobs ?? []).map((s) => [s.name, job(s)]));
  function runPrompt(j, run) {
    const who =
      run.by === 'owner' ? 'the owner' : run.by === 'schedule' ? 'its schedule' : run.by === 'ask' ? 'an ask' : `agent ${run.by}`;
    const to = ['owner', 'schedule', 'ask'].includes(run.by) ? j.to : run.by;
    const parts = [j.prompt];
    if (run.text) parts.push(`Added by ${who}:\n${run.text.split('\n').map((l) => `> ${l}`).join('\n')}`);
    parts.push(
      `— You are the run ${run.id} of job ${run.job}, started by Autocode. End it with ` +
        'autocode_me action=finish result=<your result>; the result goes to ' +
        `${to === 'owner' ? 'the owner' : to}.`,
    );
    return parts.join('\n\n');
  }
  // [job, started, minutes, by, state, cost, result, reason, session kept, text]
  const runList = [...(T.runs ?? [])];
  for (const j of jobs) {
    if (runList.some((r) => r[0] === j.name)) continue;
    const m = /^cron "([^"]+)"/.exec(j.trigger);
    if (!m) continue;
    const times = cronTimes(m[1], base - 7 * DAY, base).slice(-3);
    const said = T.runResults?.[j.name] ?? ['Done. Nothing new since the last run.'];
    times.forEach((t, i) =>
      runList.push([j.name, t, n(2, 9), 'schedule', 'succeeded', cents(j.run_usd * (0.08 + rnd() * 0.4)), said[(times.length - 1 - i) % said.length], null, false, null]),
    );
  }
  const runs = runList
    .map(([name, started, took, by, state, cost, result, reason, kept, text]) => {
      const j = jobs.find((x) => x.name === name) ?? DELETED_JOBS[name];
      const id = `${name}:${iso(started).slice(0, 16)}`;
      return {
        id, job: name, by, state, started: iso(started), ended: iso(started + took * MIN),
        model: j.model, model_name: j.model_name, variant: j.variant, cost, result, reason,
        session_kept: kept, text, prompt: runPrompt(j, { id, job: name, by, text }),
      };
    })
    .sort((x, y) => Date.parse(y.started) - Date.parse(x.started));
  const jobCosts = jobs
    .filter((j) => !j.name.includes(':'))
    .map((j) => {
      const mine = runs.filter((r) => r.job === j.name);
      const per = Array.from({ length: 7 }, (_, i) =>
        cents(mine.filter((r) => r.started.slice(0, 10) === iso(ms('12:00', 6 - i)).slice(0, 10)).reduce((s, r) => s + r.cost, 0)),
      );
      return { agent: `job:${j.name}`, job: j.name, since: 14, today: per[6], total: cents(sum(per) * 1.6), week: week(...per) };
    })
    .filter((r) => r.total > 0);

  // ------------------------------------------------------------------ links
  const links = (D.servers ?? []).map((s) => {
    const last = messages.find((m) => m.from.startsWith(`${s.id}/`) || m.to.startsWith(`${s.id}/`));
    return {
      server: s.id, url: `http://${s.id}:4848`, state: 'ok',
      created_at: iso(when(s.linked) ?? base - 14 * DAY), contact_at: last ? last.created_at : iso(base - 40 * MIN),
      error: null, error_at: null, retry_at: null, waiting: 0,
    };
  });

  // ---------------------------------------------------------------- history
  const hist = [...(T.history ?? [])];
  const recent = base - 6 * 60 * MIN;
  for (const m of messages) {
    const t = Date.parse(m.created_at);
    if (t < recent || m.from === 'autocode') continue;
    if (agents.some((a) => a.id === m.from)) hist.push([m.created_at, 'message.sent', m.from, { id: m.id, to: m.to, subject: m.subject }]);
    if (m.from.includes('/') && agents.some((a) => a.id === m.to))
      hist.push([m.created_at, 'message.received', m.to, { id: m.id, from: m.from, to: m.to, size: m.size }]);
  }
  for (const w of wakes) {
    if (!w.last_fired_at || Date.parse(w.last_fired_at) < base - 12 * 60 * MIN) continue;
    hist.push([w.last_fired_at, 'wake.fired', w.agent, { wake: w.name, by: 'schedule' }]);
    hist.push([iso(Date.parse(w.last_fired_at) + 2000), 'turn.started', w.agent, { by: `wake ${w.name}` }]);
  }
  /*
   * The model fallback (1.5.0): each model's substitute, and the outage that
   * it bridges. The agent whose turns failed on the model that is down runs
   * on the substitute meanwhile; Autocode marked the model down and opened
   * one alert.
   */
  const F = T.fallback ?? { rows: [] };
  const fallbacks = F.rows.map((r) => ({
    model: r.model, substitute: r.substitute, shift: r.shift ?? 0, effort: r.effort ?? null, down: null,
  }));
  const fall = F.down && fallbacks.find((r) => r.model === F.down.model);
  const leaver = fall && agents.find((a) => a.id === F.down.agent && a.model === fall.model);
  if (leaver) {
    const { error, fails } = F.down;
    // a second after the last failure: the switch, the model down, the alert, the retry
    const after = (ms) => iso(Date.parse(fails.at(-1)) + ms);
    const since = after(1000);
    const why = 'the provider is overloaded; try again later';
    fall.down = { since: after(1100), by: 'autocode', error };
    fails.forEach((t, k) => {
      hist.push([t, 'agent.error', leaver.id, { type: error, message: why }]);
      if (k < fails.length - 1) hist.push([iso(Date.parse(t) + 60000), 'retry.sent', leaver.id, { retry: k + 1, error }]);
    });
    const [model, model_name] = modelOf(fall.substitute);
    Object.assign(leaver, { home_model: leaver.model, home_effort: leaver.effort, away_since: since, model, model_name });
    hist.push([since, 'agent.model', leaver.id, {
      model, effort: leaver.effort, was_model: leaver.home_model, was_effort: leaver.home_effort,
      by: 'fallback', home: leaver.home_model, error,
    }]);
    hist.push([after(1100), 'model.down', leaver.id, { model: fall.model, substitute: fall.substitute, by: 'autocode', error }]);
    hist.push([after(2000), 'retry.sent', leaver.id, { retry: fails.length, error }]);
    const alert = {
      id: 'in_0f6d2b8a41c95e7d3a20', kind: 'alert', agent: null, created_at: after(1200),
      title: `Model ${fall.model} is down (${error}): its agents go on with ${fall.substitute}`,
      body:
        `The turns of ${leaver.id} failed ${fails.length} times in a row on ${fall.model}. Each agent on it moves ` +
        'when a turn of its own fails, and goes back between turns once the model is up again: an agent tries ' +
        'its own model after agent.fallback_return (0: never by itself), and a turn that works on it marks it ' +
        'up. This alert closes then. To end it by hand: Mark Up in Model Fallback on the Settings tab, or ' +
        `\`autocode fallback up ${fall.model}\`.`,
    };
    inbox.unshift(alert);
    fall.alert = alert.id;
    hist.push([after(1200), 'inbox.opened', null, { kind: 'alert', title: alert.title }]);
  }
  for (const a of agents) {
    if (a.paused === 'cap') hist.push([a.last_active, 'cap.reached', a.id, { spent: a.cost.today_usd, cap: D.agents.find((x) => x.id === a.id).cap }]);
    if (a.paused) hist.push([a.last_active, 'agent.paused', a.id, { by: a.paused }]);
    if (a.error) {
      hist.push([a.error.since, 'agent.error', a.id, { type: a.error.type, message: 'the provider is overloaded; try again later' }]);
      hist.push([iso(Date.parse(a.error.since) + 60000), 'retry.sent', a.id, { retry: 1, error: a.error.type }]);
    }
  }
  for (const i of inbox)
    if (['approval', 'permission', 'question'].includes(i.kind) && !i.closed_at)
      hist.push([i.created_at, 'ask.opened', i.agent, { kind: i.kind, id: i.id, routed: i.routed }]);
  for (const r of runs) {
    if (Date.parse(r.started) < base - 24 * 60 * MIN) continue;
    const by = r.by === 'schedule' || r.by === 'owner' ? null : r.by;
    hist.push([r.started, 'run.started', by, { job: r.job, by: r.by }]);
    hist.push([r.ended, 'run.finished', by, { run: r.id, state: r.state, usd: r.cost }]);
  }
  for (const l of links) hist.push([l.created_at, 'link.added', null, { server: l.server, url: l.url }]);
  for (const x of hosts)
    if (!x.online) hist.push([x.last_seen, 'host.offline', agents.find((a) => a.host === x.id)?.id ?? null, { machine: x.machine }]);
  const history = hist
    .sort((x, y) => Date.parse(y[0]) - Date.parse(x[0]))
    .map(([whenAt, kind, id, data], k) => {
      const a = agents.find((x) => x.id === id);
      return { id: 100000 - k, at: whenAt, kind, agent: id, host: a ? a.host : null, session: a ? a.session : null, data };
    });

  // --------------------------------------------------------------- settings
  const defs = {
    'agent.min_interval': ['duration', 'Delivery', '1m', 'at most one injection per session this often'],
    'agent.max_tool_wait': ['duration', 'Delivery', '5m', 'the longest a tool waits inside a turn'],
    'agent.question_mode': ['mode', 'Asks', 'ask', 'questions go to the owner (ask), are answered at once (auto_answer), or go to agent:<id> or job:<name>', ['ask', 'auto_answer']],
    'agent.auto_answer_text': ['text', 'Asks', 'Act according to your best judgement and safe practices to achieve my goals.', 'the answer given under agent.question_mode auto_answer'],
    'agent.permission_mode': ['mode', 'Asks', 'ask', 'permission prompts go to the owner (ask), are allowed once (allow), or go to agent:<id> or job:<name>', ['ask', 'allow']],
    'agent.approval_mode': ['mode', 'Asks', 'ask', 'approvals go to the owner (ask), are approved at once (allow), or go to agent:<id> or job:<name>', ['ask', 'allow']],
    'agent.wake_mode': ['enum', 'Wakes and Jobs', 'allow', 'periodic wakes an agent sets (every, cron, idle): set at once, with nobody asked (allow), an approval of the owner first (ask), or refused (deny)', ['ask', 'allow', 'deny']],
    'agent.job_mode': ['enum', 'Wakes and Jobs', 'ask', 'jobs an agent sets: an approval of the owner first (ask), set at once (allow), or refused (deny)', ['ask', 'allow', 'deny']],
    'agent.check_timeout': ['duration', 'Wakes and Jobs', '60s', "a wake's check is stopped after this long"],
    'agent.check_timeout_max': ['duration', 'Wakes and Jobs', '10m', 'the longest time a wake may ask for its own check'],
    'agent.check_output': ['int', 'Wakes and Jobs', 2000, "characters of a check's output put into the prompt"],
    'agent.compact_at': ['compact', 'Session', '50% max 500000', "compact between turns past this context size: tokens, a percentage of the window (with max N, at most N tokens), or off; thresholds for models may follow, the first that matches the agent's model holds (50% max 500000, */gpt-6.2-*=250000)"],
    'agent.expire_after': ['duration', 'Session', '14d', "unregister an agent this long after its session's last turn (0: never)"],
    'agent.daily_usd': ['usd', 'Costs', 'off', "the agent's cap per day, in dollars, or off"],
    'agent.cap_warn': ['percent', 'Costs', '90%', 'warn the agent at this share of a cap'],
    'agent.retry_interval': ['duration', 'Retries', '1m', 'wait this long after a failed turn before a retry prompt'],
    'agent.retry_attempts': ['int', 'Retries', 0, 'the most retries of failed turns in a row (0: no limit)'],
    'agent.filter_recovery': ['enum', 'Retries', 'retry compact', "a reply the provider's content filter blocked: a retry, then a compaction and a retry (retry compact), one retry (retry), or none (off)", ['retry compact', 'retry', 'off']],
    'agent.fallback': ['enum', 'Model Fallback', 'on', "when the agent's model keeps failing: go on with the model's substitute from the table Model Fallback (on), or stay and be retried (off)", ['on', 'off']],
    'agent.fallback_after': ['int', 'Model Fallback', 3, 'failed turns in a row on a model before the agent goes on with its substitute'],
    'agent.fallback_return': ['duration', 'Model Fallback', '30m', "try the agent's own model again this long after it left it (0: never by itself, only once the model is marked up)"],
    'server.timezone': ['timezone', null, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', "the server's time zone (days for caps, the default for cron)"],
    'server.listen': ['listen', null, 'localhost,tailscale:4848', 'addresses and port to listen on (used at start)'],
    'server.history_days': ['int', null, 30, 'days of history kept'],
    'server.host_expire_after': ['duration', null, '1d', 'forget a host this long after it went offline (0: never)'],
    'server.report_close_after': ['duration', null, '7d', 'close a report in the Inbox this long after it came (0: never)'],
    'server.active_threshold': ['duration', null, '3h', 'an agent counts as active this long after its last activity (0: every agent does)'],
  };
  const settings = {
    defs: Object.fromEntries(
      Object.entries(defs).map(([key, [kind, topic, def, help, values]]) => [
        key,
        { kind, scope: key.startsWith('agent.') ? 'agent' : 'server', topic, default: def, help, values: values ?? null },
      ]),
    ),
    server: T.settings?.server ?? { 'agent.expire_after': '30d', 'server.host_expire_after': '7d' },
    rules: T.settings?.rules ?? [],
    agents: [
      ...D.agents.filter((a) => a.cap !== null && a.cap !== undefined).map((a) => ({ agent: a.id, key: 'agent.daily_usd', value: a.cap })),
      ...(T.settings?.agents ?? []),
    ],
  };

  // What OpenCode lists on the machine (its models, with their names, efforts,
  // prices and states): the model form's lists, and the models a job may take.
  const models = Object.keys(MODELS)
    .sort()
    .map((id) => ({
      id, name: MODELS[id][0], efforts: MODELS[id][1],
      price: PRICES[id] ? { input: PRICES[id][0], output: PRICES[id][1] } : null,
      status: DEPRECATED.has(id) ? 'deprecated' : null,
    }));

  return {
    server: { id: D.server, version: '1.5.0-demo' },
    hosts, agents, gone, inbox, messages, locks: T.locks ?? [], wakes, jobs, runs, jobCosts, runPrompt, links,
    history, settings, models, fallbacks,
    follow: T.follow ?? {},
    subagents: T.subagents ?? {},
    shares: T.shares ?? {},
    runNotes: T.runNotes ?? {},
    examples: T.examples ?? null,
  };
};

