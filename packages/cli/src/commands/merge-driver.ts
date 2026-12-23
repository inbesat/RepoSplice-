import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  attachProvenanceNote,
  buildBlameMap,
  buildChecksumManifest,
  buildProvenanceMap,
  cloneRepo,
  DEFAULT_LICENSE_POLICY,
  friendlyError,
  generateCredits,
  generateDepReport,
  generateSbom,
  mergeRepos,
  parsePackageJson,
  ProvenanceMap,
  normalizeToSPDX,
  renderChecksumFile,
  runPipeline,
  SBOM_FILENAMES,
  serializePackageJson,
  unionManifests,
  type Config,
  type DeclaredLicense,
  type FileOrigin,
  type ParsedManifest,
  type DependencyReport,
  type PipelineEvent,
  type PipelineStage,
  type StageHandler,
  type StageRecord,
  type StitchError,
} from '@repo-stitcher/core';
import { err, ok, type Result } from 'neverthrow';
import type { GlobalOptions } from '../globals.js';
import { type StitchStore, loadConfig } from '../config.js';
import { isFullCommit, looksRemote, type SourceSelection } from './add.js';
import { readDepResolutions, stampResolvedConflicts } from './deps.js';
import {
  buildLicenseReportData,
  evaluateLicense,
  readLicenseDecisions,
  readLicensePolicy,
  stampUnknownDecisions,
  type LicensePrompt,
} from './license.js';
import type { MergeDeps, MergePipelineOptions } from './merge.js';
import { EditSession, openFeatureProvider, type OpenProvider } from './merge-agent.js';
import {
  generatedFiles,
  type CarriedFile,
  type MergeProposal,
  type MergeReport,
  type ReviewDecision,
  type StageReportStatus,
} from './merge-proposal.js';
import { verifyMergeWorkspace } from './merge-verification.js';

const exec = promisify(execFile);
const PREFIXES = ['repo-a', 'repo-b'] as const;
const MAX_REPAIRS = 2;
const OFFLINE_AGENT = 'A feature request needs an AI provider, and this run is offline.';

export interface DriverOptions {
  globals: GlobalOptions;
  store: StitchStore;
  write: (line: string) => void;
  onProgress?: (event: PipelineEvent) => void;
  verify?: typeof verifyMergeWorkspace;
  reviewLicense?: LicensePrompt;
  /** Receives each piece of evidence as it is produced, on failure too. */
  onReport?: (report: MergeReport) => void;
  /** Decides whether a verified child is published. Absent means publish it. */
  review?: (proposal: MergeProposal, signal?: AbortSignal) => Promise<ReviewDecision>;
  openProvider?: OpenProvider;
  /** Cancels the run from outside. */
  signal?: AbortSignal;
  lease?: {
    signal: AbortSignal;
    checkpoint: (records: StageRecord[]) => Promise<Result<void, StitchError>>;
    confirm: () => Promise<Result<void, StitchError>>;
  };
}

interface Parent {
  label: string;
  selection: SourceSelection;
  directory: string;
  commit: string;
  manifest: string;
  license: DeclaredLicense;
}

type PipelineError = Extract<StitchError, { code: 'CONFIG_ERROR' }>;

function configuration(field: string, message: string): PipelineError {
  return { code: 'CONFIG_ERROR', field, message };
}

function detail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await exec('git', ['-C', cwd, ...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }))
    .stdout;
}

async function destinationExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT')
      return false;
    throw cause;
  }
}

function parseIdentity(raw: string, label: string): DeclaredLicense {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null)
    return { package: label, version: '0.0.0', licenses: 'UNKNOWN' };
  const fields = value as Record<string, unknown>;
  return {
    package: typeof fields.name === 'string' ? fields.name : label,
    version: typeof fields.version === 'string' ? fields.version : '0.0.0',
    licenses: typeof fields.license === 'string' ? fields.license : 'UNKNOWN',
  };
}

