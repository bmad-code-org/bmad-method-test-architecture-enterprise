/**
 * Structured output for `tea-skill-runner` (`cli/skill-runner.js`): the JSON Schema a reply must meet, and the reading of a reply
 * against it.
 *
 * An Evaluate registry entry for the skill runner may declare `outputSchema`. The runtime hands it to the runner in the
 * `TEA_SKILL_RUNNER_OUTPUT_SCHEMA` variable (`registry.js`), and a direct caller passes `--output-schema <file>`. The runner then
 * asks the agent for structured output in the vendor's own way (`agent-adapters.js` `structuredOutputArgv`: claude
 * `--json-schema`, codex `--output-schema`; a custom command finds the schema's file in `TEA_OUTPUT_SCHEMA_FILE`), reads the reply
 * as one JSON value, and validates it here. A reply that does not parse or does not meet the schema is an unparsable reply: the
 * runner asks the agent once more within its own deadline, and a second unparsable reply ends the call with the parser exit (6),
 * which a registry entry declares as infrastructure. It is never read as the target's behavior: no oracle sees it.
 */

'use strict';

/** The variable the evaluation runtime hands the runner the schema in, as JSON text. */
const TEA_SKILL_RUNNER_OUTPUT_SCHEMA = 'TEA_SKILL_RUNNER_OUTPUT_SCHEMA';
const OUTPUT_SCHEMA_VARIABLE = TEA_SKILL_RUNNER_OUTPUT_SCHEMA;
/** The variable a custom agent command finds the schema's file in. */
const TEA_OUTPUT_SCHEMA_FILE = 'TEA_OUTPUT_SCHEMA_FILE';
const OUTPUT_SCHEMA_FILE_VARIABLE = TEA_OUTPUT_SCHEMA_FILE;
/** The words the runner's last stderr line starts with when neither reply could be used; the runtime reads them as the unparsable state. */
const UNPARSABLE = 'unparsable reply';
/** How many times one call asks the agent: the reply and one retry. */
const ATTEMPTS = 2;
/** The least time worth a retry: below it the second reply could not finish inside the caller's deadline. */
const MINIMUM_RETRY_MS = 5000;

/**
 * The schema keywords the runner validates. The runner runs inside a confined target's sandbox, where every file it loads must be
 * granted, so it carries this small validator of its own instead of loading a schema library; `check` holds an `outputSchema` to
 * these keywords, so what the runner enforces is exactly what the schema says.
 */
const KEYWORDS = new Set([
  '$schema',
  '$id',
  '$comment',
  'title',
  'description',
  'examples',
  'default',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minProperties',
  'maxProperties',
]);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
/** The keywords whose value is one subschema, a list of them or a map of them. */
const SUBSCHEMA = new Set(['items', 'not', 'additionalProperties']);
const SUBSCHEMA_LISTS = new Set(['anyOf', 'oneOf', 'allOf']);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every problem with a schema's own shape: a keyword the runner does not validate, a malformed value, a pattern that is no regular expression. */
function schemaProblems(schema, where = '(root)', found = []) {
  if (typeof schema === 'boolean') return found;
  if (!isObject(schema)) {
    found.push(`${where} is not a schema object`);
    return found;
  }
  for (const [keyword, value] of Object.entries(schema)) {
    const at = `${where}/${keyword}`;
    if (!KEYWORDS.has(keyword)) found.push(`${at}: the runner does not validate the keyword ${JSON.stringify(keyword)}`);
    else if (keyword === 'type') {
      const types = Array.isArray(value) ? value : [value];
      if (types.length === 0 || !types.every((type) => TYPES.has(type))) found.push(`${at} names no JSON type`);
    } else if (keyword === 'enum' && !Array.isArray(value)) found.push(`${at} is not an array`);
    else if (keyword === 'required' && !(Array.isArray(value) && value.every((name) => typeof name === 'string')))
      found.push(`${at} is not a list of names`);
    else if (keyword === 'properties') {
      if (isObject(value)) for (const [name, child] of Object.entries(value)) schemaProblems(child, `${at}/${name}`, found);
      else found.push(`${at} is not an object`);
    } else if (SUBSCHEMA.has(keyword)) schemaProblems(value, at, found);
    else if (SUBSCHEMA_LISTS.has(keyword)) {
      if (Array.isArray(value) && value.length > 0)
        for (const [index, child] of value.entries()) schemaProblems(child, `${at}/${index}`, found);
      else found.push(`${at} is not a non-empty list of schemas`);
    } else if (keyword === 'pattern') {
      try {
        new RegExp(value, 'u');
      } catch (error) {
        found.push(`${at} is no regular expression: ${error.message}`);
      }
    } else if (
      ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties'].includes(keyword) &&
      !Number.isInteger(value)
    )
      found.push(`${at} is not an integer`);
    else if (['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].includes(keyword) && typeof value !== 'number')
      found.push(`${at} is not a number`);
    else if (keyword === 'uniqueItems' && typeof value !== 'boolean') found.push(`${at} is not a boolean`);
  }
  return found;
}

/** JSON equality for `enum`, `const` and `uniqueItems`. */
function equal(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((entry, index) => equal(entry, right[index]));
  if (isObject(left) && isObject(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]));
  }
  return false;
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** The first problems of a value against a schema of the supported keywords, each with its instance path. */
function validate(schema, value, where = '', found = []) {
  if (schema === true) return found;
  if (schema === false) {
    found.push(`${where || '(root)'} is not allowed`);
    return found;
  }
  const at = where || '(root)';
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    if (!types.some((type) => type === actual || (type === 'number' && actual === 'integer'))) {
      found.push(`${at} must be ${types.join(' or ')}`);
      return found;
    }
  }
  if (schema.const !== undefined && !equal(schema.const, value)) found.push(`${at} must be equal to constant`);
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => equal(entry, value)))
    found.push(`${at} must be equal to one of the allowed values`);
  if (typeof value === 'string') {
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value))
      found.push(`${at} must match pattern "${schema.pattern}"`);
    const length = [...value].length;
    if (Number.isInteger(schema.minLength) && length < schema.minLength)
      found.push(`${at} must NOT have fewer than ${schema.minLength} characters`);
    if (Number.isInteger(schema.maxLength) && length > schema.maxLength)
      found.push(`${at} must NOT have more than ${schema.maxLength} characters`);
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) found.push(`${at} must be >= ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) found.push(`${at} must be <= ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum)
      found.push(`${at} must be > ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum)
      found.push(`${at} must be < ${schema.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems)
      found.push(`${at} must NOT have fewer than ${schema.minItems} items`);
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems)
      found.push(`${at} must NOT have more than ${schema.maxItems} items`);
    if (schema.uniqueItems === true && value.some((entry, index) => value.findIndex((other) => equal(entry, other)) !== index))
      found.push(`${at} must NOT have duplicate items`);
    if (schema.items !== undefined) for (const [index, entry] of value.entries()) validate(schema.items, entry, `${where}/${index}`, found);
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    for (const name of Array.isArray(schema.required) ? schema.required : []) {
      if (!Object.hasOwn(value, name)) found.push(`${at} must have required property '${name}'`);
    }
    if (Number.isInteger(schema.minProperties) && keys.length < schema.minProperties)
      found.push(`${at} must NOT have fewer than ${schema.minProperties} properties`);
    if (Number.isInteger(schema.maxProperties) && keys.length > schema.maxProperties)
      found.push(`${at} must NOT have more than ${schema.maxProperties} properties`);
    const properties = isObject(schema.properties) ? schema.properties : {};
    for (const key of keys) {
      if (Object.hasOwn(properties, key)) validate(properties[key], value[key], `${where}/${key}`, found);
      else if (schema.additionalProperties === false) found.push(`${at} must NOT have additional properties ('${key}')`);
      else if (isObject(schema.additionalProperties)) validate(schema.additionalProperties, value[key], `${where}/${key}`, found);
    }
  }
  if (Array.isArray(schema.allOf)) for (const child of schema.allOf) validate(child, value, where, found);
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((child) => validate(child, value, where).length === 0))
    found.push(`${at} must match a schema in anyOf`);
  if (Array.isArray(schema.oneOf) && schema.oneOf.filter((child) => validate(child, value, where).length === 0).length !== 1)
    found.push(`${at} must match exactly one schema in oneOf`);
  if (schema.not !== undefined && validate(schema.not, value, where).length === 0) found.push(`${at} must NOT be valid`);
  return found;
}

