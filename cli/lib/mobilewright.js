/**
 * Tell a Mobilewright spec from a web Playwright spec.
 *
 * Both are `.spec.ts` files that call `test`, `expect` and `getByTestId`, and one
 * repository can hold both, so neither the filename nor the locators decide it.
 * Two facts do, in this order:
 *
 * 1. Where the function that registers the tests comes from. The binding is followed through the
 *    project's own fixture modules, one export at a time: a suite with merged
 *    fixtures never names the package in the spec, and a shared barrel can export a
 *    web `test` next to a device helper.
 * 2. When that trail ends at a module this cannot resolve (a path alias), the runner
 *    configuration that collects the file. The deepest `testDir` wins, and a tie
 *    stays web, because a wrong "native" would open review rows that do not apply.
 *
 * Each file is parsed once per detector, so a commented-out import, a string, or a
 * regex cannot pass for a real one. Nothing here runs project code.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');

const SCRIPT_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const CONFIG_EXTENSIONS = SCRIPT_EXTENSIONS.filter((extension) => !extension.endsWith('x'));
const NATIVE_CONFIG_NAMES = CONFIG_EXTENSIONS.map((extension) => `mobilewright.config${extension}`);
const WEB_CONFIG_NAMES = CONFIG_EXTENSIONS.map((extension) => `playwright.config${extension}`);

// 'other' covers runners whose tests can sit under a Mobilewright config without belonging to it.
const RUNNERS = new Map([
  ['@mobilewright/test', 'native'],
  ['@playwright/test', 'web'],
  ['playwright/test', 'web'],
  ...['vitest', '@jest/globals', 'node:test', 'mocha', 'bun:test'].map((name) => [name, 'other']),
]);
// The exports that register tests. `expect` or `mergeTests` from the same package says
// nothing: a unit test can borrow them.
const REGISTRARS = new Set(['test', 'it', 'describe', 'suite', 'default', '*']);

// `mergeTests(device, api)` runs on the device whatever its other parts are.
const strongest = (runners) => ['native', 'web', 'other'].find((runner) => runners.has(runner)) ?? null;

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
  const withoutJs = target.replace(/\.[cm]?jsx?$/, '');
  const candidates = [
    target,
    ...SCRIPT_EXTENSIONS.map((extension) => `${target}${extension}`),
    ...(withoutJs === target ? [] : SCRIPT_EXTENSIONS.map((extension) => `${withoutJs}${extension}`)),
    ...SCRIPT_EXTENSIONS.map((extension) => path.join(target, `index${extension}`)),
  ];
  return candidates.find((candidate) => SCRIPT_PATTERN.test(candidate) && isFile(candidate)) ?? null;
}

/** Parse JavaScript or TypeScript, or return null when the file is unreadable or not valid. */
function parseSource(file) {
  const source = readText(file);
  if (source === null) return null;
  // `<T>value` is a cast in a .ts file and JSX everywhere else.
  const syntax = /\.[cm]?ts$/.test(file) ? [] : ['jsx'];
  try {
    return parse(source, { sourceType: 'unambiguous', errorRecovery: true, plugins: [...syntax, 'typescript', 'decorators'] }).program;
  } catch {
    return null;
  }
}

/** A plain string: a quoted literal, or a template with nothing interpolated. */
function stringOf(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

/** The text of an identifier, or of the string literal that may stand in its place. */
const nameOf = (node) => node?.name ?? node?.value ?? null;

/** The specifier of `require('x')` or `await import('x')`, or null for anything else. */
function loadedModule(node) {
  const call = node?.type === 'AwaitExpression' ? node.argument : node;
  if (call?.type !== 'CallExpression' || (call.callee.name !== 'require' && call.callee.type !== 'Import')) return null;
  return stringOf(call.arguments[0]);
}

/**
 * The bindings a `test` value comes from, as `{ local, member }`, or `{ specifier, name }`
 * for an inline `require('x').test`. `base.extend(...)` comes from `base` and
 * `mergeTests(a, b)` from its arguments. Names inside an `extend` body are helpers the
 * fixtures use, and say nothing about the runner.
 */
function sourcesOf(node) {
  switch (node?.type) {
    case 'Identifier': {
      return [{ local: node.name }];
    }
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression': {
      return sourcesOf(node.expression);
    }
    case 'MemberExpression': {
      const specifier = loadedModule(node.object);
      if (specifier !== null) return [{ specifier, name: nameOf(node.property) }];
      if (node.object.type === 'Identifier') return [{ local: node.object.name, member: nameOf(node.property) }];
      return sourcesOf(node.object);
    }
    case 'CallExpression': {
      const specifier = loadedModule(node);
      if (specifier !== null) return [{ specifier, name: '*' }];
      if (node.callee.type === 'MemberExpression' && nameOf(node.callee.property) === 'extend') return sourcesOf(node.callee.object);
      return node.arguments.flatMap((argument) => sourcesOf(argument));
    }
    default: {
      return [];
    }
  }
}

