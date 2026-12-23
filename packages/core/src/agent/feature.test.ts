import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ChatProvider } from '../ai/provider.js';
import type { ChatMessage, ChatResponse, ToolCall } from '../ai/types.js';
import { defaultConfig, type Config } from '../config/schema.js';
import { createFeatureTools, runFeatureAgent, selectFeatureProvider } from './feature.js';

/** Plays one scripted turn per `chat` call, recording what it was sent. */
function scripted(turns: { text?: string; calls?: Omit<ToolCall, 'id'>[] }[]) {
  const seen: ChatMessage[][] = [];
  let index = 0;
  const provider: ChatProvider = {
    name: 'scripted',
    model: 'scripted',
    provider: 'mock',
    id: 'mock/scripted',
    async *chat(messages): AsyncIterable<ChatResponse> {
      seen.push([...messages]);
      const turn = turns[index++] ?? { text: 'done' };
      yield {
        content: turn.text ?? '',
        toolCalls: (turn.calls ?? []).map((call, i) => ({ ...call, id: `c${index}-${i}` })),
        finishReason: turn.calls ? 'tool_calls' : 'stop',
        usage: { input: 10, output: 5, total: 15 },
      };
    },
    countTokens: () => 1,
    isRetryable: () => false,
  };
  return { provider, seen };
}

let root: string;

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

