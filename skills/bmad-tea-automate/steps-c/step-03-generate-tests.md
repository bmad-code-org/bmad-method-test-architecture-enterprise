---
name: 'step-03-generate-tests'
description: 'Orchestrate adaptive test generation (agent-team, subagent, or sequential)'
nextStepFile: '{skill-root}/steps-c/step-03c-aggregate.md'
---

# Step 3: Orchestrate Adaptive Test Generation

## STEP GOAL

Select execution mode deterministically, then generate tests using agent-team, subagent, or sequential execution while preserving the same output contract. Worker selection depends on `{detected_stack}`.

## MANDATORY EXECUTION RULES

- 📖 Read the entire step file before acting
- ✅ Speak in `{communication_language}`
- ✅ Resolve execution mode from config (`tea_execution_mode`, `tea_capability_probe`)
- ✅ Apply fallback rules deterministically when requested mode is unsupported
- ✅ Preserve output schema and temp file naming across all modes
- ❌ Do NOT skip capability checks when probing is enabled
- ❌ Do NOT change output paths or JSON schema by mode

---

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Wait for subagent outputs
- 📖 Load the next step only when instructed

## CONTEXT BOUNDARIES:

- Available context: config, coverage plan from Step 2, knowledge fragments
- Focus: orchestration only (mode selection + worker dispatch)
- Limits: do not generate tests directly (delegate to worker steps)
- Dependencies: Step 2 outputs (coverage plan, target features)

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

**Prepare input context for subagents:**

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
  config: {
    use_pactjs_utils: parseBooleanFlag(config.tea_use_pactjs_utils, true),
    pact_mcp: config.tea_pact_mcp,  // "mcp" | "none"
    pact_mcp_reachable: /* from Step 1: the probe result, not the mode. `mcp` alone does not mean the tools are there */,
    pact_fallback_source: /* from Step 1: 'broker' | 'provider-source' | 'openapi' | 'none' */,
    browser_automation: config.tea_browser_automation,  // "auto" | "cli" | "mcp" | "none"
    detected_stack: '{detected_stack}',  // "frontend" | "backend" | "fullstack"
    execution_mode: config.tea_execution_mode || 'auto',  // "auto" | "subagent" | "agent-team" | "sequential"
    capability_probe: parseBooleanFlag(config.tea_capability_probe, true),  // supports booleans and "false"/"true" strings
    provider_endpoint_map: /* from Step 2 coverage plan, if use_pactjs_utils enabled */,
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
    features: suite.assignedCoverage,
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
  subagent: false,
  agentTeam: false,
};

