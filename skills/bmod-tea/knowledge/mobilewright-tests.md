# Mobilewright Test Patterns

## Principle

A Mobilewright test is a Playwright Test that drives a native app on a simulator, emulator, or device. The runner, `expect`, fixtures, tags, projects, and reports are Playwright's. The `page` fixture gives way to `screen`, which finds and touches elements, and `device`, which launches, stops, and deep-links the app. Tests must be **isolated** (each starts from a known app state), **locator-resilient** (test id, then role with a name, then label, before text, before position), and **assertion-bearing** (a test that only taps and never asserts proves nothing).

## Rationale

**The Problem**: The API looks so much like web Playwright that web habits carry over, and some of them fail without a message. Native locators have no strict mode, so an ambiguous locator taps the first match. The app restarts between tests and keeps its data. An element below the fold may exist in the tree and still not be visible. Absence assertions pass when the locator is misspelled.

**The Solution**: Keep the Playwright structure and replace the browser assumptions. Give each interaction a test id, reset app data when the test depends on it, scroll before asserting, and prove an element was there before asserting that it left.

**Why This Matters**:

- Tests survive UI reordering and copy changes
- A failure names the step that broke
- Tests run in any order and on parallel devices
- A green run means the behavior works

## What Carries Over and What Does Not

| Web Playwright                           | Native screens in Mobilewright                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `test`, `expect` from `@playwright/test` | Import both from `@mobilewright/test`. Playwright's own `expect` has no matchers for native locators |
| `page`                                   | `screen`, `device`, and `app` fixtures                                                               |
| `locator.click()`                        | `locator.tap()`, `doubleTap()`, `longPress()`                                                        |
| Strict mode                              | None. Actions take the first match in document order                                                 |
| Auto-scroll before an action             | None. Call `scrollIntoViewIfNeeded()`                                                                |
| `getByText('x')` matches a substring     | Matches the whole text. Pass `{ exact: false }` or a RegExp for a partial match                      |
| `page.route()`                           | Nothing in 1.5. From 1.6, `device.route()` on a debug build (Example 9)                              |
| `storageState`                           | None. Sign in through the UI, a deep link, or a launch argument the app supports                     |
| Trace viewer                             | No browser trace of native screens. Use the failure screenshot and `viewTree: 'on-failure'`          |
| `toHaveScreenshot()`                     | Not on native locators. `screen.screenshot()` returns a buffer                                       |
| Browser launch                           | None. The device must already be booted; Mobilewright picks one that matches the config              |

Code inside a WebView is the exception. `await screen.getByWebView().page()` returns a Playwright-compatible page, and browser guidance applies to it.

## Pattern Examples

### Example 1: Configuration

**Context**: One config per app, kept apart from any web Playwright config in the repository.

**Implementation**:

```typescript
// mobilewright/mobilewright.config.ts
import { defineConfig } from 'mobilewright';

export default defineConfig({
  testDir: './tests',
  bundleId: 'com.example.app',
  installApps: process.env.MOBILE_APP_PATH, // the build under test; relative paths resolve from this file
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  workers: 1, // one worker drives one device
  viewTree: 'on-failure', // attaches the accessibility tree to the report
  reporter: [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'test-results/junit.xml' }]],
  use: { actionTimeout: 10_000, animations: 'off' },
  expect: { timeout: 10_000 },
  projects: [
    { name: 'android', use: { platform: 'android', deviceType: 'emulator' } },
    { name: 'ios', use: { platform: 'ios', deviceType: 'simulator' } },
  ],
});
```

**Key points**:

- Set `testDir`. Its default is the config's own directory, and `testMatch` defaults to `**/*.{test,spec}.{js,ts,mjs}`, so a config at the repository root collects every web and unit spec too.
- The reverse also happens. Exclude the native `testDir` from `playwright.config.*`, Jest, and Vitest, whose default patterns match `*.spec.ts`.
- `mobilewright test` looks for `mobilewright.config.*` in the current directory. Run it from that folder or pass `--config`.
- Reporters belong in the config. `--reporter` on the command line replaces every configured reporter.
- `installApps` takes an `.apk`, an `.ipa` for a real iPhone, or a `.zip` of the `.app` for an iOS simulator. An unzipped `.app` directory is rejected.
- Android and iOS builds are different files. When one `installApps` value cannot serve both projects, set it in each project's `use` block.

