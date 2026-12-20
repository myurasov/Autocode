/*
 * The Settings page's Model Fallback section (1.5.0; the owner,
 * 2026-12-12: "i want to implement the ability to auto switch the model
 * and/or provider after X retries", "instead of per-agent fallback models
 * list i want per-model (eg which model gets superseeded with each one,
 * and +1/+2/-1/-2 on effort"): the server's table of substitutes, with
 * each model's state and agents; a form that adds a row and changes one;
 * a model marked down or up by hand; a row removed. How many models are
 * down stands beside the heading, also while the section is folded. Read
 * again every 10 s (one read at a time) and after each change.
 */

import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { Api, errorText, type Fallback, type FallbackChange } from '../api';
import { TimeText } from '../breaks';
import { ModelText } from '../model';
import { SettingsSection } from './section';

export const REFRESH_MS = 10_000;

// The efforts' ladder, lowest first, along which a shift moves an agent's
// effort (the server's: shared/src/efforts.ts).
const LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
// The shifts as the form offers them, highest first.
const SHIFTS = ['2', '1', '0', '-1', '-2'];
// The form's other choice in place of a shift (1.6.0): an effort by its
// name, which every agent gets on the substitute.
export const ALWAYS = 'always';

// A shift as the table writes it: same, +1, −2 (a minus sign, as wide as
// the plus).
export function shiftText(shift: number): string {
  return shift === 0 ? 'same' : shift > 0 ? `+${shift}` : `−${-shift}`;
}

// What the form holds: text for each field ('' for no effort).
interface Draft {
  // the model of the row that is being changed; null: a new row
  editing: string | null;
  model: string;
  substitute: string;
  // a shift, or ALWAYS: then `always` is the effort's name
  shift: string;
  effort: string;
  always: string;
}

const EMPTY: Draft = {
  editing: null,
  model: '',
  substitute: '',
  shift: '0',
  effort: '',
  always: '',
};

@Component({
  selector: 'app-model-fallback',
  imports: [TimeText, ModelText, SettingsSection],
  templateUrl: './model-fallback.html',
})
export class ModelFallback {
  private readonly api = inject(Api);

  protected readonly shifts = SHIFTS;
  protected readonly shiftText = shiftText;
  protected readonly ALWAYS = ALWAYS;

  // The table; null until it was read.
  protected readonly rows = signal<Fallback[] | null>(null);
  // Why the last read failed, and why the last change was refused.
  protected readonly loadError = signal('');
  protected readonly error = signal('');
  protected readonly notice = signal('');
  // What the server warned of at the last change (1.6.0: a substitute on
  // a provider without Autocode's tools).
  protected readonly warning = signal('');
  protected readonly busy = signal(false);
  protected readonly draft = signal<Draft>(EMPTY);

  // Beside the heading: how many models are down.
  protected readonly note = computed(() => {
    const n = (this.rows() ?? []).filter((r) => r.down).length;
    return n ? `${n} ${n === 1 ? 'model' : 'models'} down` : '';
  });

  // The models the agents run on, and what OpenCode offers on the
  // machines with each model's efforts: asked at the first focus.
  private readonly inUse = signal<string[]>([]);
  private readonly offered = signal<Record<string, string[]>>({});
  private asked = false;

  // The models to pick from, by ID.
  protected readonly known = computed(() =>
    [
      ...new Set([
        ...(this.rows() ?? []).flatMap((r) => [r.model, r.substitute]),
        ...this.inUse(),
        ...Object.keys(this.offered()),
      ]),
    ].sort(),
  );

  /*
   * What an agent without an effort may get: the substitute's efforts
   * where OpenCode's list of it is known, else the ladder's; and the
   * form's own, which a row may have from the CLI.
   */
  protected readonly efforts = computed(() => {
    const d = this.draft();
    const own = this.offered()[d.substitute.trim()];
    const list = own?.length ? own : LADDER;
    return d.effort && !list.includes(d.effort) ? [...list, d.effort] : list;
  });

  // Both models are typed: there is a row to send. With "always…", the
  // effort's name too: one word.
  protected readonly ready = computed(() => {
    const d = this.draft();
    const named = d.shift !== ALWAYS || /^\S+$/.test(d.always.trim());
    return !!d.model.trim() && !!d.substitute.trim() && named;
  });

  private inFlight = 0;
  // Counts the answers that set the table: a read that was asked before a
  // change is not shown after it.
  private version = 0;

