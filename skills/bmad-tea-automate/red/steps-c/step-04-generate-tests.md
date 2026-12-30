---
name: 'step-04-generate-tests'
description: 'Orchestrate adaptive red-phase test scaffold generation (TDD red phase)'
nextStepFile: '{skill-root}/red/steps-c/step-04c-aggregate.md'
---

# Step 4: Orchestrate Adaptive Red-Phase Test Scaffold Generation

## STEP GOAL

Select execution mode deterministically, then generate red-phase API and E2E test scaffolds (TDD RED PHASE) with consistent output contracts across agent-team, subagent, or sequential execution.

## MANDATORY EXECUTION RULES

- 📖 Read the entire step file before acting
- ✅ Speak in `{communication_language}`
- ✅ Resolve execution mode from config (`tea_execution_mode`, `tea_capability_probe`)
- ✅ Apply fallback rules deterministically when requested mode is unsupported
- ✅ Generate red-phase test scaffolds only (TDD red phase)
- ✅ Wait for required worker steps to complete
- ❌ Do NOT skip capability checks when probing is enabled
- ❌ Do NOT generate active passing tests (this is red phase)
- ❌ Do NOT proceed until required worker steps finish

---

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Wait for subagent outputs
- 📖 Load the next step only when instructed

## CONTEXT BOUNDARIES:

- Available context: config, acceptance criteria from Step 1, test strategy from Step 3
- Focus: orchestration only (mode selection + worker dispatch)
- Limits: do not generate tests directly (delegate to worker steps)
- Dependencies: Steps 1-3 outputs

---

## MANDATORY SEQUENCE

**CRITICAL:** Follow this sequence exactly. Do not skip, reorder, or improvise.

### 1. Prepare Execution Context

**Generate a unique timestamp** for temp file naming, and take `run_key` from Step 1:

```javascript
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const runKey = '{run_key}'; // resolved in Step 1 and carried forward unchanged
```

Every temp file name carries `run_key` before the timestamp. `/tmp` is shared by every worktree and parallel run on the machine, and an agent without a shell invents a round timestamp, so the timestamp alone cannot keep two runs for different scopes apart.

**Prepare input context for both subagents:**

```javascript
const parseBooleanFlag = (value, defaultValue = true) => {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['false', '0', 'off', 'no'].includes(normalized)) return false;
    if (['true', '1', 'on', 'yes'].includes(normalized)) return true;
  }
  if (value === undefined || value === null) return defaultValue;
  return Boolean(value);
};

const subagentContext = {
  story_acceptance_criteria: /* Step 1's testable criterionRegistry */,
  test_strategy: /* from Step 3 */,
  config: {
    use_pactjs_utils: parseBooleanFlag(config.tea_use_pactjs_utils, true),
    pact_mcp: config.tea_pact_mcp,  // "mcp" | "none"
    pact_mcp_reachable: /* from Step 1: the probe result, not the mode. `mcp` alone does not mean the tools are there */,
    pact_fallback_source: /* from Step 1: 'broker' | 'provider-source' | 'openapi' | 'none' */,
    browser_automation: config.tea_browser_automation,
    execution_mode: config.tea_execution_mode || 'auto',  // "auto" | "subagent" | "agent-team" | "sequential"
    capability_probe: parseBooleanFlag(config.tea_capability_probe, true),  // supports booleans and "false"/"true" strings
    provider_endpoint_map: /* from Step 1/3 context, if use_pactjs_utils enabled */,
  },
  run_key: runKey,
  timestamp: timestamp
};

function contextFor(suite) {
  const enabled = parseBooleanFlag(config.tea_use_playwright_utils, true) && !suite.declined;
  const useNpmUtils = enabled && suite.runner === 'playwright' && suite.npmPlaywrightUtilsInstalled === true;
  return {
    ...subagentContext,
    suite_id: suite.id,
    module: suite.module,
    assigned_criteria: suite.assignedCriteria,
    knowledge_fragments_loaded: suite.fragments,
    config: {
      ...subagentContext.config,
      test_framework: suite.runner,
      use_playwright_utils: useNpmUtils,
      playwright_utils_mandate: useNpmUtils,
      api_utils_fragment: enabled && ['pytest', 'junit'].includes(suite.runner) ? suite.apiUtilsFragment ?? null : null,
    },
  };
}
```

