/*
 * The Costs page (tier 0g; the owner, 2026-11-08): every registered agent's
 * spend today and in total, its daily cap with the share used, and its last
 * 7 days as a bar per day right after it, each day's value on hover (the
 * owner, 2026-11-09, in place of Left Today; its context is on the Agents
 * tab), refreshed every 5 s (one
 * refresh at a time) so it follows each model step, with when the data was
 * read. Agent IDs link to
 * the Agents page. Unregistered agents with spend show too, marked; the Agent
 * filter (an ID pattern, kept in the address) applies a second after the last
 * key; a totals row adds up what is listed (the owner, 2026-11-08). The
 * agent a link led to (?agent=, the Agents tab's Spend) is highlighted. The
 * Unregistered box (on by default) shows the gone agents, whose IDs lead to
 * the Agents tab with its own box on; "X days" makes Total and the totals
 * the last X days (empty: all time). By kind and by cause (1.1.0-rc7): a
 * Split bar per agent (cache writes, cache reads, input, output, and what
 * could not be split, of the period's spend) with its dollars on hover.
 * Two buttons per agent (1.2.0; the owner, 2026-11-28: "split detauls into
 * 2 buttons - Days and Turns"; it was one, Details): Days opens the
 * period's days, each with its turns, its own Split bar and of which how
 * much was reload, warming, the Subagents' and the job runs'; Turns opens
 * what started the agent's turns, each cause with its share and its bar.
 * One is open at a time.
 */

import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FILTER_DELAY_MS } from '../agents/agents-page';
import {
  type AgentCost,
  Api,
  type CostCause,
  type CostDay,
  type CostDayRow,
  type CostDays,
  type CostSplit,
  type CostsView,
  errorText,
} from '../api';
import { clockText, dayText, dotClass } from '../format';
import { AgentId } from '../breaks';
import { costText } from '../jobs/jobs-page';
import { AgentLink, highlightParam, scrollToHighlight } from '../links';
import { contains } from '../filter';
import { Latest } from '../latest';
import { MoreRow, Paged, paged } from '../more';
import { SortHead, Sorting } from '../sort';
import { Updated } from '../updated';

// The page follows each model step: a refresh every 5 s.
export const COSTS_REFRESH_MS = 5000;

// A share as a percentage to a tenth ('' for none).
export function shareText(share: number | null): string {
  return share === null ? '' : `${share.toFixed(1)}%`;
}

// Tokens with separators.
export function tokensText(n: number): string {
  return n.toLocaleString('en-US');
}

// A bar of Last 7 Days: its day, spend and height (a percentage of the top
// day, to a tenth; 0 when nothing was spent).
export interface WeekBar extends CostDay {
  height: number;
}

export function weekBars(week: CostDay[]): WeekBar[] {
  const top = Math.max(0, ...week.map((d) => d.usd));
  return week.map((d) => ({
    ...d,
    height: top > 0 ? Math.round((d.usd / top) * 1000) / 10 : 0,
  }));
}

// What a Split bar is drawn from: an agent's split, a day's, a cause's.
export type Kinds = Pick<
  CostSplit,
  'usd' | 'cache_write_usd' | 'cache_read_usd' | 'input_usd' | 'output_usd'
>;

// A part of a split: its key (the bar's segment), what it is called, its
// dollars and its share of the split's dollars (a percentage to a tenth).
export interface SplitPart {
  key: 'write' | 'read' | 'input' | 'output' | 'rest';
  label: string;
  usd: number;
  share: number;
}

/*
 * A split's parts for its bar (1.1.0-rc7): cache writes, cache reads, new
 * input and output, then what could not be split when that is a cent or
 * more; none for a split without dollars (and for an older server's row).
 */
export function splitParts(s: Kinds | null | undefined): SplitPart[] {
  if (!s || !(s.usd > 0)) return [];
  const share = (usd: number) => Math.round((usd / s.usd) * 1000) / 10;
  const kinds: [SplitPart['key'], string, number][] = [
    ['write', 'Cache Writes', s.cache_write_usd],
    ['read', 'Cache Reads', s.cache_read_usd],
    ['input', 'Input', s.input_usd],
    ['output', 'Output', s.output_usd],
  ];
  const rest = Math.max(0, s.usd - kinds.reduce((n, k) => n + k[2], 0));
  // what no kind has (the owner, 2026-11-27: it was called Not Split)
  if (rest >= 0.005) kinds.push(['rest', 'Uncategorized', rest]);
  return kinds.map(([key, label, usd]) => ({
    key,
    label,
    usd,
    share: share(usd),
  }));
}

