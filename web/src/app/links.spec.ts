/*
 * Unit tests of the links from agent and host IDs to their pages: where they
 * lead (the page with the ID to highlight in its address), and that they show
 * the ID as before: code, or plain text; a host's breaking after ":" or "_",
 * an agent's only at its punctuation (the owner, 2026-11-23).
 */

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { el, parts, settle, setup } from '../testing/helpers';
import { AgentLink, HostLink } from './links';

@Component({
  imports: [AgentLink, HostLink],
  template: `
    <p class="agent"><app-agent-link id="kaggle:lead" /></p>
    <p class="plain"><app-agent-link id="kaggle:lead" [plain]="true" /></p>
    <p class="dashed"><app-agent-link id="co-work:update-loop-dev" /></p>
    <p class="far"><app-agent-link id="lab/kaggle:lead" /></p>
    <p class="host"><app-host-link id="machine-b:My-Project:ea8173fe" /></p>
  `,
})
class Links {}

describe('AgentLink and HostLink', () => {
  beforeEach(() => {
    setup();
  });

  async function open(): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(Links);
    await settle(fixture);
    return el(fixture);
  }

  it('an agent ID leads to the Agents page with the agent to highlight', async () => {
    const page = await open();
    const link = page.querySelector('p.agent a')!;
    expect(link.classList).toContain('id-link');
    expect(link.getAttribute('href')).toBe('/agents?agent=kaggle:lead');
    // It may break only after ":" (the owner, 2026-11-03).
    expect(parts(link.querySelector('code'))).toEqual(['kaggle:', 'lead']);
    // In a group's heading row it stays plain text.
    const plain = page.querySelector('p.plain a')!;
    expect(plain.getAttribute('href')).toBe('/agents?agent=kaggle:lead');
    expect(plain.querySelector('code')).toBeNull();
    expect(plain.textContent).toBe('kaggle:lead');
    expect(parts(plain)).toEqual(['kaggle:', 'lead']);
  });

  // The owner, 2026-11-23: "make agent ids columns only breaking at
  // punctuation, now everywhere".
  it('an agent ID breaks right after each punctuation character, in code and in plain text', async () => {
    const page = await open();
    const dashed = page.querySelector('p.dashed a code')!;
    expect(parts(dashed)).toEqual(['co-', 'work:', 'update-', 'loop-', 'dev']);
    expect(dashed.textContent).toBe('co-work:update-loop-dev');
    expect(dashed.classList).toContain('agent-id');
    expect(page.querySelector('p.agent a code')!.classList).toContain(
      'agent-id',
    );
    expect(page.querySelector('p.plain a span')!.classList).toContain(
      'agent-id',
    );
    // a host's ID is not an agent's: it may break anywhere
    expect(page.querySelector('p.host a code')!.classList).not.toContain(
      'agent-id',
    );
  });

  // 1.2.0: an agent of a linked server (SERVER/AGENT) is not on this
  // server's Agents page
  it("another server's agent is plain text: no link to the Agents page", async () => {
    const page = await open();
    expect(page.querySelector('p.far a')).toBeNull();
    const shown = page.querySelector('p.far .id-plain') as HTMLElement;
    expect(shown.textContent).toBe('lab/kaggle:lead');
    expect(shown.getAttribute('title')).toBe('An agent of the server lab');
    // in code, as a local ID is
    expect(shown.querySelector('code')).not.toBeNull();
  });

  it('a host ID leads to the Hosts page with the host to highlight', async () => {
    const page = await open();
    const link = page.querySelector('p.host a')!;
    expect(link.classList).toContain('id-link');
    expect(link.getAttribute('href')).toBe(
      '/hosts?host=machine-b:My-Project:ea8173fe',
    );
    expect(link.querySelector('code')!.textContent).toBe(
      'machine-b:My-Project:ea8173fe',
    );
    expect(parts(link.querySelector('code'))).toEqual([
      'machine-b:',
      'My-Project:',
      'ea8173fe',
    ]);
  });
});
