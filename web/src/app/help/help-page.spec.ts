/*
 * Unit tests of the Help page: its route and no calls to the server; the
 * numbered contents (sections, subsections indented), each entry a link to a
 * heading with the same number and title, in the owner's order (every day's
 * work before the reference, installing last); what Autocode is for (agents
 * that work on their own for days or weeks), which feature serves which need
 * and the words it uses; every day's work (the statuses, Pause and Stop All,
 * the Inbox, spend and the daily cap, context and compaction, retries); asks
 * (questions, permissions, approvals) for agents and in the Inbox; text-only
 * messages and their patterns, wakes without an end that merge by name, locks
 * without a wait in the tool call; the facts the owner looks up most (the
 * wake triggers and a check, a job's worked example, the owner's commands,
 * the settings with their defaults, the troubleshooting rows); locks, for
 * agents and on the Locks tab; the web UI's long texts and ID links; links
 * between sections that lead somewhere; no hyphen where a dash belongs.
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { el, settle, setup, signedIn, text } from '../../testing/helpers';
import { routes } from '../app.routes';
import { HelpPage, SECTIONS } from './help-page';

/*
 * The contents, in the owner's order (the documentation pass for 1.0.0,
 * 2026-11-17): what he does every day first, what is needed once last. No
 * label comes twice: a thing's idea is "Wakes", its tab "Wakes Tab".
 */
const CONTENTS = [
  ['1', 'What Autocode Is'],
  ['1.1', 'Words Used Here'],
  ['2', 'Every Day'],
  ['2.1', 'Statuses'],
  ['2.2', 'Pause, Resume and Stop All'],
  ['2.3', 'The Inbox'],
  ['2.4', 'Spend and the Daily Cap'],
  ['2.5', 'Context and Compaction'],
  ['2.6', 'Failed Turns and Retries'],
  ['3', 'Working With Agents'],
  ['3.1', 'Asking an Agent to Register'],
  ['3.2', 'Wakes'],
  ['3.3', 'Messages'],
  ['3.4', 'Locks'],
  ['3.5', 'Questions, Permissions and Approvals'],
  ['3.6', 'Jobs'],
  ['3.7', 'What an Agent Sees'],
  ['3.8', 'How Agents Learn Autocode'],
  ['4', 'The Web UI'],
  ['4.1', 'Hosts Tab'],
  ['4.2', 'Agents Tab'],
  // the third tab (1.4.0; the owner, 2026-12-05: "make Graph tab third
  // (after agents)"): the parts are in the order of the tabs
  ['4.3', 'Graph Tab'],
  ['4.4', 'Inbox Tab'],
  ['4.5', 'Messages Tab'],
  ['4.6', 'Locks Tab'],
  ['4.7', 'Wakes Tab'],
  ['4.8', 'Jobs Tab'],
  ['4.9', 'Costs Tab'],
  ['4.10', 'History Tab'],
  ['4.11', 'Settings Tab'],
  ['5', 'Settings'],
  ['6', 'Troubleshooting'],
  ['7', 'The CLI'],
  ['7.1', 'Your Commands'],
  ['7.2', "In an Agent's Shell"],
  ['8', 'Install and Connect'],
  ['8.1', 'Install the Server'],
  ['8.2', "Connect a Machine's OpenCode"],
  ['8.3', 'Sign In'],
  ['8.4', 'Tokens'],
  ['8.5', 'Link Two Servers'],
];