async function stageParent(
  selection: SourceSelection,
  label: string,
  paths: { cwd: string; scratch: string },
  policy: { offline: boolean; token?: string }
): Promise<Result<Parent, StitchError>> {
  const local = resolve(paths.cwd, selection.source);
  const remote =
    selection.kind === 'github' ||
    (selection.kind === undefined &&
      !(await destinationExists(local)) &&
      looksRemote(selection.source));
  if (remote && policy.offline) {
    return err(configuration('sources', `Offline merge cannot fetch ${selection.source}.`));
  }
  const directory = join(paths.scratch, label);
  const commitRef =
    selection.expectedCommit ?? (isFullCommit(selection.ref) ? selection.ref : undefined);
  if (commitRef !== undefined && !isFullCommit(commitRef)) {
    return err(
      configuration('sources', 'The recorded source commit is invalid. Add the source again.')
    );
  }
  const cloned = await cloneRepo({
    url: remote ? `https://github.com/${selection.source}.git` : pathToFileURL(local).href,
    targetDir: directory,
    shallow: false,
    ...(selection.ref !== undefined && commitRef === undefined ? { branch: selection.ref } : {}),
    ...(remote && policy.token
      ? { credentials: { username: 'x-access-token', password: policy.token } }
      : {}),
  });
  if (cloned.isErr()) return err(cloned.error);
  if (commitRef !== undefined) {
    const checkedOut = await git(directory, ['checkout', '--detach', commitRef]).catch(
      () => undefined
    );
    if (checkedOut === undefined)
      return err(
        configuration('sources', `Commit ${commitRef} is unavailable in ${selection.source}.`)
      );
  }

  const manifest = await git(directory, ['show', 'HEAD:package.json']).catch(() => undefined);
  if (manifest === undefined) {
    return err(
      configuration(
        'sources',
        `${selection.source} needs a root package.json for this merge driver.`
      )
    );
  }
  const commit = (await git(directory, ['rev-parse', 'HEAD'])).trim();
  return ok({
    label,
    selection,
    directory,
    commit,
    manifest,
    license: parseIdentity(manifest, label),
  });
}

async function selectedPaths(parent: Parent): Promise<Result<string[], StitchError>> {
  const listing = await git(parent.directory, ['ls-tree', '-r', '-z', 'HEAD']);
  const entries = new Map<string, string>();
  for (const entry of listing.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab > 0) entries.set(entry.slice(tab + 1), entry.slice(0, 6));
  }
  if (parent.selection.paths.length === 0) {
    return err(configuration('paths', `${parent.selection.source} has no selected files.`));
  }
  const licenseFiles = [...entries.keys()].filter(path =>
    /^(LICENSE|LICENCE|NOTICE)([.-].*)?$/i.test(path)
  );
  const paths = [...new Set([...parent.selection.paths, 'package.json', ...licenseFiles])].sort();
  for (const path of paths) {
    const mode = entries.get(path);
    if (mode !== '100644' && mode !== '100755') {
      return err(
        configuration(
          'paths',
          `${parent.selection.source}: ${path} must be a committed regular file.`
        )
      );
    }
  }
  return ok(paths);
}

async function assemble(child: string, parents: Parent[]): Promise<Result<number, StitchError>> {
  const inputs = [];
  for (const parent of parents) {
    const paths = await selectedPaths(parent);
    if (paths.isErr()) return err(paths.error);
    inputs.push({
      name: parent.label,
      prefix: parent.label,
      url: pathToFileURL(parent.directory).href,
      paths: paths.value,
    });
  }
  const merged = await mergeRepos({ sources: inputs, targetDir: child });
  if (merged.isErr()) return err(merged.error);
  const config = ['config', '--local'];
  await git(child, [...config, 'user.name', 'RepoSplice']);
  await git(child, [...config, 'user.email', 'stitch@localhost']);
  for (const input of inputs) await git(child, ['remote', 'remove', input.name]);
  return ok(inputs.reduce((sum, input) => sum + input.paths.length, 0));
}

