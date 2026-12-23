// P-211: choose a repository from GitHub or from a folder on this computer.

import { useId, useState, type FormEvent } from 'react';
import type { JSX } from 'react';
import { addSourcePath, addSourceUrl, type SourceRecord } from '../api/repos.js';
import { messageOf } from '../hooks/useRemote.js';
import type { SourceSlot } from '../store/sources.js';
import { Notice } from './kit.js';

const NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const URL_FORM =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/(.+?))?\/?$/i;

/** Accepts `owner/name` or an address copied from the browser. */
export function parseGitHub(text: string): { ownerRepo: string; ref?: string } | undefined {
  const value = text.trim();
  const url = URL_FORM.exec(value);
  if (url !== null) {
    return { ownerRepo: `${url[1]}/${url[2]}`, ...(url[3] === undefined ? {} : { ref: url[3] }) };
  }
  return NAME.test(value) ? { ownerRepo: value } : undefined;
}

export interface RepoSourceFormProps {
  readonly slot: SourceSlot;
  readonly onSuccess: (record: SourceRecord) => void;
}

export function RepoSourceForm({ slot, onSuccess }: RepoSourceFormProps): JSX.Element {
  const id = useId();
  const [mode, setMode] = useState<'github' | 'local'>('github');
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [path, setPath] = useState('');
  const [invalid, setInvalid] = useState('');
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);

  const switchTo = (next: 'github' | 'local'): void => {
    setMode(next);
    setInvalid('');
    setFailure('');
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (pending) return;
    setFailure('');
    const parsed = parseGitHub(repository);
    const branch = ref.trim() === '' ? parsed?.ref : ref.trim();
    if (mode === 'github' && parsed === undefined) {
      setInvalid('Write it as owner/name, for example vercel/ai.');
      return;
    }
    if (mode === 'github' && /\s/.test(branch ?? '')) {
      setInvalid('A branch, tag or commit cannot contain spaces.');
      return;
    }
    if (mode === 'local' && path.trim() === '') {
      setInvalid('Enter the path of the folder.');
      return;
    }
    setInvalid('');
    setPending(true);
    try {
      onSuccess(
        mode === 'github' && parsed !== undefined
          ? await addSourceUrl({
              ownerRepo: parsed.ownerRepo,
              ...(branch === undefined ? {} : { ref: branch }),
            })
          : await addSourcePath({ path: path.trim() })
      );
    } catch (cause) {
      setFailure(messageOf(cause));
    } finally {
      setPending(false);
    }
  };

  const describe = invalid === '' ? {} : { 'aria-describedby': `${id}-invalid` };
  return (
    <form
      onSubmit={event => void submit(event)}
      aria-label={`Add repository ${slot}`}
      className="space-y-4"
      noValidate
    >
      <div className="segmented" role="group" aria-label={`Where repository ${slot} is`}>
        <button type="button" aria-pressed={mode === 'github'} onClick={() => switchTo('github')}>
          GitHub
        </button>
        <button type="button" aria-pressed={mode === 'local'} onClick={() => switchTo('local')}>
          This computer
        </button>
      </div>

      {mode === 'github' ? (
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)]">
          <div>
            <label className="label" htmlFor={`${id}-repo`}>
              Repository
            </label>
            <input
              id={`${id}-repo`}
              className="field path"
              value={repository}
              onChange={event => setRepository(event.target.value)}
              placeholder="owner/name or URL"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid !== ''}
              {...describe}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${id}-ref`}>
              Branch or tag
            </label>
            <input
              id={`${id}-ref`}
              className="field path"
              value={ref}
              onChange={event => setRef(event.target.value)}
              placeholder="default branch"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      ) : (
        <div>
          <label className="label" htmlFor={`${id}-path`}>
            Folder
          </label>
          <input
            id={`${id}-path`}
            className="field path"
            value={path}
            onChange={event => setPath(event.target.value)}
            placeholder="Full path of the folder"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid !== ''}
            {...describe}
          />
          <p className="hint mt-1">
            It must be a Git repository. Only committed files are used, and the folder is not
            changed.
          </p>
        </div>
      )}

      {invalid !== '' && (
        <p id={`${id}-invalid`} role="alert" className="text-danger">
          {invalid}
        </p>
      )}
      {failure !== '' && <Notice tone="danger">{failure}</Notice>}

      <button type="submit" disabled={pending} aria-busy={pending} className="btn btn-primary">
        {pending
          ? mode === 'github'
            ? 'Copying from GitHub…'
            : 'Reading the folder…'
          : `Use as repository ${slot}`}
      </button>
    </form>
  );
}
