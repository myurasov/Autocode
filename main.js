/*
 * The demo's shell: the tabs and their addresses (#/agents?agent=...), what
 * each button does to the invented world, and the timer that keeps the page
 * current. Every action changes this page's memory only.
 */
(() => {
  'use strict';
  const AC = window.AC;
  const {
    W, ui, now, iso, esc, count, costText, valueText, agentOf, hostOf, isAsk,
    kindOf, statusOf, log, send, burst, parseTrigger, TRIGGER_HINT,
  } = AC;
  const { natural, sortState } = AC.sort;

  const TABS = [
    'hosts', 'agents', 'graph', 'inbox', 'messages', 'locks', 'wakes', 'jobs',
    'costs', 'history', 'settings', 'help',
  ];
  const TITLE = (t) => t[0].toUpperCase() + t.slice(1);
  const $ = (id) => document.getElementById(id);

  // A result (or a failure) beside a page's buttons.
  const note = (where, text, bad = false) => {
    ui.notice[where] = { text, bad };
  };
  // A value kept under a path of the page's state ("forms.wake.name").
  function setAt(model, value) {
    const path = model.split('.');
    let at = ui;
    for (const part of path.slice(0, -1)) at = at[part] ??= {};
    at[path.at(-1)] = value;
  }
  // What was typed for a setting, as its kind of value.
  function coerce(def, typed) {
    const s = String(typed).trim();
    if (def.kind === 'int' && /^\d+$/.test(s)) return Number(s);
    if (def.kind === 'usd') {
      const n = Number(s.replace(/^\$/, ''));
      return s !== '' && Number.isFinite(n) && n > 0 ? n : 'off';
    }
    return s;
  }
  const item = (id) => W.inbox.find((i) => i.id === id);
  const typed = (i, name) => String(AC.valueAt(AC.field(i, name)) ?? '').trim();
  // The message a closed Inbox item came as counts as read there.
  function readInInbox(id) {
    const m = W.messages.find((x) => x.id === id);
    if (m && m.state === 'queued') {
      m.state = 'processed';
      m.processed_via = 'inbox';
      m.processed_at = iso(now());
    }
  }
  // An ask gets its answer; its agent goes on.
  function settle(i, answer) {
    i.closed_at = iso(now());
    i.state = 'answered';
    i.by = 'owner';
    i.answer = answer;
    log('ask.answered', i.agent, { kind: i.kind, id: i.id, by: 'owner' });
    note('inbox', `Answered ${i.kind} from ${i.agent}.`);
    if (AC.follow[i.id]) AC.follow[i.id](i, answer);
    else burst(agentOf(i.agent), 16, `the ${i.kind} was answered`);
  }
  function closeItem(i) {
    i.closed_at = iso(now());
    i.state = 'closed';
    log('inbox.closed', i.agent, { id: i.id });
    readInInbox(i.id);
  }
  const itemText = (i) =>
    !i.agent
      ? `the ${kindOf(i)}`
      : `the ${kindOf(i)} ${i.kind === 'message' ? 'from' : 'about'} ${i.agent}`;
  const RESULTS = {};
  // A model's name as OpenCode's list has it, when the list has the model.
  const modelName = (id) => W.models.find((m) => m.id === id)?.name ?? null;
  /*
   * What the agent's machine answers to Model...'s Set: why it refuses (a
   * host that is not connected, a model its folder does not list, an effort
   * the model does not offer), or '' when it sets them.
   */
  function modelRefusal(a, model, effort) {
    if (!hostOf(a.host)?.online)
      return `the host of ${a.id} (${a.host}) is not connected: its OpenCode does not run, or the agent's folder is not open in it`;
    if (model && !/^[^/\s]+\/\S+$/.test(model)) return 'the model is provider/model, like openai/gpt-5';
    if (/\s/.test(effort)) return 'the effort is a name of at most 100 characters, like high';
    const name = model || a.model;
    const listed = W.models.find((m) => m.id === name);
    if (!listed) return `OpenCode does not list the model ${name} in this folder`;
    if (effort && !listed.efforts.includes(effort))
      return `the model ${name} does not offer the effort ${effort}; it offers: ${listed.efforts.join(', ')}`;
    return '';
  }

  const act = {
    refresh() {
      ui.updatedAt = Date.now();
    },
    sort({ table, key }) {
      const s = sortState(table);
      ui.sort[table] =
        s.key === key
          ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
          : { key, dir: natural(table, key) };
    },
    more({ key }) {
      ui.more[key] = (ui.more[key] ?? 25) + 25;
    },
    fold({ key }) {
      if (!ui.folds.delete(key)) ui.folds.add(key);
    },
    open({ key }) {
      if (!ui.opened.delete(key)) ui.opened.add(key);
    },
    theme() {
      ui.dark = !ui.dark;
    },
    'sign-out'() {
      ui.signedIn = false;
    },
    'sign-in'() {
      ui.signedIn = true;
    },
    'clear-filter'({ key }) {
      ui.filter[key] = '';
    },

    // ----- agents
    'stop-all'() {
      const ok = confirm(
        'Stop all agents?\n\nEvery agent is paused (nothing is typed into its ' +
          'session) and every running turn is interrupted. Resume All resumes them.',
      );
      if (!ok) return;
      let paused = 0;
      let interrupted = 0;
      for (const a of W.agents) {
        if (statusOf(a) === 'working') interrupted += 1;
        if (a.paused) continue;
        a.paused = 'stop-all';
        paused += 1;
        log('agent.paused', a, { by: 'stop-all' });
      }
      note('agents', `Stop All paused ${count(paused, 'agent')} and interrupted ${count(interrupted, 'session')}.`);
    },
    'resume-all'() {
      let resumed = 0;
      for (const a of W.agents)
        if (a.paused === 'stop-all') {
          a.paused = null;
          resumed += 1;
          log('agent.resumed', a, { by: 'resume-all' });
        }
      note('agents', resumed ? `Resumed ${count(resumed, 'agent')}.` : 'No agent was paused by Stop All.');
    },
    pause({ id }) {
      const a = agentOf(id);
      a.paused = 'owner';
      log('agent.paused', a, { by: 'owner' });
      note('agents', `Paused ${id}.`);
    },
    resume({ id }) {
      const a = agentOf(id);
      if (a.paused === 'cap') a.cap_override = true;
      a.paused = null;
      log('agent.resumed', a, { by: 'owner' });
      note('agents', `Resumed ${id}.`);
    },
    retry({ id }) {
      const a = agentOf(id);
      log('retry.requested', a, { by: 'owner', error: a.error?.type });
      a.error = null;
      log('agent.recovered', a, { after: 'a retry of the owner' });
      burst(a, 26, 'retry');
      note('agents', `Retrying ${id}.`);
    },
    rotate({ id }) {
      const ok = confirm(
        `Give ${id} a new token?\n\nThe plugin hands the new token to the ` +
          "agent's session; the old token stops working at once.",
      );
      if (!ok) return;
      log('token.rotated', agentOf(id), { by: 'owner' });
      note('agents', `${id} has a new token.`);
    },
    unregister({ id }) {
      if (!confirm(`Unregister ${id}?\n\nIts session keeps running, without the agent ID.`))
        return;
      const a = agentOf(id);
      log('agent.unregistered', a, { by: 'owner' });
      W.agents.splice(W.agents.indexOf(a), 1);
      W.gone.push({ ...a, registered: false, paused: null, error: null, cycle: null, busy_until: 0 });
      W.wakes = W.wakes.filter((w) => w.agent !== id);
      for (const l of [...W.locks])
        if (l.holders.some((h) => h.agent === id) || l.queue.some((q) => q.agent === id))
          AC.release(l.name, id);
      for (const i of W.inbox)
        if (i.agent === id && isAsk(i) && !i.closed_at) {
          i.closed_at = iso(now());
          i.state = 'gone';
          i.by = 'autocode';
          i.answer = { text: 'its agent unregistered' };
        }
      if (ui.editing === id) ui.editing = null;
      if (ui.model?.id === id) ui.model = null;
      if (ui.settingsFor === id) ui.settingsFor = null;
      note('agents', `Unregistered ${id}.`);
    },
    'edit-desc'({ id }) {
      ui.editing = id;
      ui.draft = agentOf(id).description;
      ui.focus = 'agent-desc';
    },
    'save-desc'() {
      const a = agentOf(ui.editing);
      if (!a) return;
      a.description = String(ui.draft ?? '').trim();
      ui.editing = null;
      note('agents', `Saved the description of ${a.id}.`);
    },
    'cancel-desc'() {
      ui.editing = null;
    },
    /*
     * A click (or Enter) on an agent's Model cell (1.5.0; the Model... button
     * before): opens the form under the agent's row, or closes it when it is
     * this agent's that is open. The agent's machine is asked for OpenCode's
     * models first; an agent whose host is not connected cannot be set.
     */
    'toggle-model'({ id }) {
      if (ui.model?.busy) return;
      if (ui.model?.id === id) {
        ui.model = null;
        return;
      }
      const a = agentOf(id);
      if (!a || a.registered === false) return;
      const f = { id, model: a.model ?? '', effort: a.effort ?? '', error: '', mode: 'reading', why: '' };
      ui.model = f;
      setTimeout(() => {
        if (ui.model !== f) return;
        if (!hostOf(a.host)?.online) {
          f.mode = 'unable';
          f.why = `the host of ${a.id} (${a.host}) is not connected: its OpenCode does not run, or the agent's folder is not open in it`;
        } else {
          f.mode = 'listed';
          // an effort the model does not offer is no effort
          if (!W.models.find((m) => m.id === f.model)?.efforts.includes(f.effort)) f.effort = '';
        }
        render('action');
        // the focus goes into the form: to Model, or to Close (a list keeps
        // no focus through a redraw, so it is put there once, here)
        document.querySelector(f.mode === 'unable' ? 'tr.model-form button' : 'tr.model-form #agent-model')?.focus({ preventScroll: true });
      }, 350);
    },
    // The Settings button of an agent's row (1.5.0): its settings under the row.
    'toggle-settings'({ id }) {
      ui.settingsFor = ui.settingsFor === id ? null : id;
    },
    // Cancel and Escape: not while Set waits (a refusal shows in the form).
    'cancel-model'() {
      if (!ui.model?.busy) ui.model = null;
    },
    /*
     * Set: the model and effort as typed; an empty Model keeps the agent's,
     * an empty Effort is none. The agent's machine sets them in OpenCode a
     * moment later: then the row shows them, or the form the refusal.
     */
    'set-model'({ id }) {
      const f = ui.model;
      if (!f || f.busy || f.id !== id || f.mode === 'reading' || !f.model) return;
      const a = agentOf(id);
      const model = String(f.model ?? '').trim();
      const effort = String(f.effort ?? '').trim();
      f.busy = true;
      f.error = '';
      delete ui.notice.agents;
      setTimeout(() => {
        f.busy = false;
        const why = modelRefusal(a, model, effort);
        if (ui.model !== f) {
          if (why) note('agents', why, true);
        } else if (why) f.error = why;
        if (!why) {
          const was = { model: a.model, effort: a.effort };
          const to = model || a.model;
          if (to !== a.model) a.model_name = modelName(to);
          a.model = to;
          a.effort = effort || null;
          log('agent.model', a, {
            model: a.model, effort: a.effort, was_model: was.model, was_effort: was.effort, by: 'owner',
          });
          if (ui.model === f) ui.model = null;
          note('agents', `Set the model of ${id} to ${AC.modelShown(a.model, a.effort)}.`);
        }
        render('action');
      }, 1200);
    },

    // ----- inbox
    'answer-option'({ id, option }) {
      settle(item(id), { answer: { 0: option } });
    },
    'answer-question'({ id }) {
      const i = item(id);
      const answer = {};
      i.questions.forEach((_, n) => {
        if (typed(i, `free${n}`)) answer[n] = typed(i, `free${n}`);
      });
      if (Object.keys(answer).length) settle(i, { answer });
    },
    allow({ id, how }) {
      settle(item(id), { decision: how });
    },
    'reject-permission'({ id }) {
      const i = item(id);
      settle(i, { decision: 'reject', ...(typed(i, 'reason') ? { text: typed(i, 'reason') } : {}) });
    },
    decide({ id, how }) {
      const i = item(id);
      const answer = { decision: how };
      if (how === 'approve' && typed(i, 'option')) answer.option = typed(i, 'option');
      if (typed(i, 'note')) answer.text = typed(i, 'note');
      settle(i, answer);
    },
    answer({ id }) {
      const i = item(id);
      const text = typed(i, 'draft');
      if (!text) return;
      i.answer = text;
      i.closed_at = iso(now());
      i.state = 'closed';
      log('inbox.answered', i.agent, { id: i.id });
      readInInbox(i.id);
      send('owner', i.agent, `Re: ${i.title}`, text);
      note('inbox', `Sent the answer to ${i.agent}.`);
    },
    close({ id }) {
      const i = item(id);
      closeItem(i);
      note('inbox', `Closed ${itemText(i)}.`);
    },
    'close-all'() {
      const items = AC.inboxRows().filter((i) => !i.closed_at && !isAsk(i));
      if (!items.length) return;
      const n = (kind) => items.filter((i) => kindOf(i) === kind).length;
      const parts = [
        n('message') && count(n('message'), 'message'),
        n('report') && count(n('report'), 'report'),
        n('alert') && count(n('alert'), 'alert'),
      ].filter(Boolean);
      const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
      const of = ui.filter.inbox ? ` of ${ui.filter.inbox}` : '';
      if (!confirm(`Close ${what}${of}?\n\nQuestions, permissions and approvals stay open.`))
        return;
      items.forEach(closeItem);
      note('inbox', `Closed ${items.length} item${items.length === 1 ? '' : 's'}.`);
    },

    // ----- messages
    send() {
      const f = ui.forms.send;
      const to = String(f.to ?? '').trim();
      const text = String(f.text ?? '');
      if (!to || !text.trim()) return;
      const ids = W.agents.map((a) => a.id).filter((id) => AC.ruleMatches(to, id));
      if (!ids.length) {
        note('send', /[*,]/.test(to) ? `No agent matches ${to}.` : `There is no agent ${to}.`, true);
        return;
      }
      for (const id of ids) send('owner', id, String(f.subject ?? '').trim(), text);
      note('send', `Sent to ${ids.join(', ')}.`);
      f.subject = '';
      f.text = '';
    },

    // ----- locks
    release({ lock, id }) {
      const ok = confirm(
        `Release ${id}'s hold on ${lock}?\n\nThe agent is told and the next in the queue gets it.`,
      );
      if (!ok) return;
      AC.release(lock, id, 'owner');
      note('locks', `Released ${id}'s hold on ${lock}.`);
    },
    unqueue({ lock, id }) {
      const ok = confirm(
        `Take ${id} out of the queue of ${lock}?\n\nThe agent is told; the others move up.`,
      );
      if (!ok) return;
      AC.release(lock, id, 'owner');
      note('locks', `Took ${id} out of the queue of ${lock}.`);
    },

    // ----- wakes
    fire({ agent, name }) {
      const w = W.wakes.find((x) => x.agent === agent && x.name === name);
      const a = agentOf(agent);
      w.last_fired_at = iso(now());
      w.week.turns += 1;
      log('wake.fired', a, { wake: name, by: 'owner' });
      if (a && statusOf(a) === 'idle') burst(a, 18, `wake ${name}`);
      if (w.trigger === 'fire-only once') W.wakes.splice(W.wakes.indexOf(w), 1);
      note('wakes', `Fired ${agent}'s wake ${name}.`);
    },
    'cancel-wake'({ agent, name }) {
      if (!confirm(`Cancel ${agent}'s wake ${name}?\n\nIt is deleted and does not fire again.`))
        return;
      W.wakes = W.wakes.filter((w) => !(w.agent === agent && w.name === name));
      log('wake.cancelled', agentOf(agent), { wake: name, by: 'owner' });
      note('wakes', `Cancelled ${agent}'s wake ${name}.`);
    },
    'set-wake'() {
      const f = ui.forms.wake;
      const v = (k) => String(f[k] ?? '').trim();
      if (!['agent', 'name', 'trigger', 'text'].every(v)) return;
      if (!agentOf(v('agent'))) return note('setWake', `There is no agent ${v('agent')}.`, true);
      if (!/^[A-Za-z0-9._:-]+$/.test(v('name')))
        return note('setWake', 'A name is letters, digits, -, _, . and :.', true);
      if (!parseTrigger(v('trigger'), now()))
        return note('setWake', `Not a trigger: ${v('trigger')}. A trigger looks like: ${TRIGGER_HINT}.`, true);
      AC.setWake(v('agent'), v('name'), v('trigger'), String(f.text), 'owner', v('check') || null, v('limit') || null);
      note('setWake', `Set ${v('agent')}'s wake ${v('name')}.`);
      for (const k of ['name', 'trigger', 'text', 'check', 'limit']) f[k] = '';
    },

    // ----- jobs
    /*
     * Run (1.4.0): it asks for the text to add to the job's prompt; OK with
     * nothing typed starts a run without text, Cancel starts none. A job
     * that runs already is refused, as the server refuses it.
     */
    'run-job'({ id }) {
      const job = W.jobs.find((j) => j.name === id);
      const typed = prompt(`Run job ${id} now?\n\nText to add to the job's prompt for this run (optional):`, '');
      if (typed === null) return;
      const text = typed.trim();
      const busy = W.runs.find((r) => r.job === id && ['starting', 'running'].includes(r.state));
      if (busy)
        return note('jobs', `job ${id} is running: ${busy.id}, started by ${busy.by === 'owner' ? 'the owner' : busy.by === 'schedule' ? 'its schedule' : `agent ${busy.by}`}`, true);
      const runId = `${id}:${iso(now()).slice(0, 16)}`;
      if (W.runs.some((r) => r.id === runId))
        return note('jobs', `a run ${runId} was started this minute; try again in a minute`, true);
      const online = hostOf(job.host)?.online;
      const run = {
        id: runId, job: id, by: 'owner', state: online ? 'running' : 'starting',
        started: iso(now()), ended: null, cost: 0, result: null, reason: null,
        // what it starts with: the job's model and effort now
        model: job.model, model_name: job.model_name, variant: job.variant,
        session_kept: false, text: text || null,
        // the prompt it is sent once its session runs
        prompt: null,
      };
      W.runs.unshift(run);
      log('run.started', null, { id: run.id, job: id, by: 'owner', how: 'owner' });
      note('jobs', `Started run ${run.id}.`);
      const to = job.to;
      const said = (r) => `$${r.cost.toFixed(2)}`;
      // an offline host: the run waits for it up to its time limit (the
      // demo's hosts stay offline: it fails at once, as it would then)
      if (!online) {
        AC.later(6, () => {
          run.state = 'failed';
          run.ended = iso(now());
          run.reason = 'the session could not start: its host is offline';
          log('run.failed', null, { id: run.id, job: id, reason: run.reason });
          if (agentOf(to)) send('autocode', to, `run ${run.id} failed`, `It failed: ${run.reason}. It cost ${said(run)}.`);
          AC.inboxOpen('alert', null, `Run ${run.id} failed: ${run.reason}`, 'No session was made.');
        });
        return;
      }
      run.prompt = W.runPrompt(job, run);
      AC.later(9, () => {
        run.state = 'succeeded';
        run.ended = iso(now());
        run.cost = Math.round((0.3 + Math.random() * 0.7) * 100) / 100;
        run.result =
          W.runNotes?.[id] ??
          RESULTS[id] ??
          (id.endsWith('pr-review')
            ? `Approve. ${text || 'The pull request'}: no correctness problems; the tests cover the change. Two naming nits are in the review notes.`
            : 'Done.');
        log('run.finished', null, { id: run.id, job: id, result: run.result.slice(0, 2000) });
        // the notice says what the run cost (1.2.2)
        if (agentOf(to)) send('autocode', to, `result of run ${run.id} (${said(run)})`, run.result);
      });
    },
    /*
     * A click on a job's row (1.4.0) opens a row under it with its prompt
     * and its runs; the next click closes it. One job is open at a time.
     */
    'open-job'({ id }) {
      const s = ui.jobs;
      if (s.open === id) Object.assign(s, { open: '', run: '' });
      else Object.assign(s, { open: id, run: '' });
      delete ui.more.runs;
    },
    // A click on a run's row opens it under its row; the next closes it.
    'open-run'({ id }) {
      ui.jobs.run = ui.jobs.run === id ? '' : id;
    },
    'edit-job'({ id }) {
      const j = W.jobs.find((x) => x.name === id);
      ui.forms.job = {
        name: j.name, description: j.description ?? '', host: j.host, model: j.model,
        variant: j.variant ?? '', agent: j.agent ?? '', prompt: j.prompt,
        trigger: j.trigger, to: j.to, timeout: j.timeout,
        run_usd: j.run_usd === 'off' ? 'off' : String(j.run_usd),
        delete_session: j.delete_session,
      };
      ui.panels.job = true;
      delete ui.notice.setJob;
      // the form in view (1.4.1 focuses no field: a selected name would make
      // the next click on a row the end of a selection)
      setTimeout(() => document.querySelector('details[data-panel="job"]')?.scrollIntoView({ block: 'start' }));
    },
    'delete-job'({ id }) {
      if (!confirm(`Delete job ${id}?\n\nIts runs' history stays.`)) return;
      W.jobs = W.jobs.filter((j) => j.name !== id);
      log('job.deleted', null, { job: id, by: 'owner' });
      note('jobs', `Deleted job ${id}.`);
    },
    'set-job'() {
      const f = ui.forms.job;
      const v = (k) => String(f[k] ?? '').trim();
      if (!['name', 'host', 'model', 'prompt', 'trigger'].every(v)) return;
      if (!parseTrigger(v('trigger'), now()))
        return note('setJob', `Not a trigger: ${v('trigger')}. A trigger looks like: ${TRIGGER_HINT}.`, true);
      const cap = v('run_usd').replace(/^\$/, '');
      const usd = !cap || cap.toLowerCase() === 'off' ? 'off' : Number(cap);
      if (usd !== 'off' && !(usd > 0))
        return note('setJob', 'run_usd is dollars above 0, or off', true);
      const h = hostOf(v('host'));
      const job = {
        name: v('name'), description: v('description'), host: h.id, machine: h.machine,
        directory: h.directory, model: v('model'), model_name: null,
        variant: v('variant') || null, agent: v('agent') || null, prompt: String(f.prompt),
        trigger: v('trigger'), to: v('to') || 'owner', timeout: v('timeout') || '1h',
        run_usd: usd, created_by: null, delete_session: !!f.delete_session,
      };
      const old = W.jobs.findIndex((j) => j.name === job.name);
      if (old >= 0) W.jobs[old] = { ...W.jobs[old], ...job, created_by: W.jobs[old].created_by };
      else W.jobs.push(job);
      log('job.set', null, { job: job.name, trigger: job.trigger, by: 'owner' });
      note('setJob', `Set job ${job.name}.`);
      // what is typed for the next job goes; the host, model, destination,
      // limits and the box stay (1.4.1)
      for (const k of ['name', 'description', 'variant', 'agent', 'prompt', 'trigger']) f[k] = '';
    },
    'delete-session'({ id }) {
      if (!confirm(`Delete the session of run ${id}?`)) return;
      W.runs.find((r) => r.id === id).session_kept = false;
      log('run.session_deleted', null, { run: id, by: 'owner' });
      note('jobs', `Deleted the session of run ${id}.`);
    },

    // ----- costs
    // Days opens an agent's spend by day, Turns what started its turns: the
    // open table's own button closes it, the other one switches.
    'cost-details'({ id, view }) {
      const open = ui.cost ?? {};
      ui.cost = open.agent === id && open.view === view ? null : { agent: id, view };
      delete ui.more.days;
    },

    // ----- settings
    // A setting's outcome shows above its own table: the server's settings
    // or the agents' values for all agents (1.3.0).
    'save-setting'({ id }) {
      const def = W.settings.defs[id];
      const value = coerce(def, AC.valueAt(`fields.set.${id}`));
      W.settings.server[id] = value;
      setAt(`fields.set.${id}`, valueText(value));
      log('settings.changed', null, { server: { [id]: value } });
      note(def.scope === 'agent' ? 'all' : 'server', `Saved ${AC.shortName(id)}.`);
    },
    'reset-setting'({ id }) {
      const def = W.settings.defs[id];
      delete W.settings.server[id];
      setAt(`fields.set.${id}`, valueText(def.default));
      log('settings.changed', null, { server: { [id]: null } });
      note(def.scope === 'agent' ? 'all' : 'server', `${AC.shortName(id)} is back to its built-in default.`);
    },
    'add-rule'() {
      ui.rule = { index: null, match: '', items: [] };
      ui.focus = 'rule-match';
    },
    'edit-rule'({ n }) {
      const r = W.settings.rules[Number(n)];
      ui.rule = {
        index: Number(n), match: r.match,
        items: Object.entries(r.values).map(([key, value]) => ({ key, value: valueText(value) })),
      };
    },
    'rule-add-item'() {
      const defs = W.settings.defs;
      const key = Object.keys(defs).find(
        (k) => defs[k].scope === 'agent' && !ui.rule.items.some((x) => x.key === k),
      );
      if (key) ui.rule.items.push({ key, value: valueText(defs[key].default) });
    },
    'rule-remove-item'({ n }) {
      ui.rule.items.splice(Number(n), 1);
    },
    'save-rule'() {
      const d = ui.rule;
      const match = String(d.match ?? '').trim();
      if (!match) return note('rules', 'A rule needs a pattern to match.', true);
      const values = Object.fromEntries(
        d.items.map((x) => [x.key, coerce(W.settings.defs[x.key], x.value)]),
      );
      if (d.index === null) W.settings.rules.push({ match, values });
      else W.settings.rules[d.index] = { match, values };
      log('settings.changed', null, { rules: W.settings.rules.map((r) => ({ match: r.match, values: r.values })) });
      note('rules', d.index === null ? `Added rule ${W.settings.rules.length}.` : `Saved rule ${d.index + 1}.`);
      ui.rule = null;
    },
    'cancel-rule'() {
      ui.rule = null;
    },
    'move-rule'({ n, by }) {
      const rules = W.settings.rules;
      const from = Number(n);
      const to = from + Number(by);
      if (to < 0 || to >= rules.length) return;
      [rules[from], rules[to]] = [rules[to], rules[from]];
      note('rules', `Moved rule ${from + 1} ${Number(by) < 0 ? 'up' : 'down'}.`);
    },
    'remove-rule'({ n }) {
      const rule = W.settings.rules[Number(n)];
      if (!rule || !confirm(`Remove rule ${Number(n) + 1} (${rule.match})?`)) return;
      W.settings.rules.splice(Number(n), 1);
      note('rules', `Removed rule ${Number(n) + 1}.`);
    },
    'change-own'({ n }) {
      ui.own = { n: Number(n), value: valueText(W.settings.agents[Number(n)].value) };
      ui.focus = 'own-value';
    },
    'save-own'() {
      const row = W.settings.agents[ui.own.n];
      row.value = coerce(W.settings.defs[row.key], ui.own.value);
      log('settings.changed', null, { agents: { [row.agent]: { [row.key]: row.value } } });
      note('own', `Set ${AC.shortName(row.key)} for ${row.agent}.`);
      ui.own = null;
    },
    'cancel-own'() {
      ui.own = null;
    },
    'remove-own'({ n }) {
      const [row] = W.settings.agents.splice(Number(n), 1);
      ui.own = null;
      note('own', `Removed ${AC.shortName(row.key)} from ${row.agent}.`);
    },
    'add-own'() {
      const o = ui.newOwn;
      const agent = String(o.agent ?? '').trim();
      const def = W.settings.defs[o.key];
      const typedValue = String(o.value ?? '').trim() || valueText(def.default);
      if (!agent) return note('own', 'Type an agent ID and pick a setting.', true);
      const value = coerce(def, typedValue);
      const old = W.settings.agents.find((r) => r.agent === agent && r.key === o.key);
      if (old) old.value = value;
      else W.settings.agents.push({ agent, key: o.key, value });
      log('settings.changed', null, { agents: { [agent]: { [o.key]: value } } });
      note('own', `Set ${AC.shortName(o.key)} for ${agent}.`);
      ui.newOwn = { agent: '', key: o.key, value: '' };
    },
    // A section of the Settings tab folds and opens (1.5.0).
    'fold-section'({ key }) {
      const k = `settings/${key}`;
      if (ui.folds.has(k)) ui.folds.delete(k);
      else ui.folds.add(k);
    },

    // ----- Model Fallback (1.5.0)
    'fb-edit'({ model }) {
      const r = W.fallbacks.find((x) => x.model === model);
      if (!r) return;
      ui.fallback = { editing: r.model, model: r.model, substitute: r.substitute, shift: String(r.shift), effort: r.effort ?? '' };
      ui.focus = 'fallback-substitute';
    },
    'fb-cancel'() {
      ui.fallback = { editing: null, model: '', substitute: '', shift: '0', effort: '' };
    },
    // Add, or Save: the form's row.
    'fb-save'() {
      const d = ui.fallback;
      const model = String(d.model).trim();
      const substitute = String(d.substitute).trim();
      if (!model || !substitute) return;
      // the server's refusals, in its words
      const shape = /^[^/\s]+\/\S+$/;
      if (!shape.test(model)) return note('fallback', 'the model is provider/model, like openai/gpt-5', true);
      if (!shape.test(substitute)) return note('fallback', 'the substitute is provider/model, like openai/gpt-5', true);
      if (model === substitute) return note('fallback', `${model} cannot be its own substitute`, true);
      // a chain of substitutes that comes back to its start
      const chain = [model, substitute];
      for (let at = substitute; ; ) {
        const next = W.fallbacks.find((x) => x.model === at && x.model !== model)?.substitute;
        if (!next) break;
        chain.push(next);
        if (next === model) return note('fallback', `${model} would come back to itself: ${chain.join(', ')}`, true);
        if (chain.length > 20) break;
        at = next;
      }
      const row = { model, substitute, shift: Number(d.shift), effort: d.effort || null };
      const old = W.fallbacks.find((x) => x.model === model);
      if (old) Object.assign(old, row);
      else W.fallbacks.push({ ...row, down: null });
      W.fallbacks.sort((x, y) => x.model.localeCompare(y.model));
      log('fallback.changed', null, row);
      note('fallback', `${model} has the substitute ${substitute}.`);
      ui.fallback = { editing: null, model: '', substitute: '', shift: '0', effort: '' };
    },
    // A model marked down or up by hand.
    'fb-mark'({ model, down }) {
      const r = W.fallbacks.find((x) => x.model === model);
      if (!r) return;
      if (down) {
        closeFallbackAlert(r, 'marked down by the owner');
        r.down = { since: iso(now()), by: 'owner', error: null };
        log('model.down', null, { model: r.model, substitute: r.substitute, by: 'owner' });
        note('fallback', `${r.model} is marked down: its agents go on with ${r.substitute} when a turn of theirs fails, until you mark it up.`);
      } else {
        closeFallbackAlert(r, 'the model works again');
        r.down = null;
        log('model.up', null, { model: r.model, by: 'owner' });
        // the agents away from it go back between turns
        for (const a of W.agents.filter((x) => x.home_model === r.model)) AC.home(a);
        note('fallback', `${r.model} is marked up: the agents that are away from it go back between turns.`);
      }
    },
    'fb-remove'({ model }) {
      const r = W.fallbacks.find((x) => x.model === model);
      if (!r) return;
      const k = W.agents.filter((a) => a.home_model === r.model).length;
      const away = !k
        ? ''
        : k === 1
          ? ' 1 agent is away from it: it goes back to it between turns.'
          : ` ${k} agents are away from it: they go back to it between turns.`;
      if (!confirm(`Remove the substitute of ${r.model}?${away}`)) return;
      closeFallbackAlert(r, 'its row was removed');
      W.fallbacks.splice(W.fallbacks.indexOf(r), 1);
      log('fallback.changed', null, { model: r.model, removed: true });
      for (const a of W.agents.filter((x) => x.home_model === r.model)) AC.home(a);
      if (ui.fallback.editing === r.model) ui.fallback = { editing: null, model: '', substitute: '', shift: '0', effort: '' };
      note('fallback', `${r.model} has no substitute any more.`);
    },
  };
  // Autocode's alert for a model's outage closes when the outage ends.
  function closeFallbackAlert(r, why) {
    const i = r.alert && W.inbox.find((x) => x.id === r.alert && !x.closed_at);
    r.alert = null;
    if (!i) return;
    i.closed_at = iso(now());
    i.state = 'closed';
    i.by = 'autocode';
    log('inbox.closed', null, { id: i.id, by: 'autocode', why });
  }

  // ---------------------------------------------------------- the shell

  function route() {
    const [where, search = ''] = location.hash.replace(/^#\/?/, '').split('?');
    const [path, part = ''] = where.split('/');
    return {
      path: TABS.includes(path) ? path : 'agents',
      part,
      query: Object.fromEntries(new URLSearchParams(search)),
    };
  }

  let shown = null;
  // The page, from the state: again after every action and every 5 s.
  /*
   * The page's icon, lit while something waits for the owner in the Inbox:
   * the logo's triangle, its inside filled with a gradient from its pink-red
   * outline to a lighter middle. With nothing waiting, the page's own icon.
   */
  const LIT =
    'data:image/svg+xml,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="url(#lit)" stroke="#e8436e" ' +
        'stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><defs>' +
        '<radialGradient id="lit" gradientUnits="userSpaceOnUse" cx="8" cy="10.2" r="6.5">' +
        '<stop offset="0" stop-color="#fff3f6"/><stop offset=".5" stop-color="#ffb1c5"/>' +
        '<stop offset="1" stop-color="#e8436e"/></radialGradient></defs>' +
        '<path d="M8 2 14.5 13.5 1.5 13.5Z"/></svg>',
    );
  let plainIcon = null;
  function favicon(lit) {
    const icon = document.querySelector('link[rel="icon"]');
    if (!icon) return;
    const href = icon.getAttribute('href');
    if (href !== LIT) plainIcon = href;
    const want = lit ? LIT : plainIcon;
    if (want !== null && want !== href) icon.setAttribute('href', want);
  }

  function render(why) {
    document.documentElement.classList.toggle('dark', ui.dark);
    const root = $('demo-app');
    $('demo-who').hidden = !ui.signedIn;
    if (!ui.signedIn) {
      shown = null;
      root.innerHTML =
        '<app-sign-in><section id="frame" class="sign-in"><h2>Sign In</h2>' +
        '<form data-form="sign-in"><div class="row">' +
        '<input id="token" aria-label="Token" type="password" autocomplete="off" spellcheck="false" placeholder="admin token">' +
        '<button type="submit">Sign In</button></div>' +
        '<label class="check"><input type="checkbox" checked> Stay signed in</label></form>' +
        '<p class="muted">In this demo, any token signs in.</p></section></app-sign-in>';
      return;
    }
    const page = ui.route.path;
    const open = AC.waiting();
    favicon(open > 0);
    const tabs = TABS.map((t) => {
      const cls = [t === page ? 'on' : '', t === 'inbox' && open > 0 ? 'has-items' : '']
        .filter(Boolean)
        .join(' ');
      const title =
        t === 'inbox' && open > 0
          ? ` title="${open === 1 ? '1 item waits for you' : `${open} items wait for you`}"`
          : '';
      return `<a href="#/${t}"${cls ? ` class="${cls}"` : ''}${title}>${TITLE(t)}</a>`;
    }).join('');
    // Help's text does not change: it is drawn once, so that its place and
    // a selection in it stay.
    if (page === 'help' && shown === 'help' && why === 'tick') {
      $('demo-nav').innerHTML = tabs;
      return;
    }
    // The Graph is drawn once and then moves by itself (graph.js): only a
    // change of its controls, Refresh or another tab draws it again.
    if (page === 'graph' && shown === 'graph' && (why === 'tick' || why === 'input')) {
      $('demo-nav').innerHTML = tabs;
      return;
    }
    if (shown === 'graph' && page !== 'graph') AC.graph.stop();
    const active = document.activeElement;
    const focus =
      ui.focus ??
      (active && active.id && root.contains(active) ? active.id : null);
    let caret = null;
    try {
      if (!ui.focus && focus) caret = [active.selectionStart, active.selectionEnd];
    } catch {
      // a field without a caret (a number)
    }
    ui.focus = null;
    if (!$('frame') || shown === null)
      root.innerHTML = '<nav id="demo-nav"></nav><main id="frame"></main>';
    $('demo-nav').innerHTML = tabs;
    $('frame').innerHTML =
      `<router-outlet></router-outlet><app-${page}-page>${AC.pages[page]()}</app-${page}-page>`;
    shown = page;
    if (page === 'graph') AC.graph.drawBody();
    if (focus) {
      const el = $(focus);
      // a list is left as it is: one that keeps the focus looks open
      if (el && el.tagName !== 'SELECT') {
        el.focus({ preventScroll: true });
        try {
          if (caret && caret[0] !== null) el.setSelectionRange(caret[0], caret[1]);
          else if (!caret && el.select) el.select();
        } catch {
          // no caret to put back
        }
      }
    }
    updated();
    if (ui.scroll) {
      const target =
        page === 'help' && ui.route.part
          ? $(ui.route.part)
          : document.querySelector('#frame tr.highlight');
      if (target) target.scrollIntoView({ block: page === 'help' ? 'start' : 'center' });
      else if (ui.scroll === 'top') window.scrollTo(0, 0);
      ui.scroll = null;
    }
  }
  // "Updated Ns ago.", counting up between loads.
  function updated() {
    const s = Math.max(0, Math.floor((Date.now() - ui.updatedAt) / 1000));
    for (const el of document.querySelectorAll('[data-updated]')) el.textContent = s;
  }
  function run(name, data, el) {
    if (!act[name]) return;
    act[name](data ?? {}, el);
    render('action');
  }

  // ---------------------------------------------------------------- events

  let pressed = false;
  document.addEventListener('pointerdown', () => (pressed = true), true);
  document.addEventListener('pointerup', () => (pressed = false), true);
  document.addEventListener('pointercancel', () => (pressed = false), true);
  // a button let go outside the window
  document.addEventListener('pointermove', (e) => e.buttons === 0 && (pressed = false), true);
  window.addEventListener('blur', () => (pressed = false));

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('a')) return;
    const el = target.closest('[data-act]');
    if (!el) return;
    // a field inside a clickable cell is typed into, not clicked
    if (el.tagName !== 'BUTTON' && target.closest('input, textarea, select, button, label'))
      return;
    if (['open', 'open-job', 'open-run'].includes(el.dataset.act) && String(window.getSelection())) return;
    run(el.dataset.act, el.dataset, el);
  });
  document.addEventListener('keydown', (event) => {
    const el = event.target;
    if (!(el instanceof Element)) return;
    if (event.key === 'Enter' && el.dataset.enter) {
      event.preventDefault();
      run(el.dataset.enter, el.dataset, el);
    } else if (event.key === 'Escape' && el.id === 'agent-desc') run('cancel-desc');
    else if (event.key === 'Escape' && (el.id === 'agent-model' || el.id === 'agent-effort')) run('cancel-model');
    else if (
      (event.key === 'Enter' || event.key === ' ') &&
      el.getAttribute('role') === 'button' &&
      el.dataset.act
    ) {
      event.preventDefault();
      run(el.dataset.act, el.dataset, el);
    } else if (
      (event.key === 'Enter' || event.key === ' ') &&
      el.getAttribute('role') === 'button' &&
      el.parentElement?.dataset.act
    ) {
      event.preventDefault();
      run(el.parentElement.dataset.act, el.parentElement.dataset, el.parentElement);
    } else if (event.key === 'Enter' && el.matches('td.desc.editable')) run('edit-desc', el.dataset);
    // a click or Enter on an agent's Model cell opens its form, Escape closes it (1.5.0)
    else if (event.key === 'Enter' && el.matches('td.model.editable')) {
      event.preventDefault();
      run('toggle-model', el.dataset, el);
    } else if (event.key === 'Escape' && el.matches('td.model.editable') && ui.model?.id === el.dataset.id) run('cancel-model');
    // a job's or a run's row opens from the keyboard too (1.4.0)
    else if (event.key === 'Enter' && el.matches('tr.expands[data-act]')) run(el.dataset.act, el.dataset, el);
  });
  // What is typed is kept in the page's state, so the page can be drawn
  // again at any time without losing it.
  document.addEventListener('input', (event) => {
    const el = event.target;
    const model = el.dataset?.model;
    if (!model || el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio')
      return;
    setAt(model, el.value);
    render('input');
  });
  document.addEventListener('change', (event) => {
    const el = event.target;
    const model = el.dataset?.model;
    if (!model) return;
    if (el.type === 'checkbox') setAt(model, el.checked);
    else if (el.type === 'radio' || el.tagName === 'SELECT') setAt(model, el.value);
    else return;
    // another setting: its own default as the value to start from
    const ruleKey = /^rule\.items\.(\d+)\.key$/.exec(model);
    if (ruleKey)
      ui.rule.items[Number(ruleKey[1])].value = valueText(W.settings.defs[el.value].default);
    if (model === 'newOwn.key') ui.newOwn.value = '';
    // another model in the model form: its efforts; the one chosen stays when it offers it
    if (model === 'model.model' && ui.model && !W.models.find((m) => m.id === el.value)?.efforts.includes(ui.model.effort))
      ui.model.effort = '';
    render('input');
  });
  // A form's panel stays open or folded as the owner left it.
  document.addEventListener(
    'toggle',
    (event) => {
      const el = event.target;
      if (el.dataset?.panel) ui.panels[el.dataset.panel] = el.open;
    },
    true,
  );
  document.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target.dataset.form === 'sign-in') run('sign-in');
  });
  window.addEventListener('hashchange', () => {
    const before = ui.route.path;
    ui.route = route();
    ui.scroll = ui.route.path !== before ? 'top' : 'same';
    ui.updatedAt = Date.now();
    render('route');
  });

  // ----------------------------------------------------------------- start

  if (/[?&]theme=light\b/.test(location.search)) ui.dark = false;
  $('demo-version').textContent = AC.versionText(W.server.version);
  ui.route = route();
  ui.scroll = 'same';
  render('route');

  let seconds = 0;
  let due = false;
  setInterval(() => {
    AC.tick();
    seconds += 1;
    if (seconds % 5 === 0) due = true;
    // not under a pressed button, an open list or a selection: a page drawn
    // again there would lose the click
    const busy =
      pressed ||
      document.activeElement?.tagName === 'SELECT' ||
      (String(window.getSelection()) && $('frame')?.contains(window.getSelection().anchorNode));
    if (due && !busy && ui.signedIn) {
      due = false;
      ui.updatedAt = Date.now();
      render('tick');
    }
    updated();
  }, 1000);

  AC.render = render;
  AC.run = run;
})();
