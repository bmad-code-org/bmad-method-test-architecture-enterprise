/**
 * Probe-level reuse of qualification results across runs, content-addressed so a rerun calls only the probes whose inputs
 * changed.
 *
 * A seeded probe that qualifies through its controlled mutation (`mutation.js`) writes, beside its evidence under
 * `qualification/<probeId>/`, a `reuse.json` naming its key and the digest of every evidence file. The key is a digest over
 * every input the qualification read:
 *
 *   - the committed probe's bytes and its mutation file's bytes;
 *   - the contract its arms ran (`arm-scope.js`: the plan steps, the operations they call, and the oracles and behaviors that
 *     judged them);
 *   - the target: the pristine workspace's content digest (every file of the copy or the worktree, the `.git` link and the
 *     provisioned directories left out, which enter through their own digests), `launch` and `workspace`;
 *   - the registry entries of the interfaces the steps call, the values the host gives their environment keys (as one digest),
 *     the agent CLI a skill-runner step launches (the executable its adapter resolves on PATH, by its bytes),
 *     the confinement mode, the model snapshot (`policy/evaluator-conditions.json`), the scoring policy and the clean-arm
 *     tolerance;
 *   - the TeA and eval-quality versions, and the run's seed when a step binds a matcher the seed materializes.
 *
 * A later preflight or run looks through earlier runs, newest first, for a `reuse.json` of the probe with the same key. When
 * one is found and every evidence file it lists still digests to what it recorded, the files are copied byte for byte into the
 * new run and the probe qualifies from them without a target call; `run.json` `reused` names the probe, the run it came from and
 * the key, and so does the baseline `compare --accept` writes, since it holds `run.json` and the copied files. Any changed input
 * changes the key, so nothing is ever reused across a change. A step that binds a principal (a host credential) is never reused,
 * and neither is a historical probe, a clean control or a scored trial, whose independence AD-6 counts. `--no-reuse` turns it off.
 *
 * A confined target can neither read the key nor write `runs/`. A target run with `confinement: false` can read and write
 * anything the user can, the key and the evaluation folder included (its probes, contract and baseline as much as `runs/`), so
 * an evaluation that opts out of confinement trusts its target with all of them; reuse adds nothing to what such a target could
 * already change, and `--no-reuse` qualifies every probe afresh.
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { qualificationScope } = require('./arm-scope');
const { oraclesOfBehaviors } = require('./evaluator');
const { regularFileBytes } = require('./score-inputs');
const { privateRootBase, privateRootIn, treeDigest } = require('./workspace');

const REUSE_FILE = 'reuse.json';
/** The format of `reuse.json`, a record TEA alone writes and reads; a change to its fields or its key moves it. */
const REUSE_RECORD_FORMAT = 2;
/** The file beneath the user's private root (`workspace.js`) that holds the key every reuse record is signed with. */
const SIGNING_FILE = 'reuse-signing.key';
const INVOCATION = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;
/** The most earlier runs a lookup reads, newest first. */
const LOOKBACK = 200;

/** A JSON value serialized with its object keys sorted, so equal content digests equally. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The bindings of a step's channels that are no literal: a matcher, a principal or a captured pointer. */
function bindingKinds(step, found = new Set()) {
  for (const channel of Object.values(step?.inputBinding ?? {})) {
    if (channel === null || typeof channel !== 'object') continue;
    for (const binding of Object.values(channel)) {
      if (binding === null || typeof binding !== 'object') continue;
      if (Object.hasOwn(binding, 'matcher')) found.add('matcher');
      if (Object.hasOwn(binding, 'principal')) found.add('principal');
    }
  }
  return found;
}

/**
 * The content digest of the target a run evaluates: its copy's own digest, or for a worktree every file of it with the `.git`
 * link left out; the provisioned directories enter through their recorded digests.
 */
function targetDigest(pristine, digestBytes) {
  const content =
    pristine.kind === 'copy' && typeof pristine.treeDigest === 'string'
      ? pristine.treeDigest
      : treeDigest(pristine.root, { exclude: [path.join(pristine.top, '.git'), ...(pristine.provisioned ?? [])] });
  return digestBytes(Buffer.from(canonical({ content, provisioned: pristine.provisionedDigests ?? {} })));
}

/**
 * The digests of executables already read this process, by real path, device, inode, size, and modification and change times:
 * a file replaced or rewritten in place changes its inode or its change time, which no tool can set back.
 */
const executableBytes = new Map();

/**
 * The agent CLI each skill-runner step launches, as `<agent>=<digest of the resolved executable>`: the step's `agent` option and
 * the adapter's command found on PATH, or an absolute `agent-cmd` by its own file (a relative one is inside the workspace, part of
 * the target's content already). An
 * upgraded agent CLI is a changed input. A command that cannot be resolved is named as unresolved, so its key never matches one
 * that was.
 */