/** Call `visit` on every node under `node`, itself included. */
function walk(node, visit) {
  visit(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === 'string') walk(child, visit);
  }
}

/**
 * Every distinct function a file calls, as `sourcesOf` names it: `test('title', body)`,
 * `deviceTest.only(...)`, `mw.test(...)`. Which of them is a runner's `test` is settled
 * when the binding is followed, so the shape of the call does not matter here.
 */
function calledFunctionsOf(program) {
  const found = new Map();
  walk(program, (node) => {
    if (node.type !== 'CallExpression') return;
    for (const source of sourcesOf(node.callee)) found.set(JSON.stringify(source), source);
  });
  return [...found.values()];
}

/**
 * What a module binds and exports at its top level:
 * - `imports`: local name to `{ specifier, name }`
 * - `values`: local name to the bindings its initializer comes from
 * - `exports`: exported name to `{ specifier, name }` or `{ local }`
 * - `stars`: the specifiers of `export * from`
 */
function describeModule(program) {
  const module = { imports: new Map(), values: new Map(), exports: new Map(), stars: [], calls: calledFunctionsOf(program) };
  const exportValue = (name, node) => {
    const local = `*${name}*`;
    module.values.set(local, sourcesOf(node));
    module.exports.set(name, { local });
  };
  const declare = (declaration, exported) => {
    for (const { id, init } of declaration.declarations) {
      const specifier = loadedModule(init);
      if (id.type === 'Identifier') {
        if (specifier === null) module.values.set(id.name, sourcesOf(init));
        else module.imports.set(id.name, { specifier, name: '*' });
        if (exported) module.exports.set(id.name, { local: id.name });
      } else if (id.type === 'ObjectPattern' && specifier !== null) {
        for (const { key, value } of id.properties) {
          if (value?.type === 'Identifier') module.imports.set(value.name, { specifier, name: nameOf(key) });
        }
      }
    }
  };
  /** `module.exports = { test }`, `module.exports = require('x')` and `exports.test = value`. */
  const exportCommonJs = ({ left, right }) => {
    if (left.type !== 'MemberExpression') return;
    const isWhole = left.object.name === 'module' && nameOf(left.property) === 'exports';
    if (!isWhole) {
      const onExports =
        left.object.name === 'exports' ||
        (left.object.type === 'MemberExpression' && left.object.object.name === 'module' && nameOf(left.object.property) === 'exports');
      if (onExports) exportValue(nameOf(left.property), right);
      return;
    }
    const whole = loadedModule(right);
    if (whole !== null) module.stars.push(whole);
    for (const property of right.type === 'ObjectExpression' ? right.properties : []) {
      const spread = property.type === 'SpreadElement' ? loadedModule(property.argument) : null;
      if (spread !== null) module.stars.push(spread);
      else if (property.type === 'ObjectProperty') exportValue(nameOf(property.key), property.value);
    }
  };
  for (const node of program.body) {
    // `import type` and `export type` are erased, so they say nothing about the runner.
    if (node.importKind === 'type' || node.exportKind === 'type') continue;
    switch (node.type) {
      case 'ImportDeclaration': {
        for (const item of node.specifiers) {
          if (item.importKind === 'type') continue;
          const name = { ImportDefaultSpecifier: 'default', ImportNamespaceSpecifier: '*' }[item.type] ?? nameOf(item.imported);
          module.imports.set(item.local.name, { specifier: node.source.value, name });
        }
        break;
      }
      case 'TSImportEqualsDeclaration': {
        const specifier = stringOf(node.moduleReference.expression);
        if (specifier !== null) module.imports.set(node.id.name, { specifier, name: '*' });
        break;
      }
      case 'ExportAllDeclaration': {
        module.stars.push(node.source.value);
        break;
      }
      case 'ExportNamedDeclaration': {
        if (node.declaration?.type === 'VariableDeclaration') declare(node.declaration, true);
        for (const item of node.specifiers) {
          if (item.exportKind === 'type') continue;
          const name = item.type === 'ExportNamespaceSpecifier' ? '*' : nameOf(item.local);
          module.exports.set(nameOf(item.exported), node.source ? { specifier: node.source.value, name } : { local: name });
        }
        break;
      }
      case 'ExportDefaultDeclaration': {
        exportValue('default', node.declaration);
        break;
      }
      case 'VariableDeclaration': {
        declare(node, false);
        break;
      }
      case 'ExpressionStatement': {
        if (node.expression.type === 'AssignmentExpression') exportCommonJs(node.expression);
        break;
      }
      default: {
        break;
      }
    }
  }
  return module;
}

