/**
 * The corpus lint `tea-evaluate check` runs offline, with no target call, over `contract.json`'s interaction plan, its oracles
 * and the committed development probes. It finds the corpus shapes that cost live calls without measuring the target:
 *
 *   - `answer-leak`: a case's own text names an answer its oracle expects. An expected action identifier (`read_bound_owner`)
 *     found verbatim, or as its words (`read bound owner`, each word lightly stemmed), or an expected natural-language literal of
 *     two or more words found in the case text, lets a target echo the request instead of applying the rule, so a mutated arm can
 *     still answer correctly and a seeded defect never manifests. A case is located by the last segment of the oracle's pointer
 *     that the step's text holds (`/interactions/<step>/stdout/actions/<case>`); its text runs from that key to the next case
 *     key of the step, or is the step's whole text when the pointer names no case. A block of lines made mostly of vocabulary
 *     identifiers (the list of action names a prompt gives) is masked first, so a vocabulary list is no leak. The argument of
 *     a parameterized action (`record_denial:<text>`) is the case's own fact echoed back and is never a leak.
 *   - `corpus-fanout`: one step's response is scored against more exact-match cases than `maxCasesPerCall` (default 3), or
 *     against the oracles of more behaviors than `maxBehaviorsPerCall` (default 1). One call then answers many cases, so one
 *     slip (a malformed reply, a drift on one case) fails every probe that reads it, and every stop restarts the partition.
 *   - `probe-fanout`: one probe's oracles compare more exact-match cases than `maxCasesPerCall`, so each of its trials must get
 *     all of them right.
 *   - `open-vocabulary`: an oracle compares an action sequence the skill runner returns while its registry entry declares no
 *     `outputSchema`, so an action outside the vocabulary (an invented name) reads as a behavior failure instead of a reply the
 *     schema refuses.
 *   - `vocabulary-mismatch`: an expected action is outside every `enum` and `const` of the entry's `outputSchema` and matches
 *     none of its `pattern`s, so the clean target can never give it.
 *
 * Every result is a warning: `check`'s exit is unchanged. `evaluation.json` `corpusLint.allow` records the ones an adopter has
 * reviewed, each with a reason; `tea-evaluate run` makes no call while one stands unallowed. The lint never opens the
 * held-out plan and never reads a held-out probe, so no warning quotes held-out material.
 */

'use strict';

const DEFAULT_MAX_CASES = 3;
const DEFAULT_MAX_BEHAVIORS = 1;

/** The comparisons whose literal is an exact answer, and the ones whose literal an expected text must hold. */
const EXACT_OPS = new Set(['equality', 'deep-equality', 'set-membership']);
const TEXT_OPS = new Set(['containment']);

/** The channels whose value is a response; an exit code or the call's own inputs are no answer the request could leak. */
const NON_ANSWER_CHANNELS = new Set(['exit-code', 'call-inputs']);

/** The binding channels that carry the request's text: a prompt, its arguments and a body. Options, environment and headers configure. */
const TEXT_CHANNELS = ['stdin', 'argument', 'arguments', 'body', 'query'];

const TOKEN = /[A-Za-z0-9_][A-Za-z0-9_-]*/g;
/** An action identifier: a head that is a code-like name, optionally followed by `:` and the action's argument. */
const ACTION = /^([A-Za-z][A-Za-z0-9]*(?:[_.-][A-Za-z0-9]+)*)(?::([\s\S]*))?$/;

const RULES = Object.freeze(['answer-leak', 'corpus-fanout', 'probe-fanout', 'open-vocabulary', 'vocabulary-mismatch']);
/**
 * The rules whose warning stops `tea-evaluate run` before any call: an action identifier the request names (a phrase answer-leak
 * only warns), and an action vocabulary the reply is not held to. A fanout warning is design advice (one behavior per call) and
 * only warns.
 */