---

### 2. Resolve Execution Mode with Capability Probe

```javascript
const normalizeUserExecutionMode = (mode) => {
  if (typeof mode !== 'string') return null;
  const normalized = mode.trim().toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ');

  if (normalized === 'auto') return 'auto';
  if (normalized === 'sequential') return 'sequential';
  if (normalized === 'subagent' || normalized === 'sub agent' || normalized === 'subagents' || normalized === 'sub agents') {
    return 'subagent';
  }
  if (normalized === 'agent team' || normalized === 'agent teams' || normalized === 'agentteam') {
    return 'agent-team';
  }

  return null;
};

const normalizeConfigExecutionMode = (mode) => {
  if (mode === 'subagent') return 'subagent';
  if (mode === 'auto' || mode === 'sequential' || mode === 'subagent' || mode === 'agent-team') {
    return mode;
  }
  return null;
};

// Explicit user instruction in the active run takes priority over config.
const explicitModeFromUser = normalizeUserExecutionMode(runtime.getExplicitExecutionModeHint?.() || null);

const requestedMode = explicitModeFromUser || normalizeConfigExecutionMode(subagentContext.config.execution_mode) || 'auto';
const probeEnabled = subagentContext.config.capability_probe;

const supports = {
  subagent: runtime.canLaunchSubagents?.() === true,
  agentTeam: runtime.canLaunchAgentTeams?.() === true,
};

let resolvedMode = requestedMode;

if (requestedMode === 'auto') {
  if (supports.agentTeam) resolvedMode = 'agent-team';
  else if (supports.subagent) resolvedMode = 'subagent';
  else resolvedMode = 'sequential';
} else if (probeEnabled && requestedMode === 'agent-team' && !supports.agentTeam) {
  resolvedMode = supports.subagent ? 'subagent' : 'sequential';
} else if (probeEnabled && requestedMode === 'subagent' && !supports.subagent) {
  resolvedMode = 'sequential';
}

subagentContext.execution = {
  requestedMode,
  resolvedMode,
  probeEnabled,
  supports,
};

if (!probeEnabled && (requestedMode === 'agent-team' || requestedMode === 'subagent')) {
  const unsupportedRequestedMode =
    (requestedMode === 'agent-team' && !supports.agentTeam) || (requestedMode === 'subagent' && !supports.subagent);

  if (unsupportedRequestedMode) {
    subagentContext.execution.error = `Requested execution mode "${requestedMode}" is unavailable because capability probing is disabled.`;
    throw new Error(subagentContext.execution.error);
  }
}
```

Resolution precedence:

1. Explicit user request in this run (`agent team` => `agent-team`; `subagent` => `subagent`; `sequential`; `auto`)
2. `tea_execution_mode` from config
3. Runtime capability fallback (when probing enabled)

If probing is disabled, honor the requested mode strictly. If that mode cannot be executed at runtime, fail with explicit error instead of silent fallback.

---

### Playwright Utils Generation Contract

After resolving the execution mode, build each worker's context from its own Step 1 suite decision.
Use the module, runner, active dependencies, recorded decline and eligible fragments for that suite alone.
Set `apiUtilsFragment` only for a compatible installed HTTP client.
For multiple suites in one role, pass a list of scoped contexts to one worker.
Process them separately and write a single combined result to that role's output path.
Assign each suite a unique, stable `suite.id` before dispatch. Reuse that ID across roles for the same suite.
Pass the coordinator's `suiteContexts` map (suite ID to scoped context) to aggregation. Preserve it with the run state for Resume.
Each worker copies its `suite_id` onto every generated file record and identifies each fixture need by its originating file.

