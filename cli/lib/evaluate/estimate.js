/**
 * Offline preflight planning and the target-invocation estimate, both before any target runs.
 *
 * `tea-evaluate preflight` hands eval-quality's `runPreflight` the probes it qualified, and the engine plans its legs from them
 * before the first leg. A plan the engine refuses (two seeded probes claiming one manifestation leg ID, a witness naming an
 * operation the contract does not declare) is therefore found only after every seeded probe has been qualified against the real
 * target. This module plans offline instead: it builds, for each seeded probe, the qualified probe the runtime would build, with
 * placeholder digests and evidence references the plan never reads, and drives the public `runPreflight` through a port that
 * launches nothing and answers each leg with an empty observation of the leg's kind. A refusal before the first leg is the
 * plan's; otherwise every planned leg reached the port, which counts them. The verdict over those empty observations is
 * discarded.
 *
 * The estimate counts target invocations (one per interaction-plan step of an arm, one per preflight leg) from the runtime's
 * own mechanics:
 *
 *   - preflight: each controlled-mutation probe runs its clean arm, its mutated arm and one restored re-pass, and up to
 *     `1 + reExecutionCap` re-passes when a re-pass does not hold (`mutation.js`); each historical probe runs its fail-before
 *     and pass-after arms (`historical.js`); gameability probes launch nothing; then one invocation per planned leg;
 *   - run: the preflight, then one clean arm qualifying every clean control (`run.js` `qualifyCleanControls`), then
 *     `trials` trials of every arm that launches the target (the clean arm when a clean control is selected, one arm per
 *     mutation, one per pre-fix revision or release); a gameability arm answers from its degenerate response, and a `records`
 *     evaluator imports its trials, so neither launches the target.
 *
 * The minimum is a run that passes with each restored re-pass holding on its first attempt; the maximum spends every re-pass.
 * A plan step the runtime skips (an `after` step that never ran, a captured value that is absent) lowers both figures, and a
 * historical probe the runtime refuses lowers them by its arms. Evaluator calls (a rubric judge, a sealed-brief agent and its
 * qualification attempts, a command evaluator) are not target invocations and are named in `notes`, uncounted.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { historicalProbe } = require('./historical');
const { qualifiedProbe } = require('./mutation');
const { committedProbes, loadContractView, selectPartition } = require('./partition');

/** The routes a seeded probe qualifies on; the same list `preflight.js` enforces. */
const QUALIFIED_ROUTES = new Set(['controlled-mutation', 'historical']);

/** The planning errors `runPreflight` raises before any leg reaches the port; `preflight.js` reads the same set. */
const PLANNING_FAULTS = new Set(['schema-parse-failure', 'schema-version-mismatch']);

/** A digest the plan never reads, in the engine's `sha256:` form. */
const PLACEHOLDER_DIGEST = `sha256:${'0'.repeat(64)}`;

const PLANNING_RUN_ID = 'offline-preflight-plan';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** A placeholder evidence reference: the plan reads a probe's defects and witnesses, never its evidence. */
function placeholderReference(probeId, phase) {
  return {
    storage: 'public',
    path: `runs/${PLANNING_RUN_ID}/qualification/${probeId}/${phase}.json`,
    privateRef: null,
    digest: PLACEHOLDER_DIGEST,
  };
}

/**
 * The qualified probe the runtime would hand `runPreflight` for one committed seeded probe, its digests and evidence
 * references placeholders. Built by the same builders the qualification uses, so a planning refusal is the engine's verdict on
 * the authored fields. Null for a route this release does not qualify (`preflight` refuses those on its own) or a mutation file
 * that does not read.
 */
