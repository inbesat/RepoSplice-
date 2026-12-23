import { describe, expect, it } from 'vitest';
import type { MergeProposal } from './merge-proposal.js';
import { createTerminalReview, needsApproval } from './merge-review.js';

const proposal: MergeProposal = {
  directory: '/tmp/child',
  files: [{ path: 'repo-a/src/a.js', kind: 'add', origin: 'agent', newText: 'a' }],
  carried: [{ path: 'repo-b/src/b.js', source: 'B' }],
  agent: { prompt: 'Add a', summary: 'Added a.', model: 'm', tokens: 1 },
};

function review(answers: string[]) {
  const lines: string[] = [];
  const run = createTerminalReview({
    write: line => lines.push(line),
    ask: async () => answers.shift() ?? '',
  });
  return { run, lines };
}

describe('terminal review', () => {
  it('lists the change and approves on yes', async () => {
    const { run, lines } = review(['y']);
    expect(await run(proposal)).toEqual({ type: 'approve' });
    expect(lines.join('\n')).toContain('add    repo-a/src/a.js (agent)');
    expect(lines.join('\n')).toContain('Added a.');
  });

  it('treats end of input as a refusal, never as approval', async () => {
    expect(await review([]).run(proposal)).toMatchObject({ type: 'reject' });
  });

  it('sends anything else back to the agent as feedback', async () => {
    expect(await review(['use a Map']).run(proposal)).toEqual({
      type: 'revise',
      feedback: 'use a Map',
    });
  });

  it('asks again when there is no agent to give feedback to', async () => {
    const plain = { ...proposal };
    delete plain.agent;
    expect(await review(['use a Map', 'yes']).run(plain)).toEqual({ type: 'approve' });
  });

  it('refuses an unattended feature request without --yes', () => {
    expect(needsApproval({ prompt: 'Add it' }, false)).toMatchObject({ field: 'yes' });
    expect(needsApproval({ prompt: 'Add it' }, true)).toBeUndefined();
    expect(needsApproval({ prompt: 'Add it', yes: true }, false)).toBeUndefined();
    expect(needsApproval({ prompt: 'Add it', dryRun: true }, false)).toBeUndefined();
    expect(needsApproval({}, false)).toBeUndefined();
  });
});
