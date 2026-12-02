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
 * The estimate counts target invocations (one per interaction-plan step of an arm, one per preflight leg, one per release report
 * request, one per bridge tool call) from the runtime's own mechanics:
 *
 *   - preflight: each controlled-mutation probe runs its clean arm, its mutated arm and one restored re-pass, and up to
 *     `1 + reExecutionCap` re-passes when a re-pass does not hold (`mutation.js`); each historical probe runs its fail-before
 *     and pass-after arms (`historical.js`), and a deployment-backed one first asks both deployments for their release, once per
 *     report it declares; gameability probes launch nothing; then one invocation per planned leg, and each pre-fix release asked
 *     again once per distinct report its probes declare;
 *   - run: the preflight, then one clean arm qualifying every clean control (`run.js` `qualifyCleanControls`), a sealed-brief
 *     agent's `evaluatorQualification.attempts` trials on the clean arm and each mutated arm, then `trials` trials of every arm
 *     that launches the target (the clean arm when a clean control is selected, one arm per mutation, one per pre-fix revision
 *     or release), each over the whole plan except a mutated arm `trialScope` narrows to its probes' steps, and each pre-fix
 *     release asked once more after its trials. A gameability arm answers from its degenerate
 *     response, and a `records` evaluator imports its trials, so neither launches the target. A sealed-brief agent's bridge
 *     sends up to `budgets.maxToolCalls` further requests to the target in each of its trials and attempts.
 *
 * The minimum is a run that passes with each restored re-pass holding on its first attempt and no bridge tool call; the maximum
 * spends every re-pass and every tool call. A plan step the runtime skips (an `after` step that never ran, a captured value that
 * is absent) lowers both figures, and so does a historical probe the runtime refuses. The calls an evaluator makes to its own
 * model (a rubric judge, a sealed-brief agent, a command evaluator) are not target invocations and are named in `notes`,
 * uncounted.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { qualificationScope, trialScope } = require('./arm-scope');
const { reusableProbe } = require('./reuse');
const { toleranceArms } = require('./clean-tolerance');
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
 * The qualified probe the runtime would hand `runPreflight` for one committed seeded probe, its digests, evidence references and
 * mutation fields placeholders: the plan reads a probe's ID, schema version and defects with their witnesses, so nothing here is
 * read from another file, and a mutation file that cannot be read never drops a probe's legs from the plan or the count. Built by
 * the same builders the qualification uses, so a planning refusal is the engine's verdict on the authored fields. Null for a
 * route this release does not qualify (`preflight` refuses those on its own).
 */
