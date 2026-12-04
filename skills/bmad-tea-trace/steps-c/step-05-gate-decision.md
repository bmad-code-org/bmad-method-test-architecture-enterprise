---
name: 'step-05-gate-decision'
description: 'Phase 2: Apply gate decision logic and generate outputs'
outputFile: '{test_artifacts}/trace/traceability-matrix-{run_key}.md'
---

# Step 5: Phase 2 - Gate Decision

## STEP GOAL

**Phase 2:** Read coverage matrix from Phase 1, apply deterministic gate decision logic when gate-eligible, and generate the traceability report plus machine-readable outputs.

---

## MANDATORY EXECUTION RULES

- 📖 Read the entire step file before acting
- ✅ Speak in `{communication_language}`
- ✅ Read coverage matrix from Phase 1 temp file
- ✅ Resolve collection status and gate eligibility before applying gate decision logic
- ✅ Read, validate, and report the waiver register when one exists
- ❌ Do NOT regenerate coverage matrix (use Phase 1 output)
- ❌ Do NOT let any waiver change the derived gate decision

---

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Record outputs before proceeding
- 📖 This is the FINAL step

## CONTEXT BOUNDARIES:

- Available context: Coverage matrix from Phase 1 temp file
- Focus: gate decision logic only
- Dependencies: Phase 1 complete (coverage matrix exists)

---

## MANDATORY SEQUENCE

### 1. Read Phase 1 Coverage Matrix

Read `{outputFile}` frontmatter for `tempCoverageMatrixPath`. Halt when missing, because the timestamp in the temp file name cannot be reconstructed reliably in a different execution context:

```javascript
const progressDoc = fs.readFileSync('{outputFile}', 'utf8');
const frontmatterMatch = progressDoc.match(/^---\n([\s\S]*?)\n---/);
const frontmatter = frontmatterMatch ? yaml.parse(frontmatterMatch[1]) : {};

const matrixPath = frontmatter.tempCoverageMatrixPath;
if (!matrixPath) {
  throw new Error(
    '❌ tempCoverageMatrixPath not found in progress frontmatter. ' +
      'Step 4 must record the resolved temp file path before Step 5 can proceed.',
  );
}
const coverageMatrix = JSON.parse(fs.readFileSync(matrixPath, 'utf8'));

console.log('✅ Phase 1 coverage matrix loaded');
```

**Verify Phase 1 complete:**

```javascript
if (coverageMatrix.phase !== 'PHASE_1_COMPLETE') {
  throw new Error('Phase 1 not complete - cannot proceed to gate decision');
}
```

---

### 2. Apply Gate Decision Logic

Use the resolved `gate_policy` as `gatePolicy` throughout this step. Record it in both gate-eligible JSON artifacts.

**Decision Tree:**