### Example 2: Test Structure and Isolation

**Context**: The runner stops and relaunches the app before each test. It does not clear the app's data, so a session or a cart from the last test is still there.

**Implementation**:

```typescript
// mobilewright/tests/sign-in.spec.ts
import { test, expect } from '@mobilewright/test';

test.describe('Sign in', () => {
  test.beforeEach(async ({ app, device }) => {
    await app.clearData(); // stops the app and clears its data and permissions
    await device.launchApp(app.bundleId);
  });

  test('signs in with valid credentials', { tag: '@P0' }, async ({ screen }) => {
    await screen.getByTestId('email-input').fill(process.env.TEST_USER_EMAIL!);
    await screen.getByTestId('password-input').fill(process.env.TEST_USER_PASSWORD!, { mask: true });
    await screen.getByTestId('sign-in-submit').tap();

    // assert the outcome, not just that the tap happened
    await expect(screen.getByTestId('home-screen')).toBeVisible();
    await expect(screen.getByTestId('account-name')).toHaveText('Test User');
  });
});
```

**Key points**:

- `app.clearData()` works on Android and on iOS simulators. On a real iOS device it throws, so leave it out of hooks and fixtures that run there and isolate with a fresh account per test.
- Clearing data also resets permissions on Android and iOS simulators, except notifications on a simulator.
- Skip the reset when the test reads no persisted state. When state lives on the server, a clean app is not enough: use a fresh account or an explicit backend reset.
- The `app` fixture needs a `bundleId`, from the config or from `test.use({ bundleId })`.
- `autoAppLaunch: false` leaves the first launch to the test, for a test about first launch itself.

### Example 3: Locator Hierarchy

**Context**: Choosing the most resilient way to address an element.

**Implementation**:

```typescript
// ✅ Level 1: test id. Survives copy and layout changes, and works on both platforms
await screen.getByTestId('checkout-submit').tap();

// ✅ Level 2: role with an accessible name
await screen.getByRole('button', { name: 'Place order' }).tap();

// ✅ Level 3: label or placeholder
await screen.getByLabel('Card number').fill('4242424242424242');

// ✅ Level 4: text, when the copy is the behavior under test
await expect(screen.getByText(/Order #\d+ confirmed/)).toBeVisible();

// ✅ Repeated labels: scope to the parent that makes the element unique
const row = screen.getByTestId('cart-row-blue-shoes');
await row.getByRole('button', { name: 'Remove' }).tap();

// ❌ Position breaks the moment the list reorders
await screen.getByRole('button', { name: 'Remove' }).nth(2).tap();

// ❌ Coordinates break on every other screen size
await screen.tap(195, 620);
```

`getByTestId` reads `testID` in React Native, `accessibilityIdentifier` on iOS, and `resource-id` on Android, where the short name after `:id/` is enough.

**Rule**: test id > role with a name > label or placeholder > text. Position and coordinates are last resorts and carry a comment explaining why nothing better exists.

**No strict mode.** In web Playwright, an action on a locator that matches two elements fails. A native action takes the first match and reports success. When a label could repeat, scope it as above, or assert the count first:

```typescript
await expect(screen.getByRole('button', { name: 'Remove' })).toHaveCount(1);
```

**Roles come from native classes.** `getByRole` maps the platform's class name to a role, and a custom touchable that exposes no button class or clickable flag will not match `button`. When a role misses, read the tree with `npx mobilewright inspect` and add a test id to the app.

### Example 4: Synchronization Without Sleeps

**Context**: Waiting for a network call, an animation, or a background job.

**Implementation**:

