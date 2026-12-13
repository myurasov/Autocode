/*
 * A section of the Settings page: its heading folds and opens it (the owner,
 * 2026-12-12: "on settings page i want sections to be collabsible"). The
 * heading is a button with the grouped tables' chevron before its name; the
 * folded sections are kept in the browser, as the tables' groups are
 * (fold.ts). A folded section is hidden, not removed: what was typed in it
 * is there when it opens again. A section may say a few words beside its
 * heading, which show while it is folded too (1.5.0: how many models are
 * down).
 */

import { Component, computed, Injectable, inject, input } from '@angular/core';
import { Folds } from '../fold';

// The page's folded sections: one list for its parts, which are components
// of their own.
@Injectable({ providedIn: 'root' })
export class SettingsFolds extends Folds {
  constructor() {
    super('settings');
  }
}

@Component({
  selector: 'app-settings-section',
  template: `<h2
      class="fold-heading"
      [class.first]="first()"
      [class.folded]="folded()"
    >
      <button
        type="button"
        [attr.aria-expanded]="!folded()"
        [attr.aria-controls]="id()"
        (click)="folds.toggle(name())"
      >
        <span class="chevron" aria-hidden="true"></span>{{ heading() }}
        @if (note()) {
          <span class="fold-note">{{ note() }}</span>
        }
      </button>
    </h2>
    <div class="fold-body" [id]="id()" [hidden]="folded()">
      <ng-content />
    </div>`,
})
export class SettingsSection {
  // The name it is kept under: server, agent, rules, ...
  readonly name = input.required<string>();
  readonly heading = input.required<string>();
  // The page's first heading stands nearer to the tabs.
  readonly first = input(false);
  // A few words beside the heading; '': none.
  readonly note = input('');

  protected readonly folds = inject(SettingsFolds);
  protected readonly folded = computed(() => this.folds.folded(this.name()));
  protected readonly id = computed(() => `section-${this.name()}`);
}
