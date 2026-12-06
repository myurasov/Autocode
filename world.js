/*
 * The demo's invented world: one person's home life and their engineering
 * project, run by 18 agents on 3 machines. The home team (home:*) is a chief
 * of staff with a fetcher, a bookkeeper, a mail drafter, and agents for the
 * house, a trip and the photos, some with helpers of their own; the project
 * team (trailmap:*) builds a route planner, with a blog beside it; ops:*
 * hands out work across the teams and watches the machines. Two linked
 * servers take part: a collaborator's (the docs, the site, translations) and
 * a rented build farm for map tiles. Agents that came and went over two
 * weeks are kept as unregistered. Every name, number and text here is made
 * up.
 *
 * The story is one Monday morning, 09:12: the agents worked through the
 * night and the weekend, and a few decisions wait for the owner. Every time
 * below is a clock time of that Monday (or so many days before it), so the
 * tabs agree with each other: a wake's cron, when it last fired, the report
 * it led to. The page sets the clock to the Monday of the current week.
 */
window.DEMO_WORLD = function buildWorld(base) {
  'use strict';
  const MIN = 60000;
  const iso = (ms) => new Date(ms).toISOString();
  const day0 = new Date(base);
  // A clock time ("07:04", "09:08:50") of the demo's Monday, or of the day
  // so many days before it, in milliseconds.
  const ms = (clock, back = 0) => {
    const [h, m, s = 0] = clock.split(':').map(Number);
    return new Date(
      day0.getFullYear(), day0.getMonth(), day0.getDate() - back, h, m, s,
    ).getTime();
  };
  const at = (clock, back = 0) => iso(ms(clock, back));
  // The day (YYYY-MM-DD) so many days before the demo's Monday.
  const day = (back) => {
    const d = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() - back);
    const two = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  };
  // The six days before today, oldest first, then today.
  const week = (...usd) => usd.map((v, i) => ({ day: day(6 - i), usd: v }));
  // A day so many days after the demo's Monday, as people write it:
  // "Sat 16 Jan".
  const dateIn = (days) =>
    new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
      .format(new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + days))
      .replace(',', '');
  // The winter trip: out on a Saturday about 8 weeks away, back 2 weeks later.
  const OUT = dateIn(54);
  const BACK = dateIn(68);
  // The latest first day of a month at 09:00, as a monthly wake last fired.
  const FIRST = (() => {
    const first = (back) => new Date(day0.getFullYear(), day0.getMonth() - back, 1, 9, 0).getTime();
    return first(0) <= base ? first(0) : first(1);
  })();
  // The ID of a job's run that started at a clock time.
  const RUN = (job, clock, back = 0) => `${job}:${at(clock, back).slice(0, 16)}`;

  const SONNET = ['anthropic/claude-sonnet-5-5', 'Claude Sonnet 5.5'];
  const OPUS = ['anthropic/claude-opus-5-5', 'Claude Opus 5.5'];
  const HAIKU = ['anthropic/claude-haiku-5-5', 'Claude Haiku 5.5'];

  const HOME = 'home-server:household:3fa9c1d2';
  const CODE = 'workstation:trailmap:a07be9c4';
  const ML = 'workstation:trailmap-ml:71c2d0f4';
  const PHOTOS = 'workstation:photos:5e8813bd';
  const LAPTOP = 'laptop:notes:c41f77e0';
  const OPS = 'home-server:ops:9b4e17a2';

  const hosts = [
    [HOME, 'home-server', '/home/dev/household', 'service', 2164, null],
    [OPS, 'home-server', '/home/dev/ops', 'service', 2164, null],
    [CODE, 'workstation', '/home/dev/trailmap', 'service', 41872, null],
    [ML, 'workstation', '/home/dev/trailmap-ml', 'service', 41872, null],
    [PHOTOS, 'workstation', '/home/dev/photos', 'service', 41872, null],
    [LAPTOP, 'laptop', '/Users/dev/notes', 'serve', 88410, at('18:04', 3)],
  ].map(([id, machine, directory, kind, pid, seen]) => ({
    id,
    machine,
    directory,
    online: seen === null,
    process_kind: kind,
    process_pid: pid,
    shell_values: true,
    opencode_version: '2.3.0',
    plugin_version: '1.4.3-demo',
    last_seen: seen ?? iso(base),
  }));

  /*
   * An agent: who it is, where it runs, what it spent. `cycle` makes an agent
   * work in bursts (seconds of work, of rest, and where in the round it is
   * when the page opens); the page derives its status from all of it.
   */
  const agent = (id, description, model, effort, host, o) => ({
    id,
    description,
    model: model[0],
    model_name: model[1],
    effort,
    host,
    directory: hosts.find((h) => h.id === host).directory,
    session: o.session,
    registered: true,
    registered_at: at(o.registered[1], o.registered[0]),
    last_active: o.active ?? iso(base),
    paused: o.paused ?? null,
    error: o.error ?? null,
    cycle: o.cycle ?? null,
    busy_until: 0,
    cost: {
      today_usd: o.today,
      total_usd: o.total,
      context: o.context,
      compact_at: o.compact,
      context_limit: o.limit,
    },
    week: week(...o.week, o.today),
  });

  const agents = [
    agent(
      'home:chief',
      'Chief of staff',
      OPUS, 'high', HOME,
      { session: 'ses_7c2f4a91d0be', registered: [16, '08:02'], today: 2.84,
        total: 58.3, context: 164200, compact: 500000, limit: 1000000,
        week: [3.9, 4.4, 3.6, 4.8, 2.2, 2.6], cycle: [38, 52, 9] },
    ),
    agent(
      'home:watch',
      'Fetches watched sources',
      HAIKU, 'medium', HOME,
      { session: 'ses_a3170cd45e68', registered: [16, '08:04'], active: at('09:08:50'),
        today: 0.84, total: 22.1, context: 61300, compact: 100000,
        limit: 200000, week: [1.6, 1.9, 1.4, 2.1, 1.1, 1.2],
        error: { type: 'provider.overloaded', retries: 2, since: at('09:08:50'), next_retry: iso(base + 38000) } },
    ),
    agent(
      'home:books',
      'Bills and subscriptions',
      SONNET, 'medium', HOME,
      { session: 'ses_2e70a1c9d384', registered: [16, '08:06'], active: at('09:06'),
        today: 0.74, total: 17.9, context: 72500, compact: 500000,
        limit: 1000000, week: [0.6, 0.3, 0.9, 0.4, 0, 0] },
    ),
    agent(
      'home:mail',
      'Mail summaries, drafts',
      SONNET, 'medium', HOME,
      { session: 'ses_c05d21fe8843', registered: [16, '08:07'], active: at('08:47'),
        today: 0.42, total: 11.6, context: 58200, compact: 500000,
        limit: 1000000, week: [0.9, 1.2, 0.8, 1.3, 0.3, 0.4] },
    ),
    agent(
      'home:house',
      'House and car',
      HAIKU, 'low', HOME,
      { session: 'ses_f61c93b82d07', registered: [16, '08:09'], active: at('08:20'),
        today: 0.31, total: 4.35, context: 21200, compact: 100000,
        limit: 200000, week: [0.2, 0.1, 0.3, 0.2, 0.4, 0.1] },
    ),
    agent(
      'home:trip',
      'Winter trip planner',
      SONNET, 'medium', HOME,
      { session: 'ses_4b6d0e9f17c2', registered: [5, '13:02'], active: at('09:03'),
        today: 1.37, total: 4.77, context: 96400, compact: 500000,
        limit: 1000000, week: [0, 0.2, 1.9, 0.3, 0.6, 0.4] },
    ),
    agent(
      'home:photos',
      'Photo library sorter',
      SONNET, 'medium', PHOTOS,
      { session: 'ses_9d42c7b0e1f5', registered: [12, '11:34'], active: at('07:36'),
        today: 8.02, total: 61.4, context: 265900, compact: 500000,
        limit: 1000000, week: [5.2, 6.1, 4.8, 6.6, 7.4, 7.9], paused: 'cap' },
    ),
    agent(
      'home:notes',
      'Notes and follow-ups',
      SONNET, 'low', LAPTOP,
      { session: 'ses_08b5e3a6c9d1', registered: [12, '13:20'], active: at('18:04', 3),
        today: 0, total: 3.37, context: 42700, compact: 500000,
        limit: 1000000, week: [0.3, 0, 0.4, 0.5, 0, 0] },
    ),
    agent(
      'home:books:taxes',
      'Tax papers',
      SONNET, 'high', HOME,
      { session: 'ses_6e1d94b0c2f7', registered: [10, '09:40'], active: at('08:31'),
        today: 0.52, total: 9.84, context: 88400, compact: 500000,
        limit: 1000000, week: [0.9, 1.1, 0.4, 1.6, 0.2, 0.3] },
    ),
    agent(
      'home:trip:stays',
      'Places to stay',
      SONNET, 'medium', HOME,
      { session: 'ses_b37f0a2e9d64', registered: [4, '10:15'], active: at('07:12'),
        today: 0.38, total: 3.88, context: 48200, compact: 500000,
        limit: 1000000, week: [0, 0, 1.2, 1.4, 0.6, 0.3] },
    ),
    agent(
      'trailmap:api',
      'Routing API',
      SONNET, 'high', CODE,
      { session: 'ses_19e0b77c35aa', registered: [9, '10:05'], today: 7.91,
        total: 104.3, context: 187400, compact: 500000, limit: 1000000,
        week: [11.2, 14.6, 9.8, 16.1, 4.4, 12.9], cycle: [52, 40, 61] },
    ),
    agent(
      'trailmap:tests',
      'Keeps CI green',
      HAIKU, 'medium', CODE,
      { session: 'ses_e8a94c02b716', registered: [9, '10:08'], today: 2.36,
        total: 39.4, context: 81700, compact: 100000, limit: 200000,
        week: [5.3, 4.9, 6.6, 5.8, 2.2, 4.1], cycle: [44, 31, 30] },
    ),
    agent(
      'trailmap:release',
      'Weekly release',
      SONNET, 'medium', CODE,
      { session: 'ses_d1c8a5f02e94', registered: [9, '10:11'], active: at('08:38'),
        today: 1.18, total: 12.66, context: 54100, compact: 500000,
        limit: 1000000, week: [0, 0.4, 0, 0.2, 0, 0.3] },
    ),
    agent(
      'trailmap:elevation',
      'Elevation model training',
      OPUS, 'high', ML,
      { session: 'ses_51fb8e26a09d', registered: [9, '11:30'], active: at('03:56'),
        today: 5.2, total: 143.75, context: 402600, compact: 500000,
        limit: 1000000, week: [19.4, 22.8, 17.1, 25.3, 20.6, 18.9] },
    ),
    agent(
      'trailmap:data',
      'Map data and tiles',
      SONNET, 'medium', CODE,
      { session: 'ses_0c8a5e3f71b9', registered: [8, '15:20'], active: at('08:44'),
        today: 1.94, total: 38.6, context: 142300, compact: 500000,
        limit: 1000000, week: [4.2, 5.1, 6.3, 3.9, 2.8, 3.4] },
    ),
    agent(
      'blog:writer',
      'Project blog posts',
      SONNET, 'high', CODE,
      { session: 'ses_f2c6e19a0b83', registered: [6, '20:30'], active: at('23:10', 1),
        today: 0, total: 5.8, context: 64800, compact: 500000,
        limit: 1000000, week: [0, 1.8, 0.9, 1.4, 0.6, 1.1] },
    ),
    agent(
      'ops:dispatch',
      'Cross-team dispatcher',
      SONNET, 'medium', OPS,
      { session: 'ses_d94b27e05a1c', registered: [13, '19:05'], today: 1.62,
        total: 41.2, context: 231500, compact: 500000, limit: 1000000,
        week: [3.1, 2.9, 3.4, 3.6, 2.2, 2.4], cycle: [20, 70, 33] },
    ),
    agent(
      'ops:uptime',
      'Machines and disks',
      HAIKU, 'low', OPS,
      { session: 'ses_5a07c3e8b2d1', registered: [13, '19:12'], active: at('09:00'),
        today: 0.29, total: 5.1, context: 34100, compact: 100000,
        limit: 200000, week: [0.4, 0.4, 0.3, 0.5, 0.3, 0.4] },
    ),
  ];

  /*
   * Agents that unregistered: their spend is kept. `days`: what each spent on
   * the six days before today.
   */
  const was = (id, description, model, effort, directory, session, last, total, days = [0, 0, 0, 0, 0, 0]) => ({
    id, description, model: model[0], model_name: model[1], effort,
    host: null, directory, session,
    registered: false, registered_at: null, last_active: last,
    paused: null, error: null, cycle: null, busy_until: 0,
    cost: { today_usd: 0, total_usd: total, context: null, compact_at: null, context_limit: null },
    week: week(...days, 0),
  });
  const gone = [
    was('trailmap:spike', 'Vector tiles spike', SONNET, 'high', '/home/dev/trailmap', 'ses_d7e21a40f93b', at('16:42', 4), 6.48, [0, 0, 3.1, 0, 0, 0]),
    was('trailmap:perf', 'Route latency hunt', OPUS, 'high', '/home/dev/trailmap', 'ses_7d2a0e5f8c31', at('19:45', 6), 18.4, [6.1, 0, 0, 0, 0, 0]),
    was('trailmap:api:migrate', 'SQLite cache migration', SONNET, 'high', '/home/dev/trailmap', 'ses_49c1b8e07a2d', at('21:10', 3), 14.2, [2.6, 3.1, 2.4, 1.9, 0, 0]),
    was('trailmap:tests:fuzz', 'Fuzzes route merges', HAIKU, 'medium', '/home/dev/trailmap', 'ses_b5e09d3c7f16', at('05:50', 2), 3.3, [0, 0, 1.1, 1, 1.2, 0]),
    was('bench:routing', 'Routing benchmarks', SONNET, 'medium', '/home/dev/trailmap', 'ses_5e1f7c0a3d86', at('17:20', 6), 4.06, [1.3, 0, 0, 0, 0, 0]),
    was('home:mail:archive', 'Old mail cleanup', HAIKU, 'low', '/home/dev/household', 'ses_3b90e6d2a17f', at('23:40', 13), 2.61),
    was('home:house:garden', 'Garden and irrigation', HAIKU, 'low', '/home/dev/household', 'ses_8f21c4b7e05a', at('18:30', 8), 1.18),
    was('home:photos:faces', 'Face grouping pass', SONNET, 'medium', '/home/dev/photos', 'ses_c6d03f9a1e72', at('04:12', 10), 7.93),
    was('home:books:taxes:receipts', 'Receipts into the ledger', HAIKU, 'medium', '/home/dev/household', 'ses_1a7e5c0b9d43', at('15:05', 3), 1.94, [0.3, 0.4, 0.6, 0.5, 0, 0]),
    was('home:trip:visa', 'Passports and entry rules', SONNET, 'medium', '/home/dev/household', 'ses_e4f8a2c61b09', at('11:20', 4), 0.92, [0, 0.47, 0.45, 0, 0, 0]),
    was('ops:dispatch:triage', 'Sorts incoming requests', HAIKU, 'low', '/home/dev/ops', 'ses_0f6c2a9e4b58', at('12:30', 6), 2.24, [0.31, 0, 0, 0, 0, 0]),
    was('run:coach', 'Marathon training plan', SONNET, 'low', '/home/dev/household', 'ses_6b3d9f1e0c27', at('07:15', 7), 1.62),
    was('learn:spanish', 'Spanish practice partner', HAIKU, 'low', '/Users/dev/notes', 'ses_d08e4a7b2f95', at('21:00', 5), 0.71, [0, 0.12, 0, 0, 0, 0]),
    was('try:hello', 'First test agent', HAIKU, 'low', '/home/dev/household', 'ses_2c7f0e93a4b1', at('08:31', 16), 0.04),
  ];

  const BRIEF =
    '**Today**\n' +
    '- 10:00 design review.\n' +
    '- 12:30 lunch with the accountant; her 3 open questions are in notes/accountant.md.\n' +
    '- The electricity bill ($198.30) leaves the account on autopay.\n\n' +
    '**Tomorrow**\n' +
    '- The school form for the museum visit is due. It is filled in and needs your signature: forms/museum-visit.pdf.\n\n' +
    '**Slipping**\n' +
    '- The car is 400 km past its service; the garage has not answered since Thursday.\n' +
    '- One passport expires 7 months from now. The winter trip needs 6 months left on the day you fly back: enough, by 3 weeks.\n\n' +
    '**Since Friday**\n' +
    '- 61 new mails: 48 filed, 9 need no answer, 4 drafts wait in drafts/.\n' +
    '- 2,318 photos from the weekend are sorted into 3 albums.\n' +
    '- The fare for the winter trip fell 4%; home:trip holds one if it falls below $1,300.';
  const BILLS =
    '3 bills this week, $612.40 in total.\n\n' +
    '- Electricity, $198.30, today: on autopay.\n' +
    '- Internet, $74.00, Thursday: on autopay.\n' +
    '- Water, $340.10, Friday: not on autopay, and twice the usual ($168 on average). home:house looks for the cause before I ask you to pay it.\n\n' +
    '**Subscriptions**\n' +
    '- The video editor\'s trial converts on Thursday at $23.99 a month. Nobody has opened it for 3 weeks: I ask you on Wednesday whether to cancel it.\n' +
    '- The photo storage plan renews next month at $9.99, as before.';
  const FLAKY =
    '`route_merge_test` failed 3 of the last 40 runs on main, each time in ' +
    '`TestMergeAtSwitchback`. I ran it 200 times here: 7 failures, all when ' +
    'two segments share an endpoint within 1 m.\n\n' +
    '- Quarantine it: CI stays green, issue 431 tracks it.\n' +
    '- Leave it red until trailmap:api fixes the merge.\n\n' +
    'I quarantine it at 13:00 unless you say otherwise.';
  const EXP =
    'exp-26: validation error 3.82 m (baseline 3.98 m), so the wider ' +
    'receptive field helps. I started exp-27 with it and a longer ' +
    'schedule; it needs gpu:0 for about 7 hours. I am woken when it ends.';
  const BACKUP =
    "All 3 of last night's backups verify: documents (2.1 GB), photos " +
    '(412 GB, 2,318 new files), code (18.4 GB). A test restore of the ' +
    'documents took 41 s.';
  const REVIEW =
    'Approve with two changes. (1) cache/open.go:88 opens the store before the schema check, so a cold start can hand out a nil store. (2) cache_warm_test never runs with the flag off. Naming and structure are fine.';
  const AUDIT =
    'Nothing blocking. One note: web/package.json adds maplibre-gl@5 (BSD-3-Clause), compatible with our licence. No secrets in the 14 commits read.';
  const COSTS =
    'Last week: $364.10 across 18 agents. trailmap:elevation spent the most ($124.10, 6 experiments); at home, home:photos ($38.00). The wake sources of home:watch fell due 336 times and its check skipped 301. Suggestion: give nightly-sort a check that skips nights without new photos.';

  const inbox = [
    {
      id: 'ask_5f0c1e77a2b94d3180ce', kind: 'approval', agent: 'trailmap:release',
      routed: 'owner', created_at: at('08:38'), expires: at('12:38'),
      title: 'Approval for trailmap:release',
      text:
        'Deploy v0.19.0 to production?\n\n' +
        'Staging has run it for 7 hours: smoke tests 42 of 42, error rate 0.02% ' +
        '(last week 0.03%), p95 route time 184 ms (was 231 ms).\n' +
        'Changelog: docs/changelog/0.19.0.md. Rollback: one command, tried on staging.\n\n' +
        'If you reject, v0.19.0 stays on staging and I ask again tomorrow.',
      options: ['now', 'tonight'],
    },
    {
      id: 'ask_b2a4097d6e1f4c58a3d0', kind: 'permission', agent: 'home:mail',
      routed: 'agent:home:chief', created_at: at('08:47'),
      title: 'Permission for home:mail: mail_send to: office@harbor-dental.example, subject: Re: Thursday 16:30',
      action: 'mail_send',
      resources: ['to: office@harbor-dental.example', 'subject: Re: Thursday 16:30'],
      message: null,
      notes: ["home:chief: mail in the owner's name is not mine to allow. The draft accepts Friday 08:10, which is free in the calendar; it is in drafts/dentist.md."],
    },
    {
      id: 'ask_91d3e5c80f724ab6b1e2', kind: 'question', agent: 'home:house',
      routed: 'owner', created_at: at('08:20'),
      title: 'Question from home:house: Car service',
      questions: [
        {
          header: 'Car service',
          question:
            'The car is 400 km past its service. The garage offers two slots ' +
            'this week; each takes about 2 hours and comes with a loan car. ' +
            'Which one do I book?',
          options: ['Wednesday 08:00', 'Saturday 10:30', 'Neither: ask for next week'],
          multiple: false,
        },
      ],
    },
    {
      id: 'ask_a47c0d3e9b1f4862a5d7', kind: 'approval', agent: 'home:trip',
      routed: 'owner', created_at: at('09:03'), expires: at('12:00'),
      title: 'Approval for home:trip',
      text:
        `Book 3 seats for the winter trip? Out ${OUT}, back ${BACK}.\n\n` +
        'direct: $1,284 in total, 11% below last week. I hold it until 12:00.\n' +
        'one stop: $1,036 in total, 5 hours longer each way. Not held.\n\n' +
        "The trip's budget has $1,500 for flights. If you reject, I let the hold go and keep watching.",
      options: ['direct', 'one stop'],
    },
    {
      id: 'm_3c9a1d04e7b2f6851a0d', kind: 'message', agent: 'trailmap:tests',
      created_at: at('07:50'), title: 'Flaky test: quarantine or leave red?',
      body: FLAKY,
    },
    {
      id: 'in_7e12b0c4d95a3f6e8102', kind: 'alert', agent: 'home:photos',
      created_at: at('07:36'),
      title: 'home:photos reached its daily cap ($8.02 of $8.00)',
      body:
        "It is paused until tomorrow (the server's zone), or until you " +
        'raise agent.daily_usd or resume it.',
    },
    {
      id: 'm_60d2c8f1a3e94b7705bc', kind: 'message', report: true,
      agent: 'home:books', created_at: at('08:06'), title: 'Bills this week',
      body: BILLS,
    },
    {
      id: 'm_a81f5e2c907d4b3610fe', kind: 'message', report: true,
      agent: 'home:chief', created_at: at('06:34'), title: 'Morning briefing',
      body: BRIEF,
    },
    {
      id: 'm_f4b7093e1d2c5a68e970', kind: 'message', report: true,
      agent: 'trailmap:elevation', created_at: at('03:55'),
      title: 'exp-26 finished, exp-27 started', body: EXP,
    },
    // closed ones: shown with the Closed box
    {
      id: 'ask_c7a02f5e8d1b4963a0e4', kind: 'question', agent: 'trailmap:elevation',
      routed: 'auto_answer', created_at: at('03:50'), closed_at: at('03:50'),
      state: 'answered', by: 'auto',
      title: 'Question from trailmap:elevation: exp-27',
      questions: [{ header: 'exp-27', question: 'exp-26 beat the baseline. Which change does exp-27 try first?', options: ['a longer schedule', 'a deeper encoder', 'both'], multiple: false }],
      answer: { answer: { 0: 'Act according to your best judgement and safe practices to achieve my goals.' } },
    },
    {
      id: 'ask_0e6b4d91c2a75f38d1b7', kind: 'permission', agent: 'home:photos',
      routed: 'agent:home:chief', created_at: at('02:40'), closed_at: at('02:41'),
      state: 'answered', by: 'home:chief',
      title: 'Permission for home:photos: shell exiftool -overwrite_original -r inbox/weekend',
      action: 'shell', resources: ['exiftool -overwrite_original -r inbox/weekend'], message: null,
      answer: { decision: 'once' },
    },
    {
      id: 'in_29c6e0b8f4d17a53c6e1', kind: 'alert', agent: null,
      created_at: at('03:30', 1), closed_at: at('10:14', 1), state: 'closed',
      title: `Run ${RUN('nightly-audit', '03:00', 1)} failed: time limit (30m)`,
      body: 'Its session ses_6a0d93f1c2e7 is kept for you to look at; delete it on the Jobs page or with autocode job delete-session.',
    },
    {
      id: 'ask_38f1d7a6b0c24e59927a', kind: 'approval', agent: 'home:books',
      routed: 'owner', created_at: at('15:02', 3), closed_at: at('15:50', 3),
      state: 'answered', by: 'owner',
      title: 'Approval for home:books',
      text:
        'Renew the car insurance at $1,148 for the year (last year $1,096)? ' +
        'I compared 3 other insurers: the cheapest with the same cover is ' +
        '$1,121, with a $500 higher deductible.',
      answer: { decision: 'approve', text: 'same cover, renew' },
    },
    {
      id: 'm_1b9e6f30d4a7c2581e63', kind: 'message', agent: 'trailmap:api',
      created_at: at('11:20', 3), closed_at: at('11:41', 3), state: 'closed',
      title: 'Redis: keep it as a fallback?',
      body: 'After the move to SQLite, do we keep Redis as a fallback for one release, or remove it now?',
      answer: 'Keep it for one release, behind the flag.',
    },
  ];

  /*
   * The two weeks before that Monday: the everyday messages that give the
   * Graph its shape. TRAFFIC has [the side that writes, the side that
   * answers, how many it writes, how many of them get an answer, what they
   * are about (TALK), and a clock time for what comes once a day]. An answer
   * comes minutes after its message. An end writes only while it exists: an
   * agent from when it registered, an agent that is gone from its BORN to its
   * last activity, an agent of a linked server while the link is there, the
   * owner by day and not after Friday's last message. A seeded generator picks the times and the numbers, so
   * every visit sees the same messages.
   */
  const BORN = {
    'trailmap:spike': [9, '11:00'],
    'trailmap:perf': [9, '12:00'],
    'trailmap:api:migrate': [8, '09:00'],
    'trailmap:tests:fuzz': [4, '10:00'],
    'bench:routing': [8, '10:00'],
    'home:mail:archive': [16, '09:00'],
    'home:house:garden': [15, '10:00'],
    'home:photos:faces': [12, '12:00'],
    'home:books:taxes:receipts': [7, '09:00'],
    'home:trip:visa': [5, '14:00'],
    'ops:dispatch:triage': [13, '20:00'],
    'run:coach': [15, '09:00'],
    'learn:spanish': [11, '20:00'],
    'try:hello': [16, '08:20'],
  };
  // The build farm's agents: [ID, the region it builds, its first and last day back].
  const TILES = [
    ['farm/tiles:z14:eu:alps:west', 'Alps west', 6, 4],
    ['farm/tiles:z14:eu:alps:east', 'Alps east', 6, 4],
    ['farm/tiles:z14:eu:alps:south', 'Alps south', 5, 3],
    ['farm/tiles:z14:eu:tatra:all', 'Tatra', 5, 2],
    ['farm/tiles:z14:na:rockies:n', 'Rockies north', 4, 2],
    ['farm/tiles:z14:na:rockies:s', 'Rockies south', 4, 1],
    ['farm/tiles:z14:na:sierra:all', 'Sierra Nevada', 3, 1],
    ['farm/tiles:z14:nz:alps:all', 'New Zealand Alps', 3, 1],
  ];
  const FARM = TILES.map((t) => t[0]);
  // What each agent is on, for the board and the chief's questions.
  const DOING = {
    'home:chief': ['the week plan', "tomorrow's briefing", 'the open follow-ups'],
    'home:watch': ['the bank feed and the mail', 'the portals', 'the fare watch'],
    'home:books': ['the receipts for the accountant', "the week's bills", 'the subscriptions audit'],
    'home:mail': ["the accountant's questions", 'the drafts in drafts/', 'filing the newsletters'],
    'home:house': ['quotes for the gutters', 'the irrigation schedule', 'the smoke alarm batteries'],
    'home:trip': ['the fares', 'places to stay for the first nights', 'the train from the airport'],
    'home:photos': ["the weekend's photos", 'faces in the winter album', 'duplicates in the phone folder'],
    'home:notes': ['the follow-ups from the calls', "the week's notes"],
    'home:books:taxes': ["the accountant's papers", 'the estimated tax'],
    'home:trip:stays': ['the shortlist of places to stay', 'the cancellation dates'],
    'home:house:garden': ['the irrigation schedule', 'the hedge'],
    'home:mail:archive': ['the old mail archive'],
    'trailmap:api': ['the SQLite tile cache', 'the nearby search radius', 'review comments'],
    'trailmap:tests': ['the flaky tests', 'the cache suites', 'CI times'],
    'trailmap:release': ['the changelog', 'staging', 'the release notes'],
    'trailmap:data': ['the Alps tiles', 'the OSM import', 'tile seams'],
  };
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const SHOPS = ['Pine Street Hardware', 'Bluebird Cafe', 'Harbor Books', 'Northside Pharmacy', 'City Parking'];
  const TESTS = ['cache_warm_test', 'tile_seam_test', 'nearby_radius_test', 'elevation_profile_test', 'switchback_snap_test', 'gpx_export_test'];
  const REGIONS = ['Alps', 'Tatra', 'Rockies', 'Sierra Nevada'];
  const STEPS = ['the schema', 'the writer', 'the reader', 'the dual write', 'the warm-up', 'the flag'];
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  // What they write: each variant gives the subject, the text and the answer.
  const TALK = {
    board: [
      (x) => ['Status for the board', 'What are you on, and does anything block you? One line by 17:30: the board goes to the owner at 18:00.', `On: ${x.doing}. Blocked: nothing.`],
      (x) => ['Status for the board', 'One line for the board, please: what you are on, and what waits for someone else.', `On: ${x.doing}. Waiting for a yes from the owner.`],
      () => ['Restart tonight', 'OpenCode restarts tonight at 23:40 for an update. Your session resumes by itself; checkpoint a long turn before then.', 'Noted: nothing long runs past 23:30.'],
      (x) => ['Spend today', `You are at $${x.usd(1, 6)} today. Anything big still to come?`, 'Nothing big: small turns from here.'],
    ],
    notice: [
      () => ['Restart tonight', 'OpenCode restarts tonight at 23:40 for an update. Your session resumes by itself; checkpoint a long turn before then.', 'Noted.'],
      (x) => ['Disk space', `Your machine's disk is at ${x.n(80, 86)}%. Delete the scratch files you no longer need, and tell me how much you freed.`, `Freed ${x.n(2, 14)} GB.`],
      () => ['Quiet hours', 'The owner is in calls from 10:00 to 12:00: hold what is not urgent until after.', 'Noted.'],
    ],
    'gpu-plan': [
      (x) => ['gpu:0 tonight', `home:photos sorts from 02:30 to about 03:10; exp-${x.exp} has gpu:0 from then on.`, 'Fine: I queue for it.'],
      (x) => ['Status for the board', 'One line for the board: which experiment, and how long it keeps gpu:0.', `exp-${x.exp}: about ${x.n(4, 9)} more hours on gpu:0.`],
    ],
    'gpu-photos': [
      () => ['gpu:0 tonight', 'Sort from 02:30 and release gpu:0 by 03:10: trailmap:elevation waits for it.', 'Will do.'],
      (x) => ['Status for the board', 'One line for the board, please.', `${x.int(400, 2600)} photos sorted last night; ${x.n(20, 90)} faces wait for a name.`],
    ],
    uptime: [
      (x) => ['Disk', `The home-server's data disk is at ${x.n(78, 86)}%; it grows about 1% a week with the photos.`, 'Noted: I ask the agents to clear scratch.'],
      (x) => ['Backups', `Last night's backups verify. The photos took ${x.n(31, 48)} minutes.`, 'Thanks.'],
      (x) => ['Load', `The workstation ran at ${x.n(70, 96)}% CPU from 01:00 to 05:00: three agents and a tile import at once.`, 'Noted.'],
      (x) => ['Memory', `OpenCode on the workstation uses ${x.n(9, 14)} GB with ${x.n(5, 7)} sessions: fine for now.`, 'Thanks.'],
    ],
    triage: [
      (x) => ['Overnight requests', `${x.n(4, 12)} requests came in overnight. Sort them by agent and mark the ones that need the owner.`, `Sorted: ${x.n(2, 3)} need the owner; the list is in triage/today.md.`],
      () => ['Duplicates', 'Some requests came twice today. Merge the duplicates and tell me how many are left.', 'Merged; the rest are in triage/today.md.'],
    ],
    triaged: [
      () => ['A request for you', 'A request came in overnight for you; it is in triage/today.md.', 'Taken.'],
    ],
    'board-owner': [
      (x) => ['The board', `Today: ${x.n(9, 14)} agents worked, ${x.n(2, 4)} things wait for you, $${x.usd(18, 46)} spent. The details are in board/today.md.`, 'Thanks.'],
      (x) => ['The board', `Today: ${x.n(9, 14)} agents worked and nothing waits for you; $${x.usd(18, 46)} spent.`, 'Good. The photos after 13:00 this week.'],
    ],
    slot: [
      () => ['Build slot', 'You have the night slot on the farm: 01:00 to 05:00.', 'Starting at 01:00.'],
      () => ['Status for the board', 'One line for the board: how far, and how long still?', 'About half; done by 05:00.'],
    ],
    chief: [
      (x) => ['Today', `Today: ${x.doing}. Tell me when it is done, or what you need from the owner.`, `${cap(x.doing)}: done for today.`],
      (x) => ['This week', `This week: ${x.doing} first. ${x.pick(["Nothing goes out in the owner's name without a yes.", 'Ask me before anything costs money.', 'Tell me on Friday how far it got.'])}`, 'Understood.'],
      (x) => ['For the briefing', "Anything for tomorrow's briefing? One line by 06:00.", `${cap(x.doing)}: on track.`],
      (x) => ['Checking in', `Any news on ${x.doing}?`, 'Half done; the rest by tonight.'],
    ],
    briefing: [
      (x) => ['Morning briefing', `Today: ${x.n(2, 5)} things due, ${x.n(0, 2)} slipping. The details are in notes/briefing.md.`, 'Thanks.'],
    ],
    'chief-owner': [
      (x) => ['A decision', `Two quotes for ${x.pick(['the gutters', 'the window cleaning', 'the boiler check'])}: one cheaper, one with a guarantee. Which one?`, 'The one with the guarantee.'],
      (x) => ['Wrap-up', `Done today: ${x.n(4, 9)} things. Open: ${x.n(1, 3)}, each with a date.`, 'Good.'],
      (x) => ['A clash', `${x.pick(['The dentist', 'The school meeting', 'The plumber'])} and ${x.pick(['a design review', 'the call with the accountant', 'a team call'])} overlap on ${x.pick(DAYS)}. Which one moves?`, 'Move the first one.'],
    ],
    away: [
      () => ['The trip week', 'The owner is away the week of the winter trip: no production deploys that week.', 'Noted.'],
    ],
    bank: [
      (x) => ['Bank feed', `${x.n(2, 9)} new transactions since yesterday, all known.`, 'Filed.'],
      (x) => { const s = x.pick(SHOPS); return ['Bank feed', `${x.n(2, 9)} new transactions. One I do not know: $${x.usd(12, 90)} at ${s}.`, `${s}: the receipt is in receipts/inbox; filed.`]; },
      (x) => ['A bill came', `The ${x.pick(['internet', 'electricity', 'phone'])} bill is in the mail archive: $${x.usd(60, 210)}, due in ${x.n(5, 12)} days.`, 'Filed: it is on autopay.'],
    ],
    mailnew: [
      (x) => ['New mail', `${x.n(4, 14)} new mails since the last round: ${x.n(2, 3)} need an answer, the rest are filed.`, 'Drafts for them are in drafts/.'],
      (x) => ['Newsletters', `${x.n(3, 8)} newsletters this week that nobody opened in 3 months. Unsubscribe?`, 'Not without the owner: I ask on Sunday.'],
      (x) => ['New mail', `${x.n(2, 6)} new mails, all receipts and notices: filed.`, 'Thanks.'],
    ],
    'house-watch': [
      (x) => ['Weather', `Rain from ${x.pick(DAYS)} evening, ${x.n(6, 30)} mm in total.`, 'The gutters first, then.'],
      (x) => ['Power cut', `A ${x.n(2, 20)}-minute power cut last night at 0${x.n(1, 5)}:${String(x.n(0, 59)).padStart(2, '0')}; everything came back by itself.`, 'Thanks: I check the irrigation controller.'],
      () => ['The garage portal', 'Nothing new in the garage portal today.', 'Thanks.'],
    ],
    fare: [
      (x) => ['Fares', `The direct fare is $${x.int(1240, 1460)} for 3 seats, ${x.n(1, 6)}% ${x.pick(['up', 'down'])} since yesterday.`, 'Noted: under $1,300 I hold it.'],
    ],
    taxdocs: [
      (x) => ['A tax form came', `The ${x.pick(['interest statement from the bank', 'mortgage interest statement', 'charity receipt'])} is in the mail archive.`, 'Filed under taxes/.'],
    ],
    'photos-watch': [
      (x) => ['New photos', `${x.int(40, 1300)} new photos in the phone's upload folder.`, 'Thanks.'],
    ],
    weather: [
      (x) => ['Weather', `Rain on ${x.pick(DAYS)}: ${x.n(4, 20)} mm; dry after that.`, 'Noted: the plan moves around it.'],
    ],
    'disk-home': [
      (x) => ['Disk', `The home-server's disk is at ${x.n(80, 86)}%: mostly photos.`, 'I tell home:photos.'],
    ],
    disk: [
      (x) => ['Disk space', `Your folder holds ${x.n(40, 420)} GB and the disk is at ${x.n(80, 88)}%. Can you clear anything?`, `Cleared ${x.n(3, 40)} GB of scratch.`],
    ],
    taxes: [
      (x) => ['Receipts', `${x.n(3, 12)} receipts this month are not in the ledger yet. Can you add them?`, 'In the ledger now.'],
      (x) => ['For the accountant', `The accountant needs the ${x.pick(['bank interest', 'charity receipts', 'home office costs', 'car costs'])} for the year.`, 'In accountant/ now.'],
      (x) => ['Estimated tax', `The next estimated payment is $${x.usd(800, 1600)}, due on the 15th.`, "It goes in that week's bills."],
    ],
    receipts: [
      (x) => ['Receipts', `${x.n(8, 40)} receipts scanned; ${x.n(0, 4)} unreadable.`, 'Put the unreadable ones in receipts/check/.'],
      (x) => ['No bill for this', `$${x.usd(9, 120)} at ${x.pick(SHOPS)}: no bill matches.`, 'A one-off: file it under other.'],
    ],
    'receipts-ask': [
      (x) => ['Missing receipts', 'Which receipts are still missing for the accountant?', `${x.n(2, 9)}: the list is in receipts/missing.md.`],
    ],
    'bills-house': [
      (x) => ['Insurance', `The home insurance renews next month at $${x.usd(900, 1300)}. Has anything changed in the house?`, 'Nothing has changed.'],
      (x) => ['An invoice', `The plumber's invoice is $${x.usd(90, 260)}. Does it match the quote?`, 'It does.'],
    ],
    'bills-mail': [
      () => ['A statement', 'The card statement came by mail: please file it under statements/.', 'Filed.'],
      () => ['A policy number', 'The insurer asks for the policy number: it is in insurance/home.pdf.', 'It is in the draft, which waits for the owner.'],
    ],
    'books-owner': [
      (x) => ['Bills this week', `${x.n(2, 5)} bills this week, $${x.usd(180, 640)} in total, all on autopay.`, 'Thanks.'],
      (x) => ['A charge to look at', `$${x.usd(9, 80)} at ${x.pick(SHOPS)}: no bill or receipt matches. Do you know it?`, 'Yes: that was me.'],
    ],
    storage: [
      () => ['Photo storage', 'The photo storage plan renews next month at $9.99. Is 2 TB still enough?', 'Yes: 1.3 TB used.'],
    ],
    'mail-owner': [
      (x) => ['Drafts', `${x.n(3, 6)} drafts wait in drafts/; ${x.pick(['one needs', 'two need'])} your yes.`, 'Send them.'],
    ],
    'notes-mail': [
      (x) => ['From a call', `From the call with ${x.pick(['the school', 'the insurer', 'the accountant'])}: they write by mail this week. Watch for it.`, 'It came; filed.'],
    ],
    'trip-mail': [
      () => ['Booking mails', 'Booking confirmations go to trip/bookings/ as they come.', 'Will do.'],
      () => ['A confirmation', "The rental's confirmation came: free to cancel until 14 days before.", 'Noted.'],
    ],
    archive: [
      (x) => [`Archive, batch ${x.k}`, `${x.int(800, 3000)} old mails filed, ${x.n(3, 20)} newsletters unsubscribed.`, 'Good. Keep anything from the bank or the school.'],
    ],
    'archive-owner': [
      () => ['Archive done', '14,212 old mails filed in 31 folders. Nothing was deleted.', 'Thanks.'],
    ],
    'taxes-mail': [
      (x) => ['The accountant wrote', `The accountant asks for ${x.pick(['the floor plan of the home office', "last year's return", 'the charity receipts'])} by Friday.`, 'It is attached to your draft.'],
    ],
    'taxes-owner': [
      () => ['The home office share', 'What share of the house is the office? Last year it was 12%.', '12%, as last year.'],
    ],
    garden: [
      (x) => ['Irrigation', `The irrigation ran ${x.n(5, 8)} times this week, ${x.n(14, 30)} minutes each.`, 'Fine.'],
      () => ['Hedge', 'The hedge wants cutting before the rain.', 'Booked for Thursday.'],
      (x) => ['Lawn', `The lawn grew ${x.n(2, 4)} cm since the last cut.`, 'The next cut is on Saturday.'],
    ],
    'garden-owner': [
      () => ['Garden', 'The garden is set for the winter: irrigation once a week, the hedge cut.', 'Thanks.'],
    ],
    'house-owner': [
      (x) => ['Upkeep this week', `This week: ${x.pick(['the gutters', 'the smoke alarm batteries', 'the boiler check'])}.`, 'Go ahead.'],
    ],
    stays: [
      (x) => ['Places to stay', `${x.n(3, 9)} places for the first three nights under $${x.n(400, 650)}; the shortlist is in trip/stays.md.`, 'Hold the best two if they are free to cancel.'],
      (x) => ['Held', `Held: ${x.pick(['the flat near the station', 'the guesthouse by the river', 'the hotel by the market'])}, free to cancel until ${x.n(7, 14)} days before.`, 'Good.'],
    ],
    visa: [
      () => ['Passports', 'One passport expires 7 months from now: enough, by 3 weeks, for the day you fly back.', 'Noted.'],
      () => ['Entry rules', 'No visa for stays under 90 days; an online form 72 hours before you fly.', 'Noted: a reminder 4 days before.'],
    ],
    'visa-chief': [
      () => ['For the briefing', 'One passport has 7 months left: worth a line in the briefing.', 'It goes in.'],
    ],
    'visa-owner': [
      () => ['Passports', 'Every passport is valid for the trip. One expires 7 months from now: renew it after the trip.', 'Thanks.'],
    ],
    'trip-owner': [
      (x) => ['Fares this week', `The direct fare moved ${x.n(2, 9)}% this week; it is $${x.int(1290, 1460)} for 3 now.`, 'Keep watching.'],
    ],
    'trip-api': [
      () => ['A loop', 'Can trailmap plan a 12 km loop near where we stay, with under 400 m of climbing?', 'Yes: three loops are in trip/loops.gpx.'],
    ],
    spanish: [
      (x) => ['Ten minutes today?', `Ten minutes of Spanish at 21:00? Today: ${x.pick(['ordering food', 'asking the way', 'train tickets'])}.`, 'Yes, at 21:30.'],
    ],
    faces: [
      (x) => [`Faces, batch ${x.k}`, `${x.n(80, 400)} faces grouped into ${x.n(6, 30)} people.`, 'Merge the groups that are the same person; names come from the owner.'],
    ],
    'faces-owner': [
      () => ['Names', '41 people in the photos have no name yet: a list with one picture each is in photos/faces.md.', 'Thanks.'],
    ],
    gpu: [
      (x) => ['gpu:0 is free', `I am done with gpu:0: ${x.int(400, 2600)} photos sorted.`, 'Thanks.'],
      (x) => ['gpu:0 at 02:30', 'I need gpu:0 at 02:30 for about 40 minutes.', `Fine: exp-${x.exp} waits until then.`],
    ],
    pictures: [
      () => ['Pictures for the blog', 'Three trail photos from the weekend, with no faces in them, are in blog/img/ for your next post.', 'Thanks.'],
    ],
    'owner-watch': [
      () => ['Trains too', 'Watch the train fares from the airport too.', 'Added.'],
    ],
    'notes-owner': [
      (x) => ['Open follow-ups', `${x.n(2, 5)} things promised in calls are still open.`, 'The school form is done.'],
    ],
    'notes-api': [
      () => ['An idea', 'From a call: a friend asks for offline maps in the trail app.', 'Noted for the roadmap.'],
    ],
    run: [
      (x) => ['Runs this week', `Three runs this week: ${x.n(6, 9)}, ${x.n(8, 12)} and ${x.n(14, 22)} km. Can they go in the calendar?`, 'They are in.'],
    ],
    'run-owner': [
      (x) => ['The long run', `The long run moves to ${x.pick(['Saturday', 'Sunday'])} for the rain.`, 'OK.'],
    ],
    hello: [
      () => ['hello', 'Hello. Can you hear me?', 'Hello! I can see the server and 5 other agents.'],
    ],
    'hello-chief': [
      () => ['hello', 'Hello from try:hello: checking that messages arrive.', 'They do. Welcome.'],
    ],
    ci: [
      (x) => { const t = x.pick(TESTS); return ['main is red', `${t} fails on main since ${x.sha()}. I bisected it to your last ${x.n(2, 5)} commits.`, `Fixed in ${x.sha()}; please run it again.`]; },
      (x) => { const pr = x.n(380, 417); return [`PR ${pr}`, `The cache suites pass on PR ${pr} with the flag on; with it off, ${x.pick(TESTS)} fails.`, 'Fixed: with the flag off the store opens first now.']; },
      (x) => { const t = x.pick(TESTS); return [`Flaky: ${t}`, `${t} failed ${x.n(2, 4)} of the last 40 runs, always in the same place. Quarantine it?`, 'Quarantine it and open an issue.']; },
      (x) => ['CI is green', `main is green again: ${x.n(205, 231)} tests in ${x.n(5, 8)} minutes.`, 'Thanks.'],
    ],
    'release-api': [
      (x) => [`Release ${x.ver}`, `What goes into ${x.ver} from you? The freeze is Sunday at 18:00.`, `PR ${x.n(380, 417)}, behind its flag; nothing else.`],
      (x) => ['Changelog', `Your line for the ${x.ver} changelog, please: one sentence a user understands.`, x.pick(['Routes near you load faster after the first search.', 'Search finds trails within the radius you set.', 'Fewer gaps between map tiles.'])],
      () => ['Freeze', 'The freeze is in an hour: anything still open?', 'Nothing: all merged.'],
    ],
    smoke: [
      (x) => { const n = x.n(38, 42); return ['Smoke tests', 'The release candidate is on staging: please run the smoke tests.', `${n} of ${n} pass.`]; },
      () => ['Release branch', 'The release branch is cut: please run the full suite on it tonight.', 'Started; the result is on the board by 06:00.'],
    ],
    fuzz: [
      (x) => ['Fuzzing', `${x.int(20000, 90000)} merges fuzzed; ${x.n(2, 7)} failures, all at switchbacks.`, 'Minimize them into test cases.'],
      (x) => ['Cases', `${x.n(2, 5)} minimized cases are in testdata/merge/: each is two segments that share an endpoint.`, 'Thanks: they go into route_merge_test.'],
    ],
    seams: [
      (x) => ['New tiles', `New tiles for the ${x.pick(REGIONS)}: please run tile_seam_test on them.`, 'The seams pass.'],
    ],
    'tests-owner': [
      (x) => ['CI this week', `${x.n(120, 180)} runs on main, ${x.n(3, 9)} red, each fixed within the day.`, 'Good.'],
    ],
    'migrate-tests': [
      () => ['Dual write', 'Please run the cache suites with the dual write on.', 'They pass.'],
    ],
    'runner-disk': [
      (x) => ['CI runner disk', `The CI runners' disk is at ${x.n(88, 93)}%, mostly old build caches.`, 'Cleared.'],
    ],
    'data-api': [
      (x) => ['New tiles', `The ${x.pick(REGIONS)} tiles at z14 are in the store: ${x.int(9000, 40000)} tiles.`, 'Thanks: the API serves them from tomorrow.'],
      (x) => ['Import', `The OSM import is in: ${x.int(300, 2400)} new or changed trails.`, 'Thanks: I rebuild the route index tonight.'],
      (x) => ['A new column', `The tile store gains a column for ${x.pick(['surface type', 'trail width', 'seasonal closures', 'difficulty'])}. Does the API want it now?`, 'Not yet: after the release.'],
    ],
    'elev-api': [
      (x) => ['Elevation profiles', `exp-${x.exp - 1}'s model cuts the profile error to ${(x.n(380, 396) / 100).toFixed(2)} m. Serve it behind a flag?`, 'After the release: open a PR with the flag off.'],
    ],
    migrate: [
      (x) => { const s = x.n(1, 6); return ['Migration', `Step ${s} of 6 is done: ${STEPS[s - 1]}.`, 'Good: go on.']; },
      (x) => ['Dual write', `Redis and SQLite disagree on ${x.n(2, 9)} keys during the dual write. Which one wins?`, 'SQLite wins; log the keys.'],
    ],
    perf: [
      (x) => ['Latency', `p95 route time on the Alps set: ${x.n(190, 260)} ms (the target is 200).`, 'Profile the nearby query next.'],
      (x) => ['Profile', `${x.n(40, 70)}% of the time goes into ${x.pick(['the nearby query', 'decoding tiles', 'the cache lookup'])}.`, 'Try an index on (lat, lon) first.'],
    ],
    spike: [
      (x) => ['Vector tiles', `Day ${x.k}: the client draws vector tiles at ${x.n(48, 60)} fps on the test phone.`, 'Write it up in docs/spikes/vector-tiles.md.'],
      () => ['Tile size', 'Vector tiles are 40% smaller than the raster ones for the Alps.', 'Good: go on.'],
    ],
    bench: [
      (x) => ['Benchmarks', `${x.pick(['Alps', 'Rockies', 'City'])} set: p50 ${x.n(60, 90)} ms, p95 ${x.n(180, 260)} ms.`, 'Run it again with a cold cache.'],
    ],
    'docs-api': [
      () => ['API change', '/routes/nearby takes radius_m from the next release; radius goes.', 'Noted for the next pages.'],
      () => ['Error codes', 'Two new error codes: radius_too_large and tile_missing.', 'Added to the reference.'],
      () => ['Examples', 'The examples in the reference still use the old tile URLs.', 'Updated.'],
    ],
    'api-owner': [
      () => ['Per user or per region?', 'Do we cache routes per user or per region? Per region is cheaper; per user is faster for regulars.', 'Per region.'],
      () => ['Request logs', 'Keep request logs for 14 or for 30 days?', '14.'],
      () => ['Rate limit', '60 requests a minute for the public API?', 'Yes.'],
    ],
    'l10n-api': [
      () => ['Error strings', 'The new error for a radius over 50 km has no German text yet. What should it say?', 'That the radius is at most 50 km; the wording is yours.'],
    ],
    'docs-release': [
      () => ['Docs for the release', 'Three pages change in the next release: nearby, tiles and the errors.', 'Drafting them on the docs branch.'],
      () => ['Screenshots', 'The route editor looks different now: new screenshots for the guide?', 'Taken; they are in the guide by tonight.'],
      (x) => ['Typos', `Readers found ${x.n(2, 4)} typos in the getting-started page.`, 'Fixed.'],
    ],
    'site-release': [
      () => ['Download links', 'The download links on the site point to the last release until Monday.', 'Noted.'],
      () => ['Status page', 'Please add a link to the status page in the footer.', 'Added.'],
    ],
    l10n: [
      (x) => { const n = x.n(8, 30); return [`Strings for ${x.ver}`, `${n} new strings for ${x.ver}; the freeze is Sunday at 18:00.`, `${x.lang}: ${n} of ${n} done.`]; },
      (x) => ['A changed string', '"Save route" is now "Save to my routes".', `${x.lang}: updated.`],
    ],
    blog: [
      (x) => [`A post on ${x.ver}`, `I am drafting a post on ${x.ver}: which three changes deserve a picture?`, 'The nearby radius, the faster cache and the new trail colors.'],
      () => ['Numbers', 'Is "routes load 20% faster" right for the post?', 'Say "up to 20%": it depends on the region.'],
    ],
    'release-owner': [
      (x) => ['Release notes', `The ${x.ver} notes are in docs/changelog/: anything to add?`, 'They look good.'],
      (x) => ['A hotfix', `A hotfix for ${x.pick(['the cache', 'tile seams', 'the radius check'])} is ready. Ship it now, or with the release?`, 'With the release.'],
    ],
    tiles: [
      (x) => [`${x.region}: started`, `The build started from the latest import; about ${x.n(2, 4)} hours.`, 'Thanks.'],
      (x) => [`${x.region}: halfway`, `${x.int(8000, 20000)} tiles so far.`, 'Good: report the seams at the end.'],
      (x) => [`${x.region}: done`, `${x.int(18000, 42000)} tiles in ${x.n(140, 260)} minutes; ${x.n(2, 9)} seams with the next region to check.`, 'Checked: the seams match.'],
    ],
    'dem-ask': [
      (x) => ['Elevation data', `exp-${x.exp} needs the elevation tiles for the ${x.pick(REGIONS)}.`, `They are in data/dem/: ${x.n(2, 18)} GB.`],
    ],
    'data-owner': [
      () => ['The build farm', 'The tile builds on the farm cost about $40 a week. Keep it?', 'Keep it until the Alps are done.'],
    ],
    'exp-owner': [
      (x) => [`exp-${x.exp - 1} finished`, `exp-${x.exp - 1}: validation error ${(3.84 + x.n(0, 40) / 100).toFixed(2)} m (baseline 3.98 m). exp-${x.exp} is running.`, 'Good: go on.'],
    ],
    'uptime-owner': [
      (x) => ['A bigger disk', `The home-server's disk is at ${x.n(81, 86)}%. At this rate it is full in about ${x.n(9, 14)} weeks.`, 'Thanks.'],
    ],
    'blog-owner': [
      () => ['A draft', 'A draft post is in blog/drafts/: about 600 words and 2 pictures.', 'Publish it.'],
      () => ['A title', 'A title for the post: "Trails near you, faster" or "What is new this week"?', 'The first.'],
    ],
    'blog-site': [
      () => ['A new post', 'A new post is ready in blog/drafts/.', 'Published on the site.'],
      () => ['Pictures', 'The two pictures for the post are in blog/img/, 1600 px wide.', 'Resized and up.'],
    ],
    'spike-docs': [
      () => ['Vector tiles', 'Notes from the vector tiles spike, for the docs: docs/spikes/vector-tiles.md.', 'Thanks.'],
    ],
  };

  const TRAFFIC = [
    // the dispatcher asks everyone for the board and tells them what comes
    ['ops:dispatch', 'home:chief', 30, 14, 'board'],
    ['ops:dispatch', 'trailmap:api', 8, 4, 'board'],
    ['ops:dispatch', 'trailmap:tests', 6, 2, 'board'],
    ['ops:dispatch', 'trailmap:release', 5, 2, 'board'],
    ['ops:dispatch', 'trailmap:data', 6, 3, 'board'],
    ['ops:dispatch', 'trailmap:elevation', 6, 3, 'gpu-plan'],
    ['ops:dispatch', 'home:photos', 5, 2, 'gpu-photos'],
    ['ops:dispatch', 'home:watch', 3, 1, 'notice'],
    ['ops:dispatch', 'home:books', 2, 0, 'notice'],
    ['ops:dispatch', 'home:mail', 1, 0, 'notice'],
    ['ops:dispatch', 'home:house', 1, 0, 'notice'],
    ['ops:dispatch', 'home:trip', 1, 0, 'notice'],
    ['ops:dispatch', 'home:notes', 1, 0, 'notice'],
    ['ops:dispatch', 'blog:writer', 1, 0, 'notice'],
    ['ops:dispatch', 'ops:dispatch:triage', 16, 9, 'triage'],
    ['ops:dispatch', 'owner', 11, 2, 'board-owner', '18:00'],
    ['ops:uptime', 'ops:dispatch', 21, 5, 'uptime'],
    ...FARM.map((id, i) => ['ops:dispatch', id, [2, 1, 1, 2, 1, 1, 1, 1][i], [1, 0, 0, 1, 0, 0, 0, 1][i], 'slot']),
    // the chief of staff and the home team
    ['home:chief', 'home:mail', 26, 20, 'chief'],
    ['home:chief', 'home:watch', 20, 15, 'chief'],
    ['home:chief', 'home:books', 18, 14, 'chief'],
    ['home:chief', 'home:house', 14, 10, 'chief'],
    ['home:chief', 'home:notes', 8, 5, 'chief'],
    ['home:chief', 'home:photos', 7, 4, 'chief'],
    ['home:chief', 'home:trip', 6, 5, 'chief'],
    ['home:chief', 'home:books:taxes', 4, 3, 'chief'],
    ['home:chief', 'home:trip:stays', 1, 0, 'chief'],
    ['home:chief', 'home:house:garden', 3, 1, 'chief'],
    ['home:chief', 'home:mail:archive', 2, 1, 'chief'],
    ['home:chief', 'owner', 15, 4, 'briefing', '06:30'],
    ['home:chief', 'owner', 6, 4, 'chief-owner'],
    ['home:chief', 'trailmap:release', 1, 0, 'away'],
    ['home:trip:visa', 'home:chief', 1, 0, 'visa-chief'],
    ['run:coach', 'home:chief', 3, 1, 'run'],
    ['try:hello', 'home:chief', 1, 1, 'hello-chief'],
    ['ops:uptime', 'home:chief', 2, 0, 'disk-home'],
    ['ops:dispatch:triage', 'home:chief', 1, 0, 'triaged'],
    // what the fetcher passes on
    ['home:watch', 'home:books', 52, 12, 'bank'],
    ['home:watch', 'home:mail', 44, 9, 'mailnew'],
    ['home:watch', 'home:house', 16, 4, 'house-watch'],
    ['home:watch', 'home:trip', 6, 1, 'fare'],
    ['home:watch', 'home:books:taxes', 3, 1, 'taxdocs'],
    ['home:watch', 'home:photos', 3, 0, 'photos-watch'],
    ['home:watch', 'home:house:garden', 3, 0, 'weather'],
    ['owner', 'home:watch', 1, 0, 'owner-watch'],
    // money, mail, the house, the trip, the photos and the notes
    ['home:books:taxes', 'home:books', 15, 12, 'taxes'],
    ['home:books:taxes:receipts', 'home:books', 11, 9, 'receipts'],
    ['home:books:taxes', 'home:books:taxes:receipts', 7, 6, 'receipts-ask'],
    ['home:books', 'home:house', 3, 2, 'bills-house'],
    ['home:books', 'home:mail', 3, 2, 'bills-mail'],
    ['home:books', 'owner', 6, 2, 'books-owner'],
    ['home:books', 'home:photos', 1, 0, 'storage'],
    ['home:books:taxes', 'owner', 1, 1, 'taxes-owner'],
    ['home:mail', 'owner', 4, 3, 'mail-owner'],
    ['home:notes', 'home:mail', 2, 1, 'notes-mail'],
    ['home:mail', 'home:trip', 2, 1, 'trip-mail'],
    ['home:mail:archive', 'home:mail', 14, 8, 'archive'],
    ['home:mail:archive', 'owner', 1, 0, 'archive-owner', '22:50'],
    ['home:mail', 'home:books:taxes', 2, 2, 'taxes-mail'],
    ['home:house:garden', 'home:house', 12, 10, 'garden'],
    ['home:house:garden', 'owner', 1, 0, 'garden-owner'],
    ['home:house', 'owner', 3, 1, 'house-owner'],
    ['home:trip:stays', 'home:trip', 14, 12, 'stays'],
    ['home:trip:visa', 'home:trip', 3, 2, 'visa'],
    ['home:trip:visa', 'owner', 1, 0, 'visa-owner'],
    ['home:trip', 'owner', 3, 1, 'trip-owner'],
    ['learn:spanish', 'owner', 2, 1, 'spanish'],
    ['home:trip', 'trailmap:api', 1, 1, 'trip-api'],
    ['home:photos', 'trailmap:elevation', 9, 8, 'gpu'],
    ['home:photos:faces', 'home:photos', 9, 7, 'faces'],
    ['home:photos:faces', 'owner', 1, 0, 'faces-owner'],
    ['home:photos', 'blog:writer', 1, 0, 'pictures'],
    ['ops:uptime', 'home:photos', 2, 1, 'disk'],
    ['home:notes', 'owner', 2, 1, 'notes-owner'],
    ['home:notes', 'trailmap:api', 1, 0, 'notes-api'],
    ['run:coach', 'owner', 1, 1, 'run-owner'],
    ['owner', 'try:hello', 1, 1, 'hello'],
    // the project, its docs and its tiles
    ['trailmap:tests', 'trailmap:api', 46, 34, 'ci'],
    ['trailmap:release', 'trailmap:api', 12, 9, 'release-api'],
    ['trailmap:data', 'trailmap:api', 14, 10, 'data-api'],
    ['trailmap:elevation', 'trailmap:api', 3, 2, 'elev-api'],
    ['trailmap:api:migrate', 'trailmap:api', 16, 12, 'migrate'],
    ['trailmap:perf', 'trailmap:api', 11, 7, 'perf'],
    ['trailmap:spike', 'trailmap:api', 4, 2, 'spike'],
    ['bench:routing', 'trailmap:api', 4, 2, 'bench'],
    ['bench:routing', 'trailmap:perf', 3, 1, 'bench'],
    ['trailmap:api', 'studio/trailmap:docs', 3, 2, 'docs-api'],
    ['trailmap:api', 'owner', 2, 2, 'api-owner'],
    ['studio/l10n:de', 'trailmap:api', 1, 1, 'l10n-api'],
    ['ops:dispatch:triage', 'trailmap:api', 1, 0, 'triaged'],
    ['trailmap:tests:fuzz', 'trailmap:tests', 9, 6, 'fuzz'],
    ['trailmap:release', 'trailmap:tests', 8, 7, 'smoke'],
    ['trailmap:data', 'trailmap:tests', 3, 1, 'seams'],
    ['trailmap:tests', 'owner', 2, 1, 'tests-owner'],
    ['trailmap:api:migrate', 'trailmap:tests', 1, 1, 'migrate-tests'],
    ['ops:uptime', 'trailmap:tests', 1, 0, 'runner-disk'],
    ['trailmap:release', 'studio/trailmap:docs', 6, 5, 'docs-release'],
    ['trailmap:release', 'studio/trailmap:site', 2, 1, 'site-release'],
    ['trailmap:release', 'studio/l10n:es', 2, 1, 'l10n'],
    ['trailmap:release', 'studio/l10n:de', 2, 1, 'l10n'],
    ['trailmap:release', 'studio/l10n:ja', 1, 0, 'l10n'],
    ['blog:writer', 'trailmap:release', 4, 2, 'blog'],
    ['trailmap:release', 'owner', 3, 1, 'release-owner'],
    ...FARM.map((id, i) => [id, 'trailmap:data', [6, 5, 4, 4, 7, 6, 3, 2][i], [3, 3, 2, 2, 4, 3, 1, 1][i], 'tiles']),
    ['trailmap:elevation', 'trailmap:data', 4, 3, 'dem-ask'],
    ['trailmap:data', 'owner', 1, 1, 'data-owner'],
    ['trailmap:elevation', 'owner', 5, 2, 'exp-owner'],
    ['ops:uptime', 'owner', 1, 0, 'uptime-owner'],
    ['blog:writer', 'owner', 2, 1, 'blog-owner'],
    ['blog:writer', 'studio/trailmap:site', 3, 1, 'blog-site'],
    ['trailmap:spike', 'studio/trailmap:docs', 1, 0, 'spike-docs'],
  ];

  const chatter = (() => {
    let seed = 1130;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const n = (a, b) => a + Math.floor(rnd() * (b - a + 1));
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const hex = (k) => Array.from({ length: k }, () => '0123456789abcdef'[Math.floor(rnd() * 16)]).join('');
    const MONDAY = ms('00:00');
    // the owner's last message before the Monday (Friday's "Next week"): the
    // owner writes nothing after it, while the agents go on writing to them
    const QUIET = ms('17:48', 3);
    // when an end could write: [from, to] in milliseconds
    const life = (id) => {
      if (id === 'owner') return [ms('08:00', 16), MONDAY];
      const a = agents.find((x) => x.id === id);
      if (a) return [Date.parse(a.registered_at), Math.min(MONDAY, Date.parse(a.last_active))];
      const g = gone.find((x) => x.id === id);
      if (g) return [ms(BORN[id][1], BORN[id][0]), Date.parse(g.last_active)];
      const tile = TILES.find((x) => x[0] === id);
      if (tile) return [ms('00:30', tile[2]), ms('23:00', tile[3])];
      return [ms('11:00', 5), MONDAY];
    };
    // how many days before the Monday an instant is
    const backOf = (t) => {
      const d = new Date(t);
      return Math.round((MONDAY - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 864e5);
    };
    const viaTo = (to) => (to === 'owner' ? 'inbox' : to.includes('/') ? 'link' : rnd() < 0.75 ? 'prompt' : rnd() < 0.7 ? 'steer' : 'read');
    const out = [];
    for (const [a, b, na, nb, topic, clock] of TRAFFIC) {
      const [fa, ta] = life(a);
      const [fb, tb] = life(b);
      const from = Math.max(fa, fb);
      const end = Math.min(ta, tb);
      const last = Math.min(end - Math.min(45 * MIN, (end - from) / 2), a === 'owner' ? QUIET : Infinity);
      if (last <= from) continue;
      const human = a === 'owner' || b === 'owner';
      let times;
      if (clock) {
        times = [];
        for (let back = 16; back >= 1; back--) {
          const t = ms(clock, back);
          if (t >= from && t <= last) times.push(t + n(0, 9) * MIN);
        }
        times = times.slice(-na);
      } else {
        times = Array.from({ length: na }, () => {
          for (let i = 0; ; i++) {
            const t = from + Math.floor((rnd() * (last - from)) / MIN) * MIN;
            const h = new Date(t).getHours();
            if (i >= 30 || (human ? h >= 7 && h < 23 : h >= 6 || rnd() < 0.5)) return t;
          }
        });
      }
      times.sort((x, y) => x - y);
      // which of them get an answer
      const order = times.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const answered = new Set(order.slice(0, nb));
      const talk = TALK[topic];
      const off = topic === 'tiles' ? 0 : n(0, talk.length - 1);
      const tile = TILES.find((x) => x[0] === a || x[0] === b);
      const lang = { es: 'Spanish', de: 'German', ja: 'Japanese' }[(a.includes('l10n') ? a : b).split(':').pop()];
      times.forEach((t, k) => {
        const back = backOf(t);
        const x = {
          k: k + 1, n, pick,
          int: (lo, hi) => n(lo, hi).toLocaleString('en-US'),
          usd: (lo, hi) => (lo + rnd() * (hi - lo)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          sha: () => hex(7),
          doing: pick(DOING[b] ?? DOING[a] ?? ['the usual']),
          ver: back <= 7 ? '0.19.0' : '0.18.0',
          exp: 26 - Math.floor(((back - 1) * 6) / 7),
          region: tile ? tile[1] : pick(REGIONS),
          lang,
        };
        const [subject, text, answer] = talk[(k + off) % talk.length](x);
        out.push([`m_${hex(20)}`, iso(t), a, b, subject, text, 'processed', viaTo(b)]);
        if (answered.has(k) && !(b === 'owner' && t + 40 * MIN > QUIET)) {
          const t2 = Math.max(t + 30000, Math.min(t + n(2, 40) * MIN, end - 30000));
          out.push([`m_${hex(20)}`, iso(t2), b, a, `Re: ${subject}`, answer, 'processed', viaTo(a)]);
        }
      });
    }
    return out.sort((x, y) => Date.parse(y[1]) - Date.parse(x[1]));
  })();

  // [id, when, from, to, subject, text, state, via]
  const messages = [
    ['m_e94b2f6a1c05d7830f2b', at('09:10'), 'home:chief', 'home:notes', 'Open follow-ups',
      "Two things promised in Thursday's call with the school are still open: the signed form, and an answer about the bus. Which of them is done?", 'queued'],
    ['m_4d81b6e2a09c7f35d2a6', at('09:09'), 'home:chief', 'home:watch', 'This week',
      "This week: add the school's calendar page to what you watch. The garage's portal can go once the service is booked.", 'queued'],
    ['m_c2f09a7d5e1b4836f0c4', at('09:08'), 'home:chief', 'home:trip', 'This week',
      'This week: the flights, once the owner decides. Then hold two places to stay for the first three nights and ask.', 'queued'],
    ['m_97a3e0c1b6d8f254a7e9', at('09:07'), 'home:chief', 'home:house', 'This week',
      'This week: the car service once the owner picks a slot; then two quotes for cleaning the gutters before the rain on Saturday.', 'queued'],
    ['m_1e6d8b4f0a2c9573e8b1', at('09:06'), 'home:chief', 'home:photos', 'This week',
      "This week: the nightly sorting as usual. Last winter's album wants its faces grouped again once gpu:0 is free.", 'queued'],
    ['m_b5c7e20d9f1a6438c3d7', at('09:05'), 'home:chief', 'home:mail', 'This week',
      "This week: the accountant's 3 questions come first. Nothing goes out in the owner's name without a yes.", 'queued'],
    ['m_6f2a4c8e1d7b0953b4e2', at('09:05'), 'home:chief', 'home:books', 'This week',
      "This week: the water bill is right, so ask the owner about it on Wednesday. Then last month's receipts into the ledger for the accountant.", 'processed', 'prompt'],
    ['m_d2e7a90c4f1b3658b7a1', at('09:04'), 'trailmap:tests', 'trailmap:api', 'main is red',
      'Your merge of PR 418 broke `cache_warm_test`: a nil store on a cold start. I bisected it to 3 commits; the fix is likely in `cache/open.go`. I do not touch it unless you ask.', 'queued'],
    ['m_b08d5c2e7a914f63d5a0', at('09:01'), 'autocode', 'trailmap:tests', 'lock "ci-runners" granted',
      'You hold "ci-runners" (1 of 3 places) until 10:01. Renew it before then, or release it when you are done.', 'processed', 'steer'],
    ['m_3c9a1d04e7b2f6851a0d', at('07:50'), 'trailmap:tests', 'owner', 'Flaky test: quarantine or leave red?', FLAKY, 'queued'],
    ['m_77c0e1b5a8d34f92e61c', at('08:50'), 'home:chief', 'home:mail', 'Re: answer to the dentist',
      'I passed your send on to the owner: mail in their name is not mine to allow. Keep the draft as it is.', 'queued'],
    ['m_2b7e91c4a0d35f68e1c3', at('08:19'), 'home:house', 'home:books', 'Re: Water bill twice the usual',
      'No leak: the meter stands still at night. The irrigation ran 14 times last month instead of 6: its controller lost the schedule in a power cut and fell back to daily. I set the schedule again. The bill is right, only high.', 'processed', 'prompt'],
    ['m_8c05d3f7b1e94a62d7f0', at('08:40'), 'home:watch', 'home:mail', 'Dentist: Thursday moved',
      "The dentist's office wrote at 08:21: Thursday 16:30 no longer works for them. They offer Friday 08:10, or the same time a week later.", 'processed', 'prompt'],
    ['m_f1a6c8e03b7d4925a8b4', at('08:10'), 'home:watch', 'home:house', 'The garage answered',
      'The garage answered in its portal: Wednesday 08:00 or Saturday 10:30 for the service, about 2 hours, with a loan car.', 'processed', 'prompt'],
    ['m_5d9b2e7a4c1f0836b9e5', at('08:07'), 'home:books', 'home:house', 'Water bill twice the usual',
      'The water bill is $340.10 against $168 on average. Before I ask the owner to pay it: is anything leaking, or did the irrigation run more than it should?', 'processed', 'prompt'],
    ['m_60d2c8f1a3e94b7705bc', at('08:06'), 'home:books', 'owner', 'Bills this week', BILLS, 'queued'],
    ['m_c94e1a7f3b0d5268e4a1', at('08:02'), 'autocode', 'home:chief', `result of run ${RUN('weekly-costs', '08:00')} ($0.11)`, COSTS, 'processed', 'prompt'],
    ['m_a3e7c05b9d2f4186c0a7', at('07:40'), 'home:watch', 'home:books', 'Bank feed and bills',
      "Since yesterday: 3 new transactions, all known. The water utility's bill is in the mail archive: $340.10, due Friday.", 'processed', 'prompt'],
    ['m_41f6a9d0c3e85b27a94d', at('07:28'), 'autocode', 'home:photos', 'cost warning',
      'You have spent $7.24 of your daily cap of $8.00. Past the cap you are paused after the turn that passed it. Finish what matters first.', 'processed', 'steer'],
    ['m_e03b7d5a9c1f2648a5c0', at('08:57'), 'home:chief', 'home:trip', 'Re: Winter trip: a fare to hold',
      'Both Saturdays are free. School ends the day before you leave and starts two days after you are back.', 'processed', 'steer'],
    ['m_2f51b9c7d0e64a83f17e', at('08:53'), 'home:trip', 'home:chief', 'Winter trip: a fare to hold',
      `The direct fare fell to $1,284 for 3 seats, and I can hold it until 12:00. Are ${OUT} and ${BACK} still free?`, 'processed', 'prompt'],
    ['m_c6a8f24e0b7d1935e82f', at('06:40'), 'trailmap:api', 'trailmap:tests', 'PR 418 merged',
      'The SQLite schema is on main behind `TILE_CACHE=sqlite`. Please run the cache suites with the flag on and off.', 'processed', 'prompt'],
    ['m_a81f5e2c907d4b3610fe', at('06:34'), 'home:chief', 'owner', 'Morning briefing', BRIEF, 'queued'],
    ['m_7a2c4e6b8d0f1357a9c2', at('06:26'), 'autocode', 'trailmap:api', `result of run ${RUN('trailmap:api:pr-review', '06:20')} ($1.12)`, REVIEW, 'processed', 'prompt'],
    ['m_0d4f6a8c2e1b3957c4d6', at('04:04'), 'autocode', 'home:chief', `result of run ${RUN('backup-check', '04:00')} ($0.06)`, BACKUP, 'processed', 'prompt'],
    ['m_f4b7093e1d2c5a68e970', at('03:55'), 'trailmap:elevation', 'owner', 'exp-26 finished, exp-27 started', EXP, 'queued'],
    ['m_0b6c3e9a7f2d4518c7e0', at('03:53'), 'autocode', 'trailmap:elevation', 'lock "gpu:0" granted',
      'You hold "gpu:0" until 12:53. Renew it before then, or release it when you are done.', 'processed', 'steer'],
    ['m_5e2a8d1c9b0f7346a2d8', at('03:52'), 'home:photos', 'trailmap:elevation', 'gpu:0 is yours',
      "The night's sorting is done: 2,318 photos, 41 minutes. I released gpu:0.", 'processed', 'steer'],
    ['m_b61d0f9e3a7c4825d3f8', at('03:09'), 'autocode', 'trailmap:tests', `result of run ${RUN('nightly-audit', '03:00')} ($0.87)`, AUDIT, 'processed', 'prompt'],
    ['m_4a1c7e92d05b3f68c7e1', at('08:52'), 'studio/trailmap:docs', 'trailmap:release', 'Re: v0.19.0 on staging',
      'The API pages for 0.19.0 are drafted on the docs branch: `/routes/nearby` with `radius_m`, and `/tiles` marked as gone. I publish them when you tell me it is live.', 'queued'],
    ['m_c3f8b1a6e4d05927b6f0', at('01:28'), 'trailmap:release', 'studio/trailmap:docs', 'v0.19.0 on staging',
      'v0.19.0 is on staging; production waits for the owner. For the docs: `/routes/nearby` takes `radius_m` now, and `/tiles` is gone. The changelog is docs/changelog/0.19.0.md.', 'processed', 'link'],
    ['m_9e3d70b1f5a2c468d0b3', at('01:27'), 'trailmap:release', 'trailmap:tests', 'v0.19.0 on staging',
      'v0.19.0 is tagged and on staging; I hold the lock `staging` until production is decided. Smoke tests: 42 of 42.', 'processed', 'prompt'],
    ['m_8d07e4a2c6f19b35a4c9', at('17:48', 3), 'owner', 'home:chief', 'Next week',
      'Next week: the winter trip first, then the papers for the accountant. And get the car serviced.', 'processed', 'prompt'],
    ...chatter,
  ].map(([id, when, from, to, subject, text, state, via]) => ({
    id, created_at: when, from, to, subject, text, size: text.length, state,
    processed_via: via ?? null,
    processed_at: via ? iso(Date.parse(when) + 20000) : null,
  }));

  const locks = [
    {
      name: 'gpu:0', max: 1,
      holders: [{ agent: 'trailmap:elevation', expires: at('12:53') }],
      queue: [{ position: 1, agent: 'home:photos', since: at('07:35') }],
    },
    {
      name: 'ci-runners', max: 3,
      holders: [
        { agent: 'trailmap:tests', expires: at('10:01') },
        { agent: 'trailmap:api', expires: at('09:50') },
      ],
      queue: [],
    },
    {
      name: 'staging', max: 1,
      holders: [{ agent: 'trailmap:release', expires: at('13:24') }],
      queue: [],
    },
    // the one browser profile that is signed in to the airline and the portals
    {
      name: 'browser', max: 1,
      holders: [{ agent: 'home:trip', expires: at('12:54') }],
      queue: [],
    },
  ];

  /*
   * [agent, name, trigger, text, check, check timeout, set by, last set,
   * last fired (or null), last 7 days: usd, turns, due, skipped, and what the
   * check prints when it passes while the page is open (else it skips)]
   */
  const monthly = base - FIRST < 7 * 24 * 60 * MIN;
  const wakes = [
    ['home:chief', 'morning-briefing', 'cron "30 6 * * *"',
      'Fetch nothing. Read the stores and brief the owner: what is due today, what is due tomorrow, what is slipping, and what happened since the last briefing.',
      null, null, 'owner', at('08:10', 16), at('06:30'), 9.8, 7, 7, 0],
    ['home:chief', 'week-plan', 'cron "0 9 * * 1"',
      "Plan the week from the calendar, the open tasks and the owner's last note; send each agent its part.",
      null, null, 'owner', at('08:12', 16), at('09:00'), 3.1, 2, 2, 0],
    ['home:chief', 'weekly-review', 'cron "0 18 * * 0"',
      'The week in review: what was spent, what got done, what slipped. One report to the owner.',
      null, null, 'home:chief', at('08:15', 16), at('18:00', 1), 2.9, 1, 1, 0],
    ['home:watch', 'sources', 'every 30m',
      'Something moved in a watched source: the bank feed, a mail query, a page or a portal. Fetch what is new, file it, and tell each agent what moved for it. Ask nobody; send nothing.',
      'scripts/moved.sh', '2m', 'owner', at('10:08', 16), at('09:08'), 8.6, 35, 336, 301],
    ['home:books', 'bills', 'cron "0 8 * * 1"',
      "Go through the bills due in the next 7 days: each amount against the usual, autopay or not, what needs the owner's yes. Report to the owner.",
      null, null, 'owner', at('08:20', 16), at('08:00'), 1.05, 2, 2, 0],
    ['home:books', 'renewals', 'cron "0 9 1 * *"',
      'Audit the recurring charges: what rose, which trials convert this month, what nobody used. Propose what to cancel; cancel nothing.',
      null, null, 'owner', at('08:22', 16), iso(FIRST), monthly ? 0.38 : 0, monthly ? 1 : 0, monthly ? 1 : 0, 0],
    ['home:house', 'upkeep', 'cron "0 9 * * 6"',
      "This week's maintenance windows for the house and the car: what is due, what needs a quote, what the weather allows.",
      null, null, 'home:house', at('08:31', 16), at('09:00', 2), 0.34, 1, 1, 0],
    ['home:trip', 'fare-watch', 'every 6h',
      'A watched fare for the winter trip moved by more than 5%. Compare it with the budget, hold it if it is under $1,300, and ask the owner before booking.',
      'scripts/fare-moved.sh', null, 'home:trip', at('14:50', 5), at('08:50'), 2.9, 4, 20, 16],
    ['home:photos', 'nightly-sort', 'cron "30 2 * * *"',
      "Sort the day's new photos: wait for gpu:0, find duplicates, group faces, propose albums, release the lock, and report the count.",
      null, null, 'home:photos', at('11:40', 12), at('02:30'), 36.2, 7, 7, 0],
    ['home:notes', 'follow-up', 'cron "0 16 * * 1-5"',
      'Go through what was promised in calls and appointments (notes/promised.md) and ask who has each open item.',
      'test -s notes/promised.md', null, 'home:notes', at('13:31', 12), at('16:00', 3), 0.52, 4, 5, 1],
    ['trailmap:api', 'keep-going', 'idle 10m repeat',
      'Open items remain in notes/todo.md: go on with the next one.',
      "grep -q '^- \\[ \\]' notes/todo.md", null, 'trailmap:api', at('16:12', 3), at('08:09'), 9.32, 14, 97, 83],
    ['trailmap:tests', 'ci-watch', 'every 15m',
      'CI is red on main: find the failing job, rerun it once, bisect if it fails again, and tell whoever broke it.',
      'scripts/ci-red.sh', '2m', 'trailmap:tests', at('10:30', 9), at('09:00'), 6.12, 31, 672, 641,
      'main: job test-go failed (run 5131)'],
    ['trailmap:release', 'weekly-release', 'cron "0 1 * * 1"',
      'Cut the weekly release: changelog from merged PRs, tag, deploy to staging, run the smoke tests. Ask the owner before production.',
      null, null, 'owner', at('10:31', 9), at('01:00'), 1.12, 1, 1, 0],
    ['trailmap:elevation', 'train-done', 'fire-only once',
      'Training run exp-27 ended. Read runs/exp-27/metrics.json, compare with exp-26, write the result to notes/experiments.md, release gpu:0, and decide the next experiment.',
      null, null, 'trailmap:elevation', at('03:54'), null, 0, 0, 0, 0],
    ['trailmap:elevation', 'stall-watch', 'every 30m',
      'The loss of the running experiment has not moved for 30 minutes: look at the log, and stop the run if it diverged.',
      'scripts/loss-stalled.sh', null, 'trailmap:elevation', at('12:01', 7), at('21:31', 2), 0.74, 1, 336, 335],
    ['ops:dispatch', 'board', 'cron "0 18 * * *"',
      'Ask each agent what it is on and what blocks it; send the board to the owner.',
      null, null, 'owner', at('19:30', 13), at('18:00', 1), 2.64, 7, 7, 0],
    ['ops:uptime', 'machines', 'every 15m',
      'Something crossed a line on a machine: a disk past 85%, a service down, a backup that failed. Tell ops:dispatch, and the agent it concerns.',
      'scripts/over-line.sh', '1m', 'ops:uptime', at('19:20', 13), at('21:45', 2), 0.84, 5, 672, 667],
  ].map(([agent, name, trigger, text, check, limit, by, set, fired, usd, turns, due, skipped, passes]) => ({
    agent, name, trigger, text, check, check_timeout: limit, set_by: by,
    updated_at: set, last_fired_at: fired,
    // of the week's dollars, what the first step of each turn cost to load
    // the context: more for a wake that comes rarely, to a cold cache
    week: {
      usd, turns, due, skipped,
      reload_usd: Math.round(usd * ((/^cron/.test(trigger) ? 0.46 : /^idle/.test(trigger) ? 0.17 : 0.24) + (((name.length * 7 + turns) % 9) - 4) * 0.02) * 100) / 100,
    },
    passes: passes ?? null,
  }));

  const job = (name, description, host, model, variant, prompt, trigger, to, timeout, usd, by = null) => {
    const h = hosts.find((x) => x.id === host);
    return {
      name, description, host, machine: h.machine, directory: h.directory,
      model: model[0], model_name: model[1], variant, agent: null, prompt,
      trigger, to, timeout, run_usd: usd, created_by: by, delete_session: true,
    };
  };
  const jobs = [
    job('backup-check', "Checks last night's backups: documents, photos, code",
      HOME, HAIKU, null,
      "Verify last night's backups of the documents, the photo library and the code: checksums, then a test restore of the smallest. Report sizes, what is new, and anything that failed.",
      'cron "0 4 * * *"', 'home:chief', '10m', 0.5),
    job('nightly-audit', "Reads the day's merged changes for security and licence problems",
      CODE, SONNET, 'high',
      "Read today's merged changes (git log --since=yesterday). Look for security and licence problems. Report what you find, with file and line.",
      'cron "0 3 * * *"', 'trailmap:tests', '30m', 2),
    job('statement-check', "Reads the month's card statements for charges nobody recognizes",
      HOME, SONNET, 'medium',
      "Read last month's card statements against the ledger. List every charge that matches no bill, subscription or receipt, with the date and the merchant as printed. Change nothing.",
      'cron "0 9 2 * *"', 'home:books', '15m', 1),
    job('trailmap:api:pr-review', 'Reviews one pull request with fresh eyes',
      CODE, OPUS, 'high',
      'Review the pull request named in the text below as a careful stranger would: correctness first, then tests, then naming. One verdict line, then findings with file and line.',
      'fire-only', 'trailmap:api', '20m', 3, 'trailmap:api'),
    job('weekly-costs', 'What each agent spent last week, and on what',
      HOME, HAIKU, null,
      'Run `autocode costs --days 7`. Write a short summary: who spent what, which wakes cost the most, and one suggestion to spend less.',
      'cron "0 8 * * 1"', 'home:chief', '10m', 0.5),
    job('notes-digest', "The week's notes in one page",
      LAPTOP, SONNET, 'low',
      "Summarize this week's notes from calls and appointments in one page: what was decided, what was promised and by whom, what is still open.",
      'cron "0 18 * * 5"', 'home:notes', '15m', 1),
  ];
  // A job that was deleted since: what its runs were sent.
  const DELETED_JOBS = {
    'trip-fares': job('trip-fares', 'The fares of the winter trip, each morning',
      HOME, HAIKU, null,
      'Look up the fares for 3 seats on both Saturdays of the winter trip: direct and with one stop. Report each with the change since yesterday; hold nothing.',
      'cron "0 7 * * *"', 'home:trip', '10m', 0.25),
  };
  /*
   * The prompt a run is sent (1.4.0), as the server writes it: its job's
   * prompt, the text its starter added (quoted), and who it is and where
   * its result goes.
   */
  function runPrompt(j, run) {
    const who =
      run.by === 'owner' ? 'the owner'
        : run.by === 'schedule' ? 'its schedule'
          : run.by === 'ask' ? 'an ask' : `agent ${run.by}`;
    // a run an agent started reports to that agent, the others to the job's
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

  // [job, started, minutes it took, by, state, cost, result, reason,
  // session kept, the run's text]
  const runs = [
    ['weekly-costs', ms('08:00'), 2, 'schedule', 'succeeded', 0.11, COSTS, null, false, null],
    ['trailmap:api:pr-review', ms('06:20'), 6, 'trailmap:api', 'succeeded', 1.12, REVIEW, null, false, 'PR 418'],
    ['backup-check', ms('04:00'), 4, 'schedule', 'succeeded', 0.06, BACKUP, null, false, null],
    ['nightly-audit', ms('03:00'), 9, 'schedule', 'succeeded', 0.87, AUDIT, null, false, null],
    ['backup-check', ms('04:00', 1), 3, 'schedule', 'succeeded', 0.05,
      "All 3 of last night's backups verify. Nothing new in the code; 1,204 new photos.", null, false, null],
    ['nightly-audit', ms('03:00', 1), 30, 'schedule', 'failed', 1.64, null, 'time limit (30m)', true, null],
    ['nightly-audit', ms('03:00', 2), 8, 'schedule', 'succeeded', 0.79,
      'Nothing to report in 9 commits.', null, false, null],
    ['notes-digest', ms('18:00', 3), 3, 'schedule', 'succeeded', 0.38,
      '4 notes this week. Decided: the museum visit goes ahead; the accountant gets the papers by the 20th. Promised: the signed form to the school, an answer about the bus. Open: nobody has called the insurer about the windscreen.', null, false, null],
    ['trailmap:api:pr-review', ms('15:10', 3), 5, 'trailmap:api', 'succeeded', 0.94,
      'Approve. The reroute gesture is covered by tests on touch and mouse; one nit on editor/drag.ts:41 (a listener is added twice on hot reload).', null, false, 'PR 415'],
    ['trailmap:api:pr-review', ms('11:02', 4), 7, 'owner', 'succeeded', 1.31,
      'Request changes. The migration 0031_tiles.sql drops an index that routes/nearby.go relies on; with 2M rows the query went from 12 ms to 1.9 s here.', null, false, 'PR 409',
      [SONNET, 'medium']],
    // a job the owner deleted since (home:trip's wake fare-watch watches the
    // fares now): its runs are under Deleted jobs on the Jobs tab
    ['trip-fares', ms('07:00', 2), 3, 'schedule', 'succeeded', 0.04,
      'Direct: $1,438 for 3 seats (up 2%). One stop: $1,102. Nothing under $1,300: nothing held.', null, false, null],
    ['trip-fares', ms('07:00', 3), 11, 'schedule', 'failed', 0.21, null,
      'time limit (10m)', true, null],
    ['trip-fares', ms('07:00', 4), 2, 'owner', 'succeeded', 0.05,
      'Direct: $1,407 for 3 seats. One stop: $1,096, 5 hours longer each way.', null, false, 'Both Saturdays, and one stop too.'],
  ].map(([name, started, took, by, state, cost, result, reason, kept, text, was]) => {
    // what the run started with: its job's model and effort, or what the job
    // had then (`was`), when it was set again since or deleted
    const j = jobs.find((x) => x.name === name) ?? DELETED_JOBS[name];
    const [model, variant] = was ?? [[j.model, j.model_name], j.variant];
    const id = `${name}:${iso(started).slice(0, 16)}`;
    return {
      id, job: name, by, state,
      started: iso(started), ended: iso(started + took * MIN),
      model: model[0], model_name: model[1], variant,
      cost, result, reason, session_kept: kept, text,
      prompt: runPrompt(j, { id, job: name, by, text }),
    };
  });

  // The runs that no agent started: one row per job on the Costs tab (`since`:
  // for how many days the job has run).
  const jobCosts = [
    { agent: 'job:backup-check', job: 'backup-check', since: 16, today: 0.06, total: 0.83, week: week(0.05, 0.06, 0.05, 0.05, 0.06, 0.05, 0.06) },
    { agent: 'job:nightly-audit', job: 'nightly-audit', since: 20, today: 0.87, total: 19.44, week: week(0.8, 0.9, 0.8, 0.8, 0.79, 1.64, 0.87) },
    { agent: 'job:notes-digest', job: 'notes-digest', since: 30, today: 0, total: 1.52, week: week(0, 0, 0, 0.38, 0, 0, 0) },
    { agent: 'job:weekly-costs', job: 'weekly-costs', since: 30, today: 0.11, total: 0.43, week: week(0, 0, 0, 0, 0, 0, 0.11) },
  ];

  /*
   * Links to other Autocode servers: the one of the collaborator who keeps
   * the route planner's documentation, its site and its translations, and a
   * rented build farm whose agents turn map extracts into tiles. An agent
   * here writes to an agent there as SERVER/AGENT. Only messages cross a link.
   */
  const links = [
    {
      server: 'studio', url: 'http://studio:4848', state: 'ok',
      created_at: at('10:40', 5), contact_at: at('08:52'),
      error: null, error_at: null, retry_at: null, waiting: 0,
    },
    {
      server: 'farm', url: 'http://farm:4848', state: 'ok',
      created_at: at('14:10', 7), contact_at: at('04:58', 1),
      error: null, error_at: null, retry_at: null, waiting: 0,
    },
  ];

  /*
   * History, newest first: [when, kind, agent, data]. The page adds each
   * entry's host and session from its agent.
   */
  const history = [
    [at('09:10:50'), 'retry.sent', 'home:watch', { retry: 2, error: 'provider.overloaded' }],
    [at('09:10'), 'message.sent', 'home:chief', { id: 'm_e94b2f6a1c05d7830f2b', to: 'home:notes', subject: 'Open follow-ups' }],
    [at('09:09:50'), 'retry.sent', 'home:watch', { retry: 1, error: 'provider.overloaded' }],
    [at('09:09'), 'message.sent', 'home:chief', { id: 'm_4d81b6e2a09c7f35d2a6', to: 'home:watch', subject: 'This week' }],
    [at('09:08:50'), 'agent.error', 'home:watch', { type: 'provider.overloaded', message: 'the provider is overloaded; try again later' }],
    [at('09:08:50'), 'turn.ended', 'home:watch', { outcome: 'failed', steps: 3 }],
    [at('09:08:02'), 'turn.started', 'home:watch', { by: 'wake sources' }],
    [at('09:08:01'), 'injection.sent', 'home:watch', { wakes: ['sources'], messages: 0 }],
    [at('09:08'), 'wake.due', 'home:watch', { wake: 'sources', check: 'exit 0', output: 'mail: 2 new; bank feed: 1 new' }],
    [at('09:08'), 'message.sent', 'home:chief', { id: 'm_c2f09a7d5e1b4836f0c4', to: 'home:trip', subject: 'This week' }],
    [at('09:07'), 'message.sent', 'home:chief', { id: 'm_97a3e0c1b6d8f254a7e9', to: 'home:house', subject: 'This week' }],
    [at('09:06'), 'message.sent', 'home:chief', { id: 'm_1e6d8b4f0a2c9573e8b1', to: 'home:photos', subject: 'This week' }],
    [at('09:05'), 'message.sent', 'home:chief', { id: 'm_b5c7e20d9f1a6438c3d7', to: 'home:mail', subject: 'This week' }],
    [at('09:05'), 'message.sent', 'home:chief', { id: 'm_6f2a4c8e1d7b0953b4e2', to: 'home:books', subject: 'This week' }],
    [at('09:04'), 'message.sent', 'trailmap:tests', { id: 'm_d2e7a90c4f1b3658b7a1', to: 'trailmap:api', subject: 'main is red' }],
    [at('09:03'), 'ask.opened', 'home:trip', { kind: 'approval', id: 'ask_a47c0d3e9b1f4862a5d7', routed: 'owner', expires: '2h 57m' }],
    [at('09:01'), 'wake.skipped', 'trailmap:elevation', { wake: 'stall-watch', check: 'exit 1' }],
    [at('09:01'), 'lock.acquired', 'trailmap:tests', { lock: 'ci-runners', ttl: '1h', places: '2 of 3' }],
    [at('09:00:03'), 'turn.started', 'home:chief', { by: 'wake week-plan' }],
    [at('09:00:02'), 'turn.started', 'trailmap:tests', { by: 'wake ci-watch' }],
    [at('09:00:01'), 'wake.fired', 'home:chief', { wake: 'week-plan', by: 'schedule' }],
    [at('09:00'), 'wake.due', 'trailmap:tests', { wake: 'ci-watch', check: 'exit 0', output: 'main: job test-go failed (run 5131)' }],
    [at('08:57'), 'message.sent', 'home:chief', { id: 'm_e03b7d5a9c1f2648a5c0', to: 'home:trip', subject: 'Re: Winter trip: a fare to hold' }],
    [at('08:54'), 'lock.acquired', 'home:trip', { lock: 'browser', ttl: '4h' }],
    [at('08:53'), 'message.sent', 'home:trip', { id: 'm_2f51b9c7d0e64a83f17e', to: 'home:chief', subject: 'Winter trip: a fare to hold' }],
    [at('08:52'), 'message.received', 'trailmap:release', { id: 'm_4a1c7e92d05b3f68c7e1', from: 'studio/trailmap:docs', to: 'trailmap:release', size: messages.find((m) => m.id === 'm_4a1c7e92d05b3f68c7e1').size }],
    [at('08:50'), 'wake.due', 'home:trip', { wake: 'fare-watch', check: 'exit 0', output: 'direct fare: $1,284 for 3 (down 11%)' }],
    [at('08:50'), 'message.sent', 'home:chief', { id: 'm_77c0e1b5a8d34f92e61c', to: 'home:mail', subject: 'Re: answer to the dentist' }],
    [at('08:49'), 'ask.escalated', 'home:mail', { id: 'ask_b2a4097d6e1f4c58a3d0', by: 'home:chief', text: "mail in the owner's name is not mine to allow" }],
    [at('08:47'), 'ask.opened', 'home:mail', { kind: 'permission', id: 'ask_b2a4097d6e1f4c58a3d0', routed: 'agent:home:chief', action: 'mail_send' }],
    [at('08:45'), 'wake.skipped', 'trailmap:tests', { wake: 'ci-watch', check: 'exit 1' }],
    [at('08:40'), 'message.sent', 'home:watch', { id: 'm_8c05d3f7b1e94a62d7f0', to: 'home:mail', subject: 'Dentist: Thursday moved' }],
    [at('08:38'), 'wake.due', 'home:watch', { wake: 'sources', check: 'exit 0', output: 'mail: 2 new' }],
    [at('08:38'), 'ask.opened', 'trailmap:release', { kind: 'approval', id: 'ask_5f0c1e77a2b94d3180ce', routed: 'owner', expires: '4h' }],
    [at('08:31'), 'wake.skipped', 'trailmap:elevation', { wake: 'stall-watch', check: 'exit 1' }],
    [at('08:30'), 'wake.skipped', 'trailmap:tests', { wake: 'ci-watch', check: 'exit 1' }],
    [at('08:20'), 'ask.opened', 'home:house', { kind: 'question', id: 'ask_91d3e5c80f724ab6b1e2', routed: 'owner' }],
    [at('08:20'), 'lock.acquired', 'trailmap:api', { lock: 'ci-runners', ttl: '1h 30m', places: '1 of 3' }],
    [at('08:19'), 'message.sent', 'home:house', { id: 'm_2b7e91c4a0d35f68e1c3', to: 'home:books', subject: 'Re: Water bill twice the usual' }],
    [at('08:15'), 'wake.skipped', 'trailmap:tests', { wake: 'ci-watch', check: 'exit 1' }],
    [at('08:10'), 'message.sent', 'home:watch', { id: 'm_f1a6c8e03b7d4925a8b4', to: 'home:house', subject: 'The garage answered' }],
    [at('08:09'), 'wake.fired', 'trailmap:api', { wake: 'keep-going', by: 'schedule' }],
    [at('08:08'), 'wake.due', 'home:watch', { wake: 'sources', check: 'exit 0', output: 'portals: 1 changed; mail: 1 new' }],
    [at('08:07'), 'message.sent', 'home:books', { id: 'm_5d9b2e7a4c1f0836b9e5', to: 'home:house', subject: 'Water bill twice the usual' }],
    [at('08:06'), 'inbox.opened', 'home:books', { kind: 'report', title: 'Bills this week' }],
    [at('08:02'), 'run.finished', null, { run: RUN('weekly-costs', '08:00'), state: 'succeeded', usd: 0.11 }],
    [at('08:00:01'), 'wake.fired', 'home:books', { wake: 'bills', by: 'schedule' }],
    [at('08:00'), 'run.started', null, { job: 'weekly-costs', by: 'schedule' }],
    [at('07:50'), 'inbox.opened', 'trailmap:tests', { kind: 'message', title: 'Flaky test: quarantine or leave red?' }],
    [at('07:40'), 'message.sent', 'home:watch', { id: 'm_a3e7c05b9d2f4186c0a7', to: 'home:books', subject: 'Bank feed and bills' }],
    [at('07:38'), 'wake.due', 'home:watch', { wake: 'sources', check: 'exit 0', output: 'bank feed: 3 new; mail: 1 new' }],
    [at('07:36'), 'agent.paused', 'home:photos', { by: 'cap' }],
    [at('07:36'), 'cap.reached', 'home:photos', { spent: 8.02, cap: 8 }],
    [at('07:35'), 'lock.queued', 'home:photos', { lock: 'gpu:0', position: 1 }],
    [at('07:28'), 'cap.warned', 'home:photos', { spent: 7.24, cap: 8, share: '90%' }],
    [at('07:08'), 'wake.skipped', 'home:watch', { wake: 'sources', check: 'exit 1' }],
    [at('06:34'), 'inbox.opened', 'home:chief', { kind: 'report', title: 'Morning briefing' }],
    [at('06:30'), 'wake.fired', 'home:chief', { wake: 'morning-briefing', by: 'schedule' }],
    [at('06:26'), 'run.finished', 'trailmap:api', { run: RUN('trailmap:api:pr-review', '06:20'), state: 'succeeded', usd: 1.12 }],
    [at('06:20'), 'run.started', 'trailmap:api', { job: 'trailmap:api:pr-review', text: 'PR 418' }],
    [at('05:37'), 'session.compacted', 'trailmap:api', { before: 512800, after: 58300, compact_at: 500000 }],
    [at('05:36'), 'session.compact.noticed', 'trailmap:api', { context: 512800, compact_at: 500000 }],
    [at('04:04'), 'run.finished', null, { run: RUN('backup-check', '04:00'), state: 'succeeded', usd: 0.06 }],
    [at('04:00'), 'run.started', null, { job: 'backup-check', by: 'schedule' }],
    [at('03:56'), 'turn.ended', 'trailmap:elevation', { outcome: 'succeeded', steps: 41, usd: 2.18 }],
    [at('03:54'), 'wake.set', 'trailmap:elevation', { wake: 'train-done', trigger: 'fire-only once' }],
    [at('03:53'), 'lock.acquired', 'trailmap:elevation', { lock: 'gpu:0', ttl: '9h' }],
    [at('03:52'), 'lock.released', 'home:photos', { lock: 'gpu:0' }],
    [at('03:50'), 'ask.answered', 'trailmap:elevation', { kind: 'question', id: 'ask_c7a02f5e8d1b4963a0e4', by: 'auto', routed: 'auto_answer' }],
    [at('03:11'), 'lock.acquired', 'home:photos', { lock: 'gpu:0', ttl: '2h', waited: '40m' }],
    [at('03:11'), 'lock.released', 'trailmap:elevation', { lock: 'gpu:0' }],
    [at('03:09'), 'run.finished', null, { run: RUN('nightly-audit', '03:00'), state: 'succeeded', usd: 0.87 }],
    [at('03:05'), 'wake.fired', 'trailmap:elevation', { wake: 'train-done', by: 'trailmap:elevation', text: 'exit 0' }],
    [at('03:00'), 'run.started', null, { job: 'nightly-audit', by: 'schedule' }],
    [at('02:41'), 'ask.answered', 'home:photos', { kind: 'permission', id: 'ask_0e6b4d91c2a75f38d1b7', by: 'home:chief', answer: 'once' }],
    [at('02:40'), 'ask.opened', 'home:photos', { kind: 'permission', id: 'ask_0e6b4d91c2a75f38d1b7', routed: 'agent:home:chief', action: 'shell' }],
    [at('02:31'), 'lock.queued', 'home:photos', { lock: 'gpu:0', position: 1 }],
    [at('02:30'), 'wake.fired', 'home:photos', { wake: 'nightly-sort', by: 'schedule' }],
    [at('01:28'), 'message.forwarded', 'trailmap:release', { id: 'm_c3f8b1a6e4d05927b6f0', to: 'studio/trailmap:docs', server: 'studio' }],
    [at('01:28'), 'message.sent', 'trailmap:release', { id: 'm_c3f8b1a6e4d05927b6f0', to: 'studio/trailmap:docs', subject: 'v0.19.0 on staging' }],
    [at('01:24'), 'lock.acquired', 'trailmap:release', { lock: 'staging', ttl: '12h' }],
    [at('01:00'), 'wake.fired', 'trailmap:release', { wake: 'weekly-release', by: 'schedule' }],
    [at('23:41', 1), 'turn.resumed', 'trailmap:api', { cut_by: 'opencode restarted' }],
    [at('23:40', 1), 'opencode.restarted', null, { machine: 'workstation', sessions: 7 }],
    [at('18:00', 1), 'wake.fired', 'home:chief', { wake: 'weekly-review', by: 'schedule' }],
    [at('09:00', 2), 'wake.fired', 'home:house', { wake: 'upkeep', by: 'schedule' }],
    [at('18:04', 3), 'host.offline', 'home:notes', { machine: 'laptop' }],
    [at('10:40', 5), 'link.added', null, { server: 'studio', url: 'http://studio:4848' }],
    [at('14:10', 7), 'link.added', null, { server: 'farm', url: 'http://farm:4848' }],
  ].map(([when, kind, id, data], n) => {
    const a = agents.find((x) => x.id === id);
    return {
      id: 100000 - n, at: when, kind, agent: id,
      host: a ? a.host : null, session: a ? a.session : null, data,
    };
  });

  /*
   * Settings (1.3.0: every name has its group in front): the server's own,
   * and the agents', under their topics. What the owner set for the server
   * and for all agents, the rules, and the agents' own values. The built-in
   * defaults, the order and the texts are the product's own.
   * [kind, topic (an agent's setting) or null, default, help, values]
   */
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
        key, { kind, scope: key.startsWith('agent.') ? 'agent' : 'server', topic, default: def, help, values: values ?? null },
      ]),
    ),
    // what was set: a server's setting, or an agent's for all agents
    server: { 'agent.daily_usd': 10, 'agent.expire_after': '30d', 'server.host_expire_after': '7d' },
    // the first rule that matches an agent counts, whole
    rules: [
      { match: 'home:chief,home:books,home:trip', values: { 'agent.permission_mode': 'ask', 'agent.daily_usd': 6 } },
      { match: 'home:*', values: { 'agent.permission_mode': 'agent:home:chief', 'agent.daily_usd': 6 } },
      { match: 'trailmap:*', values: { 'agent.daily_usd': 20, 'agent.question_mode': 'auto_answer' } },
    ],
    agents: [
      { agent: 'home:chief', key: 'agent.daily_usd', value: 12 },
      { agent: 'home:photos', key: 'agent.daily_usd', value: 8 },
      { agent: 'trailmap:elevation', key: 'agent.daily_usd', value: 40 },
      { agent: 'trailmap:api', key: 'agent.job_mode', value: 'allow' },
    ],
  };

  /*
   * The models OpenCode lists in the agents' folders, with the efforts each
   * one offers: what Model... on the Agents tab may set.
   */
  const models = [
    [OPUS, ['low', 'medium', 'high', 'max']],
    [SONNET, ['low', 'medium', 'high']],
    [HAIKU, ['low', 'medium']],
  ].map(([[id, name], efforts]) => ({ id, name, efforts }));

  return {
    server: { id: 'home', version: '1.4.3-demo' },
    hosts, agents, gone, inbox, messages, locks, wakes, jobs, runs, jobCosts, runPrompt, links,
    history, settings, models,
  };
};
