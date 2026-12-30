/**
 * Hold the ATDD workflow to the generation rules proven by the live
 * baseline and the executable replay fixtures:
 *
 *   every leaf title maps to one supplied acceptance criterion;
 *   an unimplemented prerequisite cannot mask the criterion-defining failure;
 *   a state-transition criterion exercises its transition-bearing branch.
 *
 * The examples are part of the instruction surface. A correct prose rule next
 * to an example that violates it still teaches the violating shape, so every
 * literal test.skip() example is checked as well.
 *
 * Usage: node test/test-atdd-workflow-guidance.js
 * Exit codes: 0 every rule held, 1 a rule moved or an example violated it
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const MarkdownIt = require('markdown-it');

const PROJECT_ROOT = path.join(__dirname, '..');
const WORKFLOW_ROOT = path.join(PROJECT_ROOT, 'skills', 'bmad-tea-automate', 'red');
const FILES = {
  preflight: path.join(WORKFLOW_ROOT, 'steps-c', 'step-01-preflight-and-context.md'),
  dispatch: path.join(WORKFLOW_ROOT, 'steps-c', 'step-04-generate-tests.md'),
  expand: path.join(WORKFLOW_ROOT, '..', 'steps-c', 'step-03-generate-tests.md'),
  expandAggregate: path.join(WORKFLOW_ROOT, '..', 'steps-c', 'step-03c-aggregate.md'),
  strategy: path.join(WORKFLOW_ROOT, 'steps-c', 'step-03-test-strategy.md'),
  api: path.join(WORKFLOW_ROOT, 'steps-c', 'step-04a-subagent-api-failing.md'),
  e2e: path.join(WORKFLOW_ROOT, 'steps-c', 'step-04b-subagent-e2e-failing.md'),
  aggregate: path.join(WORKFLOW_ROOT, 'steps-c', 'step-04c-aggregate.md'),
  validate: path.join(WORKFLOW_ROOT, 'steps-c', 'step-05-validate-and-complete.md'),
  validateMode: path.join(WORKFLOW_ROOT, 'steps-v', 'step-01-validate.md'),
  checklist: path.join(WORKFLOW_ROOT, 'checklist.md'),
  template: path.join(WORKFLOW_ROOT, 'atdd-checklist-template.md'),
  docs: path.join(PROJECT_ROOT, 'docs', 'how-to', 'workflows', 'run-automate.md'),
};
const PRE_CHANGE_DIAGNOSTICS = path.join(PROJECT_ROOT, 'test', 'results', 'atdd-story-1.2', 'pre-change-diagnostics.json');

const colors = { reset: '\u001B[0m', red: '\u001B[31m', green: '\u001B[32m', dim: '\u001B[2m' };
let failures = 0;

function assert(condition, label, detail = '') {
  if (condition) {
    console.log(`  ${colors.green}✓${colors.reset} ${label}`);
    return;
  }
  failures += 1;
  console.log(`  ${colors.red}✗ ${label}${colors.reset}`);
  if (detail) console.log(`    ${colors.dim}${detail}${colors.reset}`);
}

const nextActivation = fs.readFileSync(FILES.template, 'utf8').split('## Next Steps')[1];
assert(
  nextActivation.includes('removing `.skip` and the adjacent comment with its temporary reason'),
  'generated Next Steps removes the scaffold marker and temporary reason',
);

const checklistHelp = fs.readFileSync(FILES.template, 'utf8').split('## Contact')[1];
assert(Boolean(checklistHelp), 'generated checklist includes contact guidance');
assert(
  !/tea_agent_username|bmm\/docs\/tea-README/.test(checklistHelp),
  'generated contact guidance has no stale path or undeclared contact token',
);
assert(
  checklistHelp.includes('(https://bmad-code-org.github.io/bmad-method-test-architecture-enterprise/how-to/workflows/run-automate/)'),
  'generated checklist links to the maintained Automate guide',
);

function read(name) {
  const body = fs.readFileSync(FILES[name], 'utf8');
  return name === 'docs' ? redModeSection(body) : body;
}

function redModeSection(body) {
  const tokens = new MarkdownIt().parse(body, {});
  const headings = tokens.flatMap((token, index) =>
    token.type === 'heading_open' && token.tag === 'h2' ? [{ map: token.map, title: tokens[index + 1].content.trim() }] : [],
  );
  const lines = body.split('\n');
  const red = headings.filter(({ title }) => title === 'Red Mode');
  if (red.length !== 1) {
    throw new Error(`Automate docs structure: expected exactly one H2 Red Mode heading; found ${red.length}`);
  }
  const start = red[0].map[1];
  const next = headings.find((token) => token.map[0] >= start);
  return lines.slice(start, next?.map[0] ?? lines.length).join('\n');
}

function literalSkipTitles(text) {
  return [...text.matchAll(/test\.skip\(\s*(['"`])([^'"`]+)\1/g)].map((match) => match[2]);
}

function assignCriterionIds(criteria) {
  const supplied = criteria.filter(({ id }) => id).map(({ id }) => id);
  if (new Set(supplied).size !== supplied.length) throw new Error('duplicate supplied criterion id');
  const used = new Set(supplied);
  let candidate = 1;
  return criteria.map((criterion) => {
    if (criterion.id) return { ...criterion, idSource: 'supplied' };
    while (used.has(`AC-${candidate}`)) candidate += 1;
    const id = `AC-${candidate}`;
    used.add(id);
    candidate += 1;
    return { ...criterion, id, idSource: 'generated' };
  });
}

function declaredTitleCriterion(title, declaredIds) {
  const ids = title.match(/\bAC-\d+\b/g) ?? [];
  return ids.length === 1 && declaredIds.has(ids[0]) ? ids[0] : null;
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function main() {
  console.log('ATDD workflow guidance for criterion-mapped, intended red failures\n');

  for (const [body, count] of [
    ['## Expand Mode\n', 0],
    ['## Red Mode\nfirst\n## Red Mode\nsecond\n', 2],
  ]) {
    let message = '';
    try {
      redModeSection(body);
    } catch (error) {
      message = error.message;
    }
    assert(
      message.includes(`expected exactly one H2 Red Mode heading; found ${count}`),
      `docs extraction rejects ${count} Red Mode headings clearly`,
    );
  }
  assert(
    redModeSection('## Red Mode\nred\n```markdown\n## Red Mode\n## Fake Section\n```\n## Next Section\ngreen').endsWith('```'),
    'docs extraction ignores fenced headings and stops at the next real H2',
  );

  const sources = Object.fromEntries(Object.keys(FILES).map((name) => [name, read(name)]));
  // Replay the shipped dispatch and read guards with only the files that the plan produces.
  const snippet = (source, prefix) =>
    new MarkdownIt()
      .parse(sources[source], {})
      .find((token) => token.type === 'fence' && token.info === 'javascript' && token.content.includes(prefix)).content;
  for (const apiOnly of [true, false]) {
    const reads = [];
    const context = vm.createContext({
      detected_stack: 'fullstack',
      apiOnly,
      runKey: 'mixed',
      timestamp: 'today',
      fs: {
        existsSync: (file) => !apiOnly || file.includes('-api-'),
        readFileSync: (file) => {
          reads.push(file);
          return '{}';
        },
      },
    });
    for (const code of [
      snippet('expand', 'const runE2E'),
      snippet('expand', 'const apiOutputExists'),
      ...['api', 'e2e', 'backend', 'mobile'].map((role) => snippet('expandAggregate', `const ${role}TestsPath`)),
    ])
      vm.runInContext(code, context, { timeout: 1000 });
    const roles = apiOnly ? ['api'] : ['api', 'e2e', 'backend'];
    assert(
      reads.length === roles.length && roles.every((role) => reads.some((file) => file.includes(`-${role}-`))),
      `fullstack reads only ${roles.join(', ')}`,
    );
  }
  for (const source of ['aggregate', 'expandAggregate']) {
    const tests = [
      { file: 'tests/test_user.py', suite_id: 'py' },
      { file: 'tests/test_signup.py', suite_id: 'py' },
      { file: 'api/user.spec.ts', suite_id: 'web' },
    ];
    const inputs = {
      suiteContexts: new Map([
        ['py', {}],
        ['web', {}],
        ['device', {}],
      ]),
      apiTestsOutput: {
        tests,
        test_count: tests.length,
        knowledge_fragments_used: [],
        fixture_needs: tests.map(({ file }) => ({ file, name: 'userDataFactory' })),
      },
      e2eTestsOutput: { tests: [], test_count: 0, fixture_needs: [], knowledge_fragments_used: [] },
      backendTestsOutput: null,
      mobileTestsOutput: {
        testsGenerated: [
          { file: 'support/fixtures.ts', suite_id: 'device', level: 'support' },
          { file: 'tests/pay.spec.ts', suite_id: 'device', level: 'device-flow', priority_coverage: { P0: 1 } },
        ],
        coverageSummary: {
          deviceFlows: 1,
          unitTests: 0,
          componentTests: 0,
          fixtureNeeds: [{ file: 'tests/pay.spec.ts', name: 'userDataFactory' }],
        },
      },
    };
    const code = snippet(source, 'const suiteByFile');
    const context = vm.createContext({ ...inputs, subagentContext: {}, detected_stack: 'mobile' });
    const groups = vm.runInContext(code + '\nfixturesBySuite', context, { timeout: 1000 });
    const suites = source === 'aggregate' ? ['py', 'web'] : ['py', 'web', 'device'];
    assert(
      groups.size === suites.length && suites.every((id) => groups.get(id)?.size === 1 && groups.get(id).has('userDataFactory')),
      `${source} deduplicates a repeated fixture only within its own suite`,
    );
    if (source === 'expandAggregate') {
      const summary = vm.runInContext(snippet(source, 'const mobileFiles') + '\nsummary', context, { timeout: 1000 });
      assert(
        summary.fixtures_created === 3 &&
          summary.total_tests === 4 &&
          summary.mobile_test_files === 1 &&
          summary.priority_coverage.P0 === 1,
        'mobile aggregation excludes shared support files from coverage',
      );
    }
    inputs.e2eTestsOutput.fixture_needs.push({ file: tests[0].file, name: 'userDataFactory' });
    let rejected = false;
    try {
      vm.runInNewContext(code, inputs, { timeout: 1000 });
    } catch (error) {
      rejected = error.message.includes('Invalid fixture request');
    }
    assert(rejected, `${source} rejects a fixture assigned to another worker's file`);
  }
  for (const role of ['api', 'e2e']) {
    const registry = [{ id: 'AC-1' }, { id: 'AC-2' }];
    const result = vm.runInNewContext(
      snippet(role, 'const emptyResult') + '\nemptyResult',
      { story_acceptance_criteria: registry },
      { timeout: 1000 },
    );
    assert(
      result.success &&
        result.test_count === 0 &&
        result.criterion_registry === registry &&
        [result.tests, result.fixture_needs, result.knowledge_fragments_used].every((list) => Array.isArray(list) && list.length === 0),
      `${role} with no assignments still supplies the full registry and empty aggregation inputs`,
    );
  }
  const required = [
    ['dispatch', 'assigned IDs are disjoint and their union equals the testable IDs'],
    ['dispatch', 'On a mobile stack, take `deferred_criteria` out of the testable IDs first; no other stack may defer.'],
    ['api', 'assigned_criteria'],
    ['e2e', 'assigned_criteria'],
    ['aggregate', 'python -m pytest'],
    ['aggregate', './gradlew test --tests'],
    ['aggregate', './mvnw -Dtest='],
    ['aggregate', 'only when native verification cannot run'],
    ['preflight', 'Preserve every supplied criterion id'],
    ['template', 'This checklist changes no ticket, plan or story status.'],
    ['preflight', 'before any system-level file. Only when neither exists, look for the system-level'],
    ['preflight', 'never derive an epic number from a bare entry id'],
    ['template', "**v7 ticket:** the builder records the work in the story's plan, and you or your orchestrator mark the ticket done."],
    ['template', 'she runs `tickets.py mark` on a repo store, or the tracker transition on a Jira, Linear or GitHub store.'],
    ['template', '**v6 story:** update the story file and `sprint-status.yaml` as your sprint process does.'],
    ['template', "**No BMad method module:** hand this checklist and the tests to your team's own process."],
    ['preflight', 'assign the lowest unused `AC-<positive integer>` id'],
    ['preflight', '{ id, idSource: supplied | generated, text }'],
    ['strategy', 'Record the exact declared acceptance criterion id on every scenario'],
    ['strategy', 'Identify the one smallest criterion-defining assertion that must fail first'],
    ['strategy', 'Assert the exact newly promised status, scalar, or property'],
    ['strategy', 'Plan exactly one primary red-phase scaffold for every testable criterion'],
    ['strategy', 'choose the transition-bearing branch as the primary red-phase scenario'],
    ['api', 'Every leaf `test.skip()` title MUST include exactly one declared acceptance criterion id'],
    ['api', '"criterion_registry"'],
    ['api', 'The criterion-defining assertion MUST be the first assertion that can fail'],
    ['api', 'MUST isolate the exact newly promised status, scalar, or property'],
    ['api', 'Treat an unimplemented setup response as opaque before the criterion assertion'],
    ['api', 'Generate exactly one red-phase leaf scaffold for every declared acceptance criterion'],
    ['api', 'choose the transition-bearing branch for the primary scaffold'],
    ['e2e', 'Every leaf `test.skip()` title MUST include exactly one declared acceptance criterion id'],
    ['e2e', '"criterion_registry"'],
    ['e2e', 'The criterion-defining assertion MUST be the first potentially failing operation'],
    ['e2e', 'Generate exactly one red-phase leaf scaffold for every declared acceptance criterion'],
    ['e2e', 'choose the transition-bearing branch for the primary scaffold'],
    ['aggregate', 'Require exactly one token'],
    ['aggregate', 'require that token to be a member of the registry'],
    ['aggregate', 'Require exactly one red-phase leaf for every testable criterion'],
    ['aggregate', 'directly isolates the exact newly promised status, scalar, or property'],
    ['validate', 'Every executable leaf title carries exactly one testable criterion ID from the persisted registry'],
    ['validate', 'The criterion-defining assertion is the first assertion that can fail'],
    ['validate', 'API setup responses from unimplemented endpoints remain opaque'],
    ['validate', 'Each testable criterion has exactly one red-phase leaf scaffold'],
    ['validateMode', 'generated ids follow the lowest-unused `AC-<n>` rule'],
    ['validateMode', 'Require exactly one token and require it to exist in the registry'],
    ['validateMode', 'first potentially failing operation'],
    ['validateMode', 'first assertion directly isolates the exact newly promised status, scalar, or property'],
    ['validateMode', 'Require exactly one red-phase leaf per testable criterion'],
    ['checklist', 'Every executable leaf title carries exactly one testable `AC-<n>` ID'],
    ['checklist', 'Criterion-defining assertion is the first assertion that can fail'],
    ['checklist', 'API setup responses from unimplemented endpoints remain opaque'],
    ['checklist', 'Each testable criterion has exactly one red-phase leaf scaffold'],
    ['checklist', 'E2E criterion-defining assertion is the first potentially failing operation'],
    ['checklist', 'State-transition criteria exercise the transition-bearing branch first'],
    ['template', 'ID source'],
    ['docs', 'assigns each the lowest unused `AC-<n>` id'],
    ['docs', 'first potentially failing assertion boundary'],
    ['docs', 'isolates the exact newly promised status, scalar, or property'],
    ['docs', 'exactly one red-phase leaf scaffold per testable criterion'],
  ];

  for (const [source, phrase] of required) {
    assert(sources[source].includes(phrase), `${source} keeps ${JSON.stringify(phrase)}`);
  }

  for (const source of ['api', 'e2e']) {
    const titles = literalSkipTitles(sources[source]);
    assert(titles.length > 0, `${source} carries literal test.skip() examples`);
    const declaredIds = new Set(['AC-1', 'AC-2']);
    for (const title of titles) {
      assert(
        declaredTitleCriterion(title, declaredIds) !== null,
        `${source} example maps its leaf title to exactly one declared criterion`,
        JSON.stringify(title),
      );
    }
  }

  const hook = require('../skills/bmad-tea-framework/resources/hooks/tea-enforce.cjs');
  const markdown = new MarkdownIt();
  for (const source of ['api', 'e2e', 'docs']) {
    const examples = markdown
      .parse(sources[source], {})
      .filter((token) => token.type === 'fence' && /^(?:typescript|javascript|ts|js)$/.test(token.info));
    let leaves = 0;
    for (const example of examples) {
      const skipped = literalSkipTitles(example.content).length;
      if (skipped === 0) continue;
      leaves += skipped;
      assert(
        !hook.scanContent('tests/generated.spec.ts', example.content, {}).some((finding) => finding.rule.id === 'C1'),
        `${source} copied red examples document every skip`,
      );
      const reasons = example.content.match(/^[ \t]*\/\/ Red scaffold: awaiting implementation\./gm) ?? [];
      assert(reasons.length === skipped, `${source} explains each skipped leaf with its temporary red-phase reason`);
    }
    assert(leaves > 0, `${source} includes copied red scaffolds for hook verification`);
  }
  assert(
    hook
      .scanContent('tests/generated.spec.ts', "test.skip('unexplained', () => {});", {})
      .some((finding) => finding.rule.id === 'C1' && finding.rule.action === 'warn'),
    'unexplained skipped tests still warn',
  );
  for (const source of ['api', 'e2e', 'aggregate', 'validate', 'checklist', 'template']) {
    assert(
      sources[source].includes('adjacent comment') && sources[source].includes('temporary reason'),
      `${source} carries the generated skip reason and activation contract`,
    );
  }

  const unnamed = [
    { id: 'AC-2', text: 'supplied two' },
    { text: 'first unnamed' },
    { id: 'AC-7', text: 'supplied seven' },
    { text: 'second unnamed' },
  ];
  const assigned = assignCriterionIds(unnamed);
  assert(
    assigned.map(({ id }) => id).join(',') === 'AC-2,AC-1,AC-7,AC-3',
    'unnamed criteria receive stable collision-free ids while supplied ids stay unchanged',
    JSON.stringify(assigned),
  );
  assert(JSON.stringify(assignCriterionIds(unnamed)) === JSON.stringify(assigned), 'criterion id assignment is deterministic');
  assert(declaredTitleCriterion('[P0] AC-1 valid', new Set(['AC-1'])) === 'AC-1', 'title guard accepts one declared id');
  assert(declaredTitleCriterion('[P0] no id', new Set(['AC-1'])) === null, 'title guard rejects zero ids');
  assert(declaredTitleCriterion('[P0] AC-1 AC-2 two ids', new Set(['AC-1', 'AC-2'])) === null, 'title guard rejects multiple ids');
  assert(declaredTitleCriterion('[P0] AC-9 undeclared', new Set(['AC-1'])) === null, 'title guard rejects an undeclared id');

  const e2eTitles = literalSkipTitles(sources.e2e);
  const e2eFailureBoundaries = sources.e2e.match(/await expect\(\s*\(async \(\) => \{/g) ?? [];
  assert(
    e2eFailureBoundaries.length === e2eTitles.length,
    'every E2E example starts its journey inside one criterion-owned assertion boundary',
    `${e2eFailureBoundaries.length} boundaries for ${e2eTitles.length} examples`,
  );
  assert(!sources.e2e.includes('.toPass(') && !sources.docs.includes('.toPass('), 'E2E examples do not retry stateful browser journeys');
  const documentedRuns = [...sources.docs.matchAll(/```text\nRunning (\d+) tests([\s\S]*?)\n```/g)];
  assert(documentedRuns.length === 2, 'docs carry skipped and passing run transcripts');
  for (const [, declaredCount, run] of documentedRuns) {
    const ids = run.match(/\bAC-\d+\b/g) ?? [];
    assert(
      Number(declaredCount) === ids.length && new Set(ids).size === ids.length,
      'each documented run keeps one leaf per criterion',
      `${declaredCount} declared tests with ids ${ids.join(',')}`,
    );
  }

  const diagnostics = JSON.parse(fs.readFileSync(PRE_CHANGE_DIAGNOSTICS, 'utf8'));
  const baseline = diagnostics.provenance.protectedBaseline;
  assert(
    sha256(path.join(PROJECT_ROOT, baseline.path)) === baseline.sha256,
    'pre-change diagnostics bind to the protected baseline digest',
  );
  const archiveRoot = path.join(path.dirname(PRE_CHANGE_DIAGNOSTICS), 'protected-inputs');
  const archiveProvenance = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'provenance.json'), 'utf8'));
  assert(
    /^[0-9a-f]{40}$/.test(archiveProvenance.sourceRepositoryCommit) &&
      JSON.stringify(archiveProvenance.protectedInputs) === JSON.stringify(diagnostics.provenance.protectedInputs),
    'archived scoring inputs record a full source revision and the original protected paths and digests',
  );
  for (const { path: inputPath, sha256: digest } of diagnostics.provenance.protectedInputs) {
    const archived = fs.readFileSync(path.join(archiveRoot, path.basename(inputPath)));
    assert(
      createHash('sha256').update(archived).digest('hex') === digest,
      `${inputPath} archive binds to its original protected scoring digest`,
    );
    const tampered = Buffer.concat([archived, Buffer.from('\n')]);
    assert(createHash('sha256').update(tampered).digest('hex') !== digest, `${inputPath} archive digest rejects a changed protected input`);
  }
  assert(
    diagnostics.provenance.diagnosticWitnesses.every(
      ({ path: witnessPath, sha256: digest }) => sha256(path.join(PROJECT_ROOT, witnessPath)) === digest,
    ),
    'pre-change diagnostics bind every deterministic witness by digest',
  );
  assert(
    diagnostics.diagnostics.filter(({ repetition }) => Number.isInteger(repetition)).length === 2,
    'pre-change diagnostics cover both repetitions',
  );
  const taxonomy = new Set(diagnostics.rootCauseTaxonomy);
  const contributions = [
    ...diagnostics.aggregate.failingContributions,
    ...diagnostics.diagnostics.flatMap(({ failingContributions }) => failingContributions),
  ];
  assert(
    contributions.every(({ rootCause }) => taxonomy.has(rootCause)),
    'every failing ATDD contribution uses the five-category taxonomy',
  );
  assert(
    diagnostics.aggregate.failingContributions
      .map(({ metric }) => metric)
      .sort()
      .join(',') === 'criteriaCoverage,nonAssertionExit,redForIntendedReasonRate,unmapped,unstableCases',
    'pre-change diagnostics preserve every protected-baseline threshold miss',
  );
  assert(
    diagnostics.diagnostics
      .flatMap(({ failingContributions }) => failingContributions.map(({ metric }) => metric))
      .sort()
      .join(',') === 'criteriaCoverage,nonAssertionExit,redForIntendedReasonRate,redForIntendedReasonRate,unmapped,unstableCases',
    'repetition diagnostics account for every failing contribution and stability miss',
  );

  console.log('');
  if (failures > 0) {
    console.log(`${colors.red}${failures} ATDD guidance check(s) failed.${colors.reset}\n`);
    process.exit(1);
  }
  console.log(`${colors.green}ATDD generation guidance keeps every intended-failure invariant.${colors.reset}\n`);
}

main();