describe('HelpPage', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  async function open(): Promise<HTMLElement> {
    signedIn();
    const fixture = TestBed.createComponent(HelpPage);
    await settle(fixture);
    return el(fixture);
  }

  // The cells of a table's body rows.
  // A table's rows as their cells' texts (a group's heading row has none).
  const rows = (table: Element | null) =>
    [...(table?.querySelectorAll('tbody tr') ?? [])]
      .map((r) => [...r.querySelectorAll('td')].map((td) => text(td)))
      .filter((cells) => cells.length > 0);

  // A section's text: what comes after its heading, up to the next one.
  const section = (page: HTMLElement, id: string) => {
    const out: string[] = [];
    let node = page.querySelector(`#${id}`)!.nextElementSibling;
    while (node && !/^H[23]$/.test(node.tagName)) {
      out.push(text(node));
      node = node.nextElementSibling;
    }
    return out.join(' ');
  };

  it('is the /help route and asks the server for nothing', async () => {
    expect(routes.find((r) => r.path === 'help')?.component).toBe(HelpPage);
    await open();
    http.expectNone(() => true);
  });

  it('lists the sections in numbered contents, subsections indented, each a link to its heading', async () => {
    const page = await open();
    const toc = page.querySelector('nav.toc')!;
    expect(toc.getAttribute('aria-label')).toBe('Contents');
    const links = [...toc.querySelectorAll('a')];
    expect(
      links.map((a) => [
        text(a.querySelector('.n')),
        text(a)
          .slice(text(a.querySelector('.n')).length)
          .trim(),
      ]),
    ).toEqual(CONTENTS);
    expect(SECTIONS.map((s) => [s.n, s.label])).toEqual(CONTENTS);
    for (const [i, a] of links.entries()) {
      const s = SECTIONS[i]!;
      const sub = s.n.includes('.');
      expect(a.getAttribute('href'), s.n).toBe(`/help#${s.id}`);
      expect(a.classList.contains('sub'), s.n).toBe(sub);
      // Its heading: a section's h2 or a subsection's h3, with the number
      // apart (shown faint) and the same title.
      const heading = page.querySelector(`article #${s.id}`)!;
      expect(heading.tagName, s.n).toBe(sub ? 'H3' : 'H2');
      expect(text(heading.querySelector('.n')), s.n).toBe(s.n);
      expect(text(heading), s.n).toBe(`${s.n} ${s.label}`);
    }
    expect(page.querySelectorAll('article h2, article h3').length).toBe(
      SECTIONS.length,
    );
  });

  it('says what Autocode is: a long-term autonomy support framework, for agents that work on their own for days or weeks, and what it provides', async () => {
    const page = await open();
    const what = section(page, 'what');
    // the owner, 2026-11-17: "update docs to say that Autocode is long-term
    // autonomy support framework"; the first words of the page
    expect(
      what.startsWith(
        'Autocode is a long-term autonomy support framework for OpenCode 2 ' +
          'agents.',
      ),
    ).toBe(true);
    for (const part of [
      'to work on their own for days or weeks, alone or as a team',
      'under your control',
      // the list is framed by it
      'What it provides, each for work that goes on with nobody watching',
      // The two parts, and the owner's control, as before.
      'a server, which keeps the state and serves this web UI',
      'a plugin',
      'You control it all here',
    ])
      expect(what, part).toContain(part);
    // Locks and retries are here now, not in a later tier.
    expect(what).not.toContain('Later tiers add locks');
    // no design notes in what the owner reads (the 1.0.0 documentation pass)
    expect(what).not.toContain('left out or kept small');
    // focused: the whole part, its list included, is under 290 words (it
    // was 351)
    expect(what.split(/\s+/).length).toBeLessThan(290);
    expect(what).not.toMatch(/kaggle|casmi/i);
    // What Autocode provides, as a table of features (the owner,
    // 2026-11-21: "make autocode feature list in the beginning of
    // readme/help a table"); not the "What an Agent Needs / What Autocode
    // Has" table that a list replaced on 2026-11-09.
    expect(page.querySelector('table.needs')).toBeNull();
    expect(page.querySelector('ul.provides')).toBeNull();
    const table = page.querySelector('#what ~ table.provides')!;
    expect(
      [...table.querySelectorAll('thead th')].map((th) => text(th)),
    ).toEqual(['Feature', 'What It Does']);
    // each feature's name in bold, then what it does
    expect(table.querySelectorAll('tbody td:first-child strong').length).toBe(
      7,
    );
    // the README's seven rows, word for word (1.4.3; nine older rows with
    // longer texts until then), and its line of what else there is
    expect(rows(table)).toEqual([
      ['Wakes', 'on a schedule, at a time, or when idle'],
      ['Cost Caps and Tracking', 'caps per agent, spend per wake'],
      [
        'Messages and Locks',
        'agents coordinate and share resources across machines',
      ],
      ['Flexible Per-Agent Configuration', 'for all agents, a pattern, or one'],
      [
        'Recovery and Compaction',
        'failed turns retried, long sessions compacted automatically',
      ],
      ['Jobs', 'saved tasks run by a fresh agent, on schedule'],
      ['Inbox', 'agents wait for your decisions; the others keep working'],
    ]);
    expect(what).toContain(
      'Also: long background commands, wake checks that cost no model ' +
        'call, asks routed to another agent or a job, Stop All.',
    );
    // what it is, in plain words, comes before the list of what it provides
    expect(what.indexOf('It has two parts')).toBeLessThan(
      what.indexOf('What it provides'),
    );
    // a newcomer is sent to the install steps, which come last
    expect(what).toContain('Start with Install and Connect');
  });

  // The 1.0.0 documentation pass: every word the page uses is said once.
  it('explains its words in plain terms, each once', async () => {
    const page = await open();
    const words = [...page.querySelectorAll('#words + ul > li')].map((li) =>
      text(li),
    );
    const said = (word: string) =>
      words.find((w) => w.startsWith(`${word}:`)) ?? '';
    for (const [word, part] of [
      ['owner', 'the person who runs Autocode'],
      ['session', 'one OpenCode conversation'],
      ['turn', 'from a prompt until the model stops and waits'],
      ['step', 'one model call inside a turn'],
      ['agent', 'a session that has registered'],
      ['Subagent', 'a helper session'],
      ['host', 'A host is not a machine'],
      ['TUI', "OpenCode's own screen in a terminal"],
      ['wake', 'a prompt that Autocode types'],
      ['check', 'Its exit code decides'],
      // not "deliver now": a fired wake still waits for an idle session
      ['fire', 'make a wake due now, without its check'],
      ['message', 'text that an agent or you send'],
      ['notice', 'a message that Autocode itself sends to an agent'],
      ['alert', 'an Inbox item that Autocode raises for you'],
      ['ask', 'a question, a permission prompt or an approval'],
      ['lock', 'a named mutex or semaphore'],
      ['job', 'A run is one execution of a job'],
      ['token', 'two different things'],
    ] as const)
      expect(said(word), word).toContain(part);
    // context and compaction are defined once, where they are explained
    expect(words).toContain(
      'context and compaction: see Context and Compaction.',
    );
    expect(words.length).toBe(19);
  });

  // The owner's daily work comes first (the 1.0.0 documentation pass).
  it('tells what each status means and what to do, and what Pause and Stop All do', async () => {
    const page = await open();
    const statuses = rows(page.querySelector('table.statuses'));
    expect(statuses.map((r) => r[0])).toEqual([
      'idle',
      'working',
      'waiting',
      'error',
      'paused',
      'offline',
    ]);
    const todo = (status: string) =>
      statuses
        .find((r) => r[0] === status)!
        .slice(1)
        .join(' ');
    expect(todo('working')).toContain(
      'Messages and wakes join it at its next step.',
    );
    expect(todo('waiting')).toContain('It has an ask open');
    expect(todo('waiting')).toContain('Answer the ask in The Inbox');
    expect(todo('error')).toContain('Its last turn failed');
    expect(todo('error')).toContain('fix the cause and click Retry');
    expect(todo('paused')).toContain(
      'who paused it: you, Stop All or its daily cost cap',
    );
    expect(todo('paused')).toContain('Click Resume');
    expect(todo('offline')).toContain(
      'Its host is offline, or its session was deleted',
    );
    // which status wins, in the table's own order (offline, paused,
    // waiting, working, error, idle), and what shows while a retry runs
    expect(section(page, 'statuses')).toContain(
      'the later row of the table wins, except that working and waiting win ' +
        'over error',
    );
    expect(section(page, 'statuses')).toContain(
      'While a retry runs, the status reads working, with the error type ' +
        'and "retrying now" still under it',
    );
    expect(todo('offline')).toContain(
      'While the host is offline, its wakes and messages wait',
    );
    expect(section(page, 'web-agents')).toContain(
      'Status: idle, working, waiting, error, paused or offline',
    );
    // the CLI's path, before the first command
    expect(section(page, 'daily')).toContain(
      'The commands are those of the CLI, ~/.autocode/bin/autocode; see The ' +
        'CLI',
    );
    const pause = section(page, 'pause');
    for (const part of [
      "Pause is in the agent's row on the Agents tab",
      'autocode pause AGENT',
      "Autocode stops typing into this agent's session",
      'Its wakes, messages and retries wait; nothing is lost',
      // what a pause does to a turn that runs
      'A turn that is already running goes on to its end',
      // and to its Subagents (OpenCode 2.3: they work in the background)
      'Subagents it started go on too',
      'OpenCode starts a turn in the agent to hand over the result; ' +
        'Autocode does not stop that turn',
      'It delivers what waited',
      'Stop All is at the top of the Agents tab',
      'autocode stop-all',
      'it pauses every agent and interrupts every running turn',
      // proven on OpenCode 2.3.0 (tests/e2e/stop-all)
      'Subagents that work for an agent are interrupted too',
      "and so is a job's run that was working",
      'Agents you paused yourself stay paused',
      // after Resume All: an interrupted turn is not started again
      'It resumes the agents that Stop All paused and delivers what waited',
      'A turn that Stop All interrupted is not started again',
      'The agent goes on at its next wake, message or retry, or when you ' +
        'prompt it in OpenCode',
      'only then can its job run again',
      // what Stop All does not stop
      'Stop All leaves these running',
      'Autocode stops turns, not processes',
      'OpenCode sessions that are not registered as agents',
      "The jobs' schedules",
      'it fails when its time limit passes',
      'no button that interrupts the turn of one agent only',
    ])
      expect(pause, part).toContain(part);
  });

  // The owner, 2026-11-08: a mode setting's lists.
  it('says how a mode setting picks an agent or a job on the Settings tab', async () => {
    const page = await open();
    expect(section(page, 'web-settings')).toContain(
      'A mode setting (agent.question_mode, agent.permission_mode, ' +
        'agent.approval_mode)',
    );
    expect(section(page, 'web-settings')).toContain(
      'Pick Agent… or Job… and a second list shows the registered agents or ' +
        'the jobs',
    );
    // the tab's parts, by their headings there (the owner, 2026-12-12:
    // "rename rules to Agent Rules", "rename agents own values to
    // Per-Agent Overrides")
    for (const part of [
      'Server Settings',
      'Agent Rules: values for the agents whose ID matches a pattern',
      'Per-Agent Overrides: values for one agent',
      'Add a Rule',
      'Save Rule',
      // a name shows without its group
      'The tab shows a setting by its name without server. or agent. in ' +
        'front: min_interval is agent.min_interval. Point at a name to see ' +
        'it whole',
    ])
      expect(section(page, 'web-settings'), part).toContain(part);
    // what one agent gets is a button of its row on the Agents tab now
    for (const gone of ["Agents' Own Values", 'Resolved for an Agent'])
      expect(section(page, 'web-settings'), gone).not.toContain(gone);
    expect(section(page, 'web-agents')).toContain(
      "Settings shows, under the agent's row, the agent settings as this " +
        'agent gets them, and where each value comes from: the built-in ' +
        'default, the value for all agents, an agent rule or a per-agent ' +
        'override. It is read again with each refresh. Click Settings again ' +
        'to close it.',
    );
  });

  it('keeps to what Autocode has: messages are text, a wake merges by name and has no end of its own', async () => {
    const page = await open();
    const messages = section(page, 'messages');
    expect(messages).toContain('A message is a text');
    expect(messages).not.toMatch(/\bfiles?\b/);
    const wakes = section(page, 'wakes');
    expect(wakes).toContain('merged only when they have the same name');
    expect(wakes).not.toContain('same text');
    expect(wakes).not.toContain('end time');
    // no End field or column: a periodic trigger says `until` (1.1.0-rc5)
    expect(section(page, 'web-wakes')).not.toMatch(/\bEnd\b/);
    // the review of 0b2: Fire waits like a wake that fell due (1.9.0: it
    // goes into a running turn as well)
    expect(wakes).not.toContain('Fire delivers a wake at once');
    expect(wakes).toContain(
      'Fire delivers a wake in the same way, without its check.',
    );
    // so nothing says that Fire delivers "now"
    expect(page.textContent).not.toMatch(/delivers? (a|the) wake now/);
    expect(section(page, 'web-wakes')).toContain('Fire makes the wake due now');
    // 1.1.0 (the owner, 2026-11-20): what each wake costs, and a check's own
    // time limit
    expect(section(page, 'web-wakes')).toContain(
      'Last 7 Days: what the wake cost: the dollars of the turns that its ' +
        'prompts started, and the turns under them.',
    );
    expect(section(page, 'web-wakes')).toContain(
      'A wake that costs much and mostly finds nothing to do belongs in a ' +
        'check',
    );
    // 1.1.0-rc2 (the owner, 2026-11-20: "can we fix that?"): the turns
    // that OpenCode starts by itself after a wake's turn count for it
    // exact attribution (the owner, 2026-11-21: "ok, lets build it!")
    expect(section(page, 'web-wakes')).toContain(
      "A Subagent or a background command that a wake's turn starts stays " +
        'with that wake: its steps, and the turn that OpenCode starts by ' +
        'itself when its result comes or the command finishes, count for ' +
        "that wake, also when other wakes' turns ran meanwhile.",
    );
    expect(section(page, 'web-wakes')).toContain(
      'Not counted: turns that you start.',
    );
    expect(section(page, 'web-wakes')).not.toContain(
      "turns that OpenCode's own notices start, like",
    );
    expect(section(page, 'web-wakes')).toContain(
      'Agent ID, Name, Trigger and Text, and Check and Check Timeout if ' +
        'you want them',
    );
    // an offline agent's wakes wait, like a paused one's
    expect(wakes).toContain(
      'It waits while the agent waits for an answer, is paused or is offline.',
    );
    // 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled
    // at")
    expect(wakes).toContain(
      'At its time. If the agent works, the wake goes into the running turn ' +
        'at its next step; else it starts a turn.',
    );
    expect(wakes).toContain(
      'Its check runs when the wake falls due, also while the agent works ' +
        'or waits for an answer.',
    );
    // what you type is in the server's zone, what you read in the browser's
    expect(section(page, 'web-wakes')).toContain(
      "A time you type in Trigger is in the server's time zone, unless a " +
        'cron trigger names its own. The times the tab shows are in your ' +
        "browser's",
    );
  });

  it('gives every wake trigger, with idle counted from the end of the last turn, and a check that wakes only when a file changed', async () => {
    const page = await open();
    const table = page.querySelector('table.triggers')!;
    const examples = [...table.querySelectorAll('tbody tr')].map((r) =>
      [...r.querySelectorAll('td:first-child code')].map((c) => c.textContent),
    );
    expect(examples).toEqual([
      ['every 30m', 'every 2h from 09:00'],
      ['in 45m'],
      ['at 09:00', 'at 2026-11-30 18:00'],
      ['cron "0 9 * * 1-5"', 'cron "0 9 * * 1-5" Europe/Berlin'],
      ['idle 30m', 'idle 30m repeat'],
      ['fire-only'],
      // 1.1.0 (the owner, 2026-11-20): fired once, then removed
      ['fire-only once'],
      // 1.1.0-rc5: a periodic trigger may end
      [
        'every 1d until 2027-03-01',
        'cron "0 9 * * 1-5" until 2027-03-01 18:00',
      ],
    ]);
    expect(rows(table)[7]![1]!).toBe(
      'with an end, for every, cron and idle. A date alone means ' +
        'through that day. The wake runs while its time is before the ' +
        'end; at the end it is removed, and its agent is told.',
    );
    expect(rows(table)[6]![1]!).toContain(
      'the same, for one fire: the wake is removed when it is fired',
    );
    // 1.1.0-rc2 (the owner, 2026-11-20): the Inbox tab's highlight
    expect(section(page, 'inbox')).toContain(
      "While something waits for you, the Inbox tab's top edge is " +
        'red-pink, whichever tab is open.',
    );
    expect(section(page, 'web-inbox')).toContain(
      "The tab's top edge is red-pink while something waits for you: a " +
        'message that is not a report, an alert, or an ask that is yours ' +
        'to answer. Hover over the tab to see how many.',
    );
    // the owner, 2026-11-24: the page's icon is lit for as long
    expect(section(page, 'inbox')).toContain(
      "The page's icon in the browser's tab strip is lit for as long: " +
        'its triangle is filled.',
    );
    expect(section(page, 'web-inbox')).toContain(
      "The page's icon in the browser's tab strip is lit for as long.",
    );
    // 1.1.0 (the owner, 2026-11-20): a "report" mark for messages to you
    expect(section(page, 'inbox')).toContain(
      'An agent tells you what it did or found, and needs no answer.',
    );
    expect(section(page, 'web-inbox')).toContain(
      'The Reports box, on at first, shows the messages that agents ' +
        'marked as reports; untick it to hide them.',
    );
    expect(section(page, 'scripts')).toContain('[--report]');
    // 1.1.0 (the owner, 2026-11-20): an agent is renamed in place, and
    // unregistering keeps its unread messages to the owner
    expect(section(page, 'register')).toContain(
      'To change an agent\'s ID, rename it: ask the agent ("Rename ' +
        'yourself to kaggle:lead"), or run autocode agents rename AGENT ' +
        'NEW-ID.',
    );
    expect(section(page, 'register')).toContain(
      'A message sent to the old ID still reaches the agent.',
    );
    expect(section(page, 'web-agents')).toContain(
      'Its messages to you that you have not answered or closed stay in ' +
        'the Inbox.',
    );
    expect(section(page, 'commands')).toContain(
      'autocode agents rename AGENT NEW-ID',
    );
    // 1.1.0 (the owner, 2026-11-20): a check may do the routine pass,
    // with its own time limit
    expect(section(page, 'wakes')).toContain(
      'A check may do the routine pass itself.',
    );
    expect(section(page, 'wakes')).toContain(
      'a wake can carry its own time limit, at most 10 minutes ' +
        '(agent.check_timeout_max)',
    );
    expect(section(page, 'commands')).toContain('[--check-timeout DURATION]');
    // 1.1.0 (the owner, 2026-11-20): what ends every prompt
    expect(section(page, 'wakes')).toContain(
      "Every prompt from Autocode ends with one line: the server's time, " +
        "the agent's context and what it spent today, then where the " +
        'agent gets help.',
    );
    // 1.1.0-rc4 (the owner, 2026-11-22): an agent closes its own items
    expect(section(page, 'inbox')).toContain(
      'An agent may close what it put here itself, once it no longer ' +
        'needs you: a message, a report or an approval of its own, as ' +
        'when you answered it in the session. History says which agent ' +
        'closed what, and why (inbox.closed, ask.closed). An agent cannot ' +
        "close alerts, questions or permission prompts, nor another agent's " +
        'items.',
    );
    // and never takes an ID that is registered
    expect(section(page, 'register')).toContain(
      'No other session can register under an ID that is registered: only ' +
        'you move it to another session, with autocode agents register ID ' +
        '--session SES (and --force while the old session still exists).',
    );
    const idle = rows(table)[4]![1]!;
    expect(idle).toContain('end of its last turn');
    // never from before the wake was set
    expect(idle).toContain('or from when the wake was set if that is later');
    // once in each stretch; with repeat, again within one
    expect(idle).toContain('once in each idle stretch');
    expect(idle).toContain('also of a turn this wake started');
    expect(idle).toContain(
      'With repeat, again within one stretch, each time that long passes',
    );
    expect(rows(table)[2]![1]).toContain('a time that has passed is refused');
    const checks = text(page.querySelector('ul.checks'));
    expect(checks).toContain('exit 0 wakes the agent');
    expect(checks).toContain('exit 1 skips');
    expect(checks).toContain('three in a row');
    // a worked check, with its exit codes beside it (the 1.0.0 pass)
    const wakes = section(page, 'wakes');
    for (const part of [
      'autocode wake set kaggle:lead results --trigger "every 30m"',
      '--check "test results.csv -nt .seen && touch .seen"',
      'exits 0 only when results.csv is newer than the marker .seen',
      'Otherwise the check exits 1',
      'A check costs no model calls',
      // -nt is bash's: the check runs with bash -c
      'The check runs in bash',
    ])
      expect(wakes, part).toContain(part);
  });

  it("lists the owner's commands and the ones for an agent's scripts", async () => {
    const page = await open();
    const commands = rows(page.querySelector('table.commands')).map(
      (r) => r[0],
    );
    for (const command of [
      'autocode info',
      'autocode agents [PATTERN]',
      'autocode hosts',
      'autocode inbox [--all] [--match PATTERN]',
      'autocode inbox close --all [--match PATTERN]',
      'autocode answer ITEM TEXT...',
      'autocode pause AGENT / resume AGENT',
      'autocode stop-all / resume-all',
      'autocode wakes [AGENT]',
      'autocode fire AGENT WAKE [--text TEXT]',
      'autocode send TO TEXT...',
      'autocode messages [--from PATTERN] [--to PATTERN]',
      'autocode locks [PATTERN]',
      'autocode locks release NAME AGENT',
      // the 1.0.0 pass: the commands the tasks need were not in the table
      'autocode settings set KEY VALUE [--agent ID | --match PATTERN]',
      'autocode settings unset KEY [--agent ID | --match PATTERN]',
      // 1.6.13 (the owner, 2026-12-26: "a way to set rule priority from cli")
      'autocode settings move PATTERN --first / --last / --before OTHER',
      'autocode token rotate AGENT',
      'autocode token rotate --admin / --consumer',
      'autocode job cancel RUN [--text WHY]',
      'autocode batch start JOB --texts FILE',
      'autocode job delete-session RUN',
      'autocode messages read ID',
    ])
      expect(commands, command).toContain(command);
    // Gone (the owner, 2026-11-07): files, a wake's end, a read to a file.
    for (const flag of ['--file', '--end', '--out'])
      expect(commands.join(' '), flag).not.toContain(flag);
    // In an agent's shell the CLI is me, fire, send and batch (1.8.0) only.
    expect(
      [...page.querySelectorAll('ul.scripts li > code:first-child')].map((c) =>
        text(c),
      ),
    ).toEqual([
      'autocode me',
      'autocode fire me NAME [--text TEXT]',
      // 1.1.0: --report marks a message to the owner that needs no answer
      'autocode send TO TEXT... [--subject S] [--reply-to ID] [--report]',
      'autocode batch start JOB --texts FILE',
    ]);
    expect(text(page.querySelector('#scripts ~ pre'))).toContain(
      'autocode fire me',
    );
    // where the binary is, and which token the CLI uses (1.0.0)
    const cli = section(page, 'cli');
    for (const part of [
      '~/.autocode/bin/autocode',
      'echo \'export PATH="$HOME/.autocode/bin:$PATH"\' >> ~/.bashrc',
      'the admin token in the client config',
      "the server's own ~/.autocode/admin.token, when the URL is this " +
        "machine's (127.0.0.1 or localhost)",
      // what the consumer token opens, and nothing else
      'the consumer token in the client config, which is enough for info, ' +
        'hosts, agents, costs, settings (to read) and history; every other ' +
        'command is refused',
      "when its client config's URL is http://127.0.0.1:4848",
      'Every command that prints data takes --json',
    ])
      expect(cli, part).toContain(part);
    expect(section(page, 'scripts')).toContain(
      'puts ~/.autocode/bin first in their PATH',
    );
    expect(section(page, 'scripts')).toContain(
      'In the shells of every session of a connected folder, and in wake ' +
        'checks',
    );
    expect(section(page, 'scripts')).toContain(
      "four commands for the agent, besides info and the machine's set-up " +
        'commands',
    );
    // how to type an answer, one form per kind
    const answer = rows(page.querySelector('table.commands')).find(
      (r) => r[0] === 'autocode answer ITEM TEXT...',
    )![1];
    expect(answer).toContain('autocode answer ITEM once');
    expect(answer).toContain('autocode answer ITEM reject too risky');
    expect(commands).toContain('autocode costs AGENT');
    expect(commands).toContain('autocode costs --days N');
  });

  it('gives the settings with their defaults, and how to set one for an agent', async () => {
    const page = await open();
    // messages come whole; into a running turn at its next step; list, read
    // and wait (the owner, 2026-11-09)
    const messages = section(page, 'messages');
    expect(messages).toContain('whole');
    expect(messages).not.toContain('inline_limit');
    for (const part of [
      'at its next step',
      'action=list',
      'action=read',
      'action=wait',
      'processed once',
      // the owner, 2026-11-09: how agents write to you
      'Agents are told to write to you briefly',
      // a message's state is processed, never "read" (2026-11-10)
      'The Messages tab shows what became of each message',
    ])
      expect(messages).toContain(part);
    // a message to the owner is processed when it is answered or closed:
    // said once, with the other ways, on the Messages tab
    expect(section(page, 'web-messages')).toContain(
      'inbox: you answered or closed it in the Inbox',
    );
    /*
     * 1.3.0 (the owner, 2026-11-29: "separate settings into groups - for
     * the server and for agents ... and prefix each one with server.,
     * agent., etc."): the server's settings, then the agents' under their
     * topics; every name with its group.
     */
    const table = page.querySelector('table.settings-help')!;
    expect(
      [...table.querySelectorAll('tr.topic th')].map((th) => text(th)),
    ).toEqual([
      'Server',
      'Agents: Delivery',
      'Agents: Asks',
      'Agents: Wakes and Jobs',
      'Agents: Session',
      'Agents: Costs',
      'Agents: Retries',
      // 1.5.0 (the owner, 2026-12-12)
      'Agents: Model Fallback',
    ]);
    const settings = rows(table).filter((r) => r.length > 1);
    expect(settings.map((r) => r.slice(0, 2))).toEqual([
      ['server.timezone', "the server machine's"],
      ['server.history_days', '30'],
      // 1.0.1 (the owner, 2026-11-19: "fix for stale host records")
      ['server.host_expire_after', '1d'],
      // 1.1.0 (the owner, 2026-11-20): reports close by themselves
      ['server.report_close_after', '7d'],
      // 1.3.0 (the owner, 2026-11-29: "lets make it 3h")
      ['server.active_threshold', '3h'],
      ['agent.min_interval', '1m'],
      ['agent.max_tool_wait', '5m'],
      ['agent.question_mode', 'ask'],
      [
        'agent.auto_answer_text',
        'Act according to your best judgement and safe practices to ' +
          'achieve my goals.',
      ],
      ['agent.permission_mode', 'ask'],
      ['agent.approval_mode', 'ask'],
      // 1.1.0-rc5: periodic wakes that agents set
      ['agent.wake_mode', 'allow'],
      // rc2 and rc3 (the owner, 2026-11-09)
      ['agent.job_mode', 'ask'],
      ['agent.check_timeout', '60s'],
      // 1.1.0 (the owner, 2026-11-20): a check may do the routine pass
      ['agent.check_timeout_max', '10m'],
      ['agent.check_output', '2000'],
      // 1.6.6 (the owner, 2026-12-23: "give it 1 minute by def,
      // configurable")
      ['agent.run_stop_after', '1m'],
      // 1.6.7 (the owner, 2026-12-23): how long a failed run's session is kept
      ['agent.run_keep_failed', '1d'],
      ['agent.compact_at', '50% max 500000'],
      ['agent.expire_after', '14d'],
      ['agent.daily_usd', 'off'],
      ['agent.cap_warn', '90%'],
      ['agent.retry_interval', '1m'],
      ['agent.retry_attempts', '0'],
      ['agent.filter_recovery', 'retry compact'],
      // 1.6.0 (the owner, 2026-12-19): a context that is too long
      ['agent.overflow_recovery', 'compact'],
      ['agent.effort_return', '10m'],
      ['agent.fallback', 'on'],
      ['agent.fallback_after', '3'],
      // 1.10.0 (the owner, 2026-12-31): a short rate limit waits
      ['agent.rate_limit_wait', '10m'],
      ['agent.fallback_unknown', 'on'],
      ['agent.fallback_return', '30m'],
    ]);
    // the model fallback, where failed turns are explained, and its
    // commands
    for (const part of [
      'A model that keeps failing. When a provider is down, every turn on ' +
        'its models fails',
      'autocode fallback set MODEL SUBSTITUTE',
      'After agent.fallback_after failed turns in a row (3) the agent goes ' +
        'on with the substitute, and the failed turn is retried at once',
      // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "a model
      // marked down per machine"): Autocode's mark is for one machine
      "The model is then marked down on that agent's machine: every " +
        'other agent on it there moves at its first failed turn, and your ' +
        "Inbox gets one alert for that machine's outage",
      'Agents on other machines stay on the model; a mark by your hand ' +
        'holds on every machine',
      'An agent goes back to its own model between turns',
    ])
      expect(section(page, 'retries'), part).toContain(part);
    // 1.5.4: it is not among the failures that are not retried (the page
    // called it "an unknown model")
    expect(section(page, 'retries')).not.toContain('an unknown model');
    // the table on the Settings tab, and an agent that is away on Agents
    for (const part of [
      "Model Fallback: which model takes a model's place when it keeps " +
        'failing',
      'To add a row, type Model and Substitute as provider/model under the ' +
        'table, or pick them from the list',
      'Edit, Mark Down or Mark Up, and Remove are in each row',
      'The heading says how many models are down, also while the part is ' +
        'folded',
    ])
      expect(section(page, 'web-settings'), part).toContain(part);
    expect(section(page, 'web-agents')).toContain(
      'An agent that the model fallback moved to a substitute shows its own ' +
        'model in amber under the model, like away from ' +
        'gateway/claude-opus-5-5@high',
    );
    for (const command of [
      'autocode fallback set MODEL SUBSTITUTE [--shift N] [--effort EFFORT]',
      // 1.6.0: an effort by its name, for every agent
      'autocode fallback set MODEL SUBSTITUTE --always EFFORT',
      'autocode fallback rm MODEL',
      'autocode fallback down MODEL',
      'autocode fallback up MODEL',
      'autocode fallback defaults [--yes]',
      // 1.6.0: the models' learned windows
      'autocode windows',
      'autocode windows clear MODEL',
    ])
      expect(section(page, 'commands'), command).toContain(command);
    // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6"): the effort by
    // its name, and the warning for a provider without Autocode's tools
    for (const part of [
      'or with --always EFFORT to name the effort that every agent gets ' +
        'there',
      "A substitute on a provider where a session has none of Autocode's " +
        'tools is set with a warning, and the table marks it',
      // 1.8.4 (the owner, 2026-12-30): it is the OpenCode plugin's doing
      'That is so for cursor with the OpenCode plugin ' +
        '@stablekernel/opencode-cursor, and not with ' +
        'cursor-opencode-provider: Autocode finds out in each open folder.',
    ])
      expect(section(page, 'retries'), part).toContain(part);
    // 1.6.13 (the owner, 2026-12-26: "yes"): a run and its commands
    for (const part of [
      "A job's run that waited for a command of its own is told that the " +
        'command is gone, also when a turn runs in its session',
      "on its way, a job's run that waits for a command of its own.",
    ])
      expect(section(page, 'retries'), part).toContain(part);
    expect(section(page, 'retries')).toContain(
      'autocode fallback defaults proposes a row for each model that your ' +
        'agents run on and that has none: the same model through another ' +
        'provider, else the nearest model of its line, and never a variant ' +
        'of it',
    );
    expect(settings.find((r) => r[0] === 'server.active_threshold')![2]).toBe(
      'an agent counts as active this long after its last activity (0: ' +
        'every agent does). Only active agents are told at once when their ' +
        'settings change',
    );
    expect(section(page, 'settings')).toContain(
      "Every setting's name says whose it is. A server. setting is the " +
        "server's alone: it has one value. An agent. setting holds per " +
        'agent, and Autocode uses the first of these that exists:',
    );
    expect(section(page, 'settings')).toContain(
      "Renamed in 1.3.0: every setting's name got its group in front " +
        '(daily_usd is agent.daily_usd, timezone is server.timezone). What ' +
        'you had set is renamed with the upgrade; an old name is refused, ' +
        'and the message names the new one.',
    );
    expect(section(page, 'web-settings')).toContain(
      'Agent Settings: the settings that hold per agent (agent.), under ' +
        'their topics. A value here holds for all agents; the agent rules ' +
        'and the per-agent overrides change it further.',
    );
    expect(settings.find((r) => r[0] === 'agent.wake_mode')![2]).toBe(
      'periodic wakes an agent sets (every, cron, idle): set at once, ' +
        'with nobody asked (allow), you approve them first (ask), or ' +
        'refused (deny)',
    );
    /*
     * 1.1.0-rc6 (the owner, 2026-11-22: "lets rename: "approve" to "allow"
     * "auto" to "auto_answer" "off" to "deny""): the mode values by their
     * new names, and what was renamed.
     */
    const does = (key: string) => settings.find((r) => r[0] === key)![2];
    expect(does('agent.question_mode')).toBe(
      'where questions go: you (ask), answered at once (auto_answer), ' +
        'agent:<id> or job:<name>',
    );
    expect(does('agent.auto_answer_text')).toBe(
      'the answer that auto_answer gives',
    );
    expect(does('agent.permission_mode')).toBe(
      'where permission prompts go: you (ask), allowed once at once ' +
        '(allow), agent:<id> or job:<name>',
    );
    expect(does('agent.approval_mode')).toBe(
      'where approvals go: you (ask), approved at once (allow), ' +
        'agent:<id> or job:<name>',
    );
    expect(does('agent.job_mode')).toBe(
      'jobs an agent sets: you approve them first (ask), set at once ' +
        '(allow), or refused (deny)',
    );
    // 1.2.3 (the owner, 2026-11-29: "i want agents tp be informed when
    // their effective settings are altered"), and 1.3.0 (only the agents'
    // settings, only active agents at once, the others in their next turn)
    for (const part of [
      'An active agent is told when its settings change: each registered ' +
        'agent that is active and for whom a value of an agent. setting ' +
        'really changed gets one notice, [autocode] your settings changed, ' +
        'with each setting, what it is for, its value before and its ' +
        'value now.',
      'Active means that it works now, or that its last activity is less ' +
        'than server.active_threshold ago (3 hours unless you set another; ' +
        '0: every agent).',
      'An agent that is not active is not woken: it gets the notice ' +
        'inside its next turn.',
      "A change of a server. setting tells nobody, and a job's run is not " +
        'told; but a longer server.active_threshold makes more agents ' +
        'active, and those are told at once what waited for them.',
      'so a change of a value for all agents wakes every active agent it ' +
        'holds for.',
    ])
      expect(section(page, 'settings')).toContain(part);
    expect(section(page, 'settings')).toContain(
      'Renamed in 1.1.0-rc6: approve is now allow (agent.permission_mode, ' +
        'agent.approval_mode, agent.job_mode, agent.wake_mode), auto is now ' +
        'auto_answer (agent.question_mode), and off is now deny ' +
        '(agent.job_mode, agent.wake_mode). What you had set is renamed with ' +
        'the upgrade; an old name is refused, and the message names the new ' +
        'one. off keeps its name where it means not in use ' +
        '(agent.compact_at, agent.daily_usd, agent.filter_recovery).',
    );
    expect(section(page, 'asks')).toContain(
      'auto_answer, for questions only: Autocode answers at once with the ' +
        'text in agent.auto_answer_text;',
    );
    expect(section(page, 'asks')).toContain(
      'allow, for permissions and approvals: Autocode allows once, or ' +
        'approves, at once;',
    );
    expect(section(page, 'jobs')).toContain(
      'allow sets it at once; deny refuses.',
    );
    // 1.1.0-rc5: 0 means never
    expect(settings.find((r) => r[0] === 'agent.expire_after')![2]).toBe(
      "unregister an agent this long after its session's last turn (0: " +
        'never); an agent that you or Stop All paused is kept',
    );
    expect(section(page, 'wakes')).toContain(
      'With agent.wake_mode ask, a periodic wake that an agent sets for ' +
        'itself ' +
        '(every, cron, idle) is not set at once: an approval comes to your ' +
        "Inbox with the wake's exact terms, and the wake is set once you " +
        'approve it. With deny such a wake is refused. One-time wakes, and ' +
        'the wakes you set yourself, are never asked for. The default, ' +
        'allow, sets every wake at once: the agent asks nobody, and ' +
        'nothing comes to your Inbox.',
    );
    // 1.1.0-rc5 (the owner, 2026-11-22): a prompt has no footer line
    expect(section(page, 'sees')).toContain(
      "The last line says the server's time, the agent's context and its " +
        'spend today, and ends with how the agent gets help: "autocode_me ' +
        'action=help" for more info.',
    );
    expect(text(page)).not.toContain('-- Autocode');
    // (two code words side by side keep the space between them: the page
    // said "job_modeask" before 1.1.0-rc5)
    expect(section(page, 'jobs')).toContain(
      'With agent.job_mode ask (the default) an approval',
    );
    for (const mode of [
      'agent.question_mode',
      'agent.permission_mode',
      'agent.approval_mode',
    ]) {
      const does = settings.find((r) => r[0] === mode)![2];
      expect(does, mode).toContain('agent:<id>');
      expect(does, mode).toContain('job:<name>');
    }
    const attempts = settings.find((r) => r[0] === 'agent.retry_attempts')!;
    expect(attempts[2]).toContain('0: no limit');
    // what server.history_days keeps, and that a day's spend stays 31 days at
    // least (the page said "at least 31 days" beside a default of 30)
    const kept = settings.find((r) => r[0] === 'server.history_days')![2];
    for (const part of [
      'the history, messages, closed Inbox items, answered asks and ended ' +
        'runs',
      'Spend per day is kept that long too, and 31 days at least',
      'totals are kept for good',
    ])
      expect(kept, part).toContain(part);
    // Every setting is used now: none is kept for a later tier; listen is
    // said whole, not as a line on its own.
    const after = text(page.querySelector('table.settings-help + p'));
    expect(after).not.toContain('later tier');
    expect(after).toContain('listen');
    // read at the start, unless the service was installed with --listen
    expect(after).toContain(
      'is read when the server starts, but only if the service was ' +
        'installed without --listen',
    );
    // which value counts, in order, and how to set each kind
    const intro = section(page, 'settings');
    expect(intro).not.toContain('These are in use now');
    expect(
      [...page.querySelectorAll('#settings + p + ol > li')].map((li) =>
        text(li),
      ),
    ).toEqual([
      "the agent's own value;",
      'the first rule whose pattern matches its ID, like kaggle:*;',
      'the value for all agents;',
      'the built-in default.',
    ]);
    for (const part of [
      'autocode settings set server.active_threshold 6h',
      'autocode settings set agent.min_interval 5m',
      "autocode settings set agent.daily_usd 20 --match 'kaggle:*'",
      'autocode settings set agent.daily_usd 50 --agent kaggle:lead',
      'autocode settings unset agent.daily_usd --agent kaggle:lead',
      'autocode settings --agent kaggle:lead',
    ])
      expect(intro, part).toContain(part);
  });

  it('explains jobs: a worked example, for agents, on the Jobs tab and in the commands', async () => {
    const page = await open();
    const jobs = section(page, 'jobs');
    // a run's ID is its start minute in UTC (the review of 0b2)
    expect(jobs).toContain('the minute it started, in UTC');
    expect(jobs).toContain('daily-report:2026-11-08T17:00');
    expect(jobs).not.toContain('daily-report:2026-11-08T09:00');
    for (const part of [
      'fresh session',
      'autocode_me action=jobs',
      'autocode_me action=run job=',
      'text=',
      '[autocode] result of run',
      // 1.2.2 (the owner, 2026-11-29: "yes both"): an agent reads what
      // each of its runs cost
      '[autocode] result of run daily-report:... ($1.02), with what the ' +
        'run cost',
      'A plus after the figure, ($1.02+), says that the run ended inside ' +
        'its last step',
      "autocode_me action=status lists the agent's runs of today, each " +
        'with its state and cost',
      'autocode_me action=finish result=',
      // 1.8.2: a run says itself that it failed
      'autocode_me action=finish failed=true result=WHY: it counts as ' +
        'failed, in a batch too',
      // 1.6.6: a run's end is the end of its session's work
      'A session that works on after it is stopped after 1 minute ' +
        "(agent.run_stop_after), or at the run's time limit when that " +
        'comes first',
      'A stop that does not take is sent again, a minute later and then ' +
        'at twice the time each, and you get an alert at the second.',
      // the review before 1.6.6: a kept session after its run's end
      'A turn that begins there by itself, as when a command that the ' +
        'run left in the background ends, is stopped at once.',
      'one run at a time',
      // 1.6.0 (the owner, 2026-12-19: "cant we just allow multiple runs
      // of the same job in parallel?")
      'A job has one run at a time, unless it says more: --max-runs N, ' +
        'or Runs at a Time on the Jobs tab, up to 50',
      'at that limit a scheduled one is skipped, and one asked for is ' +
        'refused',
      // (the review before 1.6.0: one start a minute stays for a job
      // with one run at a time)
      'With several at a time, a further run of the same minute has .2, ' +
        '.3 at the end of its ID; a job with one run at a time starts at ' +
        'most one run a minute, cancelled ones not counted',
      "Runs of one job work in the job's folder at the same time",
      // the owner, 2026-11-09 (rc2): whom a run counts for; agents' jobs
      "A run of an agent's own job counts for that agent, whoever started " +
        'it; scheduled runs too',
      'A run of a job of yours counts for the agent that started it',
      'One started by another run counts as that run does',
      'one that answers an ask counts for the agent that asked',
      "the job's own row on Costs, job:",
      'autocode_me action=job_set',
      // 1.6.7 (the owner, 2026-12-23: "we should be able to see all
      // information about our jobs.", and "yes" to the five points)
      'Set again, a job changes only in the settings that the agent gives.',
      'autocode_me action=job_show job=NAME shows an agent any job whole: ' +
        'every setting, its prompt, and when and by whom it was last changed.',
      "When you edit or delete an agent's job, the agent is told what " +
        'changed. It cannot overwrite an edit of yours that it has not ' +
        'seen: its call is refused once, with what you set.',
      'An effort (--variant) that the model does not offer is refused when ' +
        'the job is set, with the ones it offers.',
      'Edit on the Jobs tab sets only what you change in the form; ' +
        'autocode job set replaces the whole job.',
      'its session is kept for a day, for you to look at, and then deleted ' +
        '(agent.run_keep_failed). Type into it to keep it.',
      'agent.job_mode',
      'the job exists once you approve it',
      // the 1.0.0 pass: every morning at 9, the result to the owner
      'autocode job set daily-report --host HOST --model MODEL',
      '--trigger \'cron "0 9 * * *"\'',
      'HOST is the ID of the folder the job runs in',
      'MODEL is provider/model',
      "The job runs every day at 09:00, in the server's time zone",
      'Without --to the result goes to you',
      'once, at the next 09:00; the job stays, with no next run',
    ])
      expect(jobs, part).toContain(part);
    expect(jobs).not.toMatch(/kaggle|casmi/i);
    const tab = section(page, 'web-jobs');
    // a run's model and effort (the owner, 2026-11-28: "also, display
    // model/effort in runs table")
    expect(tab).toContain(
      'The columns: Run, Started By, Model with its effort (what the run ' +
        'started with: a job set again later does not change them), State',
    );
    // 1.4.0 (the owner, 2026-12-05: "i want jobs to have cost today col";
    // "rename run now button to run and ask for prompt only when we click
    // it")
    for (const part of [
      'Cost Today (what its runs spent today, all of them)',
      'Run starts a run. It asks first for text to add to the job’s ' +
        'prompt: leave it empty for none, or cancel to start no run',
    ])
      expect(tab, part).toContain(part);
    expect(tab).not.toContain('Run Now');
    expect(tab).not.toContain('field beside it');
    // 1.4.0 (the owner, 2026-12-05: "make job runs appear as expanding
    // sub-row on each job row", "for each job and run show its prompt")
    for (const part of [
      "A click on a job's row opens it: a row under it shows the job's " +
        'prompt and its runs, newest first',
      'One job is open at a time',
      "A click on a run's row opens it: the prompt that the run was sent, " +
        'whole, and its whole result',
      'A run from before 1.4.0 has no prompt kept',
      'The runs of jobs that were deleted since are under Deleted jobs',
    ])
      expect(tab, part).toContain(part);
    expect(tab).not.toContain('under Runs: the runs');
    expect(tab).not.toContain('you pick in Job');
    for (const part of [
      'Run starts a run',
      'Set a Job',
      'Set Job',
      'Edit',
      'Delete',
      'runs',
      'Delete Session',
      'Job',
      'Last Run',
      'Set By',
    ])
      expect(tab, part).toContain(part);
    const commands = rows(page.querySelector('table.commands')).map(
      (r) => r[0],
    );
    for (const command of [
      'autocode job set NAME --host H --model M --prompt P --trigger T ' +
        '[--to TO] [--timeout 1h] [--run-usd 2] [--max-runs N] ' +
        '[--keep-session]',
      'autocode job list',
      'autocode job run NAME [--text T]',
      'autocode job runs [NAME]',
      'autocode job delete NAME',
    ])
      expect(commands, command).toContain(command);
    expect(text(page.querySelector('#learn + ul'))).toContain('action=jobs');
  });

  it('explains asks: questions, permissions and approvals, for agents and in the Inbox', async () => {
    const page = await open();
    const asks = section(page, 'asks');
    for (const part of [
      'question tool',
      'agent.question_mode',
      'agent.auto_answer_text',
      'agent.permission_mode',
      'agent.approval_mode',
      'autocode_approval action=ask',
      'action=wait',
      '[autocode] approval "deploy the new model" approved',
      'agent:team:lead',
      'job:<name>',
      'autocode_message action=answer',
      'action=escalate',
      'the first answer counts',
      'Only you can answer Allow Always',
      'waiting',
    ])
      expect(asks, part).toContain(part);
    expect(asks).not.toMatch(/kaggle|casmi/i);
    expect(text(page.querySelector('#learn + ul'))).toContain(
      'autocode_approval',
    );
    const tab = section(page, 'web-inbox');
    // the box is "Closed" (the owner, 2026-11-09)
    expect(tab).toContain('The Closed box lists');
    expect(tab).not.toContain('Show Closed');
    // the Agent filter (the owner, 2026-11-17)
    expect(tab).toContain(
      'Agent filters by agent ID: the agent of an item, or the agent an ask ' +
        'was sent to',
    );
    // Close All (the owner, 2026-11-17): the messages and alerts shown, of
    // the Agent filter's agents; asks stay open
    expect(tab).toContain(
      'Close All closes every open message and alert shown, after you confirm',
    );
    expect(tab).toContain("With an Agent filter, only that filter's items");
    expect(tab).toContain(
      'Close All never closes questions, permissions or approvals',
    );
    for (const part of [
      'questions',
      'permission prompts',
      'approvals',
      'Sent To',
      'note',
      'the first answer counts',
    ])
      expect(tab, part).toContain(part);
    // how to answer each kind is with the day's work now (The Inbox)
    const inbox = section(page, 'inbox');
    for (const part of [
      'Allow Once',
      'Allow Always',
      'OpenCode saves the rule for the project',
      'only you',
      'Reject',
      'Approve',
      'expire',
      // how the owner learns that an item came
      'Autocode sends you no notification',
      // an ask that is ignored (the 1.0.0 pass)
      'If you do not answer',
      'An approval with an expiry is rejected when the time passes',
      'One without an expiry waits until you answer',
      // a Subagent's ask outlives its agent's turn (OpenCode 2.3)
      "One that a Subagent asked stays open after its agent's turn ended, " +
        'until it is answered or the Subagent stops',
      // the approval of an agent's job holds nothing up
      'The approval of a job that an agent set is the exception',
    ])
      expect(inbox, part).toContain(part);
    expect(rows(page.querySelector('table.kinds')).map((r) => r[0])).toEqual([
      'message',
      // 1.1.0: a message that an agent marked as a report
      'report',
      'alert',
      'question',
      'permission',
      'approval',
    ]);
    expect(section(page, 'web-agents')).toContain('waiting');
    const commands = rows(page.querySelector('table.commands'));
    const answer = commands.find(
      (r) => r[0] === 'autocode answer ITEM TEXT...',
    )?.[1];
    for (const part of [
      'question',
      'once',
      'always',
      'reject: why',
      'approve',
      'an option and a note',
    ])
      expect(answer, part).toContain(part);
  });

  // The 1.0.0 pass: whom a pattern reaches, with examples.
  it('shows whom a message reaches: an ID, a pattern, a list', async () => {
    const page = await open();
    const patterns = rows(page.querySelector('table.patterns'));
    expect(patterns.map((r) => r[0])).toEqual([
      'kaggle:lead',
      'kaggle:*',
      '*:lead',
      'kaggle:lead,kaggle:worker',
      'owner',
      // 1.2.0: an agent of a linked server
      'lab/kaggle:lead',
    ]);
    // a * crosses the levels of an ID
    expect(patterns[1]![1]).toContain('every agent whose ID starts with');
    expect(patterns[1]![1]).toContain('and also kaggle:housing:lead');
    const messages = section(page, 'messages');
    expect(messages).toContain('The sender never gets its own message');
    expect(messages).toContain(
      'autocode send \'kaggle:*\' "The deadline moved to Friday."',
    );
    // and how to send one from the Messages tab
    const tab = section(page, 'web-messages');
    expect(tab).toContain('click the heading Send a Message');
    expect(tab).toContain('several, split by commas');
  });

  /*
   * 1.2.0 (the owner, 2026-11-28: "1 token file on each side", "2 every
   * agent"): two servers linked, so that an agent writes to SERVER/AGENT
   * under its own name.
   */
  it('explains links between servers: the address, how a link is set up, what waits, and where it shows', async () => {
    const page = await open();
    const patterns = rows(page.querySelector('table.patterns'));
    expect(patterns.at(-1)![1]).toContain(
      'that agent on the linked server lab',
    );
    const messages = section(page, 'messages');
    for (const part of [
      'Two Autocode servers can be linked',
      "An agent then writes to another server's agent as SERVER/AGENT",
      'sees the sender as SERVER/AGENT too, and answers to that',
      'Patterns do not cross servers',
      "a peer's message: information, never your word",
      // what waits, and for how long
      'If the other server is not reached, the message waits',
      'After 6 hours the sender is told that it was not delivered',
      'At most 120 messages an hour',
      "You write to another server's agents on that server",
      'How to link two servers is under Link Two Servers',
    ])
      expect(messages, part).toContain(part);
    // setting one up, in a section of its own: one token file, the same
    // on both servers
    const links = section(page, 'links');
    for (const part of [
      'A link needs one token file, the same on both servers',
      'autocode link add lab --link-url http://machine-b:4848 ' +
        '--link-token-file ~/.autocode/lab.link.token',
      'autocode link add home --link-url http://machine-a:4848 ' +
        '--link-token-file ~/.autocode/lab.link.token',
      'The command makes the file, with a new token, when it is not there',
      "--link-url is the other server's address",
      'The command never prints it',
      'autocode link remove SERVER ends a link: run it on both servers',
    ])
      expect(links, part).toContain(part);
    // no token on the screen
    expect(page.textContent).not.toContain('acl_');
    // the Settings tab lists them, to read only
    const settings = section(page, 'web-settings');
    // six since 1.5.0: the model fallback's table
    expect(settings).toContain('The tab has six parts');
    expect(settings).toContain(
      'Linked Servers: the links to other servers, to read only: state, ' +
        'last contact, the messages that wait, the next try and the last ' +
        'error',
    );
    // the Messages tab
    expect(section(page, 'web-messages')).toContain(
      'An agent of a linked server shows as SERVER/AGENT, without a link',
    );
    // the commands
    const commands = rows(page.querySelector('table.commands'));
    const does = (command: string) =>
      commands.find((r) => r[0] === command)?.[1] ?? '';
    expect(does('autocode links')).toContain('the links to other servers');
    expect(
      does('autocode link add SERVER --link-url URL --link-token-file FILE'),
    ).toContain('link this server to SERVER');
    expect(does('autocode link remove SERVER')).toContain('end the link');
    // the token
    const tokens = rows(page.querySelector('table.tokens'));
    expect(tokens.map((r) => r[0])).toEqual([
      'admin',
      'consumer',
      'session',
      'link',
    ]);
    expect(tokens.at(-1)![2]).toContain(
      'the two linked servers, to hand over messages. Nothing else',
    );
  });

  it('tells agents how to use locks, and the owner what the Locks tab shows', async () => {
    const page = await open();
    const locks = section(page, 'locks');
    for (const part of [
      'autocode_lock',
      'action=acquire',
      'ttl',
      'max',
      'mode=queue',
      'mode=try',
      'renew',
      'release',
      'list',
      '[autocode] lock "gpu-0" granted',
      '[autocode] lock "gpu-0" expired',
      '[autocode] lock "gpu-0": out of the queue',
      // mode=queue: the agent is put in the queue, in arrival order
      'Otherwise it joins the queue, in arrival order',
      'leave the queue',
    ])
      expect(locks, part).toContain(part);
    // No waiting for a lock inside the tool call (the owner, 2026-11-07).
    expect(locks).not.toMatch(/mode=wait|seconds|max_tool_wait/);
    // Generic examples: no project's names.
    expect(locks).not.toMatch(/kaggle|casmi/i);
    expect(text(page.querySelector('#learn + ul'))).toContain('autocode_lock');
    expect(text(page.querySelector('#sees ~ pre'))).toContain(
      '[autocode] lock "gpu-0" granted',
    );
    const tab = section(page, 'web-locks');
    for (const part of [
      'type',
      'holders',
      'queue',
      'Mutex',
      'places',
      'Release',
      'told',
      'next in the queue',
      'Remove',
      'out of the queue',
      'move up',
      'The Lock filter matches lock names',
    ])
      expect(tab, part).toContain(part);
    const commands = rows(page.querySelector('table.commands'));
    const does = (command: string) =>
      commands.find((r) => r[0] === command)?.[1] ?? '';
    expect(does('autocode locks [PATTERN]')).toContain('queue');
    expect(does('autocode locks release NAME AGENT')).toContain(
      'take it out of the queue',
    );
    // A lock's waiting agents are its queue now, not its line (the owner,
    // 2026-11-05).
    for (const [where, words] of [
      ['locks', locks],
      ['web-locks', tab],
      ['commands', does('autocode locks [PATTERN]')],
      ['release', does('autocode locks release NAME AGENT')],
    ])
      expect(words, where).not.toMatch(/\bline\b/);
  });

  /*
   * 1.4.0 (the owner, 2026-12-05: "a tab that will show a diagram of how
   * agents are \"connected\" to each other through messages. it should also
   * have filter and unregistered tick and Days field"; "add an option to
   * set circle sizes based on cost in x days, outgoinjg messages, incloming
   * messages, all messages"; "just show them as brief tooltip over agent's
   * circle"; "move legenbd to bottom"). The Help page says what the Graph
   * tab draws and what each of its controls does.
   */
  it('explains the Graph tab: what it draws, the tooltip, dragging, Size, the filter, Days and Unregistered', async () => {
    const page = await open();
    const graph = section(page, 'web-graph');
    for (const part of [
      'Who wrote to whom, as a drawing',
      'Each end of a message is a circle with its ID under it',
      'agents of linked servers, which are squares',
      "Autocode's own notices are not counted",
      'One line joins two that wrote to each other, for both directions',
      'It is thicker for more messages',
      'two that write a lot stand close, so a team shows as a cluster',
      'The same messages give the same picture',
      'A registered agent that wrote nothing in the period stands alone',
      // no side panel: a tooltip
      'Point at a circle to see its ID, its machine, what it sent and ' +
        'received, and what it spent in the period',
      'What is not joined to it is dimmed',
      'A click on the circle, or the Esc key, closes the tooltip',
      'Point at a line to see the count each way',
      'Drag a circle to move it. It stays where you drop it, and the ' +
        'others give way. A double click lets it go',
      'The tab loads again every 10 seconds, and every circle keeps its ' +
        'place',
      'Refresh loads now and lays all out again',
      // the four sizes
      "Size says what a circle's size means: All Messages (sent plus " +
        'received), Sent, Received or Cost',
      "With Cost a circle's width is in proportion to what the agent " +
        'spent in the period',
      'twice the spend is twice as wide, and no circle is smaller than ' +
        'the smallest size',
      'Turn the mouse wheel over the drawing, or pinch on a trackpad, ' +
        'to zoom in around the pointer',
      'hold Ctrl (⌘ on a Mac) to zoom anywhere',
      'when its width changes, or its height by much, all is laid out again',
      'Reset Zoom shows all of it again',
      'The amount stands under its name',
      'the runs it paid for',
      'No spend is counted here for you and for agents of linked ' +
        'servers: their marks are empty',
      'Agent filters by agent ID. A message shows when either of its ' +
        'ends fits',
      'Enter a number in the Days field to see only that many last days, ' +
        "today included, by the server's days",
      'The Unregistered box, off by default, adds the IDs that are not ' +
        'registered now, with a dashed outline',
      'The filter, the days, the box and the size are kept in the ' +
        "page's address",
      'The colours go by the first part of an ID',
      'The legend is above the drawing',
    ])
      expect(graph, part).toContain(part);
    // the part stands where the tab does: after Agents, before Inbox
    const ids = [...page.querySelectorAll('article h3')].map((h) => h.id);
    expect(
      ids.slice(ids.indexOf('web-agents'), ids.indexOf('web-inbox') + 1),
    ).toEqual(['web-agents', 'web-graph', 'web-inbox']);
    // its days are the server's, as the Costs tab's
    expect(section(page, 'web')).toContain(
      "The Costs and Graph tabs count the server's days",
    );
  });

  // Tier 0g (the owner, 2026-11-08).
  it('explains spend and context: the Costs tab, the Agents column, the CLI and the notice before a compaction', async () => {
    const page = await open();
    const costs = section(page, 'web-costs');
    for (const part of [
      'spend today',
      'in total',
      'daily cap',
      // its last 7 days, a bar per day, right after the cap
      'Last 7 Days is a chart, one bar per day, today at the right',
      // a day's value and date show on hover
      'Hover over a bar, or tab to it, to see its date and spend',
      'every 5 seconds',
      'Days',
      'unregistered',
      'Agent filters by agent ID',
      'the total of what is listed',
      // the Days field, and the row's two buttons (1.2.0; the owner,
      // 2026-11-28: "split detauls into 2 buttons - Days and Turns"; one
      // button, Details, before)
      'Enter a number in the Days field above the table: Total and the ' +
        'totals row then count only that many last days',
      "Two buttons in a row open that agent's numbers over the period of " +
        'the Days field; one is open at a time',
      // no heading names an open table (the owner, 2026-11-28: "remove
      // text before tables in expanded views for days and details")
      "Days opens the agent's spend by day, newest first: Day, Spend, " +
        "Turns and Steps, the day's own Split bar",
      "Of Which: how much of the day's spend was Reload, Warming, the " +
        "Subagents' and its Job Runs'",
      'A day from before the split was kept shows a dash',
      'The Unregistered box, on by default, keeps the unregistered agents ' +
        'that spent something',
      "right of Refresh is when the data was read, in the server's time " +
        'and zone',
      // 1.1.0-rc7: by kind, by Subagents, by what started the turn
      'Split is one bar per agent: its spend by kind over the period',
      // the owner, 2026-11-28, for 1.2.1: "make cache writes d69ced
      // color / make cache reads green / make input sky blue / make output
      // pastel light orange" (pink, blue, green and pastel yellow before)
      'cache writes in light purple, cache reads in green, input in sky ' +
        'blue and output in pastel orange',
      // the owner, 2026-11-27: its name, and a grey of its own
      'what could not be divided into kinds is Uncategorized, in a ' +
        'lighter grey on the dark theme and a darker one on the light',
      'Hover over the bar, or tab to it, for the dollars and the share of ' +
        'each',
      "Turns opens what started the agent's turns: for each cause the " +
        'turns, the spend and its share, the spend per turn, the reload, ' +
        "the Subagents' part and the cause's own Split bar",
      // 1.2.2 (the owner, 2026-11-29: "yes on last row")
      'A last row, Not Recorded, holds what the period spent before ' +
        'Autocode began to record what started a turn, so the table adds ' +
        "up to the period's spend",
    ])
      expect(costs, part).toContain(part);
    // 1.1.4: the table has no Subagents column (the owner, 2026-11-28);
    // their part shows under Days and Turns
    expect(costs).not.toContain(
      "Subagents is the part that ran in the agent's Subagents' sessions",
    );
    // the one button is gone
    expect(costs).not.toContain('Details button');
    expect(section(page, 'spend')).toContain(
      "Older days: click Days in the agent's row for its spend by day",
    );
    // 1.1.2: what a session spends between its turns
    const outside = section(page, 'spend');
    for (const part of [
      "One more row is no turn: Cache Warming is what OpenCode's warming " +
        "spends to keep the session's cache alive between turns",
      'They count toward the daily cap',
      "the pause stops turns, not OpenCode's warming",
      // the owner, 2026-11-28
      'Its Turns are its requests',
      // the owner, 2026-11-27: "can we give it more obvious name"
      "a step of a model without prices in OpenCode's list is counted " +
        'whole, as Uncategorized',
    ])
      expect(outside, part).toContain(part);
    // where the money goes, in words the owner can act on
    const money = section(page, 'spend');
    for (const part of [
      'Most of what a long-lived agent spends is not its answers',
      'Cache writes: context written to the provider',
      'Cache reads: context read back from the cache',
      'the first step of a turn loads the whole conversation: that is the ' +
        "turn's reload",
      'wake, message, owner, compaction, job, ask, retry',
      'The numbers start with v1.1.0-rc7',
    ])
      expect(money, part).toContain(part);
    const agents = section(page, 'web-agents');
    for (const part of [
      'model',
      'Spend',
      'Context',
      'The Unregistered box (off by default) adds the unregistered agents ' +
        'that spent something',
    ])
      expect(agents, part).toContain(part);
    // the owner, 2026-11-17: the model by its name ("why it doesnt say
    // fable 5.2")
    expect(agents).toContain(
      'its provider in grey, a slash and the model, like claude-agent/fable',
    );
    // the owner, 2026-11-17: "i want provider to be reflected in model cols"
    expect(agents).toContain(
      'Hover for its name where OpenCode has one, like Fable 5.2.',
    );
    // the owner, 2026-11-17: "for claude-agent provider also add version in
    // (), like claude-agent/fable (5.2)"
    expect(agents).toContain(
      'A claude-agent model also shows its version, like ' +
        'claude-agent/fable (5.2).',
    );
    // and "i want models/efforts tho be shown in the same way on agents
    // and jobs tabs"
    expect(section(page, 'web-jobs')).toContain(
      'Model with its effort (as on the Agents tab)',
    );
    // the owner, 2026-11-17: "add col in agents tab for model effort";
    // 2026-12-05: "not as separate col byt in model col after @ sign, like
    // nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5@high"
    expect(agents).toContain(
      'After the model and an @ comes its effort: how hard the model is ' +
        'set to think, like claude-agent/fable@high',
    );
    expect(agents).not.toContain('Effort: how hard');
    // 1.4.0: no longer OpenCode's alone to set (the owner, 2026-12-05:
    // "make it possible to changer model/effort of the agent from web ui")
    expect(agents).toContain(
      'You set both with a click on the model (below), or in OpenCode.',
    );
    // the owner, 2026-11-17: "working agent is active by definition"
    expect(agents).toContain(
      'Last Active: when its session last started or ended a turn, ran a ' +
        'step or called Autocode. A working agent is active now.',
    );
    expect(section(page, 'web-hosts')).toContain('the Offline box');
    // the two warnings a host's row can carry
    expect(section(page, 'web-hosts')).toContain(
      '"too old", under the OpenCode version',
    );
    expect(section(page, 'web-hosts')).toContain(
      '"no shell values", under the process',
    );
    expect(section(page, 'web-hosts')).toContain(
      'A host marked "too old" shows either way',
    );
    // 1.0.1 (the owner, 2026-11-19: "fix for stale host records")
    expect(section(page, 'web-hosts')).toContain(
      'An offline host leaves the list a day after it was last heard ' +
        'from (server.host_expire_after)',
    );
    expect(section(page, 'settings')).toContain(
      'forget a host this long after it was last heard from',
    );
    expect(section(page, 'commands')).toContain('autocode hosts rm HOST');
    // the owner, 2026-11-17: OpenCode 2.3.0 is the minimum
    expect(section(page, 'connect')).toContain('(2.3.0 or later)');
    expect(section(page, 'trouble')).toContain(
      'A host is marked "too old", or a tool says "this OpenCode is v2.2.0; ' +
        'Autocode needs v2.3.0 or later"',
    );
    // nothing on it is served; one alert, which does not come again
    const old =
      rows(page.querySelector('table.trouble')).find((r) =>
        r[0]!.startsWith('A host is marked "too old"'),
      )?.[1] ?? '';
    for (const part of [
      "Its sessions' tokens stop working",
      'tools answer with the reason',
      'its shells get no Autocode values',
      // what still works, and what waits
      'the mark names the version it needs',
      'opencode service restart',
      "the agents' wakes and messages wait until it is back",
      'OpenCode itself still works',
      "other machines' hosts are not touched",
      'You get one Inbox alert for the host and its OpenCode version; once ' +
        'closed it does not come again for server.history_days days',
      'The Hosts tab keeps the mark',
    ])
      expect(old, part).toContain(part);
    // and a run waits for its Subagents (OpenCode 2.3 runs them in the
    // background)
    // 1.6.13 (the owner, 2026-12-26: "yes"): and for its commands
    for (const part of [
      'A run does not end while a Subagent it started still works, while a ' +
        'command of its own still runs in the background, or while ' +
        "OpenCode's image tool is still making an image for it",
      'A run that calls finish waits for none of these',
      // (the owner, 2026-12-26: "b")
      'A run that ends its turn for a compaction goes on after it.',
      // (the owner, 2026-12-26: "job runs should know about their spending
      // as they go")
      'A run knows what it spent as it goes: its first prompt names its cap',
      'A run knows how long it has: its first prompt names its time limit',
    ])
      expect(section(page, 'jobs')).toContain(part);
    // the owner, 2026-11-17: a registered session's title is its ID
    expect(section(page, 'register')).toContain(
      "the session's title becomes @ and its ID, like @kaggle:housing:lead",
    );
    // the owner, 2026-11-17: a click on its description edits it; no Edit
    expect(agents).toContain('A click on a description edits it');
    expect(agents).not.toContain('Edit a description');
    // sorting, newest first by default; the Closed box keeps open items
    const web = section(page, 'web');
    // 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh when
    // new autocode version is available")
    expect(web).toContain(
      "After an upgrade the page reloads itself: it asks the server's " +
        'version every 10 seconds, and reloads when that is another than ' +
        'its own. You stay signed in, on the same tab. While a text of ' +
        'yours is not sent (an answer in your own words, a reason or a ' +
        "note, a message, a wake's or a job's form, a setting's new value) " +
        'it waits, and a line under the header says so, with Reload Now. A ' +
        'filter does not hold it back.',
    );
    expect(web).toContain('A click on a column heading sorts the table by it');
    expect(web).toContain('newest first');
    expect(web).toContain('History sorts what is loaded');
    // filters match anywhere; Messages has From and To (the owner, 2026-11-17)
    expect(web).toContain(
      'A filter field matches what you type anywhere in an ID',
    );
    // what is not true of every tab, and what a * does in a filter
    for (const part of [
      'the Costs tab every 5',
      'Hosts has no Refresh; Settings loads when you open it',
      'The Settings tables and the text columns do not sort',
      'A * inside what you type stands for any characters; the match is ' +
        'still anywhere in the ID',
      'The Agents tab is the exception: its filter is not kept',
    ])
      expect(web, part).toContain(part);
    expect(section(page, 'web-messages')).toContain(
      'The list holds the newest 200',
    );
    // the reserved IDs, and who is not unregistered after 14 days
    expect(section(page, 'register')).toContain(
      'owner, autocode and IDs that start with job: are reserved',
    );
    expect(section(page, 'register')).toContain(
      'unless you or Stop All paused it',
    );
    // "Agent" on the Jobs tab is OpenCode's, not Autocode's
    expect(section(page, 'web-jobs')).toContain(
      "Agent (OpenCode's own kind of agent, such as build; not an Autocode " +
        'agent)',
    );
    expect(section(page, 'web-inbox')).toContain(
      'hands the ask back to you, with a note that shows in the Item column',
    );
    // when a filter applies is said once, here, not on every tab
    expect(web).toContain('A filter applies a second after you stop typing');
    expect(
      page.textContent!.match(/a second after you stop typing/g)?.length,
    ).toBe(1);
    expect(section(page, 'web-messages')).toContain(
      'From and To filter by sender and recipient',
    );
    expect(section(page, 'web-inbox')).toContain(
      'the open ones always show, however many closed ones there are',
    );
    // an agent's Spend leads to its row on the Costs tab: said on Agents
    expect(agents).toContain("A click shows the agent's row on the Costs tab");
    // a normal case: below the threshold; and what it means above it
    expect(agents).toContain('312K/500K/1M');
    expect(agents).toContain(
      'A first number above the second means that compaction comes when the ' +
        'turn ends',
    );
    // Effort is the model's variant: one thing, said once
    expect(agents).toContain(
      "OpenCode calls it the model's variant; it is the Variant of a job " +
        'and --variant in the CLI',
    );
    // a bar under the context (the owner, 2026-11-09): what the three
    // numbers and the bar mean is with the day's work now
    expect(agents).toContain('with a bar under them');
    const context = section(page, 'compaction');
    for (const part of [
      '312K/500K/1M',
      'what the session holds now',
      'the size at which Autocode compacts it (agent.compact_at)',
      'the most the model can hold, its window',
      'The bar under them shows how close the session is to compaction: ' +
        'amber from 75%, red from 100%',
      'When the first number passes the second, compaction is due',
      // what compaction is, said once in plain words
      'everything the model reads again at each step',
      'OpenCode replaces the older part of the session with a summary',
      "half of the model's window, but at most 500,000 tokens",
      'autocode settings set agent.compact_at 90% --agent kaggle:lead',
      // 1.6.0 (the owner, 2026-12-19): a model's window learned from
      // what it refused caps the thresholds
      "A threshold above a model's real window never compacts.",
      'at once from a refusal that states the maximum, else from two ' +
        'refusals at about the same size',
      "no agent's threshold on that model is above 90% of it",
      'Model Windows on the Settings tab and autocode windows show what ' +
        'was learned',
      'autocode windows clear MODEL, forgets it',
      // the notices, explained here once (they were under What an Agent
      // Sees): before it, a stable state
      '[autocode] compaction next',
      'a stable state',
      // the owner, 2026-11-09: also to an idle agent with nothing waiting
      'If the session is idle, for example after a turn you ran yourself ' +
        'in OpenCode, it comes as a prompt of its own',
      // the owner, 2026-11-17: after it, go on; only after one that happened
      '[autocode] compaction done follows',
      'goes on with the steps that are left',
      // 1.6.4 (the owner, 2026-12-22: "repeat 3 times, forcefully compact
      // after"): a turn that goes on, and a prompt typed during one
      'A turn that goes on past the limit is told again every 5 steps, ' +
        'three times: compaction next, again (1 of 3)',
      'Autocode compacts the session in the middle of the turn',
      'The compaction counts as done when that turn starts',
      // one that OpenCode could not do
      'If OpenCode cannot do the compaction, nothing is compacted and no ' +
        'compaction done comes',
      'It waits while the agent is paused or offline',
      'autocode_me action=compact',
      '[autocode] compaction failed',
      '[autocode] compaction not needed',
    ])
      expect(context, part).toContain(part);
    // the daily cap for one agent, in the web UI and with the CLI
    const spend = section(page, 'spend');
    for (const part of [
      'hover over the second bar from the right',
      'Open the Settings tab and go to Per-Agent Overrides',
      'enter kaggle:lead in Agent ID, pick daily_usd in Setting and enter ' +
        '20 in Value',
      'Click Add',
      'autocode settings set agent.daily_usd 20 --agent kaggle:lead',
      'There is no cap on their sum',
      'the agent is paused when its turn ends, and you get an alert',
    ])
      expect(spend, part).toContain(part);
    expect(section(page, 'commands')).toContain(
      'autocode costs [--match PATTERN]',
    );
    // what an agent sees names the three notices and points there
    const sees = section(page, 'sees');
    expect(sees).toContain('[autocode] compaction next');
    expect(sees).toContain('[autocode] compaction done');
    expect(sees).toContain('[autocode] compaction failed');
    expect(sees).toContain('[autocode] cost so far, during your turn');
    expect(sees).toContain('[autocode] time left, during your turn');
    expect(sees).toContain('[autocode] 3 buffered messages');
    expect(sees).toContain(
      'The three compaction notices are explained under Context and ' +
        'Compaction',
    );
  });

  it('tells what the History tab shows, its filters and how older entries load', async () => {
    const page = await open();
    const history = section(page, 'web-history');
    for (const part of [
      'newest first',
      'Agent filters by agent ID',
      'Kind',
      'wake.*',
      // the "..." row, in place of an Older button (the owner, 2026-11-09)
      'it loads the next 100 older ones',
      '100',
      'click',
    ])
      expect(history, part).toContain(part);
    expect(history).not.toContain('Older loads');
  });

  it('explains the error state, Retry and the failures not retried', async () => {
    const page = await open();
    const agents = section(page, 'web-agents');
    expect(agents).toContain('error');
    expect(agents).toContain('Retry');
    const trouble = rows(page.querySelector('table.trouble'));
    const why = trouble.find((r) => r[0] === 'An agent shows error')?.[1] ?? '';
    for (const part of [
      'failed',
      'Retry',
      'autocode retry AGENT',
      'not retried',
      'retries ran out',
      'What each error type means is under Failed Turns and Retries',
    ])
      expect(why, part).toContain(part);
    // the rest is said once, with the day's work (Failed Turns and Retries)
    const retries = section(page, 'retries');
    for (const part of [
      'failed',
      'Autocode retries by itself',
      'agent.retry_interval',
      'agent.retry_attempts',
      'The messages and the wakes that waited come with it.',
      'A blocked reply has "blocked:" before it',
      'not retried',
      'retries ran out',
      'autocode retry AGENT',
      'provider.invalid-request',
      'provider.unsupported-operation',
      // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6"): the error's
      // text; 1.8.1: the starter of a failed run gets it too
      "What OpenCode said of the failed turn is shown under the error's " +
        'type on the Agents tab',
      'what looks like a key is replaced with [masked]',
      'Autocode gives this text to you, and since 1.8.1 to the agent that ' +
        'started a run which such a turn ended',
      "You get one alert, which gives the error's text",
      // 1.6.0: a context that is too long is compacted and retried
      'A context that is too long for the model.',
      'It compacts the session at once, with no notice, and retries once',
      'Set agent.overflow_recovery to off to turn this off',
      'too long: compacting',
      // 1.6.12 (the owner, 2026-12-25: "yes"): a used-up budget counts for
      // the fallback, and two models may cover each other
      'A budget that is used up.',
      "Autocode knows it by the error's text and shows it as provider.quota",
      'Two models may cover each other',
      'an alert says that no model is left',
      'a budget that is used up count as the provider failing',
      // 1.5.4 (the owner, 2026-12-18: "lets do retries and if the error
      // persist, switch to another model (add setting for that)"): a
      // failure OpenCode cannot name is retried, and counts
      'A failure that OpenCode cannot name (provider.unknown) is retried',
      'waiting twice as long each time, at most an hour',
      'If it persists and the model has a substitute, the agent goes on ' +
        'with it',
      'agent.fallback_unknown',
      // 1.5.1 (the owner, 2026-12-13: an agent "seems to error out with
      // 403 and no recovery attempts"): a refused request is retried
      'A refused request (provider.auth: HTTP 401 or 403) is retried like ' +
        'any other failure',
      'It counts for the model fallback',
      'an alert says that the provider refused the request and that ' +
        'Autocode retries it',
      'provider.content-filter',
      'agent.filter_recovery',
      'The alert closes by itself once the agent works again',
      // 1.4.0-alpha1 (the owner, 2026-12-05: "i want to impolement an
      // automatic recovery for such failures")
      'provider.no-route',
      'Variant unavailable for claude-agent/fable: xhigh',
      'the same model with the nearest effort that it still has, or with ' +
        'its default when it has none',
      'retries the turn at once',
      'an alert in your Inbox says what changed, when, and on which ' +
        "machine OpenCode's list lacked the effort",
      // 1.5.2 (the owner, 2026-12-13: "yes" to setting the effort back)
      'sets it back between turns once the model offers it again',
      'agent.effort_return',
      'The alert closes then',
      "once you set the agent's model or effort yourself, nothing is set " +
        'back',
      'A model that is gone from the list is not replaced',
      '[autocode] resume',
    ])
      expect(retries, part).toContain(part);
    const commands = rows(page.querySelector('table.commands')).map(
      (r) => r[0],
    );
    expect(commands).toContain('autocode retry AGENT');
  });

  /*
   * 1.4.0 (the owner, 2026-12-05: "make it possible to changer model/effort
   * of the agent from web ui, cli and plugin with admin token"). Before,
   * Help said of an agent's effort: "You set it in OpenCode, not here."
   */
  it("explains the model form: the Agents tab's form, the command, the tool with the token's file, and what is refused", async () => {
    const page = await open();
    const agents = section(page, 'web-agents');
    // the owner, 2026-12-06, of the Model... button: gone "in the next
    // release"; nothing on the page names it
    expect(page.textContent).not.toContain('Model...');
    for (const part of [
      // 2026-12-06: a click on the Model cell opens it
      "A click on the agent's Model cell (or Enter on it) opens a small " +
        "form under the row, with the agent's model and effort",
      'Set sends them',
      'the row shows the new ones',
      "the refusal's words show in the form, which stays open",
      // 2026-12-06: the model and the effort are lists
      "Model is a list of the models that OpenCode has on the agent's " +
        'machine, by provider',
      // 2026-12-06: OpenCode's price and its mark for a deprecated model
      "A model's price stands after it where OpenCode has one, in dollars " +
        'per million tokens, input/output',
      'A model that OpenCode calls deprecated is marked',
      'Effort is a list of the efforts that the chosen model offers',
      '"(default)" stands before them: no effort is set, and the model ' +
        'runs with its default',
      'The lists are read each time the form opens',
      'When the list cannot be read, you type the model and the effort',
      // 2026-12-06: an agent that is offline has no fields to fill
      'An agent whose host is not connected has no fields: the form says ' +
        'why its model cannot be set now',
      'an empty Effort sets none: the model runs with its default',
      // the review of 1.4.4: which plugin is too old, and a session gone
      'older than 1.4.4',
      'whose session was deleted in OpenCode',
      "A model that OpenCode does not list in the agent's folder is " +
        'refused, and so is an effort that the model does not offer',
      'The agent is told at every change of its model',
      'A change of the effort alone is not announced',
      'autocode model AGENT [MODEL] [--effort EFFORT]',
      'History gets agent.model, by the owner',
    ])
      expect(agents, part).toContain(part);
    // the effort is no longer OpenCode's alone to set
    expect(agents).not.toContain('You set it in OpenCode, not here');
    // nor is the model typed with the page's own models as suggestions
    expect(agents).not.toContain('The Model field suggests');
    const commands = rows(page.querySelector('table.commands'));
    const command = commands.find(
      (r) => r[0] === 'autocode model AGENT [MODEL] [--effort EFFORT]',
    );
    expect(command, 'the command').toBeDefined();
    for (const part of [
      "set an agent's model, its effort, or both",
      'a new model without --effort gets none',
      '--effort "" for none',
      'with neither, it prints them',
    ])
      expect(command![1], part).toContain(part);
    // the one owner operation among the tools: the token's file, never
    // the token
    const tools = section(page, 'learn');
    for (const part of [
      'autocode_me action=model',
      'token_file',
      'the path of a file that holds the admin token',
      'never the token itself',
    ])
      expect(tools, part).toContain(part);
  });

  it('helps when an agent ignores Autocode, a wake does not come, a host is offline or the owner cannot sign in', async () => {
    const page = await open();
    const trouble = rows(page.querySelector('table.trouble'));
    const row = (symptom: string) => trouble.find((r) => r[0] === symptom);
    expect(row('An agent seems to ignore Autocode')?.[1]).toContain(
      'autocode_me action=help',
    );
    const wake = row('A wake does not come')?.[1] ?? '';
    for (const cause of [
      'paused',
      'offline',
      'working',
      'check',
      'agent.min_interval',
    ])
      expect(wake, cause).toContain(cause);
    // the checks for an offline host, in order (the 1.0.0 pass)
    const offline = row('A host is offline')?.[1] ?? '';
    const order = [
      'A host is one folder, not the machine',
      'Is OpenCode running on that machine',
      'Was the folder unused for an hour',
      'Is the host marked "too old"',
      'Can that machine reach the server',
      'autocode info',
      '~/.autocode/logs/plugin.log',
    ].map((part) => offline.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // the rows in groups, by where the symptom shows
    expect(
      [...page.querySelectorAll('table.trouble tr.group th')].map((th) =>
        text(th),
      ),
    ).toEqual([
      'Signing In',
      'Agents',
      'Wakes',
      'Hosts and Machines',
      "The Plugin's Log, ~/.autocode/logs/plugin.log",
    ]);
    // Stop All: what to do when something goes wrong
    expect(
      row('Something is going wrong and everything should stop')?.[1],
    ).toContain('Click Stop All');
    expect(offline).toContain(
      'The Hosts tab lists an offline one only with the Offline box ticked',
    );
    // a lost admin token: the file, a new token, and what cannot be done
    const signIn =
      row('I cannot sign in, or I lost the admin token')?.[1] ?? '';
    for (const part of [
      'cat ~/.autocode/admin.token',
      'autocode token rotate --admin',
      'The old token stops working at once',
      // no copy left: the server makes a new one at its next start
      'no command recovers it',
      'systemctl --user stop autocode',
      'cp -p ~/.autocode/autocode.db ~/.autocode/autocode-backup.db',
      'sqlite3 "$HOME/.autocode/autocode.db" \\ "DELETE FROM tokens WHERE ' +
        "kind = 'admin'\"",
      'systemctl --user start autocode',
      'The server makes a new admin.token when it starts',
      'It is not lost while its file exists',
      'stop the autocode service',
      'After an install with --data DIR, the database and admin.token are in ' +
        'DIR',
    ])
      expect(signIn, part).toContain(part);
    // every row that was there stays
    for (const symptom of [
      'A machine has no hosts',
      'The plugin\'s log says "no client config"',
      'The plugin\'s log says "the server at … is X, not Y"',
      'The plugin\'s log says "superseded by a newer instance"',
      'An agent shows offline',
      'Registering says id_taken',
      'A tool says session_gone',
      'A shell has no AUTOCODE_TOKEN',
      'The CLI says "the server at … is X, not Y"',
      'autocode install waits and fails',
    ])
      expect(row(symptom), symptom).toBeDefined();
  });

  // The 1.0.0 pass: the owner's tokens can be replaced.
  it('tells how to install, connect and sign in, and how to replace a token', async () => {
    const page = await open();
    // 1.3.3 (the owner, 2026-12-01: "we would like to publish compiled
    // binaries ..."): the binary comes from a release's download
    expect(text(page.querySelector('#install ~ pre'))).toBe(
      './autocode install --id home --listen localhost,tailscale:4848',
    );
    const install = section(page, 'install');
    for (const part of [
      '--listen 0.0.0.0:4848',
      // the reader has no README at hand: where it is
      './autocode is the binary of a release, downloaded and unpacked. ' +
        'The README at github.com/myurasov/Autocode says how',
      // with --data the tokens are there, and the CLI does not look there
      "--data DIR keeps the server's data, with admin.token and " +
        'consumer.token, in DIR',
      '--admin-token-file DIR/admin.token',
      // no PATH yet at this point: the whole path
      '~/.autocode/bin/autocode uninstall removes the service',
    ])
      expect(install, part).toContain(part);
    const connect = section(page, 'connect');
    for (const part of [
      'Add ~/.autocode/bin to your PATH first (see The CLI), or type the ' +
        'whole path',
      // on the server machine
      'autocode plugin install --url http://127.0.0.1:4848 --server-id home',
      // on a second machine: its own binary of the same release, and the
      // token
      "On machine-b, download the release's archive for machine-b's kind " +
        'and unpack it, as the README says: the same release as the ' +
        "server's. Then copy the consumer token from machine-a",
      'scp -p machine-a:.autocode/consumer.token ~/.autocode/consumer.token',
      './autocode plugin install --url http://machine-a:4848 --server-id home',
      '--consumer-token-file ~/.autocode/consumer.token',
      'copies the binary to ~/.autocode/bin/autocode',
      'On machine-b you can delete ./autocode after it',
      'On machine-a every command of yours works',
      'lists the folder as online',
    ])
      expect(connect, part).toContain(part);
    expect(section(page, 'sign-in')).toContain('Stay signed in');
    expect(rows(page.querySelector('table.tokens')).map((r) => r[0])).toEqual([
      'admin',
      'consumer',
      'session',
      // 1.2.0: the token of a link between two servers
      'link',
    ]);
    const tokens = section(page, 'tokens');
    for (const part of [
      'autocode token rotate AGENT',
      'autocode token rotate --consumer',
      'autocode token rotate --admin',
      'print that path, never the token',
      // with the consumer token go the session tokens
      'Every session token stops working with it',
      'Until a machine has the new token, its hosts are offline',
      // a running plugin reads the new token itself
      'OpenCode needs no restart',
      'if that config has the URL the command used',
      // shells and checks after it; a command left running keeps the old one
      'shells and checks that start afterwards carry the new token',
      'its autocode fire me ... is refused',
      'fire that wake yourself with autocode fire AGENT WAKE',
      // a lost token is not lost while its file exists
      'The admin token is not lost while its file exists',
      'follow "I cannot sign in, or I lost the admin token" in ' +
        'Troubleshooting',
      'sign in to the web UI again',
      // a leaked admin token: both
      'If it leaked, replace the consumer token too',
    ])
      expect(tokens, part).toContain(part);
    // no internals: a hash means nothing to the owner
    expect(tokens).not.toContain('hash');
  });

  it("tells how long texts fold and that agent and host IDs lead to their tabs' rows", async () => {
    const page = await open();
    const web = section(page, 'web');
    expect(web).toContain(
      'An agent or host ID links to its tab, which highlights its row',
    );
    // every date the same way (the owner, 2026-11-09)
    expect(web).toContain('Dates read like 05-Nov-26');
    // 25 rows, "...", folding groups (the owner, 2026-11-09)
    expect(web).toContain('A table shows 25 rows at first');
    expect(web).toContain("a click on a group's heading folds");
    expect(section(page, 'web-hosts')).toContain(
      'A link to an offline host ticks the Offline box',
    );
    const agents = section(page, 'web-agents');
    expect(agents).toContain('Host (a link to its row on the Hosts tab)');
    const messages = section(page, 'web-messages');
    expect(messages).toContain('first 200 characters');
    expect(messages).toContain('anywhere in its cell');
    // one state, with how (the owner, 2026-11-09); processed, not read
    // (2026-11-10): each way in a line of its own
    expect(messages).toContain('State is queued');
    expect(messages).toContain('processed, or dropped');
    expect(
      [...page.querySelectorAll('#web-messages + ul ul > li > code')].map((c) =>
        text(c),
      ),
    ).toEqual(['prompt', 'steer', 'read', 'wait', 'inbox']);
    // as markdown; the Processed box (the owner, 2026-11-09, 2026-11-10)
    expect(messages).toContain('Text is shown as markdown');
    expect(messages).toContain('Tick Processed (off by default)');
    expect(messages).not.toContain('delivered');
    const wakes = section(page, 'web-wakes');
    expect(wakes).toContain('first 200 characters');
    expect(wakes).toContain('anywhere in its cell');
    expect(wakes).toContain('fixed-width font');
    expect(wakes).toContain('Last Set:');
  });

  // A thing's idea and its tab point at each other (the 1.0.0 pass).
  it('links its sections to each other, each link to a section that exists', async () => {
    const page = await open();
    const ids = new Set(SECTIONS.map((s) => s.id));
    const links = [...page.querySelectorAll('article a')].map(
      (a) => a.getAttribute('href') ?? '',
    );
    expect(links.length).toBeGreaterThan(30);
    for (const href of links) {
      expect(href, href).toMatch(/^\/help#/);
      expect(ids.has(href.slice('/help#'.length)), href).toBe(true);
    }
    // The links of a section: what comes after its heading, up to the next.
    const to = (from: string) => {
      const out: string[] = [];
      let node = page.querySelector(`#${from}`)!.nextElementSibling;
      while (node && !/^H[23]$/.test(node.tagName)) {
        for (const a of [...node.querySelectorAll('a')])
          out.push(a.getAttribute('href') ?? '');
        node = node.nextElementSibling;
      }
      return out;
    };
    for (const [idea, tab] of [
      ['wakes', 'web-wakes'],
      ['messages', 'web-messages'],
      ['locks', 'web-locks'],
      ['jobs', 'web-jobs'],
      ['inbox', 'web-inbox'],
      ['settings', 'web-settings'],
    ] as const) {
      expect(to(idea), idea).toContain(`/help#${tab}`);
      expect(to(tab), tab).toContain(`/help#${idea}`);
    }
  });

  it('uses generic names in its examples', async () => {
    const page = await open();
    expect(page.textContent).not.toMatch(/casmi/i);
    expect(section(page, 'register')).toContain(
      'Register with Autocode as kaggle:housing:lead',
    );
  });

  it('writes no hyphen where a dash belongs', async () => {
    const page = await open();
    expect(page.textContent!.match(/\S - \S/g) ?? []).toEqual([]);
  });
});