function planningProbe(evaluation, probe) {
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
  const mutation = {
    mutationSource: PLANNING_RUN_ID,
    operator: { find: PLANNING_RUN_ID, replace: PLANNING_RUN_ID, occurrences: 1 },
    targetArtifact: `mutations/${probe.qualification.mutation}.mutation.json`,
    expectedObservableFailure: PLANNING_RUN_ID,
  };
  return qualifiedProbe({
    probe,
    mutation,
    systemId: evaluation.evaluationId,
    digests,
    baselinePassEvidence: placeholderReference(probe.probeId, 'baseline-pass'),
    mutatedFailEvidence: placeholderReference(probe.probeId, 'mutated-fail'),
    // No rollback ran, so none is verified: the schema parses `false`, and the plan never reads the qualification gate.
    rollbackVerified: false,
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
 * An engine message without its trailing citation of eval-quality's own design records (`(AD-10, NFR9)`), which name nothing an
 * adopter can open.
 */
function withoutCitation(message) {
  return String(message).replaceAll(/\s*\((?:[A-Z]{2,}-?\d+(?:,\s*)?)+\)/g, '');
}

/** A short account of a zod error's issues, for a refusal message. */
function issuesOf(error) {
  const issues = Array.isArray(error?.issues) ? error.issues : [];
  return issues
    .slice(0, 3)
    .map((issue) => `${(issue.path ?? []).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

/**
 * eval-quality's preflight plan over a contract and qualified probes, made offline.
 *
 * A refusal is what the runtime would meet with no leg able to run past it: a `StructuralFailure` or a parse fault while
 * planning, before any leg, or a planned leg whose outbound request the port boundary refuses (`schema-parse-failure` at
 * `ProbeRequest`), after any number of legs, since `runPreflight` builds each request only as it reaches it. The leg is named
 * from the engine's own `planned` diagnostic.
 *
 * @param {object} options
 * @param {object} options.engine the loaded eval-quality library
 * @param {object} options.contract the contract the partition runs
 * @param {object[]} options.probes qualified probes (`planningProbe`)
 * @returns {Promise<{ refusal: null, legIds: string[] } | { refusal: { code: string|null, artifactPath: string|null, legId: string|null, message: string }, legIds: string[] }>}
 */
async function planOffline({ engine, contract, probes }) {
  const legIds = [];
  let planned = null;
  const port = {
    async probe(request) {
      legIds.push(request.probeId);
      return emptyObservation(request);
    },
  };
  const sink = (diagnostic) => {
    const leg = /^leg "(.*)": planned$/.exec(diagnostic?.message ?? '')?.[1];
    if (leg !== undefined) planned = leg;
  };
  try {
    await engine.runPreflight({ contract, probes, runId: PLANNING_RUN_ID, port, signal: new AbortController().signal, sink });
  } catch (error) {
    const beforeLegs =
      legIds.length === 0 && (error?.name === 'StructuralFailure' || (error?.name === 'RuntimeFault' && PLANNING_FAULTS.has(error.code)));
    const unsendable = error?.name === 'RuntimeFault' && error.code === 'schema-parse-failure' && error.artifactPath === 'ProbeRequest';
    if (unsendable) {
      const detail = issuesOf(error.cause);
      return {
        refusal: {
          code: error.code,
          artifactPath: error.artifactPath,
          legId: planned,
          message: `leg ${JSON.stringify(planned)} cannot be sent: ${error.message}${detail === '' ? '' : ` (${detail})`}`,
        },
        legIds,
      };
    }
    if (beforeLegs) {
      return {
        refusal: {
          code: error.code ?? null,
          artifactPath: error.artifactPath ?? null,
          legId: null,
          message: withoutCitation(error.message),
        },
        legIds,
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
 * The offline plan over one selection: its seeded probes, or none, since the contract's own sensitivity, control and reset legs
 * are planned for a selection of clean controls alone too.
 *
 * @returns {Promise<{ refusal: object|null, legIds: string[], probeFiles: Map<string, string>, legFiles: Map<string, string> }>}
 */
async function planSelection({ engine, evaluation, contract, seeded }) {
  const probeFiles = new Map();
  const legFiles = new Map();
  const probes = [];
  for (const { file, probe } of seeded) {
    if (!QUALIFIED_ROUTES.has(probe.qualification?.route)) continue;
    const planned = planningProbe(evaluation, probe);
    if (planned === null) continue;
    probes.push(planned);
    probeFiles.set(probe.probeId, file);
    for (const defect of probe.defects) {
      const legId = defect.manifestationWitness?.legId;
      if (typeof legId === 'string' && !legFiles.has(legId)) legFiles.set(legId, file);
    }
  }
  return { ...(await planOffline({ engine, contract, probes })), probeFiles, legFiles };
}

/** The probe file a refusal names (`Probe[probeId=P-001]...`, or the manifestation leg it could not send), or the contract. */
function refusalFile(refusal, probeFiles, legFiles) {
  const named = /^Probe\[probeId=([^\]]+)\]/.exec(refusal.artifactPath ?? '')?.[1];
  return probeFiles.get(named) ?? legFiles.get(refusal.legId) ?? 'contract.json';
}

/**
 * The `preflight-plan` findings `check` reports: one per view whose plan eval-quality refuses, each naming the partition and
 * the engine's own refusal, so a suite defect the plan finds stops `check` (exit 10) before any target runs.
 *
 * @returns {Promise<Array<{ file: string, rule: string, message: string }>>}
 */
async function planFindings({ engine, folder, evaluation, partition, probeIds }) {
  const findings = [];
  const reported = new Set();
  for (const { partition: name, view, selectedProbeIds } of planningViews({ folder, evaluation, partition })) {
    // `preflight --probe` plans the named probes alone, which its partition already holds.
    const { seeded } = selectedRoles(folder, probeIds ?? selectedProbeIds);
    const { refusal, probeFiles, legFiles } = await planSelection({ engine, evaluation, contract: view.contract, seeded });
    if (refusal === null) continue;
    // The both view repeats a refusal a partition already reported; it is reported once.
    if (reported.has(refusal.message)) continue;
    reported.add(refusal.message);
    const scope =
      name === 'both' ? (evaluation.partitionPlan === undefined ? 'the evaluation' : 'both partitions together') : `the ${name} partition`;
    findings.push({
      file: refusalFile(refusal, probeFiles, legFiles),
      rule: 'preflight-plan',
      message: `eval-quality's preflight planning refuses ${scope}: ${refusal.message}; preflight and run would stop here only after qualifying every seeded probe against the target`,
    });
  }
  return findings;
}

/**
 * The release report requests the deployment route sends, each one target invocation (`historical.js`): before its arms, each
 * deployment-backed probe asks its pre-fix and its post-fix deployment once per report it declares; after the legs, and after
 * the last trial of its arm (`run` alone), each pre-fix release is asked once per distinct report its probes declare
 * (`reportEntries`).
 */
function releaseReports(historical) {
  const deployed = historical.filter(({ probe }) => probe.qualification.deployments !== undefined);
  const count = (reports) => Object.keys(reports ?? {}).length;
  const distinct = (list) =>
    new Set(list.flatMap((reports) => Object.entries(reports ?? {}).map(([id, r]) => JSON.stringify([id, r?.operationId, r?.pointer]))))
      .size;
  const qualification = deployed.reduce(
    (total, { probe }) =>
      total + count(probe.qualification.deployments.preFix?.reports) + count(probe.qualification.deployments.fix?.reports),
    0,
  );
  const byRelease = new Map();
  for (const { probe } of deployed) {
    const { preFix } = probe.qualification.deployments;
    if (!byRelease.has(preFix?.release)) byRelease.set(preFix?.release, []);
    byRelease.get(preFix?.release).push(preFix?.reports);
  }
  const perPoint = [...byRelease.values()].reduce((total, reports) => total + distinct(reports), 0);
  return { qualification, afterLegs: perPoint, afterTrials: perPoint };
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
  const { refusal, legIds } = await planSelection({ engine, evaluation, contract, seeded: roles.seeded });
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
  // A sealed-brief agent acts through the bridge, which sends up to the contract's `budgets.maxToolCalls` requests to the target
  // in each trial and attempt on top of the plan's steps (`run.js`); a gameability arm's bridge answers from its degenerate response.
  const sealedBrief = evaluatorKind === 'sealed-brief-agent';
  const toolCalls = sealedBrief ? (contract.budgets?.maxToolCalls ?? 0) : 0;
  const reports = releaseReports(roles.historical);
  // A records run imports its trials and ends there (`run.js` `concludeImportedRecords`), so no pre-fix release is asked after them.
  if (evaluatorKind === 'records') reports.afterTrials = 0;

  // A controlled-mutation probe's arms run the steps its oracles read (`arm-scope.js`), or the whole plan.
  const mutationArmSteps = roles.mutation.map(({ probe }) => qualificationScope(contract, probe).steps.length);
  // The most calls each controlled-mutation probe's qualification makes, and so the most a reuse of it saves (`reuse.js`); a
  // probe whose arms bind a principal is never reused.
  const qualificationByProbe = Object.fromEntries(
    roles.mutation
      .map(({ probe }, index) => [probe, mutationArmSteps[index] * (3 + reExecutionCap)])
      .filter(([probe]) => reusableProbe(contract, probe))
      .map(([probe, calls]) => [probe.probeId, calls]),
  );
  const reusable = Object.values(qualificationByProbe).reduce((total, calls) => total + calls, 0);
  const mutationSteps = mutationArmSteps.reduce((total, steps) => total + steps, 0);
  // Each intermittent clean-arm failure the tolerance may absorb runs one more clean arm (`clean-tolerance.js`).
  const retryArms = toleranceArms(evaluation);
  const largestSeededArm = Math.max(0, ...mutationArmSteps, ...(roles.historical.length > 0 ? [planSteps] : []));
  const qualification = {
    minimum: mutationSteps * 3 + planSteps * roles.historical.length * 2 + reports.qualification,
    maximum:
      mutationSteps * (3 + reExecutionCap) + planSteps * roles.historical.length * 2 + reports.qualification + retryArms * largestSeededArm,
  };
  const legs = legIds.length;
  const preflight = {
    minimum: qualification.minimum + legs + reports.afterLegs,
    maximum: qualification.maximum + legs + reports.afterLegs,
  };
  const cleanControlQualification = cleanArm * planSteps;
  const cleanRetries = retryArms * Math.max(largestSeededArm, cleanArm * planSteps);
  // The sealed-brief agent's qualification: `evaluatorQualification.attempts` trials on the clean arm and on each mutated arm.
  const attempts = sealedBrief ? (evaluation.evaluatorQualification?.attempts ?? 0) * (cleanArm + mutationArms) : 0;
  const evaluatorQualification = { attempts, minimum: attempts * planSteps, maximum: attempts * (planSteps + toolCalls) };
  // Each launching arm's trials run the whole plan, except a mutated arm whose probes' steps the deterministic evaluator can judge
  // alone (`arm-scope.js` `trialScope`), which runs those.
  const byMutation = new Map();
  for (const { probe } of roles.mutation) {
    const mutationId = probe.qualification.mutation;
    if (!byMutation.has(mutationId)) byMutation.set(mutationId, []);
    byMutation.get(mutationId).push(probe);
  }
  const mutationTrialSteps = [...byMutation.values()].map((probes) => trialScope({ contract, probes, evaluatorKind }).steps.length);
  const armSteps =
    evaluatorKind === 'records' ? [] : [...Array.from({ length: cleanArm + historicalArms }, () => planSteps), ...mutationTrialSteps];
  const stepsPerRound = armSteps.reduce((total, steps) => total + steps, 0);
  const trialInvocations = {
    arms: launchingArms,
    minimum: trials * stepsPerRound,
    maximum: trials * (stepsPerRound + launchingArms * toolCalls),
  };
  const afterRun = cleanControlQualification + reports.afterTrials;
  const run = {
    minimum: preflight.minimum + afterRun + evaluatorQualification.minimum + trialInvocations.minimum,
    // The run's tolerance is one budget across its seeded probes and its clean controls, so the larger arm bounds it.
    maximum:
      preflight.maximum -
      retryArms * largestSeededArm +
      cleanRetries +
      afterRun +
      evaluatorQualification.maximum +
      trialInvocations.maximum,
  };

  const notes = [];
  if (refusal !== null) notes.push(`eval-quality's preflight planning refuses these probes (${refusal.message}); run tea-evaluate check`);
  if (evaluatorKind === 'records') notes.push('the records evaluator imports its trials, so the trials launch no target');
  if (sealedBrief)
    notes.push(
      `the sealed-brief agent's own model calls are not counted; its tool calls to the target are, up to budgets.maxToolCalls (${toolCalls}) per trial and attempt in the maximum`,
    );
  if (evaluatorKind === 'command') notes.push('the command evaluator runs once per trial on top of these figures, not counted here');
  if (evaluatorKind === 'deterministic' && Array.isArray(contract.rubrics) && contract.rubrics.length > 0)
    notes.push(
      'the contract declares a rubric, so a rubric judge makes one model call per trial on top of these figures, not counted here',
    );
  if (retryArms > 0)
    notes.push(
      `the maximum includes ${retryArms} clean-arm retr${retryArms === 1 ? 'y' : 'ies'} the clean-arm tolerance allows; an intermittent clean failure absorbed costs one more clean arm`,
    );
  if (roles.mutation.length > 0)
    notes.push(
      'a seeded probe whose qualification an earlier run already made under the same inputs is reused and makes no call, which lowers both figures (--no-reuse turns that off)',
    );
  if ((evaluation.registry ?? []).some((entry) => entry?.outputSchema !== undefined))
    notes.push(
      'a tea-skill-runner entry with an outputSchema asks the agent once more inside the same call when a reply is unparsable, so such a call can make two model calls; it is still one target invocation',
    );
  if (roles.historical.length > 0)
    notes.push(
      'a historical probe the runtime refuses runs no further arm or report, and two fix commits that share a parent share one arm, which lowers both figures',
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
    preflight: {
      ...preflight,
      // `reusable` is the part of the controlled-mutation qualification's maximum a run after a qualification of the same inputs
      // can reuse (`reuse.js`), and `byProbe` each reusable probe's share (a probe bound to a principal is in neither);
      // a budgeted preflight or run takes out the shares of the probes it finds reusable (`preflight.js`).
      qualification: { ...qualification, reusable, byProbe: qualificationByProbe },
      legs,
      cleanArmRetries: retryArms,
      releaseReports: reports.qualification + reports.afterLegs,
    },
    run: {
      ...run,
      cleanControlQualification,
      evaluatorQualification,
      trials: trialInvocations,
      releaseReportsAfterTrials: reports.afterTrials,
    },
    notes,
  };
}

module.exports = { estimateView, planFindings, planOffline, planningProbe, planningViews, selectedRoles };
