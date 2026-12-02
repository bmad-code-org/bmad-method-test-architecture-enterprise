/**
 * Suite defects found before any target runs, the call estimate and probe selection, through the real bin over the verdict
 * fixture (`test/fixtures/evaluate/mutation/`), whose target appends one launch marker per invocation (`VERDICT_MARKER`), so
 * every count below is the target's own record of how often it ran.
 *
 * - Offline preflight planning: two seeded probes claiming one manifestation leg ID make `check`, `estimate`, `preflight` and
 *   `run` exit 10 with a `preflight-plan` finding naming the second probe's file and the leg, and nothing launches. Each probe
 *   with its own leg checks clean. Probes in different partitions that share a leg are refused over the both view alone, so
 *   `check --partition`-scoped callers (`estimate --partition development`) pass and an unscoped `check` exits 10. A
 *   manifestation leg whose request the port boundary refuses (an environment key that is no variable name), planned after the
 *   ordinary legs, is refused too, and so is a partition of clean controls alone whose contract plans two legs under one ID.
 * - The estimate: `estimate` prints the minimum and maximum target invocations of preflight and run; a real `preflight` and a
 *   real `run` that pass with every re-pass holding first launch the target exactly the minimum each, and the maximum adds
 *   `reExecutionCap` re-passes per controlled-mutation probe. A historical probe counts its two arms; a deployment-backed one
 *   also counts its release report requests (before its arms, after the legs and after the trials, deduplicated per release);
 *   a sealed-brief agent evaluator counts its qualification attempts and, in the maximum, its bridge tool calls.
 * - `--max-calls` below the maximum refuses `preflight` and `run` with exit 64 before anything launches or any run directory is
 *   written; at the maximum they proceed; a value that is no whole number exits 64.
 * - `preflight --probe` qualifies only the named seeded probe and plans legs over it alone, recorded as `probeSelection` in
 *   `run.json`; a name that is no committed probe, is outside the partition or is no seeded probe exits 64.
 *
 * Usage: node test/test-evaluate-estimate.js
 */

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadEngine } = require('../cli/lib/evaluate/engine');
const { estimateView, planningViews } = require('../cli/lib/evaluate/estimate');
const { suite } = require('./lib/evaluate-story-121');

const test = suite('tea-evaluate-estimate');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** A third probe on M-001, a copy of P-002 under another ID whose witness claims `legId`. */
function addSeededProbe(folder, probeId, legId) {
  const probe = read(path.join(folder, 'probes', 'P-002.probe.json'));
  probe.probeId = probeId;
  probe.defects[0].defectId = `D-${probeId.slice(2)}`;
  probe.defects[0].manifestationWitness.legId = legId;
  probe.defects[0].manifestationWitness.relation.operands[0].pointer = `/interactions/${legId}/stdout`;
  write(path.join(folder, 'probes', `${probeId}.probe.json`), probe);
}

/** The launch markers the target wrote, one per invocation. */
function launches(project) {
  const file = project.env.VERDICT_MARKER;
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}

function runDirectories(folder) {
  const runs = path.join(folder, 'runs');
  return fs.existsSync(runs) ? fs.readdirSync(runs).filter((name) => /^\d{8}T/.test(name)) : [];
}

function estimateOf(project, args = []) {
  const estimated = test.cli(project.folder, 'estimate', args, project.env);
  assert.equal(estimated.status, 0, estimated.output);
  return JSON.parse(estimated.stdout);
}