```javascript
const stats = coverageMatrix.coverage_statistics;
if (
  !stats ||
  typeof stats !== 'object' ||
  !stats.priority_breakdown ||
  !stats.priority_breakdown.P0 ||
  !stats.priority_breakdown.P1 ||
  !stats.priority_breakdown.P2 ||
  !stats.priority_breakdown.P3
) {
  throw new Error(
    'Phase 1 coverage_statistics.priority_breakdown is missing or incomplete. ' +
      'Step 4 must emit P0-P3 totals and coverage percentages before Step 5 can proceed.',
  );
}
const priorityBreakdown = stats.priority_breakdown;
// Check Phase 1 counts again before they become the published summary and gate inputs.
// Repair the Phase 1 matrix from its requirement rows and rerun this check on mismatch.
const requirementRows = coverageMatrix.requirements || [];
const fullRequirementRows = requirementRows.filter((row) => row.coverage === 'FULL');
const priorityNames = ['P0', 'P1', 'P2', 'P3'];
if (
  stats.total_requirements !== requirementRows.length ||
  stats.fully_covered !== fullRequirementRows.length ||
  priorityNames.reduce((sum, priority) => sum + priorityBreakdown[priority].covered, 0) !== fullRequirementRows.length ||
  priorityNames.some(
    (priority) => priorityBreakdown[priority].covered !== fullRequirementRows.filter((row) => row.priority === priority).length,
  )
) {
  throw new Error('Phase 1 coverage totals disagree with mapped requirement rows; correct the matrix before gate evaluation');
}
const p0Coverage = priorityBreakdown.P0.percentage;
const p1Coverage = priorityBreakdown.P1.percentage;
const hasP1Requirements = (priorityBreakdown.P1.total || 0) > 0;
const effectiveP1Coverage = hasP1Requirements ? p1Coverage : 100;
const overallCoverage = stats.overall_coverage_percentage;
// Displayed percentages round down (Math.floor), so a displayed value reaches a whole-number threshold exactly when the counts do. Apply thresholds to integer counts.
const meetsCoverage = (covered, total, threshold) => total === 0 || covered * 100 >= threshold * total;
const p0Met = meetsCoverage(priorityBreakdown.P0.covered, priorityBreakdown.P0.total, gatePolicy.p0_required);
const p1MinimumMet = meetsCoverage(priorityBreakdown.P1.covered, priorityBreakdown.P1.total, gatePolicy.p1_minimum);
const p1TargetMet = meetsCoverage(priorityBreakdown.P1.covered, priorityBreakdown.P1.total, gatePolicy.p1_target);
const overallMet = meetsCoverage(stats.fully_covered, stats.total_requirements, gatePolicy.overall_minimum);
const criticalGaps = (coverageMatrix.gap_analysis?.critical_gaps || []).length;
const isUnresolved = (value) => typeof value === 'string' && value.startsWith('{') && value.endsWith('}');
const normalizeResolvedToken = (value) => {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim().toLowerCase();
  if (!normalized || normalized === 'auto' || isUnresolved(normalized)) return null;
  return normalized;
};
const oracleResolutionMode = normalizeResolvedToken(coverageMatrix.oracle?.resolution_mode) || 'formal_requirements';
const coverageBasis =
  normalizeResolvedToken(coverageMatrix.coverage_basis) ||
  {
    formal_requirements: 'acceptance_criteria',
    spec_artifact: 'openapi_endpoints',
    external_pointer: 'acceptance_criteria',
    synthetic_source: 'user_journeys',
  }[oracleResolutionMode] ||
  'acceptance_criteria';
const oracleConfidence =
  normalizeResolvedToken(coverageMatrix.oracle?.confidence || coverageMatrix.summary_confidence) ||
  {
    formal_requirements: 'high',
    spec_artifact: 'high',
    external_pointer: 'medium',
    synthetic_source: 'medium',
  }[oracleResolutionMode] ||
  'medium';
const syntheticOracle = coverageMatrix.oracle?.synthetic === true || ['synthetic_requirements', 'user_journeys'].includes(coverageBasis);

// Defaults keep a Phase 1 matrix written before live evidence existed readable: no live block means
// no live-only requirements, which leaves every gate decision below exactly as it was.
const liveEvidenceDefaults = {
  present: false,
  results_file: '',
  freshness: 'not_present',
  recorded_source_sha: '',
  current_source_sha: '',
  producer: '',
  counted: 0,
  stale: 0,
  unverifiable: 0,
  failed: 0,
  contradicted: 0,
  blocked: 0,
  skipped: 0,
  unmatched: 0,
  invalid: 0,
  requirements_live_only: 0,
};
const reportedLiveEvidence =
  coverageMatrix.live_evidence && typeof coverageMatrix.live_evidence === 'object' && !Array.isArray(coverageMatrix.live_evidence)
    ? coverageMatrix.live_evidence
    : {};
const liveEvidence = { ...liveEvidenceDefaults, ...reportedLiveEvidence };
// An absent legacy live block retains the defaults. A fresh claim must carry
// measured counts; missing or malformed evidence cannot establish a passing gate.
if (liveEvidence.freshness === 'fresh' && (!Number.isInteger(reportedLiveEvidence.failed) || reportedLiveEvidence.failed < 0)) {
  throw new Error('Fresh live evidence requires a nonnegative integer failed count');
}
if (
  Object.hasOwn(reportedLiveEvidence, 'fresh_failed') &&
  (!Number.isInteger(reportedLiveEvidence.fresh_failed) || reportedLiveEvidence.fresh_failed < 0)
) {
  throw new Error('Live evidence fresh_failed must be a nonnegative integer');
}

// The live-only count is what stands between live evidence and an unconditional PASS, so it is
// re-derived here from the requirements themselves rather than trusted as a scalar. Phase 1 can be
// resumed, hand-edited, or produced by an older step-04, and every one of those paths would otherwise
// resolve a missing or malformed count to zero, which means "cap off". Deriving and taking the larger
// of the two fails closed: a wrong count can only ever tighten the gate, never loosen it.
const liveCoverageEligible = new Set(['FULL', 'PARTIAL', 'UNIT-ONLY', 'INTEGRATION-ONLY']);
const isActiveTest = (test) => {
  const status = String(test.status || '')
    .trim()
    .toLowerCase();
  if (['skipped', 'pending', 'fixme'].includes(status)) return false;
  return test.skipped !== true && test.pending !== true && test.fixme !== true;
};
// Same rule as Step 4 section 2b. A criterion is live-only when every active test mapped to it is live.
// A gate row is live-only when its status is not NONE and it depends on a live-only criterion: a
// criterion or exception row on its own tests, a requirement row on any contributor whose status is not
// NONE. Contributors carry their criteria's tests, so a resumed Step 5 derives this from the persisted
// Phase 1 rows alone.
const isLiveOnlyTestSet = (tests) => {
  const activeTests = (tests || []).filter(isActiveTest);
  return (
    activeTests.length > 0 &&
    activeTests.every(
      (test) =>
        String(test.level || '')
          .trim()
          .toLowerCase() === 'live',
    )
  );
};
const derivedLiveOnlyRequirements = (coverageMatrix.requirements || []).filter((req) => {
  if (!liveCoverageEligible.has(req.coverage)) return false;
  // A row with `contributors` is a requirement row even when an older or hand-edited matrix lost its `kind`.
  if (req.kind === 'requirement' || Array.isArray(req.contributors)) {
    return (req.contributors || []).some(
      (contributor) => liveCoverageEligible.has(contributor.coverage) && isLiveOnlyTestSet(contributor.tests),
    );
  }
  return isLiveOnlyTestSet(req.tests);
}).length;
const reportedLiveOnly = Number(liveEvidence.requirements_live_only);
const liveOnlyCoveredRequirements = Math.max(
  derivedLiveOnlyRequirements,
  Number.isFinite(reportedLiveOnly) ? Math.max(0, reportedLiveOnly) : 0,
);
liveEvidence.requirements_live_only = liveOnlyCoveredRequirements;
const deriveActiveTestCasesFromRequirements = (requirements) => {
  const uniqueTests = new Map();

  (requirements || []).forEach((req) => {
    (req.tests || []).forEach((test) => {
      const stableId =
        test.id ||
        [test.file, test.title || test.name, test.line]
          .filter((value) => value !== undefined && value !== null && value !== '')
          .join(':') ||
        null;

      if (stableId === null || uniqueTests.has(stableId)) return;

      const explicitStatus = String(test.status || '')
        .trim()
        .toLowerCase();
      const status = ['skipped', 'pending', 'fixme'].includes(explicitStatus)
        ? explicitStatus
        : test.fixme === true
          ? 'fixme'
          : test.pending === true
            ? 'pending'
            : test.skipped === true
              ? 'skipped'
              : 'active';

      uniqueTests.set(stableId, status);
    });
  });

  return [...uniqueTests.values()].filter((status) => status === 'active').length;
};
// A Phase 1 matrix with no `oracle.granularity` comes from a criterion-oracle run.
const oracleGranularity = coverageMatrix.oracle?.granularity === 'requirements' ? 'requirements' : 'criteria';
// Test counts come from criterion rows, each criterion and test counted once. Requirement rows carry no
// tests of their own, so a requirement-granularity run reads `criteria`; a criterion-oracle run's gate
// rows are its criterion rows.
const criterionRows =
  oracleGranularity === 'requirements' && Array.isArray(coverageMatrix.criteria)
    ? coverageMatrix.criteria
    : coverageMatrix.requirements || [];
const summarizedTestInventory = coverageMatrix.test_inventory?.summary || null;
const activeTestCases =
  summarizedTestInventory === null
    ? deriveActiveTestCasesFromRequirements(criterionRows)
    : Math.max(
        0,
        (summarizedTestInventory.cases || 0) -
          (summarizedTestInventory.skipped_cases || 0) -
          (summarizedTestInventory.fixme_cases || 0) -
          (summarizedTestInventory.pending_cases || 0),
      );
let effectiveOracleConfidence = oracleConfidence;
if (effectiveOracleConfidence === 'high' && activeTestCases === 0) {
  effectiveOracleConfidence = 'medium';
}

const normalizeBoolean = (value, defaultValue = true) => {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['false', '0', 'off', 'no'].includes(normalized)) return false;
    if (['true', '1', 'on', 'yes'].includes(normalized)) return true;
  }
  if (value === undefined || value === null) return defaultValue;
  return Boolean(value);
};

const collectionMode = String(!isUnresolved(coverageMatrix.collection_mode) ? coverageMatrix.collection_mode : 'contract_static')
  .trim()
  .toLowerCase();
const rawAllowGate = !isUnresolved(coverageMatrix.allow_gate) ? coverageMatrix.allow_gate : true;
const allowGate = normalizeBoolean(rawAllowGate, true);
const rawCollectionStatus =
  coverageMatrix.collection_status ||
  {
    waived: 'WAIVED',
    restricted: 'RESTRICTED',
    inaccessible: 'INACCESSIBLE',
    deferred_shared: 'DEFERRED_SHARED',
  }[collectionMode] ||
  'COLLECTED';
// Normalize to UPPER_CASE + trimmed so comparisons are whitespace/case-safe.
const collectionStatus = String(rawCollectionStatus).trim().toUpperCase();
const gateEligible = allowGate && collectionStatus === 'COLLECTED';

let gateDecision = 'NOT_EVALUATED'; // default; overwritten when gateEligible
let rationale;

if (!gateEligible) {
  rationale = `Gate decision skipped because allow_gate=${allowGate} and collection_status=${collectionStatus}.`;
} else {
  // Rule 1: P0 must meet its required coverage.
  if (!p0Met) {
    gateDecision = 'FAIL';
    // Critical gaps are every P0 criterion under FULL, which includes PARTIAL, UNIT-ONLY, and
    // INTEGRATION-ONLY, so the count is stated as "below FULL coverage". See checklist.md's Gap Analysis.
    rationale = `P0 coverage is ${p0Coverage}% (required: ${gatePolicy.p0_required}%). ${criticalGaps} critical requirement(s) below FULL coverage.`;
  }
  // Rule 2: Overall coverage must meet its minimum.
  else if (!overallMet) {
    gateDecision = 'FAIL';
    rationale = `Overall coverage is ${overallCoverage}% (minimum: ${gatePolicy.overall_minimum}%). Significant gaps exist.`;
  }
  // Rule 3: P1 below its minimum fails.
  else if (!p1MinimumMet) {
    gateDecision = 'FAIL';
    rationale = hasP1Requirements
      ? `P1 coverage is ${effectiveP1Coverage}% (minimum: ${gatePolicy.p1_minimum}%). High-priority gaps must be addressed.`
      : `P1 requirements are not present; continuing with remaining gate criteria.`;
  }
  // Rule 4: P1 at target passes when the earlier checks pass.
  else if (p1TargetMet) {
    gateDecision = 'PASS';
    rationale = hasP1Requirements
      ? `P0 coverage is ${p0Coverage}%, P1 coverage is ${effectiveP1Coverage}% (target: ${gatePolicy.p1_target}%), and overall coverage is ${overallCoverage}% (minimum: ${gatePolicy.overall_minimum}%).`
      : `P0 coverage is ${p0Coverage}% and overall coverage is ${overallCoverage}% (minimum: ${gatePolicy.overall_minimum}%). No P1 requirements detected.`;
  }
  // Rule 5: P1 between minimum and target has concerns.
  else if (p1MinimumMet) {
    gateDecision = 'CONCERNS';
    rationale = hasP1Requirements
      ? `P0 coverage is ${p0Coverage}% and overall coverage is ${overallCoverage}% (minimum: ${gatePolicy.overall_minimum}%), but P1 coverage is ${effectiveP1Coverage}% (target: ${gatePolicy.p1_target}%).`
      : `P0 coverage is ${p0Coverage}% and overall coverage is ${overallCoverage}% (minimum: ${gatePolicy.overall_minimum}%), but additional non-P1 gaps need mitigation.`;
  }

  // Rule 6: Manual waiver — deliberately not computed here. Rules 1-5 above are the only rules
  // that set gateDecision automatically; WAIVED is never derived from coverage data or any other
  // input to this step. It can only be applied by a human overriding the automated decision after
  // the fact, and the resulting artifact must carry the full waiver contract (approver, approval
  // date, waiver reason, expiry, monitoring plan, remediation owner, fix target) defined in
  // trace-template.md's "Waiver Details" section and validated by checklist.md's Decision
  // Integrity and Waiver Scenarios checks. There is no default waiver expiry anywhere in the
  // repo; a human granting a waiver must supply one explicitly.

  // Oracle confidence overlay
  if (syntheticOracle && gateDecision === 'PASS' && effectiveOracleConfidence !== 'high') {
    gateDecision = 'CONCERNS';
    rationale =
      `Coverage traced against inferred ${coverageBasis.replace('_', ' ')} with ${effectiveOracleConfidence} confidence. ` +
      `Base coverage meets PASS thresholds, but confidence is not high enough for an unconditional PASS.`;
  } else if (syntheticOracle && effectiveOracleConfidence === 'low' && gateDecision === 'NOT_EVALUATED') {
    gateDecision = 'CONCERNS';
    rationale =
      `Coverage traced against inferred ${coverageBasis.replace('_', ' ')} with low confidence. ` +
      `Treat this result as advisory until the inferred journeys are confirmed or formalized.`;
  }

  // Live evidence overlay. Same treatment the oracle confidence overlay above gives inferred
  // requirements: sound enough to count as coverage, not sound enough to carry an unconditional PASS.
  // A live result is a one-time observation of one commit with no artifact anyone can re-run, so a
  // requirement resting only on it is capped at CONCERNS. This overlay only ever lowers PASS or
  // annotates an existing CONCERNS; it can never lift a FAIL.
  const freshLiveFailures = Math.max(liveEvidence.fresh_failed ?? 0, liveEvidence.freshness === 'fresh' ? liveEvidence.failed : 0);
  if (freshLiveFailures > 0 && gateDecision === 'PASS') {
    gateDecision = 'CONCERNS';
    rationale = `${rationale} ${freshLiveFailures} fresh live verification failure(s) require investigation.`;
  }

  if (liveOnlyCoveredRequirements > 0 && ['PASS', 'CONCERNS'].includes(gateDecision)) {
    gateDecision = 'CONCERNS';
    // Appended rather than replaced so the coverage numbers that produced the base decision survive.
    rationale =
      `${rationale} ${liveOnlyCoveredRequirements} requirement(s) are covered only by recorded live verification ` +
      `observed at ${liveEvidence.recorded_source_sha || 'an unrecorded commit'}. Live evidence is a point-in-time ` +
      `observation with no re-runnable artifact, so it is capped at CONCERNS.`;
  }
}
```

