/**
 * Tests for the write-time enforcement hook the `framework` workflow scaffolds.
 *
 * Two jobs, and the first one is the reason this file exists at all.
 *
 * 1. DRIFT. The hook's rules are rows from `criteria-registry.md`, and the
 *    registry is the single source of truth for both the predicate and the
 *    severity. Nothing stopped the two from disagreeing: a severity edited in the
 *    registry and not in the hook ships one number to the reviewer and another to
 *    the blocker. So every rule the hook implements is checked against its row,
 *    and every Absolute row in the registry must be either implemented or listed
 *    in DEFERRED with a reason. A new Absolute row fails this test until somebody
 *    decides which side it belongs on, which is the whole anti-rot mechanism.
 *
 * 2. BEHAVIOR. The hook blocks writes. A false positive there is worse than a
 *    missed violation, because it teaches the user to remove the hook. The cases
 *    below are mostly negative for that reason: a doc example in a comment, a
 *    `cy.wait('@alias')`, a `test.skip` with a documented reason, the device-spec
 *    rule on a web Playwright spec in the same repo.
 *
 * Usage: node test/test-enforce-hook.js
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hook = require('../skills/bmad-tea-framework/resources/hooks/tea-enforce.cjs');

const colors = {
  reset: '[0m',
  green: '[32m',
  red: '[31m',
  yellow: '[33m',
  cyan: '[36m',
  dim: '[2m',
};

let passed = 0;
let failed = 0;

function assert(condition, testName, errorMessage = '') {
  if (condition) {
    console.log(`${colors.green}✓${colors.reset} ${testName}`);
    passed += 1;
  } else {
    console.log(`${colors.red}✗${colors.reset} ${testName}`);
    if (errorMessage) console.log(`  ${colors.dim}${errorMessage}${colors.reset}`);
    failed += 1;
  }
}

// The registry table contract has one parser, in tools/validate-criteria-fragments.js.
// It was duplicated here, and two copies of the cell-count and id-shape rules can
// drift: a registry format change would then be caught by one tool and silently
// mis-parsed by the other, which is the failure both tools exist to prevent.
const { parseRegistryRows } = require('../tools/validate-criteria-fragments');

function run() {
  console.log(`${colors.cyan}========================================`);
  console.log('TEA Enforcement Hook Tests');
  console.log(`========================================${colors.reset}\n`);

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 1: Registry Drift${colors.reset}\n`);
  // ==========================================================================

  const rows = parseRegistryRows();
  assert(rows.length >= 30, `criteria-registry.md parsed (${rows.length} rows)`, 'expected at least 30 criterion rows');

  const byId = new Map(rows.map((row) => [row.id, row]));
  const validSeverities = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);
  assert(
    rows.every((row) => validSeverities.has(row.severity)),
    'every parsed row has a recognized severity (the parser is reading the right column)',
    rows
      .filter((row) => !validSeverities.has(row.severity))
      .map((row) => `${row.id}: "${row.severity}"`)
      .join(', '),
  );

  for (const rule of hook.RULES) {
    const row = byId.get(rule.id);
    assert(Boolean(row), `hook rule ${rule.id} exists in the registry`);
    if (!row) continue;
    assert(
      rule.severity === row.severity,
      `hook rule ${rule.id} carries the registry's severity (${row.severity})`,
      `hook says ${rule.severity}`,
    );
    assert(
      row.gate.startsWith('Absolute'),
      `hook rule ${rule.id} is an Absolute row`,
      `registry gate is "${row.gate}"; only Absolute rows are hook-eligible because the others need a per-file or per-repo gate the hook cannot evaluate`,
    );
    assert(rule.gate === 'Absolute', `hook rule ${rule.id} declares its gate`);
    assert(
      rule.action === 'block' || typeof rule.actionReason === 'string',
      `hook rule ${rule.id} states why it warns instead of blocking`,
      'a non-blocking rule must carry actionReason',
    );
    assert(typeof rule.fix === 'string' && rule.fix.length > 20, `hook rule ${rule.id} tells the agent how to fix it`);
  }

  const absoluteRows = rows.filter((row) => row.gate.startsWith('Absolute'));
  const implemented = new Set(hook.RULES.map((rule) => rule.id));
  const deferred = new Set(Object.keys(hook.DEFERRED));
  const unclassified = absoluteRows.filter((row) => !implemented.has(row.id) && !deferred.has(row.id));
  assert(
    unclassified.length === 0,
    `every Absolute registry row is implemented or deferred (${absoluteRows.length} rows)`,
    `unclassified: ${unclassified.map((row) => `${row.id} ${row.criterion}`).join(', ')} — add a rule to tea-enforce.cjs or an entry to DEFERRED explaining why a pattern cannot decide it`,
  );

  const overlap = [...implemented].filter((id) => deferred.has(id));
  assert(overlap.length === 0, 'no row is both implemented and deferred', overlap.join(', '));

  const strayDeferred = [...deferred].filter((id) => !byId.has(id) || !byId.get(id).gate.startsWith('Absolute'));
  assert(strayDeferred.length === 0, 'every DEFERRED entry names an Absolute registry row', strayDeferred.join(', '));

  assert(
    Object.values(hook.DEFERRED).every((reason) => typeof reason === 'string' && reason.length > 30),
    'every DEFERRED entry states a reason',
  );

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 2: Rules Fire (multi-language)${colors.reset}\n`);
  // ==========================================================================

  const config = { ...hook.DEFAULT_CONFIG };
  const scan = (file, source, options) => hook.scanContent(file, source, config, options);
  const ids = (findings) => findings.map((finding) => finding.rule.id).sort();

  const cases = [
    ['tests/a.spec.ts', 'test.only("x", async () => {\n  await go();\n});\n', 'C2', 'Playwright test.only'],
    ['tests/a.spec.ts', 'fdescribe("suite", () => {});\n', 'C2', 'Jasmine fdescribe'],
    ['tests/a.spec.ts', 'expect(true).toBe(true);\n', 'C3', 'boolean tautology'],
    ['tests/a.spec.ts', 'expect(user.id).toEqual(user.id);\n', 'C3', 'identifier compared to itself'],
    ['tests/a.spec.ts', 'await page.waitForTimeout(500);\n', 'H1', 'Playwright hard wait'],
    ['tests/a.cy.ts', 'cy.wait(2000);\n', 'H1', 'Cypress numeric wait'],
    ['tests/test_login.py', 'time.sleep(3)\n', 'H1', 'pytest hard wait'],
    ['tests/test_login.py', 'assert total == total\n', 'C3', 'python self-comparison'],
    ['src/LoginTest.java', 'Thread.sleep(1000);\n', 'H1', 'JUnit hard wait'],
    ['src/LoginTest.java', 'assertEquals(actual, actual);\n', 'C3', 'JUnit self-comparison'],
    // Formatters split chains across lines, and a per-line scan never saw these.
    ['tests/a.spec.ts', 'expect(actual)\n  .toBe(actual);\n', 'C3', 'self-comparison split across lines'],
    ['tests/a.spec.ts', 'test.only\n("x", async () => {});\n', 'C2', '.only split from its call'],
    ['tests/a.spec.ts', 'test\n  .only("x", async () => {});\n', 'C2', '.only on a continuation line'],
    ['tests/a.spec.ts', 'test["only"]("x", () => {});', 'C2', 'focused test through a bracket member'],
    ['tests/a.spec.ts', "test.describe['on' + 'ly']('suite', () => {});", 'C2', 'focus through a static computed member'],
    ['tests/a.spec.ts', 'const t = test;\nt[`only`]("x", () => {});', 'C2', 'focused test through a local alias'],
    [
      'tests/a.spec.ts',
      'import { test as check } from "@playwright/test";\ncheck["only"]("x", () => {});',
      'C2',
      'focused test through an imported alias',
    ],
    ['src/LoginTest.java', 'assertEquals(\n    actual,\n    actual);\n', 'C3', 'JUnit self-comparison split across lines'],
    ['pkg/login_test.go', 'assert.Equal(t, m["a"], m["a"])\n', 'C3', 'Go self-comparison'],
    ['pkg/login_test.go', 'assert.EqualValues(t,\n    m["a"],\n    m["a"])\n', 'C3', 'Go self-comparison split across lines'],
    ['tests/a.spec.ts', 'expect(`a\nb`).toBe(`a\nb`);\n', 'C3', 'identical multiline template literals'],
    // `${` is only interpolation at the start of a JavaScript template.
    ['pkg/login_test.go', 'assert.Equal(t, `${HOME}`, `${HOME}`)\n', 'C3', 'Go raw strings never interpolate'],
    ['src/LoginTest.java', 'assertEquals("`${value}", "`${value}");\n', 'C3', 'a backtick inside a Java string is data'],
    ['tests/a.spec.ts', 'expect("`${value}").toBe("`${value}");\n', 'C3', 'a backtick inside a quoted JS string is data'],
    // Operands are read with their string literals intact, so equal literals are equal.
    ['tests/a.spec.ts', "expect(result['actual']).toEqual(result['actual']);\n", 'C3', 'same bracket key on both sides'],
    ['pkg/login_test.go', 'time.Sleep(2 * time.Second)\n', 'H1', 'Go hard wait'],
    // H1 (#484): the other spellings of a hard wait in every language it covers.
    [
      'tests/a.spec.ts',
      'test("x", async () => {\n  await new Promise<void>((r) => setTimeout(r, 1000));\n});\n',
      'H1',
      'TypeScript Promise<void> executor',
    ],
    ['tests/a.spec.ts', 'await new Promise(function (r) { setTimeout(r, 1000); });\n', 'H1', 'function-expression Promise executor'],
    ['tests/a.spec.ts', 'await new Promise((resolve) => setTimeout(() => resolve(), 1000));\n', 'H1', 'timer that wraps the resolver'],
    ['tests/a.spec.ts', 'await new Promise((resolve, reject) => setTimeout(resolve, 50));\n', 'H1', 'two-parameter Promise executor'],
    ['tests/a.spec.ts', 'const wait = (ms) => new Promise((r) => setTimeout(r, ms));', 'H1', 'wait helper with a variable delay'],
    ['tests/a.spec.ts', 'await new Promise((r) => setTimeout(() => r(), TIMEOUTS.short));', 'H1', 'timer with a member delay'],
    [
      'tests/a.spec.ts',
      "import { scheduler } from 'node:timers/promises';\nawait scheduler.wait(makeDelay());",
      'H1',
      'scheduler wait with an expression delay',
    ],
    ['tests/a.spec.ts', 'import timers from "node:timers/promises";\nawait timers.setTimeout(ms);', 'H1', 'default timer import'],
    [
      'tests/a.spec.ts',
      'const { setTimeout: wait } = require("timers/promises");\nawait wait(ms);',
      'H1',
      'destructured timer alias from require',
    ],
    [
      'tests/a.spec.ts',
      'import * as util from "node:util";\nconst wait = util.promisify(setTimeout);\nawait wait(ms);',
      'H1',
      'promisified callback timer',
    ],
    ['tests/test_a.py', 'from time import sleep as nap\nnap(seconds)\n', 'H1', 'aliased Python sleep'],
    ['tests/test_a.py', 'import asyncio as aio\nawait aio.sleep(seconds)\n', 'H1', 'aliased Python asyncio namespace'],
    ['tests/a.spec.ts', 'await sleep(1000);\n', 'H1', 'a bare sleep() call'],
    ['tests/a.spec.ts', 'if (slow) { await sleep(1000); }\n', 'H1', 'a sleep() call inside a block'],
    ['tests/a.spec.ts', 'sleep(500);\nawait sleep(ms)\n', 'H1', 'bare sleep() statements and a variable argument'],
    ['tests/a.spec.ts', 'const done = cond ? sleep(1) : other;\n', 'H1', 'a sleep() call in a ternary is not a signature'],
    ['tests/a.spec.ts', 'const done = cond ?\n  sleep(1)\n  : other;\n', 'H1', 'a sleep() call in a multiline ternary'],
    ['tests/a.spec.ts', 'await sleep(compute(1, [2, 3]));\n', 'H1', 'a sleep() call with nested arguments'],
    ['tests/a.spec.ts', 'class A { run() { return sleep(1); } }\n', 'H1', 'a sleep() call inside a class method'],
    ['tests/a.spec.ts', 'await delay(300);\n', 'H1', 'a bare delay() call'],
    [
      'tests/a.test.js',
      'assert.deepStrictEqual([1, [1, 2]], [1, [1, 2]]);\n',
      'C3',
      'node:assert nested literals compared with themselves',
    ],
    ['tests/a.test.js', 'assert.equal(a, a,\n);\n', 'C3', 'node:assert self-comparison with a trailing comma'],
    ['tests/test_a.py', 'self.assertEqual({"a": [1, 2]}, {"a": [1, 2]})\n', 'C3', 'unittest nested literals compared with themselves'],
    [
      'tests/a.spec.ts',
      'import { delay } from "./helpers";\nawait delay(300);\n',
      'H1',
      'delay imported from a local helper is a real wait',
    ],
    [
      'tests/test_a.py',
      'async def test_x(page):\n    await asyncio.sleep(2)\n    assert page\n',
      'H1',
      'asyncio.sleep with a non-zero delay',
    ],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(0.5)\n', 'H1', 'asyncio.sleep with a fractional delay'],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(delay)\n', 'H1', 'asyncio.sleep with a variable delay'],
    ['tests/test_a.py', '    sleep(1)\n', 'H1', 'a bare Python sleep() call'],
    [
      'src/cart.test.tsx',
      'import { delay as mswDelay } from "msw";\nawait mswDelay(300);\nawait delay(300);\n',
      'H1',
      'a bare delay() beside an aliased msw delay is a different function',
    ],
    [
      'src/cart.test.tsx',
      'import * as msw from "msw";\nawait msw.delay(300);\nawait delay(300);\n',
      'H1',
      'a bare delay() beside a namespace msw import is a different function',
    ],
    [
      'src/cart.test.tsx',
      'const { delay: mswDelay } = require("msw");\nawait delay(300);\n',
      'H1',
      'a bare delay() beside a renamed msw require is a different function',
    ],
    [
      'src/cart.test.tsx',
      'import { http } from "msw";\nimport { delay } from "./helpers";\nawait delay(300);\n',
      'H1',
      'a local delay() in a file that imports other msw exports',
    ],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep( 1)\n', 'H1', 'asyncio.sleep with a spaced non-zero delay'],
    [
      'tests/test_a.py',
      'async def test_x(page):\n    await asyncio.sleep(\n        1\n    )\n',
      'H1',
      'asyncio.sleep with a multiline non-zero delay',
    ],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(01)\n', 'H1', 'asyncio.sleep(01) is not the zero yield'],
    [
      'src/test/java/LoginTest.java',
      'class LoginTest {\n  @Test void x() throws Exception {\n    TimeUnit.SECONDS.sleep(1);\n  }\n}\n',
      'H1',
      'TimeUnit.SECONDS.sleep',
    ],
    [
      'src/test/java/LoginTest.java',
      'import static java.util.concurrent.TimeUnit.SECONDS;\nSECONDS.sleep(1);\n',
      'H1',
      'static-imported SECONDS.sleep',
    ],
    [
      'src/test/kotlin/LoginTest.kt',
      'class LoginTest {\n  @Test fun x() {\n    TimeUnit.MILLISECONDS.sleep(500)\n  }\n}\n',
      'H1',
      'Kotlin TimeUnit sleep',
    ],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\t<-time.After(2 * time.Second)\n}\n', 'H1', 'Go bare receive from time.After'],
    // C3 (#485): the other assertion styles in every language it covers.
    ['tests/a.test.js', 'test("x", () => {\n  assert.strictEqual(result, result);\n});\n', 'C3', 'node:assert strictEqual self-comparison'],
    ['tests/a.test.js', 'assert.deepEqual(r.items, r.items, "same");\n', 'C3', 'assert.deepEqual self-comparison with a message'],
    ['tests/a.test.js', 'assert.equal(a, a);\nassert.deepStrictEqual(b, b);\n', 'C3', 'assert.equal and assert.deepStrictEqual'],
    ['tests/a.test.js', 'chai.assert.equal(result, result);\n', 'C3', 'chai.assert.equal self-comparison'],
    [
      'tests/test_a.py',
      'class T(unittest.TestCase):\n    def test_x(self):\n        self.assertEqual(result, result)\n',
      'C3',
      'unittest assertEqual self-comparison',
    ],
    ['tests/test_a.py', 'self.assertIs(result, result, "same object")\n', 'C3', 'unittest assertIs self-comparison with a message'],
    ['tests/test_b.py', 'def test_x():\n    assert True\n', 'C3', 'bare assert True'],
    ['tests/test_b.py', 'def test_x():\n    assert True, "always"\n', 'C3', 'assert True with a message'],
    [
      'src/test/java/ATest.java',
      'class ATest {\n  @Test void x() {\n    assertThat(result).isEqualTo(result);\n  }\n}\n',
      'C3',
      'AssertJ isEqualTo self-comparison',
    ],
    ['src/test/java/ATest.java', 'assertThat(result).isSameAs(result);\n', 'C3', 'AssertJ isSameAs self-comparison'],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\trequire.Equal(t, got, got)\n}\n', 'C3', 'testify require.Equal self-comparison'],
    ['pkg/a_test.go', 'require.EqualValues(t, got, got)\n', 'C3', 'testify require.EqualValues self-comparison'],
    // C1 (#486): disables the row missed, and the ones that still lack a reason.
    [
      'tests/a.spec.ts',
      'test.fixme("checkout", async ({ page }) => {\n  await expect(page).toHaveURL(/done/);\n});\n',
      'C1',
      'Playwright test.fixme with a title',
    ],
    ['tests/a.spec.ts', 'test("c", async () => {\n  test.fixme();\n});\n', 'C1', 'a bare test.fixme() in a body'],
    ['tests/a.spec.ts', 'test.describe.skip("group", () => {});\n', 'C1', 'a chained test.describe.skip'],
    ['tests/a.spec.ts', 'test.skip("upload", async ({ page }) => {});\n', 'C1', 'test.skip(title, fn) carries no reason'],
    [
      'tests/a.spec.ts',
      'test.skip("upload", { tag: "@x" }, async ({ page }) => {});\n',
      'C1',
      'test.skip(title, options, fn) carries no reason',
    ],
    [
      'tests/a.spec.ts',
      'test("u", async ({ browserName }) => {\n  test.skip(browserName === "webkit");\n});\n',
      'C1',
      'test.skip(condition) with no reason',
    ],
    [
      'tests/a.spec.ts',
      'test("u", async ({ browserName }) => {\n  test.skip(browserName === "webkit", "");\n});\n',
      'C1',
      'test.skip(condition, "") with an empty reason',
    ],
    ['tests/a.spec.ts', 'describe.skip("a, b", () => {});\n', 'C1', 'a comma inside the title is not a reason separator'],
    ['tests/test_a.py', '@unittest.skip\ndef test_x():\n    assert f() == 1\n', 'C1', 'a bare @unittest.skip'],
    ['tests/test_a.py', '@pytest.mark.skipif("sys.platform == win32")\ndef test_x():\n    pass', 'C1', 'skipif condition is not a reason'],
    ['tests/test_a.py', '@pytest.mark.skipif(True, reason="")\ndef test_x():\n    pass', 'C1', 'empty pytest reason'],
    ['src/FooTest.java', '@Test @Disabled @DisplayName("checkout") void checkout() {}', 'C1', 'another annotation supplies the string'],
    [
      'src/FooTest.java',
      '@Disabled("known issue") void a() {} @Disabled void b() {}',
      'C1',
      'skip annotations on the same line need separate reasons',
    ],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\tt.Skip()\n}\n', 'C1', 'Go t.Skip() with no reason'],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\tt.SkipNow()\n}\n', 'C1', 'Go t.SkipNow()'],
    ['pkg/a_test.go', 'func (s *Suite) TestX() {\n\ts.T().Skip()\n}\n', 'C1', 'Go s.T().Skip() through a suite'],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\tt.Skip("")\n}\n', 'C1', 'Go t.Skip("") with an empty reason'],
    [
      'mobilewright/tests/login.spec.ts',
      "import { sleep } from '@mobilewright/core';\nimport { test, expect } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await sleep(3000);\n  await expect(screen.getByTestId('home')).toBeVisible();\n});\n",
      'H1',
      'Mobilewright test that sleeps',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('login').tap();\n});\n",
      'C4',
      'Mobilewright spec that asserts nothing',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test, expect } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  // await expect(screen.getByTestId('home')).toBeVisible();\n  await screen.getByText('expect(this)').tap();\n});\n",
      'C4',
      'an unused expect import, a commented assertion and a string do not count as assertions',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  await screen.getByLabel('Name').fill(Array.from('abc').join(''));\n});\n",
      'C4',
      'Array.from is not an import, so it does not switch the check off',
    ],
    [
      'mobilewright/tests/login.spec.js',
      "const { test, expect } = require('@mobilewright/test');\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('x').tap();\n});\n",
      'C4',
      'an unused expect from require is not an assertion',
    ],
    [
      'mobilewright/tests/login.spec.js',
      "const { test, expect } = await import('@mobilewright/test');\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('x').tap();\n});\n",
      'C4',
      'an unused expect from a dynamic import is not an assertion',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('home').isVisible();\n});\n",
      'C4',
      'a discarded isVisible() read is not an assertion',
    ],
    [
      'vitest.config.pact.ts',
      'export default { test: { fileParallelism: false, maxWorkers: 4 } };\n',
      'H8',
      'pact config defeats serialization',
    ],
  ];

  for (const [file, source, expected, label] of cases) {
    const found = ids(scan(file, source));
    assert(found.includes(expected), `${expected} fires: ${label}`, `got [${found.join(', ')}] for ${file}`);
  }

  for (const [source, rule, expectedLines] of [
    [
      'import { test } from "@playwright/test";\ntest["only"]("focus", () => {});\n{\n  const test = widget;\n  test["only"]("value");\n}\ntest["only"]("again", () => {});',
      'C2',
      [2, 7],
    ],
    ['import { test } from "../support/merged-fixtures";\ntest["only"]("focus", () => {});', 'C2', [2]],
    ['import { test as verify } from "./merged-fixtures";\nverify["only"]("focus", () => {});', 'C2', [2]],
    [
      'import { setTimeout as wait } from "node:timers/promises";\nawait wait(ms);\nfunction exercise(wait) {\n  wait(ms);\n}\nawait wait(ms);',
      'H1',
      [2, 6],
    ],
    ['import { setTimeout as later } from "node:timers";\nawait new Promise(r => later(r, ms));', 'H1', [2]],
    ['import * as timers from "node:timers";\nawait new Promise(r => timers.setTimeout(r, ms));', 'H1', [2]],
    ['import * as timers from "node:timers";\nawait new Promise(r => timers.setTimeout(r, 0));', 'H1', []],
    ['const later = widget;\nawait new Promise(r => later(r, ms));', 'H1', []],
    [
      'import { setTimeout as wait } from "node:timers/promises";\nfunction probe(wait: (ms: number) => void): void { wait(50); }\nawait wait(50);',
      'H1',
      [3],
    ],
    [
      'import { setTimeout as timer } from "node:timers/promises";\nfunction run() { const pause = wait; pause(ms); }\nconst wait = timer;\nrun();',
      'H1',
      [2],
    ],
    ['const a = b; const b = a; a(ms);', 'H1', []],
    ['import { promisify } from "node:util"; const wait = promisify(wait); wait(ms);', 'H1', []],
    ['await new Promise(resolve => {\n  const ms = 300;\n  setTimeout(resolve, ms);\n});', 'H1', [3]],
    ['await new Promise((resolve, reject) => { const ms = 300; setTimeout(reject, ms); });', 'H1', []],
    ['await new Promise(resolve => { function timer(resolve) { setTimeout(resolve, 300); } });', 'H1', []],
    [
      'import { setTimeout } from "node:timers/promises";\nawait setTimeout(0x0);\nawait setTimeout(0b0_0);\nawait setTimeout(0x1);',
      'H1',
      [4],
    ],
    ['await delay(ms);\nawait delay(.5);\nawait delay(0);', 'H1', [1, 2]],
    ['const { test } = widget;\ntest["only"]("value");', 'C2', []],
    ['const { fixture: { test } } = widget;\ntest["only"]["each"](rows)("value");', 'C2', []],
    ['const { test } = require("@playwright/test");\ntest["only"]["each"](rows)("focus");', 'C2', [2]],
    ['for (const test of widgets) { test["only"]("value"); }\ntest["only"]("focus", () => {});', 'C2', [2]],
    ['for (const test of widgets) test["only"]("value");\ntest["only"]("focus", () => {});', 'C2', [2]],
  ]) {
    const actualLines = scan('tests/a.spec.ts', source)
      .filter((finding) => finding.rule.id === rule)
      .map((finding) => finding.line);
    assert(JSON.stringify(actualLines) === JSON.stringify(expectedLines), `${rule} resolves the binding at each call`, source);
  }

  const pythonScopes = [
    'from time import sleep',
    'async def helper():',
    '    from asyncio import (',
    '        sleep,',
    '    )',
    '    await sleep(0)',
    '    await sleep(1)',
    'def test_example():',
    '    sleep(0)',
  ].join('\n');
  const pythonHardWaitLines = scan('tests/test_a.py', pythonScopes)
    .filter((finding) => finding.rule.id === 'H1')
    .map((finding) => finding.line);
  assert(JSON.stringify(pythonHardWaitLines) === '[7,9]', 'H1 resolves Python imports in the scope of each call', pythonScopes);

  assert(
    ids(scan('vitest.config.pact.ts', 'export default { test: { pool: "forks" } };\n')).includes('H6'),
    'H6 fires: pact config omits fileParallelism: false',
  );

  const oversize = `${'const x = 1;\n'.repeat(1001)}`;
  assert(ids(scan('tests/big.spec.ts', oversize)).includes('H5'), 'H5 fires: file over 1000 lines');

  const skipped = ids(scan('tests/a.spec.ts', 'test.skip("checkout", async () => {});\n'));
  assert(skipped.includes('C1'), 'C1 fires: undocumented test.skip');

  // The comment check reads the raw line, because a stripped line has had its
  // comments blanked along with its strings. Reading it without knowing the
  // language, or without tracking string state, makes a `#` inside a JavaScript
  // test title look like a documented reason and silences the row.
  assert(
    ids(scan('tests/a.spec.ts', 'test.skip("renders # hashtag", () => {});\n')).includes('C1'),
    'C1 still fires: a # inside a JavaScript test title is not a comment',
  );
  assert(
    ids(scan('src/LoginTest.java', '@Disabled\nvoid rendersHashTag() { }\n')).includes('C1'),
    'C1 still fires: a bare @Disabled with no reason string',
  );
  assert(
    ids(scan('tests/test_login.py', '@pytest.mark.skip\ndef test_renders_hash():\n    pass\n')).includes('C1'),
    'C1 still fires: a bare @pytest.mark.skip',
  );
  assert(hook.commentIndex('test.skip("a # b", () => {});', 'js') === -1, 'commentIndex: # is not a comment marker in JavaScript');
  assert(hook.commentIndex('assert x == 1  # why', 'py') === 15, 'commentIndex: # is a comment marker in Python');
  assert(hook.commentIndex('const url = "http://x";', 'js') === -1, 'commentIndex: // inside a string literal is not a comment');
  assert(
    hook.RULES.find((rule) => rule.id === 'C1').action === 'warn',
    'C1 warns rather than blocks',
    'a blocking C1 would fight the API guidance that sanctions test.skip plus a FIXME',
  );

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 3: No False Positives${colors.reset}\n`);
  // ==========================================================================

  const clean = [
    [
      'tests/a.spec.ts',
      '// await page.waitForTimeout(500) is banned; use a web-first assertion\nawait expect(row).toBeVisible();\n',
      'H1 in a line comment',
    ],
    ['tests/a.spec.ts', '/*\n * Bad: await page.waitForTimeout(500)\n */\nawait expect(row).toBeVisible();\n', 'H1 in a block comment'],
    ['tests/a.spec.ts', 'const message = "call waitForTimeout(500) and you will flake";\n', 'H1 inside a string literal'],
    ['tests/a.spec.ts', 'cy.wait("@getUser");\n', 'aliased cy.wait is not a hard wait'],
    ['tests/a.spec.ts', 'expect(response.status()).toBe(200);\n', 'a real assertion is not tautological'],
    ['tests/a.spec.ts', 'expect(value).not.toBe(value);\n', '.not self-comparison always fails, so it is not C3'],
    ['tests/a.spec.ts', 'expect(value)\n  .not\n  .toBe(value);\n', 'a multiline .not self-comparison is not C3 either'],
    // Operands that differ only inside a string literal are different operands.
    ['tests/a.spec.ts', "expect(result['actual']).toEqual(result['expected']);\n", 'bracket keys differ'],
    ['tests/a.spec.ts', "expect(store.get('a')).toBe(store.get('b'));\n", 'call arguments differ'],
    ['tests/a.spec.ts', 'expect(`${id}-a`).toBe(`${id}-b`);\n', 'template literals differ'],
    ['tests/a.spec.ts', "expect(prefix + 'a').toBe(prefix + 'b');\n", 'a trailing literal is part of the operand'],
    ['tests/a.spec.ts', "expect(result['a b']).toEqual(result['ab']);\n", 'whitespace inside a string literal is part of the value'],
    ['tests/a.spec.ts', 'expect(/a b/).toEqual(/ab/);\n', 'whitespace inside a regex literal is part of the value'],
    ['tests/a.spec.ts', 'expect(`a\nb`).toBe(`ab`);\n', 'a newline inside a template literal is part of the value'],
    ['pkg/login_test.go', 'assert.Equal(t, `a\nb`, `ab`)\n', 'a newline inside a Go raw string is part of the value'],
    [
      'tests/a.spec.ts',
      'let i = 0;\nexpect(`${i++}`).toBe(`${i++}`);\n',
      'textually equal interpolated templates can evaluate differently',
    ],
    [
      'tests/a.spec.ts',
      'const x = (_strings, value) => value;\nlet i = 0;\nexpect(x`${i++}`).toBe(x`${i++}`);\n',
      'a tagged template interpolates even when the tag name ends in x',
    ],
    ['tests/test_login.py', 'assert d["a b"] == d["ab"]\n', 'python operands are not changed by the kept view'],
    ['src/LoginTest.java', 'assertEquals("a", "b");\n', 'JUnit string literals differ'],
    ['pkg/login_test.go', 'assert.Equal(t, m["a"], m["b"])\n', 'Go map keys differ'],
    ['tests/a.spec.ts', '/**\n * Never use test.only( in committed tests.\n */\ntest("x", async () => {});\n', 'C2 inside a doc comment'],
    [
      'tests/a.spec.ts',
      'test.skip("checkout", async () => {}); // FIXME: API returns 500, see TEA-412\n',
      'documented skip is not reported',
    ],
    ['tests/a.spec.ts', '// Skipped until the API is fixed\ntest.skip("checkout", async () => {});\n', 'skip documented on the line above'],
    [
      'tests/test_login.py',
      '@pytest.mark.skip(reason="upstream returns 500, see TEA-412")\ndef test_checkout():\n    pass\n',
      'a Python skip carrying its own reason string',
    ],
    [
      'src/LoginTest.java',
      '@Disabled("upstream returns 500, see TEA-412")\nvoid checkout() { }\n',
      'a JUnit @Disabled carrying its own reason string',
    ],
    [
      'tests/a.spec.ts',
      "const pattern = /it's only a test/;\nawait expect(row).toBeVisible();\n",
      'a regex literal containing a quote does not swallow the file',
    ],
    ['tests/test_login.py', '# time.sleep(3) would flake here\nassert total == expected\n', 'python comment is stripped'],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test, expect } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await expect(screen.getByTestId('home')).toBeVisible();\n});\n",
      'a Mobilewright spec that asserts is clean',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('home').waitFor({ state: 'visible' });\n});\n",
      'waitFor() throws on a timeout, so it counts as a check',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\nimport { signIn } from '../support/sign-in';\ntest('a', async ({ screen }) => {\n  await signIn(screen);\n});\n",
      'a Mobilewright spec with a project helper may assert inside it, so C4 stays with test-review',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test, expect } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  await expect.soft.poll(async () => (await device.getForegroundApp()).bundleId).toBe('com.example.app');\n});\n",
      'expect.soft.poll asserts',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test, expect } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  expect<string>(await screen.getByTestId('x').getText()).toBe('1');\n});\n",
      'expect with a type argument asserts',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test, expect as check } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  await check(screen.getByTestId('x')).toBeVisible();\n});\n",
      'an aliased expect asserts',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { strictEqual } from 'node:assert/strict';\nimport { test } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  strictEqual(await screen.getByTestId('x').getText(), 'Home');\n});\n",
      'a named node:assert import stays with test-review',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest.fail('rejects a bad link', async ({ device }) => {\n  await device.openUrl('bad://');\n});\n",
      'test.fail expects a failure, so it can fail',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\n// FIXME(APP-42): waiting on test ids\ntest.skip('checkout', async ({ screen }) => {\n  await screen.getByTestId('x').tap();\n});\n",
      "a documented skip is C1's subject",
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\nimport { assertHome } from \"./team's-helpers\";\ntest('a', async ({ screen, device }) => {\n  await assertHome(screen);\n});\n",
      'a helper path with an apostrophe is still an import',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\ntest('a', async ({ screen, device }) => {\n  const helpers = await import(helperPath);\n  await helpers.check(screen);\n});\n",
      'a computed import may hold the assertion',
    ],
    [
      'test/encode.test.ts',
      "import { strictEqual } from 'node:assert/strict';\ntest('encodes', () => {\n  strictEqual(Buffer.from('@mobilewright/test').toString(), '@mobilewright/test');\n});\n",
      'Buffer.from is not an import',
    ],
    [
      'test/role.test.ts',
      "import type { Role } from '@mobilewright/test';\ntest('unit', () => {\n  verifyRole('button' as Role);\n});\n",
      'a type-only import does not make a unit test native',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\nimport { expect as check } from 'mobilewright';\ntest('a', async ({ screen }) => {\n  await check(screen.getByTestId('x')).toBeVisible();\n});\n",
      'an aliased expect from the library package asserts',
    ],
    [
      'mobilewright/tests/login.spec.ts',
      "import { test } from '@mobilewright/test';\nimport { \"assert-home\" as assertHome } from './helpers';\ntest('a', async ({ screen }) => {\n  await assertHome(screen);\n});\n",
      'a quoted import name does not hide a helper import',
    ],
    [
      'e2e/login.spec.ts',
      "import { test } from '@playwright/test';\ntest('a', async ({ page }) => {\n  await page.getByTestId('login').click();\n});\n",
      'a web Playwright spec does not open the Mobilewright half of C4',
    ],
    [
      'e2e/login.spec.ts',
      "// moved from '@mobilewright/test'\nimport { test } from '@playwright/test';\nconst note = \"from '@mobilewright/test'\";\ntest('a', async ({ page }) => {\n  await page.getByTestId(note).click();\n});\n",
      'a comment or a string naming Mobilewright does not make a web spec native',
    ],
    [
      'vitest.config.pact.ts',
      'export default { test: { fileParallelism: false, maxWorkers: 1, isolate: true } };\n',
      'a correct pact config is clean',
    ],
    // H1 (#478): code that names a wait without waiting.
    [
      'src/cart.test.tsx',
      'import { http, HttpResponse, delay } from "msw";\ntest("spin", async () => {\n  server.use(http.get("/api/cart", async () => {\n    await delay(300);\n    return HttpResponse.json({ items: [] });\n  }));\n});\n',
      'MSW delay() simulates server latency',
    ],
    [
      'src/cart.test.tsx',
      "import {\n  http,\n  delay,\n} from 'msw';\nserver.use(http.get('/x', async () => { await delay(150); }));\n",
      'a multiline MSW import of delay',
    ],
    ['src/cart.test.tsx', 'import { delay } from "msw/node";\nawait delay(150);\n', 'delay imported from an msw subpath'],
    [
      'src/cart.test.tsx',
      'import { http, delay } from "msw";\nimport msw, { delay as d } from "msw";\n',
      'import-only msw lines are clean',
    ],
    ['src/cart.test.tsx', 'import msw, { delay } from "msw";\nawait delay(150);\n', 'delay imported beside a default msw import'],
    ['src/cart.test.tsx', 'import { delay as mswDelay } from "msw";\nawait mswDelay(300);\n', 'an aliased msw delay'],
    ['tests/a.spec.ts', 'import { delay as sleep } from "msw";\nawait sleep(100);', 'MSW delay aliased to sleep'],
    ['tests/a.spec.ts', 'const test = widget;\ntest["only"]("value");', 'unrelated bracket member on a locally bound object'],
    ['tests/a.spec.ts', 'const example = `test["only"]("example", () => {})`;', 'focus example inside a template literal'],
    [
      'tests/a.spec.ts',
      'const doc = `import { setTimeout as wait } from "node:timers/promises";`;\nawait wait(ms);',
      'import in a literal',
    ],
    ['tests/a.spec.ts', 'await new Promise((r) => setTimeout(r, 0));', 'Promise timer used to yield'],
    ['tests/a.spec.ts', 'await delay(0.0);', 'bare delay used to yield'],
    ['tests/test_a.py', 'from asyncio import sleep\nawait sleep(0, result=1)\n', 'imported asyncio sleep used to yield'],
    ['src/cart.test.tsx', 'import * as msw from "msw";\nawait msw.delay(300);\n', 'a namespace msw delay'],
    ['src/cart.test.tsx', 'const { delay } = require("msw");\nawait delay(300);\n', 'an msw delay destructured from require'],
    ['src/cart.test.tsx', 'const { delay: mswDelay } = require("msw/node");\nawait mswDelay(300);\n', 'a renamed msw delay from require'],
    [
      'tests/fake-device.spec.ts',
      'const fakeDevice = {\n  sleep() { return Promise.resolve(); },\n};\ntest("x", async () => { await expect(fakeDevice.sleep()).resolves.toBeUndefined(); });\n',
      'an object method named sleep',
    ],
    ['tests/a.spec.ts', 'function sleep(ms) { return new Promise((r) => r(ms)); }\n', 'a function declaration named sleep'],
    ['tests/a.spec.ts', 'class Device {\n  async sleep() { this.asleep = true; }\n}\n', 'an async class method named sleep'],
    [
      'tests/a.spec.ts',
      'class Device {\n  sleep(ms: number): Promise<void> { return this.pause(ms); }\n}\n',
      'a typed class method named sleep',
    ],
    ['tests/a.spec.ts', 'await expect(fakeDevice.sleep()).resolves.toBeUndefined();\n', 'a member call sleep() is not a bare sleep'],
    ['tests/a.spec.ts', 'interface Clock {\n  sleep(ms: number): Promise<void>;\n}\n', 'an interface sleep signature'],
    ['tests/a.spec.ts', 'interface Clock { sleep(ms: number): Promise<void>; }\n', 'a one-line interface sleep signature'],
    [
      'tests/a.spec.ts',
      'interface Clock {\n  now(): number\n  sleep(ms: number): Promise<void>\n}\n',
      'a newline-separated interface signature',
    ],
    ['tests/a.spec.ts', 'declare function sleep(ms: number): Promise<void>;\n', 'a declare function sleep signature'],
    ['tests/a.spec.ts', 'abstract class A {\n  abstract sleep(ms: number): Promise<void>;\n}\n', 'an abstract sleep signature'],
    ['tests/a.spec.ts', 'type C = { sleep(ms: number): void }\n', 'a type literal sleep signature'],
    ['tests/a.spec.ts', 'class A {\n  sleep(): void;\n  sleep(ms?: number): void {}\n}\n', 'an overload list for sleep'],
    ['tests/a.spec.ts', 'class A { sleep(cb: () => void) {} }\n', 'a sleep definition whose parameter is a function type'],
    ['tests/a.spec.ts', 'class A { sleep(): { ok: boolean } { return { ok: true }; } }\n', 'a sleep definition returning a type literal'],
    [
      'tests/a.spec.ts',
      'class A {\n  async sleep(ms: number): Promise<{ ok: boolean }> {\n    return { ok: true };\n  }\n}\n',
      'a sleep definition returning a generic type literal',
    ],
    [
      'tests/a.spec.ts',
      'const o = {\n  sleep(opts: { ms: number }) {\n    return opts;\n  },\n};\n',
      'a sleep method taking an object parameter',
    ],
    ['tests/a.spec.ts', 'nockScope.delay(200);\nfakeDevice.delay(300);\n', 'a member delay() call belongs to a library'],
    [
      'tests/a.spec.ts',
      'await new Promise((res, rej) => setTimeout(() => rej(new Error("timed out")), 5000));\n',
      'a setTimeout that rejects is a timeout guard',
    ],
    [
      'tests/a.spec.ts',
      'await new Promise((res, rej) => {\n  emitter.on("done", res);\n  setTimeout(() => rej(new Error("t")), 5000);\n});\n',
      'a rejecting timeout guard beside a real signal',
    ],
    ['tests/test_a.py', 'class FakeDevice:\n    def sleep(self):\n        pass\n', 'a Python method named sleep'],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(0)\n', 'asyncio.sleep(0) is a cooperative yield'],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(0.0)\n', 'asyncio.sleep(0.0) is a cooperative yield'],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep( 0)\n', 'asyncio.sleep( 0) with a leading space is a yield'],
    ['tests/test_a.py', 'async def test_x(page):\n    await asyncio.sleep(\n        0\n    )\n', 'a multiline asyncio.sleep(0) is a yield'],
    [
      'src/test/kotlin/LoginTest.kt',
      'class LoginTest {\n  @Test fun x() = runTest {\n    delay(1000)\n  }\n}\n',
      'Kotlin delay() under runTest advances virtual time',
    ],
    ['src/test/java/LoginTest.java', 'long ms = TimeUnit.SECONDS.toMillis(1);\n', 'TimeUnit conversions are not a sleep'],
    [
      'pkg/a_test.go',
      'func TestX(t *testing.T) {\n\tselect {\n\tcase v := <-ch:\n\t\t_ = v\n\tcase <-time.After(5 * time.Second):\n\t\tt.Fatal("timeout")\n\t}\n}\n',
      'a time.After case in a select is a timeout guard',
    ],
    [
      'pkg/a_test.go',
      'func TestX(t *testing.T) {\n\ttimeout := time.After(5 * time.Second)\n\t_ = timeout\n}\n',
      'a time.After timer kept in a variable',
    ],
    // C3 (#485): comparisons that can differ, and calls that are not the tautology.
    ['tests/a.test.js', 'assert.strictEqual(result, expected);\n', 'node:assert against a different value'],
    ['tests/a.test.js', 'assert.strictEqual(next(), next());\n', 'node:assert operands that are calls can differ'],
    ['tests/a.test.js', 'assert.deepStrictEqual([1, [1, 2]], actual);\n', 'node:assert nested array literal against a variable'],
    ['tests/a.test.js', 'assert.deepStrictEqual({ a: [1, 1] }, actual);\n', 'node:assert nested object literal against a variable'],
    ['tests/a.test.js', 'chai.assert.deepEqual(fn(1, 2), fn(1, 2));\n', 'chai operands that are calls can differ'],
    ['tests/test_a.py', 'self.assertEqual([1, [1, 2]], actual)\n', 'unittest nested list literal against a variable'],
    ['tests/test_a.py', 'self.assertEqual({"a": 1, "b": 1}, actual)\n', 'unittest dict literal against a variable'],
    ['tests/a.test.js', 'expect([1, [1, 2]]).toEqual(actual);\n', 'expect nested literal against a variable'],
    ['src/test/java/ATest.java', 'assertEquals(new int[]{1, 1}, actual);\n', 'JUnit array initializer against a variable'],
    ['src/test/java/ATest.java', 'assertEquals(actual, new int[]{1, 1});\n', 'JUnit variable against an array initializer'],
    ['src/test/java/ATest.java', 'assertThat(new int[]{1, 1}).isEqualTo(actual);\n', 'AssertJ array initializer against a variable'],
    ['pkg/a_test.go', 'assert.Equal(t, []int{1, 1}, actual)\n', 'Go slice literal against a variable'],
    ['pkg/a_test.go', 'assert.Equal(t, actual, map[string][]int{"a": {1, 1}})\n', 'Go variable against a nested literal'],
    ['tests/a.test.js', 'assert.notStrictEqual(a, a);\n', 'notStrictEqual self-comparison always fails'],
    ['tests/a.test.js', 'customAssert.equal(a, a);\n', 'a custom assert helper is not node:assert'],
    [
      'tests/test_a.py',
      'class T:\n    def test_x(self):\n        self.assertEqual(result, 3)\n',
      'unittest assertEqual against a constant',
    ],
    ['tests/test_a.py', 'class T:\n    def test_x(self):\n        self.assertEqual(1, 1 + 0)\n', 'unittest operands that differ textually'],
    ['tests/test_b.py', 'def test_x():\n    assert True == flag\n', 'assert True == flag compares a variable'],
    ['tests/test_b.py', 'def test_x():\n    assert True is flag\n', 'assert True is flag compares a variable'],
    ['src/test/java/ATest.java', 'assertThat(result).isEqualTo(expected);\n', 'AssertJ against a different value'],
    ['src/test/java/ATest.java', 'assertThat(r).extracting(x).isEqualTo(r);\n', 'AssertJ after a chained call is a different subject'],
    ['pkg/a_test.go', 'require.Equal(t, want, got)\n', 'testify require against a different value'],
    // C1 (#486): a reason inside the call is documentation.
    [
      'tests/b.spec.ts',
      'test("upload", async ({ page, browserName }) => {\n  test.skip(browserName === "webkit", "WebKit lacks the File System Access API");\n});\n',
      'Playwright test.skip(condition, "reason")',
    ],
    [
      'tests/a.spec.ts',
      'test("c", async ({ browserName }) => {\n  test.fixme(browserName === "webkit", "bug 123");\n});\n',
      'Playwright test.fixme(condition, "reason")',
    ],
    [
      'tests/a.spec.ts',
      'test("c", async ({ browserName }) => {\n  test.skip(browserName === \'webkit\', `needs the API, see TEA-412`);\n});\n',
      'a single-quoted condition with a template-literal reason',
    ],
    ['tests/a.spec.ts', '// FIXME: upstream bug 12\ntest.fixme("c", async () => {});\n', 'test.fixme documented on the line above'],
    ['tests/a.spec.ts', 'test.fixme("c", async () => {}); // upstream bug 12\n', 'test.fixme documented by a trailing comment'],
    [
      'tests/test_a.py',
      '@unittest.skip("upstream bug 12")\ndef test_x():\n    assert f() == 1\n',
      '@unittest.skip carrying its own reason',
    ],
    [
      'tests/test_a.py',
      '@unittest.skipIf(sys.platform == "win32", "posix only")\ndef test_x():\n    pass\n',
      '@unittest.skipIf carrying its own reason',
    ],
    [
      'tests/test_a.py',
      '@pytest.mark.skipif(\n    has_issue(),\n    reason="fixed upstream",\n)\ndef test_x():\n    pass',
      'multiline pytest reason',
    ],
    ['src/FooTest.java', '@org.junit.jupiter.api.Disabled(value = "upstream issue")\nvoid checkout() {}', 'named JUnit reason'],
    [
      'pkg/a_test.go',
      'func TestX(t *testing.T) {\n\tif testing.Short() {\n\t\tt.Skip("integration; run without -short")\n\t}\n}\n',
      'Go t.Skip("reason")',
    ],
    ['pkg/a_test.go', 'func TestX(t *testing.T) {\n\tt.Skipf("needs %s", "docker")\n}\n', 'Go t.Skipf with a format string'],
    [
      'pkg/a_test.go',
      'func TestX(t *testing.T) {\n\tt.Skip() // flaky on CI, see TEA-412\n}\n',
      'Go t.Skip() documented by a trailing comment',
    ],
    [
      'pkg/a_test.go',
      'func TestX(t *testing.T) {\n\t// flaky on CI, see TEA-412\n\tt.SkipNow()\n}\n',
      'Go t.SkipNow() documented on the line above',
    ],
  ];

  for (const [file, source, label] of clean) {
    const found = ids(scan(file, source));
    assert(found.length === 0, `no violation: ${label}`, `got [${found.join(', ')}] for ${file}`);
  }

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 4: Gates${colors.reset}\n`);
  // ==========================================================================

  assert(
    scan('src/app/checkout.ts', 'await page.waitForTimeout(500);\n').length === 0,
    'a production file outside the test globs is not scanned',
  );

  const tapOnly =
    "import { test } from '@mobilewright/test';\ntest('a', async ({ screen }) => {\n  await screen.getByTestId('login').tap();\n});\n";
  const webOnly = { ...hook.DEFAULT_CONFIG, testGlobs: ['tests/**/*.spec.ts'] };
  assert(
    hook.scanContent('mobilewright/specs/login.spec.ts', tapOnly, webOnly).length === 0,
    'a repo whose globs do not cover the device suite cannot fire the device rows',
    'this is the registry Gate column honoured structurally: a closed gate is not a violation',
  );
  // An install from before Mobilewright still has flow globs in its config.
  const oldGlobs = { ...hook.DEFAULT_CONFIG, testGlobs: ['.maestro/**/*.{yaml,yml}'] };
  assert(
    hook.scanContent('.maestro/login.yaml', 'appId: x\n---\n- launchApp\n- sleep: 3000\n', oldGlobs).length === 0 &&
      !hook.DEFAULT_CONFIG.testGlobs.some((glob) => /ya?ml/.test(glob)),
    'a YAML file has no rules, even when an older config still names it',
  );

  const noPact = { ...hook.DEFAULT_CONFIG, pactConfigGlobs: [] };
  assert(
    hook.scanContent('vitest.config.pact.ts', 'export default { test: {} };\n', noPact).length === 0,
    'a repo with no pact config glob cannot fire H6/H8',
  );

  const k6 = { ...hook.DEFAULT_CONFIG, testGlobs: ['**/*.spec.js', 'k6/**/*.js'], excludeGlobs: ['k6/**'] };
  assert(
    hook.scanContent('k6/checkout-load.js', "import { sleep } from 'k6';\nexport default function () {\n  sleep(1);\n}\n", k6).length === 0,
    'excludeGlobs keeps H1 off k6 scripts, where sleep() is the correct way to model think-time',
  );

  const disabled = { ...hook.DEFAULT_CONFIG, disabledRules: ['H1'] };
  assert(
    hook.scanContent('tests/a.spec.ts', 'await page.waitForTimeout(500);\n', disabled).length === 0,
    'disabledRules turns a rule off for the project',
  );

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 5: Fragment vs Whole File${colors.reset}\n`);
  // ==========================================================================

  assert(
    ids(scan('tests/big.spec.ts', 'const x = 1;\n', { fragmentOnly: true })).length === 0,
    'file-scope rules do not run against an Edit fragment',
  );
  assert(
    ids(scan('mobilewright/tests/login.spec.ts', tapOnly, { fragmentOnly: true })).length === 0,
    'C4 does not fire on a fragment of a Mobilewright spec',
  );
  assert(
    ids(scan('tests/a.spec.ts', 'await page.waitForTimeout(500);\n', { fragmentOnly: true })).includes('H1'),
    'line-scope rules still run against an Edit fragment',
  );

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 6: Payload Handling${colors.reset}\n`);
  // ==========================================================================

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-enforce-'));
  try {
    fs.mkdirSync(path.join(sandbox, 'tests'), { recursive: true });
    const specPath = path.join(sandbox, 'tests', 'checkout.spec.ts');
    fs.writeFileSync(specPath, 'test.only("checkout", async () => {});\n');

    const bashTargets = hook.targetsFromPayload(
      { tool_name: 'Bash', tool_input: { command: "cat > tests/checkout.spec.ts <<'EOF'\ntest.only('x', () => {});\nEOF" } },
      hook.DEFAULT_CONFIG,
      sandbox,
    );
    assert(
      bashTargets.some((target) => target.endsWith(path.join('tests', 'checkout.spec.ts'))),
      'a Bash heredoc write names a target the post pass can re-read',
      `got ${JSON.stringify(bashTargets)}`,
    );

    const sedTargets = hook.targetsFromPayload(
      { tool_name: 'Bash', tool_input: { command: "sed -i '' 's/a/b/' tests/checkout.spec.ts" } },
      hook.DEFAULT_CONFIG,
      sandbox,
    );
    assert(sedTargets.length === 1, 'a sed -i write names a target', `got ${JSON.stringify(sedTargets)}`);

    assert(
      hook.scanFile(specPath, hook.DEFAULT_CONFIG, sandbox).some((finding) => finding.rule.id === 'C2'),
      'the post pass re-reads the file from disk and finds what Bash wrote',
    );

    const outside = hook.targetsFromPayload(
      { tool_name: 'Bash', tool_input: { command: 'cat > /etc/hosts.spec.ts' } },
      hook.DEFAULT_CONFIG,
      sandbox,
    );
    assert(outside.length === 0, 'a path outside the project root is never scanned');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }

  const multi = hook.fragmentsFromPayload({
    tool_name: 'MultiEdit',
    tool_input: { edits: [{ new_string: 'a' }, { new_string: 'b' }] },
  });
  assert(multi.length === 2 && multi.every((fragment) => fragment.fragmentOnly), 'MultiEdit contributes every edit as a fragment');

  assert(hook.main(['--pre']) === 0, 'an empty payload fails open');

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 6b: Pre-Write Edits In Context${colors.reset}\n`);
  // ==========================================================================

  // An Edit's new_string read on its own is read out of context. These run the
  // hook as Claude Code does: a payload on stdin, the project on disk, the exit code.
  const editProject = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-enforce-edit-'));
  try {
    fs.mkdirSync(path.join(editProject, 'tests'), { recursive: true });
    const spec = path.join(editProject, 'tests', 'a.spec.ts');
    const docBlock = '/**\n * Rules for this suite.\n * Keep it fast.\n */\n';
    const body = 'test("x", async () => {\n  expect(1).toBe(2);\n});\n';
    const runPre = (payload) => {
      const { spawnSync } = require('node:child_process');
      const hookFile = path.join(__dirname, '..', 'skills', 'bmad-tea-framework', 'resources', 'hooks', 'tea-enforce.cjs');
      const result = spawnSync(process.execPath, [hookFile, '--pre'], {
        cwd: editProject,
        env: { ...process.env, CLAUDE_PROJECT_DIR: editProject },
        input: JSON.stringify(payload),
        encoding: 'utf8',
      });
      return { status: result.status, stderr: result.stderr };
    };
    const edit = (old_string, new_string, extra = {}) => ({
      tool_name: 'Edit',
      tool_input: { file_path: spec, old_string, new_string, ...extra },
    });

    fs.writeFileSync(spec, docBlock + body);
    assert(
      runPre(edit(' * Keep it fast.', ' * Never use test.only( in committed tests.')).status === 0,
      'an edit inside an existing block comment is read as a comment',
    );
    const split = runPre(edit('test("x"', 'test.only\n("x"'));
    assert(
      split.status === 2 && split.stderr.includes('tests/a.spec.ts:5') && !split.stderr.includes('edited fragment'),
      'a violation the edit completes across lines is blocked at its line in the proposed file',
      split.stderr,
    );
    assert(
      runPre({
        tool_name: 'MultiEdit',
        tool_input: {
          file_path: spec,
          edits: [
            { old_string: 'expect(1).toBe(2)', new_string: 'expect(v).toBe(w)' },
            { old_string: 'toBe(w)', new_string: 'toBe(v)' },
          ],
        },
      }).status === 2,
      'MultiEdit steps apply in order, so a tautology only the second step completes is blocked',
    );
    assert(
      runPre(edit('expect(1).toBe(2)', 'expect(text).toBe(`$&${x}`)')).status === 0,
      'a replacement containing $& is spliced literally, not read as a replace pattern',
    );

    // A violation already in the file is --post's to report. Blocking an unrelated
    // edit on it would stop the agent fixing the file one edit at a time.
    fs.writeFileSync(spec, 'test.only("a", async () => {});\ntest.only("b", async () => {});\n');
    assert(runPre(edit('test.only("a"', 'test("a"')).status === 0, 'an edit that removes one of two existing violations is allowed');
    assert(
      runPre(edit('test.only("b", async () => {});\n', 'test.only("b", async () => {});\ntest.only("b", async () => {});\n')).status === 2,
      'an edit that duplicates an existing violating line still adds one',
    );

    fs.writeFileSync(spec, 'test.only("x", () => {}); // old note\n');
    assert(runPre(edit('old note', 'new note')).status === 0, 'rewording a comment beside an existing violation is not a new violation');
    assert(
      runPre(edit('test.only("x", () => {}); // old note', 'test.only("x", () => {}); // new note')).status === 0,
      'an edit spanning the whole line keeps the existing violation it rewrites',
    );
    fs.writeFileSync(spec, `/*${'x'.repeat(120)}*/ expect(x).toBe(x);\n`);
    assert(
      runPre(edit('expect(x).toBe(x);', 'expect(x).toBe(x); expect(y).toBe(y);')).status === 2,
      'a second violation added to a line that already has one is blocked',
    );

    // H5 now runs on edits, judged against the file as it was.
    fs.writeFileSync(spec, 'const x = 1;\n'.repeat(999));
    assert(
      runPre(edit('const x = 1;\n', 'const x = 1;\nconst y = 2;\nconst z = 3;\n')).status === 2,
      'an edit that pushes the file past the line limit is blocked',
    );
    fs.writeFileSync(spec, 'const x = 1;\n'.repeat(1100));
    assert(
      runPre(edit('const x = 1;\nconst x = 1;\n', 'const x = 1;\n')).status === 0,
      'an edit to a file already over the limit is not blocked for the size it already had',
    );

    const missing = path.join(editProject, 'tests', 'new.spec.ts');
    assert(
      runPre({ tool_name: 'Edit', tool_input: { file_path: missing, old_string: '', new_string: 'test.only("x", () => {});\n' } })
        .status === 2,
      'an Edit that creates a file from an empty old_string is scanned as that file',
    );
    fs.writeFileSync(spec, body);
    const fallback = runPre(edit('not in the file', 'test.only("x", () => {});'));
    assert(
      fallback.status === 2 && fallback.stderr.includes('edited fragment'),
      'an old_string the Edit tool would reject falls back to scanning the fragment',
      fallback.stderr,
    );
  } finally {
    fs.rmSync(editProject, { recursive: true, force: true });
  }

  console.log('');

  // ==========================================================================
  console.log(`${colors.yellow}Test Suite 7: Hook Self-Integrity${colors.reset}\n`);
  // ==========================================================================

  const setupGuide = fs.readFileSync(path.resolve(__dirname, '../skills/bmad-tea-framework/steps-c/step-04-docs-and-scripts.md'), 'utf8');
  for (const glob of hook.DEFAULT_CONFIG.pactConfigGlobs) {
    assert(setupGuide.includes(`\`${glob}\``), `framework setup preserves Pact config glob ${glob}`);
  }
  for (const [file, content] of [
    ['e2e/a.spec.ts', 'first();\nsleep(100);\n'],
    ['tests/test_a.py', 'first()\nsleep(100)\n'],
  ]) {
    const finding = hook.scanContent(file, content, {}).find((value) => value.rule.id === 'H1');
    assert(finding?.line === 2, `hard wait keeps its source line in ${file}`);
  }
  for (const [file, content] of [
    [
      'src/FooTest.java',
      'class FooTest { String text = """\nfixture' + String.fromCodePoint(92, 92) + '"""; void test() { Thread.sleep(100); } }',
    ],
    ['src/FooTest.kt', 'val text = """\nfixture' + String.fromCodePoint(92) + '"""; fun test() { Thread.sleep(100); }'],
  ]) {
    assert(
      hook.scanContent(file, content, {}).some((value) => value.rule.id === 'H1'),
      `code after escaped multiline delimiter remains visible in ${file}`,
    );
  }

  // Drive the public hook entry point with real Write payloads.
  const payloadProject = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-hook-regressions-'));
  try {
    const { spawnSync } = require('node:child_process');
    const hookFile = path.resolve(__dirname, '../skills/bmad-tea-framework/resources/hooks/tea-enforce.cjs');
    for (const [file, content, expected, label] of [
      ['e2e/a.spec.ts', 'await new Promise(r => setTimeout(r, 1000));', 2, 'Promise timer blocks'],
      ['e2e/a.spec.mts', "import { setTimeout as wait } from 'node:timers/promises';\nawait wait(ms);", 2, 'aliased timer blocks in .mts'],
      [
        'e2e/a.spec.cts',
        "const { setTimeout: wait } = require('node:timers/promises');\nawait wait(0.0);",
        0,
        'literal zero timer passes in .cts',
      ],
      [
        'e2e/a.spec.cts',
        "const { setTimeout: wait } = require('node:timers/promises');\nawait wait(1);",
        2,
        'nonzero timer triggers H1 in .cts',
      ],
      ['e2e/a.spec.ts', 'test["only"]("x", () => {});', 2, 'bracket focus blocks'],
      ['e2e/a.spec.ts', 'await new Promise((resolve, reject) => {\n setTimeout(resolve, 1000);\n});', 2, 'multiline Promise timer blocks'],
      ['e2e/a.spec.ts', "import { setTimeout } from 'node:timers/promises';\nawait setTimeout(1000);", 2, 'awaited timer blocks'],
      ['e2e/a.spec.ts', 'await setTimeout(\n 1000\n);', 2, 'multiline awaited timer blocks'],
      ['e2e/a.spec.ts', 'setTimeout(() => recordEvent(), 1000);', 0, 'unawaited callback stays with review'],
      ['e2e/a.spec.ts', '// await setTimeout(1000);\nconst example = "await setTimeout(1000)";', 0, 'timer examples stay inert'],
      ['e2e/a.spec.ts', 'await clock.setTimeout(1000);', 0, 'object method stays with review'],
      ['vitest.config.pact.ts', 'export default {fileParallelism:false, maxWorkers:2.0};', 2, 'decimal worker count blocks'],
      ['vitest.config.pact.ts', 'export default {fileParallelism:false, maxWorkers:2_000};', 2, 'numeric separator worker count blocks'],
      ['vitest.config.pact.ts', 'export default {fileParallelism:false, maxWorkers:4e0};', 2, 'exponent worker count blocks'],
      ['vitest.config.pact.ts', "export default {fileParallelism:false, maxWorkers:'4'};", 2, 'quoted worker count blocks'],
      [
        'vitest.config.pact.ts',
        'export default {fileParallelism:false, maxConcurrency:1, minWorkers:"4"};',
        2,
        'later quoted count blocks',
      ],
      ['vitest.config.pact.ts', "export default {fileParallelism:false, maxWorkers:'1'};", 0, 'single quoted worker passes'],
      [
        'vitest.config.pact.ts',
        'export default {fileParallelism:false, note: "maxWorkers: \'4\'"};',
        0,
        'quoted setting example stays inert',
      ],
      ['vitest.config.pact.ts', "export default {fileParallelism:false}; // maxWorkers:'4'", 0, 'comment setting stays inert'],
      ['src/FooTest.java', 'class FooTest { String doc = """\nThread.sleep(100)\n"""; }', 0, 'Java text block stays inert'],
      [
        'src/FooTest.java',
        'class FooTest { String doc = """\nfixture\n"""; void test() {Thread.sleep(100);} }',
        2,
        'Java code after text block blocks',
      ],
      ['app/src/test/kotlin/FooTest.kt', 'val text = """\nThread.sleep(100)\n"""', 0, 'Kotlin raw string stays inert'],
      ['app/src/test/kotlin/FooTest.kt', 'fun t() {Thread.sleep(100)}', 2, 'Kotlin conventional path blocks'],
      ['app/src/test/kotlin/FooTests.kt', 'fun t() {Thread.sleep(100)}', 2, 'Kotlin Tests suffix blocks'],
      ['app/src/test/kotlin/FooIT.kt', 'fun t() {Thread.sleep(100)}', 2, 'Kotlin IT suffix blocks'],
      ['mobilewright/tests/login.spec.ts', tapOnly, 2, 'device spec with only taps blocks'],
      [
        'e2e/login.spec.ts',
        tapOnly.replace('@mobilewright/test', '@playwright/test'),
        0,
        'the same text on the web runner stays with review',
      ],
    ]) {
      const result = spawnSync(process.execPath, [hookFile, '--pre'], {
        cwd: payloadProject,
        env: { ...process.env, CLAUDE_PROJECT_DIR: payloadProject },
        input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: file, content } }),
        encoding: 'utf8',
        timeout: 10_000,
      });
      assert(result.status === expected, label, `exit=${result.status} stderr=${result.stderr}`);
      if (file.endsWith('.cts') && expected === 2) {
        assert(result.stderr.includes('[H1 '), 'the .cts timer is blocked by H1', result.stderr);
      }
    }
  } finally {
    fs.rmSync(payloadProject, { recursive: true, force: true });
  }

  const hookPath = path.join(__dirname, '..', 'skills', 'bmad-tea-framework', 'resources', 'hooks', 'tea-enforce.cjs');
  const realSha = crypto.createHash('sha256').update(fs.readFileSync(hookPath)).digest('hex');

  assert(hook.integrityWarning({ ...hook.DEFAULT_CONFIG }) === null, 'no hash configured means the check is off');
  assert(hook.integrityWarning({ hookSha256: realSha }) === null, 'a matching hash is silent');
  const drift = hook.integrityWarning({ hookSha256: 'deadbeef' });
  assert(typeof drift === 'string' && drift.includes('deadbeef'), 'a mismatched hash warns and names both hashes');
  assert(
    drift.includes(hook.REGISTRY_PATH),
    'the drift warning says what the guarantee was',
    'an edited copy is outside the registry-agreement test, and the message has to say so or nobody acts on it',
  );

  console.log('');

  // ==========================================================================
  console.log(`${colors.cyan}========================================`);
  console.log('Test Results:');
  console.log(`  Passed: ${colors.green}${passed}${colors.reset}`);
  console.log(`  Failed: ${colors.red}${failed}${colors.reset}`);
  console.log(`========================================${colors.reset}\n`);

  if (failed === 0) {
    console.log(`${colors.green}✨ Enforcement hook tests passed!${colors.reset}\n`);
    process.exit(0);
  }
  console.log(`${colors.red}❌ Enforcement hook tests failed${colors.reset}\n`);
  process.exit(1);
}

run();