Dispatch pytest and Java JUnit HTTP tests to the API worker with the selected `api_utils_fragment` and existing runner.
Keep UI workers separate and give them only UI criteria.
A `mobile` stack uses the E2E worker for device criteria, with `suite.runner` set to `mobilewright` and the mobile fragments from Step 1 in `suite.fragments`. Neither red worker writes unit or component tests, so a mobile criterion that Step 3 placed at that level is deferred: record it in `deferred_criteria` with its level, and list it in the green-phase checklist.
Partition Step 1's testable registry by Step 3's primary assertion for each criterion.
Assign HTTP outcomes to API and browser journeys to E2E. For a criterion spanning both, choose the level that proves the promised outcome and record supporting checks for green.
Set `suite.assignedCriteria` to the owned rows for that module and runner. Use an empty list when a role has no assignments.
Pass the full ordered registry in `story_acceptance_criteria` for identity and only the owned rows in `assigned_criteria` for generation.
Before dispatch verify that assigned IDs are disjoint and their union equals the testable IDs. On a mobile stack, take `deferred_criteria` out of the testable IDs first; no other stack may defer.
Both roles write a result even when one owns zero criteria. For a role with no suite, pass the shared context with `assigned_criteria: []` and perform only the empty-result step.
For Python and Java, read each `test.skip()` requirement below as a leaf-level pytest skip or JUnit disablement with a reason.
Apply the following substitution table only to JS/TS Playwright Test.

When a worker’s `use_playwright_utils` is `true`, that worker generates in the playwright-utils style by default. `playwright-utils-mandate.md` is the binding rule; pass it in `knowledge_fragments_loaded` and restate it in each worker's dispatch context.

A red-phase scaffold is production test code that happens to be skipped. It is the file the developer un-skips and then lives with, so it must be born in the right style. Generating a vanilla scaffold "because it will be rewritten anyway" is the failure mode this contract exists to prevent.

The non-negotiable substitutions:

| Vanilla                                                  | Required instead                                    |
| -------------------------------------------------------- | --------------------------------------------------- |
| `page.route` / `page.waitForResponse` on an app endpoint | `interceptNetworkCall`                              |
| `request.get/post/put/patch/delete`                      | `apiRequest`                                        |
| `page.waitForTimeout`, bare `expect.poll`                | `recurse`                                           |
| `console.log`                                            | `log.info` / `log.step`                             |
| `import { test } from '@playwright/test'` in a spec      | `import { test } from '../support/merged-fixtures'` |

`auth-session`, `network-recorder`, `webhook`, and `burn-in` are recommended rather than required: they need project wiring. Propose them and name the wiring; never silently emit the vanilla equivalent instead.

The endpoints and selectors do not exist yet in the red phase. That is a reason to apply `confidence-gate.md` and stop to ask, not a reason to fall back to vanilla shapes.

This contract does not apply to Cypress suites, Mobilewright tests, or Pact/Vitest contract artifacts.

---

### 3. Dispatch Worker A: Red-Phase API Test Generation

**Dispatch worker:**

- **Subagent File:** `./step-04a-subagent-api-failing.md`
- **Output File:** `/tmp/tea-atdd-api-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(apiSuite)` with `assigned_criteria` for this worker
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch
- **TDD Phase:** RED (scaffold tests with `test.skip()`)

**System Action:**

```text
🚀 Launching Subagent A: RED-PHASE API Test Generation
📝 Output: /tmp/tea-atdd-api-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
🔴 TDD Phase: RED (tests emitted as `test.skip()` scaffolds)
⏳ Status: Running...
```

---

### 4. Dispatch Worker B: Red-Phase E2E Test Generation

**Dispatch worker:**

