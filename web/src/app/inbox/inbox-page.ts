/*
 * The Inbox page: the owner's open items (messages to the owner, alerts and
 * asks: questions, permission prompts and approvals that an agent's turn
 * waits for), or with the Closed box every item, refreshed every 10 s (one
 * refresh at a time); an item's agent, and the agent an ask was sent to, link
 * to the Agents page. The owner answers a message (the answer goes back to
 * its agent as a message) or closes an item, and answers an ask: a question by
 * an option or in its own words, a permission once, always (after a
 * confirmation) or not, an approval with an option and a note. The result
 * shows in the toolbar, and the list refreshes after each. The Agent field
 * filters by an agent pattern (the owner, 2026-11-17), kept in the address,
 * as on the other tabs. Close All (the owner, 2026-11-17) closes the open
 * messages and alerts shown (not those behind "..."), after a confirmation;
 * asks stay open. Newest
 * first by default, sorted by a click on a heading; with Closed on, the open
 * items show past the 25 rows (the owner, 2026-11-17). A message marked as a
 * report (it needs no answer) reads Report, and the Reports box, on at
 * first and kept in the browser, hides and shows them (1.1.0; the owner,
 * 2026-11-20).
 */

import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { FILTER_DELAY_MS, REFRESH_MS } from '../agents/agents-page';
import { type AskAnswer, Api, errorText, type InboxItem } from '../api';
import { AgentId, TimeText } from '../breaks';
import { localTime } from '../format';
import { AgentLink } from '../links';
import { Latest } from '../latest';
import { leftText } from '../locks/locks-page';
import { Markdown } from '../markdown';
import { contains } from '../filter';
import { MoreRow, Paged, paged } from '../more';
import { SortHead, Sorting } from '../sort';
import { Updated } from '../updated';

// What each kind of item is called on the page.
const KINDS: Record<string, string> = {
  message: 'Message',
  report: 'Report',
  alert: 'Alert',
  question: 'Question',
  permission: 'Permission',
  approval: 'Approval',
};

// An item's kind as the page shows it: a message marked as a report is a
// report (1.1.0).
export function kindOf(item: InboxItem): string {
  return item.kind === 'message' && item.report ? 'report' : item.kind;
}

// Where the Reports box is kept: 'off' when unticked, nothing when on.
export const REPORTS_KEY = 'autocode.inbox.reports';

// What Close says it closed: "the message from a:b", "the alert about a:b".
function itemText(item: InboxItem): string {
  const kind = kindOf(item);
  if (!item.agent) return `the ${kind}`;
  const about = item.kind === 'message' ? 'from' : 'about';
  return `the ${kind} ${about} ${item.agent}`;
}

// "1 message and 2 alerts": what Close All closes.
export function closableText(items: readonly InboxItem[]): string {
  const n = (kind: string) => items.filter((i) => kindOf(i) === kind).length;
  const part = (count: number, word: string) =>
    count ? `${count} ${word}${count === 1 ? '' : 's'}` : '';
  const parts = [
    part(n('message'), 'message'),
    part(n('report'), 'report'),
    part(n('alert'), 'alert'),
  ].filter(Boolean);
  // "1 message, 1 report and 1 alert"
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
    : (parts[0] ?? '');
}

// What the browser kept under a key; nothing where it keeps nothing.
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// Whether an item is an ask: what an agent's turn waits for.
export function isAsk(item: InboxItem): boolean {
  return ['question', 'permission', 'approval'].includes(item.kind);
}

/*
 * A closed ask's answer in a line: a question's answers (or the text it was
 * dismissed with), a permission's or an approval's decision with its option
 * and note; then who gave it.
 */
export function askAnswerText(item: InboxItem): string {
  const answer = item.answer as Record<string, unknown> | null | undefined;
  // closed without an answer: askClosedText says by whom
  if (!answer || item.state === 'gone') return '';
  let what: string;
  if (item.kind === 'question') {
    if (typeof answer['cancel'] === 'string')
      what = `dismissed: ${answer['cancel']}`;
    else
      what = Object.values((answer['answer'] ?? {}) as Record<string, unknown>)
        .map((value) => (Array.isArray(value) ? value.join(', ') : value))
        .join('; ');
  } else {
    const head = [answer['decision'], answer['option']]
      .filter(Boolean)
      .join(' ');
    what = answer['text'] ? `${head}: ${answer['text']}` : head;
  }
  if (item.by === 'auto') return `${what} (at once)`;
  if (item.by === 'owner') return `${what} (by the owner)`;
  return item.by ? `${what} (by ${item.by})` : what;
}

