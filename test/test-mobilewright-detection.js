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

// Git hooks export repository-local GIT_* variables, and GIT_INDEX_FILE would send the
// `git add` below to the caller's index.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('GIT_')) delete process.env[name];
}

const { createSurfaceDetector, usesMobilewright } = require('../cli/lib/mobilewright');
const { computeConventionBaseline } = require('../cli/lib/convention-baseline');

const NATIVE = "import { test, expect } from '@mobilewright/test';\n";
const WEB = "import { test, expect } from '@playwright/test';\n";
const BODY = "test('a', async ({ screen }) => { await expect(screen.getByTestId('home')).toBeVisible(); });\n";

const isMobilewrightTest = (root, file) => createSurfaceDetector(root).isMobilewrightTest(file);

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
      'd.spec.ts':
        WEB +
        'const note = "x; import { test } from \'@mobilewright/test\'";\nconst other = "const { test } = require(\'@mobilewright/test\')";\n' +
        BODY,
      'c.spec.ts': WEB + "const note = `\nimport { test } from '@mobilewright/test'`;\n" + BODY,
    },
    (root) => {
      for (const file of ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts']) assert.equal(isMobilewrightTest(root, file), false, file);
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
      'tests/device/renamed.spec.ts': "import { test as onDevice } from '#fixtures';\nonDevice('a', async ({ screen }) => {});\n",
      'tests/device/named.spec.ts': "import { deviceTest } from '#fixtures';\ndeviceTest('a', async ({ screen }) => {});\n",
      'tests/device/namespace.spec.ts': "import * as fixtures from '#fixtures';\nfixtures.test('a', async ({ screen }) => {});\n",
      'tests/device/helper.spec.ts': "import { build } from '#helpers';\ntest('a', () => { build('x'); });\n",
      'src/total.test.ts': aliased,
    },
    (root) => {
      assert.equal(isMobilewrightTest(root, 'tests/device/a.spec.ts'), true);
      assert.equal(isMobilewrightTest(root, 'tests/e2e/a.spec.ts'), false);
      assert.equal(isMobilewrightTest(root, 'src/total.test.ts'), false);
      for (const file of ['renamed', 'named', 'namespace']) {
        assert.equal(isMobilewrightTest(root, `tests/device/${file}.spec.ts`), true, `${file}: an aliased module keeps the config check`);
      }
      assert.equal(isMobilewrightTest(root, 'tests/device/helper.spec.ts'), false, 'an aliased helper is not a test function');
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
      assert.equal(isMobilewrightTest(root, 'missing.spec.ts'), false, 'an unreadable file is never native');
    },
  );
});

test('a shared barrel is followed by the name it exports', () => {
  withRepo(
    {
      'shared/index.ts':
        "export { test, expect } from './web';\nexport { launch } from './device';\nexport { deviceTest } from './device';\n",
      'shared/web.ts':
        "import { test as base } from '@playwright/test';\nimport { launch } from './device';\nexport const test = base.extend({ app: async ({}, use) => use(launch()) });\nexport { expect } from '@playwright/test';\n",
      'shared/device.ts':
        "import { test as base, expect } from '@mobilewright/test';\nexport const launch = () => expect;\nexport const deviceTest = base.extend({});\n",
      'shared/all.ts': "export * from './helpers';\nexport * from './renamed';\n",
      'shared/helpers.ts': 'export const wait = 1;\n',
      'shared/renamed.ts': "import { deviceTest } from './device';\nexport { deviceTest as test };\n",
      'shared/default.ts': "import { test } from '@mobilewright/test';\nexport default test;\n",
      'web.spec.ts': "import { test, expect } from './shared';\n" + BODY,
      'device.spec.ts': "import { deviceTest as test, expect } from './shared';\n" + BODY,
      'star.spec.ts': "import { test } from './shared/all';\n" + BODY,
      'default.spec.ts': "import test from './shared/default';\n" + BODY,
    },
    (root) => {
      assert.equal(isMobilewrightTest(root, 'web.spec.ts'), false, 'the web test stays web beside device helpers');
      assert.equal(isMobilewrightTest(root, 'device.spec.ts'), true, 'the device test of the same barrel is native');
      assert.equal(isMobilewrightTest(root, 'star.spec.ts'), true, 'export * and a renamed export are followed');
      assert.equal(isMobilewrightTest(root, 'default.spec.ts'), true, 'a default export is followed');
    },
  );
});

