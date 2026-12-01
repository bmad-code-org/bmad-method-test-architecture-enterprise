'use strict';

const TOML = require('smol-toml');

/**
 * Rebuild a parsed TOML value with ordinary object prototypes.
 *
 * smol-toml 1.9 returns null-prototype tables. TEA compares parsed tables with
 * `isDeepStrictEqual` against objects it builds itself, and that comparison
 * checks prototypes. `Object.fromEntries` keeps a `__proto__` key as an own data
 * property, so a hostile key cannot reach any prototype.
 */
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plain(entry)]));
}

/** Parse TOML text into ordinary objects and arrays; dates stay smol-toml TomlDate values. */
function parseToml(source) {
  return plain(TOML.parse(source));
}

module.exports = { parseToml };
