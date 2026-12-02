/**
 * `tea-evaluate auto --evaluation <folder> --partition <p> --budget <calls>`: the cheapest path from a checked folder to a scored
 * run, as one command with one report.
 *
 * The ladder, each rung run only when the one before it passed and the calls it can make still fit the budget:
 *
 *   1. check: `check`'s authoring findings and the corpus lint (`corpus-lint.js`), offline. A lint warning `evaluation.json`
 *      `corpusLint.allow` does not name stops the ladder here (exit 10) before any call, since a leaking case, a call scored
 *      against many cases or an open action vocabulary is what turns a full run into a wasted one.
 *   2. estimate: the partition's figures (`estimate.js`). A budget below the smoke rung's maximum stops here (exit 64).
 *   3. smoke: every seeded probe of the partition qualified on its own, each failure recorded and the next probe run
 *      (`preflight` with keepGoing and qualifyOnly): the probes that fail are reported together with their triage, and no
 *      preflight leg or trial is spent while one of them fails.
 *   4. run: the full `run`. Its seeded qualifications are the smoke rung's, reused under the same key (`reuse.js`), so it calls
 *      only its legs, clean controls and trials; both rungs run under one seed, so a probe whose steps bind a matcher keeps its
 *      key. It starts only when its maximum, less the qualifications the smoke rung left signed reuse records for, fits what is
 *      left of the budget; otherwise the ladder stops and says how many calls the run needs.
 *   5. score: eval-quality scores every trial set (no target call).
 *   6. with `--accept`: `compare --accept --allow-gaps`, which accepts the probes with evidence, names the rest as gaps and sets a
 *      pending CI plan to accepted.
 *
 * Every rung's exit keeps its own meaning, and the ladder's exit is the exit of the rung it stopped on; a ladder that finished
 * exits with eval-quality's verdict (0 PASS, 2 FAIL, 3 insufficient evidence), accepted or not (AD-6). The
 * report names each rung, its exit, the target invocations it made (from `run.json` `targetInvocations`), the calls left and the
 * next command; the stopped rung's failures carry their triage (`triage.js`).
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { checkEvaluation, checkWarnings } = require('./check');
const { lintCorpus } = require('./corpus-lint');
const { loadEngine } = require('./engine');
const { estimateView, planningViews } = require('./estimate');
const { readFolderFile } = require('./folder');
const { committedProbes, partitionRequired, selectPartition, unknownPartition } = require('./partition');
const { runCompareCommand } = require('./compare');
const { runPreflightCommand } = require('./preflight');
const { runRunCommand } = require('./run');
const { runScoreCommand } = require('./score');

/** The outcome of one `tea-evaluate auto`, in the shape `cli/evaluate.js` prints. */
class AutoOutcome {
  constructor({ exitCode, message, findings = [], report = [], runDirectory = null, failures = [], scores = [], stage = 'auto' }) {
    this.exitCode = exitCode;
    this.message = message;
    this.findings = findings;
    this.report = report;
    this.runDirectory = runDirectory;
    this.failures = failures;
    this.scores = scores;
    this.stage = stage;
  }
}

/** The target invocations a preflight or run recorded in its `run.json`, or 0 when it wrote none. */
function callsOf(outcome) {
  if (outcome?.runDirectory === null || outcome?.runDirectory === undefined) return 0;
  try {
    const record = JSON.parse(fs.readFileSync(path.join(outcome.runDirectory, 'run.json'), 'utf8'));
    return Number.isInteger(record.targetInvocations) ? record.targetInvocations : 0;
  } catch {
    return 0;
  }
}

/** The probes a preflight left a signed reuse record for (`reuse.js`), by `qualification/<probeId>/reuse.json`. */
function signedProbes(runDirectory) {
  const found = new Set();
  if (typeof runDirectory !== 'string') return found;
  let names = [];
  try {
    names = fs.readdirSync(path.join(runDirectory, 'qualification'));
  } catch {
    return found;
  }
  for (const name of names) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(runDirectory, 'qualification', name, 'reuse.json'), 'utf8'));
      if (typeof record?.signature === 'string' && record.probeId === name) found.add(name);
    } catch {
      // No record: the run qualifies the probe again.
    }
  }
  return found;
}

/**
 * Runs the ladder.
 *
 * @param {string} folder the resolved evaluation folder
 * @param {object} options
 * @param {string} [options.partition]
 * @param {number} options.budget the most target invocations the ladder may make
 * @param {boolean} [options.accept] accept the scored run as the baseline, gaps allowed
 * @param {boolean} [options.reuse]
 * @param {boolean} [options.fromWorkingTree]
 * @param {string} [options.seed] the matcher seed both the smoke and the run use; a fresh one by default
 * @param {string} options.evaluation the `--evaluation` value, for the next commands it prints
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<AutoOutcome>}
 */
