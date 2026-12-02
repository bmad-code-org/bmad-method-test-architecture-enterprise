/**
 * The steps a seeded probe's qualification arms and its mutated arm's scored trials run.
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
 * A mutated arm's scored trials (`run.js`) run the same scope, over every probe the mutation seeds (`trialScope`), when the
 * deterministic evaluator judges them and the contract declares no rubric. Each such probe is then scored with
 * `eval-quality score --oracle-scope probe`: the engine scores it against its own behaviors' oracles and records every other
 * oracle as out of scope, so the steps the arm did not run resolve no `unreached`, which would hold its verdict at CONCERNS and
 * its strength not comparable. `trial-sets.json` records the scope on each such set, and `score` and the replay hand it to the
 * engine from there. The clean arm keeps the whole plan: its trials serve every clean control at once. A command evaluator or a
 * sealed-brief agent reads the sealed brief, which directs it at the whole plan, and a rubric judge reads the whole plan's
 * evidence, so their trials keep the whole plan too.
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
 * The contract a set of behaviors' arms run: the plan narrowed to the steps their oracles read and the steps they wait for, or
 * the contract unchanged when narrowing is not sound.
 *
 * @param {object} contract
 * @param {string[]} behaviorIds
 * @returns {{ contract: object, steps: string[], scoped: boolean }}
 */
function scopeOfBehaviors(contract, behaviorIds) {
  const plan = Array.isArray(contract?.interactionPlan) ? contract.interactionPlan : [];
  const whole = { contract, steps: plan.map((step) => step.stepId), scoped: false };
  if (plan.length < 2) return whole;
  if (plan.some((step) => operationOf(contract, step)?.stateChangeMarker !== false)) return whole;
  const oracleIds = new Set(oraclesOfBehaviors(contract, behaviorIds));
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

/**
 * The contract one probe's qualification arms run: its plan narrowed to the steps the probe's oracles read and the steps they
 * wait for, or the contract unchanged when narrowing is not sound.
 *
 * @param {object} contract
 * @param {object} probe a committed seeded probe
 * @returns {{ contract: object, steps: string[], scoped: boolean }}
 */
function qualificationScope(contract, probe) {
  return scopeOfBehaviors(contract, probeBehaviors(probe));
}

/**
 * The contract a mutated arm's scored trials run: the scope of every probe the mutation seeds, when the deterministic evaluator
 * judges the trials and the contract declares no rubric, or the contract unchanged. A scoped arm's probes are scored with the
 * engine's probe oracle scope.
 *
 * @param {{ contract: object, probes: object[], evaluatorKind?: string }} options
 * @returns {{ contract: object, steps: string[], scoped: boolean }}
 */
function trialScope({ contract, probes, evaluatorKind = 'deterministic' }) {
  const plan = Array.isArray(contract?.interactionPlan) ? contract.interactionPlan : [];
  const whole = { contract, steps: plan.map((step) => step.stepId), scoped: false };
  if (evaluatorKind !== 'deterministic') return whole;
  if (Array.isArray(contract?.rubrics) && contract.rubrics.length > 0) return whole;
  if (!Array.isArray(probes) || probes.length === 0) return whole;
  return scopeOfBehaviors(contract, [...new Set(probes.flatMap((probe) => probeBehaviors(probe)))]);
}

module.exports = { probeBehaviors, qualificationScope, trialScope };
