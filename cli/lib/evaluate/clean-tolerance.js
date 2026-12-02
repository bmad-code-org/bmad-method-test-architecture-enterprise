/**
 * The clean-arm tolerance of one preflight or run (`evaluation.json` `cleanArmTolerance`): how many intermittent clean-arm
 * qualification failures it absorbs.
 *
 * A seeded probe's clean arm (`mutation.js` step 1) or the clean controls' qualification arm (`run.js`) that does not pass is
 * run once more while the run has tolerance left; each retried arm that passes spends one failure, the clean controls' arm once
 * however many controls it judged. When the second run passes, the failure was intermittent: it is absorbed,
 * recorded in `run.json` `cleanArmTolerance.absorbed` with both arms' evidence under `qualification/`, and the probe qualifies on
 * the passing arm. When it fails again the failure repeats, and the command stops with exit 11 as it always has. With no
 * declaration a run absorbs one failure; `maxFailures: 0` turns the retry off. The declared `reason` is the adopter's and is
 * recorded beside the count.
 *
 * The tolerance is TeA's qualification gate alone. eval-quality scores every clean-control trial of a run as it always does, so
 * no verdict is changed by it (AD-6), and a restored arm's re-passes keep their own `reExecutionCap`.
 */

'use strict';

/** How many intermittent clean-arm failures a run absorbs when `evaluation.json` declares no tolerance. */
const DEFAULT_MAX_FAILURES = 1;

/**
 * The tolerance a run holds, from `evaluation.json`.
 *
 * @param {object} evaluation
 * @returns {{ maxFailures: number, available: () => boolean, absorb: (entry: object) => void, record: () => object }}
 */
function cleanArmTolerance(evaluation) {
  const declared = evaluation?.cleanArmTolerance;
  const maxFailures = Number.isInteger(declared?.maxFailures) ? declared.maxFailures : DEFAULT_MAX_FAILURES;
  const reason = typeof declared?.reason === 'string' ? declared.reason : null;
  const absorbed = [];
  return {
    maxFailures,
    available: () => absorbed.length < maxFailures,
    absorb: (entry) => absorbed.push(entry),
    absorbed,
    record: () => ({ declared: declared !== undefined, maxFailures, reason, absorbed: [...absorbed] }),
  };
}

/** The most arms a run's tolerance can add: one more clean arm per failure it may absorb. */
function toleranceArms(evaluation) {
  const declared = evaluation?.cleanArmTolerance;
  return Number.isInteger(declared?.maxFailures) ? declared.maxFailures : DEFAULT_MAX_FAILURES;
}

module.exports = { DEFAULT_MAX_FAILURES, cleanArmTolerance, toleranceArms };
