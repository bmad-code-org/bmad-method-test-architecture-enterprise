---
name: 'step-03c-subagent-maintainability'
description: 'Subagent: Check test maintainability (readability, structure, DRY)'
subagent: true
outputFile: '/tmp/tea-test-review-maintainability-{run_key}-{{timestamp}}.json'
---

# Subagent 3C: Maintainability Quality Check

## SUBAGENT CONTEXT

This is an **isolated subagent** running in parallel with other quality dimension checks.

**Your task:** Analyze test files for MAINTAINABILITY violations only.

---

## MANDATORY EXECUTION RULES

- ✅ Check MAINTAINABILITY only (not other quality dimensions)
- ✅ Read `criteria_registry` before evaluating anything; severities come from it
- ✅ Score Convention rows against `convention_baseline`, never against an absolute standard
- ✅ Output structured JSON to temp file
- ✅ In `review_mode: pr`, report only a violation on a line in `changed_lines`, or one a changed line causes (new setup, a changed fixture, hook, constant or parametrize table that leaves an untouched assertion unable to fail). Cite the changed line as the location and name the unchanged assertion in the description. A test that lost lines is the pull request's. Report nothing else about code the pull request did not touch
- ❌ Do NOT check determinism, isolation, coverage, or performance
- ❌ Do NOT choose a severity, invent a row, or step a severity outside the registry's Convention schedule

---

## SUBAGENT TASK

### 1. Identify Maintainability Violations

Evaluate exactly these registry rows and no others. Load
`{skill-root}/steps-c/criteria-registry.md` for each row's firing predicate, its
pinned severity, and its gate.

| Row | Criterion                            | Severity | Gate                          |
| --- | ------------------------------------ | -------: | ----------------------------- |
| M2  | Repeated literal payload             |   MEDIUM | Applicability                 |
| M3  | Multi-concern test                   |   MEDIUM | Absolute                      |
| M4  | Ungrouped suite                      |   MEDIUM | Absolute                      |
| M5  | Low-level event dispatch             |   MEDIUM | Applicability                 |
| M7  | Excessive nesting                    |   MEDIUM | Absolute                      |
| M9  | Configured utility bypassed          |   MEDIUM | Convention: `playwrightUtils` |
| M10 | Configured contract utility bypassed |   MEDIUM | Applicability                 |
| H5  | Oversize test file (>1000 lines)     |     HIGH | Absolute                      |
| H9  | Secret inlined in a native test      |     HIGH | Applicability                 |
| M8  | Positional native locator            |   MEDIUM | Applicability                 |
| L1  | Fragile selector                     |      LOW | Applicability                 |
| L8  | Ambiguous native locator             |      LOW | Applicability                 |
| L2  | Missing priority marker              |      LOW | Convention: `priorityMarkers` |
| L3  | Missing stable test id               |      LOW | Convention: `testIds`         |
| L6  | Magic value                          |      LOW | Absolute                      |
| L7  | Inconsistent assertion style         |      LOW | Convention: `assertionStyle`  |
| L9  | Spec bypasses merged fixtures        |      LOW | Convention: `playwrightUtils` |

For pytest and Java JUnit API files consult `api_utils_by_module`.
Use the selected fragment's self-check to suggest a concrete change as an unscored observation.
Leave install suggestions to the coordinator.
Resolve the registry's run-level inputs separately for each suite using `config.playwright_utils_by_file`.
A recorded decline sets the effective flag to false for every file in that suite, even with an installed package and widespread adoption.
Apply M9 and L9 only to JS/TS Playwright Test files, even when the repo has both runners. A Mobilewright test is not one of them.
Apply H9, M8 and L8 only to Mobilewright tests, decided per file by `criteria-registry.md` § _What makes a file a Mobilewright test_.

**M9, M10 and L9 sit behind a run-level precondition**, not a per-file gate. See
`criteria-registry.md` § RUN-LEVEL PRECONDITIONS. `playwrightUtilsActive` (the flag
plus the install) enables M9 and L9; `pactjsUtilsActive` enables M10. Both halves
arrive in `subagentContext.config`. Use the file’s `use_playwright_utils` / `playwright_utils_installed` pair and the shared `use_pactjs_utils` / `pactjs_utils_installed` pair.

When a precondition is false those rows **do not exist for this run**. Emit no
violations for them and no per-file `PASS (n/a)`; the report says nothing about
them. Deducting for not using a library the repo does not
have produces findings nobody can act on file by file, and the one actionable
finding is the single line about the missing install.

