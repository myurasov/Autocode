/*
 * The batches of runs on the Jobs page (1.8.0): a list of texts for one job,
 * each a run, the next as one ends. A table under the jobs, there only when
 * there are batches: how far each is, what it spent of its ceiling, and what
 * it waits for; a click on a row opens a line for each run. The owner changes
 * how many work at a time and the ceiling, lets a batch go on that holds
 * after failed runs, and cancels what has not started, or all of it.
 */

import {
  Component,
  computed,
  DestroyRef,
  inject,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { REFRESH_MS } from '../agents/agents-page';
import { Api, type Batch, type BatchView, errorText } from '../api';
import { AgentId, IdParts, TimeText } from '../breaks';
import { AgentLink } from '../links';
import { MoreRow, Paged, paged } from '../more';
import { SortHead, Sorting } from '../sort';

const usd = (n: number) => `$${n.toFixed(2)}`;

// How far a batch is: "12 of 40 over (1 failed), 8 at work".
export function progressText(b: Batch): string {
  return (
    `${b.over} of ${b.total} over` +
    (b.failed ? ` (${b.failed} failed)` : '') +
    (b.working ? `, ${b.working} at work` : '') +
    (b.waiting ? `, ${b.waiting} waiting` : '') +
    (b.not_started ? `, ${b.not_started} never started` : '')
  );
}

export function batchCost(b: Batch): string {
  return usd(b.spent) + (b.usd ? ` of ${usd(b.usd)}` : '');
}

const STATES: Record<Batch['state'], string> = {
  working: 'Working',
  held: 'Holds',
  ending: 'Ending',
  done: 'Done',
  cancelled: 'Cancelled',
  stopped: 'Stopped',
};

@Component({
  selector: 'app-batches',
  imports: [
    AgentId,
    AgentLink,
    IdParts,
    MoreRow,
    RouterLink,
    SortHead,
    TimeText,
  ],
  templateUrl: './batches-panel.html',
})
export class BatchesPanel {
  private readonly api = inject(Api);

  protected readonly batches = signal<Batch[]>([]);
  protected readonly open = signal('');
  protected readonly detail = signal<BatchView | null>(null);
  protected readonly busy = signal(false);
  // How the last action went: the page's toolbar says it.
  readonly said = output<{ text: string; failed: boolean }>();

  protected readonly paging = new Paged();
  protected readonly sorting = new Sorting<Batch>('batches', {
    columns: {
      batch: { text: (b) => b.id },
      job: { text: (b) => b.job },
      by: { text: (b) => b.started_by },
      state: { text: (b) => STATES[b.state] },
      runs: { number: (b) => b.total },
      cost: { number: (b) => b.spent },
      started: { time: (b) => b.created_at },
      ended: { time: (b) => b.ended_at },
    },
    by: 'started',
  });
  protected readonly page = computed(() =>
    paged(
      this.sorting.sort(this.batches()),
      this.paging.count('batches'),
      (b) => b.id === this.open(),
    ),
  );
  protected readonly runsShown = computed(() =>
    paged(
      (this.detail()?.runs ?? []).filter((r) => r.run),
      this.paging.count('lines'),
    ),
  );
  private inFlight = 0;

  constructor() {
    void this.refresh();
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected readonly progressText = progressText;
  protected readonly costOf = batchCost;
  protected readonly usd = usd;
  protected stateText(b: Batch): string {
    return STATES[b.state];
  }
  // It may still be changed: nothing stopped it.
  protected works(b: Batch): boolean {
    return b.state === 'working' || b.state === 'held';
  }
  protected isAgent(by: string): boolean {
    return by !== 'owner';
  }
  protected runState(state: string): string {
    return state[0]!.toUpperCase() + state.slice(1);
  }

  async refresh(): Promise<void> {
    this.inFlight += 1;
    try {
      this.batches.set(await this.api.batches());
      await this.load();
    } catch {
      // the page's own refresh says that the server is not reached
    } finally {
      this.inFlight -= 1;
    }
  }

  private async load(): Promise<void> {
    const id = this.open();
    if (!id) return;
    const batch = await this.api.batch(id);
    if (this.open() === id) this.detail.set(batch);
  }

  protected async rowClick(event: Event, b: Batch): Promise<void> {
    if ((event.target as Element | null)?.closest?.('button, a')) return;
    const id = this.open() === b.id ? '' : b.id;
    this.open.set(id);
    this.detail.set(null);
    this.paging.reset('lines');
    try {
      await this.load();
    } catch (err) {
      this.said.emit({ text: errorText(err), failed: true });
    }
  }

  private async act(work: () => Promise<string>): Promise<void> {
    this.busy.set(true);
    try {
      this.said.emit({ text: await work(), failed: false });
    } catch (err) {
      this.said.emit({ text: errorText(err), failed: true });
    } finally {
      this.busy.set(false);
    }
    await this.refresh();
  }

  // How many at a time, then the ceiling; an empty answer: none of its own.
  protected async change(b: Batch): Promise<void> {
    const most = prompt(
      `Batch ${b.id}: at most how many of its runs at a time?\n\n` +
        'Empty: as many as the job allows. A lower number stops no run.',
      b.at_once === null ? '' : String(b.at_once),
    );
    if (most === null) return;
    const ceiling = prompt(
      `Batch ${b.id}: a ceiling in dollars for all its runs?\n\n` +
        'Empty: none. No run starts that could pass it.',
      b.usd === null ? '' : String(b.usd),
    );
    if (ceiling === null) return;
    // (not a number: as typed, for the server to say what it takes)
    const number = (text: string) => {
      const typed = text.trim().replace(/^\$/, '');
      if (!typed) return null;
      const n = Number(typed);
      return Number.isFinite(n) ? n : (typed as unknown as number);
    };
    // only what differs: the other may not be allowed any more as it is
    const change = {
      ...(number(most) === b.at_once ? {} : { at_once: number(most) }),
      ...(number(ceiling) === b.usd ? {} : { usd: number(ceiling) }),
    };
    if (!Object.keys(change).length) return;
    await this.act(async () => {
      const now = await this.api.changeBatch(b.id, change);
      return `Changed batch ${now.id}.`;
    });
  }

  protected async goOn(b: Batch): Promise<void> {
    await this.act(async () => {
      await this.api.changeBatch(b.id, { go_on: true });
      return `Batch ${b.id} goes on.`;
    });
  }

  // (OK is named: "Cancel" in the dialog means not to)
  protected async cancel(b: Batch, running: boolean): Promise<void> {
    const why = prompt(
      `Cancel batch ${b.id}?\n\n` +
        (running
          ? `OK ends its ${b.working} working run${b.working === 1 ? '' : 's'} ` +
            'now, with no result, and starts none of the others.'
          : (b.waiting === 1
              ? 'OK does not start the one that waits'
              : `OK starts none of the ${b.waiting} that wait`) +
            '; what works goes on.') +
        '\n\nWhy (optional):',
      '',
    );
    if (why === null) return;
    await this.act(async () => {
      await this.api.cancelBatch(b.id, why.trim() || undefined, running);
      return `Cancelled batch ${b.id}.`;
    });
  }
}