function agentDigests(steps, entries, digestBytes, env) {
  const { AGENT_ADAPTERS } = require('../agent-adapters');
  const found = [];
  for (const step of steps) {
    const entry = entries.find((candidate) => candidate.interfaceId === step.interfaceId);
    if (!isSkillRunner(entry)) continue;
    const option = step.inputBinding?.option ?? {};
    const agent = option.agent?.literal;
    const command = option['agent-cmd']?.literal ?? (typeof agent === 'string' ? AGENT_ADAPTERS[agent]?.command : undefined);
    if (typeof command !== 'string' || command.length === 0) continue;
    if (path.isAbsolute(command)) {
      found.push(`${agent}=${command}=${fileOf(command, digestBytes)}`);
      continue;
    }
    if (command.includes('/')) {
      found.push(`${agent}=${command}`);
      continue;
    }
    found.push(`${agent}=${resolvedDigest(command, digestBytes, env)}`);
  }
  return [...new Set(found)].sort();
}

/**
 * The executable each registry entry launches, as `<target>=<digest>`: a bare command by the file PATH resolves it to and an
 * absolute path by its own file, since neither is part of the target's content; a relative path is inside the workspace and is.
 * An upgraded executable is a changed input.
 */
function executableDigests(entries, digestBytes, env) {
  const found = [];
  for (const entry of entries) {
    const target = entry?.target;
    if (typeof target !== 'string' || target.length === 0) continue;
    if (path.isAbsolute(target)) found.push(`${target}=${fileOf(target, digestBytes)}`);
    else if (!target.includes('/') && !target.includes('\\')) found.push(`${target}=${resolvedDigest(target, digestBytes, env)}`);
  }
  return [...new Set(found)].sort();
}