test('quotes in a regex and compact syntax do not hide an import', () => {
  withRepo(
    {
      'a.spec.ts': "const re = /can't sign in/;\nimport { test, expect } from '@mobilewright/test';\n" + BODY,
      'b.spec.ts': 'import{test,expect}from"@mobilewright/test";\n' + BODY,
      'c.spec.ts': "import {\n  test,\n  expect,\n  type Role,\n} from '@mobilewright/test';\n" + BODY,
      'mobile/mobilewright.config.ts': "export default { deviceName: /Murat's iPhone/, testDir: './tests' };\n",
      'mobile/tests/d.spec.ts': "import { test } from '#fixtures';\n" + BODY,
    },
    (root) => {
      for (const file of ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'mobile/tests/d.spec.ts']) {
        assert.equal(isMobilewrightTest(root, file), true, file);
      }
    },
  );
});

test('a unit test under a Mobilewright config is not native', () => {
  withRepo(
    {
      'mobilewright.config.ts': "export default { testDir: path.resolve(__dirname, 'mobile/tests') };\n",
      'src/vitest.spec.ts': "import { test, expect } from 'vitest';\n" + BODY,
      'src/node.test.ts': "import { test } from 'node:test';\n" + BODY,
      'src/globals.test.ts': "describe('a', () => { it('b', () => { expect(1).toBe(1); }); });\n",
      'src/aliased.spec.ts': "import { test } from '#fixtures';\n" + BODY,
    },
    (root) => {
      const { surfaceOf } = createSurfaceDetector(root);
      for (const file of ['src/vitest.spec.ts', 'src/node.test.ts', 'src/globals.test.ts', 'src/aliased.spec.ts']) {
        assert.equal(surfaceOf(file), 'other', `${file}: a computed testDir claims nothing`);
      }
    },
  );
});

test('calling an imported helper does not make a unit test native', () => {
  const unit = "describe('a', () => { it('b', () => { expect(buildUser()).toBeTruthy(); }); });\n";
  withRepo(
    {
      'mobilewright.config.ts': "export default { testDir: '.', testMatch: 'mobile/**' };\n",
      'data.ts': 'export default function buildUser() { return {}; }\n',
      'src/relative.test.ts': "import buildUser from '../data';\n" + unit,
      'src/aliased.test.ts': "import buildUser from '#data';\n" + unit,
      'src/named.test.ts': "import { buildUser } from '#data';\n" + unit,
      'src/namespace.test.ts': "import * as buildUser from '#data';\n" + unit,
      'mobile/default.spec.ts': "import test from '#fixtures';\n" + BODY,
      'mobile/renamed.spec.ts': "import deviceTest from '#fixtures';\ndeviceTest('a', async ({ screen }) => {});\n",
    },
    (root) => {
      const { surfaceOf } = createSurfaceDetector(root);
      for (const file of ['relative', 'aliased', 'named', 'namespace']) assert.equal(surfaceOf(`src/${file}.test.ts`), 'other', file);
      for (const file of ['default', 'renamed']) assert.equal(surfaceOf(`mobile/${file}.spec.ts`), 'native', file);
    },
  );
});

test('a file whose name starts with two dots is still inside the repository', () => {
  withRepo(
    {
      'mobilewright.config.ts': "export default { testDir: './tests' };\n",
      'tests/..odd.spec.ts': "import { test } from '#fixtures';\n" + BODY,
    },
    (root) => assert.equal(isMobilewrightTest(root, 'tests/..odd.spec.ts'), true),
  );
});

test('a large data literal is scanned in linear time', () => {
  withRepo({ 'data.spec.ts': WEB + 'const x = { ' + 'a: 1, '.repeat(50_000) + '};\n' + BODY }, (root) => {
    const started = process.hrtime.bigint();
    assert.equal(isMobilewrightTest(root, 'data.spec.ts'), false);
    const milliseconds = Number(process.hrtime.bigint() - started) / 1e6;
    // The backtracking version took more than 45 seconds on this input.
    assert.ok(milliseconds < 5000, `took ${milliseconds} ms`);
  });
});

