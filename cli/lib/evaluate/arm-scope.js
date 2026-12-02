/**
 * The steps a seeded probe's qualification arms run.
 *
 * A qualification arm (`mutation.js`: clean, mutated and each restored re-pass) is judged by the oracles of the probe's own
 * behaviors and nothing else (`oraclesOfBehaviors`). When every operation the interaction plan calls declares
 * `stateChangeMarker: false`, no step can change what another step sees except through its `after` clause or a captured
 * binding, so the arm runs only the steps those oracles read and the steps they wait for (`arm.js` `dependenciesOf`). With one
 * behavior per step this is one call per arm, whatever the plan's size, and a change to another behavior's step leaves the
 * probe's qualification inputs untouched (`reuse.js`). A plan with any operation that changes state, or with no `false` marker,
 * an oracle that reads no step of the plan or reads an interaction's `sequence`, or a scope that is the whole plan, runs the
 * whole plan as before.
 *
 * Scored trials always run the whole plan: their records are what eval-quality scores, and the clean arm's trials serve every
 * clean control at once. eval-quality scores each probe on every oracle of the contract, and an oracle whose steps a record
 * holds no observation for resolves `unreached`, an evidence condition that turns the probe's verdict to CONCERNS and its
 * strength to not comparable (a floor then reads `does-not-meet`). A mutated arm narrowed this way would save calls at the
 * cost of every seeded probe's verdict.
 */

'use strict';

const { dependenciesOf } = require('./arm');
const { oraclesOfBehaviors } = require('./evaluator');
const { stepsReadBy } = require('./partition');

/** Every operation a plan step calls, by interface and operation. */
function operationOf(contract, step) {
  for (const iface of Array.isArray(contract?.permittedInterfaces) ? contract.permittedInterfaces : []) {
    if (iface?.logicalId !== step.interfaceId) continue;
    const found = (Array.isArray(iface.operations) ? iface.operations : []).find(
      (operation) => operation?.operationId === step.operationId,
    );
    if (found !== undefined) return found;
  }
  return;
}

/** Whether any pointer under `value` reads an interaction's `sequence`. */
function readsSequence(value) {
  if (Array.isArray(value)) return value.some((entry) => readsSequence(entry));
  if (value === null || typeof value !== 'object') return false;
  if (typeof value.pointer === 'string' && /^\/interactions\/[^/]+\/sequence(?:\/|$)/.test(value.pointer)) return true;
  return Object.values(value).some((entry) => readsSequence(entry));
}

/** The behaviors a seeded probe's qualification judges: its own and each defect's. */
function probeBehaviors(probe) {
  return [probe.behaviorId, ...(Array.isArray(probe.defects) ? probe.defects.map((defect) => defect.behaviorId) : [])];
}

/**
 * The contract one probe's qualification arms run: its plan narrowed to the steps the probe's oracles read and the steps they
 * wait for, or the contract unchanged when narrowing is not sound.
 *
 * @param {object} contract
 * @param {object} probe a committed seeded probe
 * @returns {{ contract: object, steps: string[], scoped: boolean }}
 */
function qualificationScope(contract, probe) {
  const plan = Array.isArray(contract?.interactionPlan) ? contract.interactionPlan : [];
  const whole = { contract, steps: plan.map((step) => step.stepId), scoped: false };
  if (plan.length < 2) return whole;
  if (plan.some((step) => operationOf(contract, step)?.stateChangeMarker !== false)) return whole;
  const oracleIds = new Set(oraclesOfBehaviors(contract, probeBehaviors(probe)));
  const oracles = (Array.isArray(contract.oracles) ? contract.oracles : []).filter((oracle) => oracleIds.has(oracle.id));
  if (oracles.length === 0) return whole;
  // An observation's `sequence` counts the steps the arm ran before it (`arm.js`), so an oracle that reads one judges the whole
  // plan's order and the arm runs whole.
  if (readsSequence(oracles)) return whole;
  const declared = new Set(plan.map((step) => step.stepId));
  const read = stepsReadBy(oracles);
  if (read.length === 0 || read.some((stepId) => !declared.has(stepId))) return whole;
  const byId = new Map(plan.map((step) => [step.stepId, step]));
  const needed = new Set();
  const visit = (stepId) => {
    if (needed.has(stepId)) return;
    needed.add(stepId);
    for (const dependency of dependenciesOf(byId.get(stepId), declared)) visit(dependency);
  };
  for (const stepId of read) visit(stepId);
  if (needed.size === plan.length) return whole;
  return {
    contract: { ...contract, interactionPlan: plan.filter((step) => needed.has(step.stepId)) },
    steps: plan.filter((step) => needed.has(step.stepId)).map((step) => step.stepId),
    scoped: true,
  };
}

module.exports = { probeBehaviors, qualificationScope };