function planningProbe(folder, evaluation, probe) {
  const digests = { implementationDigest: PLACEHOLDER_DIGEST, commitDigest: PLACEHOLDER_DIGEST, artifactDigest: PLACEHOLDER_DIGEST };
  if (probe.qualification?.route === 'historical') {
    return historicalProbe({
      probe,
      systemId: evaluation.evaluationId,
      digests,
      artifactDigest: PLACEHOLDER_DIGEST,
      fixCommitDigest: PLACEHOLDER_DIGEST,
      failBeforeEvidence: placeholderReference(probe.probeId, 'fail-before'),
      passAfterEvidence: placeholderReference(probe.probeId, 'pass-after'),
    });
  }
  if (probe.qualification?.route !== 'controlled-mutation') return null;
  let mutation;
  try {
    mutation = readJson(path.join(folder, 'mutations', `${probe.qualification.mutation}.mutation.json`));
  } catch {
    return null;
  }
  return qualifiedProbe({
    probe,
    mutation,
    systemId: evaluation.evaluationId,
    digests,
    baselinePassEvidence: placeholderReference(probe.probeId, 'baseline-pass'),
    mutatedFailEvidence: placeholderReference(probe.probeId, 'mutated-fail'),
    rollbackVerified: true,
  });
}

const ABSENT = Object.freeze({ kind: 'absent' });

/** An empty observation of the leg's kind, which `runPreflight`'s boundary validation accepts and no verdict is read from. */
function emptyObservation(request) {
  const correlation = { probeId: request.probeId, interfaceId: request.interfaceId, operationId: request.operationId };
  if (request.kind === 'api') return { ...correlation, kind: 'api', status: 200, headers: {}, body: ABSENT };
  if (request.kind === 'mcp') return { ...correlation, kind: 'mcp', isError: false, result: ABSENT };
  return { ...correlation, kind: 'cli', exitCode: 0, stdout: ABSENT, stderr: ABSENT, artifacts: {} };
}

/**
 * eval-quality's preflight plan over a contract and qualified probes, made offline.
 *
 * @param {object} options
 * @param {object} options.engine the loaded eval-quality library
 * @param {object} options.contract the contract the partition runs
 * @param {object[]} options.probes qualified probes (`planningProbe`)
 * @returns {Promise<{ refusal: null, legIds: string[] } | { refusal: { code: string|null, artifactPath: string|null, message: string }, legIds: [] }>}
 */
async function planOffline({ engine, contract, probes }) {
  const legIds = [];
  const port = {
    async probe(request) {
      legIds.push(request.probeId);
      return emptyObservation(request);
    },
  };
  try {
    await engine.runPreflight({ contract, probes, runId: PLANNING_RUN_ID, port, signal: new AbortController().signal, sink: () => {} });
  } catch (error) {
    const planning =
      legIds.length === 0 && (error?.name === 'StructuralFailure' || (error?.name === 'RuntimeFault' && PLANNING_FAULTS.has(error.code)));
    if (planning) {
      return {
        refusal: { code: error.code ?? null, artifactPath: error.artifactPath ?? null, message: String(error.message) },
        legIds: [],
      };
    }
    // An empty observation the port's boundary refused is this module's defect, never the evaluation's: it is not reported as a plan.
    if (error?.code === 'port-contract-violation' || error?.code === 'port-failure') throw error;
    // Anything else came from reducing the empty observations, after every planned leg reached the port; the count stands.
  }
  return { refusal: null, legIds };
}

/**
 * The views a request plans over, each with the probes it selects: one view for an evaluation with no `partitionPlan` (`both`,
 * every probe); with one, the named partition, or for a request that names none, `development`, `held-out` and `both`, since
 * `run` with no `--partition` and CI's live preflight derive the both view.
 *
 * @param {object} options
 * @param {string} options.folder
 * @param {object} options.evaluation
 * @param {'development'|'held-out'|undefined} options.partition
 * @returns {Array<{ partition: 'development'|'held-out'|'both', view: object, selectedProbeIds: Set<string>|null }>}
 */
