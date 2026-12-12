/*
 * The Settings page's shared state: the server's view of the settings, sending
 * a change and keeping its outcome for the section that made it, the
 * registered agents and the jobs (the agents' values offer the IDs; a mode
 * setting's Agent… and Job… list them), and draftOf, which turns a value into
 * what an input holds.
 */

import { Injectable, computed, inject, signal } from '@angular/core';
import {
  Api,
  errorText,
  type SettingDef,
  type SettingsChange,
  type SettingsView,
  type SettingValue,
} from '../api';

// 'server': the server's settings; 'all': the agents' values for all agents.
export type Section = 'server' | 'all' | 'rules' | 'agents';
export type Draft = string | boolean;

// What an input holds for a value: switches stay true/false, everything else is
// text.
export function draftOf(value: SettingValue | undefined): Draft {
  return typeof value === 'boolean'
    ? value
    : value === undefined
      ? ''
      : String(value);
}

/*
 * A setting's name as the Settings tab shows it: without its group in front
 * (the owner, 2026-12-12: "omit server. and agent. prefixes"), which the
 * section says. The name itself keeps it: in what is sent, in a field's label
 * and in the name's tooltip.
 */
export function shortName(key: string): string {
  return key.replace(/^(server|agent)\./, '');
}

// A mode's Agent… or Job… before one is picked: nothing to save yet.
export function incomplete(value: Draft): boolean {
  return value === 'agent:' || value === 'job:';
}

const TEXT: SettingDef = {
  kind: 'text',
  scope: 'agent',
  default: '',
  help: '',
};

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

// The Settings page's data, shared by its sections: the server's view and the
// outcome of the last change.
@Injectable()
export class SettingsState {
  private readonly api = inject(Api);

  readonly view = signal<SettingsView | null>(null);
  readonly loadError = signal('');
  readonly error = signal('');
  readonly notice = signal('');
  // The section whose change the error or notice is about.
  readonly where = signal<Section | null>(null);
  readonly busy = signal(false);
  // The registered agents' IDs and the jobs' names (none when they cannot be
  // had: a mode's own value still shows).
  readonly agents = signal<string[]>([]);
  readonly jobs = signal<string[]>([]);

  // Equal lists count as no change, so forms that depend on them keep what the
  // owner picked.
  readonly keys = computed(() => Object.keys(this.view()?.schema ?? {}), {
    equal: sameList,
  });
  readonly agentKeys = computed(
    () => this.keys().filter((key) => this.def(key).scope === 'agent'),
    {
      equal: sameList,
    },
  );

  readonly serverKeys = computed(
    () => this.keys().filter((key) => this.def(key).scope !== 'agent'),
    {
      equal: sameList,
    },
  );
  // The agents' settings under their topics, in the settings' order (1.3.0).
  readonly topics = computed(() => {
    const out: { topic: string; keys: string[] }[] = [];
    for (const key of this.agentKeys()) {
      const topic = this.def(key).topic ?? '';
      const last = out.at(-1);
      if (last && last.topic === topic) last.keys.push(key);
      else out.push({ topic, keys: [key] });
    }
    return out;
  });

  def(key: string): SettingDef {
    return this.view()?.schema[key] ?? TEXT;
  }

  // The value that holds on the server (a server's setting) or for all
  // agents (an agent's): the one that was set, else the built-in default.
  serverValue(key: string): SettingValue | undefined {
    return this.view()?.defaults[key];
  }

  async load(): Promise<void> {
    try {
      this.view.set(await this.api.settings());
      this.loadError.set('');
    } catch (err) {
      this.loadError.set(errorText(err));
    }
    await Promise.all([
      this.api
        .agents()
        .then((list) => this.agents.set(list.map((a) => a.id)))
        .catch(() => this.agents.set([])),
      this.api
        .jobs()
        .then((list) => this.jobs.set(list.map((j) => j.name)))
        .catch(() => this.jobs.set([])),
    ]);
  }

  // A change that was not sent: says why in the section.
  refuse(where: Section, message: string): void {
    this.where.set(where);
    this.notice.set('');
    this.error.set(message);
  }

  /*
   * Sends one change. On success the page shows the server's new view and
   * `done`; when the server refuses it, its message (which names the bad key)
   * and nothing changes.
   */
  async change(
    change: SettingsChange,
    done: string,
    where: Section,
  ): Promise<boolean> {
    this.busy.set(true);
    this.where.set(where);
    this.notice.set('');
    this.error.set('');
    try {
      this.view.set(await this.api.changeSettings(change));
      this.notice.set(done);
      return true;
    } catch (err) {
      this.error.set(errorText(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
