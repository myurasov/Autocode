/*
 * The Settings page: edits the server's settings and the agents' values for
 * all agents (two groups, 1.3.0) and holds the sections for the agent rules,
 * the per-agent overrides, the model fallback and the linked servers. It
 * provides the SettingsState that its editing sections share.
 */

import { NgTemplateOutlet } from '@angular/common';
import { Component, inject, linkedSignal } from '@angular/core';
import type { SettingsView } from '../api';
import { IdParts } from '../breaks';
import { AgentValues } from './agent-values';
import { LinkedServers } from './linked-servers';
import { ModelFallback } from './model-fallback';
import { ModelWindows } from './model-windows';
import { Rules } from './rules';
import { SettingsSection } from './section';
import { SettingsMessage } from './settings-message';
import {
  type Draft,
  draftOf,
  incomplete,
  SettingsState,
  shortName,
} from './settings-state';
import { ValueInput } from './value-input';

@Component({
  selector: 'app-settings-page',
  imports: [
    NgTemplateOutlet,
    IdParts,
    ValueInput,
    SettingsMessage,
    SettingsSection,
    Rules,
    AgentValues,
    ModelFallback,
    ModelWindows,
    LinkedServers,
  ],
  providers: [SettingsState],
  templateUrl: './settings-page.html',
})
export class SettingsPage {
  protected readonly state = inject(SettingsState);
  protected readonly shortName = shortName;

  /*
   * What the owner typed per key. When the server's view changes (a save), a
   * row whose server value changed shows the new value; a row the owner typed
   * in but did not save keeps what was typed.
   */
  protected readonly drafts = linkedSignal<
    SettingsView | null,
    Record<string, Draft>
  >({
    source: () => this.state.view(),
    computation: (view, previous) => {
      const out: Record<string, Draft> = {};
      for (const key of Object.keys(view?.schema ?? {})) {
        const fresh = draftOf(view?.defaults[key]);
        const typed = previous?.value[key];
        const before = draftOf(previous?.source?.defaults[key]);
        out[key] =
          typed !== undefined && typed !== before && before === fresh
            ? typed
            : fresh;
      }
      return out;
    },
  });

  constructor() {
    void this.state.load();
  }

  protected isSet(key: string): boolean {
    return Object.hasOwn(this.state.view()?.server ?? {}, key);
  }

  protected changed(key: string): boolean {
    const draft = this.drafts()[key] ?? '';
    return draft !== draftOf(this.state.serverValue(key)) && !incomplete(draft);
  }

  // What the field holds is not the saved value: a text that is not sent.
  protected edited(key: string): boolean {
    const draft = this.drafts()[key];
    return (
      draft !== undefined && draft !== draftOf(this.state.serverValue(key))
    );
  }

  protected setDraft(key: string, value: Draft): void {
    this.drafts.update((drafts) => ({ ...drafts, [key]: value }));
  }

  protected async save(key: string): Promise<void> {
    const value = this.drafts()[key];
    if (value === undefined || !this.changed(key)) return;
    const saved = await this.state.change(
      { server: { [key]: value } },
      `Saved ${shortName(key)}.`,
      this.group(key),
    );
    if (saved) this.shown(key);
  }

  protected async reset(key: string): Promise<void> {
    const saved = await this.state.change(
      { server: { [key]: null } },
      `${shortName(key)} is back to its built-in default.`,
      this.group(key),
    );
    if (saved) this.shown(key);
  }

  /*
   * After a change the field shows the value as the server keeps it. The
   * server may read what was typed as the value it had (120s for 2m): then
   * its view did not change for the key, and the field would keep what
   * was typed, as if it were not saved (the review before 1.3.2).
   */
  private shown(key: string): void {
    this.setDraft(key, draftOf(this.state.serverValue(key)));
  }

  // The group whose table a setting stands in: its outcome shows there.
  private group(key: string): 'server' | 'all' {
    return this.state.def(key).scope === 'agent' ? 'all' : 'server';
  }
}
