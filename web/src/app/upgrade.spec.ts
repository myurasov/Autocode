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
import { pageVersion, RELOAD, RELOADED_KEY, Upgrade, writing } from './upgrade';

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

    it('a text field with the cursor in it and text holds it back while the tab is in front', () => {
      tag('1.3.1-build111');
      const upgrade = start();
      const value = field('input', '2m') as HTMLInputElement;
      // the cursor is elsewhere: a field with text alone does not
      expect(writing(document)).toBe(false);
      value.focus();
      expect(document.activeElement).toBe(value);
      expect(writing(document)).toBe(true);
      upgrade.seen('1.3.2-build112');
      expect(reload).not.toHaveBeenCalled();
      expect(upgrade.waits()).toBe('writing');
      // behind another tab nobody types: the page reloads
      tab('hidden');
      expect(writing(document)).toBe(false);
      upgrade.seen('1.3.2-build112');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('not an empty field, a filter in a toolbar, a checkbox or a button', () => {
      const empty = field('input', '') as HTMLInputElement;
      empty.focus();
      expect(writing(document)).toBe(false);
      const filter = field('input', 'kaggle:*', toolbar()) as HTMLInputElement;
      filter.focus();
      expect(document.activeElement).toBe(filter);
      expect(writing(document)).toBe(false);
      const box = field('input', 'on') as HTMLInputElement;
      box.type = 'checkbox';
      box.focus();
      expect(writing(document)).toBe(false);
      const button = add(document.createElement('button'));
      button.focus();
      expect(writing(document)).toBe(false);
      // a password field (the token on the sign-in form) is a text field
      const token = field('input', 'aca_x') as HTMLInputElement;
      token.type = 'password';
      token.focus();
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
  });
});