---

### 2b. Load and Validate the Waiver Register

A waiver is a human override of a FAIL decision. This workflow never grants one and never applies one: Rule 6 above keeps `gateDecision` exactly what Rules 1 to 5 produced. What it owes the reader is the register a team filed against this gate, checked and reported, so a waiver that does not hold up is visible instead of being taken on trust.

The rules are defined in checklist.md's "Waiver Scenarios" section, which names each check by id, and in the "Waiver Details" section of trace-template.md, which lists the fields a waiver must carry. This step evaluates those rules and names the ones a waiver fails. Changing a rule means editing the checklist.

```javascript
const waiverRegisterPath = isUnresolved('{waiver_register_input}') ? '' : '{waiver_register_input}';
const waiverRegisterExists = Boolean(waiverRegisterPath) && fs.existsSync(waiverRegisterPath);

// Check ids, in the order checklist.md's Waiver Scenarios section lists them.
// A check the register leaves unanswerable fails. A waiver is an assertion that a known risk is
// accepted on stated terms, so a term the register never states is a term nobody accepted.
const WAIVER_CHECK_IDS = [
  'fail_only',
  'business_justification',
  'approver_authority',
  'expiry_present',
  'remediation_due_date',
  'not_security',
  'contract_complete',
];

let waiverReadError = '';
let waiverRegisterText = '';
if (waiverRegisterExists) {
  try {
    waiverRegisterText = fs.readFileSync(waiverRegisterPath, 'utf8');
  } catch (error) {
    waiverReadError = `Waiver register at ${waiverRegisterPath} could not be read: ${error.message}`;
  }
}
```