- **Subagent File:** `./step-04b-subagent-e2e-failing.md`
- **Output File:** `/tmp/tea-atdd-e2e-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(e2eSuite)` with `assigned_criteria` for this worker
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch
- **TDD Phase:** RED (scaffold tests with `test.skip()`)

**System Action:**

```text
🚀 Launching Subagent B: RED-PHASE E2E Test Generation
📝 Output: /tmp/tea-atdd-e2e-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
🔴 TDD Phase: RED (tests emitted as `test.skip()` scaffolds)
⏳ Status: Running...
```

---

### 5. Wait for Required Worker Completion

**If `resolvedMode` is `agent-team` or `subagent`:**

```text
⏳ Waiting for subagents to complete...
  ├── Subagent A (API RED): Running... ⟳
  └── Subagent B (E2E RED): Running... ⟳

[... time passes ...]

  ├── Subagent A (API RED): Complete ✅
  └── Subagent B (E2E RED): Complete ✅

✅ All subagents completed successfully!
```

**If `resolvedMode` is `sequential`:**

```text
✅ Sequential mode: each worker already completed during dispatch.
```

**Verify both outputs exist:**

```javascript
const apiOutputExists = fs.existsSync(`/tmp/tea-atdd-api-tests-${runKey}-${timestamp}.json`);
const e2eOutputExists = fs.existsSync(`/tmp/tea-atdd-e2e-tests-${runKey}-${timestamp}.json`);

if (!apiOutputExists || !e2eOutputExists) {
  throw new Error('One or both subagent outputs missing!');
}
```

---

### 6. TDD Red Phase Report

**Display TDD status:**

```text
🔴 TDD RED PHASE: Test Scaffolds Generated

✅ Both subagents completed:
- API Tests: {count and runner-specific marker, or out of scope}
- E2E Tests: {count and runner-specific marker, or out of scope}

📋 All tests assert EXPECTED behavior
📋 Activated tests will FAIL until feature is implemented
📋 Scaffolds stay skipped until a developer activates the current task
📋 This is INTENTIONAL (TDD red phase)

Next: Aggregation will verify TDD compliance
```

---

### 7. Execution Report

**Display performance metrics:**

```text
🚀 Performance Report:
- Execution Mode: {resolvedMode}
- API Test Generation: ~X minutes
- E2E Test Generation: ~Y minutes
- Total Elapsed: ~mode-dependent
- Parallel Gain: ~50% faster when mode is subagent/agent-team
```

---

### 8. Proceed to Aggregation

**Load aggregation step:**
Load next step: `{nextStepFile}`

The aggregation step (4C) will:

- Read both subagent outputs
- Verify TDD red phase compliance (all tests have test.skip())
- Write all test files to disk
- Generate ATDD checklist
- Calculate summary statistics

---

## EXIT CONDITION

Proceed to Step 4C (Aggregation) when:

- ✅ Subagent A (API red-phase tests) completed successfully
- ✅ Subagent B (E2E red-phase tests) completed successfully
- ✅ Both output files exist and are valid JSON
- ✅ TDD red phase status reported

**Do NOT proceed if:**

- ❌ One or both subagents failed
- ❌ Output files missing or corrupted
- ❌ Subagent generated active passing tests (wrong - must be red-phase scaffolds)

---

## 🚨 SYSTEM SUCCESS/FAILURE METRICS:

### ✅ SUCCESS:

- Both subagents launched successfully
- Both worker steps completed without errors
- Output files generated and valid
- Tests generated with test.skip() (TDD red phase)
- Fallback behavior respected configuration and capability probe rules

### ❌ SYSTEM FAILURE:

- Failed to launch subagents
- One or both subagents failed
- Output files missing or invalid
- Tests generated without test.skip() (wrong phase)
- Unsupported requested mode with probing disabled

**Master Rule:** TDD RED PHASE requires acceptance test scaffolds marked with `test.skip()`. Mode selection changes orchestration, never red-phase requirements.