  constructor() {
    void this.refresh();
    // A tick is skipped while the last read, or a change, is still out.
    const timer = setInterval(() => {
      if (this.inFlight === 0 && !this.busy()) void this.refresh();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async refresh(): Promise<void> {
    this.inFlight++;
    const version = this.version;
    try {
      const rows = await this.api.fallbacks();
      if (version === this.version) this.rows.set(rows);
      this.loadError.set('');
    } catch (err) {
      this.loadError.set(errorText(err));
    } finally {
      this.inFlight--;
    }
  }

  // What a row's short Effort stands for.
  protected shiftTitle(row: Fallback): string {
    if (row.always)
      return (
        'Every agent that goes on with the substitute gets the effort ' +
        `${row.always}, whatever effort it had.`
      );
    const steps = Math.abs(row.shift) === 1 ? 'one step' : 'two steps';
    const moved = !row.shift
      ? "The agent's effort as it is."
      : `The agent's effort, ${steps} ${row.shift > 0 ? 'higher' : 'lower'}.`;
    return (
      `${moved} An agent that runs without an effort gets ` +
      `${row.effort ?? "the substitute's default"}.`
    );
  }

  /*
   * Where a model is down (1.6.0): Autocode's mark is of a model on a
   * machine, the owner's is for the whole server and names none.
   */
  protected where(row: Fallback): string {
    const machines = row.down?.machines ?? [];
    return machines.length ? ` on ${machines.join(', ')}` : '';
  }

  // What a mark on machines means; nothing for the owner's, or none.
  protected stateTitle(row: Fallback): string | null {
    const machines = row.down?.machines ?? [];
    if (!machines.length) return null;
    return (
      `Autocode marked the model down on ${machines.join(', ')} only: an ` +
      'agent there moves at its first failed turn. Agents on other ' +
      'machines stay on it. A turn that works on it on one of them marks ' +
      'it up there; Mark Up marks it up on all.'
    );
  }

  /*
   * Mark Down is there for a model that is up, and for one that Autocode
   * marked down on some machines (the review before 1.6.0): the owner's
   * mark is for every machine, and takes the place of Autocode's.
   */
  protected canMarkDown(row: Fallback): boolean {
    return !row.down || !!row.down.machines?.length;
  }

  protected markDownTitle(row: Fallback): string | null {
    if (!row.down?.machines?.length) return null;
    return (
      'Mark it down yourself, on every machine: your mark takes the place ' +
      "of Autocode's, and stays until you take it away."
    );
  }

  protected agentsTitle(row: Fallback): string {
    const on =
      row.agents === 1
        ? '1 agent runs on this model now'
        : `${row.agents} agents run on this model now`;
    if (!row.away) return on;
    return (
      `${on}; ${row.away} ${row.away === 1 ? 'is' : 'are'} away from it, ` +
      'on a substitute'
    );
  }

  protected set(
    field: 'model' | 'substitute' | 'shift' | 'effort' | 'always',
    value: string,
  ) {
    this.draft.update((d) => ({ ...d, [field]: value }));
  }

  protected edit(row: Fallback): void {
    this.draft.set({
      editing: row.model,
      model: row.model,
      substitute: row.substitute,
      shift: row.always ? ALWAYS : String(row.shift),
      effort: row.effort ?? '',
      always: row.always ?? '',
    });
    void this.offer();
  }

  protected cancel(): void {
    this.draft.set(EMPTY);
  }

  // Add, or Save: the form's row.
  protected async save(): Promise<void> {
    if (!this.ready() || this.busy()) return;
    const d = this.draft();
    const model = d.model.trim();
    const substitute = d.substitute.trim();
    const sent = await this.send(
      d.shift === ALWAYS
        ? { model, substitute, always: d.always.trim() }
        : {
            model,
            substitute,
            shift: Number(d.shift),
            effort: d.effort || null,
          },
      `${model} has the substitute ${substitute}.`,
    );
    if (sent) this.draft.set(EMPTY);
  }

  // A model marked down or up by hand.
  protected async mark(row: Fallback, down: boolean): Promise<void> {
    await this.send(
      { model: row.model, down },
      down
        ? `${row.model} is marked down: its agents go on with ` +
            `${row.substitute} when a turn of theirs fails, until you mark ` +
            'it up.'
        : `${row.model} is marked up: the agents that are away from it go ` +
            'back between turns.',
    );
  }

  protected async remove(row: Fallback): Promise<void> {
    const away = !row.away
      ? ''
      : row.away === 1
        ? ' 1 agent is away from it: it goes back to it between turns.'
        : ` ${row.away} agents are away from it: they go back to it ` +
          'between turns.';
    if (!confirm(`Remove the substitute of ${row.model}?${away}`)) return;
    await this.send(
      { model: row.model, remove: true },
      `${row.model} has no substitute any more.`,
    );
  }

  /*
   * Sends one change. The server's answer is the table after it; its
   * refusal shows in its words, and nothing changes.
   */
  private async send(change: FallbackChange, done: string): Promise<boolean> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    this.warning.set('');
    try {
      const changed = await this.api.changeFallback(change);
      this.version++;
      this.rows.set(changed.fallbacks);
      this.loadError.set('');
      this.notice.set(done);
      this.warning.set(changed.warning ?? '');
      return true;
    } catch (err) {
      this.error.set(errorText(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /*
   * The models to pick from, asked once, at the first focus on a model's
   * field: what the agents run on (and are away from), then what OpenCode
   * offers on each machine, asked of one agent there that is not offline.
   * A machine that does not answer adds nothing: a model can be typed.
   */
  protected async offer(): Promise<void> {
    if (this.asked) return;
    this.asked = true;
    let agents: Awaited<ReturnType<Api['agents']>>;
    try {
      agents = await this.api.agents();
    } catch {
      this.asked = false;
      return;
    }
    this.inUse.set(
      agents
        .flatMap((a) => [a.model, a.home_model])
        .filter((m): m is string => !!m),
    );
    const ask = new Map<string, string>();
    for (const a of agents)
      if (a.machine && a.status !== 'offline' && !ask.has(a.machine))
        ask.set(a.machine, a.id);
    await Promise.all(
      [...ask.values()].map(async (id) => {
        try {
          const list = await this.api.models(id);
          this.offered.update((had) => ({
            ...had,
            ...Object.fromEntries(list.models.map((m) => [m.id, m.efforts])),
          }));
        } catch {
          // its machine did not answer
        }
      }),
    );
  }
}
