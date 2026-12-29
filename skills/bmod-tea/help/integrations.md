# TEA settings and integrations

Each TEA module setting is `modules.tea.<key>` in `_bmad/config.toml`. `bmad setup tea` seeds recommended defaults without prompting; ask the BMad Agent or edit `_bmad/config.toml` directly to view or change them.

## Detection

- `test_stack_type = "auto"` detects the project type from manifest files. Mobile: `.maestro/` or `maestro/` flows, `app.json` with expo or react-native, `Podfile`, `android/app/build.gradle`, `*.xcodeproj`, `pubspec.yaml`. Frontend: `package.json` with react, vue or angular, `playwright.config.*`, `vite.config.*`. Backend: `pyproject.toml`, `pom.xml`, `go.mod`, `*.csproj`, `Gemfile`, `Cargo.toml`. Full-stack: both frontend and backend indicators. Mobile is checked first, because a React Native project also has `package.json` with react.
- `test_framework = "auto"` detects the framework the same way.
- The CI platform is detected by `bmad-tea-framework` from `.github/workflows/`, `.gitlab-ci.yml`, `Jenkinsfile`, `azure-pipelines.yml`, `.harness/` or `.circleci/config.yml`. To override detection, set `ci_platform` in `_bmad/custom/bmad-tea-framework.toml`.

## Execution mode

`tea_execution_mode = "auto"` picks agent-team, then subagent, then sequential, whichever the tool supports. `subagent` and `agent-team` prefer that mode and fall back when `tea_capability_probe` is true and the tool lacks it. `sequential` runs worker steps one by one, which helps when debugging.

## Playwright Utils (`tea_use_playwright_utils = "true"`)

TEA checks the suite's dependencies before it generates tests.
When the package is missing, TEA explains how typed requests, bounded waits and burn-in help your team, and how you and an agent can inspect saved failure traces.
Framework setup asks before installing it.
Set `tea_use_playwright_utils = "false"` to skip this integration.

- [Python](https://muratkeremozcan.github.io/playwright-utils-python/) requires Python 3.11+ for synchronous pytest API tests. Use the dependency group the suite installs. For `uv sync --only-group test`, run `uv add --group test 'playwright-utils-python[pytest]'`. For pip, add `playwright-utils-python[pytest]` to the suite's requirements file and run `python -m pip install -r requirements.txt` with that file's path.
- [Java](https://muratkeremozcan.github.io/playwright-utils-java/) uses JDK 21+ and JUnit 6 for API tests. Add `io.github.muratkeremozcan:playwright-utils:0.1.0` in Maven test scope or Gradle `testImplementation`.
- For JS/TS Playwright Test, run `npm install -D @seontechnologies/playwright-utils`, with `@playwright/test` 1.54.1 or later; `ajv` 8+ or `zod` 3+ for schema validation. `bmad-tea-framework` installs it. Once installed, TEA generates against these utilities by default and flags a hand-rolled equivalent that has no stated reason. Docs: <https://seontechnologies.github.io/playwright-utils/>

## Pact.js Utils (`tea_use_pactjs_utils = "true"`)

`npm install -D @seontechnologies/pactjs-utils @pact-foundation/pact` (Pact 16.2.0 or later). With a Pact Broker, set `PACT_BROKER_BASE_URL` and `PACT_BROKER_TOKEN` as environment variables or CI secrets, plus `GITHUB_SHA` (set by GitHub Actions) and `GITHUB_BRANCH` (`${{ github.head_ref || github.ref_name }}`). In a monorepo no broker is needed: the consumer generates pacts and the provider verifies them locally. Docs: <https://seontechnologies.github.io/pactjs-utils/>

## SmartBear MCP (`tea_pact_mcp = "mcp"`)

Requires Node.js 20+. For Claude Code: `claude mcp add-json -s user smartbear '{"type":"stdio","command":"npx","args":["-y","@smartbear/mcp@latest"],"env":{"PACT_BROKER_BASE_URL":"https://{tenant}.pactflow.io","PACT_BROKER_TOKEN":"<your-api-token>"}}'`. When no broker is reachable, TEA falls back to provider source or OpenAPI and says so. Docs: <https://developer.smartbear.com/smartbear-mcp/docs/getting-started>

## Browser automation (`tea_browser_automation`)

- `cli` or `auto`: `npm install -g @playwright/cli@latest`, then `playwright-cli install --skills` from the project root. Node.js 18+.
- `mcp` or `auto`: configure two MCP servers in the tool, `playwright` (`npx @playwright/mcp@latest`) and `playwright-test` (`npx playwright run-test-mcp-server`). See <https://github.com/microsoft/playwright-mcp>
