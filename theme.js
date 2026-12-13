/*
 * The demo's story: one engineer's separate projects and a family assistant,
 * over 14 days. The projects: chirp, a recognizer of bird calls with
 * 6 microphones on small boards in the garden; solar, a balcony solar panel
 * and battery logger; wx, a weather station paused before the move; radio, a
 * packet-radio gateway that runs on the solar battery; and ops:dispatch, which
 * hands out the shared workstation. They share code and the machine. A
 * university ornithology lab's labeling server is linked. otto, the family
 * assistant, runs the day before the family moves abroad for a new job at that
 * lab, with a money desk (books, bills, taxes in two countries) and an FX desk
 * that moves the savings into EUR in tranches. Last night's research: what of
 * the hardware to ship, sell or buy again abroad. Every name, number and text
 * is made up.
 */
window.DEMO_THEME = (h) => {
  const { at, ms, RUN, dateIn } = h;
  const A = {
    dispatch: 'ops:dispatch',
    ship: 'research:shipping', proto: 'research:shipping:proto',
    mail: 'otto:mail', watch: 'otto:watch', chief: 'otto:chief', calendar: 'otto:chief:calendar',
    bank: 'otto:money:bank', pension: 'otto:money:pension', books: 'otto:money:books', bills: 'otto:money:bills',
    taxes: 'otto:money:taxes', rates: 'otto:money:rates', import: 'otto:money:import', receipts: 'otto:money:receipts',
    fx: 'otto:money:fx', fxWatch: 'otto:money:fx:watch', fxResearch: 'otto:money:fx:research',
    backtest: 'otto:money:fx:backtest', broker: 'otto:money:fx:broker',
    model: 'chirp:model', blog: 'chirp:blog', wx: 'wx:station', gateway: 'radio:gateway',
    logger: 'solar:logger', solarLead: 'solar:lead',
    sched: 'uni/labels:sched', helpDesk: 'uni/labels:help:desk', sightings: 'uni/maps:sightings',
    labelsOps: 'uni/labels:ops', audioLead: 'uni/ops:audio:lead',
  };
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const low = (s) => s[0].toLowerCase() + s.slice(1);
  const pad = (v) => String(v).padStart(2, '0');
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const TESTS = ['test_clip_window', 'test_owl_weights', 'test_export_size', 'test_board_upload', 'test_label_merge'];
  // "1 mail", "3 mails"; "1 needs", "3 need"
  const count = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  // A clock time a little before the message's own (more() gives hour and minute).
  const ago = (x) => {
    const t = Math.max(0, x.hour * 60 + x.minute - x.n(4, 55));
    return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
  };
  // The training runs go up by one every two days; run 44 is model 0.9.
  const run = (x) => 44 - Math.floor(x.back / 2);
  const score = (x) => (91.2 - 0.2 * x.back).toFixed(1);
  // The flight to Vallmora is on a Saturday about 12 weeks away.
  const MOVE = dateIn(82);
  const toFlight = (x) => 82 + x.back;
  // The FX desk: $64,000 of savings into EUR in 8 tranches of $8,000, each
  // a limit order the owner approves. Tranche 1 filled last Monday, tranche 2
  // on Thursday; today is tranche 3. The rate is USD per EUR.
  const rate = (x) => (1.0846 + 0.0009 * x.back + x.n(-6, 6) / 10000).toFixed(4);
  const done = (x) => (x.back > 7 ? 0 : x.back > 4 ? 1 : 2);
  const usd = (v) => `$${v.toLocaleString('en-US')}`;
  const leftUsd = (x) => usd(64000 - 8000 * done(x));
  // What an agent of each group may need from the others.
  const NEEDS = {
    otto: ['the scanner after 18:00', 'the browser for 10 minutes', 'a signature from Sam'],
    chirp: ['the workstation for an hour', 'a garden board for a night', "the lab's latest export"],
    solar: ['the workstation for an hour', 'a clear afternoon on the balcony', 'the second battery sensor'],
    radio: ['an hour of the balcony battery', 'the antenna cable from the shed'],
  };
  // Who writes to the money desk's helpers.
  const SENDER = {
    pension: 'the pension fund', fx: 'the broker', books: 'the accountant', bills: 'the electricity company', backtest: 'the broker',
    broker: 'the broker', taxes: 'the tax office', bank: 'the bank in Vallmora', receipts: 'a shop', import: 'the bank', rates: 'a transfer service',
  };

  const describe = {
    [A.dispatch]: 'Hands out the work',
    [A.ship]: 'Ship, sell or rebuy',
    [A.proto]: 'Builds the move inventory',
    [A.mail]: 'Mail and drafts',
    [A.watch]: 'Watches mail and portals',
    [A.chief]: 'Chief of staff',
    [A.calendar]: 'Family calendar',
    [A.bank]: 'Opened the account abroad',
    [A.pension]: 'Retirement account after moving',
    [A.books]: 'Keeps the books',
    [A.bills]: 'Pays and tracks bills',
    [A.taxes]: 'Taxes in two countries',
    [A.rates]: 'Compared transfer fees',
    [A.import]: 'Imported bank statements',
    [A.receipts]: 'Scanned the receipts',
    [A.fx]: 'Moves savings into EUR',
    [A.fxWatch]: 'Watches the rate',
    [A.fxResearch]: 'Rates, fees, banks, taxes',
    [A.backtest]: 'Tested tranche plans',
    [A.broker]: 'Opened the broker account',
    [A.model]: 'Trains the call recognizer',
    [A.blog]: 'Writes the chirp blog',
    [A.wx]: 'Weather station, paused',
    [A.gateway]: 'Packet-radio gateway',
    [A.logger]: 'Balcony solar logger',
    [A.solarLead]: 'Leads the solar project',
  };

  // What each agent is on, for the templates.
  const DOING = {
    [A.dispatch]: ['the night slots on the workstation', 'the uploads to the lab', 'the board for the week'],
    [A.ship]: ['what to ship, sell or buy again', 'the hardware in euros'],
    [A.proto]: ['the inventory for the movers', 'storage at the lab'],
    [A.mail]: ['the papers for the accountant', 'the drafts in drafts/', "the school's forms"],
    [A.watch]: ['the mail and the bank feed', "the broker's statements", 'the school portals'],
    [A.chief]: ['the week plan', "tomorrow's briefing", 'the move plan'],
    [A.calendar]: ['the family calendar', "Thursday's call with the lab", 'the move dates'],
    [A.bank]: ['the account in Vallmora', 'the cards for the new account'],
    [A.pension]: ['the retirement account after the move', 'the pension papers'],
    [A.books]: ["last month's books", 'the move costs', 'the categories'],
    [A.bills]: ["the week's bills", 'the last bills at Alder Road', 'the autopays'],
    [A.taxes]: ["this year's estimated tax", 'the returns in two countries', 'the papers for the accountant'],
    [A.rates]: ['the transfer fees', 'six providers compared'],
    [A.import]: ['the bank statements', 'the card exports'],
    [A.receipts]: ['the receipts', 'the scans'],
    [A.fx]: ['tranche 3 of 8', 'the tranche plan', 'the euro account'],
    [A.fxWatch]: ['the USD to EUR rate', "the week's note"],
    [A.fxResearch]: ['the rates and fees', "the new country's banks", 'the taxes on the move'],
    [A.backtest]: ['tranche plans on five years of rates', 'the limit levels'],
    [A.broker]: ['the multi-currency account', 'the broker connection'],
    [A.model]: ['model 0.9', 'the owl class', 'the evaluation set'],
    [A.blog]: ['the post on model 0.9', 'the series on the garden boards', 'the comments'],
    [A.wx]: ['the wind data', "the station's last readings"],
    [A.gateway]: ['the packet-radio gateway', 'the permit abroad', 'the gateway on the solar battery'],
    [A.logger]: ['the balcony battery log', 'the battery library in code/power/', 'the sun forecast'],
    [A.solarLead]: ['the solar plan', 'the hardware for the move', 'the balcony panels'],
    [A.helpDesk]: ["the volunteers' questions", "the lab's staff questions"],
    [A.sched]: ["the lab's calendar", 'the labeling runs'],
    [A.labelsOps]: ['the uploads', 'the queues'],
    [A.audioLead]: ['the audio formats', 'the sound archive'],
    [A.sightings]: ['the sightings map'],
  };

  // ------------------------------------------------- the Monday's own texts
  const BRIEF =
    '**Today**\n' +
    "- Two things wait for your yes this morning: tranche 3 of the savings (until 12:00) and today's update window for the garden boards (until 12:30).\n" +
    `- Money: tranche 3 is $8,000 into EUR at a limit of 1.0820; 2 of 8 tranches are done, $48,000 is still in USD.\n` +
    "- Ada's school play at 18:00. Sam picks up Ben.\n\n" +
    '**Tomorrow**\n' +
    `- 09:00: if the papers for the accountant went out, ${A.mail} asks her whether she has all 14 statements.\n` +
    "- The cat's rabies booster at 16:30, at the vet on Mill Lane.\n\n" +
    '**Waiting since Friday**\n' +
    `- ${A.taxes} asks how to pay the last estimated tax of the year.\n` +
    `- ${A.mail} has the papers for the accountant ready; they wait for your send.\n\n` +
    '**Last night**\n' +
    `- The movers want the inventory by Wednesday, so ${A.solarLead} asked ${A.ship} what of your hardware to ship, sell or buy again in Vallmora: ship the panels, the battery, the garden boards and the radio gateway; sell the 120 V inverter; buy €255 of parts there. The report came at 05:00.\n` +
    `- 82 days to the flight (${MOVE}).`;
  const WATCHED =
    'Since 08:00 yesterday:\n\n' +
    '- Mail: 17 new; 2 need an answer (drafts in drafts/), the rest are filed.\n' +
    '- Bank: 6 transactions, all known. Tranche 2 reached the euro account on Friday: €7,361.06; the fee was $19.20.\n' +
    '- Bills: the electricity bill came, $142.30, due in 9 days, on autopay.\n' +
    '- The movers: the inventory form is due Wednesday.\n' +
    "- School portal: Ada's play is at 18:00 today, doors at 17:45.";
  const FX_PLAN =
    'Today is tranche 3 of 8: $8,000 of the savings into EUR.\n\n' +
    '- The rate at 05:30: 1.0846 USD per EUR (the 20-day average: 1.0881).\n' +
    '- The plan: a limit order to buy EUR at 1.0820 or better, good until 17:00. At the limit, $8,000 buys €7,393.72.\n' +
    '- Done so far: 2 tranches, €14,692.44 for $16,000; $48,000 is still in USD.\n\n' +
    'The approval is in your Inbox until 12:00, full or half size. Nothing goes to the broker without your yes; if the order does not fill by 17:00, it expires and nothing else happens.';
  const INVENTORY =
    'The inventory for the movers, with a cost for each item:\n\n' +
    "- Ship: the 2 balcony panels, the 1 kWh battery, chirp's 6 garden boards and the radio gateway. They fit in the container at no extra cost.\n" +
    '- Sell here: the 120 V balcony inverter, about $140. Vallmora has 230 V and other plugs.\n' +
    '- Buy there: a 230 V inverter, €189; 6 radio modules for the 868 MHz band through the lab, €54; 2 plug adapters, €12.\n' +
    '- In all: €255 to buy there ($276.57 at 1.0846), less the $140 for the inverter sold here.\n' +
    "- The gateway needs a permit to transmit there; it is in the works with radio:gateway.\n" +
    "- At 05:00 I asked the lab's help desk whether it can store the boards and the gateway for 2 weeks, and has a spot in its garden for 3 boards.\n\n" +
    'The list, item by item, is in research/shipping/inventory.csv; it goes to the movers once you agree.';
  const PERMIT =
    'To transmit in Vallmora, the gateway needs a guest permit there.\n\n' +
    '- What it takes: a form, a copy of your license and a fee of €20; the radio office answers within 4 weeks.\n' +
    '- Until then the gateway can listen there, but not send.\n' +
    '- Its frequency changes from 144.39 to 144.80 MHz; a setting, no new hardware.\n\n' +
    'The form is filled in: radio/permit-form.pdf. It needs your signature.';
  const MODEL_NIGHT =
    'Board 3 ran 0.9 beside 0.8 for a third night: 0.9 heard everything 0.8 did, plus 14 owl calls between 01:00 and 04:00 ' +
    'that 0.8 missed. No restart, and no false alarm from the wind (gusts up to 40 km/h).';
  const MODEL_READY =
    'Model 0.9 is ready for the boards: 91.2% on the evaluation set (0.8: 88.3%) and 3 good nights on board 3. The update is built and signed: ' +
    'firmware 2.3.1 with 0.9. In the morning I ask you how to put it on the other boards.';
  const EVAL =
    'Checkpoint 0.9 (run 44): 91.2% of the 1,200 calls right (0.8 on the boards: 88.3%). Warblers 93%, finches 94%, owls 84%, ' +
    'thrushes 90%. Worst confusions: chiffchaff and willow warbler (11), song thrush and blackbird (8), tawny and little owl (6).';
  const REVIEW =
    'Approve with one change. train/weights.py:52 applies the owl weight after the class counts are normalized, so the weight is ' +
    'really 3 times, not the 2 times the config says. The evaluation is not touched by it. Add a test that reads the weight from the config.';
  const BACKUP =
    "All 3 backups verify: recordings (182 GB, 2,140 new clips), labels and models (14.6 GB), the family's papers (3.1 GB, 22 new " +
    'scans: statements and receipts). A test restore of the papers took 38 s.';
  const lastWeek = (a) => a.days.slice(-8, -1).reduce((s, v) => s + v, 0);
  const spent = h.data.agents.map((a) => [a.id, lastWeek(a)]).sort((x, y) => y[1] - x[1]);
  const total = spent.reduce((s, [, v]) => s + v, 0);
  const money = (v) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const COSTS =
    `Last week: ${money(total)} across ${spent.filter(([, v]) => v > 0).length} agents. ${spent[0][0]} spent the most ` +
    `(${money(spent[0][1])}), then ${spent[1][0]} (${money(spent[1][1])}). ${A.fxResearch} read 41 sources on banks, fees and taxes. ` +
    `Suggestion: ${A.proto} is idle since 05:33; unregister it once the owner has read its report.`;

  // --------------------------------------------------- what they write
  const TODAY = [
    "Ada's swimming at 17:00; Sam takes her.",
    "Ben's dentist at 15:30.",
    'The bins go out tonight.',
    'A video call with the movers at 19:00.',
    'Nothing needs you before noon.',
    'The movers call between 10:00 and 12:00.',
  ];
  const SLIP = [
    'October\'s receipts: 6 are still missing for the books.',
    "The car's last service record is missing for the buyer.",
    'The garage door still sticks; the landlord has not answered.',
  ];
  const moveNote = (x) =>
    x.pick(
      x.back >= 11
        ? ["The movers' 3 quotes are in.", 'The account in Vallmora is open; the cards come next week.', "The cat's vet visit is booked."]
        : x.back >= 6
          ? ['The car has 3 serious buyers; the best offer is $9,400.', 'The movers confirmed the pick-up date.', 'The multi-currency account at the broker is open.']
          : [`The tranches: ${done(x)} of 8 done.`, 'The movers want the inventory by Wednesday.', 'The school in Vallmora sent its forms.'],
    );
  const later = (x) => {
    if (x.back >= 13)
      return x.pick([
        ['Otto is set up', 'Otto is set up: the mail, the bank and the portals are watched, the calendar is shared with Sam, and a briefing comes at 08:00 each day.', 'Good.'],
        ['The move: the list', 'The move has 23 things to do before the flight; each has a helper or a date. The list is in move/plan.md.', 'Good. The money first.'],
        ['Helpers for the money', 'Helpers are set up for the money: the books, the bills, the taxes, and the account in Vallmora.', 'Thanks.'],
      ]);
    if (x.weekday === 'Sunday' && x.hour >= 17)
      return ['The week ahead', `Next week: ${x.n(5, 9)} things for the move, ${x.n(2, 5)} for the money, ${x.n(2, 4)} for the family. Each agent has its part; the list is in notes/week.md.`, 'Thanks.'];
    return ['A note from the desk', `${x.pick(['The movers moved the pick-up by a day', 'The school confirmed the transfer date', 'The bank in Vallmora sent the card PINs by post'])}; the calendar has it. Nothing for you to do.`, 'Thanks.'];
  };

  const TALK = {
    // ------------------------------------------------ otto and the owner
    briefing: [
      (x) => (x.hour < 11
        ? ['Morning briefing', `**Today**\n- ${x.pick(TODAY)}\n- ${count(x.n(1, 3), 'thing waits', 'things wait')} for you in the Inbox.\n\n**Money**\n- Tranches: ${done(x)} of 8 done, ${leftUsd(x)} still in USD.\n\n**The move**\n- ${toFlight(x)} days to the flight.\n- ${moveNote(x)}`, 'Thanks.']
        : later(x)),
      (x) => (x.hour < 11
        ? ['Morning briefing', `Today: ${x.n(2, 5)} things due, ${x.pick(['nothing', '1 thing', '2 things'])} slipping. ${x.pick(TODAY)} The move: ${low(moveNote(x))} The details are in notes/briefing.md.`, 'Thanks.']
        : later(x)),
      (x) => (x.hour < 11
        ? ['Morning briefing', `**Due today**\n- ${x.pick(TODAY)}\n\n**Slipping**\n- ${x.pick(SLIP)}\n\n**The move**\n- ${moveNote(x)}`, 'Thanks.']
        : later(x)),
    ],
    'watch-owner': [
      (x) => [x.hour < 11 ? 'What moved overnight' : 'What moved this morning', `- Mail: ${x.n(8, 30)} new, ${count(x.n(1, 4), 'needs', 'need')} an answer (drafts in drafts/).\n- Bank: ${x.n(2, 9)} transactions, all known.\n- Broker: ${x.pick(['no fills', 'a statement came', 'nothing new'])}.`, 'Thanks.'],
      (x) => [x.hour < 11 ? 'What moved overnight' : 'What moved this morning', `- School portal: ${x.pick(['the lunch menu', 'a form to sign', 'a change of teacher'])}.\n- The movers: ${x.pick(['nothing new', 'the inventory form', 'a new pick-up window'])}.\n- Mail: ${x.n(5, 20)} new, none urgent.`, 'Thanks.'],
      (x) => [x.hour < 11 ? 'A quiet night' : 'A quiet morning', `Quiet: ${x.n(3, 12)} mails, none for you; the bank feed and the portals have nothing new.`, 'Thanks.'],
    ],
    'chief-calendar': [
      (x) => ['Into the calendar', `Into the calendar, please: ${x.pick(["Thursday's call with the lab at 09:00", 'the movers on the pick-up day', "Ada's school play on Monday at 18:00", 'the vet for the cat', 'the accountant on Thursday at 18:00'])}.`, 'In, with a reminder the day before.'],
      () => ['Sam too', "Share the move dates with Sam's calendar.", 'Shared.'],
    ],
    'calendar-chief': [
      (x) => ['This week', `This week: ${x.n(6, 14)} entries; ${count(x.n(1, 3), 'needs', 'need')} a yes from the owner.`, 'It goes in the briefing.'],
      (x) => ['A clash', `${x.pick(['The video call with the movers', 'The accountant', 'The vet'])} and ${x.pick(["Ada's swimming", 'the call with the lab', "Ben's dentist"])} overlap on ${x.pick(DAYS)}. Which one moves?`, 'Move the first one.'],
      (x) => ['The move dates', `${toFlight(x)} days to the flight. The pick-up is 13 days before it; the car goes 3 weeks before.`, 'Thanks.'],
    ],
    'mail-chief': [
      (x) => ['Drafts', `${x.n(2, 6)} drafts wait in drafts/; ${x.pick(['one needs', 'two need'])} the owner's send.`, 'They go in the briefing.'],
      () => ['The accountant', 'The accountant answered: she can do the returns in both countries, and wants the statements before the end of the month.', 'Draft the mail with the papers, and ask the owner for the send.'],
      () => ['The school', 'The school in Vallmora answered: Ada and Ben can start on the Monday after the flight.', 'Thanks: it goes in the briefing.'],
    ],
    'chief-mail': [
      (x) => ['Today', `Today: ${x.doing}. Nothing goes out in the owner's name without a yes.`, 'Understood.'],
      () => ['The accountant', "Draft the mail to the accountant with the year's statements: both returns, for the year of the move.", 'Drafted: drafts/accountant-papers.md.'],
    ],
    'watch-mail': [
      (x) => ['A reply came', `A reply from ${x.pick(['the landlord', 'the school in Vallmora', 'the movers', 'the accountant', "Ada's swimming club"])} came at ${ago(x)}; it is in mail/inbox/.`, 'Read: I draft an answer.'],
      (x) => ['New mail', `${x.n(4, 14)} new mails since the last round: ${count(x.n(1, 3), 'needs', 'need')} an answer, the rest are filed.`, 'Drafts are in drafts/.'],
      (x) => ['Newsletters', `${x.n(3, 8)} newsletters nobody opened in 3 months. Unsubscribe before the move?`, 'Not without the owner: I ask on Sunday.'],
    ],
    'mail-watch': [
      (x) => ['Watch for a reply', `Watch for a reply from ${x.pick(['the landlord', 'the movers', 'the accountant', 'the school'])} this week.`, 'Added.'],
      () => ['A new sender', 'Watch for mail from the school in Vallmora too: its forms come from a new address.', 'Added.'],
    ],
    'watch-chief': [
      (x) => ['What moved', `Since the last round: ${x.n(3, 14)} mails, ${count(x.n(1, 6), 'bank transaction', 'bank transactions')}, ${x.pick(['nothing from the broker', 'a new post in the school portal', 'a reply from the movers'])}.`, 'Thanks.'],
      (x) => ['A bill', `The ${x.pick(['electricity', 'internet', 'water'])} bill came: $${x.usd(40, 220)}, due in ${x.n(5, 12)} days.`, 'Pass it to the bills.'],
    ],
    'chief-watch': [
      (x) => ['Watch this too', `Watch ${x.pick(["the broker's fee page", "the movers' tracking page", 'the school portal in Vallmora', "the lab's staff portal"])} as well.`, 'Added.'],
      () => ['Quieter', 'Tell me only what needs the owner or an agent; file the rest.', 'Understood.'],
    ],
    // ------------------------------------------------- the other projects
    'radio-owner': [
      (x) => ['The gateway', `Since yesterday: ${x.int(900, 1600)} packets relayed, the battery at ${x.n(55, 80)}% at dawn, no restart.`, 'Thanks.'],
      (x) => ['On the battery', `The gateway draws 2.1 W; the solar battery holds it ${x.n(2, 3)} days without sun.`, 'Good.'],
    ],
    'solar-owner': [
      (x) => ['The balcony this week', `The panels made ${(x.n(80, 140) / 10).toFixed(1)} kWh this week; the battery covered the evenings on ${x.n(4, 7)} of 7 days.`, 'Thanks.'],
    ],
    'model-solar': [
      () => ['The battery library', "The garden boards use your battery library: board 4 shows 41% at 3.2 V, which looks low. Is the curve right for their cells?", 'Right for ours, not theirs: their cells need the second curve. Fixed in code/power/ for both.'],
      (x) => ['Sun for an update', `When is there sun enough to fill the garden boards' batteries ${x.pick(['tomorrow', 'on Thursday', 'this weekend'])}?`, 'Clear from 10:00 to 15:00; full by noon.'],
      () => ['A shared change', 'I changed the update tool in code/ota/: chunks of 4 KB, not 1 KB. Does the logger still update?', 'Yes: tested on the logger, 38 seconds.'],
    ],
    'solar-model': [
      (x) => ['Sun today', `The balcony panels made ${(x.n(8, 30) / 10).toFixed(1)} kWh today; the garden boards' panels should be full by ${x.pick(['11:00', 'noon', '13:00'])}.`, 'Thanks.'],
      () => ['Library change', 'The battery library has a second curve now, for the cells in your boards: code/power/curves.py.', 'Thanks: the boards use it from 2.3.1.'],
    ],
    'model-wx': [
      () => ['Wind data', "Can you send the wind speed for last night, 01:00 to 05:00, in 10-minute steps? Some of the model's false alarms may be gusts.", 'Sent: wx/wind/last-night.csv.'],
      (x) => ['Gusts', `Which nights this ${x.pick(['week', 'month'])} had gusts over 40 km/h? Clips from those nights stay out of the training set.`, '4 nights; the list is in wx/gusts.md.'],
    ],
    // ------------------------------------------------------ the money desk
    'chief-money': [
      (x) => ['This week', `This week: ${x.doing} first. Ask me before anything is paid.`, 'Understood.'],
      (x) => ['For the briefing', `One line for tomorrow's briefing by 06:00 on ${x.doing}, please.`, `${cap(x.doing)}: on track.`],
      (x) => ['Before the move', `${toFlight(x)} days to the flight. Anything about ${x.doing} that must happen before it?`, x.pick(['One thing; it is in the notes.', 'Nothing before the last month.'])],
    ],
    'money-chief': [
      (x) => ['Done', `${cap(x.mine)}: done. The details are in money/${x.fromLeaf}/.`, 'Thanks.'],
      (x) => ['For the owner', `For ${x.mine} I need a yes from the owner; the details are in money/${x.fromLeaf}/ask.md.`, 'It goes in the briefing.'],
      (x) => ['Status', `On: ${x.mine}. About ${x.n(6, 9)}0% done; nothing blocks me.`, 'Thanks.'],
    ],
    'watch-money': [
      (x) => ['Bank feed', `${x.n(2, 9)} new transactions since yesterday; ${count(x.n(1, 3), 'is', 'are')} for ${x.doing}.`, 'Filed.'],
      (x) => ['A bill came', `The ${x.pick(['electricity', 'internet', 'water', 'phone'])} bill came: $${x.usd(40, 220)}, due in ${x.n(5, 12)} days.`, 'Filed: it is on autopay.'],
      (x) => ['A statement', `${x.pick(["The card's", "The bank's", "The broker's"])} statement came at ${ago(x)}; it is in mail/money/.`, 'Filed.'],
    ],
    'calendar-money': [
      (x) => ['A date for you', `For ${x.doing}: ${x.pick([`the flight is on ${MOVE}`, 'the movers pick up 13 days before the flight', 'the accountant sees the owner on Thursday at 18:00'])}.`, 'Noted.'],
      (x) => ['In the calendar', `In the calendar: ${x.doing}, with a reminder the day before.`, 'Thanks.'],
    ],
    'mail-money': [
      (x) => ['A mail for you', `A mail from ${SENDER[x.toLeaf] ?? 'the bank'} about ${x.doing}; a draft answer is in drafts/.`, 'Thanks: I take it from here.'],
      (x) => ['A draft', `The draft about ${x.doing} waits for the owner's send.`, 'Noted.'],
    ],
    'money-mail': [
      (x) => ['A letter to send', `A letter about ${x.mine} is drafted in drafts/; it waits for the owner's send.`, 'Noted: it goes in the next round.'],
      (x) => ['A reply to watch', `Watch for a reply from ${SENDER[x.fromLeaf] ?? 'the bank'} about ${x.mine}.`, 'Added.'],
    ],
    'money-team': [
      (x) => ['Handing over', `${cap(x.mine)}: my part is in money/${x.fromLeaf}/. Over to you.`, 'Got it.'],
      (x) => ['A question', `For ${x.mine}: do you have ${x.pick(['the statements for last month', 'the receipt for the movers', 'the account number abroad'])}?`, 'In money/shared/.'],
    ],
    'research-fx': [
      (x) => ['Rates this week', `USD to EUR this week: ${rate(x)} at the close, the 20-day average about ${(1.0881 + 0.0006 * x.back).toFixed(4)}. Nothing unusual in the broker's spread.`, 'Thanks: it goes in the plan.'],
      (x) => ['Fees', `The broker charges 0.24% on a conversion: $19.20 on $8,000. A bank wire abroad would cost about $${x.n(140, 180)}, the rate included.`, 'Noted: the broker it is.'],
      (x) => ['A note on taxes', `${x.pick(['Moving your own savings is not income in either country', "The new country's tax office does not tax a currency gain under €600 a year", 'The euro account abroad must be reported here once it holds more than $10,000'])}. The source is in money/fx/research/taxes.md.`, `Noted for ${A.taxes}.`],
      (x) => ['Banks there', `${x.pick(['Two banks in Vallmora open an account before the move; one charges €4 a month', 'The account abroad pays no interest under €25,000', 'A card from the account abroad arrives within 10 days'])}.`, 'Thanks.'],
      (x) => ['The plan holds', `Plan check: ${8 - done(x)} tranches left, ${leftUsd(x)} still in USD. The plan's cap holds: no tranche at worse than 1.0950.`, 'Good.'],
    ],
    'fx-research': [
      () => ['For the plan', 'Before the 05:30 run: the rate, the spread, and anything that moves them this week.', 'In money/fx/research/today.md by 05:15.'],
      () => ['Fees again', 'Is the broker still the cheapest way for $8,000, fee and rate together?', 'Yes: by about $30 against the next one.'],
      () => ['The first month', 'How much should stay in euros for the first month there, before the first salary?', '€6,000: rent, deposit and a month of living. The sources are in money/fx/research/first-month.md.'],
    ],
    'chief-fx': [
      (x) => ['Today', `Today: ${x.doing}. Anything that needs the owner goes in tomorrow's briefing.`, `${cap(x.doing)}: on track.`],
      () => ['One line', "One line on the tranches for the owner's briefing, by 06:00.", 'Sent.'],
      (x) => ['A question from the owner', `The owner asks: ${x.pick(['what happens if a limit order never fills?', 'how much is left in dollars?', 'is the euro account covered by a deposit guarantee?', 'can Sam see the euro account too?'])}`, "The answer goes in tomorrow's briefing."],
      (x) => ['Quiet hours', `The owner is ${x.pick(['at work from 09:00 to 17:00', "at the movers' warehouse on Saturday", "at Ada's play tonight"])}. Hold anything about the tranches that is not urgent until after.`, 'Noted.'],
    ],
    'fx-chief': [
      (x) => ['Desk status', `Tranches: ${done(x)} of 8 done, ${leftUsd(x)} still in USD. Nothing goes to the broker without a yes.`, 'Thanks: it goes in the briefing.'],
      (x) => ['For the owner', `One thing for the owner: ${x.pick(['each tranche needs a yes before 12:00 on its day', 'the euro account needs Sam as a second card holder', 'the broker wants a new ID check this month'])}.`, 'It goes in the briefing.'],
      (x) => (done(x)
        ? ['Fees so far', `The conversions have cost ${money(19.2 * done(x))} in fees so far: 0.24% of what moved.`, 'Within the plan; thanks.']
        : ['The first tranche', "No conversion yet: the first tranche is planned for Monday, $8,000 at a limit, with the owner's yes first.", 'Good.']),
    ],
    'fxwatch-fx': [
      (x) => ['The rate at 05:30', `USD to EUR at 05:30: ${rate(x)}, ${x.pick(['down', 'up'])} ${x.n(1, 4) / 10}% since yesterday. No open order is near its limit.`, 'Thanks.'],
      (x) => ['Near the limit', `The rate touched ${rate(x)} at ${ago(x)}, ${x.n(2, 9)} points from the open limit.`, 'Noted: the order stays as it is.'],
      (x) => ["The week's note", `This week: the rate closed at ${rate(x)}. ${count(done(x), 'tranche', 'tranches')} done; ${leftUsd(x)} left to convert.`, 'Thanks: in the plan.'],
    ],
    'fx-fxwatch': [
      () => ['The limit', 'Tell me at once if the rate crosses the limit of an open order.', 'Watching.'],
      () => ['Quieter', 'Tell me only moves over 0.3%, or a crossed limit.', 'Changed.'],
      () => ['Sundays', "Add Sunday's weekly note: the high, the low, and what is left to convert.", 'Added.'],
    ],
    'fxwatch-research': [
      (x) => ['Why it moved', `The rate moved ${x.n(3, 8) / 10}% at ${ago(x)}. Anything in the news that explains it?`, x.pick(['A rate decision there; nothing for the plan.', 'A holiday here; thin trading.'])],
      () => ['The spread', "The broker's spread was wider than usual at 05:30. Is that normal on a Monday?", 'Yes: it narrows after 08:00.'],
    ],
    'research-fxwatch': [
      () => ['A better hour', "Watch the rate around 08:00 too: the broker's spread is narrowest then.", 'Added.'],
      (x) => ['A level to flag', `Flag ${(1.0800 + x.n(0, 30) / 10000).toFixed(4)} if the rate gets there: the desk wants to know.`, 'Flag set.'],
    ],
    'backtest-fx': [
      (x) => ['Backtest', `On five years of rates, 8 weekly tranches beat a single conversion on ${x.n(55, 64)}% of the start dates; the worst case was ${x.n(1, 2)}.${x.n(1, 9)}% worse.`, 'Good: weekly it is.'],
      () => ['Limits', 'A limit 0.2% better than the morning rate filled within the day on 71% of the days; 0.4% better, on 38%.', 'We take about 0.2%.'],
      (x) => ['The worst week', `The worst week in five years moved ${x.n(3, 4)}.${x.n(1, 9)}%; with 8 tranches, such a week touches one of them.`, 'Noted.'],
    ],
    'fx-backtest': [
      () => ['Test this', 'Test 8 weekly tranches against a single conversion and against 4 every two weeks, on five years of rates.', 'Started.'],
      () => ['The limit', 'Add a limit order 0.2% better than the morning rate, good until 17:00: how often does it fill?', 'Added to the test.'],
    ],
    'broker-fx': [
      () => ['The account', "The multi-currency account at the broker is open: USD and EUR, in the owner's name, read access for the desk.", 'Good.'],
      () => ['Orders', 'The broker takes limit orders good until 17:00 the same day, and none larger than the cash in the account.', 'Good: that is the plan.'],
      () => ['ID check', 'The broker wants a copy of the passport and a utility bill; both are ready in money/fx/broker/.', 'Thanks: the owner sends them.'],
    ],
    'fx-broker': [
      () => ['Orders need a yes', "Set the connection so that no order goes out without the owner's confirmation.", "Done: every order needs a code from the owner's phone."],
      () => ['Test it', 'Read the balance and the last 10 rates through the connection.', 'Done: $64,000.00 and €0.00.'],
    ],
    'watch-fx': [
      (x) => ['Bank feed', `The bank feed shows ${x.pick(['the last tranche in the euro account', "the broker's monthly statement", 'a transfer from savings to the broker'])}.`, 'Thanks: matched.'],
      (x) => ['A mail for the desk', `A mail from the broker came at ${ago(x)}: ${x.pick(['a new statement', 'a change to its fees from next month', 'a reminder about the ID check'])}.`, 'Read: on the list.'],
    ],
    'fx-watchdesk': [
      () => ['Watch the broker', "Watch the broker's mails too: statements and fee changes come to me.", 'Added.'],
      () => ['The euro account', 'Watch the euro account abroad as well: deposits and fees.', 'Added.'],
    ],
    'chief-research': [
      () => ['For the briefing', "Two lines on the rate and the fees for the owner's briefing, by 06:00.", 'Sent.'],
      () => ['A question from the owner', 'The owner asks whether the tranches count as income anywhere.', 'No: moving your own savings is not income in either country. Sources in money/fx/research/taxes.md.'],
      () => ['The retirement account', 'What happens to the retirement account after the move?', 'It stays where it is; the contributions stop. The details are in money/pension/after-the-move.md.'],
    ],
    'research-chief': [
      (x) => ['Night note', `The rate: ${rate(x)}. Fees: unchanged. Nothing in the news for the plan.`, 'Thanks.'],
      () => ['Good news', 'The euro account abroad is covered by the deposit guarantee there, up to €100,000.', 'Good: it goes in the briefing.'],
    ],
    'pension-fx': [
      () => ['The retirement account', 'After the move the retirement account stays here; contributions stop, and it can move later. Nothing for the tranches.', 'Thanks: it stays out of the plan.'],
      () => ['A form', 'The pension fund needs a change of address before the move; the form is in money/pension/forms/.', "Good: it goes on the owner's list."],
      (x) => ['The numbers', `The retirement account holds $${x.int(80000, 90000)}; it is not part of the $64,000 the desk moves.`, 'Right: the plan is only the savings.'],
    ],
    'fx-pension': [
      () => ['A question', 'Does anything in the retirement account have to move before the flight?', 'Nothing: it can stay.'],
    ],
    'rates-fx': [
      (x) => ['Transfer fees', `Of 6 providers, the broker is the cheapest for $8,000: about $19, fee and rate together. A bank wire costs about $${x.n(140, 180)}.`, 'Good: the broker it is.'],
      () => ['Hidden costs', 'Two providers show no fee but take 1.5% in the rate.', 'Noted: compare the total, always.'],
    ],
    'fx-rates': [
      () => ['Compare', 'Compare 6 providers for $8,000 into EUR: the fee and the rate as one total.', 'On it; by 17:00.'],
      () => ['The receiving side', 'Does the bank abroad charge to receive?', 'No, not in euros.'],
    ],
    'fx-other': [
      (x) => ['From the desk', `For ${x.doing}: the desk needs ${x.pick(['the last bank statement', "the owner's tax number abroad", 'the euro account number'])}.`, 'Sent.'],
    ],
    // ---------------------------------- last night: ship, sell or buy again
    'shipping-research': [
      () => ['The fee', 'What does a card payment in euros cost the owner after the move?', 'Nothing from the euro account; 1.2% from a dollar card.'],
      () => ['Here or there?', 'Is it cheaper to buy the radio modules here and bring them?', 'About the same, and most shops here sell the 915 MHz version: buy them there.'],
    ],
    'research-shipping': [
      () => ['The rate tonight', 'For your prices: the latest rate is 1.0846, and the tax there is 21%.', 'Thanks.'],
      () => ['A table', 'The price table in euros and dollars is in money/fx/research/kit-eur.csv.', 'Thanks: it goes in the inventory.'],
    ],
    'shipping-night': [
      () => ['Ship or sell', 'Ship the panels, the battery, the garden boards and the gateway; sell the 120 V inverter here; buy €255 of parts there.', 'Good.'],
      () => ['The voltage', 'Vallmora has 230 V and other plugs: the inverter must change; the battery and the panels do not care.', 'Good.'],
      () => ['The radio band', "The garden boards' radios must change to 868 MHz there; the gateway only needs a new frequency and a permit.", 'Good: it goes in the inventory.'],
    ],
    // ---------------------------------------------- chirp and its boards
    'dispatch-owner': [
      (x) => ['The board', `Today: ${x.n(5, 9)} agents worked on chirp, solar and the radio gateway, $${x.usd(6, 30)} spent, ${count(x.n(0, 2), 'thing waits', 'things wait')} for you.`, 'Thanks.'],
      (x) => ['Night slots', `This week on the workstation: ${x.n(5, 7)} training nights for ${A.model}, the solar logger's export on Saturday. Nothing else needs the nights.`, 'Fine.'],
      (x) => ['Uploads', `${x.int(900, 1600)} clips went to the lab this week; ${x.int(300, 900)} came back labeled. The owl queue is the slowest.`, 'Thanks.'],
      (x) => ['A decision for later', `The solar logger's yearly export needs ${x.n(4, 8)} hours of the workstation; the training needs every night. The export on Saturday, or skip a training night?`, 'Saturday.'],
      (x) => ['The week', `This week: ${x.n(5, 7)} training nights, ${count(x.n(1, 3), 'upload', 'uploads')} to the lab, ${count(x.n(1, 2), 'firmware build', 'firmware builds')}. Spent: $${x.usd(20, 60)}.`, 'Good.'],
    ],
    'model-owner': [
      (x) => [`Run ${run(x)}`, `Run ${run(x)} finished overnight: ${score(x)}% of the test calls right (0.8 on the boards: 88.3%). ${x.pick(['Owls', 'Thrushes', 'Warblers'])} moved the most.`, 'Good. Keep going.'],
      (x) => ['Owls', `Owls are the weak class: ${84 - Math.ceil(x.back)}% on run ${run(x)} (0.8: 71%). The lab's volunteers labeled ${x.int(200, 600)} more owl calls; the next run trains on them.`, 'Good.'],
      (x) => ['The evaluation set', `The evaluation set is ${x.int(1100, 1200)} calls now, each labeled by 3 volunteers; ${x.n(14, 40)} calls where they disagreed are out.`, 'Right call.'],
      (x) => (x.back <= 3
        ? ['Board 3', `Board 3 ran run ${run(x)} beside 0.8 last night: ${x.n(5, 16)} more owl calls heard, no false alarm from the wind.`, 'Good.']
        : ['A night on the boards', `The 6 boards heard ${x.int(1800, 2600)} calls of ${x.n(24, 33)} species last night; board ${x.n(1, 6)} restarted once at 03:${x.n(10, 59)} and came back by itself.`, 'Thanks.']),
      (x) => ['Clips to the lab', `${x.int(900, 1600)} new clips from the garden boards went to the lab's queues this week; ${x.int(300, 900)} came back labeled.`, 'Thanks.'],
      (x) => ['A slow night', `Run ${run(x)} stopped at epoch ${x.n(12, 30)}: the workstation restarted for updates at 03:10. It goes on tonight from the last checkpoint.`, 'Fine.'],
      (x) => ['Thrushes', `Song thrush and blackbird are still mixed up: ${x.n(6, 12)} of the confusions on run ${run(x)}. Longer clips should help; 3 seconds from the next run.`, 'Try it.'],
      () => ['A choice for later', 'When the new model is ready, it can go on all 6 boards at once, or on 2 first. I ask you then.', '2 first, probably. Ask me then.'],
    ],
    'owner-model': [
      () => ['Owls first', 'Owls first this week: there is a pair in the garden now, and 0.8 misses half their calls.', 'Understood: the owl class first, then the thrushes.'],
      () => ['The boards', 'Before anything goes on the boards: 3 nights on board 3, next to the old model.', 'Will do: board 3 first, always.'],
      () => ['Shorter reports', 'Keep the reports to five lines; the details can go in notes/runs.md.', 'Will do: five lines from now on.'],
      () => ['The blog', `Help ${A.blog} with the post on 0.9: the owl numbers and one clip.`, 'Sent it both this morning.'],
    ],
    'model-blog': [
      (x) => (x.back <= 6
        ? ['Numbers for the post', `For the post on 0.9: ${score(x)}% of the test calls right so far (0.8: 88.3%); owls went from 71% to over 80%.`, 'In the draft now.']
        : ['Numbers for the post', `For the post on the boards: 0.8 runs on all 6, and they heard ${x.int(9000, 14000)} calls of ${x.n(28, 36)} species last week.`, 'In the draft now.']),
      (x) => ['A clip', `A clip for the post: a tawny owl at 04:10 that the boards missed and run ${run(x)} heard. clips/owl-0410.flac, 12 seconds.`, 'In the post, with a picture of the board.'],
      () => ['Check this', 'The draft says the new model "never misses an owl". It misses about 1 in 6.', 'Fixed: "hears 5 of 6 owl calls".'],
      (x) => ['A figure', `The confusion table for the post is in eval/run-${run(x)}/table.png: the ${x.pick(['chiffchaff and the willow warbler', 'song thrush and the blackbird', 'tawny and the little owl'])} still get mixed up.`, 'Added, with one sentence on why.'],
    ],
    'blog-model': [
      () => ['A question for the post', 'Readers ask how many species chirp knows. Still 62?', '62, and the owls are better now.'],
      (x) => ['The draft', `The draft of the post on ${x.back <= 6 ? 'model 0.9' : 'the garden boards'} is in blog/drafts/: about 900 words and 2 clips. Can you check the numbers?`, 'Checked: one number fixed.'],
      (x) => ['Comments', `${x.n(3, 14)} comments on the last post; ${count(x.n(1, 4), 'asks', 'ask')} whether chirp runs on a phone.`, 'Not yet: the boards first. Answer that.'],
    ],
    'model-dispatch': [
      (x) => ['A night slot', `Run ${run(x)} needs the workstation from 01:00 to about 06:00.`, 'Yours: 01:00 to 06:00.'],
      (x) => ['Uploads', `The garden boards' clips of the week are ready for the lab's queues: ${x.int(900, 1600)} of them.`, `Sent to ${A.labelsOps} in the morning.`],
      (x) => ['Labels back?', `Are the lab's labels for the owl queue back? Run ${run(x)} needs them.`, 'Yes: 600 owl calls, in data/labels/owls/.'],
      (x) => ['Done', `Run ${run(x) - 1} is done; the workstation is free.`, 'Thanks.'],
    ],
    'dispatch-model': [
      (x) => ['Tonight', `Tonight: run ${run(x)} has the workstation from 01:00; the solar logger's export waits for the weekend.`, 'Starting at 01:00.'],
      () => ['From the lab', 'The lab asks for fewer, longer clips: 3 seconds at least.', 'From the next upload on.'],
    ],
    'model-calendar': [
      () => ['Time with the owner', 'For the calendar: 30 minutes with the owner this week, to look at 0.9 before it goes on the boards.', 'Thursday 20:00 is free; it is in.'],
      () => ["Thursday's call", "Thursday's call with the lab: what time, and who is in it?", '09:00, 45 minutes: the audio lead and the data lead.'],
    ],
    'lead-lead': [
      (x) => ['From my side', `For ${x.doing}: my side is ready; the rest needs the owner in the morning.`, 'Good: it goes first in the briefing.'],
      (x) => ['Anything from me?', `Does ${x.doing} need anything from my side this week?`, 'Not this week. Thanks.'],
    ],
    // ------------------------------------------------------------ the lab
    'dispatch-uni': [
      (x) => ['Upload', `This week's upload from the garden boards: ${x.int(900, 1600)} clips, 16 kHz mono, in your storage under garden/.`, 'Received; they go into the queues tonight.'],
      () => ['The owl queue', 'Can the owl clips go first in the queue? The model needs them most.', 'Done: owls first this week.'],
    ],
    'uni-dispatch': [
      (x) => ['Labels back', `${x.int(300, 900)} of your clips are labeled, 3 volunteers each; the export is in storage.`, 'Thanks: fetched.'],
      (x) => ['Storage', `Your folder in our storage is at ${x.n(70, 92)}% of its 200 GB.`, 'Old uploads go on Friday.'],
      () => ['Upload format', 'From now on: 16 kHz mono FLAC, one file per detection, the board and the time in the name.', 'Understood: the next upload follows it.'],
      (x) => ['A question from the volunteers', `Volunteers ask where clip ${x.n(1000, 9999)} was recorded: a garden or a park?`, 'A garden in town, 50 m from the next board.'],
    ],
    'research-uni': [
      () => ['Salary dates', "Which day does the lab pay salaries? The owner's tranche plan needs the first euro income.", 'On the 25th; the first salary comes at the end of the first month.'],
      () => ['The relocation allowance', 'Is the relocation allowance paid in euros, and before or after the move?', 'In euros, with the first salary.'],
      () => ['The first day', "Which day is the owner's first at the lab? The plan times the last tranche by it.", 'The Monday after the move.'],
    ],
    'uni-research': [
      () => ['Payroll', "Payroll needs the owner's euro account number before the first salary.", 'Sent: from money/fx/euro-account.md.'],
    ],
    'model-uni': [
      (x) => ['Labels', `Are the labels for the ${x.pick(['owl', 'thrush', 'warbler', 'finch'])} queue ready?`, 'Tomorrow at noon.'],
      () => ['Disagreements', 'For 14 clips the volunteers disagree. Can an expert listen to them?', 'Queued for the audio lead.'],
    ],
    // ------------------------------------------------ the plain topics
    report: [
      (x) => [`${x.weekday}: done`, `Done today: ${x.mine}. Nothing waits for you; tomorrow I go on where it stopped.`, 'Thanks.'],
      (x) => ['A decision for later', `When you have a minute: ${x.mine} can go two ways, one $${x.int(20, 160)} cheaper, one ${x.n(2, 6)} days sooner. Both are in notes/decisions.md; I go on with the cheaper one unless you say otherwise.`, 'The cheaper one is fine.'],
      (x) => ['The week so far', `This week: ${x.mine}, on track, $${x.usd(2, 14)} spent on it. Nothing blocks me.`, 'Good.'],
      (x) => [`A delay: ${x.mine}`, `A delay of ${count(x.n(1, 3), 'day', 'days')} on ${x.mine}: I wait for an answer from outside. Nothing for you to do yet.`, 'Noted.'],
      (x) => [`Progress: ${x.mine}`, `${cap(x.mine)}: about ${x.n(5, 9)}0% done. ${x.n(2, 6)} things left, the biggest due ${x.pick(['tomorrow', 'on Thursday', 'on Friday'])}.`, 'Thanks.'],
      (x) => ['Done, with one note', `Done: ${x.mine}. One note: ${x.pick(['it took twice as long as planned', 'an answer from outside came late', 'a file in the shared folder was out of date'])}. The details are in notes/done.md.`, 'Thanks for the note.'],
      (x) => ['Five minutes of yours', `For ${x.mine}: 5 minutes of yours would help this week. ${x.pick(['Tuesday 18:00', 'Wednesday 12:30', 'Thursday 19:30'])} is free in the calendar.`, 'Book it.'],
    ],
    ask: [
      (x) => ['This week', `This week, ${x.doing} first, please. Ask me before anything costs money.`, `Understood: ${x.doing} first.`],
      (x) => ['A question', `How is ${x.doing} going?`, `On track: done by ${x.pick(['Wednesday', 'Thursday', 'Friday'])}.`],
      (x) => ['Shorter, please', `Keep the reports on ${x.doing} to five lines; the details can go in the notes.`, 'Will do: five lines from now on.'],
      (x) => ['Before Saturday', `Can ${x.doing} be done by Friday? We are at the movers' warehouse all Saturday.`, 'Yes: by Thursday night.'],
    ],
    result: [
      (x) => ['Run finished', `Finished in ${x.n(2, 9)} minutes: ${x.doing}. Nothing failed; the notes are in runs/latest.md.`, 'Thanks.'],
      (x) => ['Run finished: 2 notes', `Done with ${x.doing}. Two things to look at: ${x.pick(['a file older than 30 days', 'a step that took 3 times longer than usual', 'a warning nobody has read'])}, and a number that moved ${x.n(8, 25)}% since last week.`, 'Looked: both are fine.'],
      (x) => ['Nothing new', `Checked ${x.doing}: nothing new since the last run.`, 'Thanks.'],
    ],
    handover: [
      (x) => ['Labels', `${x.int(300, 900)} of your clips are labeled, 3 volunteers each; the export is in storage under garden/.`, 'Thanks: fetched.'],
      (x) => ['A question from the volunteers', `Volunteers ask where clip ${x.n(1000, 9999)} was recorded: a garden or a park?`, 'A garden in town, 50 m from the next board.'],
      (x) => ['Storage', `Your folder in our storage is at ${x.n(70, 92)}% of its 200 GB.`, 'Old uploads go on Friday.'],
      () => ['Thanks', 'Thanks for the clips: the owl queue is the busiest one this month.', 'Good to hear.'],
    ],
    plan: [
      (x) => ['This week', `This week: ${x.doing} first. ${x.pick(["Nothing goes out in the owner's name without a yes.", 'Ask me before anything costs more than $100.', 'Tell me on Friday how far it got.'])}`, 'Understood.'],
      (x) => ['Today', `Today: ${x.doing}. Tell me when it is done, or what you need from the owner.`, `${cap(x.doing)}: done for today.`],
      (x) => ['For the briefing', `One line for tomorrow's briefing by 06:00 on ${x.doing}, please.`, `${cap(x.doing)}: on track.`],
      (x) => ['Quiet hours', `The owner is at work from 09:00 to 17:00. Hold anything about ${x.doing} that is not urgent until the evening.`, 'Noted.'],
    ],
    status: [
      (x) => ['Status', `On: ${x.mine}. Blocked: nothing. Spent today: $${x.usd(0.4, 4)}.`, 'Thanks.'],
      (x) => [`Done: ${x.mine}`, `Done: ${x.mine}. The notes are in notes/done.md. Anything next?`, 'Not today. Thanks.'],
      (x) => ['Waiting on the owner', `Waiting for a yes from the owner since ${x.weekday}: ${x.mine}. Can it go in the briefing?`, 'It goes in tomorrow morning.'],
      (x) => ['A hand, please', `For ${x.mine} I need ${x.pick(NEEDS[x.from.split(':')[0]] ?? ['the workstation for an hour', 'a look from the owner'])}. Who has it?`, 'Ask again in an hour; it is busy until then.'],
    ],
    moved: [
      (x) => ['Something moved', `For ${x.doing}: ${x.n(2, 9)} new items since ${x.pick(['06:00', '07:00', '08:00'])}. They are filed; the list is in watch/today.md.`, 'Taken.'],
      (x) => ['A mail for you', `A mail about ${x.doing} came at ${ago(x)}; it is in mail/inbox/ with a draft answer.`, 'Read; I answer today.'],
      (x) => ['A portal', `A portal has something new for ${x.doing}: ${x.pick(['a form', 'a changed date', 'an invoice', 'a message'])}.`, 'Seen: nothing to do yet.'],
    ],
    ci: [
      (x) => { const t = x.pick(TESTS); return ['main is red', `${t} fails on main since ${x.sha()}; I bisected it to your last ${x.n(2, 5)} commits.`, `Fixed in ${x.sha()}; please run it again.`]; },
      (x) => { const t = x.pick(TESTS); return [`Flaky: ${t}`, `${t} failed ${x.n(2, 4)} of the last 40 runs, always on the clip with wind noise. Quarantine it?`, 'Quarantine it and open an issue.']; },
      (x) => ['Green again', `main is green again: ${x.n(140, 190)} tests in ${x.n(3, 7)} minutes.`, 'Thanks.'],
    ],
    review: [
      (x) => { const pr = x.n(60, 140); return [`Review: PR ${pr}`, `Approve with one change: ${x.pick(['the clip window is cut before the call ends', 'the label merge drops a clip when two volunteers disagree', 'nothing checks the export size before it goes to a board'])}.`, 'Changed; pushed.']; },
      (x) => ['Second look', `A second look at ${x.doing}: it does what it says. One risk: ${x.pick(['nothing stops two board updates at once', 'a board on a flat battery skips the update and never retries', 'evaluation calls can leak into training'])}.`, 'Good catch: a check is in now.'],
      (x) => ['Before it goes out', `Before ${x.doing} goes out: ${x.n(2, 3)} numbers differ from the evaluation. They are listed in review/notes.md.`, 'Corrected.'],
    ],
    draft: [
      (x) => ['A draft', `A draft about ${x.doing} is in blog/drafts/: about ${x.n(5, 9)}00 words and ${count(x.n(1, 3), 'clip', 'clips')}. Can you check the facts?`, 'Checked: two numbers fixed.'],
      (x) => ['A number, please', `For the post: how many ${x.pick(['species does chirp know', 'calls did the boards hear last week', 'volunteers labeled our clips'])}?`, `${x.int(40, 2400)}, as of this morning.`],
      (x) => ['Wording', `Is "${x.pick(['knows every bird', 'never misses an owl', 'works anywhere'])}" right for the post? It promises more than chirp does.`, `Say "${x.pick(['knows 62 species', 'hears 84% of the owl calls', 'works in our garden'])}" instead.`],
    ],
    findings: [
      (x) => ['Findings', `Read ${x.n(4, 14)} sources on ${x.mine}. The short version, with links, is in research/notes.md; one point matters for ${x.doing}.`, 'Thanks: read.'],
      (x) => ['The rules', `On ${x.mine}: ${x.pick(['moving your own savings is not income in either country', 'leaving mid-year means a return in both countries', 'the euro account abroad must be reported here above $10,000'])}. Sources in research/rules.md.`, 'Thanks: on the list.'],
      (x) => ['A pattern', `In ${x.mine}: ${x.n(7, 9)}0% of the cases ${x.pick(['take a fee in the rate, not on the bill', 'settle within one working day', 'need the account to be in the same name'])}.`, 'Good to know.'],
    ],
    machines: [
      (x) => ['Disk', `The workstation's data disk is at ${x.n(80, 87)}%: mostly old checkpoints. Can you clear yours?`, `Cleared ${x.n(3, 40)} GB.`],
      (x) => ['Backups', `Last night's backups verify. The recordings took ${x.n(20, 45)} minutes, the papers ${x.n(2, 4)}.`, 'Thanks.'],
      () => ['Restart tonight', 'The workstation restarts tonight at 23:40 for updates. Your session resumes by itself; do not leave a run half done.', 'Noted: nothing runs past 23:30.'],
    ],
    numbers: [
      (x) => ['The board', `Today: ${x.n(9, 15)} agents worked, ${x.n(2, 4)} things wait for the owner, $${x.usd(18, 46)} spent.`, 'Thanks.'],
      (x) => ['The queues', `${x.weekday}: ${x.int(400, 2600)} clips labeled, ${x.int(40, 300)} waiting, ${x.n(20, 60)} volunteers active.`, 'Noted.'],
      (x) => ['The boards', `The 6 garden boards sent ${x.int(800, 2600)} detections today; board ${x.n(1, 6)} was quiet for ${x.n(2, 5)} hours.`, 'Thanks.'],
    ],
    errand: [
      (x) => ['Booked', `Booked: ${x.pick(['the movers for the pick-up', "Ben's dentist for Thursday 15:30", 'the vet for the cat', 'a table for 4 on Friday at 19:30'])}. It is in the calendar.`, 'Thanks.'],
      (x) => ['A letter', `A letter about ${x.doing} came by post; it is scanned in mail/post/.`, 'Thanks: read.'],
      (x) => ['Prices', `Asked 3 shops about ${x.pick(['moving boxes', 'a cat carrier for the flight', 'packing tape in bulk', 'plug adapters for Vallmora'])}: $${x.int(20, 300)} is the best, delivered ${x.pick(['Wednesday', 'Thursday', 'Friday'])}.`, `Hold it: I ask ${A.chief}.`],
      (x) => ['A reminder', `A reminder for ${x.doing}: due ${x.pick(['tomorrow', 'on Thursday', 'on Friday'])}.`, 'On it.'],
    ],
    team: [
      (x) => ['Where are you?', `Where are you with ${x.doing}? Mine waits on it.`, `${cap(x.doing)}: done by tonight.`],
      (x) => [`Done: ${x.mine}`, `Done: ${x.mine}. Anything else from me today?`, 'Thanks. Not today.'],
      (x) => ['Before I go on', `Before I go on with ${x.mine}: do you need anything from me first?`, 'No, go on.'],
      (x) => ['Handing over', `${cap(x.mine)}: my part is in notes/handover.md. Over to you.`, 'Got it.'],
    ],
    cross: [
      (x) => ['A hand, please', `Could you look at ${x.doing} when you have a moment? It blocks ${x.mine}.`, 'Looked: fixed on my side.'],
      (x) => ['FYI', `For ${x.doing}: ${x.mine} changed this morning. Nothing for you to do.`, 'Noted.'],
      (x) => ['A date', `When will ${x.doing} be done? I wait for it for ${x.mine}.`, `By ${x.pick(['Wednesday', 'Thursday', 'Friday'])}.`],
      (x) => ['One number', `For ${x.mine}: where is ${x.doing}, in one number?`, `About ${x.n(6, 9)}0% done.`],
    ],
  };

  // Texts for chosen messages that templates would get wrong: the evening
  // the lab's server was linked, and replies the data has no question for.
  const LINKED = [
    'The lab is linked',
    `Since 20:04 our server is linked to the lab's. Write to its agents as uni/ and their ID: ${A.helpDesk} for questions, ${A.sched} for dates. Nothing goes there in the owner's name without a yes.`,
    'Noted.',
  ];
  const HELLO = [
    'Hello from chirp',
    `This is ${A.model} on the owner's server, linked to yours since 20:04. I train chirp, the bird-call recognizer your volunteers label for. Clips from our garden boards reach your queues through ${A.dispatch}; questions about the model come to me.`,
    'Welcome. Noted.',
  ];
  const STORY = {
    [`${A.model}>owner@8 19:34`]: [
      ['0.9: the plan', 'The plan for 0.9: the owl class this week, the thrushes next, then 3 nights on board 3 before any other board.', 'Good.'],
      ['Linking the lab', "The lab offers to link its server with ours, so its help desk and scheduler can write to our agents directly; they see only what we send them. Shall I add the link tonight?", 'Yes, add it.'],
    ],
    [`${A.dispatch}>owner@8 20:07`]: ['The lab is linked', `${A.model} linked us to the lab tonight. Its audio lead wrote at once: our uploads go as 16 kHz mono from now on.`, 'Good.'],
    [`${A.audioLead}>${A.dispatch}@8 20:06`]: ['Upload format', 'For the uploads from your garden boards: 16 kHz mono FLAC, one file per detection, the board and the time in the name. Our queues reject anything else.', 'Understood: the next upload follows it.'],
    [`${A.gateway}>owner@1 15:36`]: ['Re: Transmitting abroad', 'Started: the radio office there has a guest permit for foreign licenses. The details in half an hour.', 'Good: send them when you have them.'],
    [`${A.gateway}>owner@1 15:59`]: ['The permit abroad', PERMIT, 'Thanks.'],
    [`${A.gateway}>${A.solarLead}@0 03:41`]: ['Re: The gateway abroad', 'One more: the gateway runs on the solar battery. If the battery ships, nothing else changes; if not, it needs a 12 V supply there, €24.', 'Good: it goes in the inventory.'],
    [`${A.logger}>owner@5 17:12`]: ['Re: A week on the balcony', 'Noted: the logger keeps every 10-minute reading until the move, then exports the year to code/solar/data/.', 'Thanks.'],
    [`${A.proto}>${A.helpDesk}@0 05:33`]: ['Re: Storage and a spot', `Thank you. ${A.solarLead} plans it with the owner.`, 'Noted.'],
    [`${A.fxResearch}>${A.helpDesk}@0 03:30`]: ['Re: Two questions', 'Thank you. And the relocation allowance: is it paid in euros, and when?', 'In euros, with the first salary.'],
    [`${A.fxResearch}>${A.helpDesk}@0 03:52`]: ['Re: The relocation allowance', 'Thank you: it goes in the plan for the first month.', 'You are welcome.'],
  };
  const story = (x, m) => {
    const d = new Date(m.t);
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    let s = STORY[`${m.from}>${m.to}@${x.back} ${hm}`];
    if (Array.isArray(s) && Array.isArray(s[0])) s = s.length > 1 ? s.shift() : s[0];
    if (s) return s;
    if (m.from === A.model && x.back === 8 && (hm === '20:04' || hm === '20:05')) return m.to.includes('/') ? HELLO : LINKED;
    return undefined;
  };
  for (const [k, list] of Object.entries(TALK)) TALK[k] = list.map((f) => (x) => x.story ?? f(x));

  // --------------------------------------------- which pair says what
  const PAIR = {
    [`${A.fxResearch} ${A.fx}`]: 'research-fx',
    [`${A.fx} ${A.fxResearch}`]: 'fx-research',
    [`${A.chief} ${A.fx}`]: 'chief-fx',
    [`${A.fx} ${A.chief}`]: 'fx-chief',
    [`${A.fxWatch} ${A.fx}`]: 'fxwatch-fx',
    [`${A.fx} ${A.fxWatch}`]: 'fx-fxwatch',
    [`${A.fxWatch} ${A.fxResearch}`]: 'fxwatch-research',
    [`${A.fxResearch} ${A.fxWatch}`]: 'research-fxwatch',
    [`${A.backtest} ${A.fx}`]: 'backtest-fx',
    [`${A.fx} ${A.backtest}`]: 'fx-backtest',
    [`${A.chief} ${A.fxResearch}`]: 'chief-research',
    [`${A.fxResearch} ${A.chief}`]: 'research-chief',
    [`${A.broker} ${A.fx}`]: 'broker-fx',
    [`${A.fx} ${A.broker}`]: 'fx-broker',
    [`${A.watch} ${A.fx}`]: 'watch-fx',
    [`${A.fx} ${A.watch}`]: 'fx-watchdesk',
    [`${A.pension} ${A.fx}`]: 'pension-fx',
    [`${A.fx} ${A.pension}`]: 'fx-pension',
    [`${A.rates} ${A.fx}`]: 'rates-fx',
    [`${A.fx} ${A.rates}`]: 'fx-rates',
    [`${A.model} ${A.blog}`]: 'model-blog',
    [`${A.blog} ${A.model}`]: 'blog-model',
    [`${A.model} owner`]: 'model-owner',
    [`owner ${A.model}`]: 'owner-model',
    [`${A.model} ${A.dispatch}`]: 'model-dispatch',
    [`${A.dispatch} ${A.model}`]: 'dispatch-model',
    [`${A.watch} ${A.mail}`]: 'watch-mail',
    [`${A.mail} ${A.watch}`]: 'mail-watch',
    [`${A.chief} ${A.calendar}`]: 'chief-calendar',
    [`${A.calendar} ${A.chief}`]: 'calendar-chief',
    [`${A.mail} ${A.chief}`]: 'mail-chief',
    [`${A.chief} ${A.mail}`]: 'chief-mail',
    [`${A.model} ${A.logger}`]: 'model-solar',
    [`${A.logger} ${A.model}`]: 'solar-model',
    [`${A.watch} ${A.chief}`]: 'watch-chief',
    [`${A.chief} ${A.watch}`]: 'chief-watch',
    [`${A.chief} owner`]: 'briefing',
    [`${A.watch} owner`]: 'watch-owner',
    [`${A.gateway} owner`]: 'radio-owner',
    [`${A.logger} owner`]: 'solar-owner',
    [`${A.dispatch} owner`]: 'dispatch-owner',
    [`${A.model} ${A.calendar}`]: 'model-calendar',
    [`${A.model} ${A.wx}`]: 'model-wx',
  };
  const inDesk = (id) => id === A.fx || id.startsWith(`${A.fx}:`);
  const helper = (id) => id.startsWith('otto:money:') && !inDesk(id);
  const topic = (from, to, { roleOf }) => {
    const p = PAIR[`${from} ${to}`];
    if (p) return p;
    if (from === 'owner' || to === 'owner') return null;
    if (from.includes('/') || to.includes('/')) {
      if (from === A.dispatch) return 'dispatch-uni';
      if (to === A.dispatch) return 'uni-dispatch';
      if (from === A.fxResearch) return 'research-uni';
      if (to === A.fxResearch) return 'uni-research';
      if (from === A.model) return 'model-uni';
      return null;
    }
    if (from.startsWith('research:') && to === A.fxResearch) return 'shipping-research';
    if (from === A.fxResearch && to.startsWith('research:')) return 'research-shipping';
    if (from.startsWith('research:') || to.startsWith('research:')) return 'shipping-night';
    if (from === A.watch && helper(to)) return 'watch-money';
    if (from === A.chief && helper(to)) return 'chief-money';
    if (helper(from) && to === A.chief) return 'money-chief';
    if (from === A.mail && to.startsWith('otto:money:')) return 'mail-money';
    if (from === A.calendar && to.startsWith('otto:money:')) return 'calendar-money';
    if (from.startsWith('otto:money:') && to === A.mail) return 'money-mail';
    if (from === A.fx && to.startsWith('otto:') && !to.startsWith('otto:money:')) return 'fx-other';
    if (from.startsWith('otto:money:') && to.startsWith('otto:money:')) return 'money-team';
    if (roleOf(from) === 'coordinator' && roleOf(to) === 'coordinator') return 'lead-lead';
    return null;
  };

  // ----------------------------------------------------------------- Inbox
  const inbox = [
    {
      id: 'ask_582a91cf2994e01b0893', kind: 'approval', agent: A.model,
      routed: 'owner', created_at: at('08:38'), expires: at('12:30'),
      title: `Approval for ${A.model}`,
      text:
        'Put model 0.9 on the 6 garden boards today?\n\n' +
        '0.9 hears night calls better: owls 84% (0.8: 71%), thrushes 90% (0.8: 86%), and 91.2% of the 1,200 test calls overall ' +
        '(0.8: 88.3%). It is the same size as 0.8, 212 KB. Board 3 ran it for 3 nights beside 0.8: everything 0.8 heard, plus 14 owl ' +
        'calls 0.8 missed.\n' +
        'Rollback: each board keeps 0.8 and goes back to it with one command.\n\n' +
        '- 2 boards first: boards 2 and 5, by the owl box, at 13:00; the other 4 on Wednesday if both hold.\n' +
        '- all 6 today: every board at 13:00.\n\n' +
        `The boards take an update only on a full battery, and ${A.logger}'s forecast is sun until 15:00: I need the answer by 12:30. ` +
        'If you reject, the boards stay on 0.8 and I ask again tomorrow.',
      options: ['2 boards first', 'all 6 today'],
    },
    {
      id: 'ask_91e32a0c951ea0be7ebe', kind: 'permission', agent: A.mail,
      routed: `agent:${A.chief}`, created_at: at('08:03'),
      title: `Permission for ${A.mail}: mail_send to: office@lindvall-tax.example, subject: Papers for the year of the move`,
      action: 'mail_send',
      resources: ['to: office@lindvall-tax.example', 'subject: Papers for the year of the move'],
      message: null,
      notes: [`${A.chief}: mail in your name to the accountant, with 14 bank and broker statements attached, is not mine to allow. The draft asks her to prepare the returns in both countries for the year of the move; it is in drafts/accountant-papers.md.`],
    },
    {
      id: 'ask_28be34ab86df00aca6a8', kind: 'question', agent: A.taxes,
      routed: 'owner', created_at: at('16:40', 3),
      title: `Question from ${A.taxes}: Estimated tax`,
      questions: [
        {
          header: 'Estimated tax',
          question:
            "The last estimated tax payment of the year is due before the move: $2,140 on this year's numbers. Paid now, it leaves " +
            '$1,180 in the household account until the next salary. Paid with the return after the move, it adds a late charge of ' +
            'about $38. Which do I do?',
          options: ['Pay $2,140 now', 'Pay with the return after the move', 'Ask the accountant first'],
          multiple: false,
        },
      ],
    },
    {
      id: 'ask_9ff4b9e706fdc094c914', kind: 'approval', agent: A.fx,
      routed: 'owner', created_at: at('08:06'), expires: at('12:00'),
      title: `Approval for ${A.fx}`,
      text:
        'Place tranche 3: buy EUR with USD at a limit of 1.0820 or better?\n\n' +
        'The rate at 05:30 was 1.0846; the limit is 0.24% better. The order is good until 17:00; if it does not fill, it expires ' +
        'and nothing else happens.\n\n' +
        '- full size: $8,000, about €7,393.72 at the limit.\n' +
        '- half size: $4,000, about €3,696.86; the other $4,000 becomes a ninth tranche at the end.\n\n' +
        'Limits: at most $8,000 an order, limit orders only, never worse than 1.0950. After a full tranche, $40,000 stays in USD for 5 ' +
        'more. If you reject, no order goes out, and I ask again on Wednesday.',
      options: ['full size', 'half size'],
    },
    // closed ones: shown with the Closed box
    {
      id: 'ask_72b96f0e135eb3d63389', kind: 'permission', agent: A.fxResearch,
      routed: `agent:${A.chief}`, created_at: at('03:28'), closed_at: at('03:28'),
      state: 'answered', by: A.chief,
      title: `Permission for ${A.fxResearch}: webfetch https://taxes.vallmora.example/residents/arriving`,
      action: 'webfetch', resources: ['https://taxes.vallmora.example/residents/arriving'], message: null,
      answer: { decision: 'once' },
    },
    {
      id: 'ask_a05741b59cc2e3e00799', kind: 'question', agent: A.model,
      routed: 'auto_answer', created_at: at('15:19', 1), closed_at: at('15:19', 1),
      state: 'answered', by: 'auto',
      title: `Question from ${A.model}: Owl weight`,
      questions: [{ header: 'Owl weight', question: 'Owls are the weakest class. Does the next run weigh them 2 times or 3 times?', options: ['2 times', '3 times'], multiple: false }],
      answer: { answer: { 0: 'Act according to your best judgement and safe practices to achieve my goals.' } },
    },
    {
      id: 'ask_95e391da711502fdcf70', kind: 'approval', agent: A.fx,
      routed: 'owner', created_at: at('08:09', 4), closed_at: at('08:41', 4),
      state: 'answered', by: 'owner',
      title: `Approval for ${A.fx}`,
      text:
        'Place tranche 2: buy EUR with $8,000 at a limit of 1.0870 or better, good until 17:00? The rate at 05:30 was 1.0894.',
      options: ['full size', 'half size'],
      answer: { decision: 'approve', option: 'full size', text: 'go' },
    },
  ];

  // What follows an answer.
  const TWO = {
    seconds: 18,
    send: [
      [A.logger, 'An update at 13:00', 'The owner approved model 0.9 for boards 2 and 5 first; I send it at 13:00. Tell me if your sun forecast changes before then.'],
      [A.blog, 'Model 0.9 goes on the boards', 'For the post: 0.9 goes on boards 2 and 5 today, the other 4 on Wednesday if both hold. The owl numbers are in eval/0.9.md.'],
    ],
    wake: ['board-update', 'at 13:00', 'Send model 0.9 to boards 2 and 5 while their batteries are full; release the lock garden-boards when both confirm, and tell the owner. The other 4 boards follow on Wednesday if both hold.'],
    report: ['Model 0.9: 2 boards first', 'Boards 2 and 5 get 0.9 at 13:00 today; the other 4 follow on Wednesday if both hold.\n\n- My wake `board-update` sends it at 13:00, while the sun keeps the batteries full.\n- I keep the lock `garden-boards` until both boards confirm.'],
  };
  const tranche = (size, eur) => ({
    seconds: 16, release: ['broker'],
    send: [
      [A.fxWatch, 'Tranche 3 placed', `The owner approved ${size}: a limit order to buy EUR with ${eur[0]} at 1.0820 or better, good until 17:00. Tell me at once if the rate crosses 1.0820.`],
      [A.books, 'Tranche 3', `Tranche 3 of the savings is placed: ${eur[0]} into EUR. Book it when it fills, with the fee, as a transfer between own accounts.`],
    ],
    wake: ['fill-check', 'at 17:05', `Read the broker's order status for tranche 3: filled, partly filled or expired. Report to the owner, and tell ${A.books} what to book.`],
    report: ['Tranche 3 placed', `The limit order is in: buy EUR with ${eur[0]} at 1.0820 or better, about ${eur[1]} if it fills, good until 17:00.\n\n- I released the lock \`broker\`.\n- My wake \`fill-check\` reads the order at 17:05 and reports to you.\n- If it does not fill, it expires and nothing else happens.`],
  });
  const FULL = tranche('full size', ['$8,000', '€7,393.72']);
  const follow = {
    ask_582a91cf2994e01b0893: {
      approve: TWO,
      '2 boards first': TWO,
      'all 6 today': {
        seconds: 14,
        send: [
          [A.logger, 'An update at 13:00', 'The owner approved model 0.9 for all 6 garden boards; I send it at 13:00. Tell me if your sun forecast changes before then.'],
          [A.blog, 'Model 0.9 is on the boards', 'For the post: 0.9 goes on all 6 garden boards today at 13:00. The owl numbers are in eval/0.9.md.'],
        ],
        wake: ['board-update', 'at 13:00', 'Send model 0.9 to all 6 garden boards while their batteries are full; release the lock garden-boards when all confirm, and tell the owner.'],
        report: ['Model 0.9: all 6 boards today', 'All 6 garden boards get 0.9 at 13:00, while the sun keeps the batteries full. A board that fails to start it goes back to 0.8 by itself.\n\n- My wake `board-update` sends it at 13:00.\n- I keep the lock `garden-boards` until every board confirms.'],
      },
      reject: {
        seconds: 8,
        wake: ['ask-again', 'at 08:30', 'Ask the owner again about model 0.9 on the garden boards, with a fourth night of numbers from board 3.'],
        report: ['The boards stay on 0.8', 'Understood. The 6 boards stay on 0.8, and board 3 runs 0.9 beside it for another night; I keep the lock `garden-boards`. I ask again tomorrow at 08:30, with a fourth night of numbers.'],
      },
    },
    ask_91e32a0c951ea0be7ebe: {
      approve: {
        seconds: 14,
        send: [
          [A.chief, 'Papers sent', 'The owner allowed it. The papers went to the accountant with the 14 statements; I file her answer when it comes.'],
          [A.taxes, 'Papers sent', 'The accountant has the papers for both returns now; her questions come to you.'],
        ],
      },
      reject: { seconds: 8, send: [[A.chief, 'Papers: nothing sent', 'The owner rejected the send. Nothing went out; the draft stays in drafts/accountant-papers.md.']] },
    },
    ask_28be34ab86df00aca6a8: {
      answer: {
        seconds: 18,
        send: [
          [A.chief, 'Estimated tax', 'The owner answered: {said}. I do it that way, and it goes in the books.'],
          [A.books, 'Estimated tax', 'The owner answered: {said}. Book it in the year of the move, under taxes.'],
        ],
      },
    },
    ask_9ff4b9e706fdc094c914: {
      approve: FULL,
      'full size': FULL,
      'half size': tranche('half size', ['$4,000', '€3,696.86']),
      reject: {
        seconds: 8,
        wake: ['next-tranche', 'in 2d', 'Write the plan for tranche 3 again with the new rate, and ask the owner; place nothing without a yes.'],
        report: ['No tranche today', 'Understood: no order goes out today. I keep the lock `broker` until 12:30 for read-only checks, and ask again on Wednesday with the new rate.'],
      },
    },
  };

  // ------------------------------------ the story on the data's own messages
  const overrides = [
    // the Monday morning
    { from: A.chief, to: 'owner', nth: 0, subject: 'Morning briefing', text: BRIEF },
    { from: A.watch, to: 'owner', nth: 0, subject: 'What moved since yesterday', text: WATCHED },
    { from: A.fx, to: 'owner', nth: 0, subject: 'Tranche 3: the plan', text: FX_PLAN },
    { from: A.watch, to: A.fx, nth: 0, subject: 'For the desk', text: "The bank feed: tranche 2 reached the euro account on Friday, €7,361.06, and the broker's fee came off, $19.20. Nothing else for the desk." },
    { from: A.sched, to: A.chief, nth: 0, subject: 'The first day', text: "The owner's first day at the lab is the Monday after the move, 09:00. Payroll needs a euro account number before then." },
    { from: A.chief, to: A.fx, nth: 7, subject: 'Payroll', text: "The lab's payroll needs the euro account number before the first salary. Put it on the desk's list." },
    { from: A.chief, to: A.fx, nth: 0, subject: 'Tranche 3 in the briefing', text: "Tranche 3 is today: one line for the owner's briefing, with the limit, by 06:00." },
    // the night: what of the hardware to ship, sell or buy again abroad?
    { from: A.chief, to: A.solarLead, nth: 2, subject: 'The hardware and the move', text: "The movers want the inventory by Wednesday. The owner's hardware is on it: the balcony solar kit and battery, chirp's 6 garden boards, the radio gateway. What ships, what gets sold, what gets bought again in Vallmora?" },
    { from: A.chief, to: A.solarLead, nth: 1, subject: 'Prices in euros', text: `${A.fxResearch} can price things in euros, with the tax there.` },
    { from: A.chief, to: A.solarLead, nth: 0, subject: 'By 06:00', text: 'Whatever you find: one paragraph for the owner by 06:00. The briefing is at 08:00.' },
    { from: A.solarLead, to: A.chief, nth: 1, subject: 'Not a quick answer', text: `Not a quick answer: the voltage, the plugs and the radio band all differ there. I start ${A.ship} now, with a builder for the inventory; a report reaches the owner by 05:00.`, answer: 'Good. It goes first in the briefing.' },
    { from: A.solarLead, to: A.chief, nth: 0, subject: 'Research started', text: `${A.ship} started at 03:05, with a builder for the inventory.` },
    { from: A.solarLead, to: A.ship, nth: 0, subject: "Tonight's question", text: `For the movers' inventory: what do we ship, sell or buy again in Vallmora? The solar kit and battery (230 V there, other plugs), chirp's 6 garden boards (868 MHz there), the radio gateway. Price it in euros with ${A.fxResearch}; the owner decides.` },
    { from: A.ship, to: A.fxResearch, nth: 2, subject: 'Prices in euros', text: 'Can you price these in euros, with the tax there: a 400 W balcony inverter for 230 V, a 1 kWh battery, 6 radio modules for 868 MHz, a 12 V supply?', answer: 'At 1.0846 and 21% tax: inverter €189, battery €349, radios €84, supply €24. The table is in money/fx/research/kit-eur.csv.' },
    { from: A.fxResearch, to: A.fx, nth: 3, subject: 'A night question', text: `${A.ship} asked me to price the owner's hardware in euros. I answer it before the 05:30 plan.`, answer: 'Fine; the tranche plan comes first.' },
    { from: A.ship, to: 'owner', nth: 1, subject: 'Shipping: started', text: `${A.solarLead} started this research at 03:05: what of your hardware to ship, sell or buy again in Vallmora, for the movers' inventory. A report comes by 05:00.` },
    { from: A.ship, to: A.solarLead, nth: 0, subject: 'First numbers', text: "First numbers: the panels and the battery ship; the 120 V inverter gets sold here and a 230 V one bought there, €189; the garden boards' radios change, €84. Shipping costs nothing extra in the container.", answer: `Good. I ask ${A.gateway} what it needs there.` },
    { from: A.solarLead, to: A.gateway, nth: 0, subject: 'The gateway abroad', text: 'The movers want the inventory: what does the gateway need to work in Vallmora?', answer: 'A new frequency, 144.80 MHz, and a permit to transmit there, which is in the works. The hardware ships as it is.' },
    { from: A.fxResearch, to: A.ship, nth: 1, subject: 'The rate tonight', text: 'For your prices: the latest rate is 1.0846, and the tax there is 21%.' },
    { from: A.fxResearch, to: A.chief, nth: 0, subject: 'Night note', text: `I priced the owner's hardware in euros for ${A.ship}. Nothing changes for the tranches.` },
    { from: A.fxResearch, to: A.fx, nth: 2, subject: 'One more euro cost', text: 'The hardware to buy again in Vallmora comes to about €255. It fits in the €6,000 the plan keeps for the first month.' },
    { from: A.fxResearch, to: A.helpDesk, nth: 0, subject: 'Two questions', text: "For the owner: which day does the lab pay salaries, and can staff order radio modules through the lab's supplier?", answer: "Salaries on the 25th. Staff can order through the lab's supplier from the first day: 868 MHz modules are €9 each, tax included." },
    { from: A.fxResearch, to: A.ship, nth: 0, subject: 'The lab sells radios', text: "The lab's help desk says staff can buy 868 MHz radio modules at €9 each from the first day." },
    { from: A.ship, to: 'owner', nth: 0, subject: 'Shipping: first numbers', text: `Ship: the panels, the battery, the garden boards and the gateway. Sell here: the 120 V inverter, about $140. Buy there: a 230 V inverter (€189) and 6 radio modules through the lab (€54). ${A.proto} builds the inventory now.` },
    { from: A.ship, to: A.fxResearch, nth: 1, subject: 'Radios through the lab', text: 'Then the 6 radio modules cost €54 through the lab, not €84. Does the lab sell inverters too?', answer: 'No: the lab does not stock inverters. €189 stays.' },
    { from: A.ship, to: A.fxResearch, nth: 0, subject: 'In dollars', text: 'Last one: €243 in dollars at the latest rate?', answer: '$263.56, at 1.0846.' },
    { from: A.fxResearch, to: A.fx, nth: 1, subject: 'The first salary', text: 'The lab pays salaries on the 25th: the first euro salary comes 4 weeks after the move. The plan keeps €6,000 in euros for the first month.' },
    { from: A.proto, to: A.chief, nth: 0, subject: 'Shipping: the inventory', text: `${A.ship} handed me the inventory. The report reaches the owner at 05:00.` },
    { from: A.proto, to: A.solarLead, nth: 0, subject: 'Taking over the inventory', text: `Taking over from ${A.ship}: I build the movers' inventory, with a cost for each item: ship, sell or buy again.` },
    { from: A.proto, to: A.fxResearch, nth: 1, subject: 'The inverter', text: 'What does the owner get for the 120 V inverter here, and what would keeping it cost there?' },
    { from: A.fxResearch, to: A.proto, nth: 0, subject: 'Re: The inverter', text: 'Sold here: about $140. Kept: it needs a transformer there, about €60, and loses 8% of the power to it. Sell it.' },
    { from: A.proto, to: A.fxResearch, nth: 0, subject: 'Sold here', text: 'Thanks: the inverter gets sold here, and a 230 V one bought there.' },
    { from: A.fxResearch, to: A.fx, nth: 0, subject: 'Nothing changes', text: 'Nothing from the night changes tranche 3: the limit stays at 1.0820.' },
    { from: A.proto, to: A.helpDesk, nth: 0, subject: 'Storage and a spot', text: "For the owner after the move: can the lab store 6 garden boards and a radio gateway for 2 weeks, until the flat is ready? And is there a spot in the lab's garden for 3 of the boards, with power?", answer: 'Yes to both: the store room by the workshop has a free shelf, and the meadow by the pond has power and Wi-Fi. The audio lead would like the clips too.' },
    { from: A.proto, to: 'owner', nth: 0, subject: 'Shipping: the inventory', text: INVENTORY },
    // midnight: model 0.9 for the garden boards, and the sun
    { from: A.model, to: A.logger, nth: 0, subject: 'Sun for an update', text: 'If the owner agrees, model 0.9 goes on the garden boards today at 13:00. Will their batteries be full by then?' },
    { from: A.logger, to: A.model, nth: 0, subject: 'Sun today', text: "The forecast: clear from 10:00 to 15:00. On the last clear day the balcony panels were at full output by 10:30; the boards' panels should be full by noon." },
    { from: A.model, to: 'owner', nth: 1, subject: 'Board 3: night 3', text: MODEL_NIGHT },
    { from: A.model, to: 'owner', nth: 0, subject: '0.9 is ready for the boards', text: MODEL_READY },
    { from: A.model, to: A.fx, nth: 0, subject: 'A euro cost for the hardware', text: `${A.solarLead} may need a few hundred euros for the hardware after the move; the number comes tonight.` },
    { from: A.logger, to: A.sightings, nth: 0, subject: 'Weather for your map', text: "For your sightings map: the owner's balcony logs sun and temperature every 10 minutes. The last 7 days are attached, if the map wants the weather beside the sightings." },
    { from: A.logger, to: 'owner', nth: 0, subject: 'A week on the balcony', text: 'Last week the balcony panels made 9.4 kWh, and the battery covered the evenings on 5 of 7 days. Shall the logger keep every reading until the move?', answer: 'Yes, until the move.' },
    // the weekend: the radio gateway
    { from: A.gateway, to: 'owner', nth: 3, subject: 'The gateway is up', text: 'The packet-radio gateway runs on the balcony battery since 19:40: 212 packets relayed in the first hour, on 144.39 MHz.' },
    { from: A.gateway, to: 'owner', nth: 2, subject: 'All night?', text: 'The gateway draws 2.1 W; the solar battery holds it for 3 days without sun. Shall it stay on through the night?', answer: 'Yes, and switch it off below 30% charge.' },
    { from: A.gateway, to: 'owner', nth: 1, subject: 'Night one', text: 'Night one: 1,412 packets relayed, the battery at 64% at dawn, no restart.' },
    { from: A.gateway, to: 'owner', nth: 0, subject: 'Transmitting abroad', text: 'After the move the gateway needs another frequency there, 144.80 MHz, and your license needs a permit there before it transmits. Shall I find out how to get it?', answer: 'Yes, find out.' },
  ];

  // ------------------------------------------------- Autocode's notices
  const notices = [
    ['m_d28ed41f794faba8bfa4', at('08:02'), 'autocode', A.chief, `result of run ${RUN('weekly-costs', '08:00')} ($0.11)`, COSTS, 'processed', 'prompt'],
    ['m_29586a2746bb0b80af76', at('06:37'), 'autocode', A.model, `result of run ${RUN('nightly-eval', '06:30')} ($0.38)`, EVAL, 'processed', 'prompt'],
    ['m_3090f4f5875fe7db3995', at('05:30'), 'autocode', A.fx, 'lock "broker" granted', 'You hold "broker" until 12:30. Renew it before then, or release it when you are done.', 'processed', 'steer'],
    ['m_335239a4b12e711b43cd', at('03:44'), 'autocode', A.proto, 'lock "workstation" granted', 'You hold "workstation" (2 of 2 places) until 09:44. Renew it before then, or release it when you are done.', 'processed', 'steer'],
    ['m_f6ecf4d09260301ab42d', at('23:27', 1), 'autocode', A.model, `result of run ${RUN(`${A.model}:review`, '23:20', 1)} ($1.24)`, REVIEW, 'processed', 'prompt'],
  ];

  const locks = [
    // the boards' update channel: one update at a time
    { name: 'garden-boards', max: 1, holders: [{ agent: A.model, expires: at('13:30') }], queue: [] },
    // two heavy jobs at a time on the workstation
    { name: 'workstation', max: 2, holders: [{ agent: A.model, expires: at('11:40') }, { agent: A.proto, expires: at('09:44') }], queue: [] },
    // one agent at a time talks to the broker
    { name: 'broker', max: 1, holders: [{ agent: A.fx, expires: at('12:30') }], queue: [{ position: 1, agent: A.books, since: at('02:10', 1) }] },
  ];

  // ------------------------------------------------------------ the wakes
  const going = (file, by) => ['keep-going', `Open items remain in ${file}: go on with the next one.`, `grep -q '^- \\[ \\]' ${file}`, null, by];
  const wakes = {
    [A.dispatch]: [
      going('dispatch/todo.md', A.dispatch),
      ['board', 'Something changed on the board: a new request, a night slot that freed up, an upload the lab asked for. Sort it and pass it on.', 'scripts/board-moved.sh', '2m', 'owner'],
    ],
    [A.proto]: [
      going('research/shipping/todo.md', A.proto),
      ['lab-storage', `The lab's help desk answered about storage and a spot in its garden: add it to the inventory for ${A.solarLead}.`, null, null, A.proto],
    ],
    [A.mail]: [
      ['replied', `A reply came to a mail you drafted: file it, and tell ${A.chief} if it needs the owner.`, 'scripts/replied.sh', null, A.mail],
      ['accountant', 'If the papers for the accountant went out, ask her office when it opens at 09:00 whether she has all 14 statements.', null, null, A.chief],
      ['school-forms', 'If the owner signed the transfer forms (forms/school-transfer.pdf), draft the mail to the school in Vallmora for the owner to send.', null, null, A.mail],
    ],
    [A.watch]: [
      ['morning-sweep', "The night in the watched sources: the mail, the bank feed, the broker's statements, the school portals and the movers. File what is new, tell each agent what moved for it, and send the owner a short digest.", 'scripts/moved.sh', '2m', 'owner'],
      ['hourly', 'Something moved in a watched source during the day: fetch it, file it, and tell the agent it is for. Ask nobody; send nothing.', 'scripts/moved.sh', '2m', 'owner'],
    ],
    [A.chief]: [
      ['morning-briefing', 'Brief the owner: what is due today and tomorrow, what is slipping, the money, how the move stands, and what happened since the last briefing. Read the stores; fetch nothing.', 'scripts/anything-new.sh', null, 'owner'],
      ['month', "The month's first day: the bills, the books, the move budget, what renews, what each agent cost. One report to the owner.", 'scripts/month-ready.sh', null, 'owner'],
      ['weekly-review', 'Sunday evening: the week in review and the week ahead, for the family, the money and the move. One report to the owner; each agent gets its part.', 'scripts/anything-new.sh', null, 'owner'],
    ],
    [A.fx]: [
      ['morning-plan', "Before the owner's day: the rate, the tranche plan and any open order. On a tranche day, write the plan for the owner and ask for the order; place nothing without a yes.", 'scripts/fx-plan.sh', null, A.fx],
    ],
    [A.fxWatch]: [
      ['rate', `The USD to EUR rate at 05:30: tell ${A.fx} if it moved more than 0.3% since yesterday, or crossed the limit of an open order. Trade nothing.`, 'scripts/rate-moved.sh', '2m', A.fx],
      ['week-note', `Sunday's note for ${A.fx}: the week's high, low and close, the tranches done, and what is left to convert.`, 'scripts/any-week.sh', '2m', A.fx],
    ],
    [A.model]: [going('notes/todo.md', 'owner')],
    [A.blog]: [
      ['comments', 'New comments or mentions of the last post: answer what needs an answer, and collect the questions for the next post.', 'scripts/new-comments.sh', null, A.blog],
      ['publish', `Publish the post on model 0.9 if the owner approved the draft (blog/drafts/0.9.md), and tell ${A.model}.`, null, null, A.blog],
    ],
    [A.gateway]: [going('radio/todo.md', A.gateway)],
    [A.solarLead]: [going('solar/plan.md', A.solarLead)],
  };

  // ------------------------------------------------------------- the jobs
  const HAIKU = 'anthropic/claude-haiku-5-5';
  const SONNET = 'anthropic/claude-sonnet-5-5';
  const OPUS = 'anthropic/claude-opus-5-5';
  const jobs = [
    { name: 'backup-check', description: "Checks last night's backups: recordings, models, papers", near: A.dispatch, model: HAIKU,
      prompt: "Verify last night's backups of the recordings, the labels and the models, and of the family's papers: checksums, then a test restore of the smallest. Report sizes, what is new, and anything that failed.",
      trigger: 'cron "0 4 * * *"', to: A.dispatch, timeout: '10m', run_usd: 0.5 },
    { name: 'nightly-eval', description: 'Scores the newest checkpoint on the evaluation set', near: A.model, model: SONNET, variant: 'medium',
      prompt: 'Evaluate the newest checkpoint on the 1,200-call evaluation set: overall, per family (warblers, finches, owls, thrushes), and the 10 worst confusions. Compare it with the model on the garden boards. Change nothing.',
      trigger: 'cron "30 6 * * *"', to: A.model, timeout: '20m', run_usd: 1 },
    { name: 'weekly-costs', description: 'What each agent spent last week, and on what', near: A.chief, model: HAIKU,
      prompt: 'Run `autocode costs --days 7`. Write a short summary: who spent what, which wakes cost the most, and one suggestion to spend less.',
      trigger: 'cron "0 8 * * 1"', to: A.chief, timeout: '10m', run_usd: 0.5 },
    { name: 'month-end-close', description: "Closes last month's books", near: A.books, model: SONNET, variant: 'medium',
      prompt: "Close last month's books: match every bank, card and broker line to a receipt, a bill or a transfer between own accounts; list what matches nothing, with the date and the payee as printed; total the month by category. Change nothing at the bank or the broker.",
      trigger: 'cron "0 7 1 * *"', to: A.books, timeout: '20m', run_usd: 1 },
    { name: `${A.model}:review`, description: 'Reviews one change to the training code with fresh eyes', near: A.model, model: OPUS, variant: 'high',
      prompt: 'Review the change to the training code named in the text below as a careful stranger would: correctness first, then the evaluation, then the tests. One verdict line, then findings with file and line.',
      trigger: 'fire-only', to: A.model, timeout: '20m', run_usd: 3, by: A.model },
  ];
  const runs = [
    ['weekly-costs', ms('08:00'), 2, 'schedule', 'succeeded', 0.11, COSTS, null, false, null],
    ['nightly-eval', ms('06:30'), 6, 'schedule', 'succeeded', 0.38, EVAL, null, false, null],
    ['nightly-eval', ms('06:30', 1), 7, 'schedule', 'succeeded', 0.41,
      'Run 44, epoch 38: 91.0% of the calls right (0.8: 88.3%). Owls 83%. Nothing else moved by more than a point.', null, false, null],
    ['nightly-eval', ms('06:30', 2), 6, 'schedule', 'succeeded', 0.36,
      'Run 43, final: 90.1% (0.8: 88.3%). Owls 79%, thrushes 90%. The owl weight helps; run 44 doubles it.', null, false, null],
    [`${A.model}:review`, ms('23:20', 1), 7, A.model, 'succeeded', 1.24, REVIEW, null, false, 'train/weights.py: the owl weight'],
    [`${A.model}:review`, ms('16:05', 4), 6, A.model, 'succeeded', 0.97,
      'Approve. The 3-second clip window is right for owls and leaves the warblers unchanged in the evaluation. One nit: data/clips.py:88 has a magic number.', null, false, 'data/clips.py: the 3-second window'],
  ];
  const runResults = {
    'backup-check': [
      BACKUP,
      'All 3 backups verify. 1,980 new clips; nothing else changed.',
      "All 3 backups verify. The models folder grew 1.2 GB: run 44's checkpoints.",
    ],
    'month-end-close': [
      "Last month is closed: 214 lines, 208 matched. 6 match nothing: 4 card payments without a receipt ($61.40 in all) and 2 broker fees ($38.40) that belong to the tranches. Spent: $4,912.30, of which $1,240.00 for the move.",
    ],
  };
  const runNotes = {
    'backup-check': 'All 3 backups verify. Nothing changed since the run at 04:00.',
    'nightly-eval': 'No new checkpoint since 06:30: the numbers are the same, 91.2% overall.',
    'weekly-costs': `So far this week: nothing unusual; ${spent[0][0]} spent the most.`,
    'month-end-close': 'This month so far: 61 lines, 58 matched; 3 card payments wait for their receipts.',
    [`${A.model}:review`]: 'Approve. The change does what it says, and the evaluation covers it. One nit is in the review notes.',
  };

  return {
    describe,
    doing: DOING,
    talk: TALK,
    topic,
    more: (x, m) => ({ hour: new Date(m.t).getHours(), minute: new Date(m.t).getMinutes(), story: story(x, m) }),
    inbox,
    follow,
    overrides,
    notices,
    locks,
    wakes,
    jobs,
    runs,
    runResults,
    runNotes,
    settings: {
      server: { 'agent.expire_after': '30d', 'server.host_expire_after': '7d' },
      rules: [
        { match: 'otto:mail,otto:watch,otto:money:books,otto:money:bills,otto:money:taxes', values: { 'agent.permission_mode': `agent:${A.chief}` } },
        { match: 'otto:money:fx*', values: { 'agent.permission_mode': 'ask' } },
        { match: 'chirp:*,solar:*,research:*', values: { 'agent.question_mode': 'auto_answer' } },
        { match: 'research:*', values: { 'agent.expire_after': '2d' } },
      ],
      agents: [{ agent: A.model, key: 'agent.job_mode', value: 'allow' }],
    },
    examples: { group: 'otto:*', agent: A.chief, leaf: 'chief' },
    // the busiest agent works with the owner; two agents use subagents
    shares: { [A.model]: { owner: 0.34 } },
    subagents: { [A.model]: 0.16, [A.chief]: 0.09 },
    /*
     * The model fallback (1.5.0): each model's substitute, the same model
     * through another provider where there is one. Since 08:52 the Anthropic API answers
     * "overloaded": chirp:blog's turns failed 3 times in a row there, so it
     * went on with the same model on Bedrock, and Autocode marked the model
     * down (the alert in the Inbox). The other agents on it move at their
     * first failed turn.
     */
    fallback: {
      // no chain comes back to where it began (the server refuses one)
      rows: [
        { model: 'amazon-bedrock/claude-opus-5-5', substitute: 'amazon-bedrock/claude-sonnet-5-5', shift: -1 },
        { model: 'anthropic/claude-opus-5-5', substitute: 'amazon-bedrock/claude-opus-5-5', shift: 0 },
        { model: 'claude-agent/fable', substitute: 'amazon-bedrock/claude-opus-5-5', shift: 0, effort: 'high' },
        { model: 'openai/gpt-5', substitute: 'anthropic/claude-sonnet-5-5', shift: -1 },
      ],
      down: {
        model: 'anthropic/claude-opus-5-5', error: 'provider.overloaded', agent: A.blog,
        fails: [at('08:52:14'), at('08:53:31'), at('08:54:47')],
      },
    },
    goneModels: {
      [A.ship]: ['claude-agent/fable', 'xhigh'],
      [A.bank]: ['amazon-bedrock/claude-opus-5-5', 'high'],
      [A.pension]: ['amazon-bedrock/claude-opus-5-5', 'high'],
      [A.rates]: ['anthropic/claude-opus-5-5', 'xhigh'],
      [A.import]: ['amazon-bedrock/claude-opus-5-5', 'high'],
      [A.receipts]: ['amazon-bedrock/claude-opus-5-5', 'high'],
      [A.backtest]: ['anthropic/claude-opus-5-5', 'high'],
      [A.broker]: ['anthropic/claude-opus-5-5', 'high'],
    },
  };
};