async function prepareDependencies(
  child: string,
  parents: Parent[],
  driver: DriverOptions
): Promise<Result<DependencyReport, StitchError>> {
  const inputs: Extract<ParsedManifest, { ecosystem: 'npm' }>[] = [];
  for (const parent of parents) {
    const path = `${parent.label}/package.json`;
    const parsed = parsePackageJson(parent.manifest, path);
    if (parsed.isErr()) return err(parsed.error);
    if (parsed.value.ecosystem !== 'npm')
      return err(configuration('manifest', 'Expected an npm manifest.'));
    inputs.push(parsed.value);
  }
  const union = unionManifests(inputs);
  if (union.isErr()) return err(union.error);
  const generated = generateDepReport(
    union.value,
    null,
    parents.map(parent => ({
      repoName: parent.selection.source,
      manifestPath: `${parent.label}/package.json`,
    }))
  );
  const chosen = new Map(
    readDepResolutions(driver.store).map(entry => [entry.package, entry.resolution])
  );
  const report = stampResolvedConflicts(generated, chosen);
  driver.onReport?.({ type: 'deps', report });
  const unresolved = report.conflicts.filter(conflict => conflict.status === 'needs-attention');
  if (unresolved.length > 0) {
    const preview = unresolved.slice(0, 3).map(conflict => {
      const constraints = Object.entries(conflict.values)
        .map(([source, range]) => `${JSON.stringify(source)} ${JSON.stringify(range)}`)
        .join(', ');
      return `${JSON.stringify(conflict.package)} (${constraints})`;
    });
    const more =
      unresolved.length > preview.length ? ` and ${unresolved.length - preview.length} more` : '';
    return err({
      code: 'DEPENDENCY_CONFLICT',
      packages: unresolved.map(conflict => conflict.package),
      details: `Incompatible dependency constraints for ${preview.join(', ')}${more}. Choose a version with "stitch deps", or align the source manifests, and retry.`,
    });
  }
  const scripts = Object.fromEntries(
    (['build', 'test'] as const).flatMap(script => {
      const commands = parents.flatMap((parent, index) =>
        inputs[index]?.manifest.scripts?.[script]?.trim()
          ? [`(cd ${parent.label} && bun run ${script})`]
          : []
      );
      return commands.length > 0 ? [[script, commands.join(' && ')]] : [];
    })
  );
  if (Object.keys(scripts).length === 0) {
    return err(
      configuration(
        'build',
        'At least one source package.json must declare a build or test script.'
      )
    );
  }
  const names = parents.map(parent => parent.license.package);
  if (names[0] && names[0] === names[1]) {
    return err(
      configuration(
        'sources',
        `Both sources declare the workspace name ${JSON.stringify(names[0])}. Assign a unique package name to one source before merging.`
      )
    );
  }
  const serialized = serializePackageJson(
    union.value.merged as Extract<ParsedManifest, { ecosystem: 'npm' }>['manifest']
  );
  const manifest = JSON.parse(serialized) as Record<string, unknown>;
  const overrides = applyResolutions(manifest, generated, chosen);
  await writeFile(
    join(child, 'package.json'),
    JSON.stringify(
      {
        ...manifest,
        ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
        name: 'stitch-child',
        private: true,
        workspaces: [...PREFIXES],
        scripts,
      },
      null,
      2
    ) + '\n',
    { flag: 'wx' }
  );
  return ok(report);
}

/**
 * Put the chosen version of each conflicted package in the root manifest.
 *
 * The returned overrides make both workspaces use it too, since each one
 * still declares its original range.
 */
function applyResolutions(
  manifest: Record<string, unknown>,
  report: DependencyReport,
  chosen: ReadonlyMap<string, string>
): Record<string, string> {
  const overrides = { ...(manifest['overrides'] as Record<string, string> | undefined) };
  const groups = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .map(name => manifest[name])
    .filter(group => typeof group === 'object' && group !== null) as Record<string, string>[];
  for (const conflict of report.conflicts) {
    const version = chosen.get(conflict.package);
    if (version === undefined || conflict.type !== 'version') continue;
    overrides[conflict.package] = version;
    for (const group of groups) {
      if (conflict.package in group) group[conflict.package] = version;
    }
  }
  return overrides;
}