const BLOCKING_RULES = new Set(['open-vocabulary', 'vocabulary-mismatch']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A JSON Pointer's reference tokens, unescaped. */
function pointerSegments(pointer) {
  return pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/**
 * Every comparison of a pointer with a literal in an oracle's check, with whether an odd number of `not`s encloses it. A
 * `for-all` or `for-any` predicate's `@/` pointers resolve against its collection's pointer.
 */
function comparisonsOf(expression, { negated = false, base = null } = {}, found = []) {
  if (!isPlainObject(expression)) return found;
  const operands = Array.isArray(expression.operands) ? expression.operands : [];
  if (expression.op === 'not') {
    for (const operand of operands) comparisonsOf(operand, { negated: !negated, base }, found);
    return found;
  }
  if (expression.op === 'for-all' || expression.op === 'for-any') {
    const collection = typeof expression.collection?.pointer === 'string' ? resolve(expression.collection.pointer, base) : null;
    comparisonsOf(expression.predicate, { negated, base: collection }, found);
    return found;
  }
  if (expression.op === 'all' || expression.op === 'any') {
    for (const operand of operands) comparisonsOf(operand, { negated, base }, found);
    return found;
  }
  if ((EXACT_OPS.has(expression.op) || TEXT_OPS.has(expression.op)) && operands.length === 2) {
    const pointerOperand = operands.find((operand) => typeof operand?.pointer === 'string');
    const literalOperand = operands.find((operand) => isPlainObject(operand) && Object.hasOwn(operand, 'literal'));
    if (pointerOperand !== undefined && literalOperand !== undefined) {
      const pointer = resolve(pointerOperand.pointer, base);
      if (pointer !== null) found.push({ op: expression.op, pointer, literal: literalOperand.literal, negated });
    }
  }
  return found;
}

/** A pointer read against an enclosing collection: `@/x` under `/a/b` is `/a/b/x`; null when no collection encloses it. */
function resolve(pointer, base) {
  if (pointer === '@/' || pointer === '@') return base;
  if (pointer.startsWith('@/')) return base === null ? null : `${base}/${pointer.slice(2)}`;
  return pointer;
}

/** The string answers a literal carries: itself, or every string of an array (a sequence, or a set's members). */
function stringsOf(literal) {
  if (typeof literal === 'string') return [literal];
  if (Array.isArray(literal)) return literal.flatMap((member) => stringsOf(member));
  return [];
}

/** Whether a literal is an action sequence or set: an array whose every member is an action identifier. */
function isActionLiteral(literal) {
  const strings = stringsOf(literal);
  return Array.isArray(literal) && strings.length > 0 && strings.every((value) => actionOf(value) !== null);
}

/** `{ head, argument }` for an action identifier (`record_denial:<text>`), or null for anything else (a phrase, a sentence). */
function actionOf(value) {
  const match = ACTION.exec(value);
  if (match === null) return null;
  const [, head, argument] = match;
  // `verdict: accepted` is a phrase with a colon, not an action with an argument: an argument starts right after the colon.
  if (argument !== undefined && /^\s/.test(argument)) return null;
  // A bare word with no separator and no argument is a plain word, not a code-like name.
  if (argument === undefined && !/[_.-]/.test(head) && !/[a-z][A-Z]/.test(head)) return null;
  return { head, argument: argument ?? null };
}

/** The words of an identifier: snake, kebab, dotted and camel case split. */
function wordsOf(identifier) {
  return identifier
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(stem)
    .filter((word) => !STOPWORDS.has(word));
}

/** A light stem, so `records`, `recorded` and `recording` meet `record`; `completion` stays apart from `completed`. */
function stem(word) {
  const lower = word.toLowerCase();
  if (lower.endsWith('ies') && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith('ing') && lower.length > 5) return lower.slice(0, -3);
  if (lower.endsWith('ed') && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith('es') && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 3) return lower.slice(0, -1);
  return lower;
}

/** Words a sentence puts between an identifier's words (`read the bound owner`), dropped from both sides of a phrase match. */
const STOPWORDS = new Set(['a', 'an', 'the', 'it', 'its', 'this', 'that', 'these', 'those', 'to', 'of', 'for', 'then', 'now']);

/** Text as its stemmed words, stopwords dropped, space separated and padded, so a phrase match is a whole-word match. */
function normalized(text) {
  return ` ${text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(stem)
    .filter((word) => !STOPWORDS.has(word))
    .join(' ')} `;
}

/** Whether `text` holds `token` as a whole token (not inside a longer identifier). */
function holdsToken(text, token) {
  const escaped = token.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
}

/** Every string a binding's literals carry, in the order they appear. */
function bindingStrings(binding, found = []) {
  if (Array.isArray(binding)) {
    for (const entry of binding) bindingStrings(entry, found);
    return found;
  }
  if (!isPlainObject(binding)) {
    if (typeof binding === 'string') found.push(binding);
    return found;
  }
  if (Object.hasOwn(binding, 'literal')) {
    collectStrings(binding.literal, found);
    return found;
  }
  for (const value of Object.values(binding)) bindingStrings(value, found);
  return found;
}

function collectStrings(value, found) {
  if (typeof value === 'string') found.push(value);
  else if (Array.isArray(value)) for (const entry of value) collectStrings(entry, found);
  else if (isPlainObject(value)) for (const entry of Object.values(value)) collectStrings(entry, found);
}

/** The request text of one plan step: the literal strings of its text channels, joined by line breaks. */
function stepText(step) {
  const binding = isPlainObject(step?.inputBinding) ? step.inputBinding : {};
  return TEXT_CHANNELS.flatMap((channel) => bindingStrings(binding[channel] ?? null)).join('\n');
}

/** Whether a token reads as a code-like name (`arm_watcher`, `launchCodex`): a vocabulary entry, or a name with a separator. */
function codeLike(token, vocabulary) {
  return vocabulary.has(token) || (/[_]/.test(token) && actionOf(token) !== null) || (/[a-z][A-Z]/.test(token) && actionOf(token) !== null);
}

/**
 * The text with its vocabulary blocks blanked: a run of lines each made mostly (30% or more of its tokens) of code-like names,
 * holding three or more distinct names, is the list of names a prompt offers, not a case. Offsets are kept.
 */
function maskVocabulary(text, vocabulary) {
  const lines = text.split('\n');
  const identifiersOf = (line) => (line.match(TOKEN) ?? []).filter((token) => codeLike(token, vocabulary));
  const isVocabularyLine = (line) => {
    const tokens = line.match(TOKEN) ?? [];
    const identifiers = identifiersOf(line);
    return identifiers.length > 0 && identifiers.length / tokens.length >= 0.3;
  };
  const masked = [...lines];
  let start = 0;
  while (start < lines.length) {
    if (!isVocabularyLine(lines[start])) {
      start += 1;
      continue;
    }
    let end = start;
    while (end + 1 < lines.length && isVocabularyLine(lines[end + 1])) end += 1;
    const distinct = new Set(lines.slice(start, end + 1).flatMap(identifiersOf));
    if (distinct.size >= 3) for (let at = start; at <= end; at += 1) masked[at] = ' '.repeat(lines[at].length);
    start = end + 1;
  }
  return masked.join('\n');
}

/** Where a token first stands whole in `text`, or -1. */
function tokenIndex(text, token) {
  const escaped = token.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const match = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).exec(text);
  return match === null ? -1 : match.index;
}

/**
 * Whether a pointer segment can name a case in a step's text: the text quotes it as a value (`"quota"`, as a case list in JSON
 * does), or it
 * is an identifier with a separator or a digit (`read-only`, `case-2`) standing whole in the text.
 */
function namesCase(segment, text) {
  if (segment.length === 0 || /^\d+$/.test(segment)) return false;
  const escaped = segment.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  // Quoted as a value (`"id": "quota"`), not as a key (`"id":`), which names a field of a format the request describes.
  if (new RegExp(`["'\`]${escaped}["'\`](?!\\s*:)`).test(text)) return true;
  return /[_\d-]/.test(segment) && tokenIndex(text, segment) !== -1;
}

/**
 * Each comparison's case key: the segment below the channel, at a depth where the step's comparisons name two or more distinct
 * segments the text holds as case identifiers (`actions/<case>` over many cases), the deepest such depth first; null when the
 * comparison names no case. A field name every comparison shares at its depth (`exits/id`) is no case, however the text quotes it.
 */
function assignCaseKeys(comparisons, text) {
  const values = new Map();
  for (const comparison of comparisons) {
    for (const [depth, segment] of comparison.below.entries()) {
      if (!namesCase(segment, text)) continue;
      if (!values.has(depth)) values.set(depth, new Set());
      values.get(depth).add(segment);
    }
  }
  const caseDepths = [...values]
    .filter(([, seen]) => seen.size >= 2)
    .map(([depth]) => depth)
    .sort((a, b) => b - a);
  for (const comparison of comparisons) {
    const depth = caseDepths.find((candidate) => candidate < comparison.below.length && namesCase(comparison.below[candidate], text));
    comparison.caseKey = depth === undefined ? null : comparison.below[depth];
  }
}

/** One case's text: from its key to the next key of another case of the step, or the whole text for no key. */
function caseSegment(text, key, keys) {
  if (key === null) return text;
  const start = tokenIndex(text, key);
  if (start === -1) return text;
  const from = start + key.length;
  let end = text.length;
  for (const other of keys) {
    if (other === key) continue;
    // The next place the other key stands whole, past any spot where it is only part of a longer word.
    const at = tokenIndex(text.slice(from), other);
    if (at !== -1 && from + at < end) end = from + at;
  }
  return text.slice(from, end);
}

/** The operation a plan step calls, from the contract's permitted interfaces. */
function operationOf(contract, step) {
  for (const iface of Array.isArray(contract?.permittedInterfaces) ? contract.permittedInterfaces : []) {
    if (iface?.logicalId !== step?.interfaceId) continue;
    const found = (Array.isArray(iface.operations) ? iface.operations : []).find(
      (operation) => operation?.operationId === step.operationId,
    );
    if (found !== undefined) return found;
  }
  return;
}

/** Every string an `enum` or `const` of a schema allows, and every `pattern` it declares. */
function schemaVocabulary(schema, found) {
  found ??= { values: new Set(), patterns: [] };
  if (Array.isArray(schema)) {
    for (const entry of schema) schemaVocabulary(entry, found);
    return found;
  }
  if (!isPlainObject(schema)) return found;
  if (Array.isArray(schema.enum)) for (const value of schema.enum) if (typeof value === 'string') found.values.add(value);
  if (typeof schema.const === 'string') found.values.add(schema.const);
  if (typeof schema.pattern === 'string') found.patterns.push(schema.pattern);
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'enum' || key === 'const') continue;
    if (value !== null && typeof value === 'object') schemaVocabulary(value, found);
  }
  return found;
}

