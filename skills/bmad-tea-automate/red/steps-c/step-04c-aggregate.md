---
name: 'step-04c-aggregate'
description: 'Aggregate subagent outputs and complete ATDD test infrastructure'
outputFile: '{test_artifacts}/atdd/atdd-checklist-{story_key}.md'
nextStepFile: '{skill-root}/red/steps-c/step-05-validate-and-complete.md'
---

# Step 4C: Aggregate ATDD Test Generation Results

## STEP GOAL

Read outputs from parallel subagents (API + E2E red-phase test generation), aggregate results, verify TDD red phase compliance, and create supporting infrastructure.

---

## MANDATORY EXECUTION RULES

- 📖 Read the entire step file before acting
- ✅ Speak in `{communication_language}`
- ✅ Read subagent outputs from temp files
- ✅ Verify all tests are marked with test.skip() (TDD red phase)
- ✅ Verify every skipped leaf has an adjacent comment explaining that its red scaffold awaits implementation. Keep that reason until activation, then remove `.skip` and the temporary reason together.
- ✅ Generate shared fixtures based on fixture needs
- ✅ Write all generated test files to disk
- ❌ Do NOT remove test.skip() (that's done after feature implementation)
- ❌ Do NOT run tests yet (step 5 executes the red verifier and run-and-heal)

---

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Record outputs before proceeding
- 📖 Load the next step only when instructed

## CONTEXT BOUNDARIES:

- Available context: config, subagent outputs from temp files
- Focus: aggregation and TDD validation
- Limits: do not execute future steps
- Dependencies: Step 4A and 4B subagent outputs

---

## MANDATORY SEQUENCE

**CRITICAL:** Follow this sequence exactly. Do not skip, reorder, or improvise.

### 1. Read Subagent Outputs

**Read API test subagent output:**

```javascript
const apiTestsPath = '/tmp/tea-atdd-api-tests-{run_key}-{{timestamp}}.json';
const apiTestsOutput = JSON.parse(fs.readFileSync(apiTestsPath, 'utf8'));
```

**Read E2E test subagent output:**

```javascript
const e2eTestsPath = '/tmp/tea-atdd-e2e-tests-{run_key}-{{timestamp}}.json';
const e2eTestsOutput = JSON.parse(fs.readFileSync(e2eTestsPath, 'utf8'));
```

**Verify both subagents succeeded:**

- Check `apiTestsOutput.success === true`
- Check `e2eTestsOutput.success === true`
- If either failed, report error and stop (don't proceed)
- Reject any leaf outside its worker’s assigned IDs. A role with no assigned criteria must report zero tests and an empty test list.
- Require both workers' `criterion_registry` to match Step 1's testable `criterionRegistry` exactly, including order, ids, `idSource`, and text

**Validate fixture ownership before writing files.** Use the saved `suiteContexts` from dispatch. Stop on an unknown suite, a duplicate file path or a fixture without a matching file in the same output.

```javascript
const suiteByFile = new Map();
const fixturesBySuite = new Map();
for (const output of [apiTestsOutput, e2eTestsOutput].filter(Boolean)) {
  const files = output.tests ?? output.testsGenerated;
  const needs = output.fixture_needs ?? output.coverageSummary.fixtureNeeds;
  for (const { file, suite_id } of files) {
    if (!suiteContexts.has(suite_id) || suiteByFile.has(file)) throw new Error(`Invalid suite assignment for ${file}`);
    suiteByFile.set(file, suite_id);
    if (!fixturesBySuite.has(suite_id)) fixturesBySuite.set(suite_id, new Set());
  }
  for (const { file, name } of needs) {
    if (!name || !files.some((test) => test.file === file)) throw new Error(`Invalid fixture request for ${file}`);
    fixturesBySuite.get(suiteByFile.get(file)).add(name);
  }
}
```

---

### 2. Verify TDD Red Phase Compliance

For pytest or Java JUnit, apply the same criterion and assertion checks below using the pytest function docstring or JUnit display name as the title.
Verify a leaf-level `@pytest.mark.skip` or `@Disabled` with a reason and a real assertion.
The literal `test.skip(` guards below apply only to JS/TS.
Follow `resources/run-and-heal.md` for disposable activation. Use native results when the CLI is incompatible. Report unavailable evidence only when native verification cannot run or produce per-test results.

**CRITICAL TDD Validation:**

Load the testable `criterionRegistry` from Step 1 or reconstruct it from the saved full registry and unusable IDs. On a mobile stack, take out the `deferred_criteria` from Step 4 before counting leaves, and list each one in the checklist as green-phase work with its unit or component level. For every leaf `test.skip()` title from both worker outputs, extract all tokens matching `\bAC-\d+\b`. Require exactly one token, then require that token to be a member of the registry. Reject titles with zero ids, multiple ids, repeated copies of one id, or an undeclared id. Count mapped leaf titles per criterion across both worker outputs. Require exactly one red-phase leaf for every testable criterion. An id present only on a containing `test.describe()` does not count. Record secondary branches and journeys in the implementation checklist for green-phase automation.

For each criterion's primary scaffold, verify that the criterion-defining assertion is the first assertion that can fail and directly isolates the exact newly promised status, scalar, or property. Broad object, schema, and secondary assertions must follow it. An API setup call to an unimplemented endpoint must remain opaque before this assertion: no body parsing, result branching, explicit throw, status assertion, or cleanup-data derivation. In E2E scaffolds the criterion assertion must also be the first potentially failing operation and must own the complete browser journey. For a state-transition criterion, verify that the primary scaffold exercises the transition-bearing branch and directly asserts the newly promised state.

Use this title guard as written:

```javascript
const declaredIds = new Set(criterionRegistry.map(({ id }) => id));
const ids = title.match(/\bAC-\d+\b/g) ?? [];
if (ids.length !== 1 || !declaredIds.has(ids[0])) {
  throw new Error(`ATDD ERROR: leaf title must carry exactly one declared criterion id: ${title}`);
}
```

**Check JS/TS API tests:**

Filter by the saved suite map. Check native files separately using their own markers above.

```javascript
apiTestsOutput.tests
  .filter((test) => /\.[cm]?[jt]sx?$/.test(test.file))
  .forEach((test) => {
    // Verify test.skip() is present
    if (!test.content.includes('test.skip(')) {
      throw new Error(`ATDD ERROR: ${test.file} missing test.skip() - tests MUST be skipped in red phase!`);
    }

    // Verify not placeholder assertions
    if (test.content.includes('expect(true).toBe(true)')) {
      throw new Error(`ATDD ERROR: ${test.file} has placeholder assertions - must assert EXPECTED behavior!`);
    }

    // Verify expected_to_fail flag
    if (!test.expected_to_fail) {
      throw new Error(`ATDD ERROR: ${test.file} not marked as expected_to_fail!`);
    }
  });
```

**Check E2E tests:**

```javascript
e2eTestsOutput.tests.forEach((test) => {
  // Same validation as API tests
  if (!test.content.includes('test.skip(')) {
    throw new Error(`ATDD ERROR: ${test.file} missing test.skip() - tests MUST be skipped in red phase!`);
  }

  if (test.content.includes('expect(true).toBe(true)')) {
    throw new Error(`ATDD ERROR: ${test.file} has placeholder assertions!`);
  }

  if (!test.expected_to_fail) {
    throw new Error(`ATDD ERROR: ${test.file} not marked as expected_to_fail!`);
  }
});
```

**If validation passes:**

```text
✅ TDD Red Phase Validation: PASS
- All tests use their runner’s leaf skip marker
- Every leaf test maps to exactly one testable acceptance criterion
- Each testable criterion has exactly one red-phase leaf scaffold, or a `deferred_criteria` entry on a mobile stack
- Each primary scaffold reaches a direct, exact criterion-defining assertion first
- All tests assert expected behavior (not placeholders)
- All tests marked as expected_to_fail
```

---

### 3. Write All Test Files to Disk

**Write API test files:**

```javascript
apiTestsOutput.tests.forEach((test) => {
  fs.writeFileSync(test.file, test.content, 'utf8');
  console.log(`✅ Created (RED): ${test.file}`);
});
```

**Write E2E test files:**

```javascript
e2eTestsOutput.tests.forEach((test) => {
  fs.writeFileSync(test.file, test.content, 'utf8');
  console.log(`✅ Created (RED): ${test.file}`);
});
```

---

### 4. Aggregate Fixture Needs

For each entry in `fixturesBySuite`, use `suiteContexts.get(suiteId)` to select the runner and settings. Generate each name once within that suite.

---

### 5. Generate Fixture Infrastructure

**Create fixtures needed by ATDD tests:**
(Similar to automate workflow, but may be simpler for ATDD since feature not implemented)

Use each file’s `suiteByFile` entry to apply its suite’s settings independently.
For Python or Java API files, reuse the suite's pytest fixtures or JUnit extensions.
Verify native imports and collect deviations from the API worker.
Skip both TypeScript fixture templates for those files.
Apply the following fixture rules only to JS/TS Playwright Test.

**If `use_playwright_utils` is `true` (the default), the merged-fixtures file is not optional.** Per `playwright-utils-mandate.md`. Both workers generated specs importing `test` from `../support/merged-fixtures`. If that file does not exist, every scaffold fails to resolve at green time. Create it here.

```typescript
// {test_dir}/support/merged-fixtures.ts
import { mergeTests } from '@playwright/test';
import { log } from '@seontechnologies/playwright-utils';
import { test as apiRequestFixture } from '@seontechnologies/playwright-utils/api-request/fixtures';
import { test as interceptFixture } from '@seontechnologies/playwright-utils/intercept-network-call/fixtures';
import { test as networkErrorFixture } from '@seontechnologies/playwright-utils/network-error-monitor/fixtures';
import { test as recurseFixture } from '@seontechnologies/playwright-utils/recurse/fixtures';

export const test = mergeTests(apiRequestFixture, interceptFixture, networkErrorFixture, recurseFixture);

export { expect } from '@playwright/test';
export { log };
```

Merge in the project's auth fixture (`setAuthProvider` + `createAuthFixtures()`, per `auth-session.md`) when the story's criteria describe authenticated behavior. If the project has no auth endpoint to point at, leave the auth fixture out and list the missing wiring in the ATDD checklist so it lands before green phase, rather than emitting a form-driven login fixture.

If `{test_dir}/support/merged-fixtures.ts` already exists, extend the existing `mergeTests` call instead of replacing the file.

**Minimal data fixtures for TDD red phase:**

```typescript
// {test_dir}/support/factories.ts
import { faker } from '@faker-js/faker';

export const registrationPayload = (overrides = {}) => ({
  email: faker.internet.email(),
  password: 'SecurePass123!',
  ...overrides,
});
```

**When `use_playwright_utils` is `false`**, generate the simpler vanilla shape:

```typescript
// tests/fixtures/test-data.ts
export const testUserData = {
  email: 'test@example.com',
  password: 'SecurePass123!',
};
```

Note: More complete fixtures will be needed when moving to green phase.

**Playwright Utils deviation roll-up:** collect `playwright_utils_deviations` from both worker outputs. Carry any entries into the ATDD checklist under a `Playwright Utils deviations` heading with file, line, and reason, so the developer sees them before un-skipping.

---

### 6. Generate ATDD Checklist

**Create ATDD checklist document:**

Fill the activation steps per generated file using the project’s actual command and selector.
For JS/TS remove `.skip` and the adjacent comment with its temporary reason, then use the configured runner.
For pytest remove `@pytest.mark.skip` and the temporary comment, preserve the docstring and run `python -m pytest path/to/test_file.py::test_name`.
For JUnit remove `@Disabled` and the temporary comment, retain `@DisplayName` and run `./gradlew test --tests Class.method` or `./mvnw -Dtest=Class#method test`.
Omit paths for roles with zero files.

```markdown
# ATDD Checklist: [Story Name]

## TDD Red Phase (Current)

✅ Red-phase test scaffolds generated

- API Tests: {api_test_count} tests (all skipped)
- E2E Tests: {e2e_test_count} tests (all skipped)

## Acceptance Criteria Coverage

{list all acceptance criteria with test coverage}

## Next Steps (Task-by-Task Activation)

During implementation of each task:

1. {activation instruction for this leaf and runner}
2. Run `{scoped_test_command}`
3. Verify the activated test fails first, then passes after implementation (green phase)
4. If any activated tests still fail unexpectedly:
   - Either fix implementation (feature bug)
   - Or fix test (test bug)
5. Commit passing tests

## Implementation Guidance

Feature endpoints to implement:
{list endpoints from API tests}

UI components to implement:
{list UI flows from E2E tests}
```

When `unusableCriteria` is nonempty, include a `## Unusable criteria` section in `checklistContent`. Use one bullet per row in source order, in the form `- AC-n: criterion text | Reason: explanation`. Copy the text and reason from the checkpoint, collapsing whitespace so the bullet fits on one line. Keep these criteria in the original story and the full checkpoint registry. The checklist records a gap and provides no coverage evidence for it.

**Save checklist:**

`{outputFile}` already holds this run's frontmatter and working notes from Steps 1-3. The checklist becomes the document body: replace everything below the frontmatter with `checklistContent`, and keep the frontmatter block (`runScope`, `runKey`, `workflowStatus`, `stepsCompleted`, and the story fields) exactly as this run wrote it. Save Progress below then updates the frontmatter for this step.

```javascript
// The checklist this run is bound to: Step 1's path, or the exact path Resume selected.
const outputFile = `{atddChecklistPath}`;
const existing = fs.readFileSync(outputFile, 'utf8');
const frontmatter = existing.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/)?.[0];
if (!frontmatter) {
  throw new Error(
    `ATDD ERROR: ${outputFile} has no frontmatter from Step 1; re-run from Step 1 so the checklist carries runScope and runKey.`,
  );
}
fs.writeFileSync(outputFile, `${frontmatter}\n${checklistContent}`, 'utf8');
```

The file only ever holds this run's work: Step 1 replaced any earlier checklist for this story, and checklists for other stories live under their own filenames. Write only to the bound `{atddChecklistPath}`; never rebuild the path from `story_key`, so a resumed checklist at another path is the one updated.

**If the story is a v6 story file and `{story_file}` exists and is writable, attempt to link artifacts back into the story.** Never write to a v7 leaf file, plan or `tickets.toml`; for a v7 ticket the completion summary hands these paths to the builder instead:

- Add or update a `### ATDD Artifacts` subsection under `## Dev Notes`
- Record:
  - `Checklist: {atddChecklistPath}`
  - `API tests: {api_test_file_path}` when present
  - `E2E tests: {e2e_test_file_path}` when present
  - `Component tests: {component_test_file_path}` when present
- Preserve all other story content verbatim
- The checklist template already contains the manual handoff instructions if story linking is not possible
- If the story file cannot be updated safely, continue without failing the workflow and keep the checklist's manual handoff instructions intact

---

### 7. Calculate Summary Statistics

**Aggregate test counts:**

```javascript
const resolvedMode = subagentContext?.execution?.resolvedMode; // Provided by Step 4's orchestration context
const subagentExecutionLabel =
  resolvedMode === 'sequential'
    ? 'SEQUENTIAL (API → E2E)'
    : resolvedMode === 'agent-team'
      ? 'AGENT-TEAM (API + E2E)'
      : resolvedMode === 'subagent'
        ? 'SUBAGENT (API + E2E)'
        : 'PARALLEL (API + E2E)';
const performanceGainLabel =
  resolvedMode === 'sequential'
    ? 'baseline (no parallel speedup)'
    : resolvedMode === 'agent-team' || resolvedMode === 'subagent'
      ? '~50% faster than sequential'
      : 'mode-dependent';

const summary = {
  tdd_phase: 'RED',
  total_tests: apiTestsOutput.test_count + e2eTestsOutput.test_count,
  api_tests: apiTestsOutput.test_count,
  e2e_tests: e2eTestsOutput.test_count,
  all_tests_skipped: true,
  expected_to_fail: true,
  fixtures_created: [...fixturesBySuite.values()].reduce((sum, names) => sum + names.size, 0),
  acceptance_criteria_covered: [
    ...apiTestsOutput.tests.flatMap((t) => t.acceptance_criteria_covered),
    ...e2eTestsOutput.tests.flatMap((t) => t.acceptance_criteria_covered),
  ],
  knowledge_fragments_used: [...apiTestsOutput.knowledge_fragments_used, ...e2eTestsOutput.knowledge_fragments_used],
  subagent_execution: subagentExecutionLabel,
  performance_gain: performanceGainLabel,
};
```

**Store summary for Step 5:**

```javascript
fs.writeFileSync('/tmp/tea-atdd-summary-{run_key}-{{timestamp}}.json', JSON.stringify(summary, null, 2), 'utf8');
```

---

## OUTPUT SUMMARY

Display to user:

```text
✅ ATDD Test Generation Complete (TDD RED PHASE)

🔴 TDD Red Phase: Test Scaffolds Generated

📊 Summary:
- Total Tests: {total_tests} (all marked for their runner)
  - API Tests: {api_tests} (RED)
  - E2E Tests: {e2e_tests} (RED)
- Fixtures Created: {fixtures_created}
- Activated tests will FAIL until feature is implemented

✅ Acceptance Criteria Coverage:
{list all covered criteria}

🚀 Performance: {performance_gain}

📂 Generated Files:
- {generated API paths and native markers}
- tests/e2e/[feature].spec.ts (with test.skip())
- tests/fixtures/test-data.ts
- {atddChecklistPath}

📝 Next Steps:
1. Link ATDD artifacts into the story file if available
2. Implement the feature
3. Follow the runner-specific activation instructions for the current task
4. Run activated tests → verify they FAIL before implementation, then PASS after implementation
5. Commit passing tests

✅ Ready for validation (Step 5 - verify red-phase scaffolds and handoff metadata)
```

---

## EXIT CONDITION

Proceed to Step 5 when:

- ✅ All test files written to disk (API + E2E)
- ✅ All leaves verified to have their native skip marker
- ✅ All fixtures created
- ✅ ATDD checklist generated
- ✅ Summary statistics calculated and saved
- ✅ Output displayed to user

---

### 8. Save Progress

**Save this step's accumulated work to `{outputFile}`.**

`{outputFile}` exists: Step 1 created it for this run, and section 6 wrote the checklist body into it. Update its frontmatter:

- Leave `runScope` and `runKey` exactly as step 1 wrote them
- Set `workflowStatus: 'in-progress'`
- Add `'step-04c-aggregate'` to `stepsCompleted` array (only if not already present)
- Set `lastStep: 'step-04c-aggregate'`
- Set `lastSaved: '{date}'`
- Set `storyId` to `{story_id}`
- Set `storyKey` to `{story_key}`
- Set `storyFile` to `{story_file}`
- Set `ticketRef` to `{ticket_ref}`
- Set `atddChecklistPath` to `{outputFile}`
- Set `generatedTestFiles` deterministically to the list of present test paths in this order: API, E2E, Component (omit blanks / N/A values)

The checklist written in section 6 is this step's output. Do not append a second copy of it.

Load next step: `{nextStepFile}`

---

## 🚨 SYSTEM SUCCESS/FAILURE METRICS:

### ✅ SUCCESS:

- Both subagents succeeded
- All tests have their native skip marker (TDD red phase compliant)
- All tests assert expected behavior (not placeholders)
- All test files written to disk
- ATDD checklist generated
- Story metadata and handoff paths captured in checklist frontmatter

### ❌ SYSTEM FAILURE:

- One or both subagents failed
- Tests missing their native skip marker (would break CI)
- Tests have placeholder assertions
- Test files not written to disk
- ATDD checklist missing

**Master Rule:** TDD RED PHASE requires ALL tests to use their native skip marker and assert expected behavior.
