# Playwright Utils for Python

## Scope

Use this reference for synchronous HTTP tests when `tea_use_playwright_utils` is enabled and the pytest project depends on `playwright-utils-python`.
Release 0.1.0 requires Python 3.11 or newer.
API tests run without a browser.
The default fixture does not save traces. Start and stop tracing on `api_request.context` around the request and save the trace before fixture teardown.
For local or CI diagnosis on Playwright 1.60+, enable request tracing with snapshots and save the trace with the test report.
You and your agent can inspect the recorded HTTP exchange in Trace Viewer.
Playwright MCP or CLI can capture screenshots of that evidence.

## Install and run

Use the dependency group the suite installs. For a suite using `uv sync --only-group test`, run the following commands. Substitute the project's active group for `test` in both commands.

```bash
uv add --group test 'playwright-utils-python[pytest]'
uv run --only-group test pytest
```

For pip, add `playwright-utils-python[pytest]` to the suite's requirements file and run `python -m pip install -r requirements.txt` with that file's path.
Run `python -m pytest` in that environment.
Preview the burn-in CLI with `uvx --from 'playwright-utils-python[pytest]' playwright-utils-burn-in --help`.

The distribution imports as `playwright_utils`. Pytest discovers its plugin automatically. Add the `schema` extra for JSON Schema and OpenAPI. Add the `files` extra for XLSX and PDF. CSV and ZIP readers are available in the base package.

Save this example as `tests/test_health.py`. Set `BASE_URL` to a running test service whose `GET /health` returns HTTP 200 and `{"status":"ready"}`. A project can set `playwright_utils_base_url` in its pytest configuration to override the environment variable.

```python
from dataclasses import dataclass

from playwright_utils.api import ApiRequest, ApiRetryConfig
from playwright_utils.log import Logger


@dataclass
class Health:
    status: str


def test_service_reports_ready(api_request: ApiRequest, test_log: Logger) -> None:
    response = test_log.step(
        "Read service health",
        lambda: api_request.get("/health").retry(ApiRetryConfig.none()).send(Health),
    )
    assert response.status == 200
    assert response.body == Health(status="ready")
```

```bash
BASE_URL=http://127.0.0.1:3001 python -m pytest tests/test_health.py
```

## Generation and review defaults

**REQUIRED** means use the library for the covered operation. **RECOMMENDED** means adopt the utility when its project-specific dependency is in place. Name any missing wiring in the handoff and implement it when setup is in scope.

| Area              | Level       | Pattern                                                                                                                                                                                               |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API requests      | REQUIRED    | Inject `api_request`. Chain a request builder and call `send(ResponseType)`. Use `ApiOperation` for a generated or shared typed endpoint.                                                             |
| Polling           | REQUIRED    | Use `recurse` with a predicate or `recurse_until_asserted` with assertions. Set a timeout and interval appropriate to the expected delay.                                                             |
| Logging           | REQUIRED    | Use `test_log.step` and leveled messages. Enable per-test files with `LogOptions(file=True)` when retaining CI evidence.                                                                              |
| File readers      | RECOMMENDED | Use `read_csv`, `read_xlsx`, `read_pdf`, `read_zip`, and `extract_zip` on the downloaded path or bytes. Assert the data inside the file.                                                              |
| Schema validation | RECOMMENDED | Call `response.validate_schema` with an existing contract. For OpenAPI, pass `ValidateSchemaOptions.at(path, method, status, strict=True)` when testing conformance.                                  |
| Auth session      | RECOMMENDED | Override `auth_session` in `conftest.py` with `AuthSession(provider)`. Use `auth_token` with the `auth_user` marker or call `auth_token_for(user)` when a test needs several users.                   |
| Webhooks          | RECOMMENDED | Override the `webhook_provider` factory for WireMock, MockServer, or Mockoon. Request `webhooks`, match a typed `WebhookTemplate` by correlation field, and wait with `wait_for` or `wait_for_count`. |
| Burn-in           | RECOMMENDED | Run the affected-test CLI alongside broader CI coverage. Retain its selection and repetition reports.                                                                                                 |

Use CSV and ZIP directly. Require the `files` extra for XLSX and PDF. Keep the current reader if its replacement needs an unavailable dependency.

## Review checks

- Assert HTTP status and the business outcome. A typed response can have `body=None` when decoding fails. Strict OpenAPI checks fail when the contract omits the tested response. When a response contract is missing, assert the relevant fields and record the gap.
- The client retries transport failures and HTTP 500, 502, 503, and 504 up to three times by default, including writes. Use `ApiRetryConfig.none()` for non-idempotent operations and tests that verify the first response.
- Trigger a mutation once. Poll an idempotent read or the delivery journal. Build the webhook registry before triggering delivery. Full reset clears the provider journal, so isolate the provider when tests run in parallel. Matched-only cleanup deletes entries on WireMock. MockServer and Mockoon retain them.
- Keep API contexts on their creating thread and keep stored auth state out of version control.
- Self-check before emitting or reviewing: flag raw HTTP clients (`requests`, `httpx`, raw `APIRequestContext`), `time.sleep` or hand-rolled poll loops, and bare `print` calls in covered API tests unless marked with `# playwright-utils deviation: <reason>`.

## CI burn-in

Run from the repository root in the project's dependency environment. Fetch enough Git history to find the merge base and set `BASE_REF` to the pull request base ref or commit.

```bash
playwright-utils-burn-in --base "$BASE_REF" --list
playwright-utils-burn-in --base "$BASE_REF" --repeat 3
```

Add `--shard 1/2` and `--shard 2/2` in separate workspaces to split the selection. Use `config/burn-in.json` to set source and test roots, resource roots, and pytest arguments when the defaults do not fit. Save `build/burn-in/` on failure. Any failed repetition fails the run. Imports and literal resource paths inform selection. Keep broader suites for runtime dependencies and service behavior.

[Published Python documentation](https://muratkeremozcan.github.io/playwright-utils-python/) · [Release 0.1.0](https://github.com/muratkeremozcan/playwright-utils-python/tree/v0.1.0)