function matchesPattern(pattern, value) {
  try {
    return new RegExp(pattern, 'u').test(value);
  } catch {
    return false;
  }
}

/** Whether a registry entry launches the skill runner (its executable, or its target's bin or script name). */
function isSkillRunner(entry) {
  const name = typeof entry?.target === 'string' ? entry.target.split('/').at(-1) : '';
  return entry?.executable === 'tea-skill-runner' || name === 'tea-skill-runner' || name === 'skill-runner.js';
}

/** The behaviors that name each oracle. */
function behaviorsByOracle(contract) {
  const map = new Map();
  for (const behavior of Array.isArray(contract?.behaviors) ? contract.behaviors : []) {
    for (const oracleId of Array.isArray(behavior?.oracles) ? behavior.oracles : []) {
      if (!map.has(oracleId)) map.set(oracleId, new Set());
      map.get(oracleId).add(behavior.id);
    }
  }
  return map;
}

/** The oracles a probe's behaviors name: its own behavior and every defect's. */
function probeOracles(contract, probe) {
  const behaviorIds = new Set([
    probe?.behaviorId,
    ...(Array.isArray(probe?.defects) ? probe.defects.map((defect) => defect?.behaviorId) : []),
  ]);
  return new Set(
    (Array.isArray(contract?.behaviors) ? contract.behaviors : [])
      .filter((behavior) => behaviorIds.has(behavior?.id))
      .flatMap((behavior) => (Array.isArray(behavior?.oracles) ? behavior.oracles : [])),
  );
}