Split `waiverRegisterText` on its `## {ID}: {title}` headings, one entry per waiver, and for each entry:

- Read the gap it covers, the priority of that gap, and the decision it names as waived.
- Evaluate every id in `WAIVER_CHECK_IDS` against the checklist definition. Evaluate `fail_only` against `gateDecision` from section 2, which is the decision this run derived. A waiver naming a FAIL that this run did not produce fails that check.
- Evaluate `not_security` against the priority and subject of the covered criterion. `test-priorities-matrix.md` names authentication and authorization as security-critical paths.
- Collect every failing id into `failed_checks`.
- Leave the gap the waiver covers where the gap analysis put it. An accepted risk is still a gap, so a waived criterion stays in `critical_gaps` and stays in every coverage percentage.

```javascript
// `parseWaiverRegister` is the split-and-evaluate the bullets above describe: one object per
// `## {ID}: {title}` heading, carrying the fields it read and the check ids that failed.
const parsedWaiverEntries = waiverReadError ? [] : parseWaiverRegister(waiverRegisterText);

const waiverEntries = parsedWaiverEntries.map((entry) => ({
  id: entry.id,
  title: entry.title || '',
  covers: entry.covers || '', // requirement id the waiver names, empty when it names none
  priority: entry.priority || '',
  valid: entry.failed_checks.length === 0,
  failed_checks: entry.failed_checks,
}));

const waivers = waiverRegisterExists
  ? {
      register: waiverRegisterPath,
      read_error: waiverReadError,
      filed: waiverEntries.length,
      valid: waiverEntries.filter((entry) => entry.valid).length,
      invalid: waiverEntries.filter((entry) => !entry.valid).length,
      entries: waiverEntries,
    }
  : null;

