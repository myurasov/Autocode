/*
 * The settings as one agent gets them: the values the server resolves for its
 * ID and where each comes from. It stands under the agent's row on the Agents
 * tab (the owner, 2026-12-12: "move resolve per agent to be a button in agents
 * tab"; a section of the Settings tab, with a field for the ID, before that).
 * It reads when it opens and again whenever its page was refreshed.
 */

import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Api, errorText, type ResolvedSettings } from '../api';
import { IdParts } from '../breaks';
import { valueText } from '../format';
import { shortName } from './settings-state';

// Where a resolved value comes from, in plain words.
export function sourceText(source: string | undefined): string {
  if (source === 'default') return 'built-in default';
  if (source === 'all agents') return 'set for all agents';
  if (source === 'agent') return 'a per-agent override';
  return source ?? '';
}

@Component({
  selector: 'app-resolved-settings',
  imports: [IdParts],
  templateUrl: './resolved.html',
})
export class ResolvedTable {
  readonly agent = input.required<string>();
  // It changes when the page read its list again: the values are read again.
  readonly refresh = input<number>(0);

  private readonly api = inject(Api);
  protected readonly valueText = valueText;
  protected readonly sourceText = sourceText;
  protected readonly shortName = shortName;

  protected readonly result = signal<ResolvedSettings | null>(null);
  protected readonly error = signal('');
  // The agents' settings alone (1.3.0): a server's setting is no agent's.
  protected readonly keys = computed(() =>
    Object.keys(this.result()?.values ?? {}).filter((key) =>
      key.startsWith('agent.'),
    ),
  );
  // The last read that was sent: an older answer changes nothing.
  private sent = 0;

  constructor() {
    // another agent: nothing of the one before shows while it is read
    effect(() => {
      this.agent();
      untracked(() => {
        this.result.set(null);
        this.error.set('');
      });
    });
    effect(() => {
      const agent = this.agent();
      this.refresh();
      untracked(() => void this.read(agent));
    });
  }

  private async read(agent: string): Promise<void> {
    const mine = ++this.sent;
    try {
      const result = await this.api.resolved(agent);
      if (mine !== this.sent) return;
      this.result.set(result);
      this.error.set('');
    } catch (err) {
      // what was read before stays, under the reason
      if (mine === this.sent) this.error.set(errorText(err));
    }
  }
}