if (probeEnabled) {
  // Probe using runtime-native capability checks or a no-op launch test.
  supports.subagent = runtime.canLaunchSubagents?.() === true;
  supports.agentTeam = runtime.canLaunchAgentTeams?.() === true;
}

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
```

Resolution precedence:

1. Explicit user request in this run (`agent team` => `agent-team`; `subagent` => `subagent`; `sequential`; `auto`)
2. `tea_execution_mode` from config
3. Runtime capability fallback (when probing enabled)

If probing is disabled, honor the requested mode strictly. If that mode cannot be executed at runtime, fail with explicit error instead of silent fallback.

Report selected mode before dispatch:

```text
⚙️ Execution Mode Resolution:
- Requested: {requestedMode}
- Probe Enabled: {probeEnabled}
- Supports agent-team: {supports.agentTeam}
- Supports subagent: {supports.subagent}
- Resolved: {resolvedMode}
```

---

### 3. Subagent Dispatch Matrix

Use Step 2's coverage plan to narrow this stack table before dispatch.
Set `suite.assignedCoverage` to the Step 2 items owned by that module and runner.
Set `apiOnly` when all requested tests are HTTP API tests. In that case launch only A, including in a fullstack checkout.
Save the following decisions in the run context and pass them unchanged to Step 3C for reads, counts, cleanup and reporting.

```javascript
const runE2E = !apiOnly && ['frontend', 'fullstack'].includes(detected_stack);
const runBackend = !apiOnly && ['backend', 'fullstack'].includes(detected_stack);
const runMobile = !apiOnly && detected_stack === 'mobile';
```

**Default dispatch when the scope includes other test levels:**

| `{detected_stack}` | Subagent A (API) | Subagent B (E2E) | Subagent B-backend | Subagent B-mobile |
| ------------------ | ---------------- | ---------------- | ------------------ | ----------------- |
| `frontend`         | Launch           | Launch           | Skip               | Skip              |
| `backend`          | Launch           | Skip             | Launch             | Skip              |
| `fullstack`        | Launch           | Launch           | Launch             | Skip              |
| `mobile`           | Launch           | Skip             | Skip               | Launch            |

Subagent A still launches for `mobile`: a mobile app has an HTTP boundary, and
`mobile-test-strategy.md` puts most coverage below the device level. A run that
generates only device tests has misread the level framework.

### 3A. Runtime-Managed Parallelism

When `resolvedMode` is `agent-team` or `subagent`, let the runtime decide concurrency and scheduling. TEA does not impose an additional worker ceiling.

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
For API-only work, skip browser generation and mark E2E as out of scope.
Apply the following substitution table only to JS/TS Playwright Test.

When a JavaScript/TypeScript worker’s `use_playwright_utils` is `true`, that worker generates in the playwright-utils style by default. `playwright-utils-mandate.md` is the binding rule; pass it in `knowledge_fragments_loaded` and restate it in each worker's dispatch context.

The non-negotiable substitutions:

| Vanilla                                                  | Required instead                                    |
| -------------------------------------------------------- | --------------------------------------------------- |
| `page.route` / `page.waitForResponse` on an app endpoint | `interceptNetworkCall`                              |
| `request.get/post/put/patch/delete`                      | `apiRequest`                                        |
| `page.waitForTimeout`, bare `expect.poll`                | `recurse`                                           |
| `console.log`                                            | `log.info` / `log.step`                             |
| `import { test } from '@playwright/test'` in a spec      | `import { test } from '../support/merged-fixtures'` |

`auth-session`, `network-recorder`, `webhook`, and `burn-in` are recommended rather than required: they need project wiring. Propose them and name the wiring; never silently emit the vanilla equivalent instead.

This contract does not apply to Mobilewright tests (3B-mobile; `mobilewright-tests.md` covers Playwright Utils on a device), Cypress suites, or backend suites in pytest, JUnit, Go test, xUnit, or RSpec.

For JS/TS Playwright Test with `use_playwright_utils` set to `false`, workers follow `fixture-architecture.md` and `network-first.md` for both principle and mechanism.

---

### Contract Test Generation Note

When `use_pactjs_utils` is enabled, the API test generation subagent (step-03a) also generates:

- **Consumer contract tests**: Using `createProviderState` for type-safe provider states
- **Provider verification tests**: Using `buildVerifierOptions` for one-call verifier setup
- **Message contract tests**: Using `buildMessageVerifierOptions` if async/Kafka patterns detected
- **Helper files**: Request filter setup with `createRequestFilter`, shared state constants
- **Provider scrutiny**: Subagent reads provider route handlers, types, and validation schemas before generating each interaction (see `contract-testing.md` Provider Scrutiny Protocol)

When `pact_mcp` is `"mcp"`, the subagent can use SmartBear MCP tools to fetch existing provider states and generate tests informed by broker data.

---

### 4. Dispatch Worker A: API Test Generation (always)

**Dispatch worker:**

- **Subagent File:** `./step-03a-subagent-api.md`
- **Output File:** `/tmp/tea-automate-api-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(apiSuite)` with only its assigned coverage
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch

**System Action:**

```text
🚀 Launching Subagent A: API Test Generation
📝 Output: /tmp/tea-automate-api-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
⏳ Status: Running...
```

---

### 5. Dispatch Worker B: E2E Test Generation (frontend/fullstack only)

**If `runE2E`:**

**Dispatch worker:**

- **Subagent File:** `./step-03b-subagent-e2e.md`
- **Output File:** `/tmp/tea-automate-e2e-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(e2eSuite)` with only its assigned coverage
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch

**System Action:**

```text
🚀 Launching Subagent B: E2E Test Generation
📝 Output: /tmp/tea-automate-e2e-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
⏳ Status: Running...
```

**If {detected_stack} is `backend`:** Skip this subagent.

---

### 6. Dispatch Worker B-backend: Backend Test Generation (backend/fullstack only)

**If `runBackend`:**

**Dispatch worker:**

- **Subagent File:** `./step-03b-subagent-backend.md`
- **Output File:** `/tmp/tea-automate-backend-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(backendSuite)` with only its assigned coverage
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch

**System Action:**

```text
🚀 Launching Subagent B-backend: Backend Test Generation
📝 Output: /tmp/tea-automate-backend-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
⏳ Status: Running...
```

**If {detected_stack} is `frontend`:** Skip this subagent.

---

### 6b. Dispatch Worker B-mobile: Mobile Test Generation (mobile only)

**If `runMobile`:**

**Dispatch worker:**

- **Subagent File:** `./step-03b-subagent-mobile.md`
- **Output File:** `/tmp/tea-automate-mobile-tests-${runKey}-${timestamp}.json`
- **Context:** Pass `contextFor(mobileSuite)` with only its assigned coverage
- **Execution:**
  - `agent-team` or `subagent`: launch non-blocking
  - `sequential`: run blocking and wait before next dispatch

**System Action:**

```text
🚀 Launching Subagent B-mobile: Mobile Test Generation
📝 Output: /tmp/tea-automate-mobile-tests-${runKey}-${timestamp}.json
⚙️ Mode: ${resolvedMode}
⏳ Status: Running...
```

**If {detected_stack} is not `mobile`:** Skip this subagent.

---

### 7. Wait for Expected Worker Completion

**If `resolvedMode` is `agent-team` or `subagent`:**

```text
⏳ Waiting for subagents to complete...
  ├── Subagent A (API): Running... ⟳
  ├── Subagent B (E2E): Running... ⟳       [if runE2E]
  ├── Subagent B-backend: Running... ⟳     [if runBackend]
  └── Subagent B-mobile: Running... ⟳      [if mobile]

