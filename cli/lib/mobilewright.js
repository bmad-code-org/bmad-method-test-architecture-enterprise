/**
 * Tell a Mobilewright spec from a web Playwright spec.
 *
 * Both are `.spec.ts` files that call `test`, `expect` and `getByTestId`, and one
 * repository can hold both, so neither the filename nor the locators decide it.
 * Two facts do, in this order:
 *
 * 1. Where the spec's `test` comes from. The binding is followed through the
 *    project's own fixture modules, one export at a time: a suite with merged
 *    fixtures never names the package in the spec, and a shared barrel can export a
 *    web `test` next to a device helper.
 * 2. When that trail ends at a module this cannot resolve (a path alias), the runner
 *    configuration that collects the file. The deepest `testDir` wins, and a tie
 *    stays web, because a wrong "native" would open review rows that do not apply.
 *
 * Reading files is the whole cost, and a detector reads each one once. Nothing here
 * runs project code. The source scanner is the write-time hook's, so the two agree on
 * what counts as an import.
 */

const fs = require('node:fs');
const path = require('node:path');

const { moduleImports, stripComments, stripNoise } = require('../../skills/bmad-tea-framework/resources/hooks/tea-enforce.cjs');

const SCRIPT_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const CONFIG_EXTENSIONS = SCRIPT_EXTENSIONS.filter((extension) => !extension.endsWith('x'));
const NATIVE_CONFIG_NAMES = CONFIG_EXTENSIONS.map((extension) => `mobilewright.config${extension}`);
const WEB_CONFIG_NAMES = CONFIG_EXTENSIONS.map((extension) => `playwright.config${extension}`);

const NATIVE_PACKAGES = new Set(['@mobilewright/test', 'mobilewright']);
const WEB_PACKAGES = new Set(['@playwright/test', 'playwright/test']);
// Runners whose tests can sit under a Mobilewright config without belonging to it.
const OTHER_RUNNERS = new Set(['vitest', '@jest/globals', 'node:test', 'mocha', 'bun:test', 'cypress', '@cypress/react']);

// spec -> fixtures barrel -> merged fixtures -> one suite's fixtures -> runner, with room to spare.
const MAX_HOPS = 12;

function readText(absolutePath) {
  try {
    return fs.readFileSync(absolutePath, 'utf8');
  } catch {
    return null;
  }
}

function isFile(absolutePath) {
  try {
    return fs.statSync(absolutePath).isFile();
  } catch {
    return false;
  }
}

