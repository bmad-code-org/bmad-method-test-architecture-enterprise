---
name: 'step-04a-subagent-api-failing'
description: 'Subagent: Generate red-phase API test scaffolds (TDD red phase)'
subagent: true
outputFile: '/tmp/tea-atdd-api-tests-{run_key}-{{timestamp}}.json'
---

# Subagent 4A: Generate Red-Phase API Test Scaffolds (TDD Red Phase)

## SUBAGENT CONTEXT

This is an **isolated subagent** running in parallel with E2E red-phase test generation.

**What you have from parent workflow:**

- `assigned_criteria` for this worker. Generate leaves only for these rows and echo the full ordered `story_acceptance_criteria` as `criterion_registry`.
- Story acceptance criterion registry from Step 1, including preserved supplied ids and deterministic ids for unnamed criteria
- Test strategy and scenarios from Step 3
- Knowledge fragments selected for this suite in Step 1, including `api_utils_fragment` when available
- Config: test framework, `use_playwright_utils` (JS/TS gate resolved by the coordinator), Pact.js Utils enabled/disabled (`use_pactjs_utils`), Pact MCP mode (`pact_mcp`)
- Provider Endpoint Map (if `use_pactjs_utils` enabled and provider source accessible)

If all assigned lists are empty, write the normal output file at `/tmp/tea-atdd-api-tests-{run_key}-{{timestamp}}.json` with this result and stop before generating fixtures or tests.

```javascript
const emptyResult = {
  success: true,
  subagent: 'atdd-api-tests',
  criterion_registry: story_acceptance_criteria,
  tests: [],
  fixture_needs: [],
  knowledge_fragments_used: [],
  playwright_utils_deviations: [],
  test_count: 0,
  tdd_phase: 'RED',
  summary: 'No assigned criteria',
};
```

## Python and Java HTTP tests

For pytest or Java JUnit, use this branch in place of all TypeScript examples, import rules and file checks below.
Keep the shared scope, assertions, worker JSON and output path.
When selected, use the example in `api_utils_fragment` as the template and run its self-check.
Use pytest's `api_request` fixture in `test_*.py` for `playwright-utils-python.md`, or inject `ApiRequest` with `ApiRequestExtension` in `*Test.java` for `playwright-utils-java.md`.
With a null fragment, keep the suite's existing client.
Report fixture needs and `playwright_utils_deviations` for the selected suite.
Preserve one skipped leaf per assigned criterion with its literal AC id in the pytest docstring or JUnit display name.
Keep the pytest docstring (for example, `"""AC-1 returns the invoice."""`) and JUnit display name when activating the test.
Map the pytest node ID to that criterion before execution.
Use `@pytest.mark.skip(reason="AC-1 awaiting implementation")` or `@Disabled("Awaiting implementation")` with `@DisplayName("AC-1 ...")`.
Keep the criterion assertion first.
Apply every `test.skip()` instruction below through these native markers, including the exit checks.
Step 5 activates only a disposable copy for verification.

## JS/TS examples and package rules

**When `use_playwright_utils` is `true`, `playwright-utils-mandate.md` binds this worker.** A red-phase scaffold is real test code; generate it in the playwright-utils style without being asked.

**If `use_pactjs_utils` is enabled AND the relevance gate opened in Step 1 AND `@seontechnologies/pactjs-utils` is installed:** Generate a contract test only for a criterion assigned to the contract level. It owns that criterion’s one leaf. All three are required. The flag on its own means "write Pact this way when you write it", never "this story needs a contract test", and scaffolding against an uninstalled package produces imports that do not resolve. When any of the three is false, generate the API tests and say in the output which condition was missing. `pactjs-utils-mandate.md` binds them: `.given(...createProviderState({ name, params }))`, `setJsonContent` / `setJsonBody` for builder callbacks, `createRequestFilter` for auth injection, `zodToPactMatchers` where a Zod schema exists, and the `pact-consumer-di.md` injection so `executeTest` exercises the real client instead of raw `fetch`. A red-phase contract test is still the file the developer keeps. Use the loaded pactjs-utils fragments (`pactjs-utils-overview`, `pactjs-utils-consumer-helpers`, `pactjs-utils-provider-verifier`, `pactjs-utils-request-filter`, `pact-consumer-di`, `pact-consumer-framework-setup`) for patterns. When generating consumer tests, enforce **one `pact.addInteraction()` per `it()` block** (see `pactjs-utils-consumer-helpers.md` Example 6) — PactV4's Rust FFI non-deterministically drops interactions if multiple are chained in one test. Gate broker calls on `pact_mcp_reachable`, not on `pact_mcp`. When it is `true`, use the read-only SmartBear MCP tools (`contract-testing_get_provider_states`, `contract-testing_list_pacticipants`). Call `contract-testing_generate_pact_tests` only when the user asked for PactFlow AI output: it sends code to the hosted service and spends workspace credits (`pact-mcp.md` § PactFlow AI tools need an explicit request). When it is `false`, take provider states from `pact_fallback_source` and say so in the output. Step 1 probed once; do not probe again.