function tool(name: string) {
  const found = createFeatureTools(root).tools.find(entry => entry.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return (args: Record<string, unknown>) => found.execute(args, {} as never);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stitch-feature-'));
  await put('repo-a/src/app.js', 'export const greet = () => "hi";\n');
  await put('repo-b/src/shout.js', 'export const shout = s => s.toUpperCase();\n');
  await put('repo-a/package.json', '{"name":"a"}\n');
  await put('repo-a/LICENSE', 'MIT\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('feature agent tools', () => {
  it('lists, reads and searches the staged tree', async () => {
    const listed = await tool('list_files')({});
    expect(listed._unsafeUnwrap()).toMatchObject({
      files: ['repo-a/LICENSE', 'repo-a/package.json', 'repo-a/src/app.js', 'repo-b/src/shout.js'],
    });
    const read = await tool('read_file')({ path: 'repo-b/src/shout.js' });
    expect(read._unsafeUnwrap()).toMatchObject({ content: expect.stringContaining('toUpperCase') });
    const hits = await tool('search_code')({ text: 'greet' });
    expect(hits._unsafeUnwrap()).toMatchObject({
      matches: [{ path: 'repo-a/src/app.js', line: 1 }],
    });
  });

  it.each([
    ['../outside.js', 'escape'],
    ['/etc/passwd', 'absolute'],
    ['repo-a/../package.json', 'dot segments back to the root'],
    ['.git/config', 'git metadata'],
    ['repo-a/.GIT/hooks/post-checkout', 'git metadata by case'],
    ['repo-a/package.json', 'dependency manifest'],
    ['repo-a/LICENSE', 'license'],
    ['repo-b/bun.lock', 'lockfile'],
    ['src/new.js', 'outside both source folders'],
  ])('refuses to write %s (%s)', async path => {
    const result = await tool('write_file')({ path, content: 'x' });
    expect(result.isErr()).toBe(true);
  });

  it('refuses to follow a link out of the staged tree', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'stitch-outside-'));
    try {
      await symlink(outside, join(root, 'repo-a', 'link'), 'junction');
      const written = await tool('write_file')({ path: 'repo-a/link/x.js', content: 'x' });
      expect(written.isErr()).toBe(true);
      expect((await tool('read_file')({ path: 'repo-a/link/x.js' })).isErr()).toBe(true);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('edits only an exact, unique match', async () => {
    await put('repo-a/src/dup.js', 'a\na\n');
    const edit = tool('edit_file');
    const twice = await edit({ path: 'repo-a/src/dup.js', find: 'a', replace: 'b' });
    expect(twice.isErr()).toBe(true);
    const missing = await edit({ path: 'repo-a/src/dup.js', find: 'z', replace: 'b' });
    expect(missing.isErr()).toBe(true);
    // `$&` must be written literally, not expanded as a replacement pattern.
    const edited = await edit({ path: 'repo-a/src/app.js', find: '"hi"', replace: '"$& hello"' });
    expect(edited.isOk()).toBe(true);
    expect(await readFile(join(root, 'repo-a/src/app.js'), 'utf8')).toContain('"$& hello"');
  });
});

describe('runFeatureAgent', () => {
  const base = { config: defaultConfig, sources: ['acme/a', 'acme/b'] as const };

  it('applies the model edits and reports what changed', async () => {
    const { provider, seen } = scripted([
      { calls: [{ name: 'read_file', arguments: { path: 'repo-a/src/app.js' } }] },
      {
        calls: [
          {
            name: 'write_file',
            arguments: { path: 'repo-a/src/loud.js', content: 'export const loud = 1;\n' },
          },
        ],
      },
      { text: 'Added a loud greeting.' },
    ]);
    const events: string[] = [];
    const run = await runFeatureAgent({
      ...base,
      root,
      prompt: 'Shout the greeting',
      provider,
      reasoning: { emit: event => events.push(event.type) },
    });
    const value = run._unsafeUnwrap();
    expect(value.changed).toEqual(['repo-a/src/loud.js']);
    expect(value.summary).toBe('Added a loud greeting.');
    expect(value.tokens).toBe(45);
    expect(events).toEqual(expect.arrayContaining(['tool_call', 'tool_result', 'plan']));
    expect(seen[0]?.at(-1)?.content).toContain('Shout the greeting');
  });

  it('continues the same conversation when given follow-up feedback', async () => {
    const write = (content: string) => ({
      calls: [{ name: 'write_file', arguments: { path: 'repo-a/x.js', content } }],
    });
    const { provider, seen } = scripted([write('1'), { text: 'one' }, write('2'), { text: 'two' }]);
    const first = await runFeatureAgent({ ...base, root, provider, prompt: 'do it' });
    const second = await runFeatureAgent({
      ...base,
      root,
      provider,
      prompt: 'the test failed',
      history: first._unsafeUnwrap().messages,
    });
    expect(second._unsafeUnwrap().summary).toBe('two');
    const sent = seen[2]?.map(message => message.content).join('\n');
    expect(sent).toContain('do it');
    expect(sent).toContain('the test failed');
  });

  it('fails when the model changes nothing, instead of claiming success', async () => {
    const { provider } = scripted([{ text: 'All done!' }]);
    const run = await runFeatureAgent({ ...base, root, prompt: 'Do something', provider });
    expect(run._unsafeUnwrapErr()).toMatchObject({
      code: 'AI_PROVIDER_ERROR',
      message: expect.stringContaining('no changes'),
    });
  });
});

describe('selectFeatureProvider', () => {
  const withConfig = (patch: Partial<Config>): Config => ({ ...defaultConfig, ...patch });

  it('explains what to set when no provider is configured', () => {
    expect(selectFeatureProvider(defaultConfig, {})._unsafeUnwrapErr()).toMatchObject({
      code: 'CONFIG_ERROR',
      message: expect.stringContaining('ANTHROPIC_API_KEY'),
    });
  });

  it('uses the configured key and strips the registry prefix from the model', () => {
    const config = withConfig({
      openrouter: { apiKey: 'k', defaultModel: 'openrouter/openai/gpt-4o' },
    });
    expect(selectFeatureProvider(config, {})._unsafeUnwrap()).toMatchObject({
      provider: 'openrouter',
      model: 'openai/gpt-4o',
    });
  });

  it('honours an explicit provider and model', () => {
    const config = withConfig({
      anthropic: { apiKey: 'k' },
      ollama: { baseUrl: 'http://127.0.0.1:11434/v1' },
      agent: { ...defaultConfig.agent, provider: 'ollama', model: 'qwen3-coder' },
    });
    expect(selectFeatureProvider(config, {})._unsafeUnwrap()).toEqual({
      provider: 'ollama',
      model: 'qwen3-coder',
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
  });

  it('refuses a registry model that cannot call tools', () => {
    const config = withConfig({
      openrouter: { apiKey: 'k', defaultModel: 'openrouter/google/gemini-2.5-pro' },
    });
    expect(selectFeatureProvider(config, {}).isErr()).toBe(true);
  });
});
