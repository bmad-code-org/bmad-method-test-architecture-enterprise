/**
 * TEA write-time enforcement hook.
 *
 * TEA has advisory knowledge fragments and a post-hoc reviewer (`test-review`).
 * Nothing occupied the write-time control point, so a violation could land, ship,
 * and only surface at review. This is that control point: a hook that blocks the
 * write and hands the reason back to the agent.
 *
 * WHAT IT ENFORCES, AND WHAT IT DELIBERATELY DOES NOT
 *
 * Every rule here is a row from `bmad-tea-test-review/steps-c/criteria-registry.md`,
 * gated `Absolute` there, and mechanically decidable by pattern. That is a small
 * subset on purpose. The registry's Absolute rows that need a judgment a regex
 * cannot make (C5 mock-asserted-against-itself, C6 unreachable assertion, H3
 * conditional assertion, H4 unreset shared state, M3, M4, M6, M7, L6) stay with
 * `test-review`, and are listed in DEFERRED below with the reason. Severity is
 * read from the registry and never chosen here; a dev-only check in this
 * repository's own test suite asserts that this file and the registry still
 * agree, and fails when the registry grows an Absolute row nobody has
 * classified.
 *
 * THREE PASSES, BECAUSE ONE IS NOT ENOUGH
 *
 * A PreToolUse hook that only inspects `tool_input` has three blind spots, all of
 * them reachable by accident:
 *
 *   1. Anything written through Bash (`cat > x.spec.ts <<EOF`, `sed -i`, a codegen
 *      script) never passes through Write/Edit and is invisible to it.
 *   2. On an Edit it sees the new fragment only, so a violation split across two
 *      edits passes, and a violation already sitting in the untouched part of the
 *      file is never looked at.
 *   3. A whole-file rule (H5's 1000-line ceiling, C4's "this file asserts nothing
 *      anywhere") cannot be decided from a fragment at all.
 *
 * So: `--pre` is the fast block on the write about to land. For an Edit or
 * MultiEdit it applies the edit to the file on disk and scans the result whole,
 * reporting only what the edit introduced, so a fragment inside an existing
 * comment is read as a comment and a violation spanning the fragment's edge is
 * seen; it scans the bare fragment only when the file cannot be read. `--post`
 * re-reads the affected file(s) from disk in full and applies the same rules,
 * which is what catches Bash writes; `--stop` sweeps recently modified test files
 * at the end of a turn, which is what catches a codegen script that wrote files it
 * never named. File-scope rules (H5, C4) skip only that bare-fragment fallback.
 *
 * FALSE POSITIVES
 *
 * Comments and string literals are stripped, per language, before any pattern runs.
 * A doc example that writes `await page.waitForTimeout(500)` inside a fenced block
 * in a `.md` is not a violation and this hook does not claim it is. Line numbers
 * survive stripping because stripped characters are replaced by spaces. Rules
 * whose construct a formatter splits across lines (C2, C3) match the whole
 * stripped source and map each match back to the line it starts on.
 *
 * GATES
 *
 * A rule fires only when its gate is open, which here means: the file matches one
 * of the project's configured test globs, and the rule declares the file's
 * language kind. `.tea/enforce-config.json` is written by the `framework` workflow
 * from the stack it actually detected, so a repo with no pact config has no pact
 * glob and H6/H8 cannot fire. Web Playwright and Mobilewright specs share a
 * filename shape, so a glob cannot separate them: the mobile half of C4 reads the
 * file's imports and stays shut on any spec that does not import
 * `@mobilewright/test`. A closed gate is not a violation. This
 * is the same discipline the criteria registry applies, and the defect that
 * unconditional rules produce is documented in DESIGN-CRITERIA-REGISTRY.md.
 *
 * FAIL OPEN
 *
 * Any failure of the hook itself — unreadable payload, malformed config, missing
 * file, unexpected shape — exits 0. A broken enforcement hook must never become an
 * agent that cannot write files.
 *
 * Usage (registered in .claude/settings.json by the framework workflow):
 *   node .claude/hooks/tea-enforce.cjs --pre     # PreToolUse:  Write|Edit|MultiEdit
 *   node .claude/hooks/tea-enforce.cjs --post    # PostToolUse: Write|Edit|MultiEdit|Bash
 *   node .claude/hooks/tea-enforce.cjs --stop    # Stop
 *
 * Exit codes:
 *   0  nothing blocking (warnings, if any, went to stderr)
 *   2  at least one blocking violation; stderr is fed back to the agent
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REGISTRY_PATH = 'bmad-tea-test-review/steps-c/criteria-registry.md';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Used when `.tea/enforce-config.json` is absent. Deliberately broad: a project
 * that never ran the framework workflow still gets the Absolute rows, and the
 * globs below are the conventional locations for each supported stack. A project
 * that DID run the workflow gets a narrower, detected list, which is what closes
 * the gate on stacks it does not have.
 */
const DEFAULT_CONFIG = {
  testGlobs: [
    '**/*.spec.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
    '**/*.test.{ts,tsx,mts,cts,js,jsx,mjs,cjs}',
    '**/*.cy.{ts,tsx,js,jsx}',
    '**/*.pacttest.{ts,js}',
    '**/test_*.py',
    '**/*_test.py',
    '**/*_test.go',
    '**/*Test.java',
    '**/*Tests.java',
    '**/*IT.java',
    '**/*{Test,Tests,IT}.kt',
  ],
  pactConfigGlobs: ['**/vitest.config.pact.{ts,js,mts,mjs,cts,cjs}', '**/vitest.pact.config.{ts,js,mts,mjs,cts,cjs}'],
  /**
   * Files that match a test glob but must not be enforced. k6 is the case this
   * exists for: a k6 script is a `.js` file whose `sleep(1)` is the correct way to
   * model think-time between iterations, so H1 firing on it would be the hook
   * being confidently wrong about the one language where the pattern is right.
   * The framework workflow writes the project's k6 paths here when it detects k6.
   */
  excludeGlobs: [],
  disabledRules: [],
  maxFileLines: 1000,
  stopScanWindowSeconds: 900,
  maxScannedFiles: 5000,
  /**
   * sha256 of the hook script as the framework workflow copied it in. The scaffold
   * step says to copy the file byte for byte and points at a test in the TEA repo
   * as the guarantee, but that guarantee stops at the TEA repo boundary: nothing in
   * the target project would ever notice a locally edited copy, and a locally
   * edited copy is silently opted out of the registry-agreement test. This closes
   * that. Null means the check is off, which is what an install predating it gets.
   */
  hookSha256: null,
};

const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  'vendor',
  'target',
  '.next',
  '.nuxt',
  '.gradle',
  'bin',
  'obj',
  '.tea',
]);

// ---------------------------------------------------------------------------
// Glob matching (no dependencies on purpose: the generated hook must run in a
// target project that has installed nothing)
// ---------------------------------------------------------------------------

