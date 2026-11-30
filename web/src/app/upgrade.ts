/*
 * The page reloads itself when the server runs another version (1.3.2; the
 * owner, 2026-11-30: "implement now web ui auto-refresh when new autocode
 * version is available, so that i dont have to press page reload in that
 * case and dont forget to do so"). After an upgrade an open page still ran
 * the old version's files until somebody reloaded it.
 *
 * The page's own version is the one the server wrote into it (a tag in its
 * head); the shell asks the server's version every few seconds and hands it
 * to seen(). Another version, newer or older, reloads the page, but not
 * while text is being written (a line under the header says so, with
 * Reload Now), and never twice for the same version.
 */

import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject, signal } from '@angular/core';

// The page's reload: the browser's, but for the tests.
export const RELOAD = new InjectionToken<() => void>('reload', {
  providedIn: 'root',
  factory: () => () => location.reload(),
});

// Kept for the tab: the server's version the page last reloaded for.
export const RELOADED_KEY = 'autocode.reloaded';

// The version of the page's own files: what the server that served the
// page wrote into it, or null (the development server writes nothing).
export function pageVersion(doc: Document): string | null {
  const tag = doc.querySelector('meta[name="autocode-version"]');
  return tag?.getAttribute('content')?.trim() || null;
}

// The kinds of <input> that hold text somebody types.
const TEXT = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
]);

/*
 * Whether text is being written that a reload would lose: a multi-line
 * text box holds text (an answer, a message, a wake's text, a job's
 * prompt: each is emptied or gone once it is sent), in front or not; or
 * the tab is in front and the cursor stands in a text field that holds
 * text. A filter in a toolbar does not count: it is no text to send.
 */
export function writing(doc: Document): boolean {
  for (const area of Array.from(doc.querySelectorAll('textarea')))
    if (area.value.trim()) return true;
  if (doc.visibilityState !== 'visible') return false;
  const at = doc.activeElement;
  return (
    at instanceof HTMLInputElement &&
    TEXT.has(at.type) &&
    !!at.value.trim() &&
    !at.closest('.toolbar')
  );
}

// Why a page that should reload has not: text is being written, or it
// reloaded for this version already and still is another.
export type Waits = 'writing' | 'again';

@Injectable({ providedIn: 'root' })
export class Upgrade {
  private readonly document = inject(DOCUMENT);
  private readonly reload = inject(RELOAD);

  // the version of the page's own files
  readonly own = signal(pageVersion(this.document));
  // the server's version, while it is another than the page's
  readonly server = signal<string | null>(null);
  // why the page has not reloaded for it yet
  readonly waits = signal<Waits | null>(null);

  // The server said its version; an answer without one is none.
  seen(version: string): void {
    if (typeof version !== 'string' || !version) return;
    if (this.own() === null) this.own.set(version);
    if (version === this.own()) {
      // page and server agree: nothing is due, and nothing was in vain
      this.server.set(null);
      this.waits.set(null);
      this.note(null);
      return;
    }
    this.server.set(version);
    if (this.noted() === version) this.waits.set('again');
    else if (writing(this.document)) this.waits.set('writing');
    else this.now();
  }

  // Reloads the page for the server's version, at once.
  now(): void {
    const version = this.server();
    if (version) this.note(version);
    this.reload();
  }

  // The tab's note; a browser that keeps none makes no difference but
  // for the guard against a second reload.
  private noted(): string | null {
    try {
      return sessionStorage.getItem(RELOADED_KEY);
    } catch {
      return null;
    }
  }

  private note(version: string | null): void {
    try {
      if (version === null) sessionStorage.removeItem(RELOADED_KEY);
      else sessionStorage.setItem(RELOADED_KEY, version);
    } catch {}
  }
}
