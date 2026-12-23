import { createInterface } from 'node:readline/promises';
import type { StitchError } from '@repo-stitcher/core';
import type { MergeProposal, ReviewDecision } from './merge-proposal.js';

export interface TerminalReviewOptions {
  write: (line: string) => void;
  /** Ask one question. Resolves to an empty string when input ends. */
  ask?: (question: string, signal?: AbortSignal) => Promise<string>;
}

async function askTerminal(question: string, signal?: AbortSignal): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question, signal ? { signal } : {});
  } catch {
    return '';
  } finally {
    terminal.close();
  }
}

/** AI edits are never published unseen: someone reviews them, or `--yes` accepts them. */
export function needsApproval(
  options: { prompt?: string; yes?: boolean; dryRun?: boolean },
  interactive: boolean
): StitchError | undefined {
  if (!options.prompt?.trim() || options.yes || options.dryRun || interactive) return undefined;
  return {
    code: 'CONFIG_ERROR',
    field: 'yes',
    message:
      'A feature request needs approval. Run it in a terminal to review the change, or pass --yes to accept it unseen.',
  };
}

/** Review a verified proposal in the terminal. */
export function createTerminalReview({ write, ask = askTerminal }: TerminalReviewOptions) {
  return async (proposal: MergeProposal, signal?: AbortSignal): Promise<ReviewDecision> => {
    if (proposal.problem) write(proposal.problem);
    if (proposal.agent) {
      write('');
      write(proposal.agent.summary);
      write('');
    }
    write(`${proposal.carried.length} files carried over with their history.`);
    for (const file of proposal.files) {
      const by = file.origin === 'agent' ? 'agent' : 'generated';
      write(`  ${file.kind.padEnd(6)} ${file.path} (${by})`);
    }
    write(`Read the files at: ${proposal.directory}`);
    const revisable = proposal.agent !== undefined;
    for (;;) {
      const answer = (
        await ask(
          revisable
            ? 'Publish this? [y]es, [n]o, or type what to change: '
            : 'Publish this? [y]es or [n]o: ',
          signal
        )
      ).trim();
      if (/^y(es)?$/i.test(answer)) return { type: 'approve' };
      if (answer === '' || /^no?$/i.test(answer))
        return { type: 'reject', reason: 'Declined in the terminal.' };
      if (revisable) return { type: 'revise', feedback: answer };
      write('Answer yes or no.');
    }
  };
}