// `gateDecision` is not reassigned in this section and nothing below reads `waivers` to change it.
// A valid waiver and an invalid one have the same effect on the derived decision: none.
```

Report every entry in the traceability report, with its id, the gap it covers, its validity, and for an invalid waiver the check ids it failed. A register that could not be read is reported by path with `read_error`, and contributes zero valid waivers.

---

### 3. Generate Gate Report

```javascript
const gateReport = {
  gate_eligible: gateEligible,
  collection_status: collectionStatus,
  decision: gateEligible ? gateDecision : 'NOT_EVALUATED',
  rationale: rationale,
  decision_date: new Date().toISOString(),

  coverage_matrix: coverageMatrix,

  gate_criteria: gateEligible
    ? {
        p0_coverage_required: `${gatePolicy.p0_required}%`,
        p0_coverage_actual: `${p0Coverage}%`,
        p0_status: p0Met ? 'MET' : 'NOT_MET',

        p1_coverage_target: `${gatePolicy.p1_target}%`,
        p1_coverage_minimum: `${gatePolicy.p1_minimum}%`,
        p1_coverage_actual: `${effectiveP1Coverage}%`,
        p1_status: p1TargetMet ? 'MET' : p1MinimumMet ? 'PARTIAL' : 'NOT_MET',

        overall_coverage_minimum: `${gatePolicy.overall_minimum}%`,
        overall_coverage_actual: `${overallCoverage}%`,
        overall_status: overallMet ? 'MET' : 'NOT_MET',
      }
    : null,

  // Critical gaps plus high gaps. Critical covers every P0 criterion below FULL, so an entry here can
  // carry partial coverage. See checklist.md's Gap Analysis section.
  uncovered_requirements: (coverageMatrix.gap_analysis?.critical_gaps || []).concat(coverageMatrix.gap_analysis?.high_gaps || []),

  // Tests whose names claim a criterion their assertions do not establish, from Step 3 section 1a.
  rejected_evidence: coverageMatrix.gap_analysis?.rejected_evidence || [],

  // Null when no register was found. Never consulted by the decision logic above.
  waivers: waivers,

  recommendations: coverageMatrix.recommendations || [],
};
```

---

### 3b. Emit `e2e-trace-summary-{run_key}.json`

**After the gate report is assembled, write the machine-readable summary to `{e2e_trace_summary_output}`.**

The path carries this run's `run_key` from the frontmatter of `{outputFile}`, so the summary, the gate decision, and the matrix of one run always name the same scope. Writing it replaces only the summary a previous run of the same `run_key` left; other scopes' summaries are never touched.

This file is the portable, automation-friendly companion to the markdown report. Any CI/CD pipeline, reporting dashboard, or LLM agent can consume it without parsing markdown.

The summary metadata is a strict contract. Emit the resolved run value for every field below. Use the explicit unknown representation `unknown` when a runtime value cannot be resolved. Preserve the exact artifact path supplied by `{outputFile}`. Empty URL fields remain empty until a CI/CD uploader populates them. The formal requirements oracle uses `not_applicable` for both optional UI heuristic statuses when no synthetic user journey oracle exists.

| Field                                                             | Required value for this run                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ |
| `decision_mode`                                                   | `{decision_mode}`                                                  |
| `links.trace_report_path`                                         | `{outputFile}`                                                     |
| `links.trace_report_url`                                          | `''`                                                               |
| `links.artifact_url`                                              | `''`                                                               |
| `links.journey_evidence_url`                                      | `''`                                                               |
| `tests.skipped_cases`, `tests.fixme_cases`, `tests.pending_cases` | The real inventory counts. Use `0` when no cases have that status. |
| `heuristics.ui_journey_status`, `heuristics.ui_state_status`      | `not_applicable` for a non-synthetic formal requirements oracle    |
| `oracle.granularity`                                              | `requirements` or `criteria`, from the Phase 1 matrix              |
| `oracle.rows`                                                     | Every `oracleLedger` row when `requirements`; absent otherwise     |

Do not shorten `{outputFile}`, invent a URL, or replace an unavailable runtime value with a guess. Use the literal string `unknown` for an unavailable runtime value.

In a requirement-granularity run, `oracle.rows` is the published gate inventory: one entry per `oracleLedger` row, in ledger order, each `{ id, kind, priority, priority_basis, coverage }`. A requirement row adds `parent` (a string, or `null`), `missing_behaviors` (an array), and `contributors`, one `{ id, story, coverage }` per contributing criterion. An exception row adds `exception` (`unlinked` or `invalid-link`). `summaryOracleRows` below builds them from the Phase 1 gate rows.

```javascript
const buildFallbackInventory = () => {
  const byLevel = {
    e2e: { tests: 0, criteria_covered: 0 },
    api: { tests: 0, criteria_covered: 0 },
    component: { tests: 0, criteria_covered: 0 },
    unit: { tests: 0, criteria_covered: 0 },
    live: { tests: 0, criteria_covered: 0 }, // recorded runtime verification; no file on disk
    other: { tests: 0, criteria_covered: 0 }, // captures tests with unrecognized or empty level
  };
  const coverageEligibleStatuses = new Set(['FULL', 'PARTIAL', 'UNIT-ONLY', 'INTEGRATION-ONLY']);
  const uniqueTests = new Map();

  criterionRows.forEach((req) => {
    (req.tests || []).forEach((test) => {
      const stableId =
        test.id ||
        [test.file, test.title || test.name, test.line]
          .filter((value) => value !== undefined && value !== null && value !== '')
          .join(':') ||
        null; // unresolvable — skip rather than manufacture a key

      if (stableId === null || uniqueTests.has(stableId)) return;
      const explicitStatus = String(test.status || '')
        .trim()
        .toLowerCase();
      const status = ['skipped', 'pending', 'fixme'].includes(explicitStatus)
        ? explicitStatus
        : test.fixme === true
          ? 'fixme'
          : test.pending === true
            ? 'pending'
            : test.skipped === true
              ? 'skipped'
              : 'active';

      uniqueTests.set(stableId, {
        id: stableId,
        file: test.file || '',
        title: test.title || test.name || stableId,
        level: String(test.level || '')
          .trim()
          .toLowerCase(),
        skipped: status === 'skipped',
        fixme: status === 'fixme',
        pending: status === 'pending',
        status: status,
        blocker_reason: test.skip_reason || test.blocker_reason || test.fixme_reason || test.pending_reason || '',
      });
    });

    if (!coverageEligibleStatuses.has(req.coverage)) return;
    const requirementLevels = new Set(
      (req.tests || []).map((test) => {
        const level = String(test.level || '')
          .trim()
          .toLowerCase();
        return byLevel[level] ? level : 'other';
      }),
    );
    requirementLevels.forEach((level) => {
      byLevel[level].criteria_covered += 1;
    });
  });

  const deduplicatedTests = [...uniqueTests.values()];
  deduplicatedTests.forEach((test) => {
    const bucket = byLevel[test.level] ? test.level : 'other';
    byLevel[bucket].tests += 1;
  });

  return {
    summary: {
      files: [...new Set(deduplicatedTests.map((test) => test.file).filter(Boolean))].length,
      cases: deduplicatedTests.length,
      skipped_cases: deduplicatedTests.filter((test) => test.skipped).length,
      fixme_cases: deduplicatedTests.filter((test) => test.fixme).length,
      pending_cases: deduplicatedTests.filter((test) => test.pending).length,
      by_level: byLevel,
    },
    blockers: deduplicatedTests
      .filter((test) => ['skipped', 'pending', 'fixme'].includes(test.status))
      .map((test) => ({
        id: test.id,
        severity: test.status === 'skipped' ? 'high' : 'medium',
        reason: test.blocker_reason || `Test marked ${test.status} during trace collection`,
        test_file: test.file,
        test_title: test.title,
      })),
  };
};

const fallbackInventory = buildFallbackInventory();
const rawTestInventory = coverageMatrix.test_inventory?.summary || fallbackInventory.summary;
// A Phase 1 matrix from an older step-04 has no `live` bucket, which would leave this file declaring
// schema_version 0.3.0 while omitting a key that version promises. Fill the shape, keep the counts.
const testInventory = {
  ...rawTestInventory,
  by_level: {
    e2e: { tests: 0, criteria_covered: 0 },
    api: { tests: 0, criteria_covered: 0 },
    component: { tests: 0, criteria_covered: 0 },
    unit: { tests: 0, criteria_covered: 0 },
    live: { tests: 0, criteria_covered: 0 },
    other: { tests: 0, criteria_covered: 0 },
    ...(rawTestInventory.by_level || {}),
  },
};
const blockers = coverageMatrix.blockers || coverageMatrix.test_inventory?.blockers || fallbackInventory.blockers;