/** Project the license verdict into the report people see. */
function licenseReport(
  declared: readonly DeclaredLicense[],
  denied: ReadonlySet<string>,
  decisions: ReadonlyMap<string, 'allow' | 'deny'>
): MergeReport {
  const evaluated = evaluateLicense(declared, DEFAULT_LICENSE_POLICY, decisions);
  const data = buildLicenseReportData(declared, evaluated, {
    dual: evaluated.dual,
    gpl: evaluated.gplWarnings,
    unknown: stampUnknownDecisions(evaluated.unknown, decisions),
  });
  const rows = data.rows.map(row =>
    denied.has(normalizeToSPDX(row.declared))
      ? { ...row, decision: 'deny' as const, reason: 'Denied by your license policy.' }
      : row
  );
  const count = (decision: string): number => rows.filter(row => row.decision === decision).length;
  const refused = rows.some(row => row.decision === 'deny');
  return {
    type: 'licenses',
    data: {
      ...data,
      rows,
      blocking: data.blocking || refused,
      verdict: refused ? 'deny' : data.verdict,
      summary: {
        ...data.summary,
        allow: count('allow'),
        review: count('review'),
        deny: count('deny'),
      },
    },
  };
}

async function reviewLicenses(
  parents: Parent[],
  config: Config,
  driver: DriverOptions
): Promise<Result<number, StitchError>> {
  const declared = parents.map(parent => parent.license);
  const stored = readLicensePolicy(driver.store);
  const denied = new Set([...config.licensePolicy.deny, ...stored.deny].map(normalizeToSPDX));
  const decisions = new Map(
    readLicenseDecisions(driver.store).map(entry => [
      `${entry.package}@${entry.version}`,
      entry.decision,
    ])
  );
  driver.onReport?.(licenseReport(declared, denied, decisions));
  const flagged = declared.find(entry => denied.has(normalizeToSPDX(entry.licenses)));
  if (flagged) return err({ code: 'LICENSE_VIOLATION', license: flagged.licenses, policy: 'deny' });
  let verdict = evaluateLicense(declared, DEFAULT_LICENSE_POLICY, decisions);
  const pending = verdict.unknown.filter(entry => entry.decision === 'pending');
  if (pending.length > 0 && driver.reviewLicense) {
    const tentative = new Map(decisions);
    for (const entry of pending) tentative.set(`${entry.package}@${entry.version}`, 'allow');
    // A hard incompatibility cannot be cleared by an unrelated approval.
    if (!evaluateLicense(declared, DEFAULT_LICENSE_POLICY, tentative).blocking) {
      for (const entry of pending) {
        const answer = await driver.reviewLicense(entry).catch(() => 'skip' as const);
        if (answer === 'skip')
          return err({ code: 'USER_CANCELLED', reason: 'The license review was not completed.' });
        decisions.set(`${entry.package}@${entry.version}`, answer);
      }
      verdict = evaluateLicense(declared, DEFAULT_LICENSE_POLICY, decisions);
      driver.onReport?.(licenseReport(declared, denied, decisions));
    }
  }
  if (verdict.blocking)
    return err({
      code: 'LICENSE_VIOLATION',
      license: verdict.reasons.join('; '),
      policy: verdict.verdict === 'deny' ? 'deny' : 'warn',
    });
  return ok(declared.length);
}

type EditedPaths = ReadonlyMap<string, 'add' | 'modify' | 'delete'>;

interface Provenance {
  credits: string;
  sbom: string;
  origins: FileOrigin[];
}

/** Blame credits agent lines to the folder they sit in. Name the agent instead. */
function creditAgent(map: ProvenanceMap, parents: Parent[], edits: EditedPaths): ProvenanceMap {
  if (edits.size === 0) return map;
  const origins = map.origins().map((origin): FileOrigin => {
    const kind = edits.get(origin.file);
    if (kind === undefined) return origin;
    if (kind === 'add') {
      return {
        file: origin.file,
        repo: 'unknown',
        sourceCommit: '',
        sourcePath: origin.file,
        sourceAuthor: 'RepoSplice agent',
        copiedAt: origin.copiedAt,
        stitchedBy: 'agent',
      };
    }
    const parent = parents[origin.repo === 'B' ? 1 : 0];
    return {
      ...origin,
      ...(origin.sourceAuthor === 'RepoSplice agent' && parent
        ? { sourceCommit: parent.commit }
        : {}),
      stitchedBy: 'agent',
    };
  });
  return ProvenanceMap.from(origins, map.warnings());
}