/** Whether `target` is `directory` or sits under it. `path.relative` ignores case on Windows, as its filesystems do. */
function isInside(directory, target) {
  const relative = path.relative(directory, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** The file a relative specifier names, trying the extensions and index files TypeScript would. */
function resolveRelative(fromFile, specifier) {
  const target = path.resolve(path.dirname(fromFile), specifier);
  const withoutJs = target.replace(/\.([cm]?)jsx?$/, '');
  const candidates = [
    target,
    ...SCRIPT_EXTENSIONS.map((extension) => `${target}${extension}`),
    ...(withoutJs === target ? [] : SCRIPT_EXTENSIONS.map((extension) => `${withoutJs}${extension}`)),
    ...SCRIPT_EXTENSIONS.map((extension) => path.join(target, `index${extension}`)),
  ];
  return candidates.find((candidate) => SCRIPT_PATTERN.test(candidate) && isFile(candidate)) ?? null;
}

/**
 * The names whose value a `test` declaration is built from: the head of
 * `base.extend(...)`, or the arguments of `mergeTests(a, b)`. Names inside an
 * `extend` body are helpers the fixtures use, and say nothing about the runner.
 */
function sourcesOfDeclaration(stripped, name) {
  const escaped = name.replaceAll('$', String.raw`\$`);
  const declaration = new RegExp(
    String.raw`(?<![\w$.])(?:const|let|var)\s+${escaped}(?![\w$])[^=;]*=(?![=>])\s*(?:await\s+)?([\w$]+)\s*(\()?`,
  ).exec(stripped);
  if (!declaration) return [];
  if (!declaration[2]) return [declaration[1]];
  const from = declaration.index + declaration[0].length;
  const close = stripped.indexOf(')', from);
  return [...stripped.slice(from, close === -1 ? from : close).matchAll(/(?:^|,)\s*([\w$]+)/g)].map((match) => match[1]);
}

/**
 * Build a detector for one repository. It caches every module and config it reads, so
 * asking about each spec of a large suite costs one read per file.
 *
 * @param {string} projectRoot - Repository root.
 * @returns {{ surfaceOf: (filePath: string) => 'native'|'web'|'other', isMobilewrightTest: (filePath: string) => boolean }}
 */
function createSurfaceDetector(projectRoot) {
  const root = path.resolve(projectRoot);
  const modules = new Map();
  const configs = new Map();

  /** A module's stripped text and run-time imports, or null when it cannot be read. */
  function moduleOf(file) {
    if (!modules.has(file)) {
      const source = readText(file);
      let parsed = null;
      if (source !== null) {
        const stripped = stripNoise(source, 'js', file);
        parsed = { stripped, imports: moduleImports(stripped, stripComments(source, 'js', 'keep', file)) };
      }
      modules.set(file, parsed);
    }
    return modules.get(file);
  }

  /** The runner behind `name` as exported by the module `specifier` names from `fromFile`. */
  function runnerOfImport(fromFile, specifier, name, seen) {
    if (specifier === null) return null;
    if (NATIVE_PACKAGES.has(specifier)) return 'native';
    if (WEB_PACKAGES.has(specifier)) return 'web';
    if (OTHER_RUNNERS.has(specifier)) return 'other';
    if (!specifier.startsWith('.')) return null;
    const file = resolveRelative(fromFile, specifier);
    return file && isInside(root, file) ? runnerOfExport(file, name, seen) : null;
  }

  function runnerOfExport(file, name, seen) {
    const key = `${file}\0${name}`;
    if (seen.has(key) || seen.size >= MAX_HOPS * 4) return null;
    seen.add(key);
    const parsed = moduleOf(file);
    if (!parsed) return null;
    const reexports = parsed.imports.filter(({ keyword }) => keyword === 'export');
    for (const { specifier, names } of reexports) {
      const match = names.find(({ local }) => local === name);
      if (match) return runnerOfImport(file, specifier, match.imported, seen);
    }
    // `export { device as test }` renames a local binding on the way out.
    const renamed = new RegExp(String.raw`(?<![\w$.])export\s*\{[^}]*?([\w$]+)\s+as\s+${name.replaceAll('$', String.raw`\$`)}\s*[,}]`).exec(
      parsed.stripped,
    );
    const byDefault = name === 'default' ? /(?<![\w$.])export\s+default\s+([\w$]+)/.exec(parsed.stripped) : null;
    const local = runnerOfBinding(file, (byDefault ?? renamed)?.[1] ?? name, seen);
    if (local) return local;
    for (const { specifier, names } of reexports) {
      if (!names.some(({ imported, local: alias }) => imported === '*' && alias === '*')) continue;
      const runner = runnerOfImport(file, specifier, name, seen);
      if (runner) return runner;
    }
    return null;
  }

  /** The runner behind a name inside one module: an import, or a declaration built from other names. */
  function runnerOfBinding(file, name, seen) {
    const { stripped, imports } = moduleOf(file);
    for (const { keyword, specifier, names } of imports) {
      if (keyword === 'export') continue;
      const match = names.find(({ local }) => local === name);
      if (match) return runnerOfImport(file, specifier, match.imported, seen);
    }
    const key = `${file}\0local\0${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const runners = new Set(sourcesOfDeclaration(stripped, name).map((source) => runnerOfBinding(file, source, seen)));
    // `mergeTests(device, api)` runs on the device whatever its other parts are.
    return ['native', 'web', 'other'].find((runner) => runners.has(runner)) ?? null;
  }

  /** The directories a config collects tests from, or none when it computes them. */
  function testRootsOf(configPath) {
    if (!configs.has(configPath)) {
      const source = readText(configPath);
      let roots = [];
      if (source !== null) {
        const stripped = stripNoise(source, 'js', configPath);
        const code = stripComments(source, 'js', 'keep', configPath);
        const literals = [...stripped.matchAll(/(?<![\w$.])testDir(?![\w$])\s*:?/g)].map((match) => {
          const value = /\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`$\n]*)`)/y;
          value.lastIndex = match.index + match[0].length;
          const found = value.exec(code);
          return found ? (found[1] ?? found[2] ?? found[3]) : null;
        });
        // No `testDir` at all means the config's own directory. A computed one is unknown,
        // and guessing "everything below" would claim specs the config never collects.
        roots = (literals.length > 0 ? literals.filter((literal) => literal !== null) : ['.']).map((testDir) =>
          path.resolve(path.dirname(configPath), testDir),
        );
      }
      configs.set(configPath, roots);
    }
    return configs.get(configPath);
  }

  /** Depth of the deepest directory a config of this kind collects from that holds the file, or -1. */
  function claimDepth(file, configNames) {
    let deepest = -1;
    for (let directory = path.dirname(file); isInside(root, directory); directory = path.dirname(directory)) {
      for (const name of configNames) {
        for (const testRoot of testRootsOf(path.join(directory, name))) {
          if (isInside(testRoot, file)) deepest = Math.max(deepest, testRoot.split(path.sep).filter(Boolean).length);
        }
      }
      if (directory === path.dirname(directory)) break;
    }
    return deepest;
  }

  function surfaceOf(filePath) {
    if (!SCRIPT_PATTERN.test(filePath)) return 'other';
    const file = path.resolve(root, filePath);
    const parsed = moduleOf(file);
    if (!parsed) return 'other';
    const suppliers = parsed.imports
      .filter(({ keyword }) => keyword !== 'export')
      .flatMap(({ specifier, names }) =>
        names
          .filter(({ imported, local }) => imported === 'test' || local === 'test' || (imported === '*' && NATIVE_PACKAGES.has(specifier)))
          .map(({ imported }) => ({ specifier, name: imported })),
      );
    // Neither Playwright nor Mobilewright has a global `test`, so a spec that never
    // imports one runs somewhere else.
    if (suppliers.length === 0) return 'other';
    const runners = new Set(suppliers.map(({ specifier, name }) => runnerOfImport(file, specifier, name, new Set())));
    const known = ['native', 'web', 'other'].find((runner) => runners.has(runner));
    if (known) return known;
    const native = claimDepth(file, NATIVE_CONFIG_NAMES);
    const web = claimDepth(file, WEB_CONFIG_NAMES);
    if (native === -1 && web === -1) return 'other';
    return native > web ? 'native' : 'web';
  }

  const surfaces = new Map();
  const cached = (filePath) => {
    if (!surfaces.has(filePath)) surfaces.set(filePath, surfaceOf(filePath));
    return surfaces.get(filePath);
  };
  return { surfaceOf: cached, isMobilewrightTest: (filePath) => cached(filePath) === 'native' };
}

/**
 * Whether the repository uses Mobilewright at all: a config file, or a manifest that
 * names the package. Most repositories do not, and this keeps them from paying for a
 * scan of every spec.
 *
 * @param {string} projectRoot - Repository root.
 * @param {string[]} files - Repo-relative paths of the repository's files.
 */
function usesMobilewright(projectRoot, files) {
  const configNames = new Set(NATIVE_CONFIG_NAMES);
  return files.some((file) => {
    const name = path.posix.basename(file.replaceAll('\\', '/'));
    if (configNames.has(name)) return true;
    return name === 'package.json' && /"(?:@mobilewright\/test|mobilewright)"\s*:/.test(readText(path.join(projectRoot, file)) ?? '');
  });
}

module.exports = { createSurfaceDetector, usesMobilewright };