/**
 * The cases a set of comparisons answers: their case keys, or the whole response as one case when none names a case. A
 * comparison with no key beside keyed ones checks the response's shape (a plan count, a duplicate flag), not a case.
 */
function casesOf(keys) {
  const named = new Set(keys.filter((key) => key !== null));
  if (named.size > 0) return named;
  return new Set(keys.length > 0 ? ['(whole response)'] : []);
}

function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The corpus lint over one evaluation.
 *
 * @param {object} options
 * @param {object} options.evaluation the parsed evaluation.json
 * @param {object} options.contract the parsed contract.json (never a held-out view)
 * @param {Array<{ file: string, probe: object }>} [options.probes] the committed probes; held-out ones are left out here
 * @returns {{ warnings: Array<object>, allowed: Array<object> }} each `{ file, rule, message, step, case, probe }`
 */
function lintCorpus({ evaluation, contract, probes = [] }) {
  const settings = isPlainObject(evaluation?.corpusLint) ? evaluation.corpusLint : {};
  const maxCases = Number.isInteger(settings.maxCasesPerCall) ? settings.maxCasesPerCall : DEFAULT_MAX_CASES;
  const maxBehaviors = Number.isInteger(settings.maxBehaviorsPerCall) ? settings.maxBehaviorsPerCall : DEFAULT_MAX_BEHAVIORS;
  const plan = Array.isArray(contract?.interactionPlan) ? contract.interactionPlan : [];
  const oracles = Array.isArray(contract?.oracles) ? contract.oracles : [];
  const registry = Array.isArray(evaluation?.registry) ? evaluation.registry : [];
  const heldOut = new Set(Array.isArray(evaluation?.heldOutProbes) ? evaluation.heldOutProbes : []);
  const behaviorsOf = behaviorsByOracle(contract);
  const results = [];
  const add = (entry) => results.push(entry);

  // Every comparison, by the step it reads.
  const steps = new Map(plan.filter((step) => typeof step?.stepId === 'string').map((step) => [step.stepId, step]));
  const byStep = new Map();
  for (const oracle of oracles) {
    if (typeof oracle?.id !== 'string') continue;
    for (const comparison of comparisonsOf(oracle.check)) {
      const segments = pointerSegments(comparison.pointer);
      if (segments[0] !== 'interactions' || !steps.has(segments[1]) || NON_ANSWER_CHANNELS.has(segments[2])) continue;
      const stepId = segments[1];
      if (!byStep.has(stepId)) byStep.set(stepId, []);
      byStep.get(stepId).push({ ...comparison, oracleId: oracle.id, below: segments.slice(3) });
    }
  }

  // The vocabulary: every expected or forbidden action head, and every value an output schema enumerates.
  const vocabulary = new Set();
  for (const comparisons of byStep.values()) {
    for (const { literal } of comparisons) {
      for (const value of stringsOf(literal)) {
        const action = actionOf(value);
        if (action !== null) vocabulary.add(action.head);
      }
    }
  }
  for (const entry of registry) {
    if (isPlainObject(entry?.outputSchema)) for (const value of schemaVocabulary(entry.outputSchema).values) vocabulary.add(value);
  }

  const caseCounts = new Map();
  for (const [stepId, comparisons] of byStep) {
    const step = steps.get(stepId);
    const text = stepText(step);
    const masked = maskVocabulary(text, vocabulary);
    assignCaseKeys(comparisons, text);
    const keys = new Set(comparisons.map((comparison) => comparison.caseKey).filter((key) => key !== null));

    // answer-leak: each expected answer, looked for in its own case's text.
    const reported = new Set();
    for (const comparison of comparisons) {
      if (comparison.negated) continue;
      const segment = caseSegment(masked, comparison.caseKey, keys);
      const words = normalized(segment);
      for (const value of stringsOf(comparison.literal)) {
        const action = actionOf(value);
        let shown = null;
        if (action !== null) {
          const phrase = wordsOf(action.head);
          const quoted = new RegExp(`[\`'"]${action.head.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}[\`'"]`);
          if (holdsToken(segment, action.head)) shown = `"${action.head}"`;
          else if (phrase.length >= 2 && words.includes(` ${phrase.join(' ')} `))
            shown = `"${action.head}" as the words "${phrase.join(' ')}"`;
          else if (phrase.length === 1 && quoted.test(segment)) shown = `"${action.head}" quoted`;
        } else if (/\s/.test(value.trim())) {
          const phrase = normalized(value).trim();
          if (phrase.split(' ').length >= 2 && words.includes(` ${phrase} `)) shown = `${JSON.stringify(value)}`;
        }
        if (shown === null) continue;
        const key = `${comparison.caseKey}\u0000${shown}`;
        if (reported.has(key)) continue;
        reported.add(key);
        const where = comparison.caseKey === null ? `step ${stepId}` : `step ${stepId}, case ${comparison.caseKey}`;
        add({
          file: 'contract.json',
          rule: 'answer-leak',
          step: stepId,
          case: comparison.caseKey ?? undefined,
          // An action identifier in the request is what a target echoes; a phrase can be an input the answer quotes back.
          blocking: action !== null,
          message: `${where}: the request text names ${shown}, an answer oracle ${comparison.oracleId} expects for it, so a target can echo the request instead of applying the rule and a mutated arm can still pass; state the facts and leave the answer out, or record it in evaluation.json corpusLint.allow with a reason`,
        });
      }
    }

    // corpus-fanout: how many exact-match cases and behaviors one call of this step answers.
    const exact = comparisons.filter((comparison) => !comparison.negated && EXACT_OPS.has(comparison.op));
    const cases = casesOf(exact.map((comparison) => comparison.caseKey));
    caseCounts.set(stepId, cases.size);
    const behaviors = new Set(comparisons.flatMap((comparison) => [...(behaviorsOf.get(comparison.oracleId) ?? [])]));
    if (cases.size > maxCases || (cases.size > 0 && behaviors.size > maxBehaviors)) {
      add({
        file: 'contract.json',
        rule: 'corpus-fanout',
        step: stepId,
        message: `step ${stepId}: one call is scored against ${plural(cases.size, 'exact-match case')} for ${plural(behaviors.size, 'behavior')} (the lint allows ${maxCases} and ${maxBehaviors}), so one slip in any of them fails every probe that reads this call and stops the run; give each behavior its own step with at most ${maxCases} cases (one behavior per call), or record it in evaluation.json corpusLint.allow with a reason`,
      });
    }

    // open-vocabulary and vocabulary-mismatch: an action sequence the skill runner returns, against its declared schema.
    const actionComparisons = exact.filter(
      (comparison) =>
        isActionLiteral(comparison.literal) ||
        (comparison.op === 'set-membership' && stringsOf(comparison.literal).every((value) => actionOf(value) !== null)),
    );
    if (actionComparisons.length === 0) continue;
    // The entry the step launches: its interface's, and of those the one whose executable its operation invokes.
    const executable = operationOf(contract, step)?.invocation?.executable;
    const entry = registry.find(
      (candidate) =>
        candidate?.interfaceId === step.interfaceId &&
        (candidate.kind ?? 'cli') === 'cli' &&
        (typeof executable !== 'string' || candidate.executable === undefined || candidate.executable === executable),
    );
    if (entry === undefined) continue;
    const oracleIds = [...new Set(actionComparisons.map((comparison) => comparison.oracleId))];
    if (!isPlainObject(entry.outputSchema)) {
      if (!isSkillRunner(entry)) continue;
      add({
        file: 'evaluation.json',
        rule: 'open-vocabulary',
        step: stepId,
        message: `step ${stepId}: ${oracleIds.join(', ')} compare action sequences, and the registry entry for interface ${step.interfaceId} declares no outputSchema, so an action outside the vocabulary (an invented name) reads as a behavior failure; declare outputSchema with the action names as an enum, so tea-skill-runner refuses such a reply as unparsable, or record it in evaluation.json corpusLint.allow with a reason`,
      });
      continue;
    }
    const declared = schemaVocabulary(entry.outputSchema);
    if (declared.values.size === 0 && declared.patterns.length === 0) {
      // A schema with no enum, const or pattern constrains no action string, so the vocabulary is still open.
      add({
        file: 'evaluation.json',
        rule: 'open-vocabulary',
        step: stepId,
        message: `step ${stepId}: ${oracleIds.join(', ')} compare action sequences, and the outputSchema of interface ${step.interfaceId} declares no enum, const or pattern for them, so an action outside the vocabulary (an invented name) still reads as a behavior failure; constrain the action strings with an enum or a pattern, or record it in evaluation.json corpusLint.allow with a reason`,
      });
      continue;
    }
    const missing = new Set();
    for (const comparison of actionComparisons) {
      for (const value of stringsOf(comparison.literal)) {
        const action = actionOf(value);
        // A parameterized action is allowed only whole: an enum naming its head alone does not admit `head:argument`.
        if (action === null || declared.values.has(value)) continue;
        if (declared.patterns.some((pattern) => matchesPattern(pattern, value))) continue;
        missing.add(value);
      }
    }
    if (missing.size > 0) {
      add({
        file: 'evaluation.json',
        rule: 'vocabulary-mismatch',
        step: stepId,
        message: `step ${stepId}: ${[...missing].map((value) => JSON.stringify(value)).join(', ')} ${missing.size === 1 ? 'is' : 'are'} expected by ${oracleIds.join(', ')} and outside every enum and const of the outputSchema of interface ${step.interfaceId}, and match${missing.size === 1 ? 'es' : ''} none of its patterns, so the clean target can never give ${missing.size === 1 ? 'it' : 'them'}; add ${missing.size === 1 ? 'it' : 'them'} to the schema or correct the oracle`,
      });
    }
  }

  // probe-fanout: how many exact-match cases one trial of a development probe must get right.
  for (const { file, probe } of probes) {
    if (!isPlainObject(probe) || typeof probe.probeId !== 'string' || heldOut.has(probe.probeId)) continue;
    const own = probeOracles(contract, probe);
    let count = 0;
    for (const comparisons of byStep.values()) {
      const read = comparisons.filter((comparison) => !comparison.negated && EXACT_OPS.has(comparison.op) && own.has(comparison.oracleId));
      count += casesOf(read.map((comparison) => comparison.caseKey)).size;
    }
    const cases = { size: count };
    if (cases.size > maxCases) {
      add({
        file,
        rule: 'probe-fanout',
        probe: probe.probeId,
        message: `${probe.probeId}: each trial is scored against ${plural(cases.size, 'exact-match case')} (the lint allows ${maxCases}), so any one drift fails the whole trial; split the behavior's cases across probes or steps, or record it in evaluation.json corpusLint.allow with a reason`,
      });
    }
  }

  const allow = Array.isArray(settings.allow) ? settings.allow.filter(isPlainObject) : [];
  const allows = (warning) =>
    allow.some(
      (entry) =>
        entry.rule === warning.rule &&
        (entry.step === undefined || entry.step === warning.step) &&
        (entry.case === undefined || entry.case === warning.case) &&
        (entry.probe === undefined || entry.probe === warning.probe),
    );
  for (const warning of results) warning.blocking ??= BLOCKING_RULES.has(warning.rule);
  return { warnings: results.filter((warning) => !allows(warning)), allowed: results.filter((warning) => allows(warning)) };
}

module.exports = {
  BLOCKING_RULES,
  DEFAULT_MAX_BEHAVIORS,
  DEFAULT_MAX_CASES,
  RULES,
  actionOf,
  comparisonsOf,
  lintCorpus,
  maskVocabulary,
  normalized,
  schemaVocabulary,
  stepText,
  wordsOf,
};