async function provenance(
  child: string,
  parents: Parent[],
  deps: DependencyReport,
  edits: EditedPaths,
  driver: DriverOptions
): Promise<Result<Provenance, StitchError>> {
  const sources = parents.map(parent => ({
    name: parent.label,
    prefix: parent.label,
    license: parent.license.licenses,
  }));
  const blame = await buildBlameMap(child, sources);
  if (blame.isErr()) return err(blame.error);
  const built = await buildProvenanceMap(blame.value, { sources });
  if (built.isErr()) return err(built.error);
  const map = creditAgent(built.value, parents, edits);
  const credits = await generateCredits(map);
  if (credits.isErr()) return err(credits.error);
  await writeFile(join(child, 'CREDITS.md'), credits.value, { flag: 'wx' });
  const sbom = await generateSbom(
    {
      deps,
      provenance: map,
      metadata: { name: 'stitch-child', version: '0.0.0', ecosystem: 'npm' },
    },
    { repoC: child }
  );
  if (sbom.isErr()) return err(sbom.error);
  const checksums = await buildChecksumManifest(child, { repoC: child });
  if (checksums.isErr()) return err(checksums.error);
  const sbomFile = SBOM_FILENAMES.cyclonedx;
  await git(child, ['add', '--', 'package.json', 'CREDITS.md', sbomFile, 'checksums.sha256']);
  await git(child, ['commit', '-m', 'Record merge inputs and provenance']);
  const note = await attachProvenanceNote(map, child, 'HEAD');
  if (note.isErr()) return err(note.error);
  if (!note.value)
    return err({ code: 'GIT_ERROR', message: 'Could not attach the provenance note.' });
  const origins = map.origins();
  driver.onReport?.({
    type: 'provenance',
    origins,
    credits: credits.value,
    sbom: await readFile(join(child, sbomFile), 'utf8'),
  });
  return ok({ credits: 'CREDITS.md', sbom: sbomFile, origins });
}

function printProgress(write: DriverOptions['write'], event: PipelineEvent): void {
  write(`${event.stage}: ${event.to}`);
}

function receiptFor(
  parents: Parent[],
  config: Config,
  options: MergePipelineOptions,
  resolutions: unknown
): string {
  const inputs = parents.map(parent => ({
    commit: parent.commit,
    source: parent.selection.source,
    paths: [...new Set(parent.selection.paths)].sort(),
  }));
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 3,
        inputs,
        prompt: options.prompt ?? '',
        resolutions,
        offline: options.offline,
        sandbox: config.sandbox,
        license: config.licensePolicy,
      })
    )
    .digest('hex');
}

async function readReceipt(path: string): Promise<string | undefined> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return undefined;
  const metadata = await lstat(join(path, '.git')).catch(() => undefined);
  if (!metadata?.isDirectory() || metadata.isSymbolicLink()) return undefined;
  const receipt = await git(path, ['config', '--local', '--get', 'stitch.receipt']).catch(() => '');
  return /^[a-f0-9]{64}$/.test(receipt.trim()) ? receipt.trim() : undefined;
}

async function verifyExistingOutput(
  path: string,
  receipt: string
): Promise<Result<boolean, StitchError>> {
  if (!(await destinationExists(path))) return ok(false);
  if ((await readReceipt(path)) !== receipt) {
    return err(
      configuration('out', 'The output already exists with different or unknown merge inputs.')
    );
  }
  if ((await git(path, ['status', '--porcelain', '--untracked-files=all'])).trim() !== '') {
    return err(configuration('out', 'The previous merge output has local changes.'));
  }
  const expected = await readFile(join(path, 'checksums.sha256'), 'utf8');
  const current = await buildChecksumManifest(path);
  if (current.isErr()) return err(current.error);
  if (expected.replace(/\r\n/g, '\n') !== renderChecksumFile(current.value.entries)) {
    return err(configuration('out', 'The previous merge output failed checksum verification.'));
  }
  return ok(true);
}