const heuristicCounts = coverageMatrix.coverage_heuristics?.counts || {};
const endpointGapCount = heuristicCounts.endpoints_without_tests ?? 0;
const authGapCount = heuristicCounts.auth_missing_negative_paths ?? 0;
const errorPathGapCount = heuristicCounts.happy_path_only_criteria ?? 0;
const uiJourneyGapCount = heuristicCounts.ui_journeys_without_e2e;
const uiStateGapCount = heuristicCounts.ui_states_missing_coverage;
// Same resolution order and same value as step-02's freshness check: the working tree is the authority,
// and `live_evidence.current_source_sha` carries what step-02 actually resolved. Two fields in one file
// disagreeing about "the commit under trace" would undermine the freshness contract they both describe.
const sourceSha = liveEvidence.current_source_sha || runtime.getSourceSha?.() || runtime.getGitHeadSha?.() || process.env.GITHUB_SHA || '';
const mapOptionalHeuristicStatus = (count, applicable) => {
  if (!applicable) return 'not_applicable';
  if (typeof count !== 'number' || Number.isNaN(count)) return 'unknown';
  if (count === 0) return 'present';
  return count <= 2 ? 'partial' : 'none';
};
const gateBasis = gateEligible ? 'priority_thresholds' : 'none';

// `project_name` is declared in workflow.yaml and read from the TEA config. An install whose config
// predates that key leaves the placeholder unsubstituted, and an empty string says "unknown repo",
// which is true. Emitting the literal "{project_name}" would name a repository that does not exist.
const repoName = isUnresolved('{project_name}') ? '' : String('{project_name}').trim();

// The published gate inventory of a requirement-granularity run: one entry per `oracleLedger` row, in
// ledger order, read from the Phase 1 gate rows Step 3 section 1c built. Requirement rows carry their
// parent, missing behaviors, and contributors with each contributor's own status; exception rows carry
// their exception. The CLI reconciles these rows against the ledgers, so every key is always written.
const summaryOracleRows = (gateRows) =>
  gateRows.map((row) => {
    const isRequirementRow = row.kind === 'requirement' || Array.isArray(row.contributors);
    const entry = {
      id: row.id,
      kind: isRequirementRow ? 'requirement' : 'exception',
      priority: row.priority,
      priority_basis: row.priorityBasis,
      coverage: row.coverage,
    };
    if (!isRequirementRow) return { ...entry, exception: row.exception };
    return {
      ...entry,
      parent: row.parent ?? null,
      missing_behaviors: [...(row.missingBehaviors || [])],
      contributors: (row.contributors || []).map((contributor) => ({
        id: contributor.id,
        story: contributor.story,
        coverage: contributor.coverage,
      })),
    };
  });

const e2eTraceSummary = {
  schema_version: '0.3.0', // 0.2.0 added live_evidence and the by_level.live bucket; 0.3.0 added waivers
  snapshot_at: new Date().toISOString(),
  repo: repoName,
  collection_mode: collectionMode,
  collection_status: collectionStatus,
  inventory_basis: coverageBasis,
  gate_basis: gateBasis,
  source_sha: sourceSha || '',
  target: coverageMatrix.trace_target || { type: '{gate_type}', id: null, label: null },
  decision_mode: '{decision_mode}',
  evaluator: '{user_name}',
  confidence: effectiveOracleConfidence,
  oracle: {
    resolution_mode: oracleResolutionMode,
    confidence: effectiveOracleConfidence,
    sources: coverageMatrix.oracle?.sources || [],
    external_pointer_status: coverageMatrix.oracle?.external_pointer_status || 'not_used',
    synthetic: syntheticOracle,
    granularity: oracleGranularity, // `requirements` for a v7 epic's requirement spine, `criteria` otherwise
    // A criterion-oracle run omits `rows`; its gate rows are the matrix rows the report lists.
    ...(oracleGranularity === 'requirements' ? { rows: summaryOracleRows(coverageMatrix.requirements || []) } : {}),
  },

  coverage: {
    inventory: {
      covered: stats.fully_covered,
      total: stats.total_requirements,
      pct: stats.overall_coverage_percentage,
    },
    priority_breakdown: {
      P0: {
        total: priorityBreakdown.P0.total,
        covered: priorityBreakdown.P0.covered,
        pct: priorityBreakdown.P0.percentage,
      },
      P1: {
        total: priorityBreakdown.P1.total,
        covered: priorityBreakdown.P1.covered,
        pct: priorityBreakdown.P1.percentage,
      },
      P2: {
        total: priorityBreakdown.P2.total,
        covered: priorityBreakdown.P2.covered,
        pct: priorityBreakdown.P2.percentage,
      },
      P3: {
        total: priorityBreakdown.P3.total,
        covered: priorityBreakdown.P3.covered,
        pct: priorityBreakdown.P3.percentage,
      },
    },
    by_level: testInventory.by_level,
  },

  tests: {
    files: testInventory.files || 0,
    cases: testInventory.cases || 0,
    skipped_cases: testInventory.skipped_cases || 0,
    fixme_cases: testInventory.fixme_cases || 0,
    pending_cases: testInventory.pending_cases || 0,
  },

  risk_summary: {
    critical_open: (coverageMatrix.gap_analysis?.critical_gaps || []).length,
    high_open: (coverageMatrix.gap_analysis?.high_gaps || []).length,
    medium_open: (coverageMatrix.gap_analysis?.medium_gaps || []).length,
    low_open: (coverageMatrix.gap_analysis?.low_gaps || []).length,
  },

  heuristics: {
    endpoint_gaps: endpointGapCount,
    // `runtime_manifest` skips static discovery, so the heuristics had nothing to inspect. Zero gaps
    // there means "not examined", and reporting that as `present` would assert auth negative paths and
    // error paths are covered on the strength of an analysis that never ran.
    auth_negative_path_status:
      collectionMode === 'runtime_manifest' ? 'unknown' : authGapCount === 0 ? 'present' : authGapCount <= 2 ? 'partial' : 'none',
    error_path_status:
      collectionMode === 'runtime_manifest' ? 'unknown' : errorPathGapCount === 0 ? 'present' : errorPathGapCount <= 2 ? 'partial' : 'none',
    ui_journey_status: mapOptionalHeuristicStatus(uiJourneyGapCount, syntheticOracle),
    ui_state_status: mapOptionalHeuristicStatus(uiStateGapCount, syntheticOracle),
  },

  live_evidence: {
    ...liveEvidence,
    current_source_sha: liveEvidence.current_source_sha || sourceSha || '',
  },

  blockers: blockers,
  // Tests whose names claim a criterion their assertions do not establish. They carry no coverage and
  // are in no test total; they are here so a consumer can see which claims were read and turned down.
  rejected_evidence: coverageMatrix.gap_analysis?.rejected_evidence || [],
  recommendations: coverageMatrix.recommendations || [],

  links: {
    trace_report_path: '{outputFile}',
    trace_report_url: '', // populated by CI/CD runner after artifact upload
    artifact_url: '',
    journey_evidence_url: '',
  },
};

