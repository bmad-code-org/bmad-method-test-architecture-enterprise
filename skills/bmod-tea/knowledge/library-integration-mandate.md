# Library Integration Mandate

## Principle

A TEA config flag that enables an integration library is an **instruction to write the suite that way**, not a note that the library exists. When the flag is `true` and the package is installed, that library is the default implementation for every capability it covers. The vanilla or hand-rolled equivalent becomes a documented deviation.

This fragment is the general contract. Each library has its own mandate fragment carrying the substitution table for that package. Load this one plus the per-library one; this fragment decides _how_ a mandate binds, the per-library one decides _what_ it swaps.

The failure this exists to prevent: a flag that only changes which fragments load, while the code templates the agent copies from stay vanilla. The user then has to name a utility by hand to get it, which makes the flag decorative.

## The Two Gates

A mandate binds only when **both** hold:

1. **The flag is `true`** under `[modules.tea]`, read as `config.<flag>`.
2. **The package is a dependency** in the project's manifest (`package.json` for the Node libraries).

A flag with no install is an intention, not a capability. Generation must not scaffold imports against a package the project does not have, and review must not deduct per file for not using one. In that state: say so once, recommend the `framework` workflow, and generate the vanilla path.

## Choosing Playwright Utils

Resolve `tea_use_playwright_utils` per test suite, including in mixed repositories.
A false flag or a recorded decline ends the check for that suite.
Skip unrelated work such as unit tests, in-process clients, Cypress, Mobilewright and Pact.
Use the runner and the dependencies of the module that owns the tests.
A lockfile entry alone, a comment or the Playwright driver by itself cannot establish that a suite uses the library.

| Suite                                          | Check for a direct dependency                                                                                        | Install suggestion                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| JS/TS Playwright Test, API or UI               | `@seontechnologies/playwright-utils` in `package.json`                                                               | `npm install -D @seontechnologies/playwright-utils`                                                                                                                                                                                                                                                  |
| Python 3.11+ synchronous pytest HTTP tests     | `playwright-utils-python` in `pyproject.toml` dependencies, extras or test groups, or the suite's requirements files | Use the dependency group the suite installs. For `uv sync --only-group test`, run `uv add --group test 'playwright-utils-python[pytest]'`. For pip, add `playwright-utils-python[pytest]` to the suite's requirements file and run `python -m pip install -r requirements.txt` with that file's path |
| Java API tests on JDK 21+ with JUnit Jupiter 6 | `io.github.muratkeremozcan:playwright-utils` in Maven or Gradle test dependencies                                    | Maven test scope or Gradle `testImplementation("io.github.muratkeremozcan:playwright-utils:0.1.0")`                                                                                                                                                                                                  |

Follow active includes and aliases such as Gradle version catalogs within the checkout.
Count only dependencies selected by this suite's environment, including active extras, dependency groups and profiles.
Check that the pytest plugin or JUnit extension is usable before generating imports.
When optional readers or schema validators lack dependencies, keep the existing implementation and name the missing dependency.
If compatibility or dependency evidence is unclear, state what needs checking and keep the existing client.
Preserve the project's runner and toolchain.
Use the matching registry fragment for an installed package.

### When the package is missing

The coordinator recommends installation once per relevant suite, in the setup decision or the summary.
Name the package, give the matching command or dependency above, and offer `bmad-tea-framework` for setup.
Tailor these two sentences to the test:

> Typed requests and bounded waits catch API changes and slow webhooks. Burn-in repeats tests affected by your change.
> You and your agent can inspect the failed request in a saved trace, locally or from CI, and use Playwright MCP or CLI to capture the evidence.

Keep the distinction clear.
Playwright records the trace when configured.
For standalone Python and Java requests, enable request tracing with snapshots on Playwright 1.60+ and retain the trace, logs and report as CI artifacts.
API tests run without a browser.
The browser displays the trace or report for inspection and screenshots.
Only mention tools the project can use, and keep sensitive request data out of shared artifacts.

Only framework setup changes dependencies with the user's consent.
Honor a prior decision, skip prompts in unattended runs and keep the current stack until installation succeeds.
A missing package carries no review deduction.
Workers use the coordinator's decision without repeating the recommendation.

## Enforcement Levels

Every substitution in a per-library mandate carries one of two levels.

| Level           | Meaning                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **REQUIRED**    | Drop-in. Nothing beyond the import is needed. Emitting the vanilla equivalent instead is a defect, not a style preference.               |
| **RECOMMENDED** | Needs project-side wiring, or an input the project may not have. Propose it, scaffold the wiring when the workflow's scope covers setup. |

For a RECOMMENDED item, when the wiring is missing and the active workflow cannot create it: say in the output that the utility is the intended pattern, and name the wiring the project still needs. Never fall back silently. A run that quietly hand-rolled the thing and said nothing has hidden the one item the next person needs to fix.

## Deviation Protocol

A hand-rolled implementation is allowed when the library genuinely does not cover the case. When it happens:

1. Put a one-line comment above the code: `// <library> deviation: <reason>` or `# <library> deviation: <reason>` in Python
2. List it in the workflow's output summary under a `<Library> deviations` heading, with file, line, and reason.

