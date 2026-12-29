# Playwright Utils for Java

## Scope

Use this reference for HTTP tests when `tea_use_playwright_utils` is enabled and the Java JUnit project depends on `io.github.muratkeremozcan:playwright-utils`.
The examples use release 0.1.0, JDK 21 and JUnit 6.
API tests run without a browser.
The standard extension disposes its context without saving a trace.
For trace capture use a project extension that owns the request context, injects `new ApiRequest(context, baseUrl)` and saves the trace before disposal.
For local or CI diagnosis on Playwright 1.60+, enable request tracing with snapshots and save the trace with the test report.
You and your agent can inspect the recorded HTTP exchange in Trace Viewer.
Playwright MCP or CLI can capture screenshots of that evidence.

## Install and run

In a Maven project with JUnit 6, add `io.github.muratkeremozcan:playwright-utils:0.1.0` in test scope.
Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` for the API-only test process.

In a Gradle project with the Java plugin, use Maven Central and configure JUnit Platform.

```groovy
repositories {
    mavenCentral()
}

dependencies {
    testImplementation 'io.github.muratkeremozcan:playwright-utils:0.1.0'
    testImplementation 'org.junit.jupiter:junit-jupiter:6.1.3'
    testRuntimeOnly 'org.junit.platform:junit-platform-launcher'
}

tasks.named('test') {
    useJUnitPlatform()
    environment 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD', '1'
}
```

Playwright Java and Jackson Databind are transitive dependencies. Add optional dependencies only for the features used. Schema and OpenAPI validation use `com.networknt:json-schema-validator:3.0.9`. Add `tools.jackson.dataformat:jackson-dataformat-yaml:3.3.1` for YAML. CSV, XLSX, and PDF readers use `org.apache.commons:commons-csv:1.14.1`, `org.apache.poi:poi-ooxml:6.0.1`, and `org.apache.pdfbox:pdfbox:3.0.8`, respectively. ZIP requires no extra dependency.

Save this example as `src/test/java/HealthApiTest.java`. Set `BASE_URL` to a running test service whose `GET /health` returns HTTP 200 and `{"status":"ready"}`. The JUnit configuration parameter `playwright-utils.base-url` takes precedence when set.

```java
import static io.github.muratkeremozcan.playwrightutils.log.Log.log;
import static org.junit.jupiter.api.Assertions.assertEquals;

import io.github.muratkeremozcan.playwrightutils.api.ApiRequest;
import io.github.muratkeremozcan.playwrightutils.api.ApiRequestExtension;
import io.github.muratkeremozcan.playwrightutils.api.ApiResponse;
import io.github.muratkeremozcan.playwrightutils.api.ApiRetryConfig;
import io.github.muratkeremozcan.playwrightutils.log.LogExtension;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;

@ExtendWith({LogExtension.class, ApiRequestExtension.class})
class HealthApiTest {
  record Health(String status) {}