// Emitted only when a register was found, so a run with no waivers says nothing about waivers.
// The block records what was filed and what held up; `gate_status` above is untouched by it.
if (waivers) {
  e2eTraceSummary.waivers = waivers;
}

if (gateEligible) {
  e2eTraceSummary.gate_status = gateDecision;
  e2eTraceSummary.gate_policy = gatePolicy;
  e2eTraceSummary.gate_criteria = {
    p0_coverage_required: `${gatePolicy.p0_required}%`,
    p0_coverage_actual: `${p0Coverage}%`,
    p0_status: p0Met ? 'MET' : 'NOT_MET',
    p1_coverage_target: `${gatePolicy.p1_target}%`,
    p1_coverage_minimum: `${gatePolicy.p1_minimum}%`,
    p1_coverage_actual: `${effectiveP1Coverage}%`,
    p1_status: p1TargetMet ? 'MET' : p1MinimumMet ? 'PARTIAL' : 'NOT_MET',
    overall_coverage_minimum: `${gatePolicy.overall_minimum}%`,
    overall_coverage_actual: `${overallCoverage}%`,
    overall_status: overallMet ? 'MET' : 'NOT_MET',
  };
}

fs.writeFileSync('{e2e_trace_summary_output}', JSON.stringify(e2eTraceSummary, null, 2), 'utf8');
console.log(`✅ e2e trace summary written to {e2e_trace_summary_output}`);
```

**Emit `gate-decision-{run_key}.json` whenever gate-eligible** to `{gate_decision_output}` for pipelines that consume the gate signal:

```javascript
// Construct and write only when gate evaluation was performed and produced a meaningful decision.
// gateDecisionSlim is intentionally inside this guard: e2eTraceSummary.gate_criteria is only
// populated when gateEligible is true, so constructing it outside would throw when !gateEligible.
if (gateEligible && ['PASS', 'CONCERNS', 'FAIL', 'WAIVED'].includes(gateDecision)) {
  const gateDecisionSlim = {
    schema_version: '0.1.0',
    evaluated_at: e2eTraceSummary.snapshot_at,
    repo: e2eTraceSummary.repo,
    target: e2eTraceSummary.target,
    collection_status: e2eTraceSummary.collection_status,
    gate_basis: e2eTraceSummary.gate_basis,
    gate_status: gateDecision,
    gate_policy: gatePolicy,
    rationale: rationale,
    p0_status: e2eTraceSummary.gate_criteria.p0_status,
    p1_status: e2eTraceSummary.gate_criteria.p1_status,
    overall_status: e2eTraceSummary.gate_criteria.overall_status,
    critical_open: e2eTraceSummary.risk_summary.critical_open,
    links: e2eTraceSummary.links,
  };
  fs.writeFileSync('{gate_decision_output}', JSON.stringify(gateDecisionSlim, null, 2), 'utf8');
  console.log(`✅ Gate decision written to {gate_decision_output}`);
} else if (fs.existsSync('{gate_decision_output}')) {
  // A gate decision left by an earlier run of this same run_key would contradict the summary this run
  // just wrote, so a run that evaluates no gate removes it. Other scopes' gate decisions are never touched.
  fs.unlinkSync('{gate_decision_output}');
  console.log(`ℹ️ Removed the previous run's gate decision at {gate_decision_output}; this run evaluated no gate`);
}
```

---

### 4. Generate Traceability Report

**Use trace-template.md to generate:**

Carry each criterion's accepted test declarations, exact assertion `file:line`
anchors, and partial-coverage gaps from Step 3 into its detail block. Keep them
there when rebuilding the report for the gate. A summary-table link to the test
declaration leaves the reader without the assertions the coverage decision uses.

```markdown
# Traceability Report

## Gate Decision: {gateDecision}

**Rationale:** {rationale}

## Coverage Summary

- Total Requirements: {totalRequirements}
- Covered: {fullyCovered} ({coveragePercentage}%)
- P0 Coverage: {p0CoveragePercentage}%

## Traceability Matrix

