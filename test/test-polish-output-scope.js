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
      'acceptance criterion IDs and text',
      'unusable-criterion IDs and reasons',
      'Given/When/Then scenarios',
      '`test.skip()` markers',
    ],
    consistency: 'criterion IDs, test file paths, and `data-testid` names',
    rerun: true,
  },
  'bmad-tea-automate/steps-c/step-04-validate-and-summarize.md': {
    keeps: ['test priorities and levels', '`file:line: reason` deviation lines', 'the recorded execution status'],
    consistency: 'priorities, test levels, test file paths',
    rerun: true,
  },
  'bmad-tea-nfr/steps-c/step-05-generate-report.md': {
    keeps: ['`Threshold Source`', '`Supports`', 'the Evidence Gaps and Recorded-Only NFR Criteria entries', 'the Gate YAML Snippet'],
    consistency: 'domain statuses, thresholds, and evidence references',
    rerun: false,
  },
  'bmad-tea-test-review/steps-c/step-04-generate-report.md': {
    keeps: ['file paths and line numbers', 'scores and the recommendation value', 'the `**Execution Mode**:` line'],
    consistency: 'the quality score, finding locations',
    rerun: false,
  },
};

for (const [relative, surface] of Object.entries(surfaces)) {
  const section = polish(relative);
  assert.ok(!section.includes(GENERIC), `${relative} still asks for risk scores its report does not carry`);
  const keep = section.indexOf('Edit wording only. Keep these exact:');
  assert.notEqual(keep, -1, `${relative} does not limit the pass to wording`);
  assert.ok(keep < section.indexOf('\n1. '), `${relative} lists its edits before the content they must keep`);
  for (const item of surface.keeps) assert.ok(section.includes(item), `${relative} does not keep ${item} exact`);
  assert.ok(section.includes(surface.consistency), `${relative} does not name its own consistency targets`);
  if (surface.rerun) assert.match(section, RERUN, `${relative} polishes after validation without rerunning the checks`);
  else assert.doesNotMatch(section, RERUN, `${relative} validates after this pass and needs no rerun`);
}

// The protected example: Test Design's outputs carry risk scores, so its pass keeps that wording.
assert.ok(
  polish('bmad-tea-test-design/steps-c/step-05-generate-output.md').includes(
    'Ensure terminology, risk scores, and references are consistent throughout',
  ),
);

console.log(`Polish Output names its own report's content in ${Object.keys(surfaces).length} workflows`);