/**
 * Why a declared output schema cannot be used, or null: it must be a JSON object, compile as a draft 2020-12 schema, and use only
 * the keywords the runner validates (`KEYWORDS`).
 *
 * @param {unknown} schema
 * @returns {string|null}
 */
function outputSchemaProblem(schema) {
  if (!isObject(schema)) return 'is not a JSON object';
  const problems = schemaProblems(schema);
  if (problems.length > 0) return `cannot be enforced by the runner: ${problems.slice(0, 3).join('; ')}`;
  // `check` runs outside any sandbox, so it may also hold the schema to the draft itself.
  try {
    const AjvModule = require('ajv/dist/2020');
    const Ajv = AjvModule.default ?? AjvModule;
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.compile(schema);
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') return null;
    return `does not compile as a JSON Schema: ${error.message}`;
  }
  return null;
}

/**
 * A validator over one schema: `check(value)` answers null when the value meets it, otherwise the first problems.
 *
 * @param {object} schema
 */
function replyValidator(schema) {
  return {
    check(value) {
      const problems = validate(schema, value);
      return problems.length === 0 ? null : problems.slice(0, 3).join('; ');
    },
  };
}

/**
 * The JSON value a reply holds: the whole text, or the one fenced block it is, parsed. `{ ok: false, reason }` for text that is
 * no JSON value.
 *
 * @param {string} text
 * @returns {{ ok: true, value: unknown } | { ok: false, reason: string }}
 */
function parseReply(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length === 0) return { ok: false, reason: 'the reply is empty' };
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  try {
    return { ok: true, value: JSON.parse(fenced?.[1] ?? trimmed) };
  } catch (error) {
    return { ok: false, reason: `the reply is not JSON (${error.message})` };
  }
}

/**
 * One reply read against the schema: the value to print, or the reason it is unparsable.
 *
 * @param {{ check: (value: unknown) => string|null }} validator
 * @param {{ structured: unknown, text: string }} reply the vendor's own structured value when it returned one, and the reply text
 * @returns {{ ok: true, value: unknown } | { ok: false, reason: string }}
 */
function readReply(validator, { structured, text }) {
  const parsed = structured === undefined ? parseReply(text) : { ok: true, value: structured };
  if (!parsed.ok) return parsed;
  const problem = validator.check(parsed.value);
  if (problem !== null) return { ok: false, reason: `the reply does not meet the output schema: ${problem}` };
  return { ok: true, value: parsed.value };
}

module.exports = {
  KEYWORDS,
  ATTEMPTS,
  MINIMUM_RETRY_MS,
  OUTPUT_SCHEMA_FILE_VARIABLE,
  OUTPUT_SCHEMA_VARIABLE,
  UNPARSABLE,
  outputSchemaProblem,
  parseReply,
  readReply,
  replyValidator,
  validate,
};
