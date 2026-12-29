/**
 * Which specs run on a device.
 *
 * Mobilewright and web Playwright specs share a filename shape and most of their
 * API, so a repository that holds both needs a rule that neither the path nor the
 * locators decide. Every positive case here has a web counterpart that must stay
 * web, because a wrong "native" opens review rows that do not apply.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { isMobilewrightTest } = require('../cli/lib/mobilewright');
const { computeConventionBaseline } = require('../cli/lib/convention-baseline');

const NATIVE = "import { test, expect } from '@mobilewright/test';\n";
const WEB = "import { test, expect } from '@playwright/test';\n";
const BODY = "test('a', async ({ screen }) => { await expect(screen.getByTestId('home')).toBeVisible(); });\n";

/** Write `files` into a scratch repository and hand its root to `run`. */
function withRepo(files, run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tea-mobilewright-')));
  try {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const mixedRepo = {
  'playwright.config.ts': "export default { testDir: './e2e' };\n",
  'e2e/checkout.spec.ts': WEB + BODY,
  'mobilewright/mobilewright.config.ts': "export default { testDir: './tests' };\n",
  'mobilewright/tests/checkout.spec.ts': NATIVE + BODY,
};

test('a mixed repository keeps each spec on its own runner', () => {
  withRepo(mixedRepo, (root) => {
    assert.equal(isMobilewrightTest(root, 'mobilewright/tests/checkout.spec.ts'), true);
    assert.equal(isMobilewrightTest(root, 'e2e/checkout.spec.ts'), false);
  });
});

test('merged fixtures count for the runner their test comes from', () => {
  withRepo(
    {
      'mobilewright/support/merged-fixtures.ts':
        "import { mergeTests } from '@playwright/test';\nimport { test as device } from '@mobilewright/test';\nexport const test = mergeTests(device);\nexport { expect } from '@mobilewright/test';\n",
      'mobilewright/support/index.ts': "export { test, expect } from './merged-fixtures.js';\n",
      'mobilewright/tests/a.spec.ts': "import { test, expect } from '../support';\n" + BODY,
      'e2e/support/merged-fixtures.ts':
        "import { mergeTests, test as base } from '@playwright/test';\nexport const test = mergeTests(base);\n",
      'e2e/a.spec.ts': "import { test } from './support/merged-fixtures';\n" + BODY,
    },
    (root) => {
      assert.equal(isMobilewrightTest(root, 'mobilewright/tests/a.spec.ts'), true);
      assert.equal(isMobilewrightTest(root, 'e2e/a.spec.ts'), false);
    },
  );
});

test('a web spec that borrows a helper from the device suite stays web', () => {
  withRepo(
    {
      'mobilewright/support/otp.ts': "import { expect } from '@mobilewright/test';\nexport const readCode = () => expect;\n",
      'e2e/a.spec.ts': WEB + "import { readCode } from '../mobilewright/support/otp';\n" + BODY,
    },
    (root) => assert.equal(isMobilewrightTest(root, 'e2e/a.spec.ts'), false),
  );
});

test('comments, strings and type-only imports do not decide the runner', () => {
  withRepo(
    {
      'a.spec.ts': "// import { test } from '@mobilewright/test';\n/* import { test } from '@mobilewright/test'; */\n" + WEB + BODY,
      'b.spec.ts': "import type { Screen } from 'mobilewright';\n" + WEB + BODY,
      'c.spec.ts': WEB + "const note = `\nimport { test } from '@mobilewright/test'`;\n" + BODY,
    },
    (root) => {
      for (const file of ['a.spec.ts', 'b.spec.ts', 'c.spec.ts']) assert.equal(isMobilewrightTest(root, file), false, file);
    },
  );
});

test('the runner config decides when the imports do not', () => {
  const aliased = "import { test, expect } from '#fixtures';\n" + BODY;
  withRepo(
    {
      'playwright.config.ts': "export default { testDir: './tests/e2e' };\n",
      'mobilewright.config.ts': "// testDir: './tests/e2e'\nexport default { testDir: './tests/device' };\n",
      'tests/device/a.spec.ts': aliased,
      'tests/e2e/a.spec.ts': aliased,
      'src/total.test.ts': aliased,
    },
    (root) => {
      assert.equal(isMobilewrightTest(root, 'tests/device/a.spec.ts'), true);
      assert.equal(isMobilewrightTest(root, 'tests/e2e/a.spec.ts'), false);
      assert.equal(isMobilewrightTest(root, 'src/total.test.ts'), false);
    },
  );
  withRepo(
    {
      'playwright.config.ts': 'export default {};\n',
      'mobilewright.config.ts': 'export default {};\n',
      'a.spec.ts': aliased,
    },
    (root) => assert.equal(isMobilewrightTest(root, 'a.spec.ts'), false, 'two configs with an equal claim leave the spec web'),
  );
});

test('CommonJS and other languages', () => {
  withRepo(
    {
      'device/a.spec.js': "const { test, expect } = require('@mobilewright/test');\n" + BODY,
      'e2e/a.spec.js': "const { test, expect } = require('@playwright/test');\n" + BODY,
      'mobilewright.config.js': 'module.exports = {};\n',
      'tests/test_api.py': 'def test_a():\n    assert True\n',
      'maestro/login.yaml': 'appId: com.example\n---\n- launchApp\n',
    },
    (root) => {
      assert.equal(isMobilewrightTest(root, 'device/a.spec.js'), true);
      assert.equal(isMobilewrightTest(root, 'e2e/a.spec.js'), false);
      assert.equal(isMobilewrightTest(root, 'tests/test_api.py'), false);
      assert.equal(isMobilewrightTest(root, 'maestro/login.yaml'), false);
      assert.equal(isMobilewrightTest(root, 'missing.spec.ts'), true, 'an unreadable file falls back to the config that collects it');
    },
  );
});

test('import cycles end', () => {
  withRepo(
    {
      'a.spec.ts': "import { test } from './b';\n" + BODY,
      'b.ts': "export { test } from './c';\n",
      'c.ts': "export { test } from './b';\n",
    },
    (root) => assert.equal(isMobilewrightTest(root, 'a.spec.ts'), false),
  );
});

test('the convention baseline samples only the surface under review', () => {
  const files = { ...mixedRepo };
  for (const name of ['b', 'c', 'd']) {
    files[`e2e/${name}.spec.ts`] = WEB + "test('a', async ({ page }) => { await page.route('**/api', (route) => route.abort()); });\n";
    files[`mobilewright/tests/${name}.spec.ts`] = NATIVE + BODY;
  }
  withRepo(files, (root) => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    const baseline = (...reviewFiles) => computeConventionBaseline({ projectRoot: root, reviewFiles });

    const web = baseline('e2e/checkout.spec.ts');
    assert.deepEqual([web.corpusSize, web.conventions.networkFirst.adopted], [3, 3]);
    assert.ok(web.sampledFiles.every((file) => file.startsWith('e2e/')));

    const native = baseline('mobilewright/tests/checkout.spec.ts');
    assert.deepEqual([native.corpusSize, native.conventions.networkFirst.adopted], [3, 0]);
    assert.ok(native.sampledFiles.every((file) => file.startsWith('mobilewright/')));

    const both = baseline('e2e/checkout.spec.ts', 'mobilewright/tests/checkout.spec.ts');
    assert.equal(both.corpusSize, 6, 'a review of both surfaces keeps the whole corpus');
  });
});