// A share as a whole percentage.
export function percentText(share: number): string {
  return `${Math.round(share)}%`;
}

// What started a turn, as the page calls each cause.
const CAUSES: Record<string, string> = {
  wake: 'Wake',
  message: 'Message',
  owner: 'Owner',
  compaction: 'Compaction',
  job: 'Job Result',
  ask: 'Ask',
  retry: 'Retry',
  run: 'Job Runs',
  earlier: 'Before Registration',
  // what a session spends between its turns (1.1.2)
  warming: 'Cache Warming',
  other: 'Other',
};
export function causeText(cause: string): string {
  return CAUSES[cause] ?? cause;
}

/*
 * The turns a cause's row shows. Cache warming starts no turn of the
 * agent's: its row shows its requests there (the owner, 2026-11-28: "its ok
 * if we show number of warming requests as turns"), and so the dollars a
 * request under Per Turn. The split's own turns stay the agent's.
 */
export function causeTurns(c: CostCause): number {
  return c.cause === 'warming' ? c.steps : c.turns;
}

/*
 * Whether a day's split says anything (1.2.0). A day from before the split
 * was kept, and an older server's day, has spend and steps only: its other
 * cells are dashes.
 */
export function splitKnown(d: CostDayRow): boolean {
  return !!d.split && (d.split.usd > 0 || d.split.turns > 0 || d.usd === 0);
}

/*
 * The days of a period: the last `period` days up to the server's day
 * `today` (YYYY-MM-DD), today included; every day for all time.
 */
export function periodDays(
  days: readonly CostDayRow[],
  today: string,
  period: number | null | undefined,
): CostDayRow[] {
  if (!period) return [...days];
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - (period - 1) * 864e5)
    .toISOString()
    .slice(0, 10);
  return days.filter((d) => d.day >= from);
}

// The days of several agents added up by day, oldest first.
export function weekTotals(weeks: CostDay[][]): CostDay[] {
  const sum = new Map<string, number>();
  for (const d of weeks.flat()) sum.set(d.day, (sum.get(d.day) ?? 0) + d.usd);
  return [...sum.keys()]
    .sort()
    .map((day) => ({ day, usd: Math.round(sum.get(day)! * 1e6) / 1e6 }));
}

// Several splits added up (the totals row): none when no row has one.
export function splitSum(
  splits: (CostSplit | undefined)[],
): CostSplit | undefined {
  const known = splits.filter((s): s is CostSplit => !!s);
  if (!known.length) return undefined;
  const keys = Object.keys(known[0]) as (keyof CostSplit)[];
  const sum = {} as CostSplit;
  for (const key of keys)
    sum[key] =
      Math.round(known.reduce((n, s) => n + (s[key] ?? 0), 0) * 1e6) / 1e6;
  return sum;
}