function planningViews({ folder, evaluation, partition }) {
  const probes = committedProbes(folder);
  const heldOutProbes = evaluation.heldOutProbes ?? [];
  let names = [partition];
  if (partition === undefined) names = evaluation.partitionPlan === undefined ? ['both'] : ['development', 'held-out', 'both'];
  const views = [];
  for (const name of names) {
    const selection = selectPartition({ partition: name === 'both' ? undefined : name, heldOutProbes, probes });
    // A held-out partition with no probe is refused by preflight and run on their own, so it has nothing to plan.
    if (selection.refusal !== undefined) continue;
    views.push({
      partition: name,
      view: loadContractView({ folder, evaluation, partition: name }),
      selectedProbeIds: selection.selectedProbeIds,
    });
  }
  return views;
}

/** The committed probes a selection holds, by role. */
function selectedRoles(folder, selectedProbeIds) {
  const selected = committedProbes(folder).filter(({ probe }) => selectedProbeIds === null || selectedProbeIds.has(probe.probeId));
  const seeded = selected.filter(({ probe }) => Array.isArray(probe.defects) && probe.defects.length > 0);
  return {
    seeded,
    mutation: seeded.filter(({ probe }) => probe.qualification?.route === 'controlled-mutation'),
    historical: seeded.filter(({ probe }) => probe.qualification?.route === 'historical'),
    cleanControls: selected.filter(({ probe }) => probe.qualification?.route === 'clean-control'),
    gameability: selected.filter(({ probe }) => probe.qualification?.route === 'gameability'),
  };
}

/**
 * The offline plan over one selection's seeded probes.
 *
 * @returns {Promise<{ refusal: object|null, legIds: string[], probeFiles: Map<string, string> }>}
 */
async function planSelection({ engine, folder, evaluation, contract, seeded }) {
  const probeFiles = new Map();
  const probes = [];
  for (const { file, probe } of seeded) {
    if (!QUALIFIED_ROUTES.has(probe.qualification?.route)) continue;
    const planned = planningProbe(folder, evaluation, probe);
    if (planned === null) continue;
    probes.push(planned);
    probeFiles.set(probe.probeId, file);
  }
  return { ...(await planOffline({ engine, contract, probes })), probeFiles };
}

/** The probe file a refusal's artifact path names (`Probe[probeId=P-001]...`), or the contract. */
function refusalFile(refusal, probeFiles) {
  const named = /^Probe\[probeId=([^\]]+)\]/.exec(refusal.artifactPath ?? '')?.[1];
  return probeFiles.get(named) ?? 'contract.json';
}

/**
 * The `preflight-plan` findings `check` reports: one per view whose plan eval-quality refuses, each naming the partition and
 * the engine's own refusal, so a suite defect the plan finds stops `check` (exit 10) before any target runs.
 *
 * @returns {Promise<Array<{ file: string, rule: string, message: string }>>}
 */
async function planFindings({ engine, folder, evaluation, partition }) {
  const findings = [];
  const reported = new Set();
  for (const { partition: name, view, selectedProbeIds } of planningViews({ folder, evaluation, partition })) {
    const { seeded } = selectedRoles(folder, selectedProbeIds);
    if (seeded.length === 0) continue;
    const { refusal, probeFiles } = await planSelection({ engine, folder, evaluation, contract: view.contract, seeded });
    if (refusal === null) continue;
    // The both view repeats a refusal a partition already reported; it is reported once.
    if (reported.has(refusal.message)) continue;
    reported.add(refusal.message);
    const scope =
      name === 'both'
        ? evaluation.partitionPlan === undefined
          ? 'the seeded probes'
          : 'the seeded probes of both partitions together'
        : `the ${name} partition's seeded probes`;
    findings.push({
      file: refusalFile(refusal, probeFiles),
      rule: 'preflight-plan',
      message: `eval-quality's preflight planning refuses ${scope}: ${refusal.message}; preflight and run would stop here only after qualifying every seeded probe against the target`,
    });
  }
  return findings;
}