export function createMergeDriver(driver: DriverOptions): MergeDeps['runPipeline'] {
  return async options => {
    const parentDir = dirname(options.outDir);
    let scratch: string | undefined;
    try {
      if (
        !options.dryRun &&
        (await destinationExists(options.outDir)) &&
        !(await readReceipt(options.outDir))
      ) {
        return err(configuration('out', `Output already exists: ${options.outDir}`));
      }
      await mkdir(parentDir, { recursive: true });
      scratch = await mkdtemp(join(parentDir, '.stitch-'));
      return await runMerge(scratch, options, driver);
    } catch (cause) {
      return err({ code: 'INTERNAL', message: `merge: ${detail(cause)}` });
    } finally {
      if (scratch !== undefined) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
          driver.write(`Could not remove temporary merge workspace: ${scratch}`);
        });
      }
    }
  };
}

/** Resolve with the value, or `undefined` once the signal aborts. */
async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return work;
  if (signal.aborted) return undefined;
  const settled = new AbortController();
  const aborted = new Promise<undefined>(done => {
    signal.addEventListener('abort', () => done(undefined), {
      once: true,
      signal: settled.signal,
    });
  });
  return Promise.race([work, aborted]).finally(() => settled.abort());
}

async function runMerge(scratch: string, options: MergePipelineOptions, base: DriverOptions) {
  // The newest checks and provenance, sent again if a revision is undone.
  const evidence = new Map<MergeReport['type'], MergeReport>();
  const driver: DriverOptions = {
    ...base,
    onReport: report => {
      if (report.type === 'sandbox' || report.type === 'provenance')
        evidence.set(report.type, report);
      base.onReport?.(report);
    },
  };
  let failure: StitchError | undefined;
  const child = join(scratch, 'child');
  const parents: Parent[] = [];
  let config: Config | undefined;
  let deps: DependencyReport | undefined;
  const timeoutMs = (options.perf?.timeoutSec ?? 0) * 1000;
  const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const stops = [timeout, driver.lease?.signal, driver.signal].filter(entry => entry !== undefined);
  const signal = stops.length > 0 ? AbortSignal.any(stops) : undefined;
  const prompt = options.prompt?.trim();
  let session: EditSession | undefined;
  let records: Provenance | undefined;

  function stage(work: () => Promise<Result<Record<string, unknown>, StitchError>>): StageHandler {
    return async ctx => {
      try {
        const saved = await driver.lease?.checkpoint([...ctx.records]);
        if (saved?.isErr()) {
          failure = saved.error;
          return { status: 'failed', error: friendlyError(failure) };
        }
        const result = signal?.aborted
          ? err({
              code: 'ABORTED',
              message: driver.signal?.aborted
                ? 'The merge was cancelled.'
                : 'The merge lease expired or its time limit was reached.',
            } as const)
          : await work();
        if (result.isOk()) return { status: 'passed', meta: result.value };
        failure = result.error;
      } catch (cause) {
        failure = { code: 'INTERNAL', message: detail(cause) };
      }
      return { status: 'failed', error: friendlyError(failure) };
    };
  }

  /** Check the staged child in a throwaway copy, letting the agent fix failures. */
  async function check(repairs: number): Promise<Result<void, StitchError>> {
    if (!config) return err(configuration('config', 'The merge configuration is missing.'));
    for (let attempt = 0; ; attempt += 1) {
      const verification = await mkdtemp(join(scratch, 'verify-'));
      await cp(child, verification, {
        recursive: true,
        filter: path => path !== join(child, '.git'),
      });
      const checked = await (driver.verify ?? verifyMergeWorkspace)(
        verification,
        config,
        options,
        signal,
        result => driver.onReport?.({ type: 'sandbox', evidence: result })
      );
      if (
        checked.isOk() ||
        checked.error.code !== 'SANDBOX_FAILED' ||
        !session?.work ||
        attempt >= repairs ||
        signal?.aborted
      ) {
        return checked;
      }
      driver.onReport?.({
        type: 'activity',
        message: `The ${checked.error.step} step failed. The agent is working on a fix.`,
      });
      const repaired = await session.repair(checked.error.step, checked.error.logs);
      if (repaired.isErr()) {
        driver.write(`agent: ${friendlyError(repaired.error)}`);
        return checked;
      }
    }
  }

  async function record(): Promise<Result<Provenance, StitchError>> {
    if (!deps || !session)
      return err(configuration('dependencies', 'The merge dependency report is missing.'));
    const edits = new Map((await session.files()).map(file => [file.path, file.kind]));
    const recorded = await provenance(child, parents, deps, edits, driver);
    if (recorded.isOk()) records = recorded.value;
    return recorded;
  }

  async function propose(problem?: string): Promise<MergeProposal> {
    const files = (await session?.files()) ?? [];
    const edited = new Set(files.map(file => file.path));
    const carried = (records?.origins ?? []).flatMap((origin): CarriedFile[] =>
      edited.has(origin.file) || !/^repo-[ab]\//.test(origin.file)
        ? []
        : [{ path: origin.file, source: origin.file.startsWith('repo-a/') ? 'A' : 'B' }]
    );
    const generated = await generatedFiles(child, [
      'package.json',
      'CREDITS.md',
      SBOM_FILENAMES.cyclonedx,
      'checksums.sha256',
    ]);
    return {
      directory: child,
      files: [...files, ...generated],
      carried,
      ...(session?.work ? { agent: session.work } : {}),
      ...(problem !== undefined ? { problem } : {}),
    };
  }

  function move(stage: PipelineStage, status: StageReportStatus): void {
    driver.onReport?.({ type: 'stage', stage, status });
  }

  async function applyRevision(
    edits: EditSession,
    decision: Extract<ReviewDecision, { type: 'revise' }>
  ): Promise<Result<unknown, StitchError>> {
    const feedback = decision.feedback?.trim();
    if (feedback && options.offline) return err(configuration('prompt', OFFLINE_AGENT));
    for (const next of ['finalize', 'provenance', 'sandbox'] as const) move(next, 'pending');
    move('agent', 'running');
    await edits.reopen();
    if (decision.exclude?.length) {
      const restored = await edits.restore(decision.exclude);
      if (restored.isErr()) return restored;
    }
    if (feedback) {
      const asked = await edits.request(feedback);
      if (asked.isErr()) return asked;
    }
    move('agent', 'passed');
    move('sandbox', 'running');
    // Without new feedback, a repair could bring back what was just removed.
    const checked = await check(feedback ? MAX_REPAIRS : 0);
    if (checked.isErr()) return checked;
    move('sandbox', 'passed');
    move('provenance', 'running');
    const recorded = await record();
    if (recorded.isOk()) move('provenance', 'passed');
    return recorded;
  }

  /** Apply one round of changes. On failure the last good child is restored. */
  async function revise(
    decision: Extract<ReviewDecision, { type: 'revise' }>
  ): Promise<string | undefined> {
    if (!session) return 'There is nothing to revise.';
    const before = await session.snapshot();
    const previous = { records, evidence: [...evidence.values()] };
    let outcome: Result<unknown, StitchError>;
    try {
      outcome = await applyRevision(session, decision);
    } catch (cause) {
      outcome = err({ code: 'INTERNAL', message: detail(cause) });
    }
    if (outcome.isOk()) return undefined;
    await session.rollback(before);
    records = previous.records;
    for (const report of previous.evidence) driver.onReport?.(report);
    move('agent', session.work ? 'passed' : 'skipped');
    move('sandbox', 'passed');
    move('provenance', 'passed');
    return outcome.error.code === 'SANDBOX_FAILED'
      ? `That revision was undone because its ${outcome.error.step} step failed.`
      : `That revision was undone. ${friendlyError(outcome.error)}`;
  }

  async function awaitApproval(): Promise<Result<void, StitchError>> {
    if (!driver.review) return ok(undefined);
    let problem: string | undefined;
    for (;;) {
      move('finalize', 'awaiting_hil');
      const decision = await untilAborted(driver.review(await propose(problem), signal), signal);
      if (decision === undefined)
        return err({ code: 'ABORTED', message: 'The merge was cancelled before approval.' });
      if (decision.type === 'approve') {
        move('finalize', 'running');
        return ok(undefined);
      }
      if (decision.type === 'reject')
        return err({ code: 'USER_CANCELLED', reason: decision.reason });
      problem = await revise(decision);
    }
  }

  const handlers: Record<PipelineStage, StageHandler> = {
    config: stage(async () => {
      const loaded = loadConfig({
        ...(driver.globals.cwd !== undefined ? { cwd: driver.globals.cwd } : {}),
        ...(driver.globals.configPath !== undefined ? { config: driver.globals.configPath } : {}),
      });
      if (loaded.isErr()) return err(loaded.error);
      config = loaded.value;
      if (options.sources.length !== PREFIXES.length) {
        return err(configuration('sources', 'Merge requires two recorded source repositories.'));
      }
      if (prompt && options.offline) return err(configuration('prompt', OFFLINE_AGENT));
      return ok({});
    }),
    sources: stage(async () => {
      for (const [index, selection] of options.sources.entries()) {
        const label = PREFIXES[index];
        if (!label) return err(configuration('sources', 'Too many source repositories.'));
        const token = config?.github.token;
        const staged = await stageParent(
          selection,
          label,
          { cwd: driver.globals.cwd ?? process.cwd(), scratch },
          { offline: options.offline, ...(token ? { token } : {}) }
        );
        if (staged.isErr()) return err(staged.error);
        parents.push(staged.value);
      }
      return ok({ sources: parents.length });
    }),
    selection: stage(async () => (await assemble(child, parents)).map(files => ({ files }))),
    deps: stage(async () => {
      const prepared = await prepareDependencies(child, parents, driver);
      if (prepared.isErr()) return err(prepared.error);
      deps = prepared.value;
      if (!config) return err(configuration('config', 'The merge configuration is missing.'));
      session = await EditSession.open({
        child,
        config,
        sources: [parents[0]?.selection.source ?? 'A', parents[1]?.selection.source ?? 'B'],
        openProvider: driver.openProvider ?? openFeatureProvider,
        ...(signal !== undefined ? { signal } : {}),
        ...(driver.onReport !== undefined ? { report: driver.onReport } : {}),
      });
      return ok({ merged: prepared.value.dependencyCount.total });
    }),
    licenses: stage(async () => {
      if (!config) return err(configuration('config', 'The merge configuration is missing.'));
      return (await reviewLicenses(parents, config, driver)).map(decisions => ({
        decisions,
        licenses: parents.map(parent => parent.license.licenses),
      }));
    }),
    agent: prompt
      ? stage(async () => {
          if (!session) return err(configuration('prompt', 'The staged project is missing.'));
          const asked = await session.request(prompt);
          if (asked.isErr()) return err(asked.error);
          return ok({ model: session.work?.model, tokens: session.work?.tokens });
        })
      : async () => ({ status: 'skipped', meta: { reason: 'no feature request' } }),
    sandbox: stage(async () => (await check(MAX_REPAIRS)).map(() => ({}))),
    provenance: stage(async () => (await record()).map(({ credits, sbom }) => ({ credits, sbom }))),
    finalize: stage(async () => {
      if (!config) return err(configuration('config', 'The merge configuration is missing.'));
      const receipt = receiptFor(parents, config, options, readDepResolutions(driver.store));
      const existing = await verifyExistingOutput(options.outDir, receipt);
      if (existing.isErr()) return err(existing.error);
      if (existing.value) {
        driver.write('Verified existing output for the same source commits and selections.');
        return ok({ output: basename(options.outDir), reused: true });
      }
      const approved = await awaitApproval();
      if (approved.isErr()) return err(approved.error);
      await git(child, ['config', '--local', 'stitch.receipt', receipt]);
      const confirmed = await driver.lease?.confirm();
      if (confirmed?.isErr()) return err(confirmed.error);
      if (signal?.aborted)
        return err({ code: 'ABORTED', message: 'Merge timed out before publication.' });
      await rename(child, options.outDir);
      return ok({ output: basename(options.outDir) });
    }),
  };
  const result = await runPipeline({
    handlers,
    offline: options.offline,
    dryRun: options.dryRun,
    ...(signal !== undefined ? { signal } : {}),
    ...(options.jobs !== undefined ? { jobs: options.jobs } : {}),
    maxAttempts: 1,
    commitTarget: options.outDir,
    emit: event => {
      printProgress(driver.write, event);
      driver.onProgress?.(event);
    },
  });
  if (result.isOk()) {
    const saved = await driver.lease?.checkpoint(result.value.records);
    if (saved?.isErr() && failure === undefined) return err(saved.error);
  }
  if (failure !== undefined) return err(failure);
  return result;
}