@Component({
  selector: 'app-costs-page',
  imports: [
    AgentId,
    AgentLink,
    MoreRow,
    NgTemplateOutlet,
    RouterLink,
    SortHead,
    Updated,
  ],
  templateUrl: './costs-page.html',
})
export class CostsPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  // The agent a link led to (the Agents tab's Spend), highlighted.
  protected readonly target = highlightParam('agent');

  // The filter in the address, and as typed.
  protected readonly match = signal('');
  protected readonly pattern = signal('');
  // The days Total counts back, in the address and as typed (the owner,
  // 2026-11-08: empty is all time).
  protected readonly days = signal('');
  protected readonly daysTyped = signal('');
  // The agents that unregistered too (on by default here).
  protected readonly showGone = signal(true);
  // What is listed, and its totals (the gone ones only with the box).
  // A job's row is not a gone agent: it stays with the box off.
  protected readonly rows = computed(() =>
    (this.view()?.agents ?? []).filter(
      (a) => a.registered || !!a.job || this.showGone(),
    ),
  );

  // How much of a spend was the agent's runs' (the owner, 2026-11-09).
  protected runsTip(usd: number | undefined): string | null {
    return usd && usd > 0 ? `${costText(usd)} of it its runs` : null;
  }
  // at most 25 rows, then "..."; the agent a link led to always shows (the
  // owner, 2026-11-09)
  protected readonly paging = new Paged();
  // by a heading (the owner, 2026-11-17): agents have no date, so by Agent;
  // an agent's days by Day, newest first
  protected readonly sorting = new Sorting<AgentCost>('costs', {
    columns: {
      agent: { text: (a) => a.agent },
      status: { text: (a) => a.status },
      today: { number: (a) => a.today_usd },
      cap: { number: (a) => (a.daily_usd === 'off' ? null : a.daily_usd) },
      total: { number: (a) => a.total_usd },
    },
    by: 'agent',
  });
  // what started the turns, largest first as the server lists them
  protected readonly causeSorting = new Sorting<CostCause>('cost-causes', {
    columns: {
      cause: { text: (c) => causeText(c.cause) },
      turns: { number: (c) => causeTurns(c) },
      usd: { number: (c) => c.usd },
      turn: {
        number: (c) => (causeTurns(c) > 0 ? c.usd / causeTurns(c) : null),
      },
      reload: { number: (c) => c.reload_usd },
      subagents: { number: (c) => c.subagents_usd },
      // a share is its dollars of the same sum
      share: { number: (c) => c.usd },
    },
    by: 'usd',
  });
  // a day's own numbers; one without a split has none of the split's
  protected readonly daySorting = new Sorting<CostDayRow>('cost-days', {
    columns: {
      day: { text: (d) => d.day, first: 'desc' },
      usd: { number: (d) => d.usd },
      steps: { number: (d) => d.steps },
      turns: { number: (d) => (splitKnown(d) ? d.split!.turns : null) },
      reload: { number: (d) => (splitKnown(d) ? d.split!.reload_usd : null) },
      warming: {
        number: (d) => (splitKnown(d) ? (d.split!.warming_usd ?? 0) : null),
      },
      subagents: {
        number: (d) => (splitKnown(d) ? d.split!.subagents_usd : null),
      },
      runs: {
        number: (d) => (splitKnown(d) ? (d.split!.runs_usd ?? 0) : null),
      },
    },
    by: 'day',
  });
  protected readonly page = computed(() =>
    paged(
      this.sorting.sort(this.rows()),
      this.paging.count('costs'),
      (a) => a.agent === this.target(),
    ),
  );
  // The period's days of the open agent, sorted, at most 25 and "...".
  protected dayRows(d: CostDays) {
    return paged(
      this.daySorting.sort(periodDays(d.days, d.day, d.period_days)),
      this.paging.count('days'),
    );
  }
  protected causeRows(causes: readonly CostCause[]) {
    return this.causeSorting.sort(causes);
  }
  /*
   * What the period spent that no cause covers (1.2.2; the owner,
   * 2026-11-29: "yes on last row"): what started a turn is recorded since
   * 1.1.0-rc7, so an older day's spend has a total and no cause. The Turns
   * table ends with a row for it; 0 when the causes cover the period.
   */
  protected unrecorded(d: CostDays): number {
    // over all time the agent's own total: only the last days are kept
    // (server.history_days), and the causes of all time are not cut (the
    // review)
    const spent = d.period_days
      ? periodDays(d.days, d.day, d.period_days).reduce((n, x) => n + x.usd, 0)
      : (d.cost?.total_usd ?? 0);
    const known = (d.causes ?? []).reduce((n, x) => n + x.usd, 0);
    return spent - known >= 0.005 ? spent - known : 0;
  }
  // A row's share of the dollars of the table's rows, the last one's
  // among them ('' with none).
  protected causeShare(usd: number, d: CostDays): string {
    const sum =
      (d.causes ?? []).reduce((n, x) => n + x.usd, 0) + this.unrecorded(d);
    return sum > 0 ? shareText(Math.round((usd / sum) * 1000) / 10) : '';
  }
  // Why the Days table is empty: nothing kept, or nothing in the period.
  protected noDays(d: CostDays, agent: string): string {
    const n = d.period_days;
    return (
      `No spend kept for ${agent}` +
      (!n ? '' : n === 1 ? ' in the last day' : ` in the last ${n} days`) +
      '.'
    );
  }
  protected readonly totals = computed(() => {
    const rows = this.rows();
    const sum = (key: 'today_usd' | 'total_usd') =>
      Math.round(rows.reduce((n, a) => n + a[key], 0) * 1e6) / 1e6;
    return {
      agents: rows.length,
      today_usd: sum('today_usd'),
      total_usd: sum('total_usd'),
      week: weekBars(weekTotals(rows.map((a) => a.week))),
      split: splitSum(rows.map((a) => a.split)),
    };
  });

  protected readonly view = signal<CostsView | null>(null);
  protected readonly error = signal('');
  protected readonly updatedAt = signal<number | null>(null);
  // The agent whose table is open, which of the two (Days, Turns), and
  // its numbers once loaded.
  protected readonly open = signal<string | null>(null);
  protected readonly shown = signal<'days' | 'turns'>('days');
  protected readonly perDay = signal<CostDays | null>(null);
  protected readonly daysError = signal('');
  protected readonly costText = costText;
  protected readonly dotClass = dotClass;
  protected readonly dayText = dayText;
  protected readonly shareText = shareText;
  protected readonly tokensText = tokensText;
  protected readonly weekBars = weekBars;
  protected readonly splitParts = splitParts;
  protected readonly percentText = percentText;
  protected readonly causeText = causeText;

  protected readonly causeTurns = causeTurns;
  protected readonly splitKnown = splitKnown;

  // A cause's dollars per turn (cache warming's: per request): none without
  // a turn (a run's steps, the steps from before the session registered).
  protected perTurn(c: CostCause): string {
    const turns = causeTurns(c);
    return turns > 0 ? costText(c.usd / turns) : '—';
  }

  // What a bar says to a screen reader: its parts in words.
  protected splitLabel(parts: SplitPart[]): string {
    return parts
      .map((p) => `${p.label} ${costText(p.usd)} (${percentText(p.share)})`)
      .join(', ');
  }

  /*
   * Under a bar's parts: the dollars they are parts of, and, where the
   * period's spend is more than that, why (the numbers start with
   * v1.1.0-rc7).
   */
  protected splitOf(split: Kinds, total: number): string {
    return total - split.usd >= 0.005
      ? `of ${costText(split.usd)}; ${costText(total - split.usd)} ` +
          'more was spent before the split was kept'
      : `of ${costText(split.usd)}`;
  }

  // The period of an agent's split and causes: "All Time", "Last 7 Days".
  protected periodOf(d: CostDays): string {
    const n = d.period_days;
    return !n ? 'All Time' : n === 1 ? 'Last Day' : `Last ${n} Days`;
  }

  // An open table's name for assistive technology: what it is and its
  // period. No text above the table says it (the owner, 2026-11-28: "remove
  // text before tables in expanded views for days and details").
  protected tableName(view: 'days' | 'turns', d: CostDays): string {
    const what = view === 'days' ? 'Spend by Day' : 'What Started the Turns';
    return `${what}, ${this.periodOf(d)}`;
  }

  private inFlight = 0;
  private typing?: ReturnType<typeof setTimeout>;
  private loaded = false;

  // Total's title and the totals' note for a period: "Last 7 Days", "Last
  // Day"; ", last 7 days", ", last day".
  protected readonly periodTitle = computed(() => {
    const n = this.view()?.days;
    return !n ? 'Total' : n === 1 ? 'Last Day' : `Last ${n} Days`;
  });
  protected readonly periodNote = computed(() => {
    const n = this.view()?.days;
    return !n ? '' : n === 1 ? ', last day' : `, last ${n} days`;
  });

  // When the data was read: the server's time then, in its zone.
  protected readonly clock = computed(() => {
    const v = this.view();
    return v?.time ? clockText(Date.parse(v.time), v.timezone) : '';
  });

  constructor() {
    // The address sets the filter (a link, Back, or the toolbar's own).
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const match = params.get('match') ?? '';
      const days = params.get('days') ?? '';
      this.pattern.set(match);
      this.daysTyped.set(days);
      if (this.loaded && match === this.match() && days === this.days()) return;
      const period = days !== this.days();
      this.match.set(match);
      this.days.set(days);
      void this.refresh();
      // the open table follows the period (the owner, 2026-11-28)
      const open = this.open();
      if (open && period) void this.loadDays(open);
    });
    scrollToHighlight(
      this.target,
      (id) => this.rows().some((a) => a.agent === id),
      'data-agent',
    );
    // A tick is skipped while the last refresh is still out.
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, COSTS_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
    });
  }

  private readonly latest = new Latest();

  protected async refresh(): Promise<void> {
    const match = this.match();
    const days = this.days();
    // the filters' own answer, and not one older than the view on show
    const sent = this.latest.next();
    const mine = () =>
      match === this.match() && days === this.days() && this.latest.take(sent);
    this.inFlight++;
    try {
      // what was typed matches anywhere (the owner, 2026-11-17)
      const view = await this.api.costs(contains(match), days);
      if (!mine()) return;
      this.view.set(view);
      this.error.set('');
      this.updatedAt.set(Date.now());
    } catch (err) {
      if (mine()) this.error.set(errorText(err));
    } finally {
      this.inFlight--;
      this.loaded = true;
    }
  }

  // The pattern or the days as typed apply a second after the last key.
  protected typed(value: string): void {
    this.pattern.set(value);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.applyMatch(), FILTER_DELAY_MS);
  }

  protected typedDays(value: string): void {
    this.daysTyped.set(value);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.applyMatch(), FILTER_DELAY_MS);
  }

  // The filter and the days go into the address, which sets them (and keeps
  // them for Back).
  protected applyMatch(): void {
    clearTimeout(this.typing);
    const match = this.pattern().trim();
    const days = this.daysTyped().trim();
    if (match === this.match() && days === this.days()) {
      void this.refresh();
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { match: match || null, days: days || null },
      queryParamsHandling: 'merge',
    });
  }

  // The share of the daily cap spent today (null without a cap).
  protected capShare(a: AgentCost): number | null {
    if (a.daily_usd === 'off' || a.daily_usd <= 0) return null;
    return Math.round((a.today_usd / a.daily_usd) * 1000) / 10;
  }

  // A bar's width: the share, at most the whole bar.
  protected width(share: number): string {
    return `${Math.min(100, Math.max(0, share))}%`;
  }

  // The open row's ID, and which button it is the row of (for a screen
  // reader: the button that is expanded says what it opened).
  protected detailsId(agent: string): string {
    return `cost-details-${agent}`;
  }
  protected controls(agent: string, view: 'days' | 'turns'): string | null {
    return this.open() === agent && this.shown() === view
      ? this.detailsId(agent)
      : null;
  }

  /*
   * Days opens an agent's spend by day, Turns what started its turns. The
   * open table's own button closes it; the other one switches to its table
   * (the numbers are the same answer: nothing is asked again); another
   * agent's button takes over.
   */
  protected async toggle(agent: string, view: 'days' | 'turns'): Promise<void> {
    if (this.open() === agent) {
      if (this.shown() === view) this.open.set(null);
      else this.shown.set(view);
      return;
    }
    this.shown.set(view);
    this.open.set(agent);
    this.perDay.set(null);
    this.daysError.set('');
    await this.loadDays(agent);
  }

  /*
   * The open agent's numbers over the page's own period (1.1.0-rc7). Read
   * when one of its tables opens, and again when the period changes (the owner,
   * 2026-11-28: "make details section react to change in X days
   * selection"): what is on show stays until the answer is in, and an
   * answer for another agent or an earlier period is dropped.
   */
  private async loadDays(agent: string): Promise<void> {
    const days = this.days();
    const mine = () => this.open() === agent && this.days() === days;
    try {
      const view = await this.api.costDays(agent, days);
      if (!mine()) return;
      this.perDay.set(view);
      this.daysError.set('');
    } catch (err) {
      if (mine()) this.daysError.set(errorText(err));
    }
  }
}
