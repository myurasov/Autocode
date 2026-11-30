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
 * while a text that is not sent would be lost (a line under the header
 * says so, with Reload Now), never twice for the same version, and by
 * itself at most once a minute.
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
// When it last reloaded, by itself or at Reload Now (ms): by itself at
// most once a minute.
export const RELOADED_AT_KEY = 'autocode.reloaded-at';
// Written and read back to see whether the browser keeps notes at all.
const PROBE_KEY = 'autocode.reloaded-probe';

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
 * Whether the page holds a text that is not sent, which a reload would
 * lose: a multi-line text box with text (an answer, a message, a wake's
 * text, a job's prompt), or a single-line field with text that the
 * templates mark as a draft (data-draft, on the field or on a part of the
 * page around it: an answer in one's own words, a reason, a note, a
 * form's fields that are emptied once it is sent, a rule in its editor, a
 * setting's value while it differs from the saved one). Each is emptied or
 * gone once it is sent. Wherever the cursor is, and in front or not (the
 * review before 1.3.2: by the cursor, a text was lost once the cursor
 * moved on). A filter, and a field that keeps its value after a send, are
 * not marked.
 */
export function writing(doc: Document): boolean {
  for (const area of Array.from(doc.querySelectorAll('textarea')))
    if (area.value.trim()) return true;
  for (const field of Array.from(doc.querySelectorAll('input')))
    if (
      TEXT.has(field.type) &&
      field.value.trim() &&
      field.closest('[data-draft]')
    )
      return true;
  return false;
}

// By itself the page reloads at most this often (ms).
export const RELOAD_EVERY_MS = 60_000;

/*
 * Why a page that should reload has not: a text is not sent yet; or it
 * will not by itself (it reloaded for this version already and still is
 * another, it reloaded less than a minute ago, or the browser keeps no
 * note for the tab).
 */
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
      this.drop(RELOADED_KEY);
      return;
    }
    this.server.set(version);
    if (!this.may(version)) this.waits.set('again');
    else if (writing(this.document)) this.waits.set('writing');
    else this.now();
  }

  // Reloads the page for the server's version, at once.
  now(): void {
    const version = this.server();
    if (version) {
      this.keep(RELOADED_KEY, version);
      this.keep(RELOADED_AT_KEY, String(Date.now()));
    }
    this.reload();
  }

  /*
   * Whether the page may reload by itself for this version: not a second
   * time for the same one (the first changed nothing); not within a minute
   * of its last own reload (two servers with two versions behind one
   * address would reload it at every other check); and not when the
   * browser keeps no note for the tab, since nothing would stop a second
   * reload then, and the sign-in is kept there too.
   */
  private may(version: string): boolean {
    if (this.kept(RELOADED_KEY) === version) return false;
    // a time that is no number, or lies ahead (the clock was set back),
    // is no time
    const at = Number(this.kept(RELOADED_AT_KEY));
    const since = Date.now() - at;
    if (at && since >= 0 && since < RELOAD_EVERY_MS) return false;
    return this.keep(PROBE_KEY, '1') && this.kept(PROBE_KEY) === '1';
  }

  private kept(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }

  // Keeps a note for the tab; false when the browser does not.
  private keep(key: string, value: string): boolean {
    try {
      sessionStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  private drop(key: string): void {
    try {
      sessionStorage.removeItem(key);
    } catch {}
  }
}
