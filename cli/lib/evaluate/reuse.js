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
 * Earlier run directories are read as evidence the runtime wrote. Under `confinement: false` a target can write anywhere,
 * those directories included, which is why every listed file is held to its recorded digest and why `--no-reuse` exists.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { qualificationScope } = require('./arm-scope');
const { oraclesOfBehaviors } = require('./evaluator');
const { regularFileBytes } = require('./score-inputs');
const { treeDigest } = require('./workspace');

const REUSE_FILE = 'reuse.json';
const REUSE_SCHEMA_VERSION = 1;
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

function fileDigest(folder, relative, digestBytes) {
  const file = path.join(folder, ...relative.split('/'));
  return fs.existsSync(file) ? digestBytes(fs.readFileSync(file)) : null;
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
    schemaVersion: REUSE_SCHEMA_VERSION,
    evaluationId: evaluation.evaluationId,
    probe: fileDigest(folder, file, digestBytes),
    mutation: fileDigest(folder, `mutations/${probe.qualification.mutation}.mutation.json`, digestBytes),
    contract: digest({
      steps,
      interfaces: (contract.permittedInterfaces ?? []).filter((iface) => interfaces.has(iface.logicalId)),
      oracles: (contract.oracles ?? []).filter((oracle) => oracleIds.has(oracle.id)),
      behaviors: (contract.behaviors ?? []).filter((behavior) => (behavior.oracles ?? []).some((id) => oracleIds.has(id))),
    }),
    target,
    launch: digest({ launch: evaluation.launch ?? null, workspace: evaluation.workspace ?? null }),
    registry: digest(entries),
    environment: digest(environmentNames.map((name) => [name, env[name] ?? null])),
    confinement,
    conditions: fileDigest(folder, 'policy/evaluator-conditions.json', digestBytes),
    policy: fileDigest(folder, 'policy/scoring-policy.json', digestBytes),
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
function findReusable({ runsDirectory, invocationId, probeId, key, digestBytes }) {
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
    if (record?.schemaVersion !== REUSE_SCHEMA_VERSION || record.key !== key || record.probeId !== probeId) continue;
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

/** The `reuse.json` a qualification writes beside its evidence, over the files it wrote. */
function reuseRecord({ probeId, key, inputs, files, mutatedDigest, preDigest, digestOf }) {
  return {
    schemaVersion: REUSE_SCHEMA_VERSION,
    probeId,
    key,
    inputs,
    mutatedDigest,
    preDigest,
    files: Object.fromEntries(Object.values(files).map((relative) => [path.posix.basename(relative), digestOf(relative)])),
  };
}

module.exports = { REUSE_FILE, canonical, findReusable, qualificationKey, reuseRecord, targetDigest };
