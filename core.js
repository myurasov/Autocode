/*
 * The demo's core: its clock, the texts' formats (the web UI's own: times,
 * IDs, spend, context), the rules the invented world follows (statuses,
 * settings, wakes) and a small simulation that keeps it moving. Nothing here
 * talks to a server, and nothing is kept after the page closes.
 */
(() => {
  'use strict';

  // The demo's clock: Monday of the current week, 09:12, then real seconds.
  const REAL0 = Date.now();
  const BASE = (() => {
    const d = new Date(REAL0);
    const back = (d.getDay() + 6) % 7;
    return new Date(
      d.getFullYear(), d.getMonth(), d.getDate() - back, 9, 12, 0,
    ).getTime();
  })();
  const now = () => BASE + (Date.now() - REAL0);
  const iso = (ms) => new Date(ms).toISOString();

  const W = window.DEMO_WORLD(BASE);

  // What the page shows and what was typed: kept in memory only.
  const ui = {
    dark: true,
    signedIn: true,
    route: { path: 'agents', query: {}, part: '' },
    notice: {},
    filter: {},
    boxes: { reports: true, costsGone: true },
    folds: new Set(),
    opened: new Set(),
    panels: {},
    forms: { wake: {}, send: {}, job: { delete_session: true, to: 'owner', timeout: '1h', run_usd: 'off' } },
    fields: {},
    sort: {},
    more: {},
    editing: null,
    // the Jobs tab (1.4.0): the job whose row is open (its name, '#deleted'
    // for the deleted jobs' runs, or ''), the run open in it, and the address
    // whose ?job= and ?run= led there (a link leads once)
    jobs: { open: '', run: '', ledJob: null, ledRun: null },
    days: null,
    rule: null,
    own: null,
    newOwn: { agent: '', key: 'agent.daily_usd', value: '' },
    // the Agents tab (1.5.0): the agent whose settings show under its row
    settingsFor: null,
    // the Model Fallback form (1.5.0): a new row, or the row being changed
    fallback: { editing: null, model: '', substitute: '', shift: '0', effort: '' },
    updatedAt: Date.now(),
    flash: null,
  };

  // ---------------------------------------------------------------- texts

  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

  // An ISO time in the viewer's zone, as the web UI writes it:
  // 23-Nov-26 09:12:03 PT.
  function localTime(value) {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const parts = new Intl.DateTimeFormat('en-US', {
      year: '2-digit', month: 'short', day: '2-digit', hour: '2-digit',
      minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      timeZoneName: 'shortGeneric',
    }).formatToParts(d);
    const part = (type) => parts.find((p) => p.type === type)?.value ?? '';
    return (
      `${part('day')}-${part('month')}-${part('year')} ` +
      `${part('hour')}:${part('minute')}:${part('second')} ` +
      part('timeZoneName')
    );
  }
  // A time as a date, a clock and its zone, each kept whole.
  const timeHtml = (value) => {
    const [date, clock, ...zone] = localTime(value).split(' ');
    return [date, clock, zone.join(' ')]
      .filter(Boolean)
      .map((p) => `<span>${esc(p)}</span>`)
      .join(' ');
  };
  const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  function dayText(day) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day);
    return m ? `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1].slice(2)}` : day;
  }
  const costText = (usd) => `$${Number(usd).toFixed(2)}`;
  const versionText = (v) => (v ? (/^\d/.test(v) ? `v${v}` : v) : '');
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  function tokensShort(n) {
    if (n < 1000) return String(n);
    const k = Math.round(n / 1000);
    if (k < 1000) return `${k}K`;
    if (n <= 1000000) return '1M';
    return `${(n / 1000000).toFixed(1)}M`;
  }
  // How long from now: "in 40s", "in 9m", "in 1h 5m", "in 1d 1h"; "now".
  function leftText(ms) {
    if (ms <= 0) return 'now';
    const s = Math.ceil(ms / 1000);
    if (s < 60) return `in ${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `in ${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `in ${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
    const d = Math.floor(h / 24);
    return `in ${d}d${h % 24 ? ` ${h % 24}h` : ''}`;
  }
  function waitText(ms) {
    const s = Math.ceil(ms / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
    const m = Math.floor((s % 3600) / 60);
    return `${Math.floor(s / 3600)}h${m ? ` ${m}m` : ''}`;
  }
  const FOLD_CHARS = 200;
  const folded = (text) =>
    text.length <= FOLD_CHARS ? text : `${text.slice(0, FOLD_CHARS).trimEnd()}…`;
  const valueText = (v) =>
    v === true ? 'on' : v === false ? 'off' : v == null ? '' : String(v);

  // An ID's parts, each kept whole, with a place to break between them.
  const parts = (list) =>
    list.map((p) => `<span class="id-part">${esc(p)}</span>`).join('<wbr>');
  const idHtml = (id) => parts(id ? String(id).split(/(?<=[:_])/) : []);
  const agentIdHtml = (id) =>
    parts(id ? String(id).split(/(?<=[^\p{L}\p{N}])/u) : []);
  // A folder or a check: it may break after ":", "/" and "_".
  function breaksHtml(text, after = ':/_') {
    const set = after.replace(/[\\\]^-]/g, '\\$&');
    return String(text ?? '')
      .split(new RegExp(`(?<=[${set}])`))
      .map(esc)
      .join('<wbr>');
  }
  // The server of SERVER/AGENT, an agent of a linked server; '' for a local ID.
  const serverOf = (id) => {
    const at = String(id).indexOf('/');
    return at > 0 ? String(id).slice(0, at) : '';
  };
  // An agent's ID as a link to its row on the Agents tab. An agent of a
  // linked server is not on this server's Agents tab: plain text.
  const agentLink = (id, plain = false, gone = false) => {
    const text = plain
      ? `<span class="agent-id">${agentIdHtml(id)}</span>`
      : `<code class="agent-id">${agentIdHtml(id)}</code>`;
    const server = serverOf(id);
    if (server)
      return `<span class="id-plain" title="An agent of the server ${esc(server)}">${text}</span>`;
    return (
      `<a class="id-link" href="#/agents?agent=${encodeURIComponent(id)}${
        gone ? '&unregistered=1' : ''
      }" title="Show on the Agents page">${text}</a>`
    );
  };
  const hostLink = (id) =>
    `<a class="id-link" href="#/hosts?host=${encodeURIComponent(id)}" ` +
    `title="Show on the Hosts page"><code>${idHtml(id)}</code></a>`;
  // owner, autocode and schedule are words; anything else is an agent.
  const who = (id) =>
    ['owner', 'autocode', 'schedule'].includes(id)
      ? `<span class="agent-id">${agentIdHtml(id)}</span>`
      : agentLink(id);
  // A model as provider/model, the provider in grey; its effort (the
  // model's variant) after a grey @ (1.4.0): provider/model@effort.
  function modelHtml(model, effort = null) {
    const at = model.lastIndexOf('/');
    const provider = at < 0 ? '' : model.slice(0, at + 1);
    return (
      `<code><span class="provider muted">${breaksHtml(provider, '/-')}</span>` +
      `<wbr><span class="slug">${breaksHtml(model.slice(at + 1), '-')}</span>` +
      (effort ? `<span class="at muted">@</span><span class="effort">${esc(effort)}</span>` : '') +
      '</code>'
    );
  }
  // A model with its effort as its cell shows them, for sorting by it.
  const modelShown = (model, effort) => (model ? (effort ? `${model}@${effort}` : model) : '');

  /*
   * A small markdown: paragraphs with their line breaks, lists, bold and
   * code, which is what the invented messages use.
   */
  function markdown(text) {
    const inline = (s) =>
      esc(s)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    const blocks = String(text ?? '').split(/\n{2,}/);
    const html = blocks.map((block) => {
      const lines = block.split('\n');
      const out = [];
      let list = null;
      const flush = () => {
        if (list) out.push(`<ul>${list.map((l) => `<li>${l}</li>`).join('')}</ul>`);
        list = null;
      };
      let para = [];
      const flushPara = () => {
        if (para.length) out.push(`<p>${para.join('<br>')}</p>`);
        para = [];
      };
      for (const line of lines) {
        const item = /^[-*] (.*)$/.exec(line);
        if (item) {
          flushPara();
          (list ??= []).push(inline(item[1]));
        } else {
          flush();
          para.push(inline(line));
        }
      }
      flush();
      flushPara();
      return out.join('');
    });
    return `<div class="md">${html.join('')}</div>`;
  }

  // -------------------------------------------------------------- the world

  const agentOf = (id) => W.agents.find((a) => a.id === id);
  const hostOf = (id) => W.hosts.find((h) => h.id === id);
  const isAsk = (i) => ['question', 'permission', 'approval'].includes(i.kind);
  const kindOf = (i) => (i.kind === 'message' && i.report ? 'report' : i.kind);
  const openAsks = (id) =>
    W.inbox.filter((i) => isAsk(i) && !i.closed_at && i.agent === id);
  // What waits for the owner: the open items that are not reports.
  const waiting = () =>
    W.inbox.filter((i) => !i.closed_at && kindOf(i) !== 'report').length;

  // A pattern with "*" for anything, as a test of a whole ID.
  const glob = (p) =>
    new RegExp(
      `^${p.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`,
    );
  // What a filter field holds: a list of parts of IDs; each matches
  // anywhere in an ID unless it starts or ends with "*".
  function matches(pattern, id) {
    const list = String(pattern ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (!list.length) return true;
    return list.some((p) =>
      glob(`${p.startsWith('*') ? '' : '*'}${p}${p.endsWith('*') ? '' : '*'}`).test(
        String(id),
      ),
    );
  }
  // A rule's pattern: whole IDs, "*" for anything.
  const ruleMatches = (pattern, id) =>
    String(pattern)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .some((p) => glob(p).test(id));

  // A setting's value for an agent, and where it comes from.
  function resolve(agent, key) {
    const s = W.settings;
    const own = s.agents.find((r) => r.agent === agent && r.key === key);
    if (own) return { value: own.value, from: 'a per-agent override' };
    // the first rule that matches counts, whole: a later one adds nothing
    const n = s.rules.findIndex((r) => ruleMatches(r.match, agent));
    if (n >= 0 && key in s.rules[n].values)
      return { value: s.rules[n].values[key], from: `rule ${n + 1} (${s.rules[n].match})` };
    if (key in s.server) return { value: s.server[key], from: 'set for all agents' };
    return { value: s.defs[key].default, from: 'built-in default' };
  }
  // An agent's daily cap in dollars, or null without one.
  function capOf(agent) {
    const v = resolve(agent, 'agent.daily_usd').value;
    const n = Number(String(v).replace(/^\$/, ''));
    return v === 'off' || !Number.isFinite(n) || n <= 0 ? null : n;
  }

  // Whether an agent's turn runs now: a burst started by something, or its
  // own round of work and rest.
  function working(a) {
    if (a.paused || a.error) return false;
    const t = now();
    if (t < a.busy_until) return true;
    if (!a.cycle) return false;
    const [work, rest, phase] = a.cycle;
    return ((t - BASE) / 1000 + phase) % (work + rest) < work;
  }
  function statusOf(a) {
    if (a.registered === false) return 'unregistered';
    if (!hostOf(a.host)?.online) return 'offline';
    if (a.paused) return 'paused';
    if (a.error) return 'error';
    if (openAsks(a.id).length) return 'waiting';
    return working(a) ? 'working' : 'idle';
  }
  const dotClass = (status) =>
    ({ working: 'ok', idle: 'idle', paused: 'warn', offline: 'off', error: 'err' })[status] ?? '';

  let entry = 200000;
  // A line of History.
  function log(kind, agent, data = {}) {
    const a = typeof agent === 'string' ? agentOf(agent) : agent;
    W.history.unshift({
      id: ++entry, at: iso(now()), kind, agent: a ? a.id : null,
      host: a ? a.host : null, session: a ? a.session : null, data,
    });
  }
  const hex = (n) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  // A message between agents, the owner and Autocode.
  function send(from, to, subject, text, state = 'queued', via = null) {
    const m = {
      id: `m_${hex(20)}`, created_at: iso(now()), from, to, subject, text,
      size: text.length, state, processed_via: via,
      processed_at: via ? iso(now()) : null,
    };
    W.messages.unshift(m);
    if (from !== 'autocode') log('message.sent', agentOf(from), { id: m.id, to, subject });
    // an agent of a linked server: that server takes it at once
    const server = serverOf(to);
    const link = W.links.find((l) => l.server === server);
    if (link) {
      m.state = 'processed';
      m.processed_via = 'link';
      m.processed_at = m.created_at;
      link.state = 'ok';
      link.contact_at = m.created_at;
      log('message.forwarded', agentOf(from), { id: m.id, to, server });
    }
    return m;
  }
  // Something for the owner's Inbox.
  function inboxOpen(kind, agent, title, body, more = {}) {
    // a message to the owner is on the Messages tab too, under the same ID
    const id =
      kind === 'message' ? send(agent, 'owner', title, body).id : `in_${hex(20)}`;
    const item = { id, kind, agent, created_at: iso(now()), title, body, ...more };
    W.inbox.unshift(item);
    log('inbox.opened', agent, { kind: kindOf(item), title });
    return item;
  }
  // A turn of an agent that lasts so many seconds.
  function burst(a, seconds, why) {
    if (!a || a.paused || a.error) return;
    away(a);
    a.why = why;
    a.busy_until = Math.max(a.busy_until, now() + seconds * 1000);
  }

  /*
   * The model fallback (1.5.0): a turn on a model that is marked down fails,
   * and the agent goes on with the model's substitute at once; the failed
   * turn is retried there. Not for an agent whose agent.fallback is off.
   */
  const LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  function shiftEffort(effort, row) {
    if (!effort) return row.effort;
    const at = LADDER.indexOf(effort);
    if (at < 0 || !row.shift) return effort;
    return LADDER[Math.max(1, Math.min(LADDER.length - 1, at + row.shift))];
  }
  function away(a) {
    const row = W.fallbacks.find((r) => r.model === a.model && r.down);
    if (!row || resolve(a.id, 'agent.fallback').value === 'off') return;
    const error = row.down.error ?? 'provider.overloaded';
    log('agent.error', a, { type: error, message: 'the provider is overloaded; try again later' });
    const was = { model: a.model, effort: a.effort };
    if (!a.home_model) Object.assign(a, { home_model: a.model, home_effort: a.effort, away_since: iso(now()) });
    a.model = row.substitute;
    a.model_name = W.models.find((m) => m.id === row.substitute)?.name ?? null;
    a.effort = shiftEffort(a.effort, row);
    log('agent.model', a, {
      model: a.model, effort: a.effort, was_model: was.model, was_effort: was.effort,
      by: 'fallback', home: a.home_model, error,
    });
    log('retry.sent', a, { retry: 1, error });
  }
  // An agent goes back to its own model and effort (between turns).
  function home(a) {
    if (!a.home_model) return;
    const was = { model: a.model, effort: a.effort };
    a.model = a.home_model;
    a.model_name = W.models.find((m) => m.id === a.model)?.name ?? null;
    a.effort = a.home_effort ?? null;
    delete a.home_model;
    delete a.home_effort;
    delete a.away_since;
    log('agent.model', a, { model: a.model, effort: a.effort, was_model: was.model, was_effort: was.effort, by: 'fallback', back: true });
  }
  const shortName = (key) => key.replace(/^(server|agent)\./, '');

  // ------------------------------------------------------------- triggers

  const UNIT = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  function duration(text) {
    const m = /^(\d+)\s*([smhd])$/.exec(String(text).trim());
    return m ? Number(m[1]) * UNIT[m[2]] : null;
  }
  function cronField(expr, value, min, max) {
    return expr.split(',').some((part) => {
      const [range, step = '1'] = part.split('/');
      let [lo, hi] = range === '*' ? [min, max] : range.split('-').map(Number);
      if (hi === undefined) hi = part.includes('/') ? max : lo;
      if (![lo, hi, Number(step)].every(Number.isFinite)) return false;
      return value >= lo && value <= hi && (value - lo) % Number(step) === 0;
    });
  }
  // The first minute after `from` that a cron expression names (60 days on).
  function cronNext(expr, from) {
    const f = expr.trim().split(/\s+/);
    if (f.length !== 5) return null;
    const d = new Date(from);
    d.setSeconds(0, 0);
    for (let n = 0; n < 60 * 24 * 60; n++) {
      d.setMinutes(d.getMinutes() + 1);
      const dom = cronField(f[2], d.getDate(), 1, 31);
      const dow =
        cronField(f[4], d.getDay(), 0, 7) || (d.getDay() === 0 && cronField(f[4], 7, 0, 7));
      const days = f[2] !== '*' && f[4] !== '*' ? dom || dow : dom && dow;
      if (
        days &&
        cronField(f[0], d.getMinutes(), 0, 59) &&
        cronField(f[1], d.getHours(), 0, 23) &&
        cronField(f[3], d.getMonth() + 1, 1, 12)
      )
        return d.getTime();
    }
    return null;
  }
  const TRIGGER_HINT =
    'every 30m [until 2027-03-01], at 09:00, cron "0 9 * * 1-5", ' +
    'idle 30m, fire-only';
  /*
   * A trigger as its kind and numbers; null when it is none of Autocode's.
   * `set` is when the wake was set: every and in count from then.
   */
  function parseTrigger(trigger, set) {
    let text = String(trigger).trim();
    let until = null;
    const end = / until (\S+(?: \d\d:\d\d)?)$/.exec(text);
    if (end) {
      const day = /^\d{4}-\d\d-\d\d$/.test(end[1]);
      until = Date.parse(day ? `${end[1]}T23:59:59` : end[1].replace(' ', 'T'));
      if (!Number.isFinite(until)) return null;
      text = text.slice(0, end.index);
    }
    let m;
    if (text === 'fire-only' || text === 'fire-only once')
      return until ? null : { kind: 'fire' };
    if ((m = /^every (\S+)$/.exec(text)) && duration(m[1]))
      return { kind: 'every', ms: duration(m[1]), until };
    if ((m = /^idle (\S+)( repeat)?$/.exec(text)) && duration(m[1]))
      return { kind: 'idle', ms: duration(m[1]), repeat: !!m[2], until };
    if ((m = /^cron "([^"]+)"$/.exec(text)) && cronNext(m[1], set))
      return { kind: 'cron', expr: m[1], until };
    if (until) return null;
    if ((m = /^in (\S+)$/.exec(text)) && duration(m[1]))
      return { kind: 'once', at: set + duration(m[1]) };
    if ((m = /^at (\d\d):(\d\d)$/.exec(text))) {
      const d = new Date(set);
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      if (d.getTime() <= set) d.setDate(d.getDate() + 1);
      return { kind: 'once', at: d.getTime() };
    }
    if ((m = /^at (\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)$/.exec(text))) {
      const t = Date.parse(`${m[1]}T${m[2]}:00`);
      return Number.isFinite(t) && t > set ? { kind: 'once', at: t } : null;
    }
    return null;
  }
  // When a wake falls due next: { next } a time, { due } if its session
  // stays idle, or neither.
  function nextOf(w, t = now()) {
    const set = Date.parse(w.updated_at);
    const p = parseTrigger(w.trigger, set);
    if (!p) return {};
    let next = null;
    if (p.kind === 'every') next = set + (Math.floor((t - set) / p.ms) + 1) * p.ms;
    if (p.kind === 'cron') next = cronNext(p.expr, t);
    if (p.kind === 'once') next = p.at > t ? p.at : null;
    if (p.kind === 'idle') {
      const a = agentOf(w.agent);
      if (!a || statusOf(a) !== 'idle') return {};
      let due = Date.parse(a.last_active) + p.ms;
      if (due <= t) {
        if (!p.repeat) return {};
        due += Math.ceil((t - due) / p.ms + 0.0001) * p.ms;
      }
      return p.until && due > p.until ? {} : { due };
    }
    if (next && p.until && next > p.until) next = null;
    return next ? { next } : {};
  }

  // ------------------------------------------------------------ simulation

  // What an answered ask leads to, by its ID: the invented story goes on.
  const follow = {};

  /*
   * The story says what follows its asks as data: by the answer
   * (approve, reject, an option's name, or answer for a question), the
   * seconds of work, the locks it releases, the messages it sends, a wake
   * it sets and a report; {option} and {said} stand for the answer.
   */
  function planOf(spec) {
    return (item, answer) => {
      const a = agentOf(item.agent);
      if (!a) return;
      const option = answer.option ?? null;
      const said = Object.values(answer.answer ?? {}).join('; ');
      const step =
        answer.decision === 'reject'
          ? spec.reject
          : (option && spec[option]) || spec.approve || spec.answer;
      if (!step) return;
      const fill = (s) => String(s).replaceAll('{option}', option ?? '').replaceAll('{said}', said);
      const seconds = step.seconds ?? 15;
      burst(a, seconds, `the ${item.kind} was answered`);
      later(seconds, () => {
        for (const lock of step.release ?? []) release(lock, a.id);
        for (const [to, subject, text] of step.send ?? []) send(a.id, to, fill(subject), fill(text));
        if (step.wake) setWake(a.id, step.wake[0], step.wake[1], fill(step.wake[2]), a.id);
        if (step.report) inboxOpen('message', a.id, fill(step.report[0]), fill(step.report[1]), { report: true });
      });
    };
  }
  for (const [id, spec] of Object.entries(W.follow ?? {})) follow[id] = planOf(spec);

  const timers = [];
  // So many seconds from now (of the demo's clock).
  function later(seconds, work) {
    timers.push({ at: now() + seconds * 1000, work });
  }

  function setWake(agent, name, trigger, text, by, check = null, limit = null) {
    const old = W.wakes.findIndex((w) => w.agent === agent && w.name === name);
    const wake = {
      agent, name, trigger, text, check, check_timeout: limit, set_by: by,
      updated_at: iso(now()), last_fired_at: null,
      week: { usd: 0, turns: 0, due: 0, skipped: 0 },
    };
    if (old >= 0) W.wakes[old] = wake;
    else {
      // beside the agent's other wakes
      const at = W.wakes.map((w) => w.agent).lastIndexOf(agent);
      W.wakes.splice(at < 0 ? W.wakes.length : at + 1, 0, wake);
    }
    log('wake.set', agentOf(agent), { wake: name, trigger, by });
    return wake;
  }

  // An agent's hold on a lock, or its place in the queue, ends; the next in
  // the queue gets the place. It says which it was.
  function release(name, agent, by = null) {
    const lock = W.locks.find((l) => l.name === name);
    if (!lock) return null;
    const held = lock.holders.findIndex((h) => h.agent === agent);
    if (held < 0) {
      lock.queue = lock.queue.filter((q) => q.agent !== agent);
      lock.queue.forEach((q, i) => (q.position = i + 1));
      log('lock.left', agentOf(agent), { lock: name, by: by ?? agent });
      if (by)
        send('autocode', agent, `lock "${name}": out of the queue`,
          `The owner took you out of the queue of "${name}".`);
    } else {
      lock.holders.splice(held, 1);
      log('lock.released', agentOf(agent), { lock: name, by: by ?? agent });
      if (by)
        send('autocode', agent, `lock "${name}" released by the owner`,
          `The owner released your hold on "${name}": stop using what it guarded, or acquire it again.`);
      const next = lock.queue.shift();
      if (next) {
        lock.queue.forEach((q, i) => (q.position = i + 1));
        const until = now() + 2 * 3600000;
        lock.holders.push({ agent: next.agent, expires: iso(until) });
        log('lock.acquired', agentOf(next.agent), { lock: name, ttl: '2h' });
        send('autocode', next.agent, `lock "${name}" granted`,
          `You hold "${name}" until ${localTime(iso(until)).split(' ')[1].slice(0, 5)}. Renew it before then, or release it when you are done.`);
      }
    }
    if (!lock.holders.length && !lock.queue.length)
      W.locks.splice(W.locks.indexOf(lock), 1);
    return held < 0 ? 'queued' : 'held';
  }

  // A turn's spend and context grow while it runs; a cap may pause its agent.
  function spend(a, seconds) {
    const big = a.model.includes('opus') ? 3 : a.model.includes('haiku') ? 0.4 : 1;
    const usd = Math.round(seconds * 0.9 * big * (0.6 + Math.random() * 0.8)) / 100;
    a.cost.today_usd = Math.round((a.cost.today_usd + usd) * 100) / 100;
    a.cost.total_usd = Math.round((a.cost.total_usd + usd) * 100) / 100;
    a.week[a.week.length - 1].usd = a.cost.today_usd;
    // the agent's own days (the Costs tab's Days and Turns read them)
    if (a.days?.length) a.days[a.days.length - 1].usd = a.cost.today_usd;
    a.cost.context += Math.round(seconds * (220 + Math.random() * 260));
    a.steps = (a.steps ?? 0) + 1;
    const cap = capOf(a.id);
    if (cap !== null && a.cost.today_usd > cap && !a.paused && !a.cap_override) {
      a.paused = 'cap';
      log('cap.reached', a, { spent: a.cost.today_usd, cap });
      log('agent.paused', a, { by: 'cap' });
      inboxOpen('alert', a.id,
        `${a.id} reached its daily cap (${costText(a.cost.today_usd)} of ${costText(cap)})`,
        "It is paused until tomorrow (the server's zone), or until you raise agent.daily_usd or resume it.");
    }
  }

  // The messages that wait for an agent reach it once it can take them.
  function deliver() {
    const byAgent = new Map();
    for (const m of W.messages)
      if (m.state === 'queued' && m.to !== 'owner')
        byAgent.set(m.to, [...(byAgent.get(m.to) ?? []), m]);
    for (const [id, list] of byAgent) {
      const a = agentOf(id);
      if (!a) {
        for (const m of list) m.state = 'dropped';
        continue;
      }
      const status = statusOf(a);
      if (status !== 'idle' && status !== 'working') continue;
      const via = status === 'working' ? 'steer' : 'prompt';
      for (const m of list) {
        m.state = 'processed';
        m.processed_via = via;
        m.processed_at = iso(now());
      }
      if (via === 'prompt') {
        log('injection.sent', a, { wakes: [], messages: list.length });
        burst(a, 14 + list.length * 4, `${count(list.length, 'message')}`);
      }
    }
  }

  // One second of the world.
  let second = 0;
  function tick() {
    const t = now();
    second += 1;
    for (let i = timers.length - 1; i >= 0; i--)
      if (timers[i].at <= t) timers.splice(i, 1)[0].work();

    for (const a of W.agents) {
      // a failed turn is retried: the third retry goes through
      if (a.error && !a.paused && Date.parse(a.error.next_retry) <= t) {
        a.error.retries += 1;
        log('retry.sent', a, { retry: a.error.retries, error: a.error.type });
        if (a.error.retries >= 3) {
          a.error = null;
          log('agent.recovered', a, { after: '3 retries' });
          burst(a, 26, 'retry 3');
        } else a.error.next_retry = iso(t + 60000);
      }
      // a cap's pause ends with a higher cap
      if (a.paused === 'cap') {
        const cap = capOf(a.id);
        if (cap === null || a.cost.today_usd <= cap) {
          a.paused = null;
          log('cap.lifted', a, { cap: cap ?? 'off' });
          log('agent.resumed', a, { by: 'cap' });
        }
      }
      const status = statusOf(a);
      if (a.seen && a.seen !== status) {
        if (status === 'working')
          log('turn.started', a, { by: a.why ?? (a.cycle ? 'its work goes on' : 'prompt') });
        if (a.seen === 'working') {
          const interrupted = status === 'paused' && a.paused === 'stop-all';
          log('turn.ended', a, {
            outcome: interrupted ? 'interrupted' : 'succeeded', steps: a.steps ?? 1,
          });
          a.steps = 0;
          a.why = null;
          if (interrupted) a.busy_until = 0;
          // a long session is compacted between turns
          if (!interrupted && a.cost.compact_at && a.cost.context > a.cost.compact_at) {
            log('session.compact.noticed', a, { context: a.cost.context, compact_at: a.cost.compact_at });
            const before = a.cost.context;
            a.cost.context = Math.round(a.cost.compact_at * (0.11 + Math.random() * 0.04));
            log('session.compacted', a, { before, after: a.cost.context, compact_at: a.cost.compact_at });
          }
        }
      }
      a.seen = status;
      if (status === 'working') {
        a.last_active = iso(t);
        if (second % 5 === 0) spend(a, 5);
      }
    }
    for (const h of W.hosts) if (h.online) h.last_seen = iso(t);

    // the wakes that fall due while the page is open
    for (const w of [...W.wakes]) {
      if (w.soon === undefined) w.soon = nextOf(w, t).next ?? null;
      if (!w.soon || w.soon > t) continue;
      const a = agentOf(w.agent);
      const status = a ? statusOf(a) : 'offline';
      const once = parseTrigger(w.trigger, Date.parse(w.updated_at))?.kind === 'once';
      w.soon = once ? null : (nextOf(w, t + 1000).next ?? null);
      if (!a || !['idle', 'working'].includes(status)) continue;
      w.week.due += 1;
      // a check passes only where the world says what it prints
      if (w.check && !w.passes) {
        w.week.skipped += 1;
        log('wake.skipped', a, { wake: w.name, check: 'exit 1' });
        continue;
      }
      if (w.check) log('wake.due', a, { wake: w.name, check: 'exit 0', output: w.passes });
      w.last_fired_at = iso(t);
      w.week.turns += 1;
      log('wake.fired', a, { wake: w.name, by: 'schedule' });
      burst(a, 30, `wake ${w.name}`);
      if (once) W.wakes.splice(W.wakes.indexOf(w), 1);
    }
    deliver();
  }

  // ------------------------------------------- costs by kind and by cause

  /*
   * What the Costs tab shows beyond each agent's spend: the spend by kind
   * (cache writes, cache reads, input, output), by day and by what started
   * the turns. All of it is derived from the agent's own numbers and ID, the
   * same each time, so that the parts add up to what the row says.
   */
  const cents = (n) => Math.round(n * 1e4) / 1e4;
  // A number from 0 to 1 that a text always gives.
  function part(text, salt) {
    let h = 2166136261 ^ (salt * 2654435761);
    for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return ((h >>> 0) % 10007) / 10007;
  }
  /*
   * How a row's dollars divide by kind: shares that add up to 1. A job's run
   * is a fresh session, which writes its cache and reads little of it; an
   * agent that wakes rarely finds its cache cold and writes it again; one
   * that works all day mostly reads it.
   */
  function kindShares(id, cause) {
    if (cause === 'warming') return { write: 0.06, read: 0.94, input: 0, output: 0 };
    // a compaction's own cost has no kinds: Uncategorized
    if (cause === 'compaction' || cause === 'earlier') return { write: 0, read: 0, input: 0, output: 0 };
    const job = id.startsWith('job:') || cause === 'run';
    const often = W.wakes.some((w) => w.agent === id && /^(every|idle)/.test(w.trigger));
    const write = (job ? 0.44 : often ? 0.13 : 0.3) + 0.16 * part(id, 1) + 0.05 * part(cause, 2);
    const output = (job ? 0.2 : 0.09) + 0.14 * part(id, 3) + 0.04 * part(cause, 4);
    const input = (job ? 0.07 : 0.02) + 0.06 * part(id, 5);
    // what is left is read from the cache: at least a little, also for a job
    const read = Math.max(job ? 0.05 : 0.2, 1 - write - output - input);
    const sum = write + output + input + read;
    return { write: write / sum, read: read / sum, input: input / sum, output: output / sum };
  }
  const SUBAGENTS = W.subagents ?? {};
  // What a turn costs on average, per agent: from its wakes where it has any.
  function perTurnOf(id) {
    const own = W.wakes.filter((w) => w.agent === id && w.week.turns > 0);
    const usd = own.reduce((n, w) => n + w.week.usd, 0);
    const turns = own.reduce((n, w) => n + w.week.turns, 0);
    return turns ? Math.max(0.12, usd / turns) : 0.3 + 0.8 * part(id, 6);
  }
  // The runs whose cost counts for a row: an agent's own jobs' runs, or for a
  // job's row the runs that no agent's job started.
  const runsOf = (row) =>
    W.runs.filter((r) => (row.job ? r.job === row.job : r.job.startsWith(`${row.agent}:`)));
  const dayOfIso = (at) => iso(Date.parse(at) - new Date(Date.parse(at)).getTimezoneOffset() * 60000).slice(0, 10);

  /*
   * A row's days, newest first: its last 7 days as the row has them, and the
   * days before those back to its first day, which share what its total has
   * beyond the week (more on the weekdays that the week spent more on).
   */
  const earlier = new Map();
  function daysOf(row) {
    // the agents' days of spend come with the data
    if (row.days) return [...row.days].reverse().filter((d, i) => i < 7 || d.usd > 0);
    if (!earlier.has(row.agent)) {
      const week = row.week;
      const rest = row.all_usd - week.reduce((n, b) => n + b.usd, 0);
      const first = Date.parse(`${week[0].day}T12:00:00Z`);
      const count = Math.max(0, Math.min(40, row.since - week.length));
      const days = [];
      if (rest >= 0.005 && count) {
        const mean = week.reduce((n, b) => n + b.usd, 0) / week.length;
        const weight = Array.from({ length: count }, (_, i) => {
          const same = week[(week.length - 1 - (i % 7) + 7 * 9) % week.length]?.usd ?? 0;
          return (same + mean * 0.04) * (0.7 + 0.6 * part(row.agent, 20 + i));
        });
        const sum = weight.reduce((n, w) => n + w, 0) || 1;
        let left = Math.round(rest * 100) / 100;
        for (let i = 0; i < count; i++) {
          const usd = i === count - 1 ? left : Math.min(left, Math.round(((rest * weight[i]) / sum) * 100) / 100);
          left = Math.round((left - usd) * 100) / 100;
          days.push({ day: new Date(first - (i + 1) * 864e5).toISOString().slice(0, 10), usd });
        }
      }
      earlier.set(row.agent, days.filter((d) => d.usd > 0));
    }
    return [...row.week].reverse().concat(earlier.get(row.agent));
  }

  // What started a row's turns, with each cause's share of its dollars.
  function causeShares(row) {
    if (row.job) return { run: 1 };
    const id = row.agent;
    const week = row.week.reduce((n, b) => n + b.usd, 0);
    const wakes = W.wakes.filter((w) => w.agent === id).reduce((n, w) => n + w.week.usd, 0);
    const runs = runsOf(row).reduce((n, r) => n + r.cost, 0);
    const jobs = W.jobs.some((j) => j.to === id);
    const asks = W.inbox.some((i) => i.agent === id && isAsk(i));
    const share = {
      wake: W.shares?.[id]?.wake ?? (week > 0 ? Math.min(0.82, wakes / week) : 0),
      owner: W.shares?.[id]?.owner ?? 0.03 + 0.07 * part(id, 7),
      compaction: 0.015 + 0.03 * part(id, 8),
      warming: 0.02 + 0.04 * part(id, 9),
      job: jobs ? 0.04 + 0.04 * part(id, 10) : 0,
      ask: asks ? 0.03 + 0.05 * part(id, 11) : 0,
      retry: W.shares?.[id]?.retry ?? 0.004 * Math.round(3 * part(id, 12)),
      run: row.all_usd > 0 ? Math.min(0.3, runs / row.all_usd) : 0,
    };
    const used = Object.values(share).reduce((n, v) => n + v, 0);
    // the rest came with messages; an agent with little of it left shares
    if (used > 0.92) for (const k of Object.keys(share)) share[k] *= 0.92 / used;
    share.message = 1 - Object.values(share).reduce((n, v) => n + v, 0);
    return share;
  }
  const PER_TURN = { wake: 1, message: 0.6, owner: 1.5, compaction: 1.1, job: 0.5, ask: 0.45, retry: 0.3 };
  const RELOAD = { wake: 1, message: 0.7, owner: 0.5, job: 0.9, ask: 0.8, retry: 1.3 };
  // A split of so many dollars: by kind, with its parts.
  function splitOf(row, usd, cause) {
    const id = row.agent;
    const k = kindShares(id, cause);
    const reload = cause === 'warming' || cause === 'compaction' || cause === 'run' ? 0 : (0.16 + 0.2 * part(id, 13)) * (RELOAD[cause] ?? 1);
    return {
      usd: cents(usd),
      cache_write_usd: cents(usd * k.write),
      cache_read_usd: cents(usd * k.read),
      input_usd: cents(usd * k.input),
      output_usd: cents(usd * k.output),
      subagents_usd: cents(['wake', 'message', 'owner'].includes(cause) ? usd * (SUBAGENTS[id] ?? 0) : 0),
      reload_usd: cents(Math.min(0.9, reload) * usd),
    };
  }
  // The causes of a row over so many dollars, largest first.
  function causesOf(row, usd) {
    const turn = perTurnOf(row.agent);
    return Object.entries(causeShares(row))
      .map(([cause, share]) => {
        const sum = usd * share;
        const turns = PER_TURN[cause] ? Math.max(sum >= 0.005 ? 1 : 0, Math.round(sum / (turn * PER_TURN[cause]))) : 0;
        // cache warming's requests are its steps; a run's steps are its own
        const steps = cause === 'warming' ? Math.round(sum / 0.011) : Math.max(turns, Math.round(sum * 9.4));
        return { cause, turns, steps, ...splitOf(row, sum, cause) };
      })
      .filter((c) => c.usd >= 0.005)
      .sort((a, b) => b.usd - a.usd);
  }
  // Several splits or causes added up.
  const SPLIT_KEYS = ['usd', 'cache_write_usd', 'cache_read_usd', 'input_usd', 'output_usd', 'subagents_usd', 'reload_usd', 'warming_usd', 'runs_usd', 'turns'];
  function splitSum(list) {
    const sum = {};
    for (const key of SPLIT_KEYS) sum[key] = cents(list.reduce((n, x) => n + (x[key] ?? 0), 0));
    return sum;
  }
  // A row's split over so many dollars: its causes added up.
  function splitFor(row, usd, runs) {
    const causes = causesOf(row, usd);
    const sum = splitSum(causes);
    sum.warming_usd = causes.find((c) => c.cause === 'warming')?.usd ?? 0;
    sum.runs_usd = runs ?? causes.find((c) => c.cause === 'run')?.usd ?? 0;
    return sum;
  }
  // A sum shared out by weights, to four decimals: the parts add up to it.
  function shared(sum, weights) {
    const all = weights.reduce((n, w) => n + w, 0);
    return weights.map((w) => (all > 0 ? cents((sum * w) / all) : 0));
  }
  /*
   * A row of the Costs tab in full: its days in the period (the last `period`
   * days, or all), each with its split, the period's split and its causes.
   * The period's numbers are shared out over its days by their dollars, a
   * little more on one day and less on another.
   */
  function costDetails(row, period) {
    const all = daysOf(row);
    const from = period
      ? new Date(Date.parse(`${all[0].day}T12:00:00Z`) - (period - 1) * 864e5).toISOString().slice(0, 10)
      : '';
    const listed = all.filter((d) => d.day >= from && d.usd > 0);
    const usd = listed.reduce((n, d) => n + d.usd, 0);
    /*
     * The oldest agents are older than the record of what a dollar went to
     * and what started a turn: their first two days have a total only. Such
     * a day shows dashes, and the Turns table ends with "Not Recorded".
     */
    const before = new Set(!row.job && row.since >= 16 ? all.slice(-2).map((d) => d.day) : []);
    const days = listed.filter((d) => !before.has(d.day));
    const known = days.reduce((n, d) => n + d.usd, 0);
    const split = splitFor(row, known);
    const ran = new Map();
    for (const r of runsOf(row)) ran.set(dayOfIso(r.started), (ran.get(dayOfIso(r.started)) ?? 0) + r.cost);
    // each number's share of a day: the day's dollars, moved by up to a fifth
    const parts = {};
    const KEYS = ['cache_write_usd', 'cache_read_usd', 'input_usd', 'output_usd', 'subagents_usd', 'reload_usd', 'warming_usd'];
    KEYS.forEach((key, k) => {
      parts[key] = shared(split[key], days.map((d) => d.usd * (0.8 + 0.4 * part(row.agent + d.day, 40 + k))));
    });
    return {
      usd: cents(usd),
      unrecorded: usd - known >= 0.005 ? cents(usd - known) : 0,
      days: days.map((d, i) => {
        const day = { usd: d.usd, turns: known > 0 ? Math.max(row.job ? 0 : 1, Math.round((split.turns * d.usd) / known)) : 0 };
        for (const key of KEYS) day[key] = parts[key][i];
        // the kinds are parts of the day's dollars: never more than they are
        const kinds = day.cache_write_usd + day.cache_read_usd + day.input_usd + day.output_usd;
        if (kinds > d.usd) for (const key of KEYS.slice(0, 4)) day[key] = cents((day[key] * d.usd) / kinds);
        for (const key of KEYS.slice(4)) day[key] = Math.min(day[key], d.usd);
        day.runs_usd = row.job ? d.usd : Math.min(d.usd, ran.get(d.day) ?? 0);
        return { day: d.day, usd: d.usd, steps: Math.max(day.turns, 1, Math.round(d.usd * 9.4)), split: day };
      }).concat(
        listed.filter((d) => before.has(d.day)).map((d) => ({ day: d.day, usd: d.usd, steps: Math.max(1, Math.round(d.usd * 9.4)), split: null })),
      ),
      split,
      causes: causesOf(row, known),
    };
  }

  window.AC = {
    BASE, now, iso, W, ui, tick, later, serverOf, costDetails, splitSum, runsOf,
    esc, localTime, timeHtml, dayText, costText, versionText, count,
    tokensShort, leftText, waitText, folded, FOLD_CHARS, valueText, idHtml,
    agentIdHtml, breaksHtml, agentLink, hostLink, who, modelHtml, modelShown, markdown,
    agentOf, hostOf, isAsk, kindOf, openAsks, waiting, matches, ruleMatches,
    resolve, shortName, home, LADDER,
    capOf, statusOf, dotClass, log, send, inboxOpen, burst, hex,
    parseTrigger, nextOf, TRIGGER_HINT, setWake, release, follow, deliver,
  };
})();