test('a repository without Mobilewright is recognised from its file list', () => {
  withRepo(
    {
      'package.json': '{ "devDependencies": { "@playwright/test": "1.0.0" } }',
      'app/package.json': '{ "devDependencies": { "@mobilewright/test": "1.0.0" } }',
    },
    (root) => {
      assert.equal(usesMobilewright(root, ['package.json', 'e2e/a.spec.ts']), false);
      assert.equal(usesMobilewright(root, ['package.json', 'app/package.json']), true);
      assert.equal(usesMobilewright(root, ['mobile/mobilewright.config.mts']), true);
    },
  );
});

test('every way to reach the runner counts', () => {
  const call = (name) => `${name}('a', async ({ screen }) => { await screen.getByTestId('x').tap(); });\n`;
  const repo = {
    'merge.ts':
      "import * as pw from '@playwright/test';\nimport { test as device } from '@mobilewright/test';\nexport const test = pw.mergeTests(device);\n",
    'named.ts': "import { test as base } from '@mobilewright/test';\nexport const deviceTest = base.extend({});\n",
    'star.ts': "export * from '@mobilewright/test';\n",
    'object.js': "const { test: base, expect } = require('@mobilewright/test');\nmodule.exports = { test: base.extend({}), expect };\n",
    'property.js': "const mw = require('@mobilewright/test');\nexports.test = mw.test.extend({});\n",
    'whole.js': "module.exports = require('@mobilewright/test');\n",
    'spread.js': "module.exports = { ...require('@mobilewright/test') };\n",
  };
  const native = {
    'namespace-merge.spec.ts': "import { test } from './merge';\n" + call('test'),
    'other-name.spec.ts': "import { deviceTest } from './named';\n" + call('deviceTest.only'),
    'named-callback.spec.ts': "import { test } from './star';\nconst checkout = async ({ screen }) => {};\ntest('checkout', checkout);\n",
    'callback-only.spec.ts': "import { test } from './star';\nimport { checkout } from './journeys';\ntest.describe(checkout);\n",
    'namespace.spec.ts': "import * as mw from '@mobilewright/test';\n" + call('mw.test'),
    'namespace-fixture.spec.ts': "import * as fixtures from './star';\n" + call('fixtures.test'),
    'import-equals.spec.ts': "import mw = require('@mobilewright/test');\n" + call('mw.test'),
    'object.spec.js': "const { test } = require('./object');\n" + call('test'),
    'property.spec.js': "const { test } = require('./property');\n" + call('test'),
    'whole.spec.js': "const { test } = require('./whole');\n" + call('test'),
    'spread.spec.js': "const { test } = require('./spread');\n" + call('test'),
    'inline.spec.js': "const test = require('@mobilewright/test').test.extend({});\n" + call('test'),
  };
  const web = {
    'namespace.web.spec.ts': "import * as pw from '@playwright/test';\n" + call('pw.test'),
    'library.web.spec.ts': "import { launch } from './named';\nimport { test } from '@playwright/test';\n" + call('test'),
  };
  const other = {
    'borrowed-expect.test.ts':
      "import { test } from 'vitest';\nimport { expect } from '@mobilewright/test';\ntest('a', () => { expect(1).toBe(1); });\n",
    'library.test.ts': "import { ios } from 'mobilewright';\n" + call('test'),
  };
  withRepo({ ...repo, ...native, ...web, ...other }, (root) => {
    const { surfaceOf } = createSurfaceDetector(root);
    for (const [surface, files] of Object.entries({ native, web, other })) {
      for (const file of Object.keys(files)) assert.equal(surfaceOf(file), surface, file);
    }
  });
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

    fs.writeFileSync(path.join(root, 'total.test.ts'), "import { test } from 'vitest';\n");
    execFileSync('git', ['add', '.'], { cwd: root });
    const withUnit = baseline('mobilewright/tests/checkout.spec.ts', 'total.test.ts');
    assert.equal(withUnit.corpusSize, 3, 'a unit test beside a device spec does not bring web specs back');

    const both = baseline('e2e/checkout.spec.ts', 'mobilewright/tests/checkout.spec.ts');
    assert.equal(both.corpusSize, 7, 'a review of both surfaces keeps the whole corpus');
  });
});
