/**
 * Triage on a stop: every `preflight`, `run`, `score`, `ci` and `auto` that ends on an exit other than 0 prints, for each failure
 * it holds, the failure's likely class, the evidence it rests on and the cheapest next command.
 *
 *   - `infrastructure`: the target could not run or answer (an infrastructure exit, the unparsable state of a reply no schema
 *     accepted, a restored workspace that did not pass again, a workspace or engine stage that could not run). Nothing about the
 *     target's behavior is known. Rerun: the qualifications already made are reused (`reuse.js`), so only the failed probe calls.
 *   - `instrument`: the evaluation measured something other than the target (a mutation whose arm held, a seeded fault eval-quality
 *     did not see fire, an authoring defect, a probe the score could not decide). Repair the case, oracle or mutation and prove the
 *     probe alone with `preflight --probe`.
 *   - `possible-target`: a clean arm or clean control the target failed, or a clean-control trial eval-quality scored a false
 *     positive. Read the evidence before deciding: a wrong oracle or case is the instrument's, and a target that is wrong is a
 *     target finding (`run --before-state` measures it).
 *
 * The class is a routing aid read from the stop's own record (`PreflightOutcome.failures`, the score's per-probe exits and
 * evidence states, the engine's own message); it is never a verdict, which stays eval-quality's (AD-6).
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { committedProbes } = require('./partition');

/** The quoted form of an argument in a printed command: bare when it is plain. */
function shellWord(value) {
  return /^[A-Za-z0-9_./:=@-]+$/.test(value) ? value : `'${String(value).replaceAll("'", String.raw`'\''`)}'`;
}

function commandOf(evaluation, sub, args = []) {
  return ['tea-evaluate', sub, '--evaluation', evaluation, ...args].map(shellWord).join(' ');
}