function fileOf(file, digestBytes) {
  try {
    const real = fs.realpathSync(file);
    const stat = fs.statSync(real);
    if (!stat.isFile()) return 'unresolved';
    const memo = [real, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('\u0000');
    if (!executableBytes.has(memo)) executableBytes.set(memo, digestBytes(fs.readFileSync(real)));
    return executableBytes.get(memo);
  } catch {
    return 'unresolved';
  }
}

function isSkillRunner(entry) {
  const name = typeof entry?.target === 'string' ? entry.target.split('/').at(-1) : '';
  return entry?.executable === 'tea-skill-runner' || name === 'tea-skill-runner' || name === 'skill-runner.js';
}

function resolvedDigest(command, digestBytes, env) {
  for (const directory of String(env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)) {
    const candidate = path.join(directory, command);
    let stat;
    try {
      stat = fs.statSync(candidate);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    // The file PATH launches: a regular file the user may execute (any execute bit on Windows, which has none).
    if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) continue;
    return fileOf(candidate, digestBytes);
  }
  return 'unresolved';
}

/** The key reuse records are signed with, made on first use; null when the host has no private root to keep it in. */
function signingKey() {
  const root = privateRootIn(privateRootBase());
  if (root === null) return null;
  const file = path.join(root, SIGNING_FILE);
  try {
    fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') return null;
  }
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) return null;
    if ((stat.mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
    const key = fs.readFileSync(file);
    return key.length >= 32 ? key : null;
  } catch {
    return null;
  }
}

/** The signature of a record: an HMAC over the record without its signature and without the `reusedFrom` a copy adds. */
function signatureOf(record, key) {
  const { signature: _signature, reusedFrom: _from, ...rest } = record;
  return `hmac-sha256:${crypto.createHmac('sha256', key).update(canonical(rest)).digest('hex')}`;
}

function signatureHolds(record, key) {
  if (typeof record.signature !== 'string') return false;
  const expected = Buffer.from(signatureOf(record, key));
  const actual = Buffer.from(record.signature);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function fileDigest(folder, relative, digestBytes) {
  const file = path.join(folder, ...relative.split('/'));
  return fs.existsSync(file) ? digestBytes(fs.readFileSync(file)) : null;
}

/** Whether a seeded probe's qualification can be reused at all: a controlled mutation whose arms bind no principal. */
function reusableProbe(contract, probe) {
  if (probe?.qualification?.route !== 'controlled-mutation') return false;
  const kinds = new Set();
  for (const step of qualificationScope(contract, probe).contract.interactionPlan ?? []) bindingKinds(step, kinds);
  return !kinds.has('principal');
}

/**
 * The key of one seeded probe's qualification, or null when the probe is never reused.
 *
 * @returns {{ key: string, inputs: object } | null}
 */
function qualificationKey({
  folder,
  file,
  probe,
  evaluation,
  contract,
  digestBytes,
  target,
  confinement,
  seed,
  teaVersion,
  evalQualityVersion,
  policyDigest,
  env = process.env,
}) {
  if (probe?.qualification?.route !== 'controlled-mutation') return null;
  const scope = qualificationScope(contract, probe);
  const steps = scope.contract.interactionPlan ?? [];
  const kinds = new Set();
  for (const step of steps) bindingKinds(step, kinds);
  if (kinds.has('principal')) return null;
  const interfaces = new Set(steps.map((step) => step.interfaceId));
  const oracleIds = new Set(oraclesOfBehaviors(contract, [probe.behaviorId, ...probe.defects.map((defect) => defect.behaviorId)]));
  const entries = (evaluation.registry ?? []).filter((entry) => interfaces.has(entry.interfaceId));
  const environmentNames = [...new Set(entries.flatMap((entry) => entry.environmentKeys ?? []))].sort();
  const digest = (value) => digestBytes(Buffer.from(canonical(value)));
  const inputs = {
    format: REUSE_RECORD_FORMAT,
    evaluationId: evaluation.evaluationId,
    probe: fileDigest(folder, file, digestBytes),
    mutation: fileDigest(folder, `mutations/${probe.qualification.mutation}.mutation.json`, digestBytes),
    contract: digest({
      steps,
      interfaces: (contract.permittedInterfaces ?? []).filter((iface) => interfaces.has(iface.logicalId)),
      oracles: (contract.oracles ?? []).filter((oracle) => oracleIds.has(oracle.id)),
      behaviors: (contract.behaviors ?? []).filter((behavior) => (behavior.oracles ?? []).some((id) => oracleIds.has(id))),
      referenceSets: contract.referenceSets ?? null,
    }),
    target,
    launch: digest({ launch: evaluation.launch ?? null, workspace: evaluation.workspace ?? null }),
    registry: digest(entries),
    environment: digest(environmentNames.map((name) => [name, env[name] ?? null])),
    executables: executableDigests(entries, digestBytes, env),
    agents: agentDigests(steps, entries, digestBytes, env),
    confinement,
    conditions: fileDigest(folder, 'policy/evaluator-conditions.json', digestBytes),
    policy: policyDigest === undefined ? fileDigest(folder, 'policy/scoring-policy.json', digestBytes) : policyDigest,
    tolerance: digest(evaluation.cleanArmTolerance ?? null),
    teaVersion,
    evalQualityVersion,
    seed: kinds.has('matcher') ? seed : null,
  };
  return { key: digest(inputs), inputs };
}

/**
 * The newest earlier qualification of a probe under the same key whose every listed file still digests as recorded, with the
 * bytes to copy; null when there is none.
 *
 * @returns {{ from: string, record: object, files: Map<string, Buffer> } | null}
 */
function findReusable({ runsDirectory, invocationId, probeId, key, digestBytes, signing = signingKey() }) {
  if (signing === null) return null;
  let names;
  try {
    names = fs.readdirSync(runsDirectory).filter((name) => INVOCATION.test(name) && name !== invocationId);
  } catch {
    return null;
  }
  for (const name of names.sort().toReversed().slice(0, LOOKBACK)) {
    const directory = path.join(runsDirectory, name, 'qualification', probeId);
    let record;
    try {
      record = JSON.parse(regularFileBytes(path.join(directory, REUSE_FILE)).toString('utf8'));
    } catch {
      continue;
    }
    if (record?.format !== REUSE_RECORD_FORMAT || record.key !== key || record.probeId !== probeId) continue;
    if (!signatureHolds(record, signing)) continue;
    if (record.files === null || typeof record.files !== 'object') continue;
    const files = new Map();
    let sound = true;
    for (const [file, digest] of Object.entries(record.files)) {
      if (!/^[a-z0-9-]+\.json$/.test(file) || file === REUSE_FILE) {
        sound = false;
        break;
      }
      try {
        const bytes = regularFileBytes(path.join(directory, file));
        if (digestBytes(bytes) !== digest) {
          sound = false;
          break;
        }
        files.set(file, bytes);
      } catch {
        sound = false;
        break;
      }
    }
    if (sound && files.has('baseline-pass.json') && files.has('mutated-fail.json') && files.has('rollback.json')) {
      return { from: name, record, files };
    }
  }
  return null;
}

/**
 * The signed `reuse.json` a qualification writes beside its evidence, over the files it wrote; null when the host has no key,
 * since an unsigned record could never be reused.
 */
function reuseRecord({ probeId, key, inputs, files, mutatedDigest, preDigest, digestOf, signing = signingKey() }) {
  if (signing === null) return null;
  const record = {
    format: REUSE_RECORD_FORMAT,
    probeId,
    key,
    inputs,
    mutatedDigest,
    preDigest,
    files: Object.fromEntries(Object.values(files).map((relative) => [path.posix.basename(relative), digestOf(relative)])),
  };
  return { ...record, signature: signatureOf(record, signing) };
}

module.exports = {
  REUSE_FILE,
  SIGNING_FILE,
  canonical,
  findReusable,
  qualificationKey,
  reusableProbe,
  reuseRecord,
  signingKey,
  signatureOf,
  targetDigest,
};