function expandBraces(glob) {
  const open = glob.indexOf('{');
  if (open === -1) return [glob];
  let depth = 0;
  let close = -1;
  for (let index = open; index < glob.length; index += 1) {
    if (glob[index] === '{') depth += 1;
    else if (glob[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close === -1) return [glob];

  const head = glob.slice(0, open);
  const tail = glob.slice(close + 1);
  const body = glob.slice(open + 1, close);

  const alternatives = [];
  let current = '';
  let nested = 0;
  for (const character of body) {
    if (character === '{') nested += 1;
    if (character === '}') nested -= 1;
    if (character === ',' && nested === 0) {
      alternatives.push(current);
      current = '';
    } else {
      current += character;
    }
  }
  alternatives.push(current);

  return alternatives.flatMap((alternative) => expandBraces(`${head}${alternative}${tail}`));
}

function globToRegExp(glob) {
  let source = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === '*') {
      if (glob[index + 1] === '*') {
        if (glob[index + 2] === '/') {
          source += '(?:[^/]*/)*';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += character.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
    }
  }
  return new RegExp(`${source}$`);
}

const globCache = new Map();

function matchesAnyGlob(relativePath, globs) {
  const normalized = relativePath.split(path.sep).join('/').replace(/^\.\//, '');
  for (const glob of globs || []) {
    let patterns = globCache.get(glob);
    if (!patterns) {
      patterns = expandBraces(glob).map((expanded) => globToRegExp(expanded));
      globCache.set(glob, patterns);
    }
    for (const pattern of patterns) {
      if (pattern.test(normalized)) return true;
      // A glob without a leading `**/` should still match a nested file when the
      // author wrote `tests/**/*.spec.ts` and the path arrives as an absolute-ish
      // relative path. Anchoring both ways is friendlier than being clever.
      if (!glob.startsWith('**/') && pattern.test(`${normalized}`.replace(/^(?:[^/]+\/)+/, ''))) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Language kinds
// ---------------------------------------------------------------------------

const EXTENSION_KIND = {
  '.ts': 'js',
  '.tsx': 'js',
  '.js': 'js',
  '.jsx': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.mts': 'js',
  '.cts': 'js',
  '.py': 'py',
  '.java': 'java',
  '.kt': 'java',
  '.go': 'go',
};

function kindForPath(relativePath, config) {
  const settings = config || DEFAULT_CONFIG;
  if (matchesAnyGlob(relativePath, settings.pactConfigGlobs)) return 'pactconfig';
  return EXTENSION_KIND[path.extname(relativePath).toLowerCase()] || null;
}

// ---------------------------------------------------------------------------
// Comment and string stripping
//
// A naive implementation greps `waitForTimeout(` in any `.ts` and then claims zero
// false-positive risk, which is how a documentation example becomes a blocked
// write. Stripping first is what makes that claim true. The output is the same
// length as the input, with stripped characters replaced by spaces, so every
// reported line number is the real one.
// ---------------------------------------------------------------------------

function blank(length) {
  return ' '.repeat(length);
}

/**
 * A string or regex literal, rendered for the requested view: blanked (the
 * default, for matching), kept (for reading operands), or masked with `x` (for
 * knowing which characters of a kept operand are inside a literal; see
 * `codeInMask` for everything else in that view). Every view
 * is the same length, so offsets line up across all three. The blanked view keeps
 * newlines so line numbers survive; the mask marks them too, because a newline
 * inside a literal is part of its value.
 */
function literal(source, start, end, mode) {
  const text = source.slice(start, end);
  if (mode === 'keep') return text;
  if (mode === 'mask') return 'x'.repeat(text.length);
  return text.replaceAll(/[^\n]/g, ' ');
}

/**
 * Code outside a literal, in the masked view: blank, newlines kept. The mask must
 * hold nothing but `x` for literal positions, or an identifier ending in `x`
 * would merge with the literal after it (a template tagged `x` would read as a
 * literal opening with `x`, not with a backtick).
 */
const codeInMask = (character) => (character === '\n' ? '\n' : ' ');

function stripCLike(source, literals, kind, kotlinRaw = false) {
  let out = '';
  let index = 0;
  // Whether a `/` at this position could open a regex literal rather than divide.
  let regexAllowed = true;

  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];

    if (character === '/' && next === '/') {
      const end = source.indexOf('\n', index);
      const stop = end === -1 ? source.length : end;
      out += blank(stop - index);
      index = stop;
      continue;
    }

    if (character === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      const stop = end === -1 ? source.length : end + 2;
      for (let scan = index; scan < stop; scan += 1) out += source[scan] === '\n' ? '\n' : ' ';
      index = stop;
      continue;
    }

    if (character === '/' && regexAllowed) {
      // Regex literal. Consume to the closing slash so a quote inside it (`/it's/`)
      // cannot open a phantom string and swallow the rest of the file.
      let scan = index + 1;
      let closed = false;
      while (scan < source.length && source[scan] !== '\n') {
        if (source[scan] === '\\') {
          scan += 2;
          continue;
        }
        if (source[scan] === '[') {
          while (scan < source.length && source[scan] !== ']' && source[scan] !== '\n') scan += 1;
        }
        if (source[scan] === '/') {
          closed = true;
          scan += 1;
          break;
        }
        scan += 1;
      }
      if (closed) {
        out += literal(source, index, scan, literals);
        index = scan;
        regexAllowed = false;
        continue;
      }
    }

    if (kind === 'java' && source.startsWith('"""', index)) {
      let scan = index + 3;
      while (scan < source.length) {
        if (source.startsWith('"""', scan)) {
          scan += 3;
          break;
        }
        // Java text blocks allow escaped quotes. Kotlin raw strings close at
        // the same delimiter; preserving offsets keeps the operand views aligned.
        if (!kotlinRaw && source[scan] === '\\') scan += 2;
        else scan += 1;
      }
      out += literal(source, index, scan, literals);
      index = scan;
      regexAllowed = false;
      continue;
    }

    if (character === '"' || character === "'" || character === '`') {
      const quote = character;
      let scan = index + 1;
      while (scan < source.length) {
        if (source[scan] === '\\') {
          scan += 2;
          continue;
        }
        if (source[scan] === quote) {
          scan += 1;
          break;
        }
        if (quote !== '`' && source[scan] === '\n') break;
        scan += 1;
      }
      out += literal(source, index, scan, literals);
      index = scan;
      regexAllowed = true;
      continue;
    }

    out += literals === 'mask' ? codeInMask(character) : character;
    if (!/\s/.test(character)) regexAllowed = /[(,=:[!&|?{};+\-*%<>~^]/.test(character);
    index += 1;
  }
  return out;
}

function stripPython(source, literals) {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index];

    if (character === '#') {
      const end = source.indexOf('\n', index);
      const stop = end === -1 ? source.length : end;
      out += blank(stop - index);
      index = stop;
      continue;
    }

    const triple = source.slice(index, index + 3);
    if (triple === '"""' || triple === "'''") {
      const end = source.indexOf(triple, index + 3);
      const stop = end === -1 ? source.length : end + 3;
      out += literal(source, index, stop, literals);
      index = stop;
      continue;
    }

    if (character === '"' || character === "'") {
      const quote = character;
      let scan = index + 1;
      while (scan < source.length && source[scan] !== '\n') {
        if (source[scan] === '\\') {
          scan += 2;
          continue;
        }
        if (source[scan] === quote) {
          scan += 1;
          break;
        }
        scan += 1;
      }
      out += literal(source, index, scan, literals);
      index = scan;
      continue;
    }

    out += literals === 'mask' ? codeInMask(character) : character;
    index += 1;
  }
  return out;
}

function stripNoise(source, kind, relativePath = '') {
  switch (kind) {
    case 'js':
    case 'java':
    case 'go':
    case 'pactconfig': {
      return stripCLike(source, undefined, kind, relativePath.endsWith('.kt'));
    }
    case 'py': {
      return stripPython(source);
    }
    default: {
      return source;
    }
  }
}

/**
 * Comments blanked, string and regex literals kept (`mode: 'keep'`) or masked
 * (`mode: 'mask'`), same length as the input.
 *
 * `stripNoise` is right for deciding WHERE a pattern matches, and wrong for
 * deciding what an operand IS: once literal contents are blanked,
 * `result['actual']` and `result['expected']` are both `result[          ]`.
 * C3 finds its match on the stripped text and reads the operands from the kept
 * view, at the same offsets; the masked view says which of those characters sit
 * inside a literal, where whitespace is part of the value.
 */
function stripComments(source, kind, mode, relativePath = '') {
  switch (kind) {
    case 'js':
    case 'java':
    case 'go':
    case 'pactconfig': {
      return stripCLike(source, mode, kind, relativePath.endsWith('.kt'));
    }
    case 'py': {
      return stripPython(source, mode);
    }
    default: {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers shared by the rule predicates
// ---------------------------------------------------------------------------

/**
 * An operand with the whitespace outside its literals removed.
 *
 * Whitespace inside a string or regex literal is part of the value: `'a b'` and
 * `'ab'` differ, as do `/a b/` and `/ab/`, and collapsing them would turn a
 * comparison that can fail into a reported tautology. `mask` is the same slice of
 * the masked view, `x` wherever the character is inside a literal.
 */
function normalizeOperand(value, mask) {
  return value.replaceAll(/\s/g, (character, offset) => (mask[offset] === 'x' ? character : '')).replace(/;$/, '');
}

/**
 * Whether a JavaScript operand contains a template literal that interpolates.
 * Stripping blanks the whole template, `${...}` included, so the operand pattern
 * cannot see a call or an `i++` inside it, and two textually equal templates can
 * still evaluate to different values. Such operands are never reported.
 *
 * Only a literal that OPENS with a backtick is a template. A backtick inside a
 * quoted string is data, and Go's backtick raw strings never interpolate, so
 * `${` in either is a constant.
 */
function interpolates(text, mask, kind) {
  if (kind !== 'js') return false;
  for (const run of mask.matchAll(/x+/g)) {
    const body = text.slice(run.index, run.index + run[0].length);
    if (body.startsWith('`') && body.includes('${')) return true;
  }
  return false;
}

/**
 * `[start, end]` of every match whose two operands are the same expression: the
 * mechanical core of C3.
 *
 * The pattern runs on the stripped source, so a quote or comment cannot fake a
 * match. The operands are read from the kept view (comments blanked, literals
 * intact) at the match's group offsets, so two operands that differ only inside
 * a literal still compare different. Each operand group must span everything
 * between its delimiters, surrounding whitespace included: a group that stops at
 * the last non-blank stripped character would cut `x + 'a'` down to `x +`.
 */
function selfComparisons(stripped, views, pattern) {
  const spans = [];
  for (const match of stripped.matchAll(pattern)) {
    const ranges = [1, 2].map((group) => match.indices[group] ?? [0, 0]);
    if (operandsMatch(views, ranges)) spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

/** Whether the two `[start, end]` ranges read as the same expression. */
function operandsMatch(views, ranges) {
  const operands = ranges.map(([start, end]) => ({ text: views.code.slice(start, end), mask: views.mask.slice(start, end) }));
  if (operands.some(({ text, mask }) => interpolates(text, mask, views.kind))) return false;
  const [left, right] = operands.map(({ text, mask }) => normalizeOperand(text, mask));
  return left.length > 0 && left === right;
}

/**
 * The top-level arguments of the call whose argument list starts at `from` (the
 * index right after the opening paren), as `[start, end]` ranges, or null when the
 * call never closes. `()`, `[]` and `{}` nest, so a comma inside an array, an
 * object or a nested call never splits an argument. It reads the stripped view,
 * where a literal is blank and cannot fake a bracket or a comma. A trailing comma
 * leaves no empty last argument.
 */
function callArguments(stripped, from, code = stripped) {
  const ranges = [];
  let depth = 0;
  let start = from;
  for (let index = from; index < stripped.length; index += 1) {
    const character = stripped[index];
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) {
      if (depth === 0) {
        if (character !== ')') return null;
        ranges.push([start, index]);
        if (ranges.length > 1 && code.slice(...ranges.at(-1)).trim() === '') ranges.pop();
        return ranges;
      }
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      ranges.push([start, index]);
      start = index + 1;
    }
  }
  return null;
}

/**
 * `selfComparisons` for assertion calls that take the compared values as their
 * first two arguments. `prefix` matches up to the first of them.
 *
 * The arguments are split at top-level commas, so `assert.deepStrictEqual([1, [1, 2]], actual)`
 * compares `[1, [1, 2]]` against `actual`. An operand with a paren in it holds a
 * call or a grouping, which can evaluate differently each time, and is never
 * reported.
 */
function selfComparingCalls(stripped, views, prefix) {
  const spans = [];
  for (const match of stripped.matchAll(prefix)) {
    const from = match.index + match[0].length;
    const args = callArguments(stripped, from);
    if (!args || args.length < 2) continue;
    const ranges = args.slice(0, 2);
    if (ranges.some(([start, end]) => /[()]/.test(stripped.slice(start, end)))) continue;
    if (operandsMatch(views, ranges)) spans.push([match.index, ranges[1][1]]);
  }
  return spans;
}

/** `[start, end]` of every match of `pattern` (which must carry the `g` flag). */
function matchSpans(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]);
}

const SKIP_TOKEN = /\.skip|\.fixme|\.Skip|xit|xdescribe|test\.todo|@(?:[\w.]+\.)?(?:Ignore|Disabled)|pytest\.mark\.skip/;

/**
 * Where this line's comment starts, or -1.
 *
 * String-aware, and the marker set is scoped by language. Both halves matter: a
 * `#` is a comment in Python and is an ordinary character in JavaScript,
 * and a marker inside a string literal is not a comment in any of them. Reading a
 * raw line for `#` treats `test.skip("renders # hashtag", ...)` as documented and
 * silences the row, which is the raw-versus-stripped defect this whole file was
 * written to avoid.
 *
 * `stripNoise` cannot answer this question: it blanks comments along with strings,
 * so by the time it has run there is nothing left to find.
 */
function commentIndex(line, kind) {
  const markers = kind === 'py' ? ['#'] : ['//', '/*'];
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote) {
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }
    for (const marker of markers) {
      if (line.startsWith(marker, index)) return index;
    }
  }
  return -1;
}

/**
 * Whether the call matched by `callPattern` on this line carries a non-empty
 * string literal as its argument number `argIndex` (zero-based).
 *
 * The argument boundaries come from the stripped line, where every literal is
 * blank, so a comma or a paren inside a test title cannot fake one. The string
 * itself is read from the kept line (`code`) at the same offset: the stripped
 * line has no quote left to find.
 */
function callHasStringArgument(stripped, code, callPattern, argIndex) {
  const call = callPattern.exec(stripped);
  if (!call) return false;
  let depth = 0;
  let argument = 0;
  let start = call.index + call[0].length;
  for (let index = start; argument < argIndex && index < stripped.length; index += 1) {
    const character = stripped[index];
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) {
      if (depth === 0) break;
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      argument += 1;
      start = index + 1;
    }
  }
  if (argument !== argIndex) return false;
  const opening = code.slice(start).match(/^\s*(["'`])(?!\1)/);
  return Boolean(opening);
}

/** C1's escape hatch: a comment on the line or the line above documents the skip. */
function hasAdjacentComment(rawLines, lineIndex, kind, stripped = '', code = '') {
  const current = rawLines[lineIndex] || '';
  const above = (rawLines[lineIndex - 1] || '').trim();

  // A whole comment line directly above.
  if (commentIndex(above, kind) === 0) return true;

  // JavaScript and Go put the reason inside the call. Playwright documents
  // `test.skip(condition, 'reason')` and `test.fixme(condition, 'reason')`: the
  // reason is the second argument. Go's `t.Skip("reason")` and `t.Skipf("...")`
  // carry it as the first. Only a non-empty string counts, so `test.skip(cond)`,
  // `test.skip(title, fn)` and an empty `""` still report.
  if (kind === 'js' && callHasStringArgument(stripped, code, /\.(?:skip|fixme)\s*\(/, 1)) return true;
  if (kind === 'go' && callHasStringArgument(stripped, code, /\.Skip(?:f)?\s*\(/, 0)) return true;

  // A trailing comment AFTER the token. One before it documents something else.
  const tokenIndex = current.search(SKIP_TOKEN);
  const comment = commentIndex(current, kind);
  return comment !== -1 && tokenIndex !== -1 && comment > tokenIndex;
}

function annotationHasReason(annotation, context) {
  const { source, keptSource, lineOffset, kind } = context;
  const end = lineOffset + annotation.index + annotation[0].length;
  const open = /^\s*\(/.exec(source.slice(end));
  if (!open) return false;
  const args = callArguments(source, end + open[0].length, keptSource) ?? [];
  return args.some((range, index) => {
    const argument = keptSource.slice(...range).trim();
    const keyword = kind === 'py' ? /^reason\s*=(?!=)\s*/ : /^value\s*=(?!=)\s*/;
    const assignment = keyword.exec(argument);
    const positional = /\bskip(?:If|Unless)$/.test(annotation[0]) ? 1 : 0;
    if (!assignment && (annotation[0].startsWith('@pytest.') || index !== positional)) return false;
    const value = argument.slice(assignment?.[0].length ?? 0);
    const literal = /^("""|'''|"|')((?:(?!\1)[^\\]|\\[\s\S])*)\1$/.exec(value);
    return Boolean(literal?.[2].trim());
  });
}

// ---------------------------------------------------------------------------
// The rules
//
// `severity` is the registry's, never chosen here. `action` is this hook's own
// decision about whether the row is safe to block on, and every `warn` carries
// the reason it is not a block.
// ---------------------------------------------------------------------------

const JS_IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const JS_REFERENCE = String.raw`${JS_IDENTIFIER}(?:\s*\.\s*${JS_IDENTIFIER})*`;
const TEST_RECEIVER =
  /^(?:test|it|describe|context|suite|specify)(?:\.(?:describe|parallel|serial|concurrent|each|when|runIf|skipIf|sequential))*$/;
const TEST_MODULES = new Set(['@playwright/test', '@jest/globals', 'vitest', 'mocha', 'test', 'bun:test']);

function resolveBinding(bindings, reference, position, seen = new Set()) {
  const [local, ...members] = reference.split(/\s*\.\s*/);
  let binding = bindings.get(local, position);
  if (!binding) return null;
  if (binding.reference) {
    if (seen.has(binding)) return UNKNOWN_BINDING;
    seen.add(binding);
    const alias = binding;
    binding = resolveBinding(bindings, alias.reference, alias.position, seen);
    if (alias.argument) {
      const timer = resolveBinding(bindings, alias.argument, alias.position, seen);
      binding =
        binding?.module === 'util' && binding.name === 'promisify' && (timer ? isCallbackTimer(timer) : alias.argument === 'setTimeout')
          ? { module: 'timers/promises', name: 'setTimeout' }
          : UNKNOWN_BINDING;
    } else {
      binding ??= TEST_RECEIVER.test(alias.reference) ? { module: 'test', name: alias.reference } : UNKNOWN_BINDING;
    }
    seen.delete(alias);
  }
  return { module: binding.module, name: [binding.name, ...members].filter(Boolean).join('.') };
}

function matchesCode(stripped, kept, pattern) {
  // Literal text can look like an import. Its opening keyword is blank in the stripped view.
  return [...kept.matchAll(pattern)].filter(({ index }) => stripped[index] === kept[index]);
}

const UNKNOWN_BINDING = { module: '', name: '' };

function scopedBindings(scopes) {
  const scopeAt = (position) => {
    let left = 0;
    let right = scopes.length;
    while (left + 1 < right) {
      const middle = Math.floor((left + right) / 2);
      if (scopes[middle].start <= position) left = middle;
      else right = middle;
    }
    let scope = scopes[left];
    while (position >= scope.end && scope.parent) scope = scope.parent;
    return scope;
  };
  return {
    set(name, binding, position, kind) {
      let scope = scopeAt(position);
      while (kind === 'var' && !scope.functionBody) scope = scope.parent;
      scope.names.set(name, binding);
    },
    get(name, position) {
      for (let scope = scopeAt(position); scope; scope = scope.parent) {
        if (scope.names.has(name)) return scope.names.get(name);
      }
    },
  };
}

function bindingNames(pattern) {
  const target = pattern.trimStart().replace(/^\.\.\.\s*/, '');
  if (target.startsWith('{') || target.startsWith('[')) {
    const close = closingIndex(target, 0);
    if (close === -1) return [];
    // Split the pattern just like a parameter list, then remove object property keys.
    const contents = target.slice(1, close - 1) + ')';
    return (callArguments(contents, 0) ?? []).flatMap((range) => {
      let entry = contents.slice(...range);
      if (target.startsWith('{')) {
        const key = /^\s*(?:[\w$]+|\[[^\]]*\])?\s*:\s*/.exec(entry);
        if (key) entry = entry.slice(key[0].length);
      }
      return bindingNames(entry);
    });
  }
  const name = /^[A-Za-z_$][\w$]*/.exec(target)?.[0];
  return name ? [name] : [];
}

function loopScopeEnd(source, header) {
  const end = closingIndex(source, header);
  if (end === -1) return source.length + 1;
  let body = end;
  while (/\s/.test(source[body] ?? '')) body++;
  if (source[body] === '{') {
    const bodyEnd = closingIndex(source, body);
    return bodyEnd === -1 ? source.length + 1 : bodyEnd;
  }
  // An unbraced body ends at a top-level statement boundary.
  for (let index = body; index < source.length; index++) {
    if (source[index] === '}') return index;
    if (';\n'.includes(source[index])) return index + 1;
    if ('([{'.includes(source[index])) {
      const next = closingIndex(source, index);
      if (next === -1) break;
      index = next - 1;
    }
  }
  return source.length + 1;
}

/** Track ordinary block declarations and function parameters in the stripped source. */
function jsBindingScopes(source) {
  const root = { start: 0, end: source.length + 1, parent: null, names: new Map(), functionBody: true };
  const scopes = [root];
  const parens = [];
  const closedParens = new Map();
  const typedBodies = new Map();
  const previousCode = (index) => {
    while (index >= 0 && /\s/.test(source[index])) index--;
    return index;
  };
  const wordBefore = (index) => {
    const end = previousCode(index) + 1;
    let start = end;
    while (start > 0 && /[\w$]/.test(source[start - 1])) start--;
    return source.slice(start, end);
  };
  const parameterStart = (close) => {
    const open = closedParens.get(close);
    if (open !== undefined && !/^(?:if|for|while|switch|with)$/.test(wordBefore(open - 1))) return open;
  };

  let active = root;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    while (active.parent && index >= active.end) active = active.parent;
    if (character === '(') {
      parens.push(index);
      const before = previousCode(index - 1);
      const keyword = wordBefore(before);
      if (keyword === 'for' || (keyword === 'await' && wordBefore(before - keyword.length) === 'for')) {
        active = {
          start: index + 1,
          end: loopScopeEnd(source, index),
          parent: active,
          names: new Map(),
          functionBody: false,
        };
        scopes.push(active);
      }
    }
    if (character === ')' && parens.length > 0) closedParens.set(index, parens.pop());
    if (character === ':') {
      const parameters = parameterStart(previousCode(index - 1));
      if (parameters !== undefined) {
        const body = returnTypeEnd(source, index);
        if (typeof body === 'number') typedBodies.set(body, parameters);
      }
    }
    if (character === '{') {
      const previous = previousCode(index - 1);
      const arrow = source[previous] === '>' && source[previous - 1] === '=';
      const argumentsEnd = arrow ? previousCode(previous - 2) : previous;
      const parameters = typedBodies.get(index) ?? parameterStart(argumentsEnd);
      active = {
        start: index + 1,
        end: source.length + 1,
        parent: active,
        names: new Map(),
        functionBody: arrow || parameters !== undefined,
        brace: true,
      };
      scopes.push(active);
      if (parameters !== undefined) {
        for (const argument of callArguments(source, parameters + 1) ?? []) {
          for (const name of bindingNames(source.slice(...argument))) active.names.set(name, { ...UNKNOWN_BINDING });
        }
      } else if (arrow) {
        const name = wordBefore(previous - 2);
        if (name) active.names.set(name, { ...UNKNOWN_BINDING });
      }
    }
    if (character === '}' && active.brace) {
      active.end = index + 1;
      active = active.parent;
    }
  }
  return scopedBindings(scopes);
}

function collectJsBindings(stripped, kept, bindings) {
  const record = (module, name, local, index, kind) => bindings.set(local, { module: module.replace(/^node:/, ''), name }, index, kind);
  const recordList = (module, list, separator, index, kind) => {
    for (const entry of list.split(',')) {
      const [name, local = name] = entry.replace(/=.*$/s, '').trim().split(separator);
      if (/^[\w$]+$/.test(name) && /^[\w$]+$/.test(local)) record(module, name, local, index, kind);
    }
  };
  for (const match of stripped.matchAll(/\b(const|let|var|function|class)\s+(?=[A-Za-z_$[{])/g)) {
    const target = stripped.slice(match.index + match[0].length);
    for (const name of bindingNames(target)) bindings.set(name, UNKNOWN_BINDING, match.index, match[1]);
  }
  for (const match of matchesCode(stripped, kept, /\bimport\s+(?!type\s)([\w$\s,*{}]+?)\s+from\s*(['"])([\w@:/.-]+)\2/g)) {
    const [, clause, , module] = match;
    const defaultName = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause)?.[1];
    const namespace = /\*\s+as\s+([\w$]+)\s*$/.exec(clause)?.[1];
    const list = /\{([^}]*)\}/.exec(clause)?.[1];
    if (defaultName) record(module, '', defaultName, match.index);
    if (namespace) record(module, '', namespace, match.index);
    if (list) recordList(module, list, /\s+as\s+/, match.index);
  }
  for (const match of matchesCode(
    stripped,
    kept,
    /\b(const|let|var)\s+(\{[^{}]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(['"])([\w@:/.-]+)\3\s*\)/g,
  )) {
    const [, kind, target, , module] = match;
    if (target.startsWith('{')) recordList(module, target.slice(1, -1), /\s*:\s*/, match.index, kind);
    else record(module, '', target, match.index, kind);
  }

  const aliases = new RegExp(
    String.raw`\bconst\s+(${JS_IDENTIFIER})\s*=\s*(${JS_REFERENCE})\s*(?:\(\s*(${JS_REFERENCE})\s*\)|(?=[;\r\n]|$))`,
    'g',
  );
  for (const match of stripped.matchAll(aliases)) {
    const [, local, reference, argument] = match;
    bindings.set(local, { reference, argument, position: match.index }, match.index);
  }
}

function pythonBindingScopes(source) {
  const root = { start: 0, end: source.length + 1, parent: null, names: new Map(), indent: -1 };
  const scopes = [root];
  let active = root;
  let offset = 0;
  let depth = 0;
  let continued = false;
  for (const line of source.split('\n')) {
    const content = line.trim();
    if (content && !continued && depth === 0) {
      let indent = 0;
      for (const character of line) {
        if (character === ' ') indent++;
        else if (character === '\t') indent += 8 - (indent % 8);
        else break;
      }
      while (indent <= active.indent && active.parent) {
        active.end = offset;
        active = active.parent;
      }
      if (/^(?:(?:async\s+)?def|class)\s+/.test(content)) {
        active = { start: offset, end: source.length + 1, parent: active, names: new Map(), indent };
        scopes.push(active);
      }
    }
    for (const character of content) {
      if ('([{'.includes(character)) depth++;
      else if (')]}'.includes(character)) depth--;
    }
    continued = content.endsWith('\\');
    offset += line.length + 1;
  }
  return scopedBindings(scopes);
}

function collectPythonBindings(stripped, bindings) {
  const recordList = (module, list, position) => {
    for (const entry of list.split(',')) {
      const [name, local = name] = entry.trim().split(/\s+as\s+/);
      if (/^\w+$/.test(name) && /^\w+$/.test(local)) bindings.set(local, { module: module || name, name: module ? name : '' }, position);
    }
  };
  for (const match of stripped.matchAll(/(?:^|[;\n])([ \t]*from[ \t]+(\w+)[ \t]+import\s*(?:\(([^)]*)\)|([^;\r\n]+)))/g)) {
    const [, statement, module, group, line] = match;
    recordList(module, group ?? line, match.index + match[0].length - statement.length);
  }
  for (const match of stripped.matchAll(/(?:^|[;\n])([ \t]*import[ \t]+([^;\r\n]+))/g)) {
    recordList('', match[2], match.index + match[0].length - match[1].length);
  }
}

function fileBindings(kind, stripped, kept) {
  if (kind === 'js') {
    const bindings = jsBindingScopes(stripped);
    collectJsBindings(stripped, kept, bindings);
    return bindings;
  }
  if (kind === 'py') {
    const bindings = pythonBindingScopes(stripped);
    collectPythonBindings(stripped, bindings);
    return bindings;
  }
  return new Map();
}

/**
 * The index just past the bracket that closes the one at `open`, or -1.
 * `([{` nest as one family; `<` is not a bracket here.
 */
function closingIndex(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * Where a TypeScript return-type annotation ends, given the index of its colon on
 * the stripped source: the opening brace index when a function body follows,
 * `'signature'` when the type is cut off by `;`, `,`, a closing bracket or the end
 * of the line, and null when the shape is neither.
 *
 * A `{` right after `:`, `|`, `&`, `,`, `(`, `<`, `=>` or inside generics is a type
 * literal and is skipped as a whole. Any other `{` is the body.
 */
function returnTypeEnd(source, colon) {
  let angle = 0;
  let previous = ':';
  let arrow = false;
  for (let index = colon + 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === '\n') {
      if (angle > 0) continue;
      const continues = /^\s*(?:\|(?!\|)|&(?!&))/.test(source.slice(index + 1)) || '|&:,<'.includes(previous) || arrow;
      if (continues) continue;
      return 'signature';
    }
    if (/\s/.test(character)) continue;
    const opensLiteral = angle > 0 || arrow || ':|&,(<'.includes(previous);
    if (character === '{' && !opensLiteral) return index;
    if ('([{'.includes(character)) {
      const end = closingIndex(source, index);
      if (end === -1) return null;
      index = end - 1;
      previous = source[index];
      arrow = false;
      continue;
    }
    if (character === '=' && source[index + 1] === '>') {
      index += 1;
      previous = '>';
      arrow = true;
      continue;
    }
    arrow = false;
    if (character === '<') angle += 1;
    else if (character === '>' && angle > 0) angle -= 1;
    else if (angle === 0 && ';,)}]'.includes(character)) return 'signature';
    else if (angle === 0 && character === '=') return null;
    previous = character;
  }
  return 'signature';
}

/** A modifier a TypeScript member may carry before its name. */
const MEMBER_MODIFIERS = String.raw`(?:(?:public|private|protected|static|abstract|readonly|async|declare|override)\s+)*`;

/**
 * Spans of the `sleep(...)` calls in JavaScript or TypeScript, leaving out the
 * places that declare a helper named sleep and wait on nothing:
 *
 * - `function sleep(ms) {`, `declare function sleep(ms): Promise<void>;`
 * - a method with a body: `sleep(cb: () => void) {}`, `sleep(): { ok: boolean } {}`,
 *   `async sleep(): Promise<void> {`, with the parameter list read to its balanced
 *   closing paren so parens and braces inside it do not end it early
 * - a body-less signature in an interface, type literal, abstract class or
 *   overload list: `sleep(ms: number): Promise<void>;`, where the name starts a
 *   member (after `{`, `;`, `,`, `}`, or at the head of its line, behind any
 *   modifiers) and a `: type` follows the parameters on the same line.
 *
 * A ternary `cond ? sleep(1) : other` is a call: `sleep` is not at the head of a
 * member there. Anything not recognised as one of the shapes above is a call.
 */
function sleepCalls(source) {
  const spans = [];
  const memberHead = new RegExp(String.raw`(?:^|[\n{;,}])[ \t]*${MEMBER_MODIFIERS}$`);
  for (const match of source.matchAll(/(?<![\w.$])sleep\s*\(/g)) {
    const before = source.slice(Math.max(0, match.index - 200), match.index);
    if (/\bfunction\s*\*?\s*$/.test(before)) continue;
    const open = match.index + match[0].length - 1;
    const close = closingIndex(source, open);
    if (close !== -1) {
      if (/^\s*\{/.test(source.slice(close, close + 40))) continue;
      const colon = source.slice(close, close + 40).match(/^[ \t]*:/);
      if (colon) {
        const end = returnTypeEnd(source, close + colon[0].length - 1);
        if (typeof end === 'number' || (end === 'signature' && memberHead.test(before))) continue;
      }
    }
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

function isTestBinding(binding) {
  if (TEST_MODULES.has(binding.module)) return !binding.name || TEST_RECEIVER.test(binding.name);
  return TEST_RECEIVER.test(binding.name) && /^\.\.?\/(?:.+\/)?merged-fixtures(?:\.[cm]?[jt]sx?)?$/.test(binding.module);
}

function bracketFocusSpans(stripped, { code, bindings }) {
  const spans = [];
  const pattern = new RegExp(String.raw`(?<![\w$.])(${JS_REFERENCE})\s*\[([\s+]*)\]\s*(?:[.(]|\[)`, 'dg');
  for (const match of stripped.matchAll(pattern)) {
    const binding = resolveBinding(bindings, match[1], match.index);
    const receiver = match[1].replaceAll(/\s/g, '');
    if (binding ? !isTestBinding(binding) : !TEST_RECEIVER.test(receiver)) {
      continue;
    }
    const parts = code
      .slice(...match.indices[2])
      .trim()
      .split(/\s*\+\s*/);
    const literals = parts.map((part) => /^(['"`])([a-z]*)\1$/.exec(part)?.[2]);
    if (literals.every((value) => value !== undefined) && literals.join('') === 'only') {
      spans.push([match.index, match.index + match[0].length]);
    }
  }
  return spans;
}

const JS_TIMER_APIS = new Set(['setTimeout', 'scheduler.wait']);

function isJsTimer(binding) {
  return binding?.module === 'timers/promises' && JS_TIMER_APIS.has(binding.name);
}

function isMswDelay(binding) {
  return binding?.name === 'delay' && (binding.module === 'msw' || binding.module.startsWith('msw/'));
}

/** Literal zero is an intentional yield in this rule. Node still schedules a timer turn. */
function isZeroDelay(value) {
  return /^(?:0[xbo]0(?:_?0)*|(?:0(?:_?0)*(?:\.(?:0(?:_?0)*)?)?|\.0(?:_?0)*)(?:e[+-]?\d(?:_?\d)*)?)$/i.test(value);
}

function isCallbackTimer(binding) {
  return binding?.module === 'timers' && binding.name === 'setTimeout';
}

function promiseTimerSpans(source, { code, bindings }) {
  // The timer must call the Promise resolver. A timer that rejects is a deadline guard.
  const promise = String.raw`\bnew\s+Promise\s*(?:<[^<>()]*>)?\s*\(\s*`;
  const params = String.raw`(${JS_IDENTIFIER})\s*(?:,\s*${JS_IDENTIFIER}\s*)?`;
  const executors = [
    new RegExp(String.raw`${promise}(?:\(\s*)?${params}\)?\s*=>\s*`, 'g'),
    new RegExp(String.raw`${promise}function\s*\(\s*${params}\)\s*(?=\{)`, 'g'),
  ];
  const spans = [];
  for (const pattern of executors) {
    for (const match of source.matchAll(pattern)) {
      const start = match.index + match[0].length;
      const block = source[start] === '{';
      const end = block ? closingIndex(source, start) : source.length;
      if (end === -1) continue;
      const resolver = match[1].replaceAll('$', String.raw`\$`);
      const anchor = block ? String.raw`(?<![\w$.])` : '^';
      const timer = new RegExp(String.raw`${anchor}(${JS_REFERENCE})\s*\(\s*(?:${resolver}|\(\s*\)\s*=>\s*${resolver}\s*\(\s*\))\s*,`, 'g');
      const resolverBinding = bindings.get(match[1], start + Number(block));
      for (const call of source.slice(start, end).matchAll(timer)) {
        const position = start + call.index;
        if (bindings.get(match[1], position) !== resolverBinding) continue;
        const binding = resolveBinding(bindings, call[1], position);
        if (binding ? !isCallbackTimer(binding) : call[1] !== 'setTimeout') continue;
        const range = callArguments(source, position + call[0].length, code)?.[0];
        if (!range || range[1] > end) continue;
        const delay = code.slice(...range).trim();
        if (delay && !isZeroDelay(delay)) spans.push([position, range[1]]);
      }
    }
  }
  return spans;
}

function timerKind(source, index, reference, binding, kind) {
  if (kind === 'py') {
    const module = binding?.name === 'sleep' ? binding.module : null;
    if (module === 'time' || (!binding && reference === 'time.sleep')) return 'blocking';
    if (module === 'asyncio' || (!binding && reference === 'asyncio.sleep')) return 'yield';
    if (reference === 'sleep' && !/\bdef\s*$/.test(source.slice(Math.max(0, index - 100), index))) return 'blocking';
  } else {
    if (isJsTimer(binding)) return 'yield';
    if (reference === 'delay' && !isMswDelay(binding)) return 'yield';
    if (!binding && reference === 'setTimeout' && /\bawait\s+$/.test(source.slice(Math.max(0, index - 100), index))) return 'numeric';
  }
  return null;
}

function importedTimerSpans(source, { code, bindings, kind }) {
  const spans = [];
  const calls = new RegExp(String.raw`(?<![\w$.])(${JS_REFERENCE})\s*\(`, 'g');
  for (const match of source.matchAll(calls)) {
    const reference = match[1].replaceAll(/\s/g, '');
    const binding = resolveBinding(bindings, reference, match.index);
    const timer = timerKind(source, match.index, reference, binding, kind);
    if (timer === null) continue;

    const from = match.index + match[0].length;
    const range = callArguments(source, from, code)?.[0];
    if (!range) continue;
    const delay = code.slice(...range).trim();
    if (!delay || (timer === 'numeric' && !/^\d/.test(delay))) continue;
    if (timer !== 'blocking' && isZeroDelay(delay.replace(/^delay\s*=\s*/, ''))) continue;
    spans.push([match.index, range[1]]);
  }
  return spans;
}

const RULES = [
  {
    id: 'C1',
    title: 'Disabled test',
    severity: 'CRITICAL',
    gate: 'Absolute',
    action: 'warn',
    // The row requires "without a documented, still-true reason", and no regex can
    // decide "still-true". TEA's own API guidance sanctions `test.skip` plus a
    // FIXME for a documented behaviour mismatch, so a blocking rule here would
    // fight TEA's doctrine and train users to disable the hook.
    actionReason: 'the row is conditioned on a documented, still-true reason, which is not mechanically decidable',
    scope: 'line',
    kinds: ['js', 'py', 'java', 'go'],
    fix: 'Delete the test, or document why it is skipped on the line or the line above and keep that reason true.',
    match(line, context) {
      const patterns = {
        js: /(?:^|[^\w.])(?:x(?:it|describe|test)\s*\(|\w+(?:\.\w+)*\.(?:skip|fixme)\s*[(.]|\w+\.todo\s*\()/,
        py: /@(?:pytest\.mark\.skip(?:if)?|unittest\.skip(?:If|Unless)?)\b/g,
        // No identifier is required before the dot: `s.T().Skip()` is a skip too.
        go: /\.Skip(?:f|Now)?\s*\(/,
        java: /@(?:[\w.]+\.)?(?:Ignore|Disabled)\b/g,
      };
      const pattern = patterns[context.kind];
      const undocumented = pattern.global
        ? [...line.matchAll(pattern)].some((match) => !annotationHasReason(match, context))
        : pattern.test(line);
      return undocumented && !hasAdjacentComment(context.rawLines, context.lineIndex, context.kind, line, context.code);
    },
  },
  {
    id: 'C2',
    title: 'Focused test',
    severity: 'CRITICAL',
    gate: 'Absolute',
    action: 'block',
    // Source scope because formatters split chains: `test.only\n("x", ...)` is as
    // focused as the one-line form, and a per-line scan never sees it.
    scope: 'source',
    kinds: ['js'],
    fix: 'Remove `.only` / `fdescribe` / `fit`. A committed focus silently disables every sibling test in the file.',
    matchSource(stripped, context) {
      return [
        ...matchSpans(stripped, /(?<![\w.])(?:fdescribe|fit|ftest)\s*\(/g),
        ...matchSpans(stripped, /\.only\s*[(.]/g),
        ...bracketFocusSpans(stripped, context),
      ];
    },
  },
  {
    id: 'C3',
    title: 'Tautological assertion',
    severity: 'CRITICAL',
    gate: 'Absolute',
    action: 'block',
    // Source scope because formatters split chains: `expect(actual)\n  .toBe(actual)`
    // is the same tautology as the one-line form.
    scope: 'source',
    kinds: ['js', 'py', 'java', 'go'],
    fix: 'Assert the value the system under test produced against an expectation that could differ from it.',
    matchSource(stripped, context) {
      if (context.kind === 'js') {
        // `.not.` is excluded on purpose: `expect(x).not.toBe(x)` is a defect too,
        // but it always FAILS, so it is not the "test cannot fail" failure this row
        // is about, and blocking it would be this hook overreaching its row.
        return [
          ...selfComparisons(
            stripped,
            context,
            /expect\s*\(([^(),]+?)\)\s*\.\s*(?:to\s*\.\s*)?(?:toBe|toEqual|toStrictEqual|toBeCloseTo|equal|equals|eql|deep\s*\.\s*equal)\s*\(([^(),]+?)\)/dg,
          ),
          // node:assert and chai's assert style. The optional third argument is a
          // message, and `notStrictEqual` always fails, so it is not listed.
          ...selfComparingCalls(stripped, context, /(?<![\w$])assert\s*\.\s*(?:strictEqual|equal|deepStrictEqual|deepEqual)\s*\(/g),
        ];
      }
      if (context.kind === 'py') {
        // Horizontal whitespace only: a Python statement does not continue onto the
        // next line without a bracket or a backslash, so `\s` here would pair an
        // `assert` with a `==` on a later, unrelated line.
        return [
          ...selfComparisons(stripped, context, /assert[ \t]+([^=<>!\s]+)[ \t]*==[ \t]*([^=<>!\s#]+)/dg),
          // unittest. The third argument, when present, is a message.
          ...selfComparingCalls(
            stripped,
            context,
            /\bself\s*\.\s*assert(?:Equal|Equals|Is|CountEqual|ListEqual|DictEqual|TupleEqual|SetEqual|SequenceEqual|AlmostEqual)\s*\(/g,
          ),
          // `assert True, "msg"` is as inert as `assert True`. `assert True == x` is not it.
          ...matchSpans(stripped, /^[ \t]*assert[ \t]+True[ \t]*(?=,|$)/gm),
        ];
      }
      if (context.kind === 'java') {
        return [
          ...matchSpans(stripped, /assertTrue\s*\(\s*true\s*\)/g),
          ...matchSpans(stripped, /assertFalse\s*\(\s*false\s*\)/g),
          ...selfComparisons(stripped, context, /assertEquals\s*\(([^,()]+?),([^,()]+?)\)/dg),
          // AssertJ.
          ...selfComparisons(stripped, context, /assertThat\s*\(([^,()]+?)\)\s*\.\s*(?:isEqualTo|isSameAs)\s*\(([^,()]+?)\)/dg),
        ];
      }
      if (context.kind === 'go') {
        return selfComparisons(stripped, context, /(?:assert|require)\.(?:Equal|EqualValues)\s*\(\s*t\s*,([^,()]+?),([^,()]+?)\)/dg);
      }
      return [];
    },
  },
  {
    id: 'C4',
    title: 'Device test file asserts nothing',
    severity: 'CRITICAL',
    gate: 'Absolute',
    action: 'block',
    // An assertion can live behind a helper, a custom matcher, or a page object, and
    // "this body contains zero assertions" is the judgment `test-review` exists to
    // make. One case needs no judgment: a Mobilewright spec that imports nothing but
    // the runner has nowhere to hide an assertion, so a file with no `expect`, no
    // `waitFor` and no explicit failure passes as long as the taps land. A spec that
    // imports a project helper or merged fixtures stays with `test-review`.
    partial:
      'Mobilewright specs whose only imports are the runner and Node built-ins; the general "test body has no assertion" case stays with test-review.',
    scope: 'file',
    kinds: ['js'],
    fix: 'Assert the state the journey ends in, for example `await expect(screen.getByTestId("home")).toBeVisible()`. A test that only taps passes as long as the taps land.',
    matchFile(strippedSource, context) {
      const imports = moduleImports(strippedSource, context.code);
      const runner = imports.filter(({ specifier }) => specifier === '@mobilewright/test').flatMap(({ names }) => names);
      const testNames = runner.filter(({ imported }) => imported === 'test').map(({ local }) => local);
      if (testNames.length === 0) return false;
      const expectNames = imports.flatMap(({ names }) => names.filter(({ imported }) => imported === 'expect').map(({ local }) => local));
      // Every other module could hold the assertion: a helper, `node:assert`, or an import
      // whose path is computed.
      const cannotAssert = /^(?:mobilewright|@mobilewright\/[\w-]+|node:(?!assert|test)[\w/]+)$/;
      if (!imports.every(({ specifier }) => specifier !== null && cannotAssert.test(specifier))) return false;

      let body = strippedSource;
      for (const { start, end } of imports) body = body.slice(0, start) + blank(end - start) + body.slice(end);
      const anyOf = (names) => `(?<![\\w$.])(?:${names.map((name) => name.replaceAll('$', String.raw`\$`)).join('|')})(?![\\w$])`;
      // A file with only skipped tests is C1's subject, and `test.fail` expects a failure.
      const testCall = anyOf(testNames);
      if (!new RegExp(String.raw`${testCall}\s*(?:\.\s*only\s*)?\(`).test(body)) return false;
      if (new RegExp(String.raw`${testCall}\s*\.\s*fail\b`).test(body)) return false;
      // Any use of `expect` counts, whatever its shape: `expect.soft.poll<T>(...)` asserts too.
      return !new RegExp(String.raw`${anyOf(['expect', 'assert', 'throw', ...expectNames])}|\.\s*waitFor(?:Event)?\b`).test(body);
    },
  },
  {
    id: 'H1',
    title: 'Hard wait',
    severity: 'HIGH',
    gate: 'Absolute',
    action: 'block',
    scope: 'source',
    kinds: ['js', 'py', 'java', 'go'],
    fix: 'Wait on a web-first assertion, an explicit readiness signal, or `cy.wait("@alias")`. Mobilewright: `await expect(locator).toBeVisible({ timeout })` on the state you are waiting for.',
    matchSource(source, context) {
      const patterns = {
        js: [/\bwaitForTimeout\s*\(/g, /\bcy\.wait\s*\(\s*\d/g],
        py: [],
        // Kotlin's `delay()` stays out on purpose: under `runTest` it advances
        // virtual time and waits on nothing.
        java: [
          /\bThread\.sleep\s*\(/g,
          /\b(?:TimeUnit\.)?(?:NANOSECONDS|MICROSECONDS|MILLISECONDS|SECONDS|MINUTES|HOURS|DAYS)\.sleep\s*\(/g,
        ],
        // A bare `<-time.After(d)` statement blocks for d. Inside a select it is
        // `case <-time.After(d):`, a timeout guard, and the line does not start with
        // the receive.
        go: [/\btime\.Sleep\s*\(/g, /(?:^|[;{])[ \t]*<-[ \t]*time\.After\s*\(/gm],
      };
      return [
        ...patterns[context.kind].flatMap((pattern) =>
          [...source.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]),
        ),
        ...(context.kind === 'js' || context.kind === 'py' ? importedTimerSpans(source, context) : []),
        ...(context.kind === 'js' ? promiseTimerSpans(source, context) : []),
        ...(context.kind === 'js'
          ? sleepCalls(source).filter(([position]) => {
              const binding = resolveBinding(context.bindings, 'sleep', position);
              return !isJsTimer(binding) && !isMswDelay(binding);
            })
          : []),
      ].sort((a, b) => a[0] - b[0]);
    },
  },
  {
    id: 'H5',
    title: 'Oversize test file',
    severity: 'HIGH',
    gate: 'Absolute',
    action: 'block',
    scope: 'file',
    kinds: ['js', 'py', 'java', 'go'],
    fix: 'Split the file along its subjects. Past 1000 lines nobody reads the whole thing before adding to it.',
    matchFile(strippedSource, context) {
      const limit = context.config.maxFileLines || DEFAULT_CONFIG.maxFileLines;
      return context.lineCount > limit;
    },
    describe(context) {
      return `${context.lineCount} lines, limit ${context.config.maxFileLines || DEFAULT_CONFIG.maxFileLines}`;
    },
  },
  {
    id: 'H6',
    title: 'Pact worker parallelism',
    severity: 'HIGH',
    gate: 'Absolute',
    action: 'block',
    scope: 'file',
    kinds: ['pactconfig'],
    fix: 'Set `fileParallelism: false`. Parallel workers race on the shared pact JSON and the mock server port.',
    matchFile(strippedSource) {
      return !/fileParallelism\s*:\s*false/.test(strippedSource);
    },
  },
  {
    id: 'H8',
    title: 'Pact serialization defeated',
    severity: 'HIGH',
    gate: 'Absolute',
    action: 'block',
    scope: 'line',
    kinds: ['pactconfig'],
    fix: 'Remove the setting. Pact runs must stay serialized: no concurrent sequence, one worker, isolation on.',
    match(line, context) {
      if (/concurrent\s*:\s*true/.test(line)) return true;
      if (/isolate\s*:\s*false/.test(line)) return true;
      // Match keys in code, then read a numeric literal from the kept view.
      // This accepts Vitest's quoted counts without treating string examples as settings.
      for (const key of line.matchAll(/\b(?:maxConcurrency|maxWorkers|minWorkers)\s*:\s*/g)) {
        const value = context.code
          .slice(key.index + key[0].trimEnd().length)
          .match(/^\s*(?:(\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)|(['"])(\d+)\2)/);
        if (value && Number((value[1] ?? value[3]).replaceAll('_', '')) > 1) return true;
      }
      return false;
    },
  },
];

/**
 * Registry rows gated `Absolute` that this hook deliberately does not implement.
 * Each needs a judgment a pattern cannot make, so blocking on a pattern would
 * either miss the real cases or block correct code. `test-review` scores them.
 *
 * This map is not documentation. A dev-only check in this repository's own
 * test suite asserts that every Absolute row in the registry appears either in
 * RULES or here, so a new Absolute row fails the build until somebody decides
 * which side it belongs on.
 */
const DEFERRED = {
  C5: 'Deciding that no call reached the system under test between configuring a mock and asserting on it requires following data flow.',
  C6: 'Reachability of an assertion depends on control flow and on whether a callback is ever awaited.',
  H3: 'Distinguishing a conditional assertion from a legitimately guarded one requires knowing whether the guarded UI is genuinely optional.',
  H4: 'Whether module-level state is reset depends on what the hooks actually do, not on their presence.',
  H10: 'Deciding that no assertion in a test constrains a value requires reading every assertion in the test together, and the three exemptions turn on whether the value is predictable at all.',
  M3: 'Counting subjects rather than expect calls is a semantic judgment.',
  M4: 'Requires counting tests and recognizing grouping constructs across frameworks and custom wrappers.',
  M6: 'A promise-returning call is only a defect when it is not awaited AND its effect is asserted; both need type information.',
  M7: 'Nesting depth needs a parser, and the interesting cases are helper-generated blocks a regex miscounts.',
  L6: 'Whether a literal carries domain meaning is the whole question, and it is not in the token.',
};

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

/** The quoted string that starts at or after `from` in the kept view, or null when the next token is not one. */
function stringAt(code, from) {
  const match = /\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`$\n]*)`)/y;
  match.lastIndex = from;
  const found = match.exec(code);
  return found ? { value: found[1] ?? found[2] ?? found[3], end: match.lastIndex } : null;
}

/** `{ a, b as c, type D }`, `x`, `* as y` and `{ a: b }` as `{ imported, local }` pairs, type-only names left out. */
function importedNames(clause) {
  const names = [];
  const braces = /\{([^}]*)\}/.exec(clause);
  for (const part of (braces ? braces[1] : '').split(',')) {
    const name = /^\s*(?!type\s+[\w$])([\w$]+)(?:(?:\s+as\s+|\s*:\s*)([\w$]+))?\s*$/.exec(part);
    if (name) names.push({ imported: name[1], local: name[2] ?? name[1] });
  }
  const rest = braces ? clause.replace(braces[0], '') : clause;
  const star = /\*(?:\s*as\s+([\w$]+))?/.exec(rest);
  if (star) names.push({ imported: '*', local: star[1] ?? '*' });
  const byDefault = /^\s*([\w$]+)\s*(?:,|$)/.exec(rest);
  if (byDefault) names.push({ imported: 'default', local: byDefault[1] });
  return names;
}

/**
 * The modules a JavaScript or TypeScript file loads at run time, in source order, as
 * `{ keyword, specifier, names, start, end }`. `specifier` is null for an `import()` or
 * `require()` whose argument is not a plain string. `import type` is erased by the
 * compiler and left out.
 *
 * Keywords are found on the stripped view, so an import written inside a comment, a
 * string or a regex does not count. The specifier is read from the kept view at the
 * same offset.
 */
function moduleImports(stripped, code) {
  const imports = [];
  for (const match of stripped.matchAll(/(?<![\w$.])(import|export|require)(?![\w$])/g)) {
    const keyword = match[1];
    const after = match.index + keyword.length;
    const call = /\s*\(/y;
    call.lastIndex = after;
    if (keyword !== 'export' && call.test(stripped)) {
      const argument = stringAt(code, call.lastIndex);
      const windowStart = Math.max(0, match.index - 500);
      const target = /(?:const|let|var)\s+([\w$\s{},:]+?)\s*=\s*(?:await\s+)?$/.exec(stripped.slice(windowStart, match.index));
      imports.push({
        keyword,
        specifier: argument ? argument.value : null,
        names: target ? importedNames(target[1]) : [],
        start: target ? windowStart + target.index : match.index,
        end: argument ? argument.end : call.lastIndex,
      });
      continue;
    }
    if (keyword === 'require') continue;
    // A clause holds names, commas, stars and one braced list, which may quote a name.
    // Anything else, such as the `=` of `export const a = 1`, means this is a declaration.
    const clauseText = /(?:[\w$*\s,]|\{[^}]*\})*/y;
    clauseText.lastIndex = after;
    let [clause] = clauseText.exec(code);
    const source = stringAt(code, after + clause.length);
    if (!source) continue;
    if (clause.trim() !== '') {
      if (!/(?:^|[\s}*])from\s*$/.test(clause)) continue;
      clause = clause.replace(/from\s*$/, '');
      if (/^\s*type(?:\s+[\w$*{]|\s*\{)/.test(clause)) continue;
    } else if (keyword === 'export') continue;
    imports.push({ keyword, specifier: source.value, names: importedNames(clause), start: match.index, end: source.end });
  }
  return imports;
}

function activeRules(config) {
  const disabled = new Set(config.disabledRules || []);
  return RULES.filter((rule) => !disabled.has(rule.id));
}

function lineStartOffsets(source) {
  const starts = [0];
  for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1)) starts.push(index + 1);
  return starts;
}

/** Zero-based line holding `offset`, by binary search over line starts. */
function lineAt(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * Apply every open-gated rule to one file's content.
 *
 * `fragmentOnly` is true when the content is an Edit's new string rather than the
 * whole file. File-scope rules are skipped there: a fragment cannot answer "does
 * this file exceed 1000 lines" or "does this file assert anywhere", and answering
 * it from a fragment is how a hook produces confident nonsense.
 */
function scanContent(relativePath, source, config, options) {
  const settings = { ...DEFAULT_CONFIG, ...config };
  const fragmentOnly = Boolean(options && options.fragmentOnly);
  const kind = kindForPath(relativePath, settings);
  if (!kind) return [];
  if (matchesAnyGlob(relativePath, settings.excludeGlobs)) return [];

  const isPactConfig = kind === 'pactconfig';
  const gateOpen = isPactConfig ? matchesAnyGlob(relativePath, settings.pactConfigGlobs) : matchesAnyGlob(relativePath, settings.testGlobs);
  if (!gateOpen) return [];

  const stripped = stripNoise(source, kind, relativePath);
  const strippedLines = stripped.split('\n');
  const rawLines = source.split('\n');
  const lineCount = source.replace(/\n$/, '').split('\n').length;
  const lineStarts = lineStartOffsets(stripped);
  let views = null;
  let keptLines = null;
  let bindings = null;
  const findings = [];

  for (const rule of activeRules(settings)) {
    if (!rule.kinds.includes(kind)) continue;

    views ??= {
      code: stripComments(source, kind, 'keep', relativePath) ?? stripped,
      mask: stripComments(source, kind, 'mask', relativePath) ?? '',
    };

    if (rule.scope === 'file') {
      if (fragmentOnly) continue;
      const context = { kind, config: settings, lineCount, relativePath, code: views.code };
      if (rule.matchFile(stripped, context)) {
        findings.push({
          rule,
          line: 1,
          detail: rule.describe ? rule.describe(context) : '',
          text: '',
          occurrences: [''],
        });
      }
      continue;
    }

    keptLines ??= views.code.split('\n');
    // What a violation IS, independent of where it sits and of the comments and
    // layout around it: the code it spans, literals intact, whitespace outside
    // literals dropped. `introducedFindings` compares these.
    const identity = (start, end) => normalizeOperand(views.code.slice(start, end), views.mask.slice(start, end));

    if (rule.scope === 'source') {
      // Every match maps back to the line it starts on. Stripping preserves
      // newlines, so offsets into the stripped text are offsets into the source.
      // One finding per line, as the line rules report, carrying every match on it.
      const byLine = new Map();
      bindings ??= fileBindings(kind, stripped, views.code);
      for (const [start, end] of rule.matchSource(stripped, { kind, config: settings, ...views, relativePath, bindings })) {
        const index = lineAt(lineStarts, start);
        byLine.set(index, [...(byLine.get(index) || []), identity(start, end)]);
      }
      for (const index of [...byLine.keys()].sort((a, b) => a - b)) {
        findings.push({
          rule,
          line: index + 1,
          detail: '',
          text: (rawLines[index] || '').trim().slice(0, 120),
          occurrences: byLine.get(index),
        });
      }
      continue;
    }

    for (const [index, line] of strippedLines.entries()) {
      const context = {
        kind,
        config: settings,
        rawLines,
        lineIndex: index,
        relativePath,
        code: keptLines[index],
        source: stripped,
        keptSource: views.code,
        lineOffset: lineStarts[index],
      };
      if (rule.match(line, context)) {
        findings.push({
          rule,
          line: index + 1,
          detail: '',
          text: (rawLines[index] || '').trim().slice(0, 120),
          occurrences: [identity(lineStarts[index], lineStarts[index] + line.length)],
        });
      }
    }
  }

  return findings;
}

function scanFile(absolutePath, config, projectRoot) {
  try {
    const stat = fs.statSync(absolutePath);
    if (!stat.isFile()) return [];
    const source = fs.readFileSync(absolutePath, 'utf8');
    const relative = path.relative(projectRoot, absolutePath) || path.basename(absolutePath);
    return scanContent(relative, source, config, { fragmentOnly: false }).map((finding) => ({ ...finding, file: relative }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Payload handling
// ---------------------------------------------------------------------------

function readStdin() {
  // A hook is always fed its payload on a pipe. When stdin is a terminal there is
  // no payload coming, and reading fd 0 would hang the agent forever waiting for
  // one, so treat it as an empty payload and fail open.
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function loadConfig(projectRoot) {
  const configPath = path.join(projectRoot, '.tea', 'enforce-config.json');
  if (!fs.existsSync(configPath)) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (error) {
    process.stderr.write(`tea-enforce: ${configPath} is not valid JSON (${error.message}); enforcement is off for this call.\n`);
    return null;
  }
}

/** Every path a Write/Edit/MultiEdit/Bash payload names, best effort. */
function targetsFromPayload(payload, config, projectRoot) {
  const input = payload.tool_input || {};
  const named = [];

  if (typeof input.file_path === 'string') named.push(input.file_path);
  if (typeof input.notebook_path === 'string') named.push(input.notebook_path);
  if (Array.isArray(input.file_paths)) named.push(...input.file_paths.filter((value) => typeof value === 'string'));

  if (typeof input.command === 'string') {
    // A Bash write names its target somewhere in the command line far more often
    // than not: `cat > x.spec.ts`, `sed -i '' s/a/b/ x.spec.ts`, `tee x.spec.ts`,
    // `cp fixture.ts x.spec.ts`. Take every token that looks like a path into a
    // gated file. Existence is not checked here on purpose: `scanFile` stats the
    // path and returns nothing for a path that is not a readable file, so a second
    // check would only be a slower way to reach the same answer. A codegen script that writes files it never
    // names is NOT caught here; --stop is what covers that.
    for (const rawToken of input.command.split(/[\s;|&()<>"']+/)) {
      const token = rawToken.replaceAll(/^['"]|['"]$/g, '');
      if (!token || token.startsWith('-')) continue;
      if (!/\.[A-Za-z]+$/.test(token)) continue;
      named.push(token);
    }
  }

  const resolved = new Set();
  for (const candidate of named) {
    const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(projectRoot, candidate);
    const relative = path.relative(projectRoot, absolute);
    if (relative.startsWith('..')) continue;
    if (!matchesAnyGlob(relative, config.testGlobs) && !matchesAnyGlob(relative, config.pactConfigGlobs)) continue;
    resolved.add(absolute);
  }
  return [...resolved];
}

/** The content a PreToolUse payload is about to write, per tool. */
function fragmentsFromPayload(payload) {
  const input = payload.tool_input || {};
  const tool = payload.tool_name;

  if (tool === 'Write' && typeof input.content === 'string') {
    return [{ text: input.content, fragmentOnly: false }];
  }
  if (tool === 'Edit' && typeof input.new_string === 'string') {
    return [{ text: input.new_string, fragmentOnly: true }];
  }
  if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    return input.edits
      .filter((edit) => edit && typeof edit.new_string === 'string')
      .map((edit) => ({ text: edit.new_string, fragmentOnly: true }));
  }
  return [];
}

/**
 * One Edit step applied to `content` the way the Edit tool applies it, or null
 * when it cannot be (the tool would reject it too).
 *
 * Index splicing on purpose: `String.prototype.replace` reads `$&` and `$1` in the
 * replacement as patterns, and test code is full of template literals.
 */
function applyEdit(content, edit) {
  if (!edit || typeof edit.old_string !== 'string' || typeof edit.new_string !== 'string') return null;
  if (edit.old_string === '') return content === '' ? edit.new_string : null;
  if (edit.replace_all === true) {
    return content.includes(edit.old_string) ? content.split(edit.old_string).join(edit.new_string) : null;
  }
  const at = content.indexOf(edit.old_string);
  if (at === -1) return null;
  return content.slice(0, at) + edit.new_string + content.slice(at + edit.old_string.length);
}

/**
 * The file as it is now and as it will be once this Edit or MultiEdit lands, or
 * null when that cannot be built.
 *
 * An Edit's `new_string` scanned on its own is scanned out of context: a fragment
 * that sits inside an existing block comment or template literal looks like code,
 * and a rule that spans the fragment's boundary is invisible. Building the
 * proposed file gives `--pre` the same view `--post` will have, and lets the
 * file-scope rules run on edits too. A missing file is an empty one, which is how
 * the Edit tool creates a file from an empty `old_string`.
 */
function proposedEdit(payload, absolutePath) {
  const input = payload.tool_input || {};
  let edits = null;
  if (payload.tool_name === 'Edit') edits = [input];
  if (payload.tool_name === 'MultiEdit' && Array.isArray(input.edits)) edits = input.edits;
  if (!edits) return null;

  let before = '';
  try {
    before = fs.readFileSync(absolutePath, 'utf8');
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return null;
  }

  let after = before;
  for (const edit of edits) {
    after = applyEdit(after, edit);
    if (after === null) return null;
  }
  return { before, after };
}

/**
 * Findings in `after` that `before` does not already have.
 *
 * `--pre` judges the write in front of it. A violation already sitting in the
 * untouched part of the file is `--post`'s to report, and blocking an unrelated
 * edit on it would stop the agent fixing a file one edit at a time. Line numbers
 * move under an edit, so each occurrence is matched by rule and identity (the
 * code it spans, comments out, literals in), as a multiset: rewording a comment
 * beside a violation adds nothing, and a second copy of an existing violation on
 * the same line still adds one. The one trade this makes is an edit that removes
 * a violation and writes an identical one elsewhere, which `--post` reports.
 */
function introducedFindings(before, after) {
  const key = (finding, occurrence) => `${finding.rule.id}\u0000${occurrence}`;
  const existing = new Map();
  for (const finding of before) {
    for (const occurrence of finding.occurrences) existing.set(key(finding, occurrence), (existing.get(key(finding, occurrence)) || 0) + 1);
  }
  return after.filter((finding) => {
    let introduced = false;
    for (const occurrence of finding.occurrences) {
      const remaining = existing.get(key(finding, occurrence)) || 0;
      if (remaining === 0) introduced = true;
      else existing.set(key(finding, occurrence), remaining - 1);
    }
    return introduced;
  });
}

function scanRoots(globs) {
  const roots = new Set();
  for (const glob of globs || []) {
    for (const expanded of expandBraces(glob)) {
      const wildcard = expanded.search(/[*?{[]/);
      const prefix = wildcard === -1 ? path.dirname(expanded) : expanded.slice(0, wildcard);
      const directory = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : '';
      roots.add(directory || '.');
    }
  }
  // A root that contains another root makes the inner one redundant. `.` contains
  // everything, so when it is present it is the only root worth walking. Keeping
  // the others alongside it would walk `tests` a second time and report every
  // finding in it twice, since `'tests'.startsWith('./')` is false and a prefix
  // test alone never catches this case.
  const list = [...roots];
  if (list.includes('.')) return ['.'];
  return list.filter((root) => !list.some((other) => other !== root && root.startsWith(`${other}/`)));
}

function walkRecentFiles(projectRoot, config) {
  const cutoff = Date.now() - (config.stopScanWindowSeconds || DEFAULT_CONFIG.stopScanWindowSeconds) * 1000;
  const limit = config.maxScannedFiles || DEFAULT_CONFIG.maxScannedFiles;
  const found = [];
  let visited = 0;

  const walk = (directory) => {
    if (found.length >= limit || visited >= limit * 4) return;
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= limit) return;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      visited += 1;
      const relative = path.relative(projectRoot, absolute);
      if (!matchesAnyGlob(relative, config.testGlobs) && !matchesAnyGlob(relative, config.pactConfigGlobs)) continue;
      try {
        if (fs.statSync(absolute).mtimeMs < cutoff) continue;
      } catch {
        continue;
      }
      found.push(absolute);
    }
  };

  for (const root of scanRoots([...(config.testGlobs || []), ...(config.pactConfigGlobs || [])])) {
    walk(path.resolve(projectRoot, root));
  }
  return found;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/**
 * Whether this file still matches the hash the scaffold recorded.
 *
 * Warn-only, and only on `--stop`. A drifted copy is a governance problem, not a
 * defect in the write in front of it, so blocking on it would punish the wrong
 * action; and running it on `--pre` would hash the file on every edit for a signal
 * that changes at most once per install.
 */
function integrityWarning(config) {
  if (!config.hookSha256) return null;
  try {
    const actual = crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex');
    if (actual === config.hookSha256) return null;
    return (
      'tea-enforce: this hook no longer matches the copy the framework workflow installed.\n' +
      `  expected ${config.hookSha256}\n  actual   ${actual}\n` +
      '  A locally edited hook is not covered by the test that keeps its rules agreeing with\n' +
      `  ${REGISTRY_PATH}. Re-copy it from the workflow, or update hookSha256 in\n` +
      '  .tea/enforce-config.json and say in the commit what you changed and why.\n'
    );
  } catch {
    return null;
  }
}

function render(findings, heading) {
  const lines = [heading, ''];
  for (const finding of findings) {
    const location = finding.file ? `${finding.file}:${finding.line}` : `line ${finding.line}`;
    const detail = finding.detail ? ` (${finding.detail})` : '';
    lines.push(`${location}  [${finding.rule.id} ${finding.rule.severity}] ${finding.rule.title}${detail}`);
    if (finding.text) lines.push(`    ${finding.text}`);
    lines.push(`    Fix: ${finding.rule.fix}`, '');
  }
  lines.push(
    `Rules are rows in ${REGISTRY_PATH}. Severity is the registry's, not this hook's.`,
    'To exempt a rule for this project, add its id to `disabledRules` in .tea/enforce-config.json and say why in the commit.',
  );
  return `${lines.join('\n')}\n`;
}

function report(findings, blockHeading) {
  const blocking = findings.filter((finding) => finding.rule.action === 'block');
  const warnings = findings.filter((finding) => finding.rule.action !== 'block');

  if (warnings.length > 0) {
    process.stderr.write(render(warnings, 'TEA enforcement warnings (advisory, nothing was blocked):'));
  }
  if (blocking.length === 0) return 0;
  process.stderr.write(render(blocking, blockHeading));
  return 2;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function main(argv) {
  const mode = argv.find((argument) => ['--pre', '--post', '--stop'].includes(argument)) || '--pre';
  const projectRoot = process.env.CLAUDE_PROJECT_DIR || process.cwd();

  const config = loadConfig(projectRoot);
  if (!config) return 0;

  const raw = readStdin();
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      // Fail open. An unparseable payload is a hook problem, not a test-quality
      // problem, and a hook that blocks on its own bugs is worse than no hook.
      return 0;
    }
  }

  if (mode === '--stop') {
    if (payload.stop_hook_active === true) return 0;
    const drift = integrityWarning(config);
    if (drift) process.stderr.write(drift);
    const findings = walkRecentFiles(projectRoot, config).flatMap((absolute) => scanFile(absolute, config, projectRoot));
    return report(findings, 'TEA enforcement found violations in test files written during this turn:');
  }

  if (mode === '--post') {
    const findings = targetsFromPayload(payload, config, projectRoot).flatMap((absolute) => scanFile(absolute, config, projectRoot));
    return report(findings, 'TEA enforcement re-read the file after the write and found violations:');
  }

  const input = payload.tool_input || {};
  const filePath = typeof input.file_path === 'string' ? input.file_path : null;
  if (!filePath) return 0;
  const absolute = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
  const relative = path.relative(projectRoot, absolute);
  if (relative.startsWith('..')) return 0;

  const proposed = proposedEdit(payload, absolute);
  if (proposed) {
    const scan = (source) => scanContent(relative, source, config, { fragmentOnly: false });
    const findings = introducedFindings(scan(proposed.before), scan(proposed.after)).map((finding) => ({ ...finding, file: relative }));
    return report(findings, 'TEA enforcement blocked this write:');
  }

  // The proposed file could not be built (unreadable file, or an old_string the
  // Edit tool will reject anyway), so fall back to the fragments on their own.
  const findings = fragmentsFromPayload(payload).flatMap((fragment) =>
    scanContent(relative, fragment.text, config, { fragmentOnly: fragment.fragmentOnly }).map((finding) => ({
      ...finding,
      file: fragment.fragmentOnly ? `${relative} (in the edited fragment)` : relative,
    })),
  );

  return report(findings, 'TEA enforcement blocked this write:');
}

if (require.main === module) {
  let code = 0;
  try {
    code = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`tea-enforce: internal error, allowing the write (${error && error.message}).\n`);
    code = 0;
  }
  process.exit(code);
}

module.exports = {
  RULES,
  DEFERRED,
  DEFAULT_CONFIG,
  REGISTRY_PATH,
  expandBraces,
  globToRegExp,
  matchesAnyGlob,
  kindForPath,
  stripNoise,
  stripComments,
  commentIndex,
  integrityWarning,
  scanContent,
  scanFile,
  targetsFromPayload,
  fragmentsFromPayload,
  proposedEdit,
  introducedFindings,
  main,
};