/** The run record of the outcome's run directory, or null. */
function runRecord(outcome) {
  try {
    return JSON.parse(fs.readFileSync(path.join(outcome.runDirectory, 'run.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** The probe a defect ID belongs to, among the committed probes. */
function probeOfDefect(folder, defectId) {
  try {
    return committedProbes(folder).find(({ probe }) => (probe.defects ?? []).some((defect) => defect.defectId === defectId))?.probe.probeId;
  } catch {
    return;
  }
}

/** The `--partition` arguments a next command repeats: the stopped run's own partition, when it named one. */
function partitionArgs(record, partition) {
  const named = partition ?? (record?.partition === 'development' || record?.partition === 'held-out' ? record.partition : undefined);
  return named === undefined ? [] : ['--partition', named];
}

/** One triage line. */
function line(kind, subject, evidence, next) {
  return `triage: ${kind}: ${subject}: ${evidence}; next: ${next}`;
}

/** The lines for one recorded failure of a preflight or run (`preflight.js` `qualificationFailure`, `run.js` clean controls). */
function failureLines({ failure, evaluation, partition }) {
  const probe = (id) => commandOf(evaluation, 'preflight', [...partition, '--probe', id]);
  const evidence = failure.evidence?.length > 0 ? `evidence ${failure.evidence.join(', ')}` : 'no evidence file was written';
  const oracles = failure.oracles?.length > 0 ? `${failure.oracles.join(', ')}; ` : '';
  switch (failure.kind) {
    case 'clean-arm': {
      return [
        line(
          'possible-target',
          `${failure.probeId} clean arm`,
          `${oracles}the unmutated target failed ${failure.behaviorId}'s oracles${failure.repeated ? ' twice, so the failure repeats' : ''} (${evidence}); if the oracle or the case is wrong it is the instrument's, if the target is wrong record a target finding`,
          `read the evidence, repair or record, then ${probe(failure.probeId)}`,
        ),
      ];
    }
    case 'mutated-arm': {
      return [
        line(
          'instrument',
          `${failure.probeId} mutated arm held`,
          `${oracles}${failure.mutationId} did not change the answer (${evidence}): another loaded file may still state the rule it removes, or the case text gives the answer (tea-evaluate check prints answer-leak warnings)`,
          `repair the mutation or the case, then ${probe(failure.probeId)}`,
        ),
      ];
    }
    case 'arm-fault': {
      const unparsable = failure.state === 'unparsable';
      return [
        line(
          'infrastructure',
          `${failure.probeId} ${failure.phase ?? 'arm'}`,
          unparsable
            ? `the reply was unparsable twice: no reply met the registry entry's outputSchema, which records no behavior (${evidence})`
            : `the target could not run (${evidence})`,
          `rerun; probes already qualified are reused: ${probe(failure.probeId)}`,
        ),
      ];
    }
    case 'rollback': {
      return [
        line(
          'infrastructure',
          `${failure.probeId} rollback`,
          `the restored workspace did not reproduce its baseline (${evidence}), so the harness is unfit, not the contract`,
          `rerun ${probe(failure.probeId)}; when it repeats, make the target deterministic for one input or raise reExecutionCap`,
        ),
      ];
    }
    case 'workspace': {
      return [
        line(
          'infrastructure',
          `${failure.probeId} workspace`,
          `${failure.message ?? 'the qualification workspace failed'} (${evidence}); no arm's verdict is in question`,
          `repair what the message names, then ${probe(failure.probeId)}`,
        ),
      ];
    }
    case 'authoring': {
      return [
        line('instrument', failure.probeId, `an authoring defect stopped its qualification (${evidence})`, commandOf(evaluation, 'check')),
      ];
    }
    case 'clean-control': {
      return [
        line(
          'possible-target',
          `${failure.probeId} clean control`,
          `${oracles}the unmutated target failed ${failure.behaviorId}'s oracles${failure.repeated ? ' on two arms' : ''} (${evidence}); a wrong oracle or case is the instrument's, a wrong target is a target finding`,
          `read the evidence; record a target finding and run ${commandOf(evaluation, 'run', [...partition, '--before-state'])}, or repair and rerun`,
        ),
      ];
    }
    default: {
      return [];
    }
  }
}

/** Lines read from an engine stage's own message: a seeded fault that did not fire, an unwitnessed claim, an oracle that could not decide. */
function engineLines({ folder, message, evaluation, partition }) {
  const lines = [];
  const defects = [...new Set(String(message).match(/\bD-\d{3,}\b/g) ?? [])];
  for (const defectId of defects) {
    const probeId = probeOfDefect(folder, defectId);
    lines.push(
      line(
        'instrument',
        probeId === undefined ? defectId : `${probeId} (${defectId})`,
        `eval-quality reports its seeded fault did not behave as its witness says (${String(message).split('\n')[0].slice(0, 300)}); the mutation may lose to another loaded file or the case may hint the answer`,
        probeId === undefined
          ? commandOf(evaluation, 'check')
          : `repair the mutation or witness, then ${commandOf(evaluation, 'preflight', [...partition, '--probe', probeId])}`,
      ),
    );
  }
  return lines;
}

/** Lines for a score: each probe whose own exit is not 0, classed from its evidence artifact's states. */
function scoreLines({ folder, outcome, evaluation, partition }) {
  const lines = [];
  for (const entry of outcome.scores ?? []) {
    if (entry.exitCode === 0) continue;
    let states = [];
    try {
      const artifact = JSON.parse(fs.readFileSync(path.join(folder, entry.evidence), 'utf8'));
      states = (artifact.outcomes ?? []).map((item) => item.state);
    } catch {
      states = [];
    }
    const probe = commandOf(evaluation, 'preflight', [...partition, '--probe', entry.probeId]);
    if (states.includes('false-positive')) {
      lines.push(
        line(
          'possible-target',
          entry.probeId,
          `eval-quality scored a clean-control trial false-positive (exit ${entry.exitCode}, ${entry.evidence})`,
          "read the trial records; a wrong oracle is the instrument's, a wrong target is a target finding",
        ),
      );
    } else if (states.includes('missed')) {
      lines.push(
        line(
          'instrument',
          entry.probeId,
          `eval-quality scored the seeded defect missed in trials (exit ${entry.exitCode}, ${entry.evidence}): the mutation does not manifest every time`,
          `make the mutated rule the only source, then ${probe}`,
        ),
      );
    } else if (entry.exitCode === 3 || entry.evidence === null || entry.evidence === undefined) {
      lines.push(
        line(
          'instrument',
          entry.probeId,
          `eval-quality could not decide this probe (exit ${entry.exitCode ?? 'none'}, no evidence artifact): an oracle resolved infrastructure-error or a detection was unwitnessed; read runs/<run>/scores/<id>/${entry.probeId}/score.json`,
          `repair the oracle or witness, then ${probe}; or accept the rest with tea-evaluate compare --accept --allow-gaps`,
        ),
      );
    } else if (entry.exitCode === 12) {
      lines.push(line('infrastructure', entry.probeId, 'the score call could not run', commandOf(evaluation, 'score')));
    }
  }
  return lines;
}

/**
 * The triage lines for one command's outcome; none for an outcome that passed.
 *
 * @param {object} options
 * @param {string} options.command `preflight`, `run`, `score`, `ci` or `auto`
 * @param {object} options.outcome the command's outcome
 * @param {string} options.folder the resolved evaluation folder
 * @param {string} options.evaluation the `--evaluation` value as the caller gave it, for the next commands
 * @param {string} [options.partition]
 * @param {number|string} [options.budget] `auto`'s --budget, which its rerun command carries
 * @returns {string[]}
 */
function triageLines({ command, outcome, folder, evaluation, partition, budget }) {
  if (outcome === null || outcome === undefined || outcome.exitCode === 0 || outcome.exitCode === 64) return [];
  const record = outcome.runDirectory ? runRecord(outcome) : null;
  const scope = partitionArgs(record, partition);
  const lines = [];
  for (const failure of outcome.failures ?? []) lines.push(...failureLines({ failure, evaluation, partition: scope }));
  // `auto` stopped at its score rung carries the score's entries, read the same way.
  if (command === 'score' || command === 'auto') lines.push(...scoreLines({ folder, outcome, evaluation, partition: scope }));
  if (lines.length === 0 && outcome.stage === 'engine')
    lines.push(...engineLines({ folder, message: outcome.message, evaluation, partition: scope }));
  if (lines.length === 0 && [2, 3].includes(outcome.exitCode) && outcome.stage === 'verdict') {
    lines.push(...engineLines({ folder, message: outcome.message, evaluation, partition: scope }));
  }
  if (lines.length > 0) return lines;
  const summary = String(outcome.message ?? '').split('\n')[0];
  const where = outcome.runDirectory ? ` (${path.relative(folder, outcome.runDirectory).split(path.sep).join('/')})` : '';
  // `auto` needs its --budget again to run at all.
  const again = commandOf(evaluation, command, command === 'auto' && budget !== undefined ? [...scope, '--budget', String(budget)] : scope);
  switch (outcome.exitCode) {
    case 10: {
      return [line('instrument', 'authoring', `${summary}${where}`, commandOf(evaluation, 'check'))];
    }
    case 12:
    case 4:
    case 5: {
      const unparsable = /unparsable/.test(String(outcome.message));
      return [
        line(
          'infrastructure',
          outcome.stage ?? command,
          `${unparsable ? 'a reply was unparsable twice, which records no behavior; ' : ''}${summary}${where}`,
          `rerun; probes already qualified are reused: ${again}`,
        ),
      ];
    }
    case 11: {
      return [line('possible-target', outcome.stage ?? command, `${summary}${where}`, `read the evidence named above, then ${again}`)];
    }
    case 13: {
      return [
        line(
          'instrument',
          'evidence drift',
          `the replay of the baseline differs from the baseline${where}`,
          'refresh the baseline with tea-evaluate run, score and compare --accept in a reviewed pull request',
        ),
      ];
    }
    default: {
      return [line('instrument', outcome.stage ?? command, `${summary}${where}`, again)];
    }
  }
}

/** The triage of a `ci` tier: one line per blocking check, classed by its exit, with the check's own command to rerun. */
function ciTriageLines({ outcome, evaluation }) {
  if (outcome === null || outcome === undefined || outcome.exitCode === 0) return [];
  const lines = [];
  for (const row of outcome.checks ?? []) {
    if (row.action !== 'block') continue;
    const first = String(row.stdout ?? '')
      .split('\n')
      .find((entry) => entry.trim() !== '');
    const kind = [12, 4, 5].includes(row.exit) ? 'infrastructure' : row.exit === 11 || row.exit === 2 ? 'possible-target' : 'instrument';
    const next =
      row.exit === 64 && row.id !== 'check'
        ? `accept a baseline with tea-evaluate compare --accept, or declare "baselineState": "pending" in ci/evaluation-ci-plan.json while none exists`
        : row.kind === 'gate'
          ? 'run the gate command the plan names'
          : commandOf(evaluation, 'ci', ['--tier', row.tier]);
    const output = (row.files ?? []).find((file) => file.endsWith('/stdout'));
    lines.push(
      line(kind, `ci check ${row.id}`, `exit ${row.exit}${first === undefined ? '' : `; its output is in runs/<ci run>/${output}`}`, next),
    );
  }
  return lines;
}

module.exports = { ciTriageLines, triageLines };
