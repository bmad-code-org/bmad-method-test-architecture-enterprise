/**
 * Tell a Mobilewright spec from a web Playwright spec.
 *
 * Both are `.spec.ts` files that call `test`, `expect` and `getByTestId`, and one
 * repository can hold both, so neither the filename nor the locators decide it.
 * Two facts do, in this order:
 *
 * 1. Where `test` comes from. A spec that imports `@mobilewright/test`, directly or
 *    through the project's own fixture modules, runs on a device. Relative imports
 *    are followed for that reason: a suite with merged fixtures never names the
 *    package in the spec.
 * 2. When the imports settle nothing (a path alias, an unreadable module), the
 *    runner configuration that collects the file. The deepest `testDir` wins, and
 *    a tie stays web, because a wrong "native" would open review rows that do not
 *    apply.
 *
 * Reading files is the whole cost. Nothing here runs project code.
 */

const fs = require('node:fs');
const path = require('node:path');

const SCRIPT_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const NATIVE_CONFIG_NAMES = SCRIPT_EXTENSIONS.filter((extension) => !extension.endsWith('x')).map((ext) => `mobilewright.config${ext}`);
const WEB_CONFIG_NAMES = SCRIPT_EXTENSIONS.filter((extension) => !extension.endsWith('x')).map((ext) => `playwright.config${ext}`);

const NATIVE_PACKAGES = new Set(['@mobilewright/test', 'mobilewright']);
const WEB_PACKAGES = new Set(['@playwright/test', 'playwright/test', '@cypress/react', 'cypress']);

// A spec imports a fixtures barrel, the barrel imports the merged fixtures, and the
// merged fixtures import the runner. Deeper chains fall through to the config check.
const MAX_IMPORT_DEPTH = 4;
const MAX_MODULES = 60;

// `import type` is erased, so it says nothing about which runner a file uses.
const IMPORT_PATTERN =
  /(?:^|[\n;])\s*(?:import|export)\s+(?!type\b)(?:([\w*\s{},$]+?)\s*from\s*)?['"]([^'"\n]+)['"]|(?:([\w\s{},:$]+)=\s*)?\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

function readText(absolutePath) {
  try {
    return fs.readFileSync(absolutePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Blank comments and multi-line template literals, so an import written inside either
 * does not count. Other string contents are kept: they are the specifiers.
 */
function withoutComments(source) {
  return source.replaceAll(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match, quote) =>
    quote && !match.includes('\n') ? match : ' ',
  );
}

/** The modules a source file imports at run time, each with the names it takes from them. */
function importsOf(source) {
  return [...withoutComments(source).matchAll(IMPORT_PATTERN)].map((match) => ({
    specifier: match[2] ?? match[4],
    names: match[1] ?? match[3] ?? '',
  }));
}

/**
 * The imports that decide a spec's runner: the ones that supply `test`. A web spec
 * can borrow a helper from a module that also touches Mobilewright, and that helper
 * must not turn it native. A spec that never names `test` keeps every import.
 */
function runnerImports(source) {
  const imports = importsOf(source);
  const suppliers = imports.filter(({ names }) => /\btest\b/.test(names));
  return suppliers.length > 0 ? suppliers : imports;
}

/** The file a relative specifier names, trying the extensions and index files TypeScript would. */
function resolveRelative(fromFile, specifier) {
  const target = path.resolve(path.dirname(fromFile), specifier);
  const withoutJs = target.replace(/\.([cm]?)js$/, '');
  const candidates = [
    target,
    ...SCRIPT_EXTENSIONS.map((extension) => `${target}${extension}`),
    ...(withoutJs === target ? [] : SCRIPT_EXTENSIONS.map((extension) => `${withoutJs}${extension}`)),
    ...SCRIPT_EXTENSIONS.map((extension) => path.join(target, `index${extension}`)),
  ];
  return (
    candidates.find((candidate) => {
      if (!SCRIPT_PATTERN.test(candidate)) return false;
      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) ?? null
  );
}

/**
 * Which runner the import graph reaches: 'native', 'web', or null when it reaches
 * neither. Native wins over web at any depth, because merged Mobilewright fixtures
 * import `mergeTests` from `@playwright/test` beside `@mobilewright/test`.
 */
function runnerFromImports(absolutePath, projectRoot) {
  const seen = new Set([absolutePath]);
  let frontier = [absolutePath];
  let web = false;
  for (let depth = 0; depth <= MAX_IMPORT_DEPTH && frontier.length > 0; depth++) {
    const next = [];
    for (const file of frontier) {
      const source = readText(file);
      if (source === null) continue;
      for (const { specifier } of file === absolutePath ? runnerImports(source) : importsOf(source)) {
        if (NATIVE_PACKAGES.has(specifier)) return 'native';
        if (WEB_PACKAGES.has(specifier)) web = true;
        if (!specifier.startsWith('.')) continue;
        const resolved = resolveRelative(file, specifier);
        if (!resolved || seen.has(resolved) || seen.size >= MAX_MODULES) continue;
        if (path.relative(projectRoot, resolved).startsWith('..')) continue;
        seen.add(resolved);
        next.push(resolved);
      }
    }
    frontier = next;
  }
  return web ? 'web' : null;
}

/**
 * Depth of the deepest directory a config of this kind collects tests from and that
 * holds the file, or -1. A config with no literal `testDir` collects its own directory.
 */
function claimDepth(absolutePath, projectRoot, configNames) {
  let deepest = -1;
  for (let directory = path.dirname(absolutePath); ; directory = path.dirname(directory)) {
    for (const name of configNames) {
      const source = readText(path.join(directory, name));
      if (source === null) continue;
      const literals = [...withoutComments(source).matchAll(/\btestDir\s*:\s*(['"`])([^'"`$\n]+)\1/g)].map((match) => match[2]);
      for (const testDir of literals.length > 0 ? literals : ['.']) {
        const root = path.resolve(directory, testDir);
        const relative = path.relative(root, absolutePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        deepest = Math.max(deepest, root.split(path.sep).length);
      }
    }
    if (directory === projectRoot || directory === path.dirname(directory)) return deepest;
  }
}

/**
 * Whether a repo-relative path is a Mobilewright test.
 *
 * @param {string} projectRoot - Repository root.
 * @param {string} filePath - Repo-relative path of a test file.
 * @returns {boolean}
 */
function isMobilewrightTest(projectRoot, filePath) {
  if (!SCRIPT_PATTERN.test(filePath)) return false;
  const root = path.resolve(projectRoot);
  const absolutePath = path.resolve(root, filePath);
  const runner = runnerFromImports(absolutePath, root);
  if (runner !== null) return runner === 'native';
  const native = claimDepth(absolutePath, root, NATIVE_CONFIG_NAMES);
  return native !== -1 && native > claimDepth(absolutePath, root, WEB_CONFIG_NAMES);
}

module.exports = { isMobilewrightTest };
