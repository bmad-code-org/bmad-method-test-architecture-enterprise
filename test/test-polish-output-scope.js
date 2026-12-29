/**
 * Deterministic guard for the Polish Output pass in ATDD, Automate, NFR and Test Review.
 *
 * The four passes once shared one generic block copied from Test Design. It asked the agent to keep
 * "risk scores" consistent in reports that carry no risk score, and it named nothing the pass must
 * leave alone. Each pass now:
 * - opens with "Edit wording only." and lists the content it keeps exact for its own report;
 * - names the consistency targets its report actually carries;
 * - in ATDD and Automate, where the pass runs after validation, reruns any validation check an edit touches.
 *
 * Test Design keeps its own wording: its outputs carry risk scores, and its Editorial Contract
 * already lists the protected content.
 *
 * Usage: node test/test-polish-output-scope.js
 */

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SKILLS = path.join(__dirname, '..', 'skills');
const read = (relative) => fs.readFileSync(path.join(SKILLS, relative), 'utf8');

/** The text of the numbered `Polish Output` section, up to the next `---` rule. */
function polish(relative) {
  const text = read(relative);
  const start = text.search(/\n## \d\. Polish Output\n/);
  assert.notEqual(start, -1, `${relative} has no Polish Output section`);
  const end = text.indexOf('\n---', start);
  return text.slice(start, end === -1 ? undefined : end);
}

const GENERIC = 'Ensure terminology, risk scores, and references are consistent throughout';
const RERUN = /Section 1 ran before this pass, so after an edit to content a section 1 check reads, rerun that check/;

const surfaces = {
  'bmad-tea-automate/red/steps-c/step-05-validate-and-complete.md': {
    keeps: [
      'the YAML frontmatter',
      'acceptance criterion IDs and text',
      'unusable-criterion IDs and reasons',
      'Given/When/Then scenarios',
      '`test.skip()` markers',
      '`@pytest.mark.skip` decorators',
      '`@Disabled` annotations',
      'pytest criterion docstrings',
      'JUnit display names',
    ],
    consistency: 'criterion IDs, test file paths, and `data-testid` names',
    rerun: true,
  },
  'bmad-tea-automate/steps-c/step-04-validate-and-summarize.md': {
    keeps: ['the YAML frontmatter', 'test priorities and levels', '`file:line: reason` deviation lines', 'the recorded execution status'],
    consistency: 'priorities, test levels, test file paths',
    rerun: true,
  },
  'bmad-tea-nfr/steps-c/step-05-generate-report.md': {
    keeps: [
      'the YAML frontmatter',
      '`Threshold Source`',
      '`Supports`',
      'the Evidence Gaps and Recorded-Only NFR Criteria entries',
      'the Gate YAML Snippet',
    ],
    consistency: 'domain statuses, thresholds, and evidence references',
    rerun: false,
  },
  'bmad-tea-test-review/steps-c/step-04-generate-report.md': {
    keeps: [
      'the YAML frontmatter',
      'file paths and line numbers',
      'scores and the recommendation value',
      "each finding's `**Severity**:`, `**Row**:` and `**Provenance**:` lines",
      '`**Context Basis**:`, `**Context Waivers Applied**:`, `**Execution Mode**:`, `**Total Violations**:` and `**Convention Baseline**:` lines',
    ],
    consistency: 'the quality score, finding locations',
    rerun: false,
  },
};

/** Every way one Polish Output section breaks its surface's scope, as readable problems. */
function problems(relative, surface, section) {
  const found = [];
  if (section.includes(GENERIC)) found.push(`${relative} still asks for risk scores its report does not carry`);
  const keep = section.indexOf('Edit wording only. Keep these exact:');
  if (keep === -1) found.push(`${relative} does not limit the pass to wording`);
  else if (keep > section.indexOf('\n1. ')) found.push(`${relative} lists its edits before the content they must keep`);
  for (const item of surface.keeps) if (!section.includes(item)) found.push(`${relative} does not keep ${item} exact`);
  if (!section.includes(surface.consistency)) found.push(`${relative} does not name its own consistency targets`);
  if (surface.rerun !== RERUN.test(section)) found.push(`${relative} ${surface.rerun ? 'omits' : 'adds'} the validation rerun`);
  return found;
}

for (const [relative, surface] of Object.entries(surfaces)) {
  const section = polish(relative);
  assert.deepEqual(problems(relative, surface, section), [], `${relative} breaks its Polish Output scope`);
  // Negative controls: the generic block, a dropped protected item and a dropped rerun are each caught.
  const generic = section.replace(`Ensure terminology, ${surface.consistency}`, `${GENERIC}; ${surface.consistency}`);
  assert.notEqual(generic, section, `${relative}: the generic-block mutation did not apply`);
  assert.ok(
    problems(relative, surface, generic).some((problem) => problem.includes('risk scores')),
    `${relative}: the generic block was not caught`,
  );
  const unprotected = section.replace(surface.keeps.at(-1), '');
  assert.ok(
    problems(relative, surface, unprotected).some((problem) => problem.includes('does not keep')),
    `${relative}: a dropped item was not caught`,
  );
  if (surface.rerun) {
    const unchecked = section.replace(RERUN, '');
    assert.ok(
      problems(relative, surface, unchecked).some((problem) => problem.includes('omits')),
      `${relative}: a dropped rerun was not caught`,
    );
  }
}

// The protected example: Test Design's outputs carry risk scores, so its pass keeps that wording.
assert.ok(
  polish('bmad-tea-test-design/steps-c/step-05-generate-output.md').includes(
    'Ensure terminology, risk scores, and references are consistent throughout',
  ),
);

console.log(`Polish Output names its own report's content in ${Object.keys(surfaces).length} workflows`);
