/*
 * Unit tests of the app shell: the server ID and version, the favicon before
 * the title, admin sign-in kept for the tab or the browser, refused consumer
 * and session tokens, sign out, the light/dark switch, and the Inbox tab's
 * highlight while something waits for the owner.
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ADMIN,
  CONSUMER,
  button,
  el,
  settle,
  setup,
  text,
  type,
} from '../testing/helpers';
import { REFRESH_MS } from './agents/agents-page';
import { Api } from './api';
import { App } from './app';
import { TOKEN_KEY } from './auth';
import { litHref } from './favicon';
import { InboxCount } from './inbox-count';
import { THEME_KEY } from './theme';
import { RELOAD, RELOADED_KEY } from './upgrade';

describe('App (shell)', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<App>;
  // the page's reload (1.3.2): never the test runner's own page
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    reload = vi.fn();
    http = setup([{ provide: RELOAD, useValue: reload }]);
  });

  afterEach(() => http.verify());

  async function start(): Promise<HTMLElement> {
    fixture = TestBed.createComponent(App);
    http
      .expectOne('/v1/info')
      .flush({ id: 'web-smoke', version: '0.1.0-build12' });
    await settle(fixture);
    return el(fixture);
  }

  async function signIn(
    page: HTMLElement,
    token: string,
    kind: string,
    stay = false,
    // how much waits for the owner in the Inbox
    open = 0,
  ): Promise<void> {
    type(page.querySelector('#token'), token);
    if (stay) {
      const box = page.querySelector('label.check input') as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    }
    button(page, 'Sign In')!.click();
    http.expectOne('/v1/whoami').flush({ kind });
    await settle(fixture);
    // signed in, the shell asks at once what waits for the owner
    if (kind === 'admin') {
      http.expectOne('/v1/inbox/count').flush({ open });
      await settle(fixture);
    }
  }

  it('shows Autocode, its version, and the sign-in form', async () => {
    const page = await start();
    expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
    expect(page.querySelector('#token')).not.toBeNull();
    expect(page.querySelector('nav')).toBeNull();
    // The form's texts (the owner, 2026-11-02): only its heading above the
    // field, no visible label on it (its name stays Token), a short checkbox
    // label.
    expect(page.querySelector('.sign-in p')).toBeNull();
    expect(page.querySelector('label[for=token]')).toBeNull();
    expect(page.querySelector('#token')!.getAttribute('aria-label')).toBe(
      'Token',
    );
    expect(page.querySelector('#token')!.getAttribute('placeholder')).toBe(
      'admin token',
    );
    expect(text(page.querySelector('.sign-in label.check'))).toBe(
      'Stay signed in',
    );
  });

  it('the header shows the favicon before "Autocode", hidden from assistive tech', async () => {
    const page = await start();
    const title = page.querySelector('header h1')!;
    const icon = title.querySelector('svg.logo')!;
    expect(icon).not.toBeNull();
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    // First in the title, before the word Autocode.
    expect(title.firstElementChild).toBe(icon);
    const word = [...title.childNodes].find(
      (n) =>
        n.nodeType === Node.TEXT_NODE && n.textContent!.includes('Autocode'),
    )!;
    expect(
      icon.compareDocumentPosition(word) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The favicon's triangle: a 16 px grid, a 2 px outline, round corners.
    expect(icon.getAttribute('viewBox')).toBe('0 0 16 16');
    expect(icon.getAttribute('fill')).toBe('none');
    expect(icon.getAttribute('stroke-width')).toBe('2');
    expect(icon.getAttribute('stroke-linejoin')).toBe('round');
    expect(icon.getAttribute('stroke-linecap')).toBe('round');
    const paths = [...icon.querySelectorAll('path')];
    expect(paths.map((p) => p.getAttribute('d'))).toEqual([
      'M8 2 14.5 13.5 1.5 13.5Z',
    ]);
    // It adds no text: the title still reads Autocode and its version.
    expect(icon.textContent).toBe('');
    expect(text(title)).toBe('Autocode v0.1.0-build12');
  });

  it('an admin token opens the pages with full control', async () => {
    const page = await start();
    await signIn(page, ADMIN, 'admin');
    expect(page.querySelector('#token')).toBeNull();
    expect([...page.querySelectorAll('nav a')].map((a) => text(a))).toEqual([
      'Hosts',
      'Agents',
      // the third, after Agents (1.4.0; the owner, 2026-12-05: "make Graph
      // tab third (after agents)")
      'Graph',
      'Inbox',
      'Messages',
      'Locks',
      'Wakes',
      'Jobs',
      'Costs',
      'History',
      'Settings',
      'Help',
    ]);
    expect(
      [...page.querySelectorAll('nav a')].map((a) => a.getAttribute('href')),
    ).toEqual([
      '/hosts',
      '/agents',
      '/graph',
      '/inbox',
      '/messages',
      '/locks',
      '/wakes',
      '/jobs',
      '/costs',
      '/history',
      '/settings',
      '/help',
    ]);
    expect(text(page.querySelector('.who'))).toBe('admin');
    // kept for this tab only
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe(ADMIN);
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('"Stay signed in" keeps the token on this browser', async () => {
    const page = await start();
    await signIn(page, ADMIN, 'admin', true);
    expect(localStorage.getItem(TOKEN_KEY)).toBe(ADMIN);
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('the consumer token is refused: the form stays and asks for the admin token', async () => {
    const page = await start();
    await signIn(page, CONSUMER, 'consumer', true);
    expect(page.querySelector('nav')).toBeNull();
    expect(page.querySelector('#token')).not.toBeNull();
    expect(text(page.querySelector('[role=alert]'))).toContain(
      'Sign in with the admin token.',
    );
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('a session token is refused with a clear message', async () => {
    const page = await start();
    await signIn(page, 'acs_agent', 'session');
    expect(page.querySelector('nav')).toBeNull();
    expect(text(page.querySelector('[role=alert]'))).toContain(
      "agent's session token",
    );
  });

  it('sign out goes back to the sign-in form and forgets the token', async () => {
    const page = await start();
    await signIn(page, ADMIN, 'admin');
    button(page, 'Sign Out')!.click();
    await settle(fixture);
    expect(page.querySelector('#token')).not.toBeNull();
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  /*
   * 1.1.0-rc2 (the owner, 2026-11-20: "also, add red-pink hilight at the
   * top of inbox tab when it has messages for us", then "i dont see
   * red-pink hilight on inbox tab when we have messages").
   */
  describe("the Inbox tab's highlight", () => {
    const tab = (page: HTMLElement) =>
      [...page.querySelectorAll('nav a')].find((a) => text(a) === 'Inbox')!;

    it('is on while something waits for the owner, and says how much; no other tab has it', async () => {
      const page = await start();
      await signIn(page, ADMIN, 'admin', false, 3);
      expect(tab(page).classList).toContain('has-items');
      expect(tab(page).getAttribute('title')).toBe('3 items wait for you');
      expect(page.querySelectorAll('nav a.has-items').length).toBe(1);
    });

    it('is off with nothing waiting', async () => {
      const page = await start();
      await signIn(page, ADMIN, 'admin');
      expect(tab(page).classList).not.toContain('has-items');
      expect(tab(page).getAttribute('title')).toBeNull();
    });

    it('follows the Inbox list as it loads: an answer or a Close shows at once', async () => {
      const page = await start();
      await signIn(page, ADMIN, 'admin', false, 1);
      expect(tab(page).getAttribute('title')).toBe('1 item waits for you');
      // the Inbox page loads its list: the answer carries the number
      const list = TestBed.inject(Api).inbox();
      http.expectOne('/v1/inbox').flush({ items: [], open: 0 });
      await list;
      await settle(fixture);
      expect(tab(page).classList).not.toContain('has-items');
      // an older server's answer has no number: the tab stays as it is
      const again = TestBed.inject(Api).inbox();
      http.expectOne('/v1/inbox').flush({ items: [] });
      await again;
      await settle(fixture);
      expect(tab(page).classList).not.toContain('has-items');
    });

    it('asks again every 10 seconds, one request at a time; a failed one keeps what it showed; sign out ends it', async () => {
      // the clock is the test's from the start: the shell's timer is set
      // at the sign-in
      vi.useFakeTimers();
      const tick = async (ms = 0) => {
        await vi.advanceTimersByTimeAsync(ms);
        // the shell's other question, the server's version (1.3.2), gets
        // the same answer each time
        for (const asked of http.match('/v1/info'))
          if (!asked.cancelled)
            asked.flush({ id: 'web-smoke', version: '0.1.0-build12' });
        for (let i = 0; i < 3; i++) {
          fixture.detectChanges();
          await vi.advanceTimersByTimeAsync(0);
        }
      };
      const count = () => http.expectOne('/v1/inbox/count');
      try {
        fixture = TestBed.createComponent(App);
        http
          .expectOne('/v1/info')
          .flush({ id: 'web-smoke', version: '0.1.0-build12' });
        await tick();
        const page = el(fixture);
        const signInNow = async (open: number) => {
          type(page.querySelector('#token'), ADMIN);
          button(page, 'Sign In')!.click();
          http.expectOne('/v1/whoami').flush({ kind: 'admin' });
          await tick();
          count().flush({ open });
          await tick();
        };
        await signInNow(2);
        expect(tab(page).getAttribute('title')).toBe('2 items wait for you');
        await tick(REFRESH_MS - 1);
        http.expectNone('/v1/inbox/count');
        await tick(1);
        const slow = count();
        await tick(REFRESH_MS);
        http.expectNone('/v1/inbox/count');
        slow.flush({ open: 0 });
        await tick();
        expect(tab(page).classList).not.toContain('has-items');
        await tick(REFRESH_MS);
        count().flush({ open: 5 });
        await tick();
        expect(tab(page).getAttribute('title')).toBe('5 items wait for you');
        // the server does not answer: the tab keeps what it showed
        await tick(REFRESH_MS);
        count().flush('down', { status: 502, statusText: 'Bad Gateway' });
        await tick();
        expect(tab(page).classList).toContain('has-items');
        button(page, 'Sign Out')!.click();
        await tick(3 * REFRESH_MS);
        http.expectNone('/v1/inbox/count');
        // signed in again, it starts from nothing
        await signInNow(0);
        expect(tab(page).classList).not.toContain('has-items');
      } finally {
        fixture.destroy();
        vi.useRealTimers();
      }
    });
  });

  /*
   * The owner, 2026-11-24: "implement change in favicon when we have unreads
   * in inbox (xcept for reports). i want triangle to befilled with gradiend
   * to a lighter color like it is lit". The count is the Inbox tab's: the
   * server leaves reports out of it.
   */
  describe('the favicon', () => {
    const PLAIN = 'data:image/svg+xml,<svg xmlns="plain"/>';
    let icon: HTMLLinkElement;

    beforeEach(() => {
      icon = document.createElement('link');
      icon.rel = 'icon';
      icon.setAttribute('href', PLAIN);
      document.head.append(icon);
    });
    afterEach(() => icon.remove());

    it('is lit while something waits for the owner, and plain again after an answer or a Close', async () => {
      const page = await start();
      // signed out: the page's own icon
      expect(icon.getAttribute('href')).toBe(PLAIN);
      await signIn(page, ADMIN, 'admin', false, 2);
      expect(icon.getAttribute('href')).toBe(litHref);
      // the header's triangle stays an outline
      expect(page.querySelector('svg.logo')!.getAttribute('fill')).toBe('none');
      // the Inbox page loads its list: nothing waits any more
      const list = TestBed.inject(Api).inbox();
      http.expectOne('/v1/inbox').flush({ items: [], open: 0 });
      await list;
      await settle(fixture);
      expect(icon.getAttribute('href')).toBe(PLAIN);
    });

    it('stays plain with nothing waiting, and goes plain at Sign Out', async () => {
      const page = await start();
      await signIn(page, ADMIN, 'admin');
      expect(icon.getAttribute('href')).toBe(PLAIN);
      TestBed.inject(InboxCount).open.set(1);
      await settle(fixture);
      expect(icon.getAttribute('href')).toBe(litHref);
      button(page, 'Sign Out')!.click();
      await settle(fixture);
      expect(icon.getAttribute('href')).toBe(PLAIN);
    });
  });

  /*
   * 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh when
   * new autocode version is available, so that i dont have to press page
   * reload in that case and dont forget to do so").
   */
  describe('the reload after an upgrade', () => {
    const INFO = { id: 'web-smoke', version: '0.1.0-build12' };
    const NEXT = { id: 'web-smoke', version: '0.1.1-build13' };
    const added: Element[] = [];
    const line = (page: HTMLElement) => page.querySelector('p.upgrade');
    const info = () => http.expectOne('/v1/info');
    const tick = async (ms = 0) => {
      await vi.advanceTimersByTimeAsync(ms);
      for (let i = 0; i < 3; i++) {
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    // The shell under the test's clock, with the server's first answer.
    async function begin(first: object | null = INFO): Promise<HTMLElement> {
      vi.useFakeTimers();
      fixture = TestBed.createComponent(App);
      if (first) info().flush(first);
      await tick();
      return el(fixture);
    }
    function draft(text: string): HTMLTextAreaElement {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.append(area);
      added.push(area);
      return area;
    }

    afterEach(() => {
      for (const node of added.splice(0)) node.remove();
      fixture?.destroy();
      vi.useRealTimers();
    });

    it('asks the server its version every 10 seconds, signed in or not, and reloads the page when it is another', async () => {
      const page = await begin();
      expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
      // not before its time
      await tick(REFRESH_MS - 1);
      http.expectNone('/v1/info');
      await tick(1);
      info().flush(INFO);
      await tick();
      expect(reload).not.toHaveBeenCalled();
      expect(line(page)).toBeNull();
      // signed out all along: the sign-in form is up
      expect(page.querySelector('#token')).not.toBeNull();
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('0.1.1-build13');
    });

    it('one request at a time; a check that fails says nothing, and the next one counts', async () => {
      const page = await begin();
      await tick(REFRESH_MS);
      const slow = info();
      await tick(REFRESH_MS);
      http.expectNone('/v1/info');
      slow.flush('down', { status: 502, statusText: 'Bad Gateway' });
      await tick();
      expect(reload).not.toHaveBeenCalled();
      // the header keeps the version it showed, and no error
      expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
      expect(page.querySelector('h1 .errmsg')).toBeNull();
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a server that did not answer at the start is asked again, and the header shows its version then', async () => {
      const page = await begin(null);
      info().flush('down', { status: 502, statusText: 'Bad Gateway' });
      await tick();
      expect(text(page.querySelector('h1 .errmsg'))).toContain(
        'server not reachable',
      );
      await tick(REFRESH_MS);
      info().flush(INFO);
      await tick();
      expect(page.querySelector('h1 .errmsg')).toBeNull();
      expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
      expect(reload).not.toHaveBeenCalled();
    });

    it("the header shows the page's own version, the one the server wrote into the page", async () => {
      const meta = document.createElement('meta');
      meta.name = 'autocode-version';
      meta.content = '0.1.0-build12';
      document.head.append(meta);
      added.push(meta);
      // the first answer is a newer server's already: the page is the older
      const page = await begin(NEXT);
      expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('asks at once when the tab comes to the front or goes to the back', async () => {
      await begin();
      await tick(1000);
      http.expectNone('/v1/info');
      document.dispatchEvent(new Event('visibilitychange'));
      await tick();
      info().flush(NEXT);
      await tick();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('while text is being written it waits: a line under the header says so, with Reload Now', async () => {
      const page = await begin();
      const area = draft('Use the v3 split, and');
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(reload).not.toHaveBeenCalled();
      expect(text(line(page))).toBe(
        'v0.1.1-build13 is installed. The page reloads once your text is ' +
          'sent or cleared. Reload Now',
      );
      expect(line(page)!.getAttribute('role')).toBe('status');
      // under the header, above the rest
      expect(page.querySelector('header.top + p.upgrade')).toBe(line(page));
      // the header still shows the page's own version
      expect(text(page.querySelector('h1'))).toBe('Autocode v0.1.0-build12');
      // the text is sent or cleared: the next check reloads
      area.value = '';
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('Reload Now reloads at once; the line goes when the server is back at the page’s version', async () => {
      const page = await begin();
      draft('a draft');
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(line(page)).not.toBeNull();
      await tick(REFRESH_MS);
      info().flush(INFO);
      await tick();
      expect(line(page)).toBeNull();
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      button(line(page)!, 'Reload Now')!.click();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('0.1.1-build13');
    });

    it('after a reload that changed nothing it does not reload again: the line says both versions', async () => {
      sessionStorage.setItem(RELOADED_KEY, '0.1.1-build13');
      const meta = document.createElement('meta');
      meta.name = 'autocode-version';
      meta.content = '0.1.0-build12';
      document.head.append(meta);
      added.push(meta);
      const page = await begin(NEXT);
      await tick(REFRESH_MS);
      info().flush(NEXT);
      await tick();
      expect(reload).not.toHaveBeenCalled();
      expect(text(line(page))).toBe(
        'The server runs v0.1.1-build13; this page is v0.1.0-build12. ' +
          'Reload Now',
      );
      button(line(page)!, 'Reload Now')!.click();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('ends with the page', async () => {
      await begin();
      fixture.destroy();
      await vi.advanceTimersByTimeAsync(3 * REFRESH_MS);
      http.expectNone('/v1/info');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      http.expectNone('/v1/info');
    });
  });

  it('the light/dark switch changes the page and is remembered', async () => {
    const page = await start();
    const root = document.documentElement;
    expect(root.classList.contains('dark')).toBe(true);
    button(page, 'Light or dark')!.click();
    await settle(fixture);
    expect(root.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    button(page, 'Light or dark')!.click();
    await settle(fixture);
    expect(root.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
  });
});
