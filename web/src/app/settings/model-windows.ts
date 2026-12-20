/*
 * The Settings page's Model Windows section (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6", of "The same work would stop a compaction threshold
 * from being set above a model's real window."): the models' windows as
 * Autocode learned them from what the models refused, each with the cap it
 * puts on agent.compact_at and how it was learned, and Forget. It shows
 * only when something is learned or remembered: a server on which no model
 * refused a context has no such section.
 */

import { Component, inject, signal } from '@angular/core';
import { Api, errorText, type ModelWindow } from '../api';
import { localTime } from '../format';
import { SettingsSection } from './section';

const tokens = (n: number) => n.toLocaleString('en-US');

// How a row's window was learned, or what is remembered of its model.
export function learnedText(w: ModelWindow): string {
  if (w.window === null)
    return w.refused
      ? `not yet: one refusal at ${tokens(w.refused.context)} tokens, ` +
          localTime(w.refused.at)
      : 'not yet';
  const how = w.by === 'text' ? "a refusal's text" : 'two refusals';
  return `from ${how}, ${localTime(w.learned_at ?? '')}`;
}

@Component({
  selector: 'app-model-windows',
  imports: [SettingsSection],
  templateUrl: './model-windows.html',
})
export class ModelWindows {
  private readonly api = inject(Api);
  protected readonly rows = signal<ModelWindow[]>([]);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly busy = signal(false);
  protected readonly learnedText = learnedText;

  constructor() {
    void this.load();
  }

  protected tokens(n: number | null): string {
    return n === null ? '—' : tokens(n);
  }

  // A list that cannot be read shows no section: nothing to say of it.
  private async load(): Promise<void> {
    try {
      this.rows.set(await this.api.windows());
    } catch {
      this.rows.set([]);
    }
  }

  protected async forget(w: ModelWindow): Promise<void> {
    const ask =
      `Forget what was learned of ${w.model}'s window? Its agents' ` +
      "compaction thresholds are the settings' again.";
    if (!confirm(ask)) return;
    this.busy.set(true);
    try {
      this.rows.set(await this.api.clearWindow(w.model));
      this.error.set('');
      this.notice.set(
        `${w.model}: what was learned of its window is forgotten; its ` +
          "agents' thresholds are the settings' again.",
      );
    } catch (err) {
      this.notice.set('');
      this.error.set(errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