/*
 * Who closed an ask that got no answer, and why when they said: the owner,
 * or the agent that had asked for the approval (1.1.0-rc4).
 */
export function askClosedText(item: InboxItem): string {
  if (item.state !== 'gone' || !item.by) return '';
  const why = (item.answer as Record<string, unknown> | null | undefined)?.[
    'text'
  ];
  const who = item.by === 'owner' ? 'the owner' : item.by;
  return `Closed by ${who}${why ? `: ${why}` : ''}`;
}

@Component({
  selector: 'app-inbox-page',
  imports: [AgentId, AgentLink, Markdown, MoreRow, SortHead, TimeText, Updated],
  templateUrl: './inbox-page.html',
})
export class InboxPage {
  private readonly api = inject(Api);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly items = signal<InboxItem[]>([]);
  protected readonly loaded = signal(false);
  // Why the list did not load.
  protected readonly error = signal('');
  // How the last action went, shown in the toolbar.
  protected readonly notice = signal('');
  protected readonly failed = signal('');
  protected readonly updatedAt = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly showClosed = signal(false);
  // The Reports box: on unless the browser kept it off (1.1.0).
  protected readonly showReports = signal(stored(REPORTS_KEY) !== 'off');
  // Reports that the box hides now.
  protected readonly hidden = computed(() =>
    this.showReports()
      ? 0
      : this.items().filter((i) => kindOf(i) === 'report').length,
  );
  // The agent filter in the address, and as typed.
  protected readonly match = signal('');
  protected readonly pattern = signal('');
  /*
   * Each item's place in the server's list, which is oldest first, and for
   * items of one millisecond the order they were made in: what breaks a
   * tie of the time (1.4.3: newest first, the older of two such items
   * stood first).
   */
  private readonly place = computed(
    () => new Map(this.items().map((item, n) => [item.id, n])),
  );
  // by a heading, newest first by default (the owner, 2026-11-17)
  protected readonly sorting = new Sorting<InboxItem>('inbox', {
    columns: {
      time: {
        time: (i) => i.created_at,
        then: (i) => this.place().get(i.id) ?? 0,
      },
      kind: { text: (i) => KINDS[kindOf(i)] ?? i.kind },
      agent: { text: (i) => i.agent },
    },
    by: 'time',
  });
  // at most 25 rows, then "..." (the owner, 2026-11-09); the open items
  // always show, so the Closed box never hides them (2026-11-17)
  protected readonly paging = new Paged();
  protected readonly page = computed(() =>
    paged(
      this.sorting.sort(
        this.showReports()
          ? this.items()
          : this.items().filter((i) => kindOf(i) !== 'report'),
      ),
      this.paging.count('inbox'),
      (i) => !i.closed_at,
    ),
  );
  // The answers as typed, by item ID; they stay through refreshes.
  protected readonly drafts = signal<Record<string, string>>({});
  // An ask's fields as typed or chosen (its own words for each question, a
  // reason to reject, a note, an approval's option), by item ID and field,
  // and a question's chosen options, by item ID and question.
  protected readonly fields = signal<Record<string, string>>({});
  protected readonly picks = signal<Record<string, string[]>>({});
  protected readonly localTime = localTime;
  protected readonly isAsk = isAsk;
  protected readonly askAnswerText = askAnswerText;
  protected readonly askClosedText = askClosedText;
  private inFlight = 0;
  private readonly latest = new Latest();
  // The Agent filter the list on show was loaded with (null: none yet).
  private readonly listedFor = signal<string | null>(null);
  private typing?: ReturnType<typeof setTimeout>;