An unexplained hand-rolled implementation is a finding. A stated one is a decision.

## Self-Check Before Emitting

Before writing any generated file, run the per-library mandate's self-check list against it. A surviving vanilla call is either fixed or converted into a stated deviation. Emitting it unresolved is the defect.

## Scope Discipline

Every mandate names the runner and language it binds, and names what it does not touch. A mandate that does not state its scope will be over-applied — into a Mobilewright test that has no browser page, into a pytest suite that cannot import a Node package, into a Cypress spec with a different fixture model.

Scope is decided by **the runner the file executes under**, never by what the code under test is written in. Mobilewright runs on Playwright Test, so a dependency on `@playwright/test` does not settle it: a file whose `test` comes from `@mobilewright/test` is a Mobilewright test. A Node/TypeScript backend service tested through the Playwright runner is in Playwright Utils scope; the same service tested with Jest is not.

## Registry

| Config flag                | Mandate fragment              | Package                                            | Binds                                                        |
| -------------------------- | ----------------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| `tea_use_playwright_utils` | `playwright-utils-mandate.md` | `@seontechnologies/playwright-utils`               | JS/TS suites on the Playwright test runner, browser and API  |
| `tea_use_playwright_utils` | `playwright-utils-python.md`  | `playwright-utils-python`                          | Python pytest HTTP API suites                                |
| `tea_use_playwright_utils` | `playwright-utils-java.md`    | `io.github.muratkeremozcan:playwright-utils`       | Java JUnit HTTP API suites                                   |
| `tea_use_pactjs_utils`     | `pactjs-utils-mandate.md`     | `@seontechnologies/pactjs-utils`                   | JS/TS Pact consumer and provider suites, HTTP and message    |
| `tea_pact_mcp`             | `pact-mcp.md`                 | `@smartbear/mcp` (an MCP server, not a dependency) | Broker-aware steps in test-design, automate, test-review, ci |

`tea_pact_mcp` is the odd one: an MCP server is a runtime capability rather than a project dependency, so its second gate is "the MCP tools are actually reachable in this session" rather than a manifest entry. When they are not, degrade to the documented non-broker path and say the broker was unreachable. Never block a workflow on it, and never invent broker data.

No other config flag carries a mandate. `tea_browser_automation`, `tea_execution_mode`, `tea_capability_probe`, `test_stack_type`, `ci_platform`, and `test_framework` select behavior, not an implementation library.

## Adding a New Library

When TEA takes on another integration library, these are the places it has to land. A library wired into fewer than all of them produces the decorative-flag failure again.

1. **Config flag** as a `[bmod.config_defaults]` entry in `skills/bmod-tea/bmod.toml` with its default, and its install command and prerequisites in `skills/bmod-tea/help/integrations.md`.
2. **CLI defaults** in `cli/lib/resolve-tea-config.js` (`MODULE_DEFAULTS`), which the test suite asserts stays equal to `bmod.toml`.
3. **Knowledge fragments**: the per-utility reference fragments, plus a `<library>-mandate.md` following the shape of the two that exist. Put them in `skills/bmod-tea/knowledge/` and index every one of them in its `tea-index.csv`.
4. **A row in the registry table above.**
5. **Loading**: each consuming workflow's context step loads the mandate FIRST, before the per-utility fragments, and states that it binds the run.
6. **Generation**: every worker step that emits code in that library's scope carries the mandated template as the primary shape, the vanilla template as the flag-off branch, and the substitutions in its success and failure metrics.
7. **Aggregation**: whatever shared file the mandated style requires (a merged-fixtures module, a support directory) is created by the aggregation step, and the deviation roll-up reaches the summary.
8. **Review**: a `criteria-registry.md` row for "configured utility bypassed", gated on flag plus install, plus a published criterion row in `test-review-template.md`. Where partial migration is expected, a convention key in `step-02-discover-tests.md` and `cli/lib/convention-baseline.js` so adoption reads as a ratio rather than a pass or fail.
9. **Docs**: the TEA documentation's configuration reference (what `true` actually means), its knowledge-base reference (the fragment rows and the used-in line), and a how-to under its customization section.
10. **Changelog** under `[Unreleased]`.

## Relationship to Principle Fragments

A mandate never overrides a principle; it chooses the mechanism that expresses it.

- `network-first.md` says intercept before you navigate. Under the Playwright Utils mandate the interception is `interceptNetworkCall`.
- `fixture-architecture.md` says pure function, then fixture, then compose once. Under the mandate the composition is `mergeTests`.
- `contract-testing.md` says the consumer's expectations must reflect what the provider actually returns. Under the Pact.js Utils mandate the matchers come from `zodToPactMatchers` or from provider-scrutinized values, not from hand-written helpers.

When a flag is `false`, its principle fragments govern mechanism as well.

## Related Fragments

- `playwright-utils-mandate.md`, `playwright-utils-python.md`, `playwright-utils-java.md`, `pactjs-utils-mandate.md` — the per-library instances
- `overview.md`, `pactjs-utils-overview.md` — installation and the utility inventories
- `pact-mcp.md` — the broker capability and its degradation path
- `confidence-gate.md` — stop and ask rather than invent an endpoint, selector, schema, or provider state