```typescript
// ❌ Wrong: a fixed sleep is either flaky or slow, and usually both
await screen.getByTestId('sync-button').tap();
await new Promise((resolve) => setTimeout(resolve, 5000));
await expect(screen.getByTestId('sync-complete')).toBeVisible();

// ✅ Right: wait for the condition that matters, and state how long it may take
await screen.getByTestId('sync-button').tap();
await expect(screen.getByTestId('sync-complete')).toBeVisible({ timeout: 30_000 });

// ✅ Right: for a value that is not on screen
await expect.poll(async () => (await device.getForegroundApp()).bundleId).toBe('com.example.app');
```

**Key points**:

- Actions wait until the element exists, is visible, is enabled, and has stopped moving. Assertions retry. Both default to 5 seconds.
- `isVisible()`, `exists()`, `isEnabled()`, and `count()` read the screen once and do not wait. Use them to branch on optional UI, never as the assertion.
- A long timeout on a named condition is honest. A long sleep is not.
- Do not put a whole journey inside a retry. Retry a step that is known to be nondeterministic, with its own assertion.

### Example 5: Scrolling

**Context**: An element that is rendered, correct, and below the fold. Nothing scrolls on its own.

**Implementation**:

```typescript
// ❌ Passes on a tall device, fails on a short one
await expect(screen.getByTestId('delete-account')).toBeVisible();

// ✅ Scroll to what you act on or assert
const deleteAccount = screen.getByTestId('delete-account');
await deleteAccount.scrollIntoViewIfNeeded();
await expect(deleteAccount).toBeVisible();

// ✅ Going back up a virtualized list: name the direction and bound the search
const firstRow = screen.getByTestId('order-row-1');
await firstRow.scrollIntoViewIfNeeded({ direction: 'down', maxSwipes: 5 });
```

**Key points**:

- `direction` is the direction the finger moves. The default `'up'` reveals content further down; `'down'` reveals content further up.
- When the element is already in the tree, Mobilewright works out the direction. When a virtualized list has not rendered it, only `direction` guides the search, so a search the wrong way uses every swipe and fails as if the row were missing.
- It gives up after `maxSwipes`, 10 by default, and throws.
- It swipes from the center of the screen. For a nested or horizontal list, call `swipe({ direction })` on the list's own locator.
- This failure is the one most likely to appear only in CI, because the runner's screen is rarely the one the test was written against. `mobile-ci-device-lab.md` carries the profile rule.

### Example 6: Fixtures and Composition

**Context**: Sign-in is a precondition for a dozen tests and must not be copied into each.

**Implementation**:

```typescript
// mobilewright/support/fixtures.ts
import { test as base, expect } from '@mobilewright/test';

type Fixtures = { signedIn: void };

export const test = base.extend<Fixtures>({
  signedIn: async ({ app, device, screen }, use) => {
    await app.clearData();
    await device.launchApp(app.bundleId);
    await screen.getByTestId('email-input').fill(process.env.TEST_USER_EMAIL!);
    await screen.getByTestId('password-input').fill(process.env.TEST_USER_PASSWORD!, { mask: true });
    await screen.getByTestId('sign-in-submit').tap();
    await expect(screen.getByTestId('home-screen')).toBeVisible();
    await use();
  },
});

export { expect };
```

```typescript
// mobilewright/tests/checkout.spec.ts
import { test, expect } from '../support/fixtures';

test('checks out with a saved card', { tag: '@P0' }, async ({ signedIn, screen }) => {
  await screen.getByTestId('product-card-blue-shoes').tap();
  await screen.getByTestId('add-to-cart').tap();
  await expect(screen.getByTestId('cart-count')).toHaveText('1');
});
```

**Key points**:

- Shared setup is a fixture in `support/`, and it ends on an assertion so a broken sign-in is reported as one. It is setup, so it never counts as a test.
- The specs under `tests/` own the outcome assertions.
- Reuse the fixtures and screen helpers a suite already has before adding new ones.

### Example 7: Playwright Utils on a Device

**Context**: `@seontechnologies/playwright-utils` is installed and the device suite needs API setup or polling. These utilities are **RECOMMENDED** here: a device suite that does without them has no finding against it.

**Implementation**:

```typescript
// mobilewright/support/merged-fixtures.ts
import { mergeTests, test as playwrightTest } from '@playwright/test';
import { test as mobilewrightTest, expect } from '@mobilewright/test';
import { apiRequest, type ApiRequestParams, type ApiRequestResponse } from '@seontechnologies/playwright-utils/api-request';
import { test as recurseFixture } from '@seontechnologies/playwright-utils/recurse/fixtures';
import { test as logFixture } from '@seontechnologies/playwright-utils/log/fixtures';

type NativeParams = Omit<ApiRequestParams, 'request' | 'page' | 'uiMode'>;
type NativeApiRequest = <T = unknown>(params: NativeParams) => Promise<ApiRequestResponse<T>>;

// The package's own apiRequest fixture asks for the browser `page`, which collides with the
// native `screen` fixture. Wrap the plain function instead.
const nativeApiRequest = playwrightTest.extend<{ apiRequest: NativeApiRequest }>({
  apiRequest: async ({ request, baseURL }, use) => {
    await use((params) => apiRequest({ ...params, request, configBaseUrl: params.configBaseUrl ?? baseURL, uiMode: false }));
  },
});

export const test = mergeTests(mobilewrightTest, nativeApiRequest, recurseFixture, logFixture);
export { expect };
```

**Key points**:

- The collision is tracked in [playwright-utils#289](https://github.com/seontechnologies/playwright-utils/issues/289), open on 2026-12-29. Check it before copying the wrapper; once it is fixed, merge the package's own fixture.
- Mobilewright's config type has no `baseURL`. Pass `baseUrl` on each call, or set `configBaseUrl` in the wrapper.
- `interceptNetworkCall`, `networkErrorMonitor`, `networkRecorder`, and browser downloads need a `page`. Leave them out.

### Example 8: Permissions, Dialogs, and Platform Differences

**Context**: A permission prompt appears on a first run, and the two platforms go back differently.

**Implementation**:

```typescript
import { test, expect } from '@mobilewright/test';

test('explains how to continue when the camera is denied', { tag: '@P1' }, async ({ app, device, screen }) => {
  await app.clearData(); // the OS stops asking once it has an answer
  await device.launchApp(app.bundleId);

  const prompt = screen.waitForEvent('dialog'); // start waiting before the action
  await screen.getByTestId('scan-code').tap();
  const dialog = await prompt;
  expect(dialog.type()).toBe('permission');
  await dialog.dismiss();

  await expect(screen.getByTestId('camera-denied-help')).toBeVisible();
});

test('returns to the list from a detail screen', async ({ platform, screen }) => {
  await screen.getByTestId('order-row-1').tap();
  await expect(screen.getByTestId('order-detail')).toBeVisible();

  // branch on the platform the test runs on, then assert once
  await (platform === 'android' ? screen.goBack() : screen.getByRole('button', { name: 'Back' }).tap());
  await expect(screen.getByTestId('order-list')).toBeVisible();
});
```

**Key points**:

- `screen.on('dialog', (dialog) => dialog.accept())` answers prompts that may or may not appear. Dialogs are noticed only while an action or assertion is running.
- `screen.goBack()` is documented for Android. On iOS tap the app's own control.
- `screen.keyboard.hide()` closes the software keyboard and does nothing when none is showing. On a real iOS device it works only in debuggable apps.
- `platform` is set by the config or the project, so branching on it reads a test input. Branching on `await locator.isVisible()` reads the app's own output; keep that for UI that is genuinely optional, and never put the required assertion inside it.

### Example 9: Network Conditions

**Context**: A test needs an empty list, a server error, or a dropped request.

- **Mobilewright 1.5** has no network interception. Use a stubbed or seeded backend, or a launch argument the app reads (`appLaunchOptions`).
- **Mobilewright 1.6** adds `device.route()`, with Playwright's route API. It needs a **debug** build that uses `URLSession` on iOS or OkHttp on Android, and Mobile Next cloud devices do not support it yet.

```typescript
// Mobilewright 1.6 or newer, debug build
await device.route('**/api/orders', (route) => route.fulfill({ status: 500, body: 'Unavailable' }));
await screen.getByTestId('orders-tab').tap();
await expect(screen.getByTestId('orders-error')).toBeVisible();
```

A release-shaped build is the default artifact (`mobile-ci-device-lab.md`), and `device.route()` does not work on one. Keep routed tests in their own project with their own debug build, and keep the P0 journeys on the release build. Check the installed version before writing either form.

### Example 10: Assert the Change

**Context**: A deep-link test opened a link and asserted that the home screen's container was visible. The container was there before the link, so the assertion held whether or not the link did anything.

**Implementation**:

```typescript
// ❌ The container predates the link, so this passes when the link does nothing
await device.openUrl('myapp://today?slot=evening');
await expect(screen.getByTestId('slot-tabs')).toBeVisible();

// ✅ Name the state you move from, act, then assert that it moved
await expect(screen.getByTestId('slot-tab-morning')).toBeSelected(); // precondition
await device.openUrl('myapp://today?slot=evening');
await expect(screen.getByTestId('slot-tab-evening')).toBeSelected();
await expect(screen.getByTestId('slot-tab-morning')).not.toBeSelected();
```

**Key points**:

- **Prefer asserting a change over asserting a state.** Where a single state is all you have, pick an input whose expected result differs from the app's default.
- **Absence needs a presence first.** `not.toBeVisible()`, `toBeHidden()`, `toHaveCount(0)`, and `waitFor({ state: 'hidden' })` pass when no element matches, so a misspelled test id passes too. For something that disappears, assert that it is visible, act, then assert that it left. For something that must never appear, such as an admin control for a member, assert first that the screen it would be on has loaded, and use the same test id in a test where it does appear.
- `toBeEnabled`, `toBeSelected`, `toBeChecked`, and `toBeFocused` require the element to exist, also when negated, so `not.toBeSelected()` is a real check.
- **Choose a deterministic input.** A link whose result depends on the clock or a forecast cannot be asserted without freezing it. Pick a fixed value that takes the same code path.

### Example 11: A Finished Tap Is Not a Handled Tap

`tap()` returns once the touch has been sent to the device. It does not know whether the app reacted. Assert the effect after every action that changes state, so a lost touch is reported at its own step:

```typescript
await screen.getByTestId('order-checkbox-1').check(); // check() verifies the new state itself
await expect(screen.getByTestId('selection-count')).toHaveText('1 selected');
await screen.getByTestId('order-checkbox-2').check();
await expect(screen.getByTestId('selection-count')).toHaveText('2 selected');
```

One assertion at the end cannot say which touch was lost.

## Commands

| Command                                                    | Use                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------ |
| `npx mobilewright doctor`                                  | Check Node.js, Xcode, the Android SDK, and connected devices |
| `npx mobilewright devices`                                 | List devices, simulators, and emulators                      |
| `npx mobilewright test`                                    | Run the suite                                                |
| `npx mobilewright test --list`                             | List the tests the config collects, without a device         |
| `npx mobilewright test --grep @P0 --project android`       | Run one priority on one platform                             |
| `npx mobilewright test <file> --repeat-each=5 --retries=0` | Burn in a new or changed spec                                |
| `npx mobilewright inspect`                                 | Read the live accessibility tree and copy locators           |
| `npx mobilewright codegen`                                 | Record taps as test code                                     |

`mobilewright test` accepts a subset of Playwright's flags. On 1.5 and 1.6 it has no `--only-changed`, `--last-failed`, `--add-reporter`, or `--trace`. Check `npx mobilewright test --help` before writing a flag into a pipeline.

## Anti-Patterns

| Anti-pattern                                                         | Why it fails                                                    | Fix                                                             |
| -------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| Test with only locator actions                                       | Passes as long as the taps land                                 | Assert the destination state of every test                      |
| `await locator.isVisible()` on its own line                          | Returns false and moves on, so it cannot fail                   | `await expect(locator).toBeVisible()`                           |
| `not.toBeVisible()` as the only outcome assertion                    | Passes when the locator never matched anything                  | Assert the element is visible, act, then assert it left         |
| `setTimeout`, `sleep`, or `waitForTimeout` as synchronization        | Flaky under load, slow when not                                 | `expect(locator)` with an explicit `timeout`                    |
| `.nth()`, `.first()`, or `.last()` on a list                         | Breaks when the list reorders, and hides an ambiguous locator   | Scope to the row's own test id                                  |
| `screen.tap(x, y)`                                                   | Breaks on a different screen size or density                    | Address the element by test id                                  |
| Text or role that repeats on the screen                              | No strict mode: the first match wins without an error           | Scope to the parent, or assert `toHaveCount(1)`                 |
| Relying on the relaunch for isolation                                | The app keeps its data                                          | `app.clearData()`, or a fresh account                           |
| Hardcoded credential or PII                                          | Leaks in the repo and in the report                             | `process.env` sourced from the CI secret store                  |
| `fill(secret)` without `{ mask: true }`                              | The step title prints the typed text                            | `fill(secret, { mask: true })`                                  |
| Required assertion inside `if (await locator.isVisible())`           | Turns a real failure into a silent pass                         | Guard only genuinely optional UI                                |
| Asserting below the fold without a scroll                            | The element is present, correct, and off screen                 | `scrollIntoViewIfNeeded()` first                                |
| Assertion on something already on screen before the action           | It cannot be evidence that the action worked                    | Assert the transition                                           |
| `page.route`, `storageState`, or `page.goto` in a native test        | They act on a browser the test does not have                    | The table in "What Carries Over and What Does Not"              |
| `test` or `expect` imported from `@playwright/test` in a device spec | No `screen` device fixture, and no matchers for native locators | Import from `@mobilewright/test` or the suite's merged fixtures |
| One test covering six user journeys                                  | A failure names the test and hides the behavior                 | One journey per test, shared setup in fixtures                  |

## Mobilewright Test Checklist

Before merging a test:

- [ ] **Isolated**: app data cleared, or a fresh account used, wherever the test depends on persisted state
- [ ] **Asserts an outcome**: at least one retrying `expect(locator)` about the destination state
- [ ] **Every outcome can fail**: no discarded `isVisible()` read, and no absence assertion without an earlier presence or a visible anchor on the same screen
- [ ] **Test id first**: `getByTestId` wherever the app exposes an identifier
- [ ] **No positional selection**: no `.nth()`, `.first()`, `.last()`, or coordinates without a comment justifying it
- [ ] **No ambiguous locator**: repeated text, labels, and roles are scoped to a parent
- [ ] **No sleeps**: waits are assertions on a named condition
- [ ] **No secrets in the file**: credentials come from `process.env`, and secret fields are filled with `{ mask: true }`
- [ ] **Scrolled before asserted**: every element inside a scrolling section
- [ ] **Single journey**: one user-visible outcome per test
- [ ] **Tagged by priority**: `@P0` to `@P3`, so CI can select with `--grep`
- [ ] **Runs on both target platforms**, or declares its platform branch
- [ ] **Collected by the right runner**: `npx mobilewright test --list` shows it, and `npx playwright test --list` does not

## Integration Points

- **Used in workflows**: `*framework` (scaffold the suite), `*automate` (generate tests, in expand and red mode), `*test-review` (score test quality), `*ci` (device pipeline)
- **Related fragments**: `mobile-test-strategy.md` (what belongs on a device at all), `mobile-ci-device-lab.md` (the build under test and the CI mechanics), `evidence-integrity.md` (why a check that cannot fail is the most expensive defect in a suite), `test-priorities-matrix.md` (P0-P3 tagging), `test-quality.md` (determinism and isolation), `selector-resilience.md` (the browser counterpart of the locator hierarchy)
- **Tools**: `mobilewright test`, `mobilewright inspect`, `mobilewright codegen`, `mobilewright doctor`

_Source: Mobilewright 1.5.0 and 1.6.0 types, CLI help, package source, and documentation at <https://mobilewright.dev/docs>_