function checkDuplicateLeg() {
  const project = test.project('duplicate-leg', ({ folder }) => addSeededProbe(folder, 'P-003', 'manifest-lenient'), { marker: true });
  const checked = test.cli(project.folder, 'check', [], project.env);
  assert.equal(checked.status, 10, checked.output);
  assert.match(checked.stdout, /^probes\/P-003\.probe\.json: \[preflight-plan\] .*leg id "manifest-lenient" is already claimed/m);
  for (const command of ['estimate', 'preflight', 'run']) {
    const refused = test.cli(project.folder, command, [], project.env);
    assert.equal(refused.status, 10, `${command}: ${refused.output}`);
    assert.match(refused.stdout, /\[preflight-plan\]/, command);
  }
  assert.equal(launches(project), 0, 'a refused plan launched the target');

  const distinct = test.project('distinct-legs', ({ folder }) => addSeededProbe(folder, 'P-003', 'manifest-lenient-3'));
  const clean = test.cli(distinct.folder, 'check', [], distinct.env);
  assert.equal(clean.status, 0, clean.output);
}

function checkPartitionsShareALeg() {
  const project = test.project(
    'partition-shared-leg',
    ({ folder }) => {
      addSeededProbe(folder, 'P-003', 'manifest-lenient');
      const manifest = path.join(folder, 'evaluation.json');
      write(manifest, { ...read(manifest), heldOutProbes: ['P-003'] });
    },
    { marker: true },
  );
  const checked = test.cli(project.folder, 'check', [], project.env);
  assert.equal(checked.status, 10, checked.output);
  assert.match(checked.stdout, /\[preflight-plan\] eval-quality's preflight planning refuses the evaluation: /);
  // Each partition alone plans one probe on the leg, so neither partition's own estimate is refused.
  for (const partition of ['development', 'held-out']) {
    const estimated = test.cli(project.folder, 'estimate', ['--partition', partition], project.env);
    assert.equal(estimated.status, 0, `${partition}: ${estimated.output}`);
  }
}

function checkUnsendableLegAndCleanOnlyPlan() {
  // The witness's environment key is no variable name: the contract's shape admits it, and the port refuses the request.
  const unsendable = test.project('unsendable-leg', ({ folder }) => {
    const contract = read(path.join(folder, 'contract.json'));
    const { environment } = contract.permittedInterfaces[0].operations[0].requestShape;
    environment.permittedKeys = ['BAD-KEY'];
    environment.types = { 'BAD-KEY': 'string' };
    write(path.join(folder, 'contract.json'), contract);
    const probe = read(path.join(folder, 'probes', 'P-002.probe.json'));
    probe.defects[0].manifestationWitness.inputs.environment = { 'BAD-KEY': 'x' };
    write(path.join(folder, 'probes', 'P-002.probe.json'), probe);
  });
  const refused = test.cli(unsendable.folder, 'check', [], unsendable.env);
  assert.equal(refused.status, 10, refused.output);
  assert.match(refused.stdout, /^probes\/P-002\.probe\.json: \[preflight-plan\] .*leg "manifest-lenient" cannot be sent: .*BAD-KEY/m);

  // The development partition holds the clean control alone, and its contract plans two sensitivity legs under one ID.
  const cleanOnly = test.project('clean-only-plan', ({ folder }) => {
    const manifest = path.join(folder, 'evaluation.json');
    write(manifest, { ...read(manifest), heldOutProbes: ['P-002'] });
    const contract = read(path.join(folder, 'contract.json'));
    contract.permittedInterfaces[0].operations[0].sensitivityWitness.legs[1].legId = 'witness-alpha';
    write(path.join(folder, 'contract.json'), contract);
  });
  const development = test.cli(cleanOnly.folder, 'estimate', ['--partition', 'development'], cleanOnly.env);
  assert.equal(development.status, 10, development.output);
  assert.match(development.stdout, /^contract\.json: \[preflight-plan\] .*refuses the development partition: .*"witness-alpha"/m);
}

async function checkEstimateMatchesLaunches() {
  const project = test.project('estimate-matches', () => {}, { marker: true });
  const { partitions } = estimateOf(project);
  assert.equal(partitions.length, 1);
  const [estimate] = partitions;
  assert.equal(estimate.partition, 'both');
  assert.equal(estimate.planSteps, 1);
  assert.equal(estimate.trials, 1);
  assert.deepEqual(estimate.probes, { controlledMutation: 1, historical: 0, cleanControls: 1, gameability: 0 });
  // Clean, mutated and one restored re-pass at the minimum; reExecutionCap more re-passes and the one clean-arm retry the default
  // tolerance allows at the maximum.
  assert.equal(estimate.preflight.cleanArmRetries, 1);
  assert.deepEqual(estimate.preflight.qualification, {
    minimum: 3,
    maximum: 3 + estimate.reExecutionCap + 1,
    reusable: 3 + estimate.reExecutionCap,
    byProbe: { 'P-002': 3 + estimate.reExecutionCap },
  });
  assert.ok(estimate.preflight.legs > 0);
  assert.equal(estimate.preflight.minimum, 3 + estimate.preflight.legs);
  assert.equal(estimate.run.trials.arms, 2);
  assert.equal(estimate.run.minimum, estimate.preflight.minimum + 1 + 2);

  const preflight = test.cli(project.folder, 'preflight', [], project.env);
  assert.equal(preflight.status, 0, preflight.output);
  assert.equal(launches(project), estimate.preflight.minimum, 'preflight launched the target another number of times than estimated');
  const before = launches(project);
  const ran = test.cli(project.folder, 'run', ['--no-reuse'], project.env);
  assert.equal(ran.status, 0, ran.output);
  assert.equal(launches(project) - before, estimate.run.minimum, 'run launched the target another number of times than estimated');
  assert.equal(read(path.join(test.latest(project.folder), 'run.json')).targetInvocations, estimate.run.minimum);
  // With reuse, the run takes P-002's qualification from the earlier run under the same inputs: its three arms make no call.
  const reusedFrom = launches(project);
  const again = test.cli(project.folder, 'run', [], project.env);
  assert.equal(again.status, 0, again.output);
  assert.equal(launches(project) - reusedFrom, estimate.run.minimum - 3, 'a reusing run launched the qualification arms again');
  assert.deepEqual(
    read(path.join(test.latest(project.folder), 'run.json')).reused.map((entry) => entry.probeId),
    ['P-002'],
  );

  // A historical probe counts its fail-before and pass-after arms, and no re-pass.
  const engine = await loadEngine();
  const evaluation = read(path.join(project.folder, 'evaluation.json'));
  const historical = read(path.join(project.folder, 'probes', 'P-002.probe.json'));
  historical.probeId = 'P-004';
  historical.defects[0].manifestationWitness.legId = 'manifest-historical';
  historical.defects[0].manifestationWitness.relation.operands[0].pointer = '/interactions/manifest-historical/stdout';
  historical.defects[0].source = 'natural';
  historical.qualification = { route: 'historical', fixCommit: '0123456789abcdef0123456789abcdef01234567' };
  write(path.join(project.folder, 'probes', 'P-004.probe.json'), historical);
  const [view] = planningViews({ folder: project.folder, evaluation, partition: undefined });
  const withHistorical = await estimateView({
    engine,
    folder: project.folder,
    evaluation,
    contract: view.view.contract,
    selectedProbeIds: null,
  });
  assert.deepEqual(withHistorical.probes, { controlledMutation: 1, historical: 1, cleanControls: 1, gameability: 0 });
  assert.ok(!withHistorical.notes.some((note) => note.includes('preflight planning refuses')), withHistorical.notes.join('; '));
  assert.deepEqual(withHistorical.preflight.qualification, {
    minimum: 3 + 2,
    maximum: 3 + estimate.reExecutionCap + 1 + 2,
    reusable: 3 + estimate.reExecutionCap,
    byProbe: { 'P-002': 3 + estimate.reExecutionCap },
  });
  assert.equal(withHistorical.preflight.legs, estimate.preflight.legs + 1);
  assert.equal(withHistorical.run.trials.arms, 3);

  // A deployment-backed historical probe also asks each deployment for its release, one invocation per report: both sides
  // before its arms, and the pre-fix release after the legs and after the trials, once per distinct report of its probes.
  const reports = { grader: { operationId: 'report-release', pointer: '/release' } };
  historical.qualification = {
    route: 'historical',
    deployments: {
      preFix: { release: 'grader-1.4.2', origins: { grader: 'http://127.0.0.1:1' }, reports },
      fix: { release: 'grader-1.4.3', origins: { grader: 'http://127.0.0.1:2' }, reports },
    },
  };
  write(path.join(project.folder, 'probes', 'P-004.probe.json'), historical);
  const deployed = await estimateView({ engine, folder: project.folder, evaluation, contract: view.view.contract, selectedProbeIds: null });
  assert.equal(deployed.preflight.releaseReports, 2 + 1);
  assert.equal(deployed.run.releaseReportsAfterTrials, 1);
  assert.equal(deployed.preflight.minimum, withHistorical.preflight.minimum + 3);
  assert.equal(deployed.run.minimum, withHistorical.run.minimum + 4);
  // A records run imports its trials, so it keeps the reports before the arms and after the legs and asks none after trials.
  const records = { ...evaluation, evaluator: { kind: 'records' } };
  const imported = await estimateView({
    engine,
    folder: project.folder,
    evaluation: records,
    contract: view.view.contract,
    selectedProbeIds: null,
  });
  assert.equal(imported.preflight.releaseReports, 2 + 1);
  assert.equal(imported.run.releaseReportsAfterTrials, 0);
  assert.deepEqual(imported.run.trials, { arms: 0, minimum: 0, maximum: 0 });
  assert.equal(imported.run.minimum, deployed.preflight.minimum + 1);
  fs.rmSync(path.join(project.folder, 'probes', 'P-004.probe.json'));

  // A sealed-brief agent: evaluatorQualification.attempts trials on the clean arm and the mutated arm, and up to
  // budgets.maxToolCalls bridge calls in each trial and attempt, which only the maximum counts.
  const agent = { ...evaluation, evaluator: { kind: 'sealed-brief-agent' }, evaluatorQualification: { attempts: 2, minimumAgreement: 1 } };
  const budgeted = { ...view.view.contract, budgets: { ...view.view.contract.budgets, maxToolCalls: 4 } };
  const sealed = await estimateView({ engine, folder: project.folder, evaluation: agent, contract: budgeted, selectedProbeIds: null });
  assert.deepEqual(sealed.run.evaluatorQualification, { attempts: 4, minimum: 4, maximum: 4 * (1 + 4) });
  assert.deepEqual(sealed.run.trials, { arms: 2, minimum: 2, maximum: 2 * (1 + 4) });
  assert.equal(sealed.run.minimum, estimate.run.minimum + 4);
  assert.equal(sealed.run.maximum, estimate.run.maximum + 4 * 5 + 2 * 4);
}

function checkMaxCalls() {
  const project = test.project('max-calls', () => {}, { marker: true });
  const [estimate] = estimateOf(project).partitions;
  for (const [command, figures] of [
    ['preflight', estimate.preflight],
    ['run', estimate.run],
  ]) {
    const refused = test.cli(project.folder, command, ['--max-calls', String(figures.maximum - 1)], project.env);
    assert.equal(refused.status, 64, `${command}: ${refused.output}`);
    assert.match(
      refused.stdout,
      new RegExp(`up to ${figures.maximum} target invocations \\(at least ${figures.minimum}\\), over --max-calls`),
    );
    assert.equal(launches(project), 0, `${command} launched the target past its budget`);
    assert.deepEqual(runDirectories(project.folder), [], `${command} wrote a run directory past its budget`);
  }
  const malformed = test.cli(project.folder, 'preflight', ['--max-calls', 'ten'], project.env);
  assert.equal(malformed.status, 64, malformed.output);
  assert.match(malformed.stderr, /--max-calls ten is not a whole number of calls/);
  const allowed = test.cli(project.folder, 'preflight', ['--max-calls', String(estimate.preflight.maximum)], project.env);
  assert.equal(allowed.status, 0, allowed.output);
  assert.match(allowed.stderr, /call budget: this preflight makes \d+ to \d+ target invocations, within --max-calls/);
}

function checkProbeSelection() {
  const project = test.project('probe-selection', ({ folder }) => addSeededProbe(folder, 'P-003', 'manifest-lenient-3'), {
    marker: true,
  });
  for (const [name, pattern] of [
    ['P-404', /P-404 is no committed probe/],
    ['P-001', /P-001 is a clean-control, and --probe names seeded probes/],
  ]) {
    const refused = test.cli(project.folder, 'preflight', ['--probe', name], project.env);
    assert.equal(refused.status, 64, refused.output);
    assert.match(refused.stdout, pattern);
  }
  const before = launches(project);
  const selected = test.cli(project.folder, 'preflight', ['--probe', 'P-003'], project.env);
  assert.equal(selected.status, 0, selected.output);
  const run = test.latest(project.folder);
  assert.deepEqual(read(path.join(run, 'run.json')).probeSelection, ['P-003']);
  assert.deepEqual(fs.readdirSync(path.join(run, 'qualification')), ['P-003']);
  assert.deepEqual(
    read(path.join(run, 'probes.json')).map((probe) => probe.probeId),
    ['P-003'],
  );
  const legs = fs.readdirSync(path.join(run, 'observations'));
  assert.ok(legs.some((leg) => leg.endsWith('-manifest-lenient-3.json')));
  assert.ok(!legs.some((leg) => leg.endsWith('-manifest-lenient.json')));
  // Three qualification arms of one step, and the legs planned over the one probe.
  assert.equal(launches(project) - before, 3 + legs.length);

  // Two probes sharing one witness leg refuse the whole suite's plan, and `--probe` plans the one it names alone.
  const shared = test.project('probe-shared-leg', ({ folder }) => addSeededProbe(folder, 'P-003', 'manifest-lenient'), {
    marker: true,
  });
  assert.equal(test.cli(shared.folder, 'check', [], shared.env).status, 10);
  const alone = test.cli(shared.folder, 'preflight', ['--probe', 'P-003'], shared.env);
  assert.equal(alone.status, 0, alone.output);

  // A selection read that fails and then clears never launches the partition's other probes: the preflight only checks.
  const flaky = path.join(__dirname, 'fixtures', 'evaluate', 'flaky-probe-read.cjs');
  const beforeFlaky = launches(project);
  const runsBefore = runDirectories(project.folder).length;
  const unread = test.cli(project.folder, 'preflight', ['--probe', 'P-003'], {
    ...project.env,
    NODE_OPTIONS: `--require ${JSON.stringify(flaky)}`,
  });
  assert.equal(unread.status, 12, unread.output);
  assert.match(unread.stdout, /the probes --probe selects could not be read, so nothing was launched/);
  assert.equal(launches(project), beforeFlaky, 'a preflight whose selection could not be read launched the target');
  assert.equal(runDirectories(project.folder).length, runsBefore, 'a preflight whose selection could not be read wrote a run directory');

  const heldOut = test.project('probe-outside-partition', ({ folder }) => {
    const manifest = path.join(folder, 'evaluation.json');
    write(manifest, { ...read(manifest), heldOutProbes: ['P-002'] });
  });
  const outsidePartition = test.cli(heldOut.folder, 'preflight', ['--partition', 'development', '--probe', 'P-002'], heldOut.env);
  assert.equal(outsidePartition.status, 64, outsidePartition.output);
  assert.match(outsidePartition.stdout, /P-002 is not in the development partition/);
}

async function main() {
  try {
    checkDuplicateLeg();
    checkPartitionsShareALeg();
    checkUnsendableLegAndCleanOnlyPlan();
    await checkEstimateMatchesLaunches();
    checkMaxCalls();
    checkProbeSelection();
    console.log('tea-evaluate estimate: all checks passed');
  } finally {
    test.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