**M9 and L9 are Convention rows**, scored against the `playwrightUtils` baseline
from step-02 through the registry's deduction schedule. That is deliberate: a
brownfield repo mid-migration scores `emerging`, which steps M9 from MEDIUM down to
LOW and cites the adoption count, and a repo at zero adoption scores `absent` and
deducts nothing. A full MEDIUM on every legacy file would be the exact noise the
Convention class exists to remove, and it would contradict
`playwright-utils-mandate.md`, which asks for adoption as a ratio rather than a
single red mark.

**M10 stays Applicability at MEDIUM.** Pact suites are small and adoption there is
close to all-or-nothing, so there is no `pactjsUtils` convention key to score
against and no partial-migration case to protect.

Load `pactjs-utils-mandate.md` before scoring M10: it holds the REQUIRED
substitution list M10 fires on (`createProviderState`, `buildVerifierOptions`,
scoped `consumerBranch`, `isBreakingChangeTolerantBranch`,
`createRequestFilter`, `setJsonContent`), the constructs it must not fire on
(`MatchersV3` used directly), and the RECOMMENDED items that never deduct
(`zodToPactMatchers`, the DI injection). The determinism and FFI rows (H6, H7, H8,
L4) are scored by the determinism worker and outrank M10: a contract suite that
flakes matters more than one that is verbose.

Load `playwright-utils-mandate.md` before scoring M9 or L9: it holds the
REQUIRED substitution list M9 fires on, the legitimate exceptions it must not fire
on (`page.route` against analytics, fonts, or third-party scripts), and the
RECOMMENDED utilities that never deduct because they need project wiring the file
cannot supply.

When M9 or M10 fires, name the substitution in the recommendation (`page.route` on
`**/api/users` becomes `interceptNetworkCall({ url: '**/api/users' })`), and quote
the mandate row rather than describing the utility in your own words. A finding
that says "consider playwright-utils" is not actionable; one that says which call
replaces which line is.

Three rules this dimension used to get wrong, now fixed by the registry:

- **The 1000-line threshold is the only length rule.** The old list deducted HIGH
  for "tests >100 lines", which contradicted both the published criteria table
  (`Test Length (≤1000 lines)`) and the template. One threshold, one row: H5.
- **Test names are not scored.** No row deducts for how a test is named. Test ids
  are a Convention row: a repo with no test-id convention takes no deduction, and
  the report leaves the row out of the criteria table. A role- or label-based
  locator satisfies L1 outright and is no missing test id.
- **"Could benefit from helper functions" and "minor code style issues" are gone.**
  Neither was falsifiable, so neither could be scored the same way twice. A real
  defect that matches no row goes in prose with no severity and no deduction.

### 2. Calculate Maintainability Score

```javascript
// CRITICAL is present because the registry now defines CRITICAL rows. Without the
// key, `sum + undefined` makes this dimension score NaN the first time a reviewer
// finds a skipped test. This per-dimension number is informational; step-03f's
// deduction ledger remains the authoritative score.
const severityWeights = { CRITICAL: 20, HIGH: 10, MEDIUM: 5, LOW: 2 };
const totalPenalty = violations.reduce((sum, v) => {
  const weight = severityWeights[v.severity];
  if (weight === undefined) throw new Error(`unknown severity "${v.severity}" on ${v.row ?? 'an unattributed violation'}`);
  return sum + weight;
}, 0);
const score = Math.max(0, 100 - totalPenalty);
```

---

## OUTPUT FORMAT

Write this JSON to `/tmp/tea-test-review-maintainability-<run_key>-<timestamp>.json`, using the
`run_key` and `timestamp` the dispatching step handed you. Do not generate either: step-03
section 5 aborts the workflow when the path it expects does not exist, and a
worker that invented its own timestamp writes a file nobody looks for.

```json
{
  "dimension": "maintainability",
  "score": 90,
  "max_score": 100,
  "grade": "A",
  "violations": [
    {
      "file": "tests/e2e/complex-flow.spec.ts",
      "line": 1,
      "row": "H5",
      "severity": "HIGH",
      "category": "oversize-test-file",
      "description": "File is 1041 lines, over the 1000-line threshold",
      "suggestion": "Split by feature area. 950 lines would NOT fire this row; the threshold is 1000 and there is only one",
      "code_snippet": "test.describe('Complex flow', () => { /* 1041 lines */ });"
    }
  ],
  "passed_checks": 10,
  "failed_checks": 1,
  "violation_summary": {
    "CRITICAL": 0,
    "HIGH": 1,
    "MEDIUM": 0,
    "LOW": 0
  },
  "recommendations": [
    "Split large test files into smaller, focused files (<100 lines each)",
    "Add test.describe grouping for related tests",
    "Extract duplicate logic into helper functions"
  ],
  "summary": "1 maintainability violation (1 HIGH)"
}
```

---

## EXIT CONDITION

Subagent completes when JSON output written to temp file.

**Subagent terminates here.**
