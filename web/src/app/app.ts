/*
 * The root component, the app shell: shows the page's version, checks the
 * saved token at start, and shows the sign-in form or the pages, with Sign
 * out and the light/dark switch. While signed in it asks every 10 seconds how
 * much waits for the owner in the Inbox: the Inbox tab's top edge is red-pink
 * while anything does (1.1.0-rc2; the owner, 2026-11-20), and the page's icon
 * is lit (the owner, 2026-11-24). Signed in or not, it asks the server its
 * version every 10 seconds, and the page reloads itself when that is another
 * than its own (1.3.2; the owner, 2026-11-30: upgrade.ts).
 */

import { DOCUMENT } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
} from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { REFRESH_MS } from './agents/agents-page';
import { Api, type Info } from './api';
import { Auth } from './auth';
import { Favicon } from './favicon';
import { versionText } from './format';
import { InboxCount } from './inbox-count';
import { SignIn } from './sign-in/sign-in';
import { Theme } from './theme';
import { Upgrade } from './upgrade';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, SignIn],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly auth = inject(Auth);
  protected readonly theme = inject(Theme);
  private readonly api = inject(Api);

  protected readonly info = signal<Info | null>(null);
  protected readonly infoError = signal('');
  protected readonly versionText = versionText;
  // How much waits for the owner in the Inbox, and the tab's tooltip for it.
  protected readonly waiting = inject(InboxCount);
  protected readonly waitingText = computed(() => {
    const n = this.waiting.open();
    if (n <= 0) return null;
    return n === 1 ? '1 item waits for you' : `${n} items wait for you`;
  });
  private counting?: ReturnType<typeof setInterval>;
  private asking = false;
  private readonly favicon = inject(Favicon);
  // The reload after an upgrade, and the line that says why it waits.
  protected readonly upgrade = inject(Upgrade);
  private readonly document = inject(DOCUMENT);
  private checking = false;

  constructor() {
    /*
     * The server's version: now, every 10 seconds, and at once when the
     * tab comes to the front or goes to the back (a tab in the back is
     * asked less often by the browser; and in the back nobody types).
     */
    void this.check();
    const checks = setInterval(() => void this.check(), REFRESH_MS);
    const moved = () => void this.check();
    this.document.addEventListener('visibilitychange', moved);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(checks);
      this.document.removeEventListener('visibilitychange', moved);
    });
    void this.auth.restore();
    // the page's icon is lit while anything waits (the owner, 2026-11-24)
    effect(() => this.favicon.show(this.waiting.open() > 0));
    // signed in: ask now, then every 10 seconds; signed out: nothing waits
    effect(() => {
      const signedIn = this.auth.signedIn();
      clearInterval(this.counting);
      this.counting = undefined;
      if (!signedIn) {
        this.waiting.open.set(0);
        return;
      }
      void this.count();
      this.counting = setInterval(() => void this.count(), REFRESH_MS);
    });
    inject(DestroyRef).onDestroy(() => clearInterval(this.counting));
  }

  // One request at a time; a failed one keeps what the tab showed.
  private async count(): Promise<void> {
    if (this.asking) return;
    this.asking = true;
    try {
      await this.api.inboxCount();
    } catch {
    } finally {
      this.asking = false;
    }
  }

  /*
   * Asks the server its ID and version, one request at a time. The first
   * answer fills the header; each one goes to the reload's watch. A check
   * that fails says nothing once the header has its answer (the server
   * restarts during an upgrade): the next one counts.
   */
  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const info = await this.api.info();
      if (!this.info()) this.info.set(info);
      this.infoError.set('');
      this.upgrade.seen(info.version);
    } catch (err) {
      if (!this.info())
        this.infoError.set(`server not reachable: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  protected signOut(): void {
    this.auth.signOut();
  }
}