async function runAutoCommand(
  folder,
  {
    partition,
    budget,
    accept = false,
    reuse = true,
    fromWorkingTree = false,
    seed = `auto-${crypto.randomBytes(8).toString('hex')}`,
    evaluation: evaluationArg,
    env = process.env,
    log = () => {},
  },
) {
  const unknown = unknownPartition(partition);
  if (unknown !== null) return new AutoOutcome({ exitCode: 64, message: unknown.message });
  const report = [];
  let spent = 0;
  const left = () => budget - spent;
  const stopAt = (stage, outcome, extra = {}) =>
    new AutoOutcome({
      stage,
      exitCode: outcome.exitCode,
      runDirectory: outcome.runDirectory ?? null,
      failures: outcome.failures ?? [],
      findings: outcome.findings ?? [],
      scores: outcome.scores ?? [],
      report: [...report, ...(outcome.report ?? [])],
      message: `stopped at ${stage}: ${String(outcome.message).split('\n')[0]}; ${spent} of ${budget} target invocation(s) spent`,
      ...extra,
    });

  // 1. check and the corpus lint, offline.
  const findings = await checkEvaluation(folder, { env, partition });
  if (findings.length > 0) {
    return new AutoOutcome({
      stage: 'check',
      exitCode: 10,
      findings,
      report: [`check: exit 10, ${findings.length} authoring defect(s); no call made`],
      message: `stopped at check: ${findings.length} authoring defect(s); 0 of ${budget} target invocation(s) spent`,
    });
  }
  const evaluation = JSON.parse(readFolderFile(folder, 'evaluation.json').bytes.toString('utf8'));
  const missing = partitionRequired(partition, evaluation);
  if (missing !== null) return new AutoOutcome({ exitCode: 64, message: missing.message.replace('a preflight', 'auto') });
  for (const warning of await checkWarnings(folder, findings)) {
    if (warning.rule === 'held-out-drift') report.push(`check: warning: ${warning.file}: ${warning.message}`);
  }
  const contract = JSON.parse(readFolderFile(folder, 'contract.json').bytes.toString('utf8'));
  const lint = lintCorpus({ evaluation, contract, probes: committedProbes(folder) });
  if (lint.warnings.length > 0) {
    return new AutoOutcome({
      stage: 'check',
      exitCode: 10,
      findings: lint.warnings.map(({ file, rule, message }) => ({ file, rule, message })),
      report: [
        `check: the corpus lint has ${lint.warnings.length} unresolved warning(s); no call made`,
        'resolve each, or record it in evaluation.json corpusLint.allow with a reason, then run auto again',
      ],
      message: `stopped at check: ${lint.warnings.length} corpus lint warning(s) stand; 0 of ${budget} target invocation(s) spent`,
    });
  }
  report.push(
    `check: exit 0, no authoring defect${lint.allowed.length > 0 ? `, ${lint.allowed.length} lint warning(s) allowed with a reason` : ''}; no call made`,
  );

  // 2. estimate.
  if (partition !== undefined) {
    const selection = selectPartition({ partition, heldOutProbes: evaluation.heldOutProbes ?? [], probes: committedProbes(folder) });
    if (selection.refusal !== undefined)
      return new AutoOutcome({ exitCode: selection.refusal.exitCode, message: selection.refusal.message });
  }
  const engine = await loadEngine();
  const [planned] = planningViews({
    folder,
    evaluation,
    partition: partition ?? (evaluation.partitionPlan === undefined ? undefined : 'development'),
  });
  const figures = await estimateView({
    engine,
    folder,
    evaluation,
    contract: planned.view.contract,
    selectedProbeIds: planned.selectedProbeIds,
  });
  const smokeMaximum = figures.preflight.qualification.maximum;
  const reusable = reuse ? figures.preflight.qualification.reusable : 0;
  let runMaximum = figures.run.maximum - reusable;
  report.push(
    reuse
      ? `estimate: smoke up to ${smokeMaximum}, run up to ${runMaximum} with the smoke's qualifications reused (${figures.run.maximum} without), against a budget of ${budget}`
      : `estimate: smoke up to ${smokeMaximum}, run up to ${runMaximum} (reuse off), against a budget of ${budget}`,
  );
  const seeded = figures.probes.controlledMutation + figures.probes.historical;
  if (seeded > 0 && smokeMaximum > budget) {
    return new AutoOutcome({
      stage: 'estimate',
      exitCode: 64,
      report,
      message: `stopped at estimate: the smoke stage can make up to ${smokeMaximum} target invocations, over --budget ${budget}; nothing was started (raise --budget to at least ${smokeMaximum + runMaximum} for the whole ladder)`,
    });
  }

  // 3. smoke: each seeded probe qualified on its own, every failure reported together.
  if (seeded > 0) {
    const smoke = await runPreflightCommand(folder, {
      partition,
      requirePartition: true,
      keepGoing: true,
      qualifyOnly: true,
      reuse,
      fromWorkingTree,
      seed,
      env,
      log,
    });
    const calls = callsOf(smoke);
    spent += calls;
    report.push(
      `smoke: exit ${smoke.exitCode}, ${calls} target invocation(s); ${smoke.exitCode === 0 ? String(smoke.message).split('\n')[0] : 'see the triage below'}`,
    );
    if (smoke.exitCode !== 0) return stopAt('smoke', smoke);
    // The run reuses exactly the qualifications the smoke rung left a signed record for; any other is counted at its maximum.
    const signed = signedProbes(smoke.runDirectory);
    const unsigned = Object.entries(figures.preflight.qualification.byProbe ?? {}).filter(([probeId]) => !signed.has(probeId));
    runMaximum = figures.run.maximum - (reuse ? reusable - unsigned.reduce((total, [, calls]) => total + calls, 0) : 0);
    if (reuse && unsigned.length > 0) {
      report.push(
        `smoke: ${unsigned.map(([probeId]) => probeId).join(', ')} left no reuse record, so the run qualifies ${unsigned.length === 1 ? 'it' : 'them'} again; run up to ${runMaximum}`,
      );
    }
  } else {
    report.push('smoke: no seeded probe in this partition; nothing to qualify');
  }

  // 4. the full run, its qualifications reused.
  if (runMaximum > left()) {
    return new AutoOutcome({
      stage: 'run',
      exitCode: 64,
      report,
      message: `stopped before run: it can make up to ${runMaximum} target invocations and ${left()} of the budget remain; the smoke's qualifications are kept for reuse, so rerun auto with --budget ${spent + runMaximum} or more`,
    });
  }
  // The run's own call budget holds the rest at dispatch (`preflight.js`): a qualification the smoke left that the run does not
  // find reusable after all counts at its maximum, and a run that could then pass the budget calls no target.
  const ran = await runRunCommand(folder, { partition, reuse, fromWorkingTree, seed, maxCalls: left(), env, log });
  const runCalls = callsOf(ran);
  spent += runCalls;
  report.push(
    `run: exit ${ran.exitCode}, ${runCalls} target invocation(s)${ran.runDirectory === null ? '' : `, ${path.basename(ran.runDirectory)}`}`,
  );
  if (ran.exitCode !== 0) return stopAt('run', ran);
  const invocationId = path.basename(ran.runDirectory);

  // 5. score.
  const scored = await runScoreCommand(folder, { run: invocationId, env, log });
  report.push(`score: exit ${scored.exitCode}, no target call; ${scored.scores.length} probe(s) scored`);
  if (![0, 2].includes(scored.exitCode) && !(accept && scored.exitCode === 3)) return stopAt('score', scored);

  // 6. accept, gaps allowed.
  if (accept) {
    const accepted = await runCompareCommand(folder, { run: invocationId, accept: true, allowGaps: true, log });
    report.push(`accept: exit ${accepted.exitCode}; ${String(accepted.message).split('\n')[0]}`, ...accepted.report);
    if (accepted.exitCode !== 0) return stopAt('accept', accepted);
  }
  const done = accept
    ? `commit baseline/ and ci/evaluation-ci-plan.json, then wire ${['tea-evaluate', 'ci', '--evaluation', evaluationArg, '--tier', 'pr'].join(' ')}`
    : `review the scores, then ${['tea-evaluate', 'compare', '--evaluation', evaluationArg, '--run', invocationId, '--accept', '--allow-gaps'].join(' ')}`;
  report.push(`next: ${done}`);
  return new AutoOutcome({
    stage: 'complete',
    exitCode: scored.exitCode,
    runDirectory: ran.runDirectory,
    scores: scored.scores,
    report,
    message: `the ladder finished: run ${invocationId} scored ${['PASS', null, 'FAIL', 'insufficient evidence'][scored.exitCode] ?? `exit ${scored.exitCode}`}${accept ? ' and accepted' : ''}; ${spent} of ${budget} target invocation(s) spent`,
  });
}

module.exports = { AutoOutcome, runAutoCommand };