/** Every value a config gives to a `testDir` property, null for one that is computed. */
function testDirsOf(program) {
  const found = [];
  walk(program, (node) => {
    if (node.type === 'ObjectProperty' && !node.computed && nameOf(node.key) === 'testDir') found.push(stringOf(node.value));
  });
  return found;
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
  const surfaces = new Map();

  function moduleOf(file) {
    if (!modules.has(file)) {
      const program = parseSource(file);
      modules.set(file, program && describeModule(program));
    }
    return modules.get(file);
  }

  /** The runner behind `name` as exported by the module `specifier` names from `fromFile`. */
  function runnerOfImport(fromFile, { specifier, name }, seen) {
    if (RUNNERS.has(specifier)) return REGISTRARS.has(name) ? RUNNERS.get(specifier) : null;
    if (!specifier.startsWith('.')) return null;
    const file = resolveRelative(fromFile, specifier);
    return file && isInside(root, file) ? runnerOfExport(file, name, seen) : null;
  }

  function runnerOfExport(file, name, seen) {
    const module = moduleOf(file);
    const key = `${file}\0export\0${name}`;
    if (!module || seen.has(key)) return null;
    seen.add(key);
    const exported = module.exports.get(name);
    if (exported?.specifier) return runnerOfImport(file, exported, seen);
    const local = exported ? runnerOfSource(file, { local: exported.local }, seen) : null;
    if (local) return local;
    for (const specifier of module.stars) {
      const runner = runnerOfImport(file, { specifier, name }, seen);
      if (runner) return runner;
    }
    return null;
  }

  /** The runner behind a binding inside one module: an import, or a value that comes from others. */
  function runnerOfSource(file, source, seen) {
    if (source.specifier !== undefined) return runnerOfImport(file, source, seen);
    const module = moduleOf(file);
    const imported = module.imports.get(source.local);
    // `mw.test` names an export of the namespace `mw`; on any other import it is a property of the value.
    if (imported)
      return runnerOfImport(file, imported.name === '*' && source.member ? { ...imported, name: source.member } : imported, seen);
    const key = `${file}\0local\0${source.local}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return strongest(new Set((module.values.get(source.local) ?? []).map((origin) => runnerOfSource(file, origin, seen))));
  }

  /** The directories a config collects tests from, or none when it computes them. */
  function testRootsOf(configPath) {
    if (!configs.has(configPath)) {
      const program = parseSource(configPath);
      const testDirs = program ? testDirsOf(program) : [];
      // No `testDir` at all means the config's own directory. A computed one is unknown,
      // and guessing "everything below" would claim specs the config never collects.
      const known = program && testDirs.length === 0 ? ['.'] : testDirs.filter((testDir) => testDir !== null);
      configs.set(
        configPath,
        known.map((testDir) => path.resolve(path.dirname(configPath), testDir)),
      );
    }
    return configs.get(configPath);
  }

  /** Depth of the deepest directory a config of this kind collects from that holds the file, or -1. */
  function claimDepth(file, configNames) {
    let deepest = -1;
    for (let directory = path.dirname(file); isInside(root, directory); directory = path.dirname(directory)) {
      for (const testRoot of configNames.flatMap((name) => testRootsOf(path.join(directory, name)))) {
        if (isInside(testRoot, file)) deepest = Math.max(deepest, testRoot.split(path.sep).filter(Boolean).length);
      }
      if (directory === path.dirname(directory)) break;
    }
    return deepest;
  }

  function detect(filePath) {
    if (!SCRIPT_PATTERN.test(filePath)) return 'other';
    const file = path.resolve(root, filePath);
    const module = moduleOf(file);
    if (!module) return 'other';
    const known = strongest(new Set(module.calls.map((source) => runnerOfSource(file, source, new Set()))));
    if (known) return known;
    // Neither Playwright nor Mobilewright has a global `test`, so a spec that imports no
    // test function runs somewhere else. The trail has ended at a module this cannot
    // read, so the name is all there is to go by: `test`, or one like `deviceTest`. A default
    // export has no name of its own, so the one the spec gives it counts.
    const importsTest = module.calls.some(({ local, member }) => {
      const imported = module.imports.get(local);
      const name = { '*': member, default: local }[imported?.name] ?? imported?.name;
      return name !== undefined && (/test$/i.test(name) || (name !== 'default' && name !== '*' && REGISTRARS.has(name)));
    });
    if (!importsTest) return 'other';
    const native = claimDepth(file, NATIVE_CONFIG_NAMES);
    const web = claimDepth(file, WEB_CONFIG_NAMES);
    if (native === -1 && web === -1) return 'other';
    return native > web ? 'native' : 'web';
  }

  function surfaceOf(filePath) {
    if (!surfaces.has(filePath)) surfaces.set(filePath, detect(filePath));
    return surfaces.get(filePath);
  }
  return { surfaceOf, isMobilewrightTest: (filePath) => surfaceOf(filePath) === 'native' };
}

/**
 * Whether the repository uses Mobilewright at all: a config file, or a manifest that
 * names the package. Most repositories do not, and this keeps them from paying for a
 * scan of every spec.
 *
 * @param {string} projectRoot - Repository root.
 * @param {string[]} files - Repo-relative paths of the repository's files.
 * @returns {boolean}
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
