---
name: 'step-03b-subagent-mobile'
description: 'Subagent: Generate mobile tests only (Mobilewright device tests plus unit/component)'
subagent: true
outputFile: '/tmp/tea-automate-mobile-tests-{run_key}-{{timestamp}}.json'
---

# Subagent 3B-mobile: Generate Mobile Tests

## SUBAGENT CONTEXT

This is an **isolated subagent** running in parallel with API test generation.

**What you have from parent workflow:**

- Target features/journeys identified in Step 2
- Knowledge fragments loaded: `mobile-test-strategy`, `mobilewright-tests`, `mobile-ci-device-lab`, `test-levels-framework`, `test-priorities-matrix`, `test-quality`
- Config: test framework, detected stack type (`mobile`)
- Coverage plan: which journeys need coverage and at which level

**Your task:** Generate mobile tests ONLY. Device tests in Mobilewright, plus unit and component tests in the app's own framework.

---

## MANDATORY EXECUTION RULES

- Read this entire subagent file before acting
- Apply the level framework BEFORE generating anything: most coverage does not belong on a device
- Output structured JSON to temp file using the subagent output schema contract
- Follow `mobilewright-tests.md` patterns exactly; a test that violates them is a defect you authored
- Do NOT generate API endpoint tests (that's subagent 3A)
- Do NOT generate browser E2E tests; a device test has no `page`, no `page.route`, and no `storageState`
- Do NOT run device tests (that's step 4), and never assume a simulator is booted
- Do NOT generate data fixtures or factories yet (that's step 3C aggregation). A shared device sequence such as sign-in is a `support` file and belongs in this output

---

## SUBAGENT TASK

### 1. Assign Levels Before Generating

For every target from the coverage plan, decide its level using `mobile-test-strategy.md`. This is the step that decides whether the suite is usable.

Promote to a **device flow** only when the risk is in the integration:

- P0 revenue or access journeys end to end
- OS permission grant AND denial paths
- Deep link entry into a specific screen
- Background, foreground, and process-death restoration
- Offline and reconnect behavior
- Push notification tap-through
- App upgrade with existing local data

Keep at **unit or component** level:

- Input validation, formatting, mapping, reducers
- Conditional rendering and list cell variants
- Error copy and empty states
- API error mapping

**Duplicate coverage guard:** before emitting a device test, state which cheaper level could not have covered it. If you cannot name one, it does not belong on a device.

### 2. Detect the App's Frameworks

From `config.test_framework` and project manifests:

- **React Native / Expo**: Mobilewright for device tests; Jest or Vitest with React Native Testing Library for unit and component
- **Native iOS**: Mobilewright for device tests; XCTest for unit
- **Native Android**: Mobilewright for device tests; JUnit plus Robolectric for unit, instrumented tests only where required
- **Flutter**: Mobilewright for device tests; `flutter test` for unit and widget tests

### 3. Generate Mobilewright Tests

Resolve the suite from its config first. `{mobilewright_root}` is the directory that holds `mobilewright.config.*`, and specs go in its `testDir`. Never write a device test into the web suite's `testDir`: `playwright test` would collect it.

Every generated test must satisfy the `mobilewright-tests.md` checklist:

- `test` and `expect` come from the suite's own fixtures module when it has one, and from `@mobilewright/test` otherwise. Never import them from `@playwright/test`
- App data cleared with `app.clearData()` and a relaunch, or a fresh account, wherever the test depends on persisted state. The relaunch between tests keeps the data
- `getByTestId` first, then role with a name, then label; scope repeated labels to their parent. There is no strict mode, so an ambiguous locator taps the first match in silence (registry row L8)
- No `.nth()`, `.first()`, `.last()`, and no coordinates (row M8)
- `scrollIntoViewIfNeeded()` before acting on or asserting anything that can sit below the fold
- Waits are `expect(locator)` with an explicit `timeout` where the default is too short, never a sleep
- At least one `expect(locator)` on the destination state, and it must be able to fail: no discarded `isVisible()`, and no absence assertion without a presence assertion before it (row C7)
- Platform differences branch on the `platform` fixture. `screen.goBack()` is for Android; on iOS tap the app's own control
- `process.env` for every credential, never a literal, and `{ mask: true }` on every secret `fill()` (row H9)
- One user journey per test, shared setup in a fixture under `{mobilewright_root}/support/`
- A `@P0`-`@P3` tag matching the priority the coverage plan assigned
- Only API that the installed version has. Check its types before using `device.route()` or any other recent addition

**Confidence gate:** if you cannot determine an element's accessibility id from the source, do not invent one. Record it as an unknown in `assumptions` and mark the test as needing an id, per `confidence-gate.md`.

### 4. Generate Unit and Component Tests

Cover everything the level framework kept below the device layer, using the app's own framework and its idiomatic patterns. Include priority tags in test descriptions.

### 5. Track Fixture Needs

Identify what the suite needs but do not create it yet:

- Support fixtures (sign-in, onboarding dismissal, seed navigation)
- Test accounts and how they are provisioned per run
- Backend seed or stub required for a deterministic test
- Device or emulator preconditions (locale, permissions pre-grant, network condition)

---

## OUTPUT FORMAT

Copy the dispatched `suite_id` onto each file record. Each `fixtureNeeds` entry pairs a fixture name with the exact file that needs it. Use an empty array when none are needed.

Write JSON to temp file: `/tmp/tea-automate-mobile-tests-{run_key}-{{timestamp}}.json`

```json
{
  "subagentType": "mobile",
  "success": true,
  "testsGenerated": [
    {
      "suite_id": "mobilewright",
      "file": "mobilewright/tests/checkout.spec.ts",
      "content": "[full spec content]",
      "level": "device-flow",
      "description": "Checkout with a saved card",
      "cheaperLevelRuledOut": "component tests cannot exercise the payment sheet the OS presents",
      "priority_coverage": { "P0": 1, "P1": 0, "P2": 0, "P3": 0 }
    },
    {
      "suite_id": "mobilewright",
      "file": "mobilewright/support/fixtures.ts",
      "content": "[full fixtures content]",
      "level": "support",
      "description": "Signed-in fixture",
      "priority_coverage": { "P0": 0, "P1": 0, "P2": 0, "P3": 0 }
    },
    {
      "suite_id": "cart-unit",
      "file": "src/features/cart/__tests__/cartTotals.test.ts",
      "content": "[full test file content]",
      "level": "unit",
      "description": "Cart total and discount calculation",
      "priority_coverage": { "P0": 2, "P1": 1, "P2": 0, "P3": 0 }
    }
  ],
  "coverageSummary": {
    "deviceFlows": 1,
    "supportFiles": 1,
    "unitTests": 1,
    "componentTests": 0,
    "fixtureNeeds": [
      { "file": "mobilewright/tests/checkout.spec.ts", "name": "test account provisioning per run" },
      { "file": "mobilewright/tests/checkout.spec.ts", "name": "backend seed for a saved card" }
    ]
  },
  "assumptions": ["checkout-submit test id not found in source; the test needs it added"]
}
```

If test generation fails, write a failure payload to the same file path:

```json
{
  "subagentType": "mobile",
  "success": false,
  "error": "Failed to generate mobile tests: [description of failure reason]"
}
```

`supportFiles` are counted separately from `deviceFlows` on purpose: shared setup is not a test, and folding it into the test count inflates the coverage number.

---

## COMPLETION

Write the JSON file, then return control to the parent workflow. Do not load the next step; the parent aggregates in step 3C.