  constructor() {
    // The address sets the filter (a link, Back, or the toolbar's own).
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const match = params.get('match') ?? '';
      this.pattern.set(match);
      if (this.loaded() && match === this.match()) return;
      this.match.set(match);
      void this.refresh();
    });
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
    });
  }

  protected async refresh(): Promise<void> {
    const all = this.showClosed();
    const match = this.match();
    // the filters' own answer, and not one older than the list on show
    const sent = this.latest.next();
    const current = () =>
      all === this.showClosed() &&
      match === this.match() &&
      this.latest.take(sent);
    this.inFlight++;
    try {
      // what was typed matches anywhere (the owner, 2026-11-17)
      const items = await this.api.inbox(all, contains(match));
      if (!current()) return;
      this.items.set(items);
      this.listedFor.set(match);
      this.error.set('');
      this.updatedAt.set(Date.now());
    } catch (err) {
      if (current()) this.error.set(errorText(err));
    } finally {
      this.inFlight--;
      this.loaded.set(true);
    }
  }

  // The pattern as typed applies a second after the last key.
  protected typed(value: string): void {
    this.pattern.set(value);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.applyMatch(), FILTER_DELAY_MS);
  }

  // The filter goes into the address, which sets it (and keeps it for Back).
  protected applyMatch(): void {
    clearTimeout(this.typing);
    const match = this.pattern().trim();
    // The same filter again: the address stays, the list reloads.
    if (match === this.match()) {
      void this.refresh();
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { match: match || null },
      queryParamsHandling: 'merge',
    });
  }

  protected toggleClosed(on: boolean): void {
    this.showClosed.set(on);
    void this.refresh();
  }

  // The list holds the reports either way: the box only shows or hides.
  protected toggleReports(on: boolean): void {
    this.showReports.set(on);
    try {
      if (on) localStorage.removeItem(REPORTS_KEY);
      else localStorage.setItem(REPORTS_KEY, 'off');
    } catch {}
  }

  protected readonly kindOf = kindOf;
  protected kindText(item: InboxItem): string {
    return KINDS[kindOf(item)] ?? item.kind;
  }

  // An item's title; an approval's names its agent only, as its text shows
  // whole under it (the owner, 2026-11-07: not twice).
  protected titleText(item: InboxItem): string {
    return item.kind === 'approval' && item.agent
      ? `Approval for ${item.agent}`
      : item.title;
  }

  // The agent an ask was sent to (agent:<id>), if one.
  protected sentAgent(item: InboxItem): string | null {
    const to = item.routed ?? '';
    return to.startsWith('agent:') ? to.slice('agent:'.length) : null;
  }

  // Whether an item is the owner's: messages, alerts and asks for the owner.
  protected sentOwner(item: InboxItem): boolean {
    return !isAsk(item) || item.routed === 'owner';
  }

  // Who else an ask went to: none (answered at once by a setting: the
  // setting's value, auto_answer or allow since 1.1.0-rc6), or as the server
  // says.
  protected sentText(item: InboxItem): string {
    return item.routed === 'auto_answer' || item.routed === 'allow'
      ? 'answered at once'
      : (item.routed ?? '');
  }

  // How long an approval may wait, as of the list's last load.
  protected left(item: InboxItem): string {
    const now = this.updatedAt() ?? Date.now();
    return leftText(Date.parse(item.expires ?? '') - now);
  }

  // A message's answer, once it has one.
  protected messageAnswer(item: InboxItem): string | null {
    return typeof item.answer === 'string' ? item.answer : null;
  }

  protected draft(item: InboxItem): string {
    return this.drafts()[item.id] ?? '';
  }

  protected setDraft(item: InboxItem, text: string): void {
    this.drafts.update((all) => ({ ...all, [item.id]: text }));
  }

  protected field(item: InboxItem, name: string): string {
    return this.fields()[`${item.id}/${name}`] ?? '';
  }

  protected setField(item: InboxItem, name: string, value: string): void {
    this.fields.update((all) => ({ ...all, [`${item.id}/${name}`]: value }));
  }

  protected picked(item: InboxItem, q: number, option: string): boolean {
    return (this.picks()[`${item.id}/${q}`] ?? []).includes(option);
  }

  // A choice of a question: one option (a radio button), or one more or one
  // less (a checkbox).
  protected pick(
    item: InboxItem,
    q: number,
    option: string,
    on: boolean,
    multiple: boolean,
  ): void {
    const key = `${item.id}/${q}`;
    this.picks.update((all) => {
      const now = all[key] ?? [];
      const next = multiple
        ? (item.questions?.[q]?.options ?? []).filter((o) =>
            o === option ? on : now.includes(o),
          )
        : on
          ? [option]
          : [];
      return { ...all, [key]: next };
    });
  }

  // One question of one choice with options: a click on one answers.
  protected oneClick(item: InboxItem): boolean {
    const questions = item.questions ?? [];
    const first = questions[0];
    return questions.length === 1 && !!first?.options.length && !first.multiple;
  }

  // A free text field's label: the answer, or which question's.
  protected freeLabel(item: InboxItem, q: number): string {
    return (item.questions?.length ?? 0) > 1
      ? `Answer to question ${q + 1}`
      : 'Your answer';
  }

  // A question's answer: its own words, else the options chosen.
  private questionAnswer(item: InboxItem, q: number): string {
    const own = this.field(item, `free${q}`).trim();
    return own || (this.picks()[`${item.id}/${q}`] ?? []).join(', ');
  }

  protected canAnswer(item: InboxItem): boolean {
    const questions = item.questions ?? [];
    return (
      questions.length > 0 &&
      questions.every((_, q) => !!this.questionAnswer(item, q))
    );
  }

  protected answerOption(item: InboxItem, option: string): void {
    void this.answerAsk(item, { text: option });
  }

  // A question's answers: one, or one per question.
  protected answerQuestion(item: InboxItem): void {
    if (!this.canAnswer(item)) return;
    const answers = (item.questions ?? []).map((_, q) =>
      this.questionAnswer(item, q),
    );
    void this.answerAsk(
      item,
      answers.length === 1 ? { text: answers[0]! } : { answers },
    );
  }

  // A permission once, or always: OpenCode saves that rule, so it asks first.
  protected allow(item: InboxItem, decision: 'once' | 'always'): void {
    if (
      decision === 'always' &&
      !confirm('Allow always?\n\nOpenCode saves the rule for the project.')
    )
      return;
    void this.answerAsk(item, { decision });
  }

  protected rejectPermission(item: InboxItem): void {
    const reason = this.field(item, 'reason').trim();
    void this.answerAsk(item, {
      decision: 'reject',
      ...(reason ? { text: reason } : {}),
    });
  }

  // An approval approved or rejected, with its option and note if any.
  protected decide(item: InboxItem, decision: 'approve' | 'reject'): void {
    const option = this.field(item, 'option');
    const note = this.field(item, 'note').trim();
    void this.answerAsk(item, {
      decision,
      ...(option ? { option } : {}),
      ...(note ? { text: note } : {}),
    });
  }

  /*
   * Sends an ask's answer; the result (or the server's message, as when
   * someone answered first) in the toolbar; the list reloads either way.
   */
  private async answerAsk(item: InboxItem, answer: AskAnswer): Promise<void> {
    await this.act(async () => {
      await this.api.answerAsk(item.id, answer);
      const mine = (key: string) => key.startsWith(`${item.id}/`);
      this.fields.update((all) =>
        Object.fromEntries(Object.entries(all).filter(([k]) => !mine(k))),
      );
      this.picks.update((all) =>
        Object.fromEntries(Object.entries(all).filter(([k]) => !mine(k))),
      );
      return `Answered ${item.kind} from ${item.agent}.`;
    });
    await this.refresh();
  }

  protected async answer(item: InboxItem): Promise<void> {
    const done = await this.act(async () => {
      await this.api.answer(item.id, this.draft(item));
      this.drafts.update((all) => {
        const rest = { ...all };
        delete rest[item.id];
        return rest;
      });
      return `Sent the answer to ${item.agent}.`;
    });
    if (done) await this.refresh();
  }

  /*
   * The open messages and alerts shown: what Close All closes (the owner,
   * 2026-11-17: "only ... visible (considering filter if any)"). None while
   * a new filter's list is on its way: the rows on show are the last
   * filter's, and the confirmation would count them under the new one's
   * name (the review before 1.0.0).
   */
  protected readonly closable = computed(() =>
    this.listedFor() === this.match()
      ? this.page().rows.filter((i) => !i.closed_at && !isAsk(i))
      : [],
  );

  protected async closeAll(): Promise<void> {
    const items = this.closable();
    if (!items.length) return;
    const match = this.match();
    const of = match ? ` of ${match}` : '';
    if (
      !confirm(
        `Close ${closableText(items)}${of}?\n\n` +
          'Questions, permissions and approvals stay open.',
      )
    )
      return;
    const done = await this.act(async () => {
      const n = await this.api.closeAll(
        items.map((i) => i.id),
        contains(match),
      );
      return `Closed ${n} item${n === 1 ? '' : 's'}.`;
    });
    if (done) await this.refresh();
  }

  protected async close(item: InboxItem): Promise<void> {
    const done = await this.act(async () => {
      await this.api.closeItem(item.id);
      return `Closed ${itemText(item)}.`;
    });
    if (done) await this.refresh();
  }

  // Runs an action and shows how it went; true when it worked.
  private async act(work: () => Promise<string>): Promise<boolean> {
    this.busy.set(true);
    this.notice.set('');
    this.failed.set('');
    try {
      this.notice.set(await work());
      return true;
    } catch (err) {
      this.failed.set(errorText(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