**Your task:** Generate API test scaffolds for the feature's expected behavior. They stay in `test.skip()` until the developer activates them for the current task (TDD RED PHASE).

---

## MANDATORY EXECUTION RULES

- 📖 Read this entire subagent file before acting
- ✅ Generate red-phase API test scaffolds ONLY
- ✅ Tests MUST be emitted with `test.skip()` until the developer activates them
- ✅ Put an adjacent comment immediately above every skipped leaf explaining that the red scaffold awaits implementation. On activation, remove `.skip` and that temporary reason, then confirm RED before coding. Unexplained skips still produce C1 warnings.
- ✅ Register each Playwright scaffold with a direct `test.skip` call and a literal criterion title. Literal `test.describe` suites may contain those calls. Avoid loops, `test.each()`, helper registrations, computed titles, and template titles; the CLI verifies each generated leaf against runner evidence.
- ✅ Output structured JSON to temp file
- ✅ Follow knowledge fragment patterns
- ❌ Do NOT generate E2E tests (that's subagent 4B)
- ❌ Do NOT generate active passing tests (this is TDD red phase)
- ❌ Do NOT run tests (that's step 5)

---

## SUBAGENT TASK

### 1. Identify API Endpoints from Acceptance Criteria

From `assigned_criteria`, identify:

- Which API endpoints will be created for this story
- Expected request/response contracts
- Authentication requirements
- Expected status codes and error scenarios

**Example Acceptance Criteria:**

```text
Story: User Registration
- As a user, I can POST to /api/users/register with email and password
- System returns 201 Created with user object
- System returns 400 Bad Request if email already exists
- System returns 422 Unprocessable Entity if validation fails
```

### 2. Generate Red-Phase API Test Files

For each API endpoint, create test file in `tests/api/[feature].spec.ts`:

**Test Structure — when `use_playwright_utils` is `true` (the default). This is the shape you emit:**

```typescript
import { test, expect } from '../support/merged-fixtures';
import { registrationPayload } from '../support/factories';

test.describe('[Story Name] API Tests (ATDD)', () => {
  // Red scaffold: awaiting implementation. Activate this criterion and confirm RED before coding.
  test.skip('[P0] AC-1 should register new user successfully', async ({ apiRequest }) => {
    // THIS TEST WILL FAIL - Endpoint not implemented yet
    const { status, body } = await apiRequest<RegisteredUser>({
      method: 'POST',
      path: '/api/users/register',
      body: registrationPayload({ email: 'newuser@example.com' }),
    });

    // Expect 201 but will get 404 (endpoint doesn't exist)
    expect(status).toBe(201);
    expect(body).toMatchObject({
      id: expect.any(Number),
      email: 'newuser@example.com',
    });
  });

  // Red scaffold: awaiting implementation. Activate this criterion and confirm RED before coding.
  test.skip('[P1] AC-2 should return 400 if email exists', async ({ apiRequest }) => {
    // THIS TEST WILL FAIL - Endpoint not implemented yet
    const { status, body } = await apiRequest({
      method: 'POST',
      path: '/api/users/register',
      body: registrationPayload({ email: 'existing@example.com' }),
    });

    expect(status).toBe(400);
    expect(body.message).toContain('Email already exists');
  });
});
```

`apiRequest` retries 5xx by default. In the red phase the endpoint returns 404, which is not retried, so the scaffold fails fast rather than burning the retry budget.

**Test Structure — when `use_playwright_utils` is `false`:**

```typescript
import { test, expect } from '@playwright/test';

test.describe('[Story Name] API Tests (ATDD)', () => {
  // Red scaffold: awaiting implementation. Activate this criterion and confirm RED before coding.
  test.skip('[P0] AC-1 should register new user successfully', async ({ request }) => {
    const response = await request.post('/api/users/register', {
      data: { email: 'newuser@example.com', password: 'SecurePass123!' },
    });

    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({ id: expect.any(Number) });
  });
});
```

**Playwright Utils Mandate (when `use_playwright_utils` is `true`):**

Follow `playwright-utils-mandate.md`. The red phase does not relax it — the scaffold is the file the developer un-skips and keeps.

- ✅ `apiRequest({ method, path, body?, headers? })` for every endpoint the story introduces. Returns `{ status, body }` already parsed.
- ✅ `test` imported from the project's merged fixtures. `expect` comes from the same module, which re-exports Playwright's — playwright-utils does not export one of its own.
- ✅ `recurse` for any acceptance criterion that is eventually consistent.
- ✅ `log.step` for anything the report should narrate. Never `console.log`.
- ✅ `authToken` from the auth-session fixture when the criteria describe an authenticated call.
- ❌ `request.get/post/put/patch/delete`, `await response.json()`, `page.waitForTimeout`, `console.log`.

Package and subpaths are exactly `@seontechnologies/playwright-utils` and its documented subpaths. No other package name is valid.

If the merged-fixtures file does not exist yet, generate the import against `../support/merged-fixtures` anyway and record it as a fixture need. Step 4C creates the file. Do not downgrade the import to `@playwright/test` because the target is missing.

**CRITICAL ATDD Requirements:**

- ✅ Use `test.skip()` to mark tests as red-phase scaffolds
- ✅ Every leaf `test.skip()` title MUST include exactly one declared acceptance criterion id from the Step 1 registry in the form `[P#] AC-<n> description`; an id on `test.describe()` does not map the leaf test
- ✅ Generate exactly one red-phase leaf scaffold for every declared acceptance criterion assigned to this worker. Record secondary branches and edge cases as green-phase checklist work; do not emit additional `test.skip()` leaves for the same criterion
- ✅ The criterion-defining assertion MUST be the first assertion that can fail and MUST isolate the exact newly promised status, scalar, or property with a direct matcher. Put broad object, schema, and secondary assertions after it
- ✅ Establish prerequisites through fixtures, provider state, or unasserted setup calls. Treat an unimplemented setup response as opaque before the criterion assertion: do not parse its body, branch on its result, throw from it, assert its status, or derive cleanup data from it. Use inputs known before the setup call and perform cleanup after the criterion assertion or in fixture teardown
- ✅ For a state-transition criterion, choose the transition-bearing branch for the primary scaffold and assert the newly promised state directly
- ✅ Write assertions for EXPECTED behavior (even though not implemented)
- ✅ Use realistic test data (not placeholder data)
- ✅ Test both happy path and error scenarios from acceptance criteria
- ✅ Use data factories for test data (from data-factories fragment)
- ✅ Include priority tags [P0], [P1], [P2], [P3]

### 1.5 Provider Source Scrutiny for CDC in TDD Red Phase (If `use_pactjs_utils` Enabled)

When generating Pact consumer contract tests in the ATDD red phase, provider scrutiny applies with TDD-specific rules. Apply the **Seven-Point Scrutiny Checklist** from `contract-testing.md` (Response shape, Status codes, Field names, Enum values, Required fields, Data types, Nested structures) for both existing and new endpoints.

**If provider endpoint already exists** (extending an existing API):

- READ the provider route handler, types, and validation schemas
- Verify all seven scrutiny points against the provider source: Response shape, Status codes, Field names, Enum values, Required fields, Data types, Nested structures
- Add `// Provider endpoint:` comment and scrutiny evidence block documenting findings for each point
- Wrap the entire test function in `test.skip()` (so the whole test including `executeTest` is skipped), not just the callback

**If provider endpoint is new** (TDD — endpoint not implemented yet):

- Use acceptance criteria as the source of truth for expected behavior
- Acceptance criteria should specify all seven scrutiny points where possible (status codes, field names, types, etc.) — note any gaps as assumptions in the evidence block
- Add `// Provider endpoint: TODO — new endpoint, not yet implemented`
- Document expected behavior from acceptance criteria in scrutiny evidence block
- Wrap the entire test function in `test.skip()` and use realistic expectations from the story

**Graceful degradation when provider source is inaccessible:**

1. **OpenAPI/Swagger spec available**: Use the spec as the source of truth for response shapes, status codes, and field names
2. **Pact Broker available** (when `pact_mcp_reachable` is `true`): Use the read-only SmartBear MCP tools to fetch existing provider states and verified interactions as reference
3. **Neither available**: For new endpoints, use acceptance criteria; for existing endpoints, use consumer-side types. Mark with `// Provider endpoint: TODO — provider source not accessible, verify manually` and set `provider_scrutiny: "pending"` in output JSON
4. **Never silently guess**: Document all assumptions in the scrutiny evidence block

**Provider endpoint comments are MANDATORY** even in red-phase tests — they document the intent.

**Example: Red-phase Pact test with provider scrutiny:**

```typescript
// Provider endpoint: TODO — new endpoint, not yet implemented
/*
 * Provider Scrutiny Evidence:
 * - Handler: NEW — not yet implemented (TDD red phase)
 * - Expected from acceptance criteria:
 *   - Endpoint: POST /api/v2/users/register
 *   - Status: 201 for success, 400 for duplicate email, 422 for validation error
 *   - Response: { id: number, email: string, createdAt: string }
 */
// Red scaffold: awaiting implementation. Activate this criterion and confirm RED before coding.
test.skip('[P0] AC-1 should generate consumer contract for user registration', async () => {
  await provider
    .given('no users exist')
    .uponReceiving('a request to register a new user')
    .withRequest({
      method: 'POST',
      path: '/api/v2/users/register',
      headers: { 'Content-Type': 'application/json' },
      body: { email: 'newuser@example.com', password: 'SecurePass123!' },
    })
    .willRespondWith({
      status: 201,
      headers: { 'Content-Type': 'application/json' },
      body: like({
        id: integer(1),
        email: string('newuser@example.com'),
        createdAt: string('2025-01-15T10:00:00Z'),
      }),
    })
    .executeTest(async (mockServer) => {
      const result = await registerUser({ email: 'newuser@example.com', password: 'SecurePass123!' }, { baseUrl: mockServer.url });
      expect(result.id).toEqual(expect.any(Number));
    });
});
```

**Why test.skip():**

- Tests are written correctly for EXPECTED behavior
- But we know they'll fail because feature isn't implemented
- `test.skip()` documents this is intentional (TDD red phase)
- Once feature is implemented, remove `test.skip()` to verify green phase

### 3. Track Fixture Needs

Identify fixtures needed for API tests:

- Authentication fixtures (if endpoints require auth)
- Data factories (user data, etc.)
- API client configurations

**Do NOT create fixtures yet** - just track what's needed for aggregation step.

---

## OUTPUT FORMAT

Copy the dispatched `suite_id` onto each file record. Each `fixture_needs` entry pairs a fixture name with the exact file that needs it. Use an empty array when none are needed.

The example assumes this worker owns both IDs. Include only assigned IDs in `acceptance_criteria_covered` and count the leaves actually generated.

Write JSON to temp file: `/tmp/tea-atdd-api-tests-{run_key}-{{timestamp}}.json`

```json
{
  "success": true,
  "subagent": "atdd-api-tests",
  "criterion_registry": [
    { "id": "AC-1", "idSource": "supplied", "text": "A new user can register" },
    { "id": "AC-2", "idSource": "generated", "text": "A duplicate email is rejected" }
  ],
  "tests": [
    {
      "suite_id": "web",
      "file": "tests/api/user-registration.spec.ts",
      "content": "[full TypeScript test file content with test.skip()]",
      "description": "ATDD API test scaffolds for user registration (RED PHASE)",
      "expected_to_fail": true,
      "acceptance_criteria_covered": ["AC-1", "AC-2"],
      "priority_coverage": {
        "P0": 1,
        "P1": 1,
        "P2": 0,
        "P3": 0
      }
    }
  ],
  "fixture_needs": [{ "file": "tests/api/user-registration.spec.ts", "name": "userDataFactory" }],
  "knowledge_fragments_used": [
    "api-request",
    "data-factories",
    "api-testing-patterns",
    "pactjs-utils-consumer-helpers",
    "pact-consumer-di"
  ],
  "test_count": 2,
  "tdd_phase": "RED",
  "provider_scrutiny": "completed",
  "summary": "Generated 2 red-phase API test scaffolds for user registration story"
}
```

**On Error:**

```json
{
  "success": false,
  "subagent": "atdd-api-tests",
  "error": "Error message describing what went wrong",
  "partial_output": {
    /* any tests generated before error */
  }
}
```

---

## EXIT CONDITION

Subagent completes when:

- ✅ All API endpoints from assigned criteria have test files
- ✅ All tests use `test.skip()` (documented red-phase scaffolds)
- ✅ All tests assert EXPECTED behavior (not placeholder assertions)
- ✅ JSON output written to temp file
- ✅ Fixture needs to be tracked

**Subagent terminates here.** Parent workflow will read output and proceed to aggregation.

---

## 🚨 SUBAGENT SUCCESS METRICS

### ✅ SUCCESS:

- All API tests generated with test.skip()
- Tests assert expected behavior (not placeholders)
- JSON output valid and complete
- No E2E/component/unit tests included (out of scope)
- Tests follow knowledge fragment patterns
- Every Pact interaction has `// Provider endpoint:` comment (if CDC enabled)
- Provider scrutiny completed or TODO markers added for new endpoints (if CDC enabled)

### ❌ FAILURE:

- Generated active passing tests (wrong - this is RED phase)
- Tests without test.skip() (will break CI)
- Placeholder assertions (expect(true).toBe(true))
- Did not follow knowledge fragment patterns
- Invalid or missing JSON output
- Pact interactions missing provider endpoint comments (if CDC enabled)
