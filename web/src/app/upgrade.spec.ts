/*
 * Unit tests of the page's reload after an upgrade (1.3.2; the owner,
 * 2026-11-30: "implement now web ui auto-refresh when new autocode version
 * is available, so that i dont have to press page reload in that case and
 * dont forget to do so"): the page's own version, the reload when the
 * server runs another one, the wait while text is being written, and no
 * second reload for the same version.
 */

import { TestBed } from '@angular/core/testing';
import { setup } from '../testing/helpers';
import {
  pageVersion,
  RELOAD,
  RELOADED_AT_KEY,
  RELOADED_KEY,
  Upgrade,
  writing,
} from './upgrade';

describe('Upgrade (the page reloads itself)', () => {
  let reload: ReturnType<typeof vi.fn>;
  const added: Element[] = [];

  // An element in the page, gone after the test.
  function add<T extends Element>(node: T, into: Element = document.body): T {
    into.append(node);
    added.push(node);
    return node;
  }
  function tag(version: string): HTMLMetaElement {
    const meta = document.createElement('meta');
    meta.name = 'autocode-version';
    meta.content = version;
    return add(meta, document.head);
  }
  function field(
    kind: 'input' | 'textarea',
    value: string,
    into?: Element,
  ): HTMLInputElement | HTMLTextAreaElement {
    const node = document.createElement(kind);
    node.value = value;
    return add(node, into);
  }
  function toolbar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    return add(bar);
  }
  // The tab in front, or behind another.
  function tab(state: 'visible' | 'hidden'): void {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
  }
  function start(): Upgrade {
    return TestBed.inject(Upgrade);
  }

  beforeEach(() => {
    reload = vi.fn();
    setup([{ provide: RELOAD, useValue: reload }]);
    tab('visible');
  });
  afterEach(() => {
    for (const node of added.splice(0)) node.remove();
    (document.activeElement as HTMLElement | null)?.blur?.();
    // the document's own answer again
    delete (document as { visibilityState?: string }).visibilityState;
  });

  describe("the page's own version", () => {
    it('is the one the server wrote into the page', () => {
      expect(pageVersion(document)).toBeNull();
      tag('1.3.2-build112');
      expect(pageVersion(document)).toBe('1.3.2-build112');
      const upgrade = start();
      expect(upgrade.own()).toBe('1.3.2-build112');
      // the server says the same: nothing to do
      upgrade.seen('1.3.2-build112');
      expect(reload).not.toHaveBeenCalled();
      expect(upgrade.server()).toBeNull();
      expect(upgrade.waits()).toBeNull();
    });

    it("without the tag (the development server) is the server's first answer", () => {
      const upgrade = start();
      expect(upgrade.own()).toBeNull();
      upgrade.seen('1.3.2-dev');
      expect(upgrade.own()).toBe('1.3.2-dev');
      expect(reload).not.toHaveBeenCalled();
      upgrade.seen('1.3.2-dev');
      expect(reload).not.toHaveBeenCalled();
      // an empty tag is no version
      tag('  ');
      expect(pageVersion(document)).toBeNull();
    });
  });

  describe('the server runs another version', () => {
    it('the page reloads itself, once, and notes for its tab which version it reloaded for', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      upgrade.seen('1.3.1-build111');
      expect(sessionStorage.getItem(RELOADED_KEY)).toBeNull();
      upgrade.seen('1.3.2-build112');
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('1.3.2-build112');
      expect(upgrade.server()).toBe('1.3.2-build112');
    });

    it('an older one too: the files are the server’s again after a step back', () => {
      tag('1.3.2-build112');
      const upgrade = start();
      upgrade.seen('1.3.1-build111');
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('1.3.1-build111');
    });

    it('a page without the tag reloads when the answer changes after the first', () => {
      const upgrade = start();
      upgrade.seen('1.3.1-dev');
      upgrade.seen('1.3.2-dev');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('an answer without a version (not this server’s) is no version: nothing happens', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      for (const none of ['', undefined, null, 7])
        upgrade.seen(none as unknown as string);
      expect(reload).not.toHaveBeenCalled();
      expect(upgrade.server()).toBeNull();
      expect(upgrade.own()).toBe('1.3.1-build111');
    });
  });

  describe('it waits while you write', () => {
    it('a multi-line text box that holds text holds the reload back, in front or not; emptied, the page reloads', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      const answer = field('textarea', 'Use the v3 split, and');
      for (const state of ['visible', 'hidden'] as const) {
        tab(state);
        expect(writing(document), state).toBe(true);
        upgrade.seen('1.3.2-build112');
        expect(reload, state).not.toHaveBeenCalled();
        expect(upgrade.server(), state).toBe('1.3.2-build112');
        expect(upgrade.waits(), state).toBe('writing');
      }
      // nothing noted: it has not reloaded
      expect(sessionStorage.getItem(RELOADED_KEY)).toBeNull();
      // only spaces are no text
      answer.value = '  \n ';
      expect(writing(document)).toBe(false);
      upgrade.seen('1.3.2-build112');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    /*
     * The review before 1.3.2: an answer in one's own words, a reason, a
     * note, a check's command are single-line fields; with a rule that
     * went by the cursor they were lost once the cursor moved on or the
     * tab went to the back. The templates mark the fields that hold a text
     * until it is sent (data-draft, on the field or around it).
     */
    it('a single-line field that is marked as a draft holds it back like a text box: wherever the cursor is, in front or not', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      const reason = field('input', 'The path is outside the project');
      reason.setAttribute('data-draft', '');
      // the cursor is elsewhere
      const other = add(document.createElement('button'));
      other.focus();
      for (const state of ['visible', 'hidden'] as const) {
        tab(state);
        expect(writing(document), state).toBe(true);
        upgrade.seen('1.3.2-build112');
        expect(reload, state).not.toHaveBeenCalled();
        expect(upgrade.waits(), state).toBe('writing');
      }
      reason.value = ' ';
      expect(writing(document)).toBe(false);
      upgrade.seen('1.3.2-build112');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a field inside a marked part of the page is a draft too (a rule that is edited, a setting whose value differs)', () => {
      const part = add(document.createElement('div'));
      const value = field('input', '2m', part);
      expect(writing(document)).toBe(false);
      part.setAttribute('data-draft', '');
      expect(writing(document)).toBe(true);
      value.value = '';
      expect(writing(document)).toBe(false);
      value.value = '2m';
      part.removeAttribute('data-draft');
      expect(writing(document)).toBe(false);
    });

    it('not a field that is not marked, whatever it holds and wherever the cursor is: a filter, a form\u2019s Agent ID, a saved value', () => {
      const filter = field('input', 'kaggle:*', toolbar()) as HTMLInputElement;
      filter.focus();
      expect(document.activeElement).toBe(filter);
      expect(writing(document)).toBe(false);
      const agent = field('input', 'kaggle:lead') as HTMLInputElement;
      agent.focus();
      expect(writing(document)).toBe(false);
      // a marked box that is no text field holds nothing back
      const box = field('input', 'on') as HTMLInputElement;
      box.type = 'checkbox';
      box.setAttribute('data-draft', '');
      expect(writing(document)).toBe(false);
      // the token on the sign-in form is a text field
      const token = field('input', 'aca_x') as HTMLInputElement;
      token.type = 'password';
      token.setAttribute('data-draft', '');
      expect(writing(document)).toBe(true);
    });

    it('Reload Now reloads at once, whatever is being written', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      field('textarea', 'a draft');
      upgrade.seen('1.3.2-build112');
      expect(reload).not.toHaveBeenCalled();
      upgrade.now();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('1.3.2-build112');
    });

    it('the server back at the page’s version meanwhile: nothing is due any more', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      field('textarea', 'a draft');
      upgrade.seen('1.3.2-build112');
      expect(upgrade.waits()).toBe('writing');
      upgrade.seen('1.3.1-build111');
      expect(upgrade.server()).toBeNull();
      expect(upgrade.waits()).toBeNull();
      expect(reload).not.toHaveBeenCalled();
    });
  });

  describe('never in a loop', () => {
    it('a page that still differs from the version it reloaded for does not reload again by itself', () => {
      // the tab reloaded for build 112 and still got build 111's page
      sessionStorage.setItem(RELOADED_KEY, '1.3.2-build112');
      tag('1.3.1-build111');
      const upgrade = start();
      for (let i = 0; i < 3; i++) upgrade.seen('1.3.2-build112');
      expect(reload).not.toHaveBeenCalled();
      expect(upgrade.server()).toBe('1.3.2-build112');
      expect(upgrade.waits()).toBe('again');
      // by hand it still can
      upgrade.now();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('for yet another version it reloads again; once page and server agree the note is dropped', () => {
      sessionStorage.setItem(RELOADED_KEY, '1.3.2-build112');
      tag('1.3.2-build112');
      const upgrade = start();
      upgrade.seen('1.3.2-build112');
      expect(sessionStorage.getItem(RELOADED_KEY)).toBeNull();
      expect(reload).not.toHaveBeenCalled();
      upgrade.seen('1.3.3-build113');
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(RELOADED_KEY)).toBe('1.3.3-build113');
    });

    it('right after its own reload was asked for, a second answer does not ask again', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      upgrade.seen('1.3.2-build112');
      upgrade.seen('1.3.2-build112');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    /*
     * The review before 1.3.2: two servers with two versions behind one
     * address would reload the page at every other check, since the note
     * goes whenever page and server agree.
     */
    it('by itself at most once a minute: two versions in turn do not reload the page again and again', () => {
      const clock = vi.spyOn(Date, 'now');
      try {
        clock.mockReturnValue(1_000_000);
        tag('1.3.1-build111');
        const upgrade = start();
        upgrade.seen('1.3.2-build112');
        expect(reload).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem(RELOADED_AT_KEY)).toBe('1000000');
        // the page came from the older server again; that one answers,
        // then the newer one, ten seconds apart
        clock.mockReturnValue(1_010_000);
        upgrade.seen('1.3.1-build111');
        expect(sessionStorage.getItem(RELOADED_KEY)).toBeNull();
        // when it last reloaded stays noted
        expect(sessionStorage.getItem(RELOADED_AT_KEY)).toBe('1000000');
        clock.mockReturnValue(1_020_000);
        upgrade.seen('1.3.2-build112');
        expect(reload).toHaveBeenCalledTimes(1);
        expect(upgrade.waits()).toBe('again');
        // a third version within the minute waits as well
        upgrade.seen('1.3.3-build113');
        expect(reload).toHaveBeenCalledTimes(1);
        expect(upgrade.waits()).toBe('again');
        // a minute after its reload it may again
        clock.mockReturnValue(1_060_000);
        upgrade.seen('1.3.3-build113');
        expect(reload).toHaveBeenCalledTimes(2);
        expect(sessionStorage.getItem(RELOADED_AT_KEY)).toBe('1060000');
      } finally {
        clock.mockRestore();
      }
    });

    it('a time of the last reload that lies ahead (the clock was set back) is no time', () => {
      const clock = vi.spyOn(Date, 'now');
      try {
        clock.mockReturnValue(1_000_000);
        sessionStorage.setItem(RELOADED_AT_KEY, '5000000');
        tag('1.3.1-build111');
        const upgrade = start();
        upgrade.seen('1.3.2-build112');
        expect(reload).toHaveBeenCalledTimes(1);
        // and one that is no number
        sessionStorage.setItem(RELOADED_AT_KEY, 'soon');
        sessionStorage.removeItem(RELOADED_KEY);
        upgrade.seen('1.3.3-build113');
        expect(reload).toHaveBeenCalledTimes(2);
      } finally {
        clock.mockRestore();
      }
    });

    it('an already reloaded page with text being written says both versions, not that it waits for the text', () => {
      sessionStorage.setItem(RELOADED_KEY, '1.3.2-build112');
      tag('1.3.1-build111');
      const upgrade = start();
      field('textarea', 'a draft');
      upgrade.seen('1.3.2-build112');
      expect(upgrade.waits()).toBe('again');
      expect(reload).not.toHaveBeenCalled();
    });

    /*
     * The review before 1.3.2: without the tab's storage there is no note,
     * so nothing would stop a second reload; and the sign-in is kept there
     * too, so a reload would sign the owner out.
     */
    it('a browser that keeps nothing for the tab does not reload by itself: the line, and Reload Now', () => {
      const set = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new Error('denied');
        });
      try {
        tag('1.3.1-build111');
        const upgrade = start();
        upgrade.seen('1.3.2-build112');
        expect(reload).not.toHaveBeenCalled();
        expect(upgrade.server()).toBe('1.3.2-build112');
        expect(upgrade.waits()).toBe('again');
        upgrade.now();
        expect(reload).toHaveBeenCalledTimes(1);
      } finally {
        set.mockRestore();
      }
    });
  });
});
