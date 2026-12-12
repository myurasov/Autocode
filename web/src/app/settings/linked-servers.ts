/*
 * The Settings page's Linked Servers section (1.2.0): the links to other
 * servers, read-only. A link is added and removed with the CLI, where its
 * token file is.
 */

import { Component, inject, signal } from '@angular/core';
import { Api, errorText, type ServerLink } from '../api';
import { TimeText } from '../breaks';
import { SettingsSection } from './section';

// A link's state in words, and its dot: ok green, failing red (as an
// offline host), not used yet sky blue.
const STATES: Record<string, [string, string]> = {
  ok: ['OK', 'ok'],
  failing: ['Failing', 'off'],
  unused: ['Not Used Yet', 'idle'],
};

@Component({
  selector: 'app-linked-servers',
  imports: [TimeText, SettingsSection],
  templateUrl: './linked-servers.html',
})
export class LinkedServers {
  private readonly api = inject(Api);
  protected readonly links = signal<ServerLink[] | null>(null);
  protected readonly error = signal('');

  constructor() {
    void this.load();
  }

  protected stateText(state: string): string {
    return STATES[state]?.[0] ?? state;
  }

  protected stateDot(state: string): string {
    return STATES[state]?.[1] ?? '';
  }

  private async load(): Promise<void> {
    try {
      this.links.set(await this.api.links());
      this.error.set('');
    } catch (err) {
      this.error.set(errorText(err));
    }
  }
}