/**
 * The target-invocation estimate for one view.
 *
 * @param {object} options
 * @param {object} options.engine
 * @param {string} options.folder
 * @param {object} options.evaluation
 * @param {object} options.contract the contract the view runs
 * @param {Set<string>|null} options.selectedProbeIds
 * @param {number} [options.trials] trials per arm; `evaluation.json`'s when absent
 * @returns {Promise<object>}
 */
async function estimateView({ engine, folder, evaluation, contract, selectedProbeIds, trials = evaluation.trials }) {
  const roles = selectedRoles(folder, selectedProbeIds);
  const planSteps = (contract.interactionPlan ?? []).length;
  // A folder with no controlled-mutation probe may hold no scoring policy, and then no re-pass is counted.
  const policyPath = path.join(folder, 'policy', 'scoring-policy.json');
  const reExecutionCap = fs.existsSync(policyPath) ? (readJson(policyPath).reExecutionCap ?? 0) : 0;
  const { refusal, legIds } = await planSelection({ engine, folder, evaluation, contract, seeded: roles.seeded });
  const mutationArms = new Set(roles.mutation.map(({ probe }) => probe.qualification.mutation)).size;
  // One historical arm per pre-fix revision (its fix commit's parent) or pre-fix release.
  const historicalArms = new Set(
    roles.historical.map(({ probe }) =>
      probe.qualification.deployments === undefined
        ? `commit:${probe.qualification.fixCommit}`
        : `release:${probe.qualification.deployments.preFix?.release}`,
    ),
  ).size;
  const cleanArm = roles.cleanControls.length > 0 ? 1 : 0;
  const evaluatorKind = evaluation.evaluator?.kind ?? 'deterministic';
  const launchingArms = evaluatorKind === 'records' ? 0 : cleanArm + mutationArms + historicalArms;

  const qualification = {
    minimum: planSteps * (roles.mutation.length * 3 + roles.historical.length * 2),
    maximum: planSteps * (roles.mutation.length * (3 + reExecutionCap) + roles.historical.length * 2),
  };
  const legs = legIds.length;
  const preflight = { minimum: qualification.minimum + legs, maximum: qualification.maximum + legs };
  const cleanControlQualification = cleanArm * planSteps;
  const trialInvocations = trials * launchingArms * planSteps;
  const run = {
    minimum: preflight.minimum + cleanControlQualification + trialInvocations,
    maximum: preflight.maximum + cleanControlQualification + trialInvocations,
  };

  const notes = [];
  if (refusal !== null) notes.push(`eval-quality's preflight planning refuses these probes (${refusal.message}); run tea-evaluate check`);
  if (evaluatorKind === 'records') notes.push('the records evaluator imports its trials, so the trials launch no target');
  if (evaluatorKind === 'sealed-brief-agent')
    notes.push(
      'the sealed-brief agent evaluator makes its own model calls (its qualification attempts and one call per trial), not counted here',
    );
  if (evaluatorKind === 'command') notes.push('the command evaluator runs once per trial on top of these figures, not counted here');
  if (evaluatorKind === 'deterministic' && Array.isArray(contract.rubrics) && contract.rubrics.length > 0)
    notes.push(
      'the contract declares a rubric, so a rubric judge makes one model call per trial on top of these figures, not counted here',
    );
  if (roles.historical.length > 0)
    notes.push(
      'a historical probe the runtime refuses at qualification runs no arm, and two fix commits that share a parent share one arm, which lowers both figures',
    );

  return {
    planSteps,
    trials,
    reExecutionCap,
    probes: {
      controlledMutation: roles.mutation.length,
      historical: roles.historical.length,
      cleanControls: roles.cleanControls.length,
      gameability: roles.gameability.length,
    },
    preflight: { ...preflight, qualification, legs },
    run: {
      ...run,
      cleanControlQualification,
      trials: { arms: launchingArms, invocations: trialInvocations },
    },
    notes,
  };
}

module.exports = { estimateView, planFindings, planOffline, planningProbe, planningViews, selectedRoles };