[... time passes ...]

  ├── Subagent A (API): Complete ✅
  ├── Subagent B (E2E): Complete ✅         [if runE2E]
  └── Subagent B-backend: Complete ✅       [if runBackend]

✅ All subagents completed successfully!
```

**If `resolvedMode` is `sequential`:**

```text
✅ Sequential mode: each worker already completed during dispatch.
```

**Verify outputs exist (based on the dispatch plan):**

```javascript
const apiOutputExists = fs.existsSync(`/tmp/tea-automate-api-tests-${runKey}-${timestamp}.json`);

// Check each dispatched role
if (runE2E) {
  const e2eOutputExists = fs.existsSync(`/tmp/tea-automate-e2e-tests-${runKey}-${timestamp}.json`);
  if (!e2eOutputExists) throw new Error('E2E subagent output missing!');
}
if (runBackend) {
  const backendOutputExists = fs.existsSync(`/tmp/tea-automate-backend-tests-${runKey}-${timestamp}.json`);
  if (!backendOutputExists) throw new Error('Backend subagent output missing!');
}
if (runMobile) {
  const mobileOutputExists = fs.existsSync(`/tmp/tea-automate-mobile-tests-${runKey}-${timestamp}.json`);
  if (!mobileOutputExists) throw new Error('Mobile subagent output missing!');
}
if (!apiOutputExists) throw new Error('API subagent output missing!');
```

---

### Subagent Output Schema Contract

The aggregate step expects both outputs to include `success`, but the payload shapes are intentionally different:

- `step-03b-subagent-e2e.md` output includes `success`, `subagent`, `tests`, `fixture_needs`, `knowledge_fragments_used`, `test_count`, and `summary`.
- `step-03b-subagent-backend.md` output includes `success`, `subagent`, `subagentType`, `testsGenerated`, `coverageSummary` (with `fixtureNeeds`), `status`, `knowledge_fragments_used`, and `summary`.
- `step-03b-subagent-mobile.md` output includes `success` (required boolean), follows the backend shape (`subagentType`, `testsGenerated`, `coverageSummary`), and adds a `level` field per generated file (`device-flow`, `support`, `unit`, `component`) plus `assumptions`. Support files are counted separately from device tests, so never sum them into a test count.

The aggregate step reads only the dispatched roles’ outputs and must use the matching schema per subagent type.

---

### 8. Execution Report

**Display performance metrics:**

```text
🚀 Performance Report:
- Execution Mode: {resolvedMode}
- Stack Type: {detected_stack}
- API Test Generation: ~X minutes
- E2E Test Generation: ~Y minutes       [if runE2E]
- Backend Test Generation: ~Z minutes    [if runBackend]
- Mobile Test Generation: ~Z minutes      [if mobile]
- Total Elapsed: ~mode-dependent
- Parallel Gain: ~40-70% faster when mode is subagent/agent-team
```

---

### 9. Proceed to Aggregation

**Load aggregation step:**
Load next step: `{nextStepFile}`

The aggregation step (3C) will:

- Read all subagent outputs (based on the dispatch plan)
- Write all test files to disk
- Generate shared fixtures and helpers
- Calculate summary statistics

---

## EXIT CONDITION

Proceed to Step 3C (Aggregation) when:

- ✅ Subagent A (API tests) completed successfully
- ✅ Subagent B (E2E tests) completed successfully [if runE2E]
- ✅ Subagent B-backend (Backend tests) completed successfully [if runBackend]
- ✅ Subagent B-mobile (Mobile tests) completed successfully [if mobile]
- ✅ All expected output files exist and are valid JSON
- ✅ Execution metrics displayed

**Do NOT proceed if:**

- ❌ Any launched subagent failed
- ❌ Output files missing or corrupted
- ❌ Timeout occurred (parallel mode only)

---

## 🚨 SYSTEM SUCCESS/FAILURE METRICS:

### ✅ SUCCESS:

- All required subagents launched successfully (based on the dispatch plan)
- All required worker steps completed without errors
- Output files generated and valid
- Fallback behavior respected configuration and capability probe rules

### ❌ SYSTEM FAILURE:

- Failed to launch subagents
- One or more subagents failed
- Output files missing or invalid
- Unsupported requested mode with probing disabled

**Master Rule:** Deterministic mode selection + stable output contract. Use the best supported mode, then aggregate normally.