[Full matrix with requirement → test mappings, each criterion carrying its "Considered and rejected" entries from `rejected_evidence`. Each detail heading is `<id> (P<n>): <requirement>`, where `<requirement>` repeats the `oracleLedger` row's `requirement` exactly and `(P<n>)` is the only annotation; the priority basis and any `R` links go in the detail body.]

[When `oracleGranularity` is `requirements`: `trace-template.md`'s "Requirement Oracle Mapping" block. The gate table and the detail headings list exactly the `oracleLedger` rows, each repeating the row's `requirement` exactly; each requirement detail adds its parent link, `missingBehaviors`, and a contributors table when it has contributors; the invalid and unlinked criteria follow. Every status and missing behavior repeats Step 3's `Requirement Aggregation` block, which the save below keeps at the end of the report.]

## Gaps & Recommendations

[List of uncovered requirements with recommended actions]

## Waiver Register Review

[Every waiver in `waivers.entries` with its id, the gap it covers, its validity, and for an invalid waiver the check ids it failed. Omit the section when no register was found.]

## Next Actions

{recommendations}
```

**Save to `{outputFile}`.**

The report replaces the working notes Steps 1 to 4 of this run accumulated below the frontmatter. The frontmatter block stays as it is, because it holds this run's identity (`runScope`, `runKey`, the target) and its progress state. The file belongs to this run alone: Step 1 created it for this `run_key`, so replacing its body never discards another run's work.

In a requirement-granularity run, Step 3's `Requirement Aggregation` block is the one part of the working notes the report keeps. Carry its heading and its ` ```json ` block into the end of the report unchanged, exactly once: the code below appends it, so `reportContent` leaves it out. The CLI checks every final criterion status, requirement status, and missing behavior against it, and rejects a matrix without it.

````javascript
// `reportContent` is the rendered report body, without a frontmatter block of its own.
const existingDoc = fs.readFileSync('{outputFile}', 'utf8');
const existingFrontmatter = existingDoc.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
if (!existingFrontmatter) {
  throw new Error(
    'TRACE ERROR: {outputFile} has no frontmatter from Step 1; re-run from Step 1 so the matrix carries runScope, runKey, and the gate target.',
  );
}
// Step 3's persisted mapping survives the body replacement, heading and json block unchanged.
const aggregationBlock =
  oracleGranularity === 'requirements'
    ? existingDoc.match(/^#{2,6} Requirement Aggregation\b[^\n]*\r?\n[\s\S]*?^```json[^\n]*\r?\n[\s\S]*?^```[ \t]*$/m)?.[0]
    : null;
if (oracleGranularity === 'requirements' && !aggregationBlock) {
  throw new Error(
    'TRACE ERROR: {outputFile} has no Requirement Aggregation block from Step 3; resume from Step 3 so the report keeps the criterion mapping its statuses come from.',
  );
}
fs.writeFileSync('{outputFile}', `${existingFrontmatter}\n${reportContent}${aggregationBlock ? `\n\n${aggregationBlock}\n` : ''}`, 'utf8');
````

This is the only write of report content in this step. Section 6 changes the frontmatter and appends the section 5 summary; it never writes the report again.

---

### 5. Display Gate Decision

```text
🚨 GATE DECISION: {gateDecision}

📊 Coverage Analysis:
- P0 Coverage: {p0Coverage}% (Required: {gate_policy.p0_required}%) → {p0_status}
- P1 Coverage: {effectiveP1Coverage}% (PASS target: {gate_policy.p1_target}%, minimum: {gate_policy.p1_minimum}%) → {p1_status}
- Overall Coverage: {overallCoverage}% (Minimum: {gate_policy.overall_minimum}%) → {overall_status}

✅ Decision Rationale:
{rationale}

{if liveEvidence.present}
🔴 Live Evidence: {liveEvidence.freshness} ({liveEvidence.counted} counted, {liveEvidence.stale} stale)
{endif}
{if liveOnlyCoveredRequirements > 0}
- Requirements covered only by live evidence: {liveOnlyCoveredRequirements} (this run is capped at CONCERNS)
{endif}

⚠️ Critical Gaps: {criticalGaps} (P0 criteria below FULL coverage)

{if waivers}
🔓 Waivers Filed: {waivers.filed} ({waivers.valid} valid, {waivers.invalid} invalid). None applied; the decision above is the derived one.
{endif}

📝 Recommended Actions:
{list top 3 recommendations}

📂 Full Report: {outputFile}

{if !gateEligible}
ℹ️ GATE: NOT EVALUATED - collection status is {collectionStatus}; machine-readable summary still emitted
{endif}

{if FAIL}
🚫 GATE: FAIL - Release BLOCKED until coverage improves
{endif}

{if CONCERNS}
⚠️ GATE: CONCERNS - Proceed with caution, address gaps soon
{endif}

{if PASS}
✅ GATE: PASS - Release approved, coverage meets standards
{endif}
```

---

### 6. Save Progress

**Update the YAML frontmatter in `{outputFile}` to mark this final step complete.**

Section 4 (Generate Traceability Report) already wrote the report below the frontmatter it kept. Do not write the report a second time. Update only the frontmatter at the top of the file:

- Add `'step-05-gate-decision'` to `stepsCompleted` array (only if not already present)
- Set `lastStep: 'step-05-gate-decision'`
- Set `lastSaved: '{date}'`
- Set `workflowStatus: 'completed'`
- Keep `runScope`, `runKey`, `targetType`, `targetId`, `targetLabel`, `oracleGranularity`, `oracleLedger`, and `criterionLedger` unchanged

Then append the gate decision summary (from section 5 above) to the end of the report section 4 wrote.

---

## EXIT CONDITION

**WORKFLOW COMPLETE when:**

- ✅ Phase 1 coverage matrix read successfully
- ✅ Collection status resolved and gate decision logic applied when eligible
- ✅ Waiver register read, validated, and reported when `{waiver_register_input}` exists
- ✅ `e2e-trace-summary-{run_key}.json` written to `{e2e_trace_summary_output}`
- ✅ `gate-decision-{run_key}.json` written to `{gate_decision_output}` (when gate-eligible)
- ✅ Traceability report generated
- ✅ Gate decision displayed

**Workflow terminates here.**

---

## 🚨 PHASE 2 SUCCESS METRICS

### ✅ SUCCESS:

- Coverage matrix read from Phase 1
- Gate decision made with clear rationale when gate-eligible
- Every filed waiver reported with its validity and its failed checks
- `{e2e_trace_summary_output}` written and valid
- `{gate_decision_output}` written when gate-eligible, and a previous run's copy for the same `run_key` removed when not
- Report generated and saved
- Decision communicated clearly

### ❌ FAILURE:

- Could not read Phase 1 matrix
- Gate eligibility or gate decision logic incorrect
- A waiver register present on disk and absent from the report
- A waiver reported as accepted, or a gap dropped because a waiver covers it
- `{e2e_trace_summary_output}` missing or invalid JSON
- Any output written to a path without this run's `run_key`, or another scope's output read or modified
- Report missing or incomplete

**Master Rule:** Gate decision MUST be deterministic based on clear criteria (the resolved coverage thresholds) whenever `allow_gate` is true and `collection_status` is `COLLECTED`. A run with any requirement covered only by recorded live verification MUST NOT return PASS. A filed waiver MUST be validated and reported, and MUST leave the derived decision unchanged. `{e2e_trace_summary_output}` MUST be written before the workflow terminates.

## On Complete

Run: `uv run "{project-root}/_bmad/scripts/resolve_customization.py" --skill "{skill-root}" --project-root "{project-root}" --key workflow.on_complete`

If the resolver succeeds and returns a non-empty `workflow.on_complete`, execute that value as the final terminal instruction before exiting.

If the resolver fails, returns no output, or resolves an empty value, skip the hook and exit normally.