  @Test
  void reportsReady(ApiRequest apiRequest) {
    ApiResponse<Health> response =
        log.step(
            "Read service health",
            () -> apiRequest.get("/health").retry(ApiRetryConfig.none()).send(Health.class));

    assertEquals(200, response.status());
    assertEquals(new Health("ready"), response.body());
  }
}
```

```bash
BASE_URL=http://127.0.0.1:3001 ./gradlew test --tests HealthApiTest
```

## Generation and review defaults

**REQUIRED** means use the library for the covered operation. **RECOMMENDED** means adopt the utility when its project-specific dependency is in place. Name any missing wiring in the handoff and implement it when setup is in scope.

| Area              | Level       | Pattern                                                                                                                                                                      |
| ----------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API requests      | REQUIRED    | Inject `ApiRequest` through `ApiRequestExtension`. Chain a request builder and call `send(ResponseType.class)`. Use `ApiOperation` for typed descriptors.                    |
| Polling           | REQUIRED    | Use `Recurse.recurse` with a predicate or `Recurse.recurseUntilAsserted` with assertions. Set the timeout and interval with `RecurseOptions`.                                |
| Logging           | REQUIRED    | Use `Log.log` levels and `log.step`. Register `LogExtension` first to give other extensions the same test-scoped log file when file logging is enabled.                      |
| File readers      | RECOMMENDED | Use `CsvReader`, `XlsxReader`, `PdfReader`, and `ZipReader` on bytes or a path. Assert the file contents that demonstrate the outcome.                                       |
| Schema validation | RECOMMENDED | Chain `response.validateSchema` with an existing contract. For OpenAPI conformance, use `ValidateSchemaOptions.at(path, method, status).strict()`.                           |
| Auth session      | RECOMMENDED | Implement `AuthProvider`, call `AuthSession.configure(provider)` once, and register `AuthSessionExtension`. Use `@AuthToken` for injection and `@AuthUser` to select a role. |
| Webhooks          | RECOMMENDED | Supply a `WebhookProviderFactory` through `@WebhookTest`. Match a typed `WebhookTemplate` by correlation field and wait with `waitFor` or `waitForCount`.                    |
| Burn-in           | RECOMMENDED | Compile the Gradle tests, then run `BurnIn` on the pull request diff. Retain its reports alongside broader CI coverage.                                                      |

Use ZIP directly. Require Commons CSV for CSV, POI for XLSX and PDFBox for PDF. Keep the current reader if its replacement needs an unavailable dependency.

## Review checks

- Assert HTTP status and the business outcome. A typed response can have a null body when decoding fails. Strict OpenAPI checks fail when the contract omits the tested response. When a response contract is missing, assert the relevant fields and record the gap.
- The client retries transport failures and HTTP 500, 502, 503, and 504 up to three times by default, including writes. Use `ApiRetryConfig.none()` for non-idempotent operations and tests that verify the first response.
- Keep Playwright objects on the thread that created them. Reuse application-specific auth state through `AuthSession` by environment and user. Keep auth files out of version control.
- Trigger a mutation once. Start any webhook registry before that trigger and poll the outcome. Full reset clears the provider journal, so isolate the provider when tests run in parallel. Matched-only cleanup deletes entries on WireMock. MockServer and Mockoon retain them.
- Self-check before emitting or reviewing: flag raw HTTP clients (`HttpClient`, `RestTemplate`, raw `APIRequestContext`), `Thread.sleep` or hand-rolled poll loops, and bare `System.out` calls in covered API tests unless marked with `// playwright-utils deviation: <reason>`.

## CI burn-in

Use the Gradle wrapper and configure modules in `config/burn-in.json`. For a single root module using the standard Java layout, use the following settings.

```json
{
  "modules": [{ "name": ":", "folder": "." }]
}
```

Add a Gradle task that prints the runtime classpath of the module that depends on Playwright Utils.

```groovy
tasks.register('printBurnInClasspath') {
    doLast {
        println configurations.testRuntimeClasspath.asPath
    }
}
```

Fetch enough Git history to find the merge base and set `BASE_REF` to the pull request base ref or commit. Run the following from the Gradle project root. Burn-in starts Gradle itself, so launch it after the compiling Gradle task exits.

```bash
./gradlew testClasses
BURN_IN_CLASSPATH="$(./gradlew -q printBurnInClasspath)"
java -cp "$BURN_IN_CLASSPATH" io.github.muratkeremozcan.playwrightutils.burnin.BurnIn --base="$BASE_REF" --list
java -cp "$BURN_IN_CLASSPATH" io.github.muratkeremozcan.playwrightutils.burnin.BurnIn --base="$BASE_REF" --repeat=3
```

Use `--shard=1/2` and `--shard=2/2` in separate workspaces to split the selection. Set `needsServer: true` for test modules that depend on a running service. Start that service, set `BASE_URL`, and use `--require-server` in CI. Save `build/burn-in/` on failure. Any failed repetition fails the run. Keep broader suites for dependencies that class analysis cannot observe, including calls across services.

[Published Java documentation](https://muratkeremozcan.github.io/playwright-utils-java/) · [Release 0.1.0](https://github.com/muratkeremozcan/playwright-utils-java/tree/v0.1.0)
