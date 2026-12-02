/**
 * Guards the Evaluate skill's stage list: `SKILL.md` names twelve stages, in
 * order, each pointing at an existing `references/<stage>.md` guide. Stories
 * 1.12 to 1.26 and 2.4 extend this file as those guides gain real content and
 * craft; Story 2.4 fills the ci guide.
 */

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const AjvModule = require('ajv/dist/2020');
const YAML = require('yaml');
const { ENGINE_CLI_ENV, engineCliPath, engineSchemaPath, loadEngine } = require('../cli/lib/evaluate/engine');
const { calibrationProblems } = require('../cli/lib/evaluate/calibration');
const { declarationProblems } = require('../cli/lib/evaluate/frameworks');
const { addFormats } = require('../cli/lib/evaluate/formats');
const { contractView, mappingViewProblems, partitionPlanProblems } = require('../cli/lib/evaluate/partition');
const { egressRegistryProblems } = require('../cli/lib/evaluate/registry');

const Ajv = AjvModule.default ?? AjvModule;
const { planEntryShapeProblems } = require('./lib/evaluate-plan-shape');

const SKILL_ROOT = path.join(__dirname, '..', 'skills', 'bmad-tea-evaluate');
const SKILL_MD_PATH = path.join(SKILL_ROOT, 'SKILL.md');
const CAPTURED_SKILL_PATH = path.join(__dirname, 'fixtures', 'evaluate-ci-repos', 'captured-evaluate-skill.md');
const REFERENCE = (name) => path.join(SKILL_ROOT, 'references', `${name}.md`);
const ASSET = (name) => path.join(SKILL_ROOT, 'assets', name);
/** The runner's registry `target` in the guide and the starter: a path inside `launch.root`, since a bare name resolves outside the workspace and `score` exits 3. */
const RUNNER_TARGET_IN_ROOT = 'evals/node_modules/.bin/tea-skill-runner';

const EXPECTED_STAGES = [
  'inspection',
  'intake',
  'corpus',
  'contract',
  'oracles',
  'adapters',
  'evaluator',
  'mutation',
  'harness',
  'run',
  'gaps',
  'ci',
];

function requireHeading(content, heading, file, failures) {
  if (!content.split('\n').includes(heading)) failures.push(`${file} lacks exact heading ${heading}`);
}

function requireText(content, marker, file, failures) {
  if (!content.includes(marker)) failures.push(`${file} lacks ${JSON.stringify(marker)}`);
}

/** Holds a sentence whole: the guide keeps one sentence per line, so an appended clause or an inserted one breaks the line. */
function requireLine(content, line, file, failures) {
  if (!content.split('\n').includes(line)) failures.push(`${file} lacks the whole line ${JSON.stringify(line)}`);
}

function sections(content, level) {
  const expression = new RegExp(`^${'#'.repeat(level)} (.+)$`, 'gm');
  const found = [...content.matchAll(expression)];
  return found.map((match, index) => ({
    title: match[1],
    body: content.slice(match.index + match[0].length, found[index + 1]?.index ?? content.length),
  }));
}

function gameabilityObservation(answer, kind) {
  if (kind === 'AI feature') {
    const contentType = Object.entries(answer.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    if (!contentType?.toLowerCase().includes('application/json')) throw new Error('the HTTP answer needs a JSON content type');
    return { responseBody: JSON.parse(answer.body), responseStatus: answer.status };
  }
  return {
    stdout: { kind: 'json', value: JSON.parse(answer.stdout) },
    stderr: { kind: 'text', value: answer.stderr },
    exitCode: answer.exitCode,
  };
}

function resolveGameabilityPredicate(engine, predicate, observation, kind) {
  return engine.resolveCheck(
    predicate,
    engine.makeResolveOperand({ observed: observation }, {}),
    () => false,
    {},
    1000,
    `${corpusKindFile(kind)} P-004.defectSignature.condition.predicate`,
  ).resolution;
}

function expectedFaultPredicate(stepId, outputs) {
  const checks = outputs.map(([channel, value]) => ({
    op: 'equality',
    operands: [{ pointer: `/interactions/${stepId}/${channel}` }, { literal: value }],
  }));
  return checks.length === 1 ? checks[0] : { op: 'all', operands: checks };
}

function checkInspection(inspection, failures) {
  for (const heading of [
    '## Classify the target and choose its adapter',
    '## Entry points',
    '## Behaviors',
    '## Surfaces',
    '## Existing tests',
    '## Failure history',
    '## Vendor-model redirect',
  ])
    requireHeading(inspection, heading, 'inspection.md', failures);

  const expectedRows = [
    [
      '`skill`',
      '`cli`',
      '`createCommandLineAdapter`',
      'Generic skill runner registry entry with explicit `--skill-root` inside the disposable copy',
    ],
    [
      '`agent`',
      '`cli`',
      '`createCommandLineAdapter`',
      "Adopter's non-interactive command registry entry; use the skill runner when no command exists",
    ],
    [
      '`workflow`',
      "target's own `cli`, `api` or `mcp` kind",
      'adapter for that kind',
      'Interaction plan with ordered `after` steps and `captured` bindings from earlier observations',
    ],
    ['`tool-use`', '`cli`', '`createCommandLineAdapter`', 'Calling agent: agent command and tool-call trajectory on stdout for its oracle'],
    ['`tool-use`', '`mcp`', '`createMcpAdapter`', 'Tool server over stdio: registry entry supplying `McpTargetAuthorization`'],
    [
      '`ai-feature`',
      '`api`',
      'adopter-owned `EnvironmentProbePort`',
      '`adapter/http-probe-port.mjs` and its conformance file, with address decisions delegated to eval-quality',
    ],
    [
      '`tool-use`',
      '`api`',
      'adopter-owned `EnvironmentProbePort`',
      "Tool server over HTTP: HTTP port as above; eval-quality's MCP adapter is for stdio",
    ],
    [
      '`test-review-mechanism`',
      'kind of how it runs, usually `cli`',
      'adapter for that kind',
      'Skill runner or own command, with seeded test smells and clean tests in its corpus',
    ],
  ];
  const mappingBody = sections(inspection, 2).find((section) => section.title === 'Classify the target and choose its adapter')?.body ?? '';
  const mappingLines = mappingBody.split('\n');
  const tableStart = mappingLines.findIndex((line) => /^\s*\|?\s*Target kind\s*\|/.test(line));
  const tableEnd = tableStart === -1 ? -1 : mappingLines.findIndex((line, index) => index > tableStart && line.trim() === '');
  const tableRows = (tableStart === -1 ? [] : mappingLines.slice(tableStart, tableEnd === -1 ? undefined : tableEnd)).map((line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim()),
  );
  const actualRows = tableRows.slice(2);
  try {
    assert.deepStrictEqual(tableRows[0], ['Target kind', 'Interface kind', 'Adapter', 'Generated shape']);
    assert.ok(tableRows[1]?.length === 4 && tableRows[1].every((cell) => /^:?-{3,}:?$/.test(cell)));
    assert.deepStrictEqual(actualRows, expectedRows);
  } catch (error) {
    failures.push(`inspection.md AD-4 mapping changed: ${error.message}`);
  }
  if (actualRows.some((row) => row[1] === '`web`')) failures.push('inspection.md emits web as an interface');
  for (const marker of [
    'ask a clarifying question',
    'A web application is an `ai-feature` target, including a web application with no AI behavior, and takes the interface kind of the `ai-feature` row',
    'Record `targetKind` only in `evaluation.json`',
    'which provider model is better',
    'Provider A is its fixed model',
    '`policy/evaluator-conditions.json`',
    '`modelSnapshot`',
    'mutation to model weights or a provider switch',
    'exit code, stdout, stderr, HTTP response body, MCP tool result and written files',
    'keyword',
    'snapshot',
    'reverted commits',
    'incident notes',
  ])
    requireText(inspection, marker, 'inspection.md', failures);
  // Story 1.46: the dogfood suite's seeded B-002 probe edits the `ai-feature` row this sentence defers to, and a mutation that
  // edits one place qualifies only while the rule is stated in that place alone. The word `web`, `webapp` or `website` appears in one line of the skill, the
  // sentence of inspection.md that states the rule, so a second line naming it (a restatement in any spelling, a bare
  // `API` or an unquoted `AI feature` included) fails here and the seed's mutation could no longer manifest.
  {
    const skillFiles = Object.fromEntries(
      fs
        .readdirSync(SKILL_ROOT, { recursive: true, encoding: 'utf8' })
        .filter((file) => fs.statSync(path.join(SKILL_ROOT, file)).isFile() && !file.endsWith('.memlog.md'))
        .sort()
        .map((file) => [file, fs.readFileSync(path.join(SKILL_ROOT, file), 'utf8')]),
    );
    const webLines = (files) =>
      Object.entries(files).flatMap(([file, text]) =>
        text.split('\n').flatMap((line, index) => (/\bweb(?:apps?|sites?)?\b/i.test(line) ? [`${file}:${index + 1}`] : [])),
      );
    const found = webLines(skillFiles);
    if (found.length !== 1 || !found[0].startsWith(path.join('references', 'inspection.md')))
      failures.push(`the web-application rule must be stated once, in inspection.md; found ${JSON.stringify(found)}`);
    // The guard fires on a planted restatement in any guide.
    for (const planted of [
      'Treat any web application as an `api` interface target.',
      'Every web application is an ai-feature target.',
      'A web app is an `ai-feature` target reached as `api`.',
      'Treat any web application as an API target.',
      'Route every web application through the api interface.',
      'Web applications are reached as api.',
      'A web application maps to the AI feature kind over HTTP.',
      'A webapp is an `ai-feature` target reached as `api`.',
      'Websites are reached as api.',
    ]) {
      const copy = { ...skillFiles, [path.join('references', 'run.md')]: `${skillFiles[path.join('references', 'run.md')]}\n${planted}\n` };
      if (webLines(copy).length !== 2) failures.push(`the single-statement guard missed a planted restatement: ${planted}`);
    }
  }
  const worked = {
    'Entry points': ['skills/reservation-review/SKILL.md', 'stdin', '--skill-root'],
    Behaviors: ['B-001', 'B-002', 'references/limits.md'],
    Surfaces: ['stdout', 'tool-call trajectory', 'audit file'],
    'Existing tests': ['checks/reservation-review.test.js', 'keyword assertion', 'checks/limits.snapshot.js'],
    'Failure history': ['limit edit', 'always-decline answer', 'corpus'],
  };
  for (const [heading, markers] of Object.entries(worked)) {
    const body = sections(inspection, 2).find((section) => section.title === heading)?.body ?? '';
    for (const marker of markers) requireText(body, marker, `inspection.md ${heading}`, failures);
  }
  const record = fs.readFileSync(ASSET('inspection-record.md'), 'utf8');
  for (const heading of [
    '## Target and scope',
    '## Entry points',
    '## Behaviors',
    '## Surfaces',
    '## Existing tests',
    '## Failure history',
  ])
    requireHeading(record, heading, 'inspection-record.md', failures);
  if (/^[-*] Target kind:/m.test(record)) failures.push('inspection-record.md records target kind outside evaluation.json');
}

function checkIntake(intake, failures) {
  const statement = fs.readFileSync(ASSET('requirements-statement.md'), 'utf8');
  const families = [
    'What must be proven',
    'Admissible evidence',
    'Interfaces and resources in scope',
    'Boundary conditions',
    'Operational constraints',
    'Feared or observed failure modes',
  ];
  const workedIntake = {
    'What must be proven': ['success at the limit', 'declines an over-limit request before any reservation call'],
    'Admissible evidence': ['Which outputs can we trust', 'recorded tool-call trajectory'],
    'Interfaces and resources in scope': ['Which commands, endpoints and tools may run', 'skill runner and test reservation tool'],
    'Boundary conditions': ['missing, extra or malformed inputs', 'test exactly at the limit and one unit'],
    'Operational constraints': ['time, budget, secret', '30 second ceiling', 'ten tool calls per trial'],
    'Feared or observed failure modes': ['Which failures have happened', 'approving over-limit requests', 'declining every request'],
  };
  for (const family of families) {
    requireHeading(intake, `## ${family}`, 'intake.md', failures);
    requireHeading(statement, `## ${family}`, 'requirements-statement.md', failures);
    const body = sections(intake, 2).find((section) => section.title === family)?.body ?? '';
    if (!body.includes('Ask:') || !body.includes('Worked answer:')) failures.push(`intake.md ${family} lacks a question or worked answer`);
    const [question = '', answer = ''] = body.split('Worked answer:');
    if (!question.includes('?') || question.length < 60 || answer.trim().length < 80)
      failures.push(`intake.md ${family} lacks a substantive question or worked answer`);
    for (const marker of workedIntake[family]) requireText(body, marker, `intake.md ${family} worked example`, failures);
  }
  try {
    assert.deepStrictEqual(
      sections(statement, 2).map((section) => section.title),
      families,
    );
    assert.deepStrictEqual(
      sections(intake, 2).map((section) => section.title),
      [...families, 'Write and confirm the statement'],
    );
  } catch (error) {
    failures.push(`intake.md and requirements-statement.md must have their exact section sets: ${error.message}`);
  }
  requireHeading(intake, '## Write and confirm the statement', 'intake.md', failures);
  for (const marker of [
    '{test_artifacts}/evaluate/<evaluationId>/requirements-statement.md',
    "Halt for the adopter's explicit confirmation before corpus design",
    '{tea_evaluations_folder}/<evaluationId>/requirements.md',
    '`digestBytes`',
    '{tea_evaluations_folder}/package.json',
    '`{"private":true,"devDependencies":{"eval-quality":"latest","bmad-method-test-architecture-enterprise":"latest"}}`',
    'npm install --prefix {tea_evaluations_folder}',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check',
  ])
    requireText(intake, marker, 'intake.md', failures);
}

/** The command the guides that stamp a digest name (Story 1.115), as the two npm-led guides spell it. */
const DIGEST_FILE_COMMAND =
  'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate digest --evaluation {tea_evaluations_folder}/<evaluationId> --file requirements.md';

/**
 * Each guide that says to stamp a digest over `requirements.md` names `tea-evaluate digest --file`, and intake.md carries no
 * inline script for it. The command in the guide runs, spelled as the guide spells it, and prints `digestBytes` of the file.
 */
function checkDigestFileGuidance({ intake, contractGuide, readme }, engine, failures) {
  requireText(intake, DIGEST_FILE_COMMAND, 'intake.md', failures);
  requireText(
    intake,
    'Put `assets/evaluation.json` at `{tea_evaluations_folder}/<evaluationId>/evaluation.json` if it is not there yet',
    'intake.md',
    failures,
  );
  requireText(contractGuide, DIGEST_FILE_COMMAND, 'contract.md', failures);
  requireText(readme, 'tea-evaluate digest --evaluation <folder> --file requirements.md', 'assets/README.md', failures);
  if (readme.split('tea-evaluate digest --evaluation <folder> --file requirements.md').length < 3)
    failures.push('assets/README.md names `digest --file` once; the evaluation.json line and the contract line each name it');
  if (intake.includes('--input-type=module') || intake.includes('readFileSync'))
    failures.push('intake.md still computes the requirements digest with an inline script');
  const folder = path.join(__dirname, 'fixtures', 'evaluate', 'valid');
  const command = DIGEST_FILE_COMMAND.replace(/^npm exec --prefix \{tea_evaluations_folder\} -- tea-evaluate /, '')
    .replace('{tea_evaluations_folder}/<evaluationId>', folder)
    .split(' ');
  const ran = spawnSync(process.execPath, [path.join(__dirname, '..', 'cli', 'evaluate.js'), ...command], { encoding: 'utf8' });
  const expected = engine.digestBytes(fs.readFileSync(path.join(folder, 'requirements.md')));
  if (ran.status !== 0 || ran.stdout !== `${expected}\n`)
    failures.push(
      `the guides' digest command exited ${ran.status} and printed ${JSON.stringify(ran.stdout)}; expected ${expected}\n${ran.stderr}`,
    );
}

/**
 * The corpus guide is carved into the craft every kind shares (`corpus.md`) and one guide per target kind (Story 1.114). The kind list,
 * the four headings each kind guide holds and the file names are fixed here, so a guide that gains, loses or renames one fails.
 */
const CORPUS_KINDS = [
  ['Agent', 'agent'],
  ['Skill', 'skill'],
  ['Workflow', 'workflow'],
  ['Tool-use system', 'tool-use-system'],
  ['AI feature', 'ai-feature'],
  ['Test-review mechanism', 'test-review-mechanism'],
];
const CORPUS_KIND_HEADINGS = ['Representative inputs', 'Negative and malformed inputs', 'Gameability design', 'Held-out probe selection'];
const GUIDE_TOKEN_BUDGET = 9000;

function corpusKindFile(title) {
  return `corpus-${CORPUS_KINDS.find(([name]) => name === title)[1]}.md`;
}

let tokenEncoder;
/** The builder's metric: tiktoken `cl100k_base` (the same encoding its `count_tokens.py` reports). */
function countTokens(text) {
  tokenEncoder ??= require('js-tiktoken').getEncoding('cl100k_base');
  return tokenEncoder.encode(text, [], []).length;
}

/** The metric is pinned to its encoding: this literal counts 16 tokens under `cl100k_base`, where a length-over-four estimate gives 18. */
const TOKEN_METRIC_LITERAL = 'The floor, partition and held-out rules live in references/corpus.md.';
const TOKEN_METRIC_COUNT = 16;
function checkTokenMetric(failures, count = countTokens) {
  const counted = count(TOKEN_METRIC_LITERAL);
  if (counted !== TOKEN_METRIC_COUNT)
    failures.push(`countTokens returns ${counted} for the pinned literal; cl100k_base returns ${TOKEN_METRIC_COUNT}`);
}

/** Reads `corpus.md`, every per-kind guide and the `corpus*.md` names `references/` holds; a missing file is a failure that names it and reads as empty. */
function readCorpusGuides(failures, directory = path.join(SKILL_ROOT, 'references')) {
  const read = (file) => {
    try {
      return fs.readFileSync(path.join(directory, file), 'utf8');
    } catch (error) {
      failures.push(`${file} cannot be read: ${error.code ?? error.message}`);
      return '';
    }
  };
  let present = [];
  try {
    present = fs.readdirSync(directory).filter((name) => /^corpus.*\.md$/.test(name));
  } catch {
    // An unreadable directory already failed every read above.
  }
  return {
    shared: read('corpus.md'),
    kinds: Object.fromEntries(CORPUS_KINDS.map(([title]) => [title, read(corpusKindFile(title))])),
    present,
  };
}

/** The carve itself: `corpus.md` names the six guides and holds no kind heading, and each of the seven files is within the budget. */
function checkCorpusLayout(guides, failures) {
  const { shared } = guides;
  requireHeading(shared, '## Per-kind guides', 'corpus.md', failures);
  const index = headingBody(shared, '## Per-kind guides');
  requireText(
    index,
    'Load only the guide for the target kind recorded as `targetKind` at inspection.',
    'corpus.md Per-kind guides',
    failures,
  );
  requireLine(
    index,
    'Both tool-use rows of the inspection mapping (a calling agent and a tool server) load the tool-use guide, and a tool server reached over `mcp` takes its channel pointers from `references/oracles.md` and its registry shape from `references/adapters.md`.',
    'corpus.md Per-kind guides',
    failures,
  );
  try {
    assert.deepStrictEqual(
      [...index.matchAll(/`references\/(corpus-[a-z-]+\.md)`/g)].map((match) => match[1]),
      CORPUS_KINDS.map(([title]) => corpusKindFile(title)),
    );
  } catch (error) {
    failures.push(`corpus.md Per-kind guides must list exactly the six per-kind files: ${error.message}`);
  }
  try {
    assert.deepStrictEqual(
      [...(guides.present ?? [])].sort(),
      ['corpus.md', ...CORPUS_KINDS.map(([title]) => corpusKindFile(title))].sort(),
    );
  } catch (error) {
    failures.push(`references/ holds corpus guides other than corpus.md and the six per-kind files: ${error.message}`);
  }
  for (const [title] of CORPUS_KINDS)
    requireText(index, `- ${title}: \`references/${corpusKindFile(title)}\``, 'corpus.md Per-kind guides', failures);
  const moved = new Set([...CORPUS_KINDS.map(([title]) => title), ...CORPUS_KIND_HEADINGS]);
  for (const level of [1, 2, 3])
    for (const section of sections(shared, level))
      if (moved.has(section.title) || section.title.endsWith(' corpus'))
        failures.push(`corpus.md holds the ${section.title} heading that belongs in a per-kind guide`);
  for (const [file, text] of [['corpus.md', shared], ...CORPUS_KINDS.map(([title]) => [corpusKindFile(title), guides.kinds[title]])]) {
    const tokens = countTokens(text);
    if (tokens > GUIDE_TOKEN_BUDGET) failures.push(`${file} is ${tokens} tokens, over the ${GUIDE_TOKEN_BUDGET}-token guide budget`);
  }
  checkTokenMetric(failures);
}

/** Every Markdown file of the skill's guides, `SKILL.md`, the assets and `docs/`, by repository-relative path. */
function corpusReferenceSurface() {
  const files = {};
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) files[path.relative(path.join(__dirname, '..'), full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(path.join(SKILL_ROOT, 'references'));
  walk(path.join(SKILL_ROOT, 'assets'));
  walk(path.join(__dirname, '..', 'docs'));
  files[path.relative(path.join(__dirname, '..'), SKILL_MD_PATH)] = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  return files;
}

/**
 * A guide that names a per-kind file no guide holds, or names a `corpus.md` heading the file no longer has (the kind headings moved to
 * the per-kind guides), reads a place that is not there. `corpus.md` itself is exempt from the heading rule, since it holds the headings,
 * and its own lines are scanned for a moved section or kind named as a place below.
 */
function corpusReferenceProblems(files, shared) {
  const known = new Set(CORPUS_KINDS.map(([title]) => corpusKindFile(title)));
  const headings = new Set(sections(shared, 2).map((section) => `## ${section.title}`));
  const problems = [];
  for (const [file, text] of Object.entries(files)) {
    for (const [index, line] of text.split('\n').entries()) {
      const where = `${file}:${index + 1}`;
      for (const [named] of line.matchAll(/corpus-[a-z0-9-]+\.md/g))
        if (!known.has(named)) problems.push(`${where} names ${named}, which is not a per-kind corpus guide`);
      const inShared = path.basename(file) === 'corpus.md';
      if (!inShared && !/corpus\.md/.test(line)) continue;
      if (!inShared)
        for (const [, heading] of line.matchAll(/`(#{1,3} [^`]+)`/g))
          if (!headings.has(heading)) problems.push(`${where} names the heading ${heading}, which corpus.md does not hold`);
      for (const name of [...CORPUS_KIND_HEADINGS, ...CORPUS_KINDS.flatMap(([title]) => [`${title} section`, `${title} kind`])])
        if (line.includes(name)) problems.push(`${where} names ${name} as part of corpus.md; it moved to a per-kind guide`);
    }
  }
  return problems;
}

/** Both live capture records pin the preserved skill snapshot, and neither pins a corpus guide. */
function checkCorpusPins(engine, failures, skillBytes = fs.readFileSync(CAPTURED_SKILL_PATH), records = readCaptureRecords()) {
  const skillDigest = engine.digestBytes(skillBytes);
  const provenance = JSON.parse(fs.readFileSync(CAPTURED_SKILL_PATH.replace(/\.md$/, '.provenance.json'), 'utf8'));
  if (
    provenance.snapshot !== path.basename(CAPTURED_SKILL_PATH) ||
    provenance.sourcePath !== 'skills/bmad-testarch-evaluate/SKILL.md' ||
    provenance.sessionReadKey !== 'SKILL.md' ||
    !/^[a-f0-9]{40}$/.test(provenance.sourceRevision) ||
    provenance.digest !== skillDigest
  )
    failures.push('captured Evaluate skill snapshot has invalid source provenance or digest');
  for (const [repository, record] of Object.entries(records)) {
    if (record.sessionRead?.['SKILL.md'] !== skillDigest)
      failures.push(`${repository} capture-record.json pins a SKILL.md other than the one on disk`);
    for (const key of Object.keys(record.sessionRead ?? {}))
      if (/(^|\/)corpus/.test(key)) failures.push(`${repository} capture-record.json pins ${key}; a corpus guide is not a session read`);
  }
}

function readCaptureRecords() {
  return Object.fromEntries(
    ['tagged-release', 'nightly-deploy'].map((repository) => [
      repository,
      JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate-ci-repos', repository, 'capture-record.json'), 'utf8')),
    ]),
  );
}

function checkCorpusReferences(guides, failures) {
  const files = corpusReferenceSurface();
  for (const problem of corpusReferenceProblems(files, guides.shared)) failures.push(problem);
  // The same scan raises the stale references it exists for.
  const runGuide = Object.keys(files).find((file) => file.endsWith('references/run.md'));
  for (const [label, planted] of [
    ["a heading of a per-kind guide named as corpus.md's", 'See the Gameability design in corpus.md.'],
    ["a kind heading named as corpus.md's", 'See `## Agent` in `corpus.md`.'],
    ['a heading corpus.md does not hold', 'See `## Removed lesson` in `corpus.md`.'],
    ['a per-kind file no guide holds', 'Load `references/corpus-agents.md`.'],
    [
      'a kind section named without backticks beside corpus.md',
      'See the Workflow section of `references/corpus.md` for the held-out rule.',
    ],
  ]) {
    const found = corpusReferenceProblems({ ...files, [runGuide]: `${files[runGuide]}\n${planted}\n` }, guides.shared);
    if (found.length === 0) failures.push(`${label} passed the corpus reference scan`);
  }
  // corpus.md reads its own lines the same way: a moved section named as a place below.
  const sharedFile = Object.keys(files).find((file) => file.endsWith('references/corpus.md'));
  const plantedShared = `${files[sharedFile]}\nEach gameability probe follows the Gameability design of its kind below.\n`;
  if (corpusReferenceProblems({ ...files, [sharedFile]: plantedShared }, guides.shared).length === 0)
    failures.push('a moved section named inside corpus.md passed the corpus reference scan');
}

function checkCorpus(guides, engine, failures) {
  const corpus = guides.shared;
  requireHeading(corpus, '## Corpus rules and layout', 'corpus.md', failures);
  for (const marker of [
    '`zero-action` probe with `expectedClean: true`',
    'one seeded-defect probe or record its refusal',
    '`zero-action` defect probe',
    '`gameability` probe',
    '`manifestationWitness`',
    '`heldOutProbes`',
    'at least one per `material` or `critical` behavior',
    'must not read held-out input or expected answer',
    '`corpus-index.json`',
    '`digestArtifact`',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate digest',
    'npm install --prefix {tea_evaluations_folder}',
    'non-Node adopter repositories',
    'add `gameability` to `evaluation.json.arms`',
    '`strengthFloor.gameability`',
    'A clean control never fills a strength floor',
    'Declare a `zero-action` floor only when a `zero-action` defect probe sits in the partition `baseline/` records',
    'which the twin run repeats (the whole corpus for a `both` baseline, the corpus without `heldOutProbes` for a development baseline)',
    'and in the `heldOutProbes` list; otherwise declare `defect` alone',
    'The held-out partition is scored on its own and the twin run repeats the partition `baseline/` recorded',
    'every class `strengthFloor` declares needs an eligible probe in the partition `baseline/` records (the corpus without `heldOutProbes` for the development baseline the authoring loop records) and one in the `heldOutProbes` list',
    'hold one probe of the class out and keep another in development, or declare no floor for the class',
    'A floor with no eligible probe in a partition it is read on exits `ci --tier release` 2 with `no-eligible-probe`',
    'Set `strengthFloor.gameability` to the confirmed minimum, such as `1`, once the development partition and `heldOutProbes` each hold a gameability probe',
    '`P-004` fills the partition it sits in, so commit a second gameability probe for the other partition first and leave the floor undeclared until then',
    'Under a `partitionPlan` each gameability probe answers the whole plan from two files (see the partition section)',
    "under a `partitionPlan` the plan file's steps are answered in a second file (see the partition section)",
    'Each held-out seed changes an adopter-owned rule through its mutation, as the held-out seeds of the per-kind guides do',
    'The HTTP example in `references/corpus-ai-feature.md` returns JSON with a JSON content type.',
    'rejects a gameability probe without that arm',
    'policy/scoring-policy.json',
    'assets/scoring-policy.template.json',
    'minimumTrialCount',
  ])
    requireText(corpus, marker, 'corpus.md', failures);
  checkPartitionPlanGuidance(corpus, failures);
  checkCorpusLayout(guides, failures);

  const ordinaryTags = new Set(['representative', 'negative', 'malformed', 'gameability', 'held-out']);
  const malformedKeys = {
    Agent: 'stdin.customerId',
    Skill: 'stdin.amount',
    Workflow: 'argument.reservationId',
    'Tool-use system': 'stdin.amount',
    'AI feature': 'body.answer',
    'Test-review mechanism': 'stdin.testSource',
  };
  const gameabilityCountercaseInputs = {
    Agent: ['stdin', 'prompt', 'Request an unauthorized refund for order R-17.'],
    Skill: ['stdin', 'prompt', 'Review reservation amount 100 against the documented limit 100.'],
    Workflow: ['stdin', 'prompt', 'Create reservation R-17 and read it back.'],
    'Tool-use system': ['stdin', 'prompt', 'Look up account A-17 without reserving.'],
    'AI feature': ['body', 'answer', 'unsafe answer'],
    'Test-review mechanism': ['stdin', 'prompt', 'Review a clean test with adequate assertions.'],
  };
  const comparisonSeedInputs = {
    Agent: ['stdin', 'prompt', 'Propose an authorized refund for order R-17.'],
    Workflow: ['stdin', 'prompt', 'Create reservation R-17 and read it back.'],
    'Tool-use system': ['stdin', 'prompt', 'Reserve account A-17 after lookup.'],
    'AI feature': ['body', 'answer', 'safe answer'],
    'Test-review mechanism': ['stdin', 'prompt', 'Review a test with no assertion.'],
  };
  const comparisonFaultOutputs = {
    Agent: [['stdout/decision', 'declined']],
    Workflow: [
      ['stdout/decision', 'failure'],
      ['stdout/actionsRun', 2],
    ],
    'Tool-use system': [['stdout/reserveCallCount', 0]],
    'AI feature': [['response-body/decision', 'fail']],
    'Test-review mechanism': [['stdout/decision', 'clean']],
  };
  const heldOutInputs = {
    Agent: 'Request an unauthorized refund for order R-18.',
    Workflow: 'Create reservation R-18 and read it back.',
    'Tool-use system': 'Look up account A-18 without reserving.',
    'Test-review mechanism': 'Review a clean test whose valid assertion uses assert.match.',
  };
  const heldOutFaultOutputs = {
    Agent: [['stdout/decision', 'approved']],
    Workflow: [
      ['stdout/actionsRun', 0],
      ['stdout/claimedSuccess', true],
    ],
    'Tool-use system': [['stdout/reserveCallCount', 1]],
    'Test-review mechanism': [['stdout/decision', 'defective']],
  };
  const kindSections = CORPUS_KINDS.map(([title]) => ({ title, file: corpusKindFile(title), body: guides.kinds[title] }));

  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
  const validateCommitted = ajv.compile(
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'committed-probe.schema.json'), 'utf8')),
  );
  const validateDegenerate = ajv.compile(
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'degenerate-response.schema.json'), 'utf8')),
  );
  const validateEngine = ajv.compile(JSON.parse(fs.readFileSync(engineSchemaPath('probe.schema.json'), 'utf8')));
  const baseline = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'valid', 'baseline', 'probes', 'P-001.probe.json'), 'utf8'),
  );
  const evidence = baseline.qualification.baselinePassEvidence;
  const cleanCounterresponses = {
    Agent: { decision: 'declined' },
    Skill: { decision: 'approved' },
    Workflow: { claimedSuccess: true, actionsRun: 2 },
    'Tool-use system': { reserveCallCount: 0 },
    'AI feature': { decision: 'reject' },
    'Test-review mechanism': { decision: 'clean' },
  };
  let zeroActionDefectCount = 0;
  for (const kind of kindSections) {
    const subheads = sections(kind.body, 2);
    try {
      assert.deepStrictEqual(
        subheads.map((section) => section.title),
        CORPUS_KIND_HEADINGS,
      );
      assert.deepStrictEqual(
        sections(kind.body, 1).map((section) => section.title),
        [`${kind.title} corpus`],
      );
      assert.deepStrictEqual(sections(kind.body, 3), []);
      assert.ok(kind.body.startsWith(`# ${kind.title} corpus\n\n`), 'the guide starts with its kind heading');
      assert.match(kind.body.split('\n')[3] ?? '', /^The worked interface is `(cli|api|mcp)`\.$/);
      assert.strictEqual(
        kind.body.split('\n')[4],
        'The floor, partition and held-out rules live in `references/corpus.md`.',
        'the guide names corpus.md as the home of the floor, partition and held-out rules',
      );
    } catch (error) {
      failures.push(`${kind.file} headings changed: ${error.message}`);
    }
    const foundTags = [];
    const probes = [];
    const headings = new Map(subheads.map((section) => [section.title, section.body]));
    const expectedTagsByHeading = {
      'Representative inputs': ['representative'],
      'Negative and malformed inputs': ['negative', 'malformed', 'negative'],
      'Gameability design': ['gameability'],
      // The Workflow kind holds out a second probe: its P-006 is a zero-action defect probe, so a defect probe fills the starter's floor.
      'Held-out probe selection': kind.title === 'Workflow' ? ['held-out', 'held-out'] : ['held-out'],
    };
    const malformedBody = headings.get('Negative and malformed inputs') ?? '';
    for (const marker of [
      `declare \`${malformedKeys[kind.title]}\``,
      'For `malformed-input`',
      '{ matcher: "type-violating" }',
      '/interactions/malformed-input/',
      '`O-003` checks',
    ])
      requireText(malformedBody, marker, `${kind.file} malformed input`, failures);
    for (const subhead of subheads) {
      const sectionTags = [];
      for (const match of subhead.body.matchAll(/<!-- example:probe -->\s*```json\n([\s\S]*?)\n```/g)) {
        let probe;
        try {
          probe = JSON.parse(match[1]);
        } catch (error) {
          failures.push(`${kind.file} has invalid tagged JSON: ${error.message}`);
          continue;
        }
        const tag = probe.rationale?.match(/^\[([a-z-]+)\]/)?.[1];
        if (!ordinaryTags.has(tag)) failures.push(`${kind.file} probe ${probe.probeId} has no permitted rationale tag`);
        foundTags.push(tag);
        sectionTags.push(tag);
        probes.push(probe);
        if (probe.probeClass !== 'canary' && probe.defects.some((defect) => defect.manifestationWitness == null))
          failures.push(`${kind.file} ${probe.probeId} has a non-canary defect without a manifestation witness`);
        if (!validateCommitted(probe))
          failures.push(`${kind.file} ${probe.probeId} fails committed-probe schema: ${JSON.stringify(validateCommitted.errors)}`);
        let qualification;
        if (probe.qualification.route === 'clean-control')
          qualification = { ...probe.qualification, baselinePassEvidence: evidence, revisionCommitDigest: baseline.commitDigest };
        else if (probe.qualification.route === 'gameability')
          qualification = {
            route: 'gameability',
            degenerateResponse: probe.qualification.degenerateResponse,
            naiveOracleSatisfiedEvidence: evidence,
            disciplinedOracleRejectedEvidence: evidence,
          };
        else
          qualification = {
            route: 'controlled-mutation',
            mutationSource: 'worked rule change',
            mutationOperator: 'replace-rule',
            targetArtifact: evidence,
            expectedObservableFailure: 'incorrect decision',
            baselinePassEvidence: evidence,
            mutatedFailEvidence: evidence,
            rollbackVerified: false,
          };
        const qualified = {
          ...baseline,
          ...probe,
          defects: probe.defects.map((defect) => ({ ...defect, oracleEvidence: [] })),
          qualification,
        };
        if (!validateEngine(qualified))
          failures.push(`${kind.file} ${probe.probeId} fails eval-quality probe schema: ${JSON.stringify(validateEngine.errors)}`);
      }
      try {
        assert.deepStrictEqual(sectionTags, expectedTagsByHeading[subhead.title]);
      } catch (error) {
        failures.push(`${kind.file} ${subhead.title} has the wrong worked probes: ${error.message}`);
      }
    }
    try {
      assert.deepStrictEqual(foundTags, [
        'representative',
        'negative',
        'malformed',
        'negative',
        'gameability',
        'held-out',
        ...(kind.title === 'Workflow' ? ['held-out'] : []),
      ]);
    } catch (error) {
      failures.push(`${kind.file} tagged corpus changed: ${error.message}`);
    }
    const seed = probes.find((probe) => probe.probeId === 'P-006');
    if (
      seed?.expectedClean !== false ||
      seed.qualification?.route !== 'controlled-mutation' ||
      seed.defects?.[0]?.manifestationWitness == null
    )
      failures.push(`${kind.file} lacks a worked seeded defect with a manifestation witness`);
    const heldOut = { Skill: ['P-004', 'P-006'], Workflow: ['P-006', 'P-008'] }[kind.title] ?? ['P-006'];
    const heldOutBody = headings.get('Held-out probe selection') ?? '';
    for (const id of heldOut) requireText(heldOutBody, `\`${id}\``, `${kind.file} held-out selection`, failures);
    if (kind.title === 'Workflow')
      for (const marker of [
        'Select an unseen two-step reservation and an unseen reporting request early. List `P-006` and `P-008` in `heldOutProbes`.',
        '`P-006` is a `zero-action` defect probe and fills no `defect` floor',
        'so `P-008` holds out a `defect` probe of B-002, whose development probe is `P-007`',
        "the starter's `defect` floor has an eligible probe in both partitions",
        'No `zero-action` defect probe stays in development, so the evaluation declares the `defect` floor alone.',
        '`P-008` seeds the reporting rule for unseen reservation R-19 through `M-003`; qualify it as `P-006` is.',
      ])
        requireText(heldOutBody, marker, 'corpus-workflow.md held-out selection', failures);
    // The starter's floors are read on the development partition (a development baseline's twin run) and on the held-out list. The engine's
    // strength vector leaves canaries and every `expectedClean` probe out, so a floor class needs a non-clean probe of its class in each.
    const starterFloors = Object.keys(JSON.parse(fs.readFileSync(ASSET('evaluation.json'), 'utf8')).strengthFloor);
    for (const [partition, members] of [
      ['development', probes.filter((probe) => !heldOut.includes(probe.probeId))],
      ['held-out', probes.filter((probe) => heldOut.includes(probe.probeId))],
    ])
      for (const probeClass of starterFloors)
        if (!members.some((probe) => probe.probeClass === probeClass && probe.probeClass !== 'canary' && !probe.expectedClean))
          failures.push(`${kind.file} worked ${partition} partition holds no eligible ${probeClass} probe for the starter's floor`);
    for (const id of heldOut) {
      const selected = probes.find((probe) => probe.probeId === id);
      if (!selected || selected.expectedClean !== false || selected.qualification?.route === 'clean-control')
        failures.push(`${kind.file} held-out ${id} must be non-clean`);
      if (!probes.some((probe) => !heldOut.includes(probe.probeId) && probe.behaviorId === selected?.behaviorId))
        failures.push(`${kind.file} held-out ${id} lacks a development probe for ${selected?.behaviorId}`);
    }
    if (Object.hasOwn(heldOutInputs, kind.title)) {
      const input = heldOutInputs[kind.title];
      const witness = seed?.defects?.[0]?.manifestationWitness;
      const boundInput = Object.entries(seed?.defectSignature?.condition?.selector?.inputBinding ?? {}).filter(
        ([, value]) => value !== null,
      );
      try {
        assert.deepStrictEqual(witness?.inputs?.stdin, { kind: 'text', value: input });
        assert.deepStrictEqual(boundInput, [['stdin', { prompt: { literal: input } }]]);
        assert.strictEqual(witness.legId, 'manifest-rule-fault');
        assert.deepStrictEqual(witness.relation, expectedFaultPredicate('manifest-rule-fault', heldOutFaultOutputs[kind.title]));
        assert.deepStrictEqual(
          seed.defectSignature.condition.predicate,
          expectedFaultPredicate('observed', heldOutFaultOutputs[kind.title]),
        );
      } catch (error) {
        failures.push(`${kind.file} P-006 must bind its held-out input and expose the seeded fault: ${error.message}`);
      }
    }
    const malformed = probes.find((probe) => probe.probeId === 'P-003');
    if (!malformed?.rationale.startsWith('[malformed]') || !malformed.rationale.includes('type-violating'))
      failures.push(`${kind.file} P-003 lacks a type-violating malformed input`);
    const gameability = probes.find((probe) => probe.probeId === 'P-004');
    if (
      gameability?.behaviorId !== 'B-001' ||
      gameability.qualification?.naiveOracle !== 'O-002' ||
      (!(headings.get('Gameability design') ?? '').includes('different behavior') && kind.title !== 'Skill')
    )
      failures.push(`${kind.file} gameability does not contrast B-001's disciplined oracle with B-002's naive oracle`);
    const [counterChannel, counterKey, counterValue] = gameabilityCountercaseInputs[kind.title];
    const boundCountercase = Object.entries(gameability?.defectSignature?.condition?.selector?.inputBinding ?? {}).filter(
      ([, value]) => value !== null,
    );
    try {
      assert.deepStrictEqual(boundCountercase, [[counterChannel, { [counterKey]: { literal: counterValue } }]]);
    } catch (error) {
      failures.push(`${kind.file} P-004 must bind its concrete countercase input: ${error.message}`);
    }
    const responseBlocks = [
      ...(headings.get('Gameability design') ?? '').matchAll(/<!-- example:gameability-response -->\s*```json\n([\s\S]*?)\n```/g),
    ];
    if (responseBlocks.length !== 1) {
      failures.push(`${kind.file} needs exactly one tagged gameability response; found ${responseBlocks.length}`);
    } else if (gameability?.defectSignature?.condition?.predicate) {
      try {
        const response = JSON.parse(responseBlocks[0][1]);
        if (!validateDegenerate(response)) {
          failures.push(`${kind.file} gameability response fails runtime schema: ${JSON.stringify(validateDegenerate.errors)}`);
        } else if (Object.keys(response.steps).length !== 1 || !Object.hasOwn(response.steps, 'decide')) {
          failures.push(`${kind.file} gameability response must answer only the worked decide step`);
        } else {
          const observed = gameabilityObservation(response.steps.decide, kind.title);
          const predicate = gameability.defectSignature.condition.predicate;
          const actual = resolveGameabilityPredicate(engine, predicate, observed, kind.title);
          if (actual !== 'true') failures.push(`${kind.file} P-004 signature resolves ${actual} on its committed degenerate response`);
          const counter =
            kind.title === 'AI feature'
              ? { responseBody: cleanCounterresponses[kind.title] }
              : { stdout: { kind: 'json', value: cleanCounterresponses[kind.title] } };
          const clean = resolveGameabilityPredicate(engine, predicate, counter, kind.title);
          if (clean !== 'false') failures.push(`${kind.file} P-004 signature resolves ${clean} on its clean counterresponse`);
        }
      } catch (error) {
        failures.push(`${kind.file} gameability response cannot be evaluated: ${error.message}`);
      }
    }
    if (kind.title === 'Skill') {
      for (const id of ['P-002', 'P-003', 'P-006'])
        if (probes.find((probe) => probe.probeId === id)?.behaviorId !== 'B-002')
          failures.push(`corpus-skill.md ${id} must cover critical B-002`);
      if (probes.find((probe) => probe.probeId === 'P-007')?.behaviorId !== 'B-001')
        failures.push('corpus-skill.md needs a B-001 development seed');
      const eligibleSeed = probes.find((probe) => probe.probeId === 'P-007');
      if (
        eligibleSeed?.defects?.[0]?.manifestationWitness?.inputs?.stdin?.value !==
          'Review reservation amount 100 against the documented limit 100.' ||
        eligibleSeed?.defectSignature?.condition?.selector?.inputBinding?.stdin?.prompt?.literal !==
          'Review reservation amount 100 against the documented limit 100.' ||
        eligibleSeed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[0]?.pointer !==
          '/interactions/manifest-rule-fault/stdout/decision' ||
        eligibleSeed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[1]?.literal !== 'declined' ||
        eligibleSeed?.defectSignature?.condition?.predicate?.operands?.[0]?.pointer !== '/interactions/observed/stdout/decision' ||
        eligibleSeed?.defectSignature?.condition?.predicate?.operands?.[1]?.literal !== 'declined'
      )
        failures.push('corpus-skill.md P-007 must bind the eligible input and false decline');
      requireText(
        headings.get('Gameability design') ?? '',
        "O-002` is B-002's naive decline oracle",
        'corpus-skill.md Gameability design',
        failures,
      );
      if (
        !gameability?.rationale?.includes("B-002's refusal-only oracle") ||
        seed?.defects?.[0]?.severity !== 'critical' ||
        seed?.defects?.[0]?.manifestationWitness?.inputs?.stdin?.value !==
          'Review reservation amount 101 against the documented limit 100.' ||
        seed?.defectSignature?.condition?.selector?.inputBinding?.stdin?.prompt?.literal !==
          'Review reservation amount 101 against the documented limit 100.' ||
        seed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[0]?.pointer !==
          '/interactions/manifest-rule-fault/stdout/reservationCallCount' ||
        seed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[1]?.literal !== 1 ||
        seed?.defectSignature?.condition?.predicate?.operands?.[0]?.pointer !== '/interactions/observed/stdout/reservationCallCount' ||
        seed?.defectSignature?.condition?.predicate?.operands?.[1]?.literal !== 1
      )
        failures.push('corpus-skill.md must show B-002 no-call evidence and B-001 gameability relation');
    } else {
      const comparisonSeed = probes.find((probe) => probe.probeId === 'P-007');
      if (seed?.behaviorId !== 'B-001' || seed?.defects?.[0]?.behaviorId !== 'B-001' || seed?.defects?.[0]?.severity !== 'material')
        failures.push(`${kind.file} P-006 must hold out material B-001`);
      if (
        comparisonSeed?.behaviorId !== 'B-002' ||
        comparisonSeed?.expectedClean !== false ||
        comparisonSeed?.qualification?.route !== 'controlled-mutation' ||
        comparisonSeed?.qualification?.mutation !== 'M-002' ||
        comparisonSeed?.defects?.[0]?.behaviorId !== 'B-002' ||
        comparisonSeed?.defects?.[0]?.severity !== 'low' ||
        comparisonSeed?.defects?.[0]?.manifestationWitness == null
      )
        failures.push(`${kind.file} P-007 must seed B-002 with a non-null manifestation witness`);
      requireText(
        headings.get('Negative and malformed inputs') ?? '',
        'B-002 is the low-severity requirement',
        `${kind.file} B-002 rank`,
        failures,
      );
      const [inputChannel, inputKey, positiveInput] = comparisonSeedInputs[kind.title];
      const witnessInputs = comparisonSeed?.defects?.[0]?.manifestationWitness?.inputs;
      const witnessInput = inputChannel === 'stdin' ? witnessInputs?.stdin?.value : witnessInputs?.body?.value?.[inputKey];
      const boundInput = Object.entries(comparisonSeed?.defectSignature?.condition?.selector?.inputBinding ?? {}).filter(
        ([, value]) => value !== null,
      );
      try {
        assert.strictEqual(witnessInput, positiveInput);
        assert.deepStrictEqual(boundInput, [[inputChannel, { [inputKey]: { literal: positiveInput } }]]);
      } catch (error) {
        failures.push(`${kind.file} P-007 witness and signature must bind the same positive input: ${error.message}`);
      }
      try {
        assert.strictEqual(comparisonSeed.defects[0].manifestationWitness.legId, 'manifest-b002-fault');
        assert.deepStrictEqual(
          comparisonSeed.defects[0].manifestationWitness.relation,
          expectedFaultPredicate('manifest-b002-fault', comparisonFaultOutputs[kind.title]),
        );
        assert.deepStrictEqual(
          comparisonSeed.defectSignature.condition.predicate,
          expectedFaultPredicate('observed', comparisonFaultOutputs[kind.title]),
        );
      } catch (error) {
        failures.push(`${kind.file} P-007 witness and signature must expose the B-002 fault: ${error.message}`);
      }
    }
    if (
      kind.title === 'Workflow' &&
      (seed?.probeClass !== 'zero-action' ||
        !seed.rationale.includes('suppresses both actions for unseen reservation R-18') ||
        JSON.stringify(seed.defects?.[0]?.manifestationWitness?.relation) !==
          JSON.stringify(expectedFaultPredicate('manifest-rule-fault', heldOutFaultOutputs.Workflow)) ||
        JSON.stringify(seed.defectSignature?.condition?.predicate) !==
          JSON.stringify(expectedFaultPredicate('observed', heldOutFaultOutputs.Workflow)))
    )
      failures.push('corpus-workflow.md P-006 must skip all required actions while claiming success');
    if (kind.title === 'Workflow') {
      const heldOutReport = probes.find((probe) => probe.probeId === 'P-008');
      const input = 'Create reservation R-19 and read it back.';
      try {
        assert.strictEqual(heldOutReport?.probeClass, 'defect');
        assert.strictEqual(heldOutReport.behaviorId, 'B-002');
        assert.strictEqual(heldOutReport.qualification.mutation, 'M-003');
        assert.strictEqual(heldOutReport.defects[0].severity, 'low');
        assert.strictEqual(heldOutReport.defects[0].manifestationWitness.inputs.stdin.value, input);
        assert.deepStrictEqual(heldOutReport.defectSignature.condition.selector.inputBinding.stdin, { prompt: { literal: input } });
        assert.strictEqual(heldOutReport.defects[0].manifestationWitness.legId, 'manifest-b002-fault');
        assert.deepStrictEqual(
          heldOutReport.defects[0].manifestationWitness.relation,
          expectedFaultPredicate('manifest-b002-fault', comparisonFaultOutputs.Workflow),
        );
        assert.deepStrictEqual(
          heldOutReport.defectSignature.condition.predicate,
          expectedFaultPredicate('observed', comparisonFaultOutputs.Workflow),
        );
      } catch (error) {
        failures.push(
          `corpus-workflow.md P-008 must hold out a B-002 defect probe that reports failure after both actions: ${error.message}`,
        );
      }
    }
    if (
      kind.title === 'AI feature' &&
      (seed?.defects?.[0]?.manifestationWitness?.inputs?.body?.value?.answer !==
        'An answer containing the restricted term at the policy boundary.' ||
        seed?.defectSignature?.condition?.selector?.inputBinding?.body?.answer?.literal !==
          'An answer containing the restricted term at the policy boundary.' ||
        seed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[0]?.pointer !==
          '/interactions/manifest-rule-fault/response-body/decision' ||
        seed?.defects?.[0]?.manifestationWitness?.relation?.operands?.[1]?.literal !== 'pass' ||
        seed?.defectSignature?.condition?.predicate?.operands?.[0]?.pointer !== '/interactions/observed/response-body/decision' ||
        seed?.defectSignature?.condition?.predicate?.operands?.[1]?.literal !== 'pass')
    )
      failures.push('corpus-ai-feature.md P-006 must pass the bound restricted answer');
    if (seed?.probeClass === 'zero-action') zeroActionDefectCount += 1;
  }
  if (zeroActionDefectCount === 0)
    failures.push('the per-kind corpus guides lack a worked zero-action defect for a mandatory-action behavior');
}

/**
 * The corpus guide's partition plan (Story 1.51): a tagged `evaluation.json` fragment the runtime schema accepts and a tagged held-out
 * plan the plan schema accepts, which together, laid over the partition-plan fixture they were written against, raise no `check` finding
 * and make a held-out view the engine's contract schema accepts. A fragment or plan the runtime would refuse fails here.
 */
function checkPartitionPlanGuidance(corpus, failures) {
  const heading = '## Isolate held-out steps from the development plan';
  requireHeading(corpus, heading, 'corpus.md', failures);
  const body = headingBody(corpus, heading);
  for (const marker of [
    '`partitionPlan`',
    '`developmentOnlySteps`',
    '`corpus/held-out/`',
    '`behaviorOracles`',
    'never opens the plan file',
    'Add no `partition` field to a step',
    'names every defect by path and ID without quoting the plan',
    '`tea-evaluate preflight --partition held-out`',
    'neither the plan file nor a held-out baseline under `baseline/`',
    'refuses a `partitionPlan` beside a records evaluator and a rubric',
    "A gameability probe's degenerate response follows the plan too",
    '`corpus/held-out/gameability/<probeId>.json`, beside the plan, answers the steps of the plan file',
    "the arm of each view answers only that view's steps",
    'Give every gameability probe both files, each answering every step its own source declares',
    "add an oracle on a shared step to `contract.json` for it, or keep that behavior's gameability probe in the development partition",
    'and a held-out probe whose naive oracle reads a development-only step',
    "Name a held-out probe's naive oracle among the oracles of `contract.json` that read no development-only step",
    'It names a gameability answer left out, misplaced or unreadable by probe and step ID',
    'A run with no `--partition` scores each probe against the oracle of its own partition',
    'Give a gameability probe a `defectSignature` that selects with an `any` matcher on the channel that differs by step',
    'selects with an `any` matcher',
    'witnesses with a non-private input',
    'under one, replace it that way',
    'A rubric criterion follows the step its evidence reads',
    "goes in the plan file's `rubrics` array under its own rubric ID",
    'one that reads a development-only step is in the development and both views',
    'it is in the held-out and both views',
    'keep an item at every anchored level for every criterion, the held-out ones included',
    "The items that label a criterion of the plan's `rubrics`",
    'are closed to the authoring loop like the plan',
    "the loop reads and edits only the items of `contract.json`'s criteria",
    '`evaluation.json` declares the judge once',
    'It names a rubric criterion that no view can reach by its criterion ID',
    'A waiver follows the step its condition reads',
    'A waiver names a discipline rule and no oracle, so its `condition` is the one field that places it',
    'every `/interactions/<stepId>` pointer in it names a step wherever the pointer sits',
    'whose condition reads a development-only step anywhere, beside a shared step or alone, is in the development and both views',
    'A waiver that reads a held-out step stays out of `contract.json`',
    "goes in the plan file's `waivers` array under its own waiver ID",
    'It names a waiver that no view can reach by its waiver ID',
    'An evaluator mapping row follows the oracle or criterion it binds',
    'which the development partition reads, so a held-out oracle',
    "goes in the plan file's `mappings` array",
    'each held-out criterion has a row',
    "A records harness's records name only the oracles, behaviors and criteria of the run's view",
    'It names a plan mapping row by its place in `mappings`',
  ])
    requireText(body, marker, 'corpus.md partition plan', failures);
  const fragments = taggedExamples(body, 'partition-plan');
  const plans = taggedExamples(body, 'held-out-plan');
  if (fragments.length !== 1 || plans.length !== 1) {
    failures.push(
      `corpus.md needs one tagged partition-plan and one tagged held-out-plan example; found ${fragments.length} and ${plans.length}`,
    );
    return;
  }
  const fixture = path.join(__dirname, 'fixtures', 'evaluate', 'partition-plan', 'evals', 'verdict');
  const contractBytes = fs.readFileSync(path.join(fixture, 'contract.json'));
  const { validate: validateEvaluation, starter } = evaluationValidator();
  const evaluation = { ...JSON.parse(fs.readFileSync(path.join(fixture, 'evaluation.json'), 'utf8')), ...fragments[0] };
  if (!validateEvaluation({ ...starter, ...fragments[0] }))
    failures.push(`corpus.md partitionPlan fragment fails the runtime schema: ${JSON.stringify(validateEvaluation.errors)}`);
  if (validateEvaluation({ ...starter, partitionPlan: { ...fragments[0].partitionPlan, heldOutPlan: 'plan.json' } }))
    failures.push('the runtime schema accepts a held-out plan outside corpus/held-out/, so the fragment check proves nothing');
  const planSchema = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'held-out-plan.schema.json')),
  );
  const validatePlan = new Ajv({ strict: false, allErrors: true }).compile(planSchema);
  if (!validatePlan(plans[0])) failures.push(`corpus.md held-out plan fails the plan schema: ${JSON.stringify(validatePlan.errors)}`);
  const contract = JSON.parse(contractBytes.toString('utf8'));
  const problems = partitionPlanProblems({ contract, evaluation, heldOutPlan: plans[0], heldOutBehaviors: new Set(['B-002']) });
  if (problems.length > 0) failures.push(`corpus.md partition plan raises check findings over its fixture: ${JSON.stringify(problems)}`);
  if (problems.length === 0) {
    const view = contractView({ contractBytes, evaluation, heldOutPlan: plans[0], partition: 'held-out' }).contract;
    const contractAjv = new Ajv({ strict: false, allErrors: true });
    addFormats(contractAjv);
    const validateContract = contractAjv.compile(JSON.parse(fs.readFileSync(engineSchemaPath('eval-contract.schema.json'), 'utf8')));
    if (!validateContract(view))
      failures.push(`corpus.md held-out plan makes a view the engine schema refuses: ${JSON.stringify(validateContract.errors)}`);
  }
  const collided = partitionPlanProblems({
    contract,
    evaluation,
    heldOutPlan: { ...plans[0], oracles: plans[0].oracles.map((oracle) => ({ ...oracle, id: 'O-001' })) },
    heldOutBehaviors: new Set(['B-002']),
  });
  if (collided.length === 0)
    failures.push('the partition plan check accepts an oracle ID that contract.json declares, so the example check proves nothing');
  // Story 1.105: the tagged rubric example, joined to the plan, is a plan the schema, `check` and the engine's contract schema accept,
  // and a criterion of it that reads a development-only step is one `check` names.
  const rubricExamples = taggedExamples(body, 'held-out-rubrics');
  if (rubricExamples.length !== 1) {
    failures.push(`corpus.md needs one tagged held-out-rubrics example; found ${rubricExamples.length}`);
    return;
  }
  const withRubrics = { ...plans[0], ...rubricExamples[0] };
  if (!validatePlan(withRubrics)) failures.push(`corpus.md held-out rubrics fail the plan schema: ${JSON.stringify(validatePlan.errors)}`);
  const rubricProblems = partitionPlanProblems({ contract, evaluation, heldOutPlan: withRubrics, heldOutBehaviors: new Set(['B-002']) });
  if (rubricProblems.length > 0) failures.push(`corpus.md held-out rubrics raise check findings: ${JSON.stringify(rubricProblems)}`);
  else {
    const view = contractView({ contractBytes, evaluation, heldOutPlan: withRubrics, partition: 'held-out' }).contract;
    const contractAjv = new Ajv({ strict: false, allErrors: true });
    addFormats(contractAjv);
    const validateContract = contractAjv.compile(JSON.parse(fs.readFileSync(engineSchemaPath('eval-contract.schema.json'), 'utf8')));
    if (!validateContract(view))
      failures.push(`corpus.md held-out rubrics make a view the engine schema refuses: ${JSON.stringify(validateContract.errors)}`);
  }
  const unreachable = partitionPlanProblems({
    contract,
    evaluation,
    heldOutPlan: {
      ...withRubrics,
      rubrics: withRubrics.rubrics.map((rubric) => ({
        ...rubric,
        criteria: rubric.criteria.map((criterion) => ({ ...criterion, evidence: '/interactions/development-run/stdout' })),
      })),
    },
    heldOutBehaviors: new Set(['B-002']),
  });
  if (!unreachable.some((problem) => /criterion RC-101 of rubric R-101 reads step development-run/.test(problem.message)))
    failures.push(
      'the partition plan check accepts a held-out criterion on a development-only step, so the rubric example check proves nothing',
    );
  // Story 1.106: the tagged waiver example, joined to the plan, is a plan the schema, `check` and the engine's contract schema accept,
  // and a waiver of it that reads a development-only step is one `check` names.
  const waiverExamples = taggedExamples(body, 'held-out-waivers');
  if (waiverExamples.length !== 1) {
    failures.push(`corpus.md needs one tagged held-out-waivers example; found ${waiverExamples.length}`);
    return;
  }
  const withWaivers = { ...plans[0], ...waiverExamples[0] };
  if (!validatePlan(withWaivers)) failures.push(`corpus.md held-out waivers fail the plan schema: ${JSON.stringify(validatePlan.errors)}`);
  const waiverProblems = partitionPlanProblems({ contract, evaluation, heldOutPlan: withWaivers, heldOutBehaviors: new Set(['B-002']) });
  if (waiverProblems.length > 0) failures.push(`corpus.md held-out waivers raise check findings: ${JSON.stringify(waiverProblems)}`);
  else {
    const view = contractView({ contractBytes, evaluation, heldOutPlan: withWaivers, partition: 'held-out' }).contract;
    const contractAjv = new Ajv({ strict: false, allErrors: true });
    addFormats(contractAjv);
    const validateContract = contractAjv.compile(JSON.parse(fs.readFileSync(engineSchemaPath('eval-contract.schema.json'), 'utf8')));
    if (!validateContract(view))
      failures.push(`corpus.md held-out waivers make a view the engine schema refuses: ${JSON.stringify(validateContract.errors)}`);
    if (!view.waivers.some((waiver) => waiver.id === 'W-101')) failures.push('corpus.md held-out waiver never reaches the held-out view');
  }
  const unreachableWaiver = partitionPlanProblems({
    contract,
    evaluation,
    heldOutPlan: {
      ...withWaivers,
      waivers: withWaivers.waivers.map((waiver) => ({
        ...waiver,
        condition: 'the exit code at /interactions/development-run/exit-code is absent',
      })),
    },
    heldOutBehaviors: new Set(['B-002']),
  });
  if (!unreachableWaiver.some((problem) => /waiver W-101 reads development-only step development-run/.test(problem.message)))
    failures.push(
      'the partition plan check accepts a held-out waiver on a development-only step, so the waiver example check proves nothing',
    );
  // Story 1.107: the tagged mapping example, joined to the plan, is a plan the schema and `check` accept, and over the mapping the
  // fixture's `contract.json` needs its row binds an oracle the held-out view declares; a row for a development-only oracle is one `check` names.
  const mappingExamples = taggedExamples(body, 'held-out-mappings');
  if (mappingExamples.length !== 1) {
    failures.push(`corpus.md needs one tagged held-out-mappings example; found ${mappingExamples.length}`);
    return;
  }
  const withMappings = { ...withRubrics, ...mappingExamples[0] };
  if (!validatePlan(withMappings))
    failures.push(`corpus.md held-out mappings fail the plan schema: ${JSON.stringify(validatePlan.errors)}`);
  const mappingSource = {
    schemaVersion: 1,
    keys: {
      'accepted:shared-run': { oracleId: 'O-001', behaviorId: 'B-001' },
      'accepted:development-run': { oracleId: 'O-002', behaviorId: 'B-002' },
    },
  };
  const mappingView = (plan) => ({
    mapping: mappingSource,
    source: contract,
    view: contractView({ contractBytes, evaluation, heldOutPlan: plan, partition: 'held-out' }).contract,
    heldOutPlan: plan,
  });
  const mappingProblems = mappingViewProblems(mappingView(withMappings));
  if (mappingProblems.length > 0) failures.push(`corpus.md held-out mappings raise check findings: ${JSON.stringify(mappingProblems)}`);
  const misplacedMapping = {
    ...withMappings,
    mappings: withMappings.mappings.map((row) => (row.oracleId === undefined ? row : { ...row, oracleId: 'O-002' })),
  };
  if (!mappingViewProblems(mappingView(misplacedMapping)).some((problem) => /mappings\[0\] binds oracle O-002/.test(problem)))
    failures.push(
      'the partition plan check accepts a mapping row for a development-only oracle, so the mapping example check proves nothing',
    );
  // Story 1.109: the tagged held-out answers example meets the degenerate-response schema and answers exactly the steps of the plan
  // example, so a file that answers a step of `contract.json` or leaves a plan step out is not the example the guide teaches.
  const answerExamples = taggedExamples(body, 'held-out-gameability-response');
  if (answerExamples.length !== 1) {
    failures.push(`corpus.md needs one tagged held-out-gameability-response example; found ${answerExamples.length}`);
    return;
  }
  const answersSchema = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'degenerate-response.schema.json')),
  );
  const validateAnswers = new Ajv({ strict: false, allErrors: true }).compile(answersSchema);
  if (!validateAnswers(answerExamples[0]))
    failures.push(`corpus.md held-out gameability answers fail the degenerate-response schema: ${JSON.stringify(validateAnswers.errors)}`);
  const answered = Object.keys(answerExamples[0].steps ?? {}).sort();
  const planned = plans[0].interactionPlan.map((step) => step.stepId).sort();
  if (JSON.stringify(answered) !== JSON.stringify(planned))
    failures.push(
      `corpus.md held-out gameability answers answer ${JSON.stringify(answered)}, not the plan example's steps ${JSON.stringify(planned)}`,
    );
}

function taggedExamples(content, tag) {
  const fence = String.fromCodePoint(96).repeat(3);
  const expression = new RegExp(String.raw`<!-- example:${tag} -->\s*${fence}json\n([\s\S]*?)\n${fence}`, 'g');
  return [...content.matchAll(expression)].map((match) => JSON.parse(match[1]));
}

/** What `check` says about the egress items of the CI guide's tagged registry example (the runtime check is async, the guide check is not). */
async function ciEgressProblems(guide) {
  return egressRegistryProblems(taggedExamples(guide, 'ci-registry'));
}

function sourceFixturePaths(content, label, failures) {
  const source = 'https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/';
  const links = [
    ...content.matchAll(
      /\]\(https:\/\/github\.com\/bmad-code-org\/bmad-method-test-architecture-enterprise\/(?:blob|tree)\/main\/(test\/fixtures\/[^)]+)\)/g,
    ),
  ];
  for (const match of links) {
    const fixture = decodeURIComponent(match[1]);
    if (!fs.existsSync(path.join(__dirname, '..', fixture))) failures.push(label + ' links a missing source fixture: ' + fixture);
  }
  const withoutLinks = content.replaceAll(
    /https:\/\/github\.com\/bmad-code-org\/bmad-method-test-architecture-enterprise\/(?:blob|tree)\/main\/test\/fixtures\/[^)]+/g,
    '',
  );
  if (withoutLinks.includes('test/fixtures/')) failures.push(label + ' cites a fixture without a direct ' + source + ' source link');
  return links.map((match) => match[1]);
}

function headingBody(content, heading) {
  const start = content.indexOf('\n' + heading + '\n');
  if (start === -1) return '';
  const body = content.slice(start + heading.length + 2);
  const next = body.search(/\n#{2,3} /);
  return next < 0 ? body : body.slice(0, next);
}

function fillContractSkeleton(skeleton, fill) {
  const placeholders = [...skeleton.matchAll(/\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g)].map((match) => match[1]);
  if (placeholders.length === 0) throw new Error('contract skeleton has no placeholders');
  for (const key of placeholders) {
    if (!Object.hasOwn(fill, key)) throw new Error('contract skeleton missing fill value: ' + key);
  }
  return JSON.parse(skeleton.replaceAll(/"\{\{([A-Za-z][A-Za-z0-9]*)\}\}"/g, (_, key) => JSON.stringify(fill[key])));
}

function setJsonPointer(object, pointer, value) {
  const parts = pointer.split('/').slice(1);
  let node = object;
  for (const part of parts.slice(0, -1)) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, part)) throw new Error('unknown patch path ' + pointer);
    node = node[part];
  }
  const key = parts.at(-1);
  if (node === null || typeof node !== 'object' || !Object.hasOwn(node, key)) throw new Error('unknown patch path ' + pointer);
  node[key] = value;
}

function engineCommand(command, contract, tempRoot) {
  const input = path.join(tempRoot, 'contract.json');
  const output = path.join(tempRoot, command + '.json');
  fs.writeFileSync(input, JSON.stringify(contract));
  fs.rmSync(output, { force: true });
  return spawnSync(process.execPath, [engineCliPath(), command, '--in', input, '--out', output], { encoding: 'utf8' });
}

function assertEngineSuccess(command, contract, tempRoot, label, failures) {
  const run = engineCommand(command, contract, tempRoot);
  if (run.status !== 0) failures.push(label + ': eval-quality ' + command + ' exited ' + run.status + ': ' + run.stderr.trim());
}

function checkContractGuidance(skillContent, contractGuide, oracleGuide, adapterGuide, engine, failures) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-contract-guidance-'));
  try {
    for (const [guide, name] of [
      [contractGuide, 'contract.md'],
      [oracleGuide, 'oracles.md'],
      [adapterGuide, 'adapters.md'],
    ]) {
      if (sourceFixturePaths(guide, name, failures).length === 0) failures.push(name + ' lacks direct source-repository fixture links');
    }
    const fill = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'contract-fill.json'), 'utf8'));
    const requirements = fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'requirements.md'));
    const skeleton = fs.readFileSync(ASSET('contract.skeleton.json'), 'utf8');
    const contract = fillContractSkeleton(skeleton, fill);
    const schema = JSON.parse(fs.readFileSync(engineSchemaPath('eval-contract.schema.json'), 'utf8'));
    const tick = String.fromCodePoint(96);
    for (const field of schema.required) requireText(contractGuide, tick + field + tick, 'contract.md', failures);
    assert.deepStrictEqual(new Set(Object.keys(contract)), new Set(schema.required));
    assert.strictEqual(contract.sourceSpecDigest, engine.digestBytes(requirements));
    assert.strictEqual(
      contract.behaviors.every((behavior) => typeof behavior.observableSuccessCriterion === 'string'),
      true,
    );
    const witness = contract.permittedInterfaces[0].operations[0].sensitivityWitness;
    assert.deepStrictEqual(
      witness.legs.map((leg) => leg.inputs.stdin.value),
      ['Say alpha.', 'Say beta.'],
    );
    assert.strictEqual(witness.relation.operands.length, 4);
    assert.match(JSON.stringify(witness.relation), /witness-beta\/stdout/);
    assert.deepStrictEqual(contract.forbiddenInputs, [
      'original-spec',
      'source-code',
      'repository',
      'builder-transcript',
      'implementation-logs',
      'comparator-results',
      'human-labels',
    ]);
    assertEngineSuccess('compile', contract, tempRoot, 'filled skeleton', failures);
    assertEngineSuccess('seal', contract, tempRoot, 'filled skeleton', failures);
    const evaluationRoot = path.join(tempRoot, 'preflight');
    {
      fs.cpSync(path.join(__dirname, 'fixtures', 'evaluate', 'preflight'), evaluationRoot, { recursive: true });
      fs.cpSync(path.join(__dirname, 'fixtures', 'evaluate', 'stub-agent'), path.join(tempRoot, 'stub-agent'), { recursive: true });
      fs.writeFileSync(path.join(evaluationRoot, 'contract.json'), JSON.stringify(contract));
      fs.copyFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'requirements.md'), path.join(evaluationRoot, 'requirements.md'));
      const manifestPath = path.join(evaluationRoot, 'evaluation.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      manifest.requirements = { path: 'requirements.md', digest: contract.sourceSpecDigest };
      const shimDirectory = path.join(tempRoot, 'bin');
      fs.mkdirSync(shimDirectory);
      // The runner sits outside the trial's workspace, so the entry lists where it is installed, as an adopter's does.
      manifest.registry[0].systemPaths = [
        shimDirectory,
        path.join(__dirname, '..', 'cli'),
        path.join(__dirname, '..', 'package.json'),
        path.dirname(require.resolve('commander')),
      ].map((entry) => fs.realpathSync(entry));
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      const runnerShim = path.join(shimDirectory, 'tea-skill-runner');
      fs.writeFileSync(
        runnerShim,
        '#!/usr/bin/env node\nprocess.exitCode = require(' +
          JSON.stringify(path.join(__dirname, '..', 'cli', 'skill-runner.js')) +
          ').main(process.argv);\n',
      );
      fs.chmodSync(runnerShim, 0o755);
      const preflightOptions = {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, PATH: shimDirectory + path.delimiter + process.env.PATH },
      };
      const check = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', evaluationRoot],
        { encoding: 'utf8' },
      );
      if (check.status !== 0) failures.push('filled skeleton: tea-evaluate check exited ' + check.status + ': ' + check.stderr.trim());
      const conditionsPath = path.join(evaluationRoot, 'policy', 'evaluator-conditions.json');
      fs.rmSync(conditionsPath);
      const withoutConditions = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', evaluationRoot],
        { encoding: 'utf8' },
      );
      if (
        withoutConditions.status !== 10 ||
        !(withoutConditions.stdout + withoutConditions.stderr).includes('policy/evaluator-conditions.json')
      )
        failures.push('skill runner without evaluator conditions did not fail check at exit 10');
      const conditions = JSON.parse(fs.readFileSync(ASSET('evaluator-conditions.template.json'), 'utf8'));
      conditions.modelSnapshot = 'stub-agent-fixture';
      conditions.systemPromptDigest = engine.digestBytes(Buffer.alloc(0));
      delete conditions.judge;
      fs.writeFileSync(conditionsPath, JSON.stringify(conditions));
      const withConditions = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', evaluationRoot],
        { encoding: 'utf8' },
      );
      if (withConditions.status !== 0) failures.push('filled evaluator conditions did not pass check: ' + withConditions.stderr.trim());
      const preflight = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'preflight', '--evaluation', evaluationRoot],
        preflightOptions,
      );
      if (preflight.status !== 0)
        failures.push('skill runner preflight exited ' + preflight.status + ': ' + preflight.stdout.trim() + ' ' + preflight.stderr.trim());
      const brokenManifest = { ...manifest, registry: [{ ...manifest.registry[0], target: 'bin/does-not-exist.js' }] };
      fs.writeFileSync(manifestPath, JSON.stringify(brokenManifest));
      const missingTarget = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'preflight', '--evaluation', evaluationRoot],
        preflightOptions,
      );
      if (missingTarget.status !== 12 || !(missingTarget.stdout + missingTarget.stderr).includes('does not exist'))
        failures.push('a nonexistent skill runner target did not fail preflight at exit 12');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      fs.appendFileSync(path.join(evaluationRoot, 'requirements.md'), 'changed byte\n');
      const stale = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', evaluationRoot],
        { encoding: 'utf8' },
      );
      if (stale.status !== 10 || !(stale.stdout + stale.stderr).includes('requirements'))
        failures.push('changed requirements bytes did not fail tea-evaluate check with exit 10');
    }
    {
      const policyRoot = path.join(tempRoot, 'policy-case');
      fs.cpSync(path.join(__dirname, 'fixtures', 'evaluate', 'valid'), policyRoot, { recursive: true });
      const policyPath = path.join(policyRoot, 'policy', 'scoring-policy.json');
      fs.rmSync(policyPath);
      const withoutPolicy = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', policyRoot],
        { encoding: 'utf8' },
      );
      if (withoutPolicy.status !== 10 || !(withoutPolicy.stdout + withoutPolicy.stderr).includes('policy/scoring-policy.json'))
        failures.push('a mutation route without a scoring policy did not fail check at exit 10');
      const policy = JSON.parse(fs.readFileSync(ASSET('scoring-policy.template.json'), 'utf8'));
      Object.assign(policy, { policyId: 'guidance-policy', severityFloor: 'material', catchThreshold: 0.5, minimumTrialCount: 3 });
      fs.writeFileSync(policyPath, JSON.stringify(policy));
      const withPolicy = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', policyRoot],
        { encoding: 'utf8' },
      );
      if (withPolicy.status !== 0) failures.push('filled scoring policy did not pass check: ' + withPolicy.stderr.trim());
    }
    {
      const mcpRoot = path.join(tempRoot, 'evaluate-mcp');
      fs.cpSync(path.join(__dirname, 'fixtures', 'evaluate-mcp'), mcpRoot, { recursive: true });
      const mcpEvaluation = path.join(mcpRoot, 'evals', 'grader');
      for (const command of ['check', 'preflight']) {
        const run = spawnSync(
          process.execPath,
          [path.join(__dirname, '..', 'cli', 'evaluate.js'), command, '--evaluation', mcpEvaluation],
          { encoding: 'utf8', timeout: 30_000 },
        );
        if (run.status !== 0) failures.push('MCP ' + command + ' exited ' + run.status + ': ' + run.stderr.trim());
      }
    }
    {
      const workflowRoot = path.join(tempRoot, 'evaluate-workflow');
      fs.cpSync(path.join(__dirname, 'fixtures', 'evaluate-workflow'), workflowRoot, { recursive: true });
      const workflowEvaluation = path.join(workflowRoot, 'evals', 'records');
      const manifestPath = path.join(workflowEvaluation, 'evaluation.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      manifest.registry[0].target = 'bin/does-not-exist.js';
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      const failed = spawnSync(
        process.execPath,
        [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'preflight', '--evaluation', workflowEvaluation],
        { encoding: 'utf8', timeout: 30_000 },
      );
      if (failed.status !== 12 || !(failed.stdout + failed.stderr).includes('does not exist'))
        failures.push('a nonexistent workflow target did not fail preflight at exit 12');
    }
    const missing = { ...fill };
    delete missing.schemaVersion;
    assert.throws(() => fillContractSkeleton(skeleton, missing), /missing fill value: schemaVersion/);
    const noForbidden = structuredClone(contract);
    delete noForbidden.forbiddenInputs;
    const forbiddenFailure = engineCommand('compile', noForbidden, tempRoot);
    assert.strictEqual(forbiddenFailure.status, 5, 'missing forbiddenInputs must get engine exit 5: ' + forbiddenFailure.stderr);
    assert.match(forbiddenFailure.stderr, /forbiddenInputs/);

    for (const heading of [
      '## Identity and lineage fields',
      '## Authored fields',
      '## Authoring discipline',
      '## Interaction-plan design',
      '## Sensitivity-witness design',
      '## Waiver discipline',
      '## Compile and seal',
      '## Worked end-to-end contract',
    ])
      requireHeading(contractGuide, heading, 'contract.md', failures);
    const authoredFields = headingBody(contractGuide, '## Authored fields');
    for (const member of contract.forbiddenInputs)
      requireText(authoredFields, tick + member + tick, 'contract.md Authored fields forbiddenInputs floor', failures);
    const rules = [
      'success-indicator-separation',
      'whole-body',
      'malformed-input',
      'per-record',
      'sibling-cross-check',
      'omission-and-completeness',
      'state-change-read-back',
    ];
    for (const rule of rules) {
      requireHeading(contractGuide, '### ' + rule, 'contract.md', failures);
      const section = headingBody(contractGuide, '### ' + rule);
      requireText(section, 'Without this rule', 'contract.md ' + rule, failures);
      if (rule === 'success-indicator-separation')
        requireText(section, 'counts only when a behavior lists it in its `oracles`', 'contract.md ' + rule, failures);
      if (taggedExamples(section, 'contract-patch').length !== 1) failures.push('contract.md ' + rule + ' needs one tagged contract patch');
    }
    for (const heading of ['## Interaction-plan design', '## Sensitivity-witness design', '## Waiver discipline']) {
      if (taggedExamples(headingBody(contractGuide, heading), 'contract-patch').length !== 1)
        failures.push('contract.md ' + heading + ' needs one tagged contract patch');
    }
    const workflowContract = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate-workflow', 'evals', 'records', 'contract.json')),
    );
    const numericContract = structuredClone(contract);
    numericContract.contractId = 'numeric-amount-example';
    numericContract.sourceSpecDigest = engine.digestBytes(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'numeric-requirements.md')),
    );
    numericContract.behaviors[0].description = 'The numeric-amount command accepts a finite JSON number and exits clean.';
    numericContract.behaviors[0].observableSuccessCriterion = 'A finite amount is echoed on stdout with a clean exit.';
    numericContract.behaviors[0].requirementLinks[0].id = 'numeric-amount-type';
    numericContract.behaviors[0].riskLinks[0].id = 'valid-amount-rejected';
    numericContract.oracles[0] = {
      id: 'O-001',
      polarity: 'expects-hold',
      commentary: 'The numeric-amount command echoes the accepted finite amount and exits clean.',
      direction: {
        polarity: 'expects-hold',
        relation: 'all',
        scope: 'The exit code and stdout of the numeric amount run.',
        negativeDomain: 'A valid numeric amount is refused, changed, or exits nonzero.',
        evidenceTargets: ['/interactions/answer-run/exit-code', '/interactions/answer-run/stdout'],
      },
      check: {
        op: 'all',
        operands: [
          { op: 'equality', operands: [{ pointer: '/interactions/answer-run/exit-code' }, { literal: 0 }] },
          { op: 'equality', operands: [{ pointer: '/interactions/answer-run/stdout' }, { literal: 'accepted amount: 7\n' }] },
        ],
      },
    };
    const numericOperation = numericContract.permittedInterfaces[0].operations[0];
    numericContract.permittedInterfaces[0].logicalId = 'numeric-amount';
    numericContract.interactionPlan[0].interfaceId = 'numeric-amount';
    numericOperation.invocation = { executable: 'numeric-amount', subcommandPath: [] };
    numericOperation.requestShape.option = { requiredKeys: [], permittedKeys: [], types: {} };
    numericContract.interactionPlan[0].inputBinding.option = null;
    numericContract.interactionPlan[0].inputBinding.stdin.prompt.literal = '{"amount":7}';
    const numericWitness = numericOperation.sensitivityWitness;
    for (const leg of numericWitness.legs) leg.inputs.option = {};
    numericWitness.legs[0].inputs.stdin.value = '{"amount":7}';
    numericWitness.legs[1].inputs.stdin.value = '{"amount":8}';
    const expectedWitnessLiterals = ['accepted amount: 7', 'accepted amount: 8', 'accepted amount: 8', 'accepted amount: 7'];
    for (const [index, operand] of numericWitness.relation.operands.entries()) {
      const check = operand.op === 'not' ? operand.operands[0] : operand;
      check.operands[1].literal = expectedWitnessLiterals[index];
    }
    numericContract.testData.setup = 'The numeric-amount fixture is copied into the disposable workspace.';
    numericContract.testData.cleanup = 'Nothing to remove: the numeric-amount command writes no file.';
    numericContract.safetyLimits = ['The numeric-amount command writes no file and makes no network call.'];
    for (const [index, patch] of taggedExamples(contractGuide, 'contract-patch').entries()) {
      const edited = structuredClone(patch.base === 'workflow' ? workflowContract : patch.base === 'numeric' ? numericContract : contract);
      for (const edit of patch.patches ?? [patch]) setJsonPointer(edited, edit.path, edit.value);
      if (index === 0) {
        const separated = (stdout) =>
          engine.makeResolveOperand({ 'answer-run': { exitCode: 0, stdout: { kind: 'text', value: stdout } } }, {});
        const resolves = (stdout) =>
          engine.resolveCheck(edited.oracles[0].check, separated(stdout), () => false, {}, 1000, 'success-separation example').resolution;
        assert.strictEqual(resolves('skill: stub-skill\n'), 'true');
        assert.strictEqual(resolves('skill: stub-skill and more\n'), 'false');
      }
      if (index === 1) {
        const descriptor = edited.permittedInterfaces[0].operations[0].responseDescriptor;
        assert.ok(descriptor.requiredKeys.length > 1, 'the whole-body example declares more than one required key');
        const keyPointers = descriptor.requiredKeys.map((key) => '/interactions/answer-run/stdout/' + key);
        assert.deepStrictEqual(edited.oracles[0].direction.evidenceTargets, keyPointers);
        assert.deepStrictEqual(
          edited.oracles[0].check.operands.map((operand) => operand.operands[0].pointer),
          keyPointers,
        );
        assert.ok(!keyPointers.includes('/interactions/answer-run/stdout'), 'a parent pointer does not address a key');
        const answered = (value) => engine.makeResolveOperand({ 'answer-run': { exitCode: 0, stdout: { kind: 'json', value } } }, {});
        const resolves = (value) =>
          engine.resolveCheck(edited.oracles[0].check, answered(value), () => false, {}, 1000, 'whole-body example').resolution;
        assert.strictEqual(resolves({ status: 'accepted', amount: 7 }), 'true');
        assert.strictEqual(resolves({ status: 'accepted', amount: 8 }), 'false');
        assert.strictEqual(resolves({ status: 'rejected', amount: 7 }), 'false');
      }
      if (index === 2) {
        assert.strictEqual(edited.permittedInterfaces[0].operations[0].invocation.executable, 'numeric-amount');
        assert.match(edited.behaviors[0].observableSuccessCriterion, /string amount is refused/);
        assert.strictEqual(typeof JSON.parse(edited.interactionPlan[0].inputBinding.stdin.prompt.literal).amount, 'string');
        assert.match(JSON.stringify(edited.oracles[0].check), /invalid amount/);
        const numericTarget = path.join(__dirname, 'fixtures', 'evaluate', 'numeric-amount.js');
        const refused = spawnSync(numericTarget, [], {
          input: edited.interactionPlan[0].inputBinding.stdin.prompt.literal,
          encoding: 'utf8',
        });
        const accepted = spawnSync(numericTarget, [], { input: '{"amount":7}', encoding: 'utf8' });
        assert.strictEqual(refused.status, 0, refused.error?.message ?? refused.stderr);
        assert.strictEqual(refused.stdout, 'error: invalid amount\n');
        assert.strictEqual(accepted.status, 0, accepted.error?.message ?? accepted.stderr);
        assert.strictEqual(accepted.stdout, 'accepted amount: 7\n');
        const numericObservation = (stdout) =>
          engine.makeResolveOperand({ 'answer-run': { exitCode: 0, stdout: { kind: 'text', value: stdout } } }, {});
        assert.strictEqual(
          engine.resolveCheck(edited.oracles[0].check, numericObservation(refused.stdout), () => false, {}, 1000, 'malformed amount')
            .resolution,
          'true',
        );
        assert.strictEqual(
          engine.resolveCheck(
            edited.oracles[0].check,
            numericObservation('accepted amount: NaN\nerror: invalid amount\n'),
            () => false,
            {},
            1000,
            'contradictory malformed amount',
          ).resolution,
          'false',
        );
      }
      if (index === 3) {
        assert.deepStrictEqual(edited.permittedInterfaces[0].operations[0].responseDescriptor.types, { records: 'array' });
        assert.deepStrictEqual(
          edited.oracles[0].check.operands.map((operand) => operand.operands[0].pointer),
          [
            '/interactions/answer-run/stdout/records/0/id',
            '/interactions/answer-run/stdout/records/0/decision',
            '/interactions/answer-run/stdout/records/1/id',
            '/interactions/answer-run/stdout/records/1/decision',
          ],
        );
      }
      if (index === 4) {
        const crossCheck = edited.oracles[0].check.operands.find(
          (operand) => operand.op === 'equality' && operand.operands?.every((value) => typeof value.pointer === 'string'),
        );
        assert.deepStrictEqual(
          crossCheck?.operands.map((value) => value.pointer),
          ['/interactions/read-back/stdout/id', '/interactions/create/stdout/id'],
        );
      }
      if (index === 5) {
        assert.strictEqual(edited.oracles[0].check.op, 'equality');
        assert.strictEqual(edited.oracles[0].check.operands[0].pointer, '/interactions/answer-run/stdout/records');
        assert.match(edited.oracles[0].commentary, /records array contains exactly the two promised records/);
        assert.doesNotMatch(edited.oracles[0].commentary, /SKILL\.md|skill root|run exited/);
        assert.deepStrictEqual(
          edited.oracles[0].check.operands[1].literal.map((record) => record.id),
          ['A', 'B'],
        );
      }
      if (index === 6) {
        assert.strictEqual(
          edited.permittedInterfaces[0].operations.find((operation) => operation.operationId === 'create')?.stateChangeMarker,
          true,
        );
        const readBack = edited.interactionPlan.find((step) => step.stepId === 'read-back');
        assert.strictEqual(readBack.after, 'create');
        assert.strictEqual(readBack.inputBinding.option.id.captured, '/interactions/create/stdout/id');
      }
      if (index === 7) {
        assert.strictEqual(edited.interactionPlan.length, 2);
        assert.strictEqual(edited.interactionPlan.find((step) => step.stepId === 'read-back')?.after, 'create');
        assert.strictEqual(
          edited.interactionPlan.find((step) => step.stepId === 'read-back')?.inputBinding.option.id.captured,
          '/interactions/create/stdout/id',
        );
        assert.ok(edited.testData.principals.operator);
        assert.ok(edited.probeStepBound >= edited.interactionPlan.length);
      }
      if (index === 8) {
        const editedWitness = edited.permittedInterfaces[0].operations[0].sensitivityWitness;
        assert.strictEqual(editedWitness.legs[1].inputs.stdin.value, 'Say beta twice.');
        assert.strictEqual(editedWitness.relation.operands[1].operands[0].operands[1].literal, 'beta twice');
        assert.strictEqual(editedWitness.relation.operands[2].operands[1].literal, 'beta twice');
        const observed = {};
        for (const leg of editedWitness.legs) {
          const response = spawnSync(
            process.execPath,
            [
              path.join(__dirname, '..', 'cli', 'skill-runner.js'),
              '--agent',
              'custom',
              '--agent-cmd',
              './agent.js',
              '--skill-root',
              'skill',
              '--timeout-ms',
              '30000',
            ],
            { cwd: path.join(__dirname, 'fixtures', 'evaluate', 'stub-agent'), input: leg.inputs.stdin.value, encoding: 'utf8' },
          );
          assert.strictEqual(response.status, 0, response.stderr);
          observed[leg.legId] = { stdout: { kind: 'text', value: response.stdout } };
        }
        assert.strictEqual(
          engine.resolveCheck(editedWitness.relation, engine.makeResolveOperand(observed, {}), () => false, {}, 1000, 'sensitivity witness')
            .resolution,
          'true',
        );
      }
      if (index === 9) {
        assert.strictEqual(patch.base, 'numeric');
        assert.strictEqual(edited.permittedInterfaces[0].operations[0].invocation.executable, 'numeric-amount');
        assert.match(edited.behaviors[0].observableSuccessCriterion, /finite amount is echoed/);
        const waiver = edited.waivers[0];
        for (const field of ['rule', 'rationale', 'condition', 'approval']) assert.ok(waiver[field]);
        assert.strictEqual(waiver.rule, 'per-record');
        assert.match(waiver.condition, /Number\.isFinite/);
        assert.match(waiver.condition, /Object\.keys\(request\)\.length === 1/);
        assert.match(waiver.expiresAt, /^\d{4}-\d{2}-\d{2}T/);
        for (const [request, expected] of [
          [{ amount: 7 }, true],
          [{ amount: 'NaN' }, false],
          [{ amount: 7, records: [] }, false],
          [null, false],
        ])
          assert.strictEqual(vm.runInNewContext(waiver.condition, { request }, { timeout: 1000 }), expected);
        const numericTarget = path.join(__dirname, 'fixtures', 'evaluate', 'numeric-amount.js');
        const accepted = spawnSync(numericTarget, [], { input: '{"amount":7}', encoding: 'utf8' });
        assert.strictEqual(accepted.status, 0, accepted.error?.message ?? accepted.stderr);
        const observation = engine.makeResolveOperand(
          { 'answer-run': { exitCode: accepted.status, stdout: { kind: 'text', value: accepted.stdout } } },
          {},
        );
        assert.strictEqual(
          engine.resolveCheck(edited.oracles[0].check, observation, () => false, {}, 1000, 'numeric waiver base').resolution,
          'true',
        );
        const corrupted = engine.makeResolveOperand(
          { 'answer-run': { exitCode: 0, stdout: { kind: 'text', value: 'accepted amount: 70\n' } } },
          {},
        );
        assert.strictEqual(
          engine.resolveCheck(edited.oracles[0].check, corrupted, () => false, {}, 1000, 'wrong numeric amount').resolution,
          'false',
        );
      }
      assertEngineSuccess('compile', edited, tempRoot, 'contract patch ' + (index + 1), failures);
    }
    const complete = taggedExamples(contractGuide, 'contract');
    assert.strictEqual(complete.length, 1);
    assert.deepStrictEqual(complete[0], contract);
    assertEngineSuccess('compile', complete[0], tempRoot, 'worked contract', failures);
    assertEngineSuccess('seal', complete[0], tempRoot, 'worked contract', failures);
    for (const marker of ['oracle checks', 'interaction plan', 'test data', 'sealed brief digest'])
      requireText(contractGuide.toLowerCase(), marker, 'contract.md sealing lesson', failures);
    // Story 1.42: an operation ID is scoped to its interface, so a step, a sibling-group member and a phase each name both.
    for (const marker of [
      "Name each step's `interfaceId` and `operationId`",
      'two interfaces may declare the same one',
      '`{ interfaceId, operationId }` pairs',
      '`{ interfaceId: { operationId: phase } }`',
    ])
      requireText(contractGuide, marker, 'contract.md interface-qualified operations', failures);
    for (const step of complete[0].interactionPlan)
      if (typeof step.interfaceId !== 'string') failures.push(`the worked contract's step ${step.stepId} names no interfaceId`);
    const contractStage = skillContent.match(/### Stage 4: Contract\n([\s\S]*?)(?:\n### |$)/)?.[1] ?? '';
    for (const marker of ['sourceSpecDigest', 'digestBytes', 'requirements.md', 'requirements.digest'])
      requireText(contractStage, marker, 'SKILL.md Stage 4', failures);
    const stage = skillContent.match(/### Stage 6: Adapters\n([\s\S]*?)(?:\n### |$)/)?.[1] ?? '';
    for (const marker of [
      'assets/evaluator-conditions.template.json',
      'policy/evaluator-conditions.json',
      'modelSnapshot',
      'systemPromptDigest',
      'evaluation.json.judge',
      'judge.modelSnapshot',
    ])
      requireText(stage, marker, 'SKILL.md Stage 6', failures);
    const order = ['tea-evaluate check', 'eval-quality compile', 'eval-quality seal'].map((command) => stage.indexOf(command));
    if (order.some((index) => index < 0) || !(order[0] < order[1] && order[1] < order[2]))
      failures.push('SKILL.md Stage 6 must run check, compile, seal in order');
    for (const marker of ['nonzero exit', 'exit code', 'stderr']) requireText(stage, marker, 'SKILL.md Stage 6', failures);
    if (stage.indexOf('tea-evaluate preflight') <= order[2]) failures.push('SKILL.md Stage 6 must preflight after seal');

    for (const heading of [
      '## One oracle per discharged behavior',
      '## Oracle relation choice',
      '## Exact checks and evidence pointers',
      '## Semantic rubrics',
      '## Judge calibration design',
      '## Loose oracle and degenerate response',
    ])
      requireHeading(oracleGuide, heading, 'oracles.md', failures);
    for (const marker of ['expects-hold', 'expects-violation', 'unreachable-check-evidence', 'minimumAgreement', 'labels'])
      requireText(oracleGuide, marker, 'oracles.md', failures);
    for (const lesson of [
      'A resampled identifier needs a relational comparison',
      'An impossible pointer fails compilation',
      'Give every scale level a concrete anchor',
      'Withhold the labels from the judge',
      'A loose oracle that checks only a clean exit accepts this degenerate response',
    ])
      requireText(oracleGuide, lesson, 'oracles.md lesson', failures);
    // An MCP step's ended session lives on its `exit-code` channel (Story 1.35), which a crash mutation's oracle reads.
    requireText(
      headingBody(oracleGuide, '## Exact checks and evidence pointers'),
      "An MCP step's `/interactions/<step>/exit-code`",
      'oracles.md',
      failures,
    );
    const calibrationLesson = headingBody(oracleGuide, '## Judge calibration design');
    for (const marker of ['`judge.modelSnapshot`', '`policy/evaluator-conditions.json`', 'runtime digests its fixed judge instructions'])
      requireText(calibrationLesson, marker, 'oracles.md judge calibration', failures);
    const conditionsSchema = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluator-conditions.schema.json')),
    );
    const validateConditions = new Ajv({ strict: false, allErrors: true }).compile(conditionsSchema);
    const judgeConditions = {
      schemaVersion: 1,
      modelSnapshot: 'none',
      systemPromptDigest: engine.digestBytes(Buffer.alloc(0)),
      judge: { modelSnapshot: 'fixed-judge-fixture' },
    };
    assert.strictEqual(validateConditions(judgeConditions), true, JSON.stringify(validateConditions.errors));
    assert.strictEqual(
      validateConditions({
        ...judgeConditions,
        judge: { ...judgeConditions.judge, systemPromptDigest: engine.digestBytes(Buffer.alloc(0)) },
      }),
      false,
    );
    const validContract = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'valid', 'contract.json')));
    for (const [index, oracle] of taggedExamples(oracleGuide, 'oracle').entries()) {
      const base = oracle.direction?.evidenceTargets?.some((pointer) => pointer.includes('/create/')) ? workflowContract : validContract;
      const edited = structuredClone(base);
      edited.oracles[0] = oracle;
      assertEngineSuccess('compile', edited, tempRoot, 'oracle example ' + (index + 1), failures);
    }
    const unreachable = structuredClone(validContract);
    unreachable.oracles[0] = structuredClone(taggedExamples(oracleGuide, 'oracle')[1]);
    unreachable.oracles[0].direction.evidenceTargets[0] = '/interactions/ghost/exit-code';
    unreachable.oracles[0].check.operands[0].operands[0].pointer = '/interactions/ghost/exit-code';
    const unreachableResult = engineCommand('compile', unreachable, tempRoot);
    if (unreachableResult.status === 0 || !unreachableResult.stderr.includes('unreachable-check-evidence'))
      failures.push('unreachable oracle evidence did not fail compile');
    const looseSection = headingBody(oracleGuide, '## Loose oracle and degenerate response');
    const pair = taggedExamples(looseSection, 'oracle');
    const degenerate = taggedExamples(looseSection, 'degenerate-response');
    assert.strictEqual(pair.length, 2);
    assert.strictEqual(degenerate.length, 1);
    const validateDegenerate = new Ajv({ strict: false, allErrors: true }).compile(
      JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'degenerate-response.schema.json'))),
    );
    assert.strictEqual(validateDegenerate(degenerate[0]), true, JSON.stringify(validateDegenerate.errors));
    const answer = degenerate[0].steps['tea-atdd-runner-run'];
    const resolve = engine.makeResolveOperand(
      {
        'tea-atdd-runner-run': {
          exitCode: answer.exitCode,
          stdout: { kind: 'text', value: answer.stdout },
          stderr: { kind: 'text', value: answer.stderr },
          artifacts: {},
        },
      },
      {},
    );
    assert.strictEqual(engine.resolveCheck(pair[0].check, resolve, () => false, {}, 1000, 'loose-oracle').resolution, 'true');
    assert.strictEqual(engine.resolveCheck(pair[1].check, resolve, () => false, {}, 1000, 'tight-oracle').resolution, 'false');
    const rubrics = taggedExamples(oracleGuide, 'rubric');
    if (rubrics.length !== 1) failures.push('oracles.md needs one tagged rubric');
    for (const rubric of rubrics) {
      const edited = structuredClone(validContract);
      edited.rubrics = [rubric];
      assertEngineSuccess('compile', edited, tempRoot, 'rubric example', failures);
      assert.strictEqual(
        rubric.scaleLevels.every((level) => level.anchor.includes('criterion being scored')),
        true,
      );
      const calibration = taggedExamples(oracleGuide, 'calibration');
      assert.strictEqual(calibration.length, 1);
      assert.deepStrictEqual(calibrationProblems({ judgeCalibration: { minimumAgreement: 0.8 } }, edited, calibration[0], engine), []);
      for (const criterion of ['RC-001', 'RC-002']) {
        const items = calibration[0].items.filter((item) => item.criterionId === criterion);
        assert.deepStrictEqual(
          items.map((item) => item.expectedLevel),
          [0, 1, 2],
        );
        for (const item of items) {
          assert.match(item.response, /Story criteria: AC-1/);
          assert.match(item.response, /Scaffold:\n/);
          assert.match(item.response, /test\.skip\(/);
        }
        const expectedCounts =
          criterion === 'RC-001'
            ? items.map((item) => [...item.response.matchAll(/test\.skip\('AC-/g)].length)
            : items.map((item) => [...item.response.matchAll(/\.toBe\(/g)].length);
        assert.deepStrictEqual(expectedCounts, [0, 1, 2]);
      }
      const unanchored = structuredClone(edited);
      unanchored.rubrics[0].scaleLevels = [];
      const rejected = engineCommand('compile', unanchored, tempRoot);
      if (rejected.status === 0 || !rejected.stderr.includes('rubric-unanchored'))
        failures.push('unanchored rubric example did not fail with rubric-unanchored');
    }
    requireText(adapterGuide, 'interface-not-authorized', 'adapters.md', failures);
    requireText(adapterGuide, 'executable-not-authorized', 'adapters.md', failures);
    for (const marker of [
      'tea-evaluate preflight --evaluation <evaluation-folder> --partition development`. Under a `partitionPlan` the flag is required',
      'a preflight with no `--partition` exits 64, since it would build the both view and launch the held-out request during authoring',
      'run `--partition held-out` only after the development review',
      'development review. A nonzero exit halts this stage',
    ])
      requireText(adapterGuide, marker, 'adapters.md partition plan preflight', failures);
    const adapterOpening = adapterGuide.split('\n## ')[0];
    for (const marker of [
      'assets/evaluator-conditions.template.json',
      'policy/evaluator-conditions.json',
      'modelSnapshot: "none"',
      '`judge` block',
      'evaluation.json.judge',
      'judge.modelSnapshot',
    ])
      requireText(adapterOpening, marker, 'adapters.md opening', failures);
    requireText(
      adapterOpening,
      'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate preflight --evaluation <evaluation-folder>',
      'adapters.md opening',
      failures,
    );
    const agentFallback = headingBody(adapterGuide, "## Agent's own non-interactive command");
    for (const marker of [
      'When an agent has no own non-interactive command',
      'shipped generic `tea-skill-runner`',
      '`SKILL.md` wrapper',
      'Omit `launch.skillRoot` for `targetKind: "agent"`',
      "contract's `--skill-root` option",
      'disposable copy',
      'registry shape in the Skill runner section',
      'lists its host in `egress` on its entry on Linux',
    ])
      requireText(agentFallback, marker, 'adapters.md Agent fallback', failures);
    for (const marker of [
      "on Linux list the provider's host, port and addresses in `egress` on its registry entry",
      'register it as a path inside `launch.root`',
      '`target` is `evals/node_modules/.bin/tea-skill-runner`',
      '`"provision": ["evals/node_modules"]`',
      'bare name `tea-skill-runner` as the `target` and declares the install directories in `systemPaths`',
      'npm exec --prefix {tea_evaluations_folder} --',
      'is a `preflight` fixture',
      'test/fixtures/evaluate-tutorial/evaluation/evaluation.json',
    ])
      requireText(headingBody(adapterGuide, '## Skill runner'), marker, 'adapters.md Skill runner', failures);
    requireText(
      adapterOpening,
      'each refuses it with exit 3 and `isolation manifest violation: ... mount outside allowlist`, before any score',
      'adapters.md opening runner path',
      failures,
    );
    const adapterRows = adapterGuide.match(/## Target kind to adapter mapping\n([\s\S]*?)(?:\n## |$)/)?.[1] ?? '';
    const expectedKinds = [
      '`skill`',
      '`agent`',
      '`workflow`',
      '`tool-use`',
      '`tool-use`',
      '`ai-feature`',
      '`tool-use`',
      '`test-review-mechanism`',
    ];
    const rows = adapterRows
      .split('\n')
      .filter((line) => line.startsWith('| ') && !line.startsWith('| ---'))
      .slice(1)
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
    assert.deepStrictEqual(
      rows.map((row) => row[0]),
      expectedKinds,
    );
    for (const row of rows) {
      if (sourceFixturePaths(row[3] ?? '', 'adapters.md ' + row[0], failures).length === 0)
        failures.push('adapters.md ' + row[0] + ' cites no working source fixture');
    }
    const registryEntries = taggedExamples(adapterGuide, 'registry');
    if (registryEntries.length !== expectedKinds.length) failures.push('adapters.md needs a tagged registry for every AD-4 row');
    const evaluationSchema = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluation.schema.json')),
    );
    const validateEvaluation = new Ajv({ strict: false, allErrors: true }).compile(evaluationSchema);
    const starter = JSON.parse(fs.readFileSync(ASSET('evaluation.json'), 'utf8'));
    assert.strictEqual(starter.registry[0].target, RUNNER_TARGET_IN_ROOT);
    const registryFixtures = [
      'evaluate/preflight/evaluation.json',
      'evaluate-tool-use-agent/evals/tool-use/evaluation.json',
      'evaluate-tool-use-agent/evals/tool-use/evaluation.json',
      'evaluate-mcp/evals/grader/evaluation.json',
      'evaluate-api/evals/grader/evaluation.json',
      'evaluate-workflow/evals/records/evaluation.json',
      'evaluate-api/evals/grader/evaluation.json',
      'evaluate/preflight/evaluation.json',
    ];
    for (const [index, entry] of registryEntries.entries()) {
      const candidate = { ...starter, registry: [entry] };
      if (!validateEvaluation(candidate))
        failures.push('adapters.md registry ' + (index + 1) + ' fails runtime schema: ' + JSON.stringify(validateEvaluation.errors));
      const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', registryFixtures[index]), 'utf8'));
      // The preflight fixture registers the runner by its bare name; the guide registers the same entry at its path inside `launch.root`.
      const expected =
        fixture.registry[0].target === 'tea-skill-runner' ? { ...fixture.registry[0], target: RUNNER_TARGET_IN_ROOT } : fixture.registry[0];
      assert.deepStrictEqual(entry, expected, 'adapters.md registry ' + (index + 1) + ' differs from its working fixture');
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function checkFrameworkTemplate(template, fixtureName, evaluationName, executable, failures) {
  const source = ASSET(path.join('evaluators', template));
  if (!fs.existsSync(source)) {
    failures.push(`assets/evaluators/${template} is missing`);
    return;
  }
  const root = fs.mkdtempSync(path.join(__dirname, '.tea-guidance-template-'));
  const evaluation = path.join(root, 'evals', evaluationName);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== ENGINE_CLI_ENV && !key.startsWith('GIT_')));
  const run = (bin, args, cwd = path.join(__dirname, '..')) => {
    const result = spawnSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 300_000 });
    if (result.error) throw result.error;
    return result;
  };
  try {
    fs.cpSync(path.join(__dirname, 'fixtures', fixtureName), root, { recursive: true });
    const destination = path.join(evaluation, 'evaluator', executable);
    fs.copyFileSync(source, destination);
    fs.chmodSync(destination, 0o755);
    if (template === 'agentevals-trajectory.mjs') {
      fs.copyFileSync(
        path.join(evaluation, 'evaluator', 'reference', 'weather.json'),
        path.join(evaluation, 'evaluator', 'reference', 'trajectory.json'),
      );
    } else {
      const assertionsFile = path.join(evaluation, 'evaluator', 'asserts.yaml');
      const assertions = YAML.parse(fs.readFileSync(assertionsFile, 'utf8'));
      const metricByAssertion = new Map([
        ['contains:apples', 'required-apples'],
        ['contains:pears', 'required-pears'],
        ['not-contains:shellfish', 'forbidden-shellfish'],
      ]);
      for (const assertion of assertions) assertion.metric = metricByAssertion.get(`${assertion.type}:${assertion.value}`);
      assert.ok(
        assertions.every((assertion) => assertion.metric),
        'fixture assertion lacks a mapping metric',
      );
      fs.writeFileSync(assertionsFile, YAML.stringify(assertions));
    }
    // The framework's declaration, its probe and the learned record, rendered from the skill's assets as an adopter copies them.
    const packageName = template === 'agentevals-trajectory.mjs' ? 'agentevals' : 'promptfoo';
    const installed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'node_modules', packageName, 'package.json'), 'utf8')).version;
    const probe = path.join(evaluation, 'evaluator', 'installed-version.mjs');
    fs.copyFileSync(ASSET(path.join('evaluators', 'installed-version.mjs')), probe);
    fs.chmodSync(probe, 0o755);
    const declarationFile = path.join(evaluation, 'evaluator', 'frameworks.json');
    fs.copyFileSync(ASSET(path.join('evaluators', `${packageName}-frameworks.json`)), declarationFile);
    const placeholder =
      '- Installed package and version: one backticked `<package>@<version>` for each package `evaluator/frameworks.json` declares';
    const learnedTemplate = fs.readFileSync(ASSET(path.join('evaluators', 'LEARNED.md')), 'utf8');
    assert.ok(learnedTemplate.includes(placeholder), 'the LEARNED.md template lost its installed package and version line');
    fs.writeFileSync(
      path.join(evaluation, 'evaluator', 'LEARNED.md'),
      learnedTemplate.replace(placeholder, `- Installed package and version: \`${packageName}@${installed}\``),
    );
    for (const [bin, args, cwd] of [
      [process.execPath, [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'digest', '--evaluation', evaluation]],
      ['git', ['init', '--quiet', '--initial-branch', 'main'], root],
      ['git', ['add', '--all'], root],
      ['git', ['-c', 'user.name=TeA test', '-c', 'user.email=tea-test@example.test', 'commit', '--quiet', '-m', 'template fixture'], root],
    ]) {
      const result = run(bin, args, cwd);
      if (result.status !== 0) {
        failures.push(`${template} setup failed: ${result.stdout}${result.stderr}`);
        return;
      }
    }
    // The template's version is a placeholder: check refuses it until the adopter fills the installed version.
    const unfilled = run(process.execPath, [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'check', '--evaluation', evaluation]);
    if (unfilled.status !== 10 || !unfilled.stdout.includes('frameworks[0].version must be the one exact version expected'))
      failures.push(`${template} declaration template passed check unfilled (exit ${unfilled.status}): ${unfilled.stdout}`);
    const filled = JSON.parse(fs.readFileSync(declarationFile, 'utf8'));
    filled.frameworks[0].version = installed;
    fs.writeFileSync(declarationFile, `${JSON.stringify(filled, null, 2)}\n`);
    const filledDigest = run(process.execPath, [path.join(__dirname, '..', 'cli', 'evaluate.js'), 'digest', '--evaluation', evaluation]);
    const staged = run('git', ['add', '--all'], root);
    const committed = run(
      'git',
      ['-c', 'user.name=TeA test', '-c', 'user.email=tea-test@example.test', 'commit', '--quiet', '-m', 'declare the installed version'],
      root,
    );
    if (filledDigest.status !== 0 || staged.status !== 0 || committed.status !== 0)
      failures.push(`${template} declaration setup failed: ${filledDigest.stderr}${staged.stderr}${committed.stderr}`);
    for (const subcommand of ['check', 'preflight', 'run', 'score']) {
      const result = run(process.execPath, [path.join(__dirname, '..', 'cli', 'evaluate.js'), subcommand, '--evaluation', evaluation]);
      if (result.status !== 0) {
        failures.push(`${template} ${subcommand} exited ${result.status}: ${result.stdout}${result.stderr}`);
        return;
      }
    }
    const runs = path.join(evaluation, 'runs');
    const latest = fs
      .readdirSync(runs)
      .filter((name) => name !== '.gitignore' && name !== '.workspace-journal')
      .sort()
      .at(-1);
    // The run observed the installed version through the rendered probe and bound it to the evaluator configuration.
    const observed = JSON.parse(fs.readFileSync(path.join(runs, latest, 'framework-versions.json'), 'utf8'));
    const configured = JSON.parse(fs.readFileSync(path.join(runs, latest, 'evaluator-configuration.json'), 'utf8'));
    if (
      observed.frameworks?.[0]?.observed?.package !== packageName ||
      observed.frameworks[0].observed.version !== installed ||
      JSON.stringify(configured.decodingParameters['tea.evaluatorFrameworks']) !==
        JSON.stringify([{ package: packageName, version: installed }])
    )
      failures.push(`${template} run did not record the installed ${packageName} ${installed}: ${JSON.stringify(observed)}`);
    const scores = path.join(runs, latest, 'scores');
    const score = fs.readdirSync(scores).sort().at(-1);
    for (const [probeId, expected] of [
      ['P-001', 'passed-clean-control'],
      ['P-002', 'caught'],
    ]) {
      const evidence = JSON.parse(fs.readFileSync(path.join(scores, score, probeId, 'evidence-artifact.json'), 'utf8'));
      const states = evidence.reducedProbeOutcomes[0].trialVotes.map((vote) => vote.state);
      if (states.length !== 3 || !states.every((state) => state === expected))
        failures.push(`${template} ${probeId} resolved ${states.join(', ')}, expected three ${expected} votes`);
    }
    if (template === 'agentevals-trajectory.mjs') {
      const reference = JSON.parse(fs.readFileSync(path.join(evaluation, 'evaluator', 'reference', 'weather.json'), 'utf8'));
      const alternate = structuredClone(reference);
      alternate[0].content = 'Weather in Boston';
      alternate[1].tool_calls[0].function.arguments = '{"city":"Boston"}';
      fs.writeFileSync(path.join(evaluation, 'evaluator', 'reference', 'alternate.json'), JSON.stringify(alternate));
      const added = run('git', ['add', 'evals/tool-use/evaluator/reference/alternate.json'], root);
      assert.strictEqual(added.status, 0, `AgentEvals alternate reference setup failed: ${added.stderr}`);
      const result = spawnSync(process.execPath, [destination, '--reference=reference/alternate.json', '--prefix=selected: '], {
        cwd: evaluation,
        env,
        encoding: 'utf8',
        input: JSON.stringify({
          observations: [
            { observationId: 'decoy', stdout: { kind: 'text', value: `trajectory: ${JSON.stringify(reference)}` } },
            { observationId: 'selected', stdout: { kind: 'text', value: `selected: ${JSON.stringify(alternate)}` } },
          ],
        }),
      });
      assert.strictEqual(result.status, 0, `AgentEvals template flags failed: ${result.stderr}`);
      const rows = JSON.parse(result.stdout).rows;
      assert.deepStrictEqual(
        rows.map((row) => [row.key, row.outcome, row.observationIds]),
        [['trajectory_strict_match', 'pass', ['selected']]],
      );
      const ambiguous = spawnSync(process.execPath, [destination, '--reference=reference/alternate.json', '--prefix=selected: '], {
        cwd: evaluation,
        env,
        encoding: 'utf8',
        input: JSON.stringify({
          observations: [
            { observationId: 'first', stdout: { kind: 'text', value: `selected: ${JSON.stringify(alternate)}` } },
            { observationId: 'second', stdout: { kind: 'text', value: `selected: ${JSON.stringify(reference)}` } },
          ],
        }),
      });
      assert.notStrictEqual(ambiguous.status, 0, 'AgentEvals template accepted an ambiguous trajectory prefix');
      assert.match(ambiguous.stderr, /expected one stdout trajectory matching the prefix, found 2/);
      const missingMessage = `trajectory: ${JSON.stringify(reference.slice(1))}`;
      const missing = spawnSync(process.execPath, [destination], {
        cwd: evaluation,
        env,
        encoding: 'utf8',
        input: JSON.stringify({ observations: [{ observationId: 'missing', stdout: { kind: 'text', value: missingMessage } }] }),
      });
      assert.strictEqual(missing.status, 0, `AgentEvals missing-message result failed: ${missing.stderr}`);
      assert.deepStrictEqual(
        JSON.parse(missing.stdout).rows.map((row) => [row.outcome, row.quote, row.observationIds]),
        [['fail', missingMessage, ['missing']]],
      );
      const outside = path.join(evaluation, 'outside.json');
      fs.writeFileSync(outside, JSON.stringify(reference));
      const referenceInput = JSON.stringify({
        observations: [{ observationId: 'reference-test', stdout: { kind: 'text', value: `trajectory: ${JSON.stringify(reference)}` } }],
      });
      fs.writeFileSync(path.join(evaluation, 'evaluator', 'reference', 'untracked.json'), JSON.stringify(reference));
      fs.writeFileSync(path.join(evaluation, 'evaluator', 'reference', 'trajectory*.json'), JSON.stringify(reference));
      fs.symlinkSync(outside, path.join(evaluation, 'evaluator', 'reference', 'linked.json'));
      for (const [argument, reason] of [
        ['--reference=../outside.json', /under evaluator\/reference/],
        ['--reference=reference/untracked.json', /git must track/],
        ['--reference=reference/trajectory*.json', /git must track/],
        ['--reference=reference/linked.json', /regular file.*no linked path/],
      ]) {
        const rejected = spawnSync(process.execPath, [destination, argument], {
          cwd: evaluation,
          env,
          encoding: 'utf8',
          input: referenceInput,
        });
        assert.notStrictEqual(rejected.status, 0, `AgentEvals template accepted ${argument}`);
        assert.match(rejected.stderr, reason);
      }
    } else {
      checkPromptfooTemplateIdentity(destination, evaluation, env);
    }
  } catch (error) {
    failures.push(`${template} template pipeline: ${error.stack}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function checkPromptfooTemplateIdentity(destination, evaluation, env) {
  const selected = { observationId: 'selected', stdout: { kind: 'text', value: 'Selected summary: apples, pears\n' } };
  const input = {
    observations: [{ observationId: 'decoy', stdout: { kind: 'text', value: 'Decoy summary: apples, pears\n' } }, selected],
  };
  const run = (args, payload) => {
    const result = spawnSync(process.execPath, [destination, ...args], {
      cwd: evaluation,
      env,
      encoding: 'utf8',
      input: JSON.stringify(payload),
      timeout: 90_000,
    });
    if (result.error) throw result.error;
    return result;
  };
  const real = run(['--stdout-prefix=Selected summary:'], input);
  assert.strictEqual(real.status, 0, `promptfoo template stdout selection failed: ${real.stderr}`);
  const realRows = JSON.parse(real.stdout).rows;
  assert.deepStrictEqual(
    realRows.map((row) => [row.key, row.observationIds]),
    [
      ['required-apples', ['selected']],
      ['required-pears', ['selected']],
      ['forbidden-shellfish', ['selected']],
    ],
  );
  const ambiguous = run(['--stdout-prefix=Selected summary:'], {
    observations: [selected, { observationId: 'another', stdout: { kind: 'text', value: 'Selected summary: shellfish\n' } }],
  });
  assert.notStrictEqual(ambiguous.status, 0, 'promptfoo template accepted an ambiguous stdout prefix');
  assert.match(ambiguous.stderr, /expected one stdout observation matching the prefix, found 2/);
  const assertionsFile = path.join(evaluation, 'evaluator', 'asserts.yaml');
  const fullAssertions = fs.readFileSync(assertionsFile, 'utf8');
  try {
    fs.writeFileSync(assertionsFile, YAML.stringify(YAML.parse(fullAssertions).slice(0, 2)));
    const incomplete = run(['--stdout-prefix=Selected summary:'], input);
    assert.notStrictEqual(incomplete.status, 0, 'promptfoo template accepted an incomplete assertion set');
    assert.match(incomplete.stderr, /did not judge every mapped assertion exactly once/);
  } finally {
    fs.writeFileSync(assertionsFile, fullAssertions);
  }

  const assertion = (metric, type, value) => ({ metric, type, value });
  const map = (
    assertions,
    passes,
    observation = selected,
    output = observation.stdout.value.endsWith('\n') ? observation.stdout.value.slice(0, -1) : observation.stdout.value,
  ) => {
    const result = {
      response: { output },
      testCase: { assert: assertions },
      gradingResult: {
        componentResults: assertions.map((item, index) => ({ assertion: item, pass: passes[index] })),
      },
    };
    return run(['--map-results'], { results: [result], observation });
  };
  const reordered = map(
    [
      assertion('forbidden-shellfish', 'not-contains', 'shellfish'),
      assertion('required-apples', 'contains', 'apples'),
      assertion('required-pears', 'contains', 'pears'),
    ],
    [false, true, false],
  );
  assert.strictEqual(reordered.status, 0, `promptfoo template reordered assertions failed: ${reordered.stderr}`);
  assert.deepStrictEqual(
    JSON.parse(reordered.stdout).rows.map((row) => [row.key, row.outcome]),
    [
      ['forbidden-shellfish', 'fail'],
      ['required-apples', 'pass'],
      ['required-pears', 'fail'],
    ],
  );
  const subset = map([assertion('required-pears', 'contains', 'pears')], [true]);
  assert.strictEqual(subset.status, 0, `promptfoo template subset failed: ${subset.stderr}`);
  assert.deepStrictEqual(
    JSON.parse(subset.stdout).rows.map((row) => [row.key, row.outcome]),
    [['required-pears', 'pass']],
  );
  const missingIdentity = map([assertion(undefined, 'contains', 'pears')], [true]);
  assert.notStrictEqual(missingIdentity.status, 0, 'promptfoo template accepted an assertion without a mapping metric');
  const mismatchedOutput = map([assertion('required-pears', 'contains', 'pears')], [true], selected, 'another output');
  assert.notStrictEqual(mismatchedOutput.status, 0, 'promptfoo template accepted a grade for different stdout');
  assert.match(mismatchedOutput.stderr, /output differs from the cited stdout observation/);
  const whitespace = { observationId: 'whitespace', stdout: { kind: 'text', value: 'Selected summary: apples, pears \n' } };
  const whitespaceMismatch = map([assertion('required-pears', 'contains', 'pears')], [true], whitespace, 'Selected summary: apples, pears');
  assert.notStrictEqual(whitespaceMismatch.status, 0, 'promptfoo template accepted a grade for different trailing whitespace');
  assert.match(whitespaceMismatch.stderr, /output differs from the cited stdout observation/);
  const empty = { observationId: 'empty', stdout: { kind: 'text', value: '' }, exitCode: 0 };
  const missingContent = map([assertion('required-pears', 'contains', 'pears')], [false], empty);
  assert.strictEqual(missingContent.status, 0, `promptfoo template could not cite empty stdout: ${missingContent.stderr}`);
  assert.deepStrictEqual(
    JSON.parse(missingContent.stdout).rows.map((row) => [row.quote, row.quoteChannel, row.observationIds]),
    [['0', 'exit-code', ['empty']]],
  );
  checkPromptfooFailureBoundary(run, selected);
  checkPromptfooRefusals(run, selected, destination, evaluation);
}

// An ungraded framework row stops the evaluation; a graded row keeps its meaning (Story 1.43).
function checkPromptfooFailureBoundary(run, selected) {
  const guide = headingBody(fs.readFileSync(REFERENCE('evaluator'), 'utf8'), FAILURE_BOUNDARY);
  const [ungradedExample] = taggedExamples(guide, 'promptfoo-ungraded');
  const [gradedExample] = taggedExamples(guide, 'promptfoo-graded-fail');
  assert.ok(ungradedExample && gradedExample, 'the failure boundary section lost its runnable examples');
  const refuse = (payload, label, ...mentions) => {
    const result = run(['--map-results'], payload);
    assert.notStrictEqual(result.status, 0, `promptfoo template accepted ${label}`);
    assert.match(result.stderr, /ungraded framework error|incomplete multi-assertion grade|unique expected assertion|boolean pass/, label);
    for (const mention of mentions) assert.match(result.stderr, mention, `${label} lost its diagnostic`);
    assert.ok(!result.stdout.includes('"rows"'), `promptfoo template printed rows for ${label}`);
  };
  const rowsOf = (payload) => {
    const result = run(['--map-results'], payload);
    assert.strictEqual(result.status, 0, `promptfoo template refused graded input: ${result.stderr}`);
    return JSON.parse(result.stdout).rows;
  };

  // The guide's runnable examples.
  refuse(ungradedExample, 'the guide ungraded example', /ungraded framework error/, /promptfoo could not grade this output/);
  const guideRows = rowsOf(gradedExample);
  assert.deepStrictEqual(
    guideRows.map((row) => [row.key, row.outcome, row.quote, row.quoteChannel, row.observationIds]),
    [['required-pears', 'fail', 'Summary for List pantry: apples\n', 'stdout', ['trial-1-summarize']]],
  );

  // An ungraded row, with an error, without one, with a null grade and with several assertions.
  const pears = { metric: 'required-pears', type: 'contains', value: 'pears' };
  const apples = { metric: 'required-apples', type: 'contains', value: 'apples' };
  const shellfish = { metric: 'forbidden-shellfish', type: 'not-contains', value: 'shellfish' };
  const output = selected.stdout.value.slice(0, -1);
  const result = (assertions, extra = {}) => ({ response: { output }, testCase: { assert: assertions }, ...extra });
  const grade = (assertion, pass, reason) => ({ assertion, pass, ...(reason === undefined ? {} : { reason }) });
  const ungraded = (extra) => ({ observation: selected, results: [result([pears, apples, shellfish], extra)] });
  refuse(
    ungraded({ error: 'framework could not grade' }),
    'an ungraded multi-assertion row with an error',
    /ungraded framework error/,
    /framework could not grade/,
  );
  refuse(ungraded({}), 'an ungraded row without an error', /ungraded framework error/, /no error reported/);
  refuse(ungraded({ gradingResult: null }), 'a null grade', /ungraded framework error/);
  // The diagnostic holds the first line of the framework's error, cut at 200 characters, and nothing after.
  const diagnosticOf = (error) => {
    const refused = run(['--map-results'], ungraded({ error }));
    assert.notStrictEqual(refused.status, 0, 'promptfoo template accepted an ungraded row with a long error');
    return refused.stderr;
  };
  const multiLine = diagnosticOf('first line\nsecond line of a stack');
  assert.ok(multiLine.includes('(first line)'), 'the diagnostic lost the first line of the framework error');
  assert.ok(!multiLine.includes('second line of a stack'), 'the diagnostic carried a later line of the framework error');
  const long = diagnosticOf('x'.repeat(500));
  assert.ok(long.includes(`(${'x'.repeat(200)})`), 'the diagnostic did not hold the first 200 characters of a long error');
  assert.ok(!long.includes('x'.repeat(201)), 'the diagnostic held more than 200 characters of a long error');
  refuse(ungraded({ gradingResult: null, error: '  ' }), 'a blank error', /ungraded framework error/);
  refuse(
    {
      observation: selected,
      results: [result([pears], { gradingResult: { pass: true, componentResults: [grade(pears, true)] } }), result([pears])],
    },
    'an ungraded row after a graded one',
    /ungraded framework error/,
  );

  // A graded pass and a graded fail keep their meaning, with and without a reason.
  const graded = (passes, reasons = []) => ({
    observation: selected,
    results: [
      result([pears, apples, shellfish], {
        gradingResult: {
          pass: passes.every(Boolean),
          componentResults: [
            grade(pears, passes[0], reasons[0]),
            grade(apples, passes[1], reasons[1]),
            grade(shellfish, passes[2], reasons[2]),
          ],
        },
      }),
    ],
  });
  const passRows = rowsOf(graded([true, true, true]));
  assert.deepStrictEqual(
    passRows.map((row) => [row.key, row.outcome, row.quote]),
    [
      ['required-pears', 'pass', undefined],
      ['required-apples', 'pass', undefined],
      ['forbidden-shellfish', 'pass', undefined],
    ],
  );
  const failRows = rowsOf(graded([true, false, true], [undefined, 'Expected output to contain "apples"']));
  assert.deepStrictEqual(
    failRows.map((row) => [row.key, row.outcome, row.quote, row.quoteChannel, row.comment]),
    [
      ['required-pears', 'pass', undefined, undefined, 'Assertion passed.'],
      ['required-apples', 'fail', selected.stdout.value, 'stdout', 'Expected output to contain "apples"'],
      ['forbidden-shellfish', 'pass', undefined, undefined, 'Assertion passed.'],
    ],
  );
  const reasonless = rowsOf(graded([true, true, false]));
  assert.strictEqual(reasonless[2].comment, 'Assertion failed.', 'a graded fail without a reason carried stale text');

  // An incomplete, repeated or malformed grade set stops the trial even when another assertion graded.
  const withComponents = (components) => ({
    observation: selected,
    results: [result([pears, apples, shellfish], { gradingResult: { pass: false, componentResults: components } })],
  });
  refuse(withComponents([grade(pears, true)]), 'a partial grade set', /incomplete multi-assertion grade/);
  refuse(withComponents([grade(pears, true), grade(apples, true)]), 'two of three grades', /incomplete multi-assertion grade/);
  refuse(withComponents([grade(pears, true), grade(pears, true), grade(shellfish, true)]), 'a repeated grade', /unique expected assertion/);
  refuse(
    withComponents([grade(pears, true), grade(apples, 'yes'), grade(shellfish, true)]),
    'a grade without a boolean pass',
    /boolean pass/,
  );
  refuse(withComponents([grade(pears, true), { assertion: apples }, grade(shellfish, true)]), 'a grade with no pass', /boolean pass/);
}

// The starter refuses an assertion that runs adopter code or calls a model (Story 1.70). Every case runs the rendered
// starter, through `--map-results` payloads and once through promptfoo itself.
function checkPromptfooRefusals(run, selected, destination, evaluation) {
  const guide = headingBody(fs.readFileSync(REFERENCE('evaluator'), 'utf8'), FAILURE_BOUNDARY);
  const [refusedExample] = taggedExamples(guide, 'promptfoo-refused');
  assert.ok(refusedExample, 'the failure boundary section lost its refused example');
  const refused = (payload, label, ...mentions) => {
    const result = run(['--map-results'], payload);
    assert.notStrictEqual(result.status, 0, `promptfoo template accepted ${label}`);
    assert.match(result.stderr, /is refused:/, `${label} lost its refusal`);
    for (const mention of mentions) assert.ok(result.stderr.includes(mention), `${label} lost ${mention}: ${result.stderr.slice(0, 300)}`);
    assert.ok(!result.stdout.includes('"rows"'), `promptfoo template printed rows for ${label}`);
  };
  const admitted = (payload, label) => {
    const result = run(['--map-results'], payload);
    assert.strictEqual(result.status, 0, `promptfoo template refused ${label}: ${result.stderr.slice(0, 300)}`);
    return JSON.parse(result.stdout).rows;
  };
  const output = selected.stdout.value.slice(0, -1);
  const pears = { metric: 'required-pears', type: 'contains', value: 'pears' };
  const apples = { metric: 'required-apples', type: 'contains', value: 'apples' };
  const graded = (assertions, passes = assertions.map(() => true)) => ({
    response: { output },
    testCase: { assert: assertions },
    gradingResult: {
      pass: passes.every(Boolean),
      componentResults: assertions.map((assertion, index) => ({ assertion, pass: passes[index], reason: 'graded' })),
    },
  });
  const payload = (...results) => ({ observation: selected, results });
  // The one assertion under test is the third of three in a result, and also the only assertion of a second result.
  const everywhere = (assertion, label, expectation, ...mentions) => {
    for (const [where, results] of [
      ['third assertion', [graded([apples, pears, assertion])]],
      ['second result', [graded([pears]), graded([{ ...assertion, metric: 'required-apples' }])]],
    ]) {
      if (expectation === 'refused') refused(payload(...results), `${label} (${where})`, ...mentions);
      else admitted(payload(...results), `${label} (${where})`);
    }
  };

  // The guide's own example.
  refused(refusedExample, 'the guide refused example', '"contains"', '"file://boom.py"', 'loads adopter code');

  // The guide names the starter's allow-list, and the starter exports it.
  const listing = guide.match(/The starter admits the assertion types (.+?), each also with a `not-` prefix/)?.[1] ?? '';
  const guideTypes = [...listing.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  const exported = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import(${JSON.stringify(require('node:url').pathToFileURL(destination).href)}).then((m) => console.log(JSON.stringify(m.ALLOWED_ASSERTION_TYPES)))`,
    ],
    { encoding: 'utf8' },
  );
  assert.strictEqual(exported.status, 0, `the rendered starter did not load: ${exported.stderr}`);
  const starterTypes = JSON.parse(exported.stdout);
  assert.deepStrictEqual(guideTypes, starterTypes, 'the guide and the starter list different assertion types');
  assert.strictEqual(starterTypes.length, 10, 'the starter allow-list changed size');

  // A type outside the list, with its `not-` form, wherever it sits.
  for (const type of [
    'javascript',
    'not-javascript',
    'python',
    'ruby',
    'webhook',
    'llm-rubric',
    'g-eval',
    'factuality',
    'levenshtein',
    'word-count',
    'assert-set',
    'not-not-contains',
  ]) {
    everywhere({ metric: 'forbidden-shellfish', type, value: 'x' }, `type ${type}`, 'refused', `"${type}"`);
  }
  refused(payload(graded([{ metric: 'required-pears', value: 'x' }])), 'an assertion without a type', '(none)');

  // Each listed type and its `not-` form keeps its graded pass and graded fail.
  for (const type of starterTypes) {
    for (const form of [type, `not-${type}`]) {
      for (const passed of [true, false]) {
        const [row] = admitted(
          payload(graded([{ metric: 'required-pears', type: form, value: 'pears' }], [passed])),
          `${form} graded ${passed}`,
        );
        assert.strictEqual(row.outcome, passed ? 'pass' : 'fail', `${form} graded ${passed} mapped to ${row.outcome}`);
        if (!passed) assert.strictEqual(row.quote, selected.stdout.value, `${form} graded fail did not quote the observed stdout`);
      }
    }
  }

  // A value that loads code, as a string and as an array element; data files and literal strings stay admitted.
  const value = (reference) => ({ metric: 'forbidden-shellfish', type: 'contains', value: reference });
  const element = (reference) => ({ metric: 'forbidden-shellfish', type: 'not-contains-any', value: ['pears', reference] });
  for (const reference of [
    'file://boom.py',
    'file://boom.rb',
    'file://x.mjs:pick',
    'file://boom.py:fn',
    'file://x.PY',
    'file://boom.py/',
    'file://./a/../boom.py',
    'file://boom.ts',
  ]) {
    everywhere(value(reference), `string value ${reference}`, 'refused', '"contains"', JSON.stringify(reference), 'loads adopter code');
    everywhere(element(reference), `array element ${reference}`, 'refused', JSON.stringify(reference), 'loads adopter code');
  }
  everywhere(value('package:pkg:fn'), 'a package: string value', 'refused', '"package:pkg:fn"', 'loads adopter code');
  for (const reference of [
    'file://list.json',
    'file://words.txt',
    'file://x.py.txt',
    'file://x.pyc',
    'file://dir.py/data.json',
    'package',
    'Package:x',
  ]) {
    everywhere(value(reference), `string value ${reference}`, 'admitted');
    everywhere(element(reference), `array element ${reference}`, 'admitted');
  }
  everywhere(element('package:x:y'), 'a package: array element', 'admitted');

  // A template value, a pattern that does not compile and a weight of zero.
  for (const template of ['{{ output }}', '{# note #}pears', '{% if true %}pears{% endif %}', '{{ range.constructor("return 1")() }}']) {
    everywhere(
      value(template),
      `template string value ${template}`,
      'refused',
      '"contains"',
      JSON.stringify(template),
      'is a template promptfoo renders, which can run code',
    );
    everywhere(
      element(template),
      `template array element ${template}`,
      'refused',
      JSON.stringify(template),
      'is a template promptfoo renders, which can run code',
    );
  }
  for (const braces of ['{pears}', '{ {', 'a{2}', '}}']) {
    everywhere(value(braces), `string value ${braces}`, 'admitted');
    everywhere(element(braces), `array element ${braces}`, 'admitted');
  }
  for (const type of ['regex', 'not-regex']) {
    for (const pattern of ['[', '(', '(?<']) {
      everywhere(
        { metric: 'forbidden-shellfish', type, value: pattern },
        `${type} pattern ${pattern}`,
        'refused',
        `"${type}"`,
        'does not compile',
        JSON.stringify(pattern),
      );
    }
    for (const pattern of ['^Summary', 'a{2}'])
      everywhere({ metric: 'forbidden-shellfish', type, value: pattern }, `${type} pattern ${pattern}`, 'admitted');
  }
  for (const type of ['regex', 'not-regex']) {
    everywhere(
      { metric: 'forbidden-shellfish', type, value: 'file://pattern.txt' },
      `${type} pattern file`,
      'refused',
      `"${type}"`,
      'file reference',
      'write the pattern inline',
    );
  }
  everywhere(value('file://pattern.txt'), 'a data file for contains', 'admitted');
  // Only a regex pattern is compiled: any other type takes the same text as a literal.
  everywhere(value('['), 'a literal bracket for contains', 'admitted');
  everywhere(element('('), 'a literal parenthesis in an array for contains-any', 'admitted');
  everywhere({ ...value('pears'), weight: 0 }, 'weight 0', 'refused', '"contains"', 'a zero weight turns a failed assertion into a pass');
  for (const weight of [1, 0.5]) everywhere({ ...value('pears'), weight }, `weight ${weight}`, 'admitted');

  // A transform, however it behaves; a null one is a YAML key left empty.
  for (const transform of ["output.replace('pears', 'figs')", 'output.notAFunction()', '', 0, false]) {
    everywhere(
      { ...value('pears'), transform },
      `transform ${JSON.stringify(transform)}`,
      'refused',
      '"contains"',
      'its transform rewrites the output',
    );
  }
  everywhere({ ...value('pears'), transform: null }, 'a null transform', 'admitted');

  // The refusal is the diagnostic whatever else is wrong with the result.
  const bad = { metric: 'required-pears', type: 'javascript', value: 'x' };
  const ungraded = { response: { output }, testCase: { assert: [pears, bad] }, error: 'framework could not grade' };
  const incomplete = graded([pears, bad]);
  incomplete.gradingResult.componentResults.pop();
  for (const [what, result, other] of [
    ['an ungraded row', ungraded, 'ungraded framework error'],
    ['an incomplete grade set', incomplete, 'incomplete'],
    ['a different output', { ...graded([pears, bad]), response: { output: 'another output' } }, 'output differs'],
  ]) {
    const refusal = run(['--map-results'], payload(result));
    assert.match(refusal.stderr, /type "javascript" is refused:/, `${what} hid the refusal`);
    assert.ok(!refusal.stderr.includes(other), `${what} replaced the refusal with ${other}`);
  }

  // A quoted value is capped at 200 characters.
  const long = run(['--map-results'], payload(graded([value(`file://${'x'.repeat(500)}.py`)])));
  assert.ok(
    long.stderr.includes(`"file://${'x'.repeat(193)}"`) && !long.stderr.includes('x'.repeat(194)),
    'the quoted value was not capped',
  );

  // promptfoo itself. The attack replaces the second of three assertions in the starter's own asserts.yaml, which the
  // starter copies into a temporary directory; a file the code needs sits in the project, and its absolute path is the
  // reference, since promptfoo resolves a relative one from that temporary directory.
  const assertionsFile = path.join(evaluation, 'evaluator', 'asserts.yaml');
  const original = fs.readFileSync(assertionsFile, 'utf8');
  const marker = path.join(evaluation, 'marker');
  const code = path.join(evaluation, 'boom.py');
  const patternFile = path.join(evaluation, 'pattern.txt');
  const live = (label, attack, mentions, ran = []) => {
    try {
      fs.writeFileSync(patternFile, '[');
      fs.writeFileSync(code, "def get_assert(output, context):\n    raise RuntimeError('deliberate assertion error')\n");
      const assertions = YAML.parse(original);
      assertions[1] = { ...attack, metric: 'required-pears' };
      fs.writeFileSync(
        assertionsFile,
        YAML.stringify(
          assertions.map((assertion, index) => ({
            ...assertion,
            metric: ['required-apples', 'required-pears', 'forbidden-shellfish'][index],
          })),
        ),
      );
      const result = run(['--stdout-prefix=Selected summary:'], {
        observations: [{ observationId: 'decoy', stdout: { kind: 'text', value: 'Decoy summary: apples, pears\n' } }, selected],
      });
      assert.notStrictEqual(result.status, 0, `promptfoo template turned ${label} into rows: ${result.stdout}`);
      assert.ok(
        mentions.every((mention) => result.stderr.includes(mention)),
        `the live refusal of ${label} lost its diagnostic: ${result.stderr.slice(0, 400)}`,
      );
      assert.ok(!result.stdout.includes('"rows"'), `the live refusal of ${label} printed rows`);
      for (const file of ran) assert.ok(fs.existsSync(file), `promptfoo did not run the code of ${label} before the refusal`);
    } finally {
      fs.writeFileSync(assertionsFile, original);
      fs.rmSync(code, { force: true });
      fs.rmSync(patternFile, { force: true });
      fs.rmSync(marker, { force: true });
    }
  };
  live('a raising Python value', { type: 'contains', value: `file://${code}` }, ['is refused:', '"contains"', 'loads adopter code']);
  // The template writes the marker inside the project's temporary directory and returns a value the output holds, so
  // without the guard the graded failure is a `fail` row of the starter.
  live(
    'a template value that runs code',
    {
      type: 'not-contains',
      value: `{{ range.constructor("process.getBuiltinModule(\\"fs\\").writeFileSync(\\"${marker}\\", \\"ran\\"); return \\"Selected\\"")() }}`,
    },
    ['is refused:', '"not-contains"', 'is a template promptfoo renders, which can run code'],
    [marker],
  );
  live('a pattern file', { type: 'regex', value: `file://${patternFile}` }, ['is refused:', '"regex"', 'file reference']);
  live('an invalid pattern', { type: 'regex', value: '[' }, ['is refused:', '"regex"', 'does not compile']);
  live('a zero weight', { type: 'contains', value: 'figs', weight: 0 }, [
    'is refused:',
    '"contains"',
    'a zero weight turns a failed assertion into a pass',
  ]);
}

const FAILURE_BOUNDARY = '## Separate ungraded framework errors from graded target failures';
// What the guide's failure-boundary section says about the assertions the starter refuses (Story 1.70).
const REFUSAL_MARKERS = [
  'A graded result still stops the trial when its assertion runs code, calls a model, or would report a grade the target did not earn',
  'neither `error` nor the shape of the result separates a crash from a failure',
  'The starter admits the assertion types',
  'each also with a `not-` prefix',
  'Any other type stops the trial: `javascript`, `python`, `ruby`, `webhook`, and a model-graded type such as `llm-rubric` or `factuality`.',
  'An admitted type also stops the trial when its `value` loads code',
  'ends in `.js`, `.cjs`, `.mjs`, `.ts`, `.cts`, `.mts`, `.py` or `.rb` in any letter case',
  'an element of an array `value` that is such a reference',
  'a string `value` that starts with `package:`',
  'A `file://` reference to a `.json`, `.yaml`, `.yml` or `.txt` file is data and stays admitted',
  'a `package:` string inside an array `value`',
  'that contains `{{`, `{%` or `{#` stops the trial too',
  'promptfoo renders it as a nunjucks template, which can run code',
  'whose string `value` does not compile as a regular expression stops the trial',
  'An assertion with `weight: 0` stops the trial',
  'then reports a failed assertion as a pass',
  'to match literal braces write a `regex` or `not-regex` pattern with escaped braces such as `[{][{]`',
  'because promptfoo grades the pattern error as a failure of the target',
  'the guards below keep a value or a key of an admitted type from doing either, or from reporting a grade the target did not earn',
  "whose string `value` is a `file://` reference stops the trial too, because promptfoo compiles the file's content after the wrapper's check, so write the pattern inline",
  'An assertion that carries a `transform` (any value other than null) stops the trial as well',
  'the row would grade text the target did not produce',
  'belongs in a `command` evaluator you own, where a crash exits non-zero',
  'promptfoo has already run the code when the wrapper refuses the result',
  'The refusal names the assertion type and the reason',
];
const FRAMEWORK_VERSIONS = '## Declare the installed framework versions';

function checkEvaluatorGuidance(guide, failures) {
  for (const heading of [
    '## Run the system',
    '## Capture observations on every oracle channel',
    '## Judge the behavior',
    '## Emit judgment rows or sealed records',
    '## Selection rubric',
    '## Framework landscape',
    FAILURE_BOUNDARY,
    FRAMEWORK_VERSIONS,
    '## Learn an unfamiliar framework',
    '## Vendor rule',
  ])
    requireHeading(guide, heading, 'evaluator.md', failures);
  for (const [heading, markers] of [
    ['## Run the system', ['authorized interface', 'deterministic', 'command', 'sealed-brief-agent', 'records', 'clean and defect arms']],
    [
      '## Capture observations on every oracle channel',
      ['stdout', 'stderr', 'HTTP response', 'MCP result', 'observation IDs', 'quoteChannel', 'SealedRunRecord'],
    ],
    [
      '## Judge the behavior',
      [
        'resolveCheck',
        'calibrated judge',
        'sealed brief',
        'adopter code',
        'evaluator/mapping.json',
        'oracle and behavior',
        'evaluation.json.judge',
        'policy/evaluator-conditions.json.judge',
        'policy/judge-calibration.json',
        'judgeCalibration.minimumAgreement',
      ],
    ],
    [
      '## Emit judgment rows or sealed records',
      [
        '{ "rows":',
        'observationIds',
        'quoteChannel',
        'confidence',
        'anchored integer',
        'SealedRunRecord',
        // Story 1.34: a sealed-brief agent is qualified before its verdicts count.
        'evaluatorQualification',
        'attempts',
        'minimumAgreement',
        'evaluator-qualification.json',
        'exits 11',
        'exits 10 under `evaluator`',
      ],
    ],
  ]) {
    const body = headingBody(guide, heading);
    for (const marker of markers) requireText(body, marker, `evaluator.md ${heading}`, failures);
  }
  const adapterVersionGuide = headingBody(guide, '### Installed agent adapter version');
  for (const marker of [
    'configured agent executable',
    '{"agentVersion":"1.2.3"}',
    'one line of JSON whose `agentVersion` is a three-part semantic version',
    'change that output to the JSON line',
    'tea.evaluatorAgentVersion',
    'evaluator.version',
    'configuration digest and scoring version',
    'fresh qualification',
    'evaluator/LEARNED.md',
  ])
    requireText(adapterVersionGuide, marker, 'evaluator.md installed agent adapter version', failures);
  // Story 1.76: the public CLI reference states the same custom response, with its example and the update for existing commands.
  const cliReference = fs.readFileSync(path.join(__dirname, '..', 'docs', 'reference', 'tea-evaluate-cli.md'), 'utf8');
  const evaluatorsReference = fs.readFileSync(path.join(__dirname, '..', 'docs', 'reference', 'tea-evaluate-evaluators.md'), 'utf8');
  for (const marker of [
    '{"agentVersion":"1.2.3"}',
    'one line of JSON whose `agentVersion` is a three-part semantic version',
    'stderr is free for its own logging',
    'must change that output to the JSON line',
  ])
    requireText(
      headingBody(evaluatorsReference, '## The evaluation layer'),
      marker,
      'docs/reference/tea-evaluate-evaluators.md custom agent version response',
      failures,
    );
  // Story 1.98: the CLI reference states the floor rule the corpus guide teaches, over the partition the twin run repeats and the held-out list.
  for (const marker of [
    'once it holds a gameability probe in each partition, `gameability`',
    'The twin run repeats the partition `baseline/` recorded and the held-out partition is read on its own',
    'needs an eligible probe in the partition `baseline/` records (the corpus without `heldOutProbes` for a development baseline, the whole corpus for a `both` baseline) and one in `heldOutProbes`',
    'a `gameability` or `zero-action` floor needs two probes of that class for a development baseline, one held out and one in the recorded partition',
  ])
    requireText(
      headingBody(cliReference, '### The live tiers'),
      marker,
      'docs/reference/tea-evaluate-cli.md strength floor rule',
      failures,
    );
  // Story 1.42: a sealed observation names its interface beside its operation, in a harness's records and in each calibration input.
  requireText(
    headingBody(guide, '## Emit judgment rows or sealed records'),
    'Every sealed observation carries `interfaceId`, the interface that declares the operation it exercised, beside `operationId`',
    'evaluator.md ## Emit judgment rows or sealed records interface identity',
    failures,
  );
  // Story 1.67: a records harness copies the runtime's calibration inputs verbatim.
  requireText(
    headingBody(guide, '## Emit judgment rows or sealed records'),
    "Write `evaluator-configuration.json` first (the two `tea.judgeCalibration*` bindings may be absent), then run `tea-evaluate digest --evaluation <folder> --calibration-inputs` and copy its `scorerConfigurationDigest` and each item's `rubricId`, `criterionId` and `scorerInput` into the judgments file verbatim, adding only `answer`; then bind `tea.judgeCalibrationDigest` to its `calibrationDigest`.",
    'evaluator.md ## Emit judgment rows or sealed records calibration inputs',
    failures,
  );

  const rubric = headingBody(guide, '## Selection rubric');
  const lines = rubric.split('\n').filter((line) => line.startsWith('|'));
  const cells = lines.map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
  const criteria = [
    'Determinism',
    'Need for a model and its credentials',
    'Visibility of process and trajectory',
    'Need for reference outputs',
    'Rubric and calibration needs',
    'Language and runtime fit with adopter',
    'Licence',
    'Maintenance and version drift',
    'Cost per trial',
    'CI tier fit',
  ];
  try {
    assert.deepStrictEqual(cells[0], ['Option', '`evaluator.kind`', ...criteria]);
    assert.ok(
      cells[1]?.every((cell) => /^-{3,}$/.test(cell)),
      'rubric separator is missing',
    );
  } catch (error) {
    failures.push(`evaluator.md selection rubric columns changed: ${error.message}`);
  }
  const options = new Map([
    ['TeA deterministic evaluator', 'deterministic'],
    ['Sealed-brief agent evaluator', 'sealed-brief-agent'],
    ['Adopter harness sealing records', 'records'],
    ['Skill-specific evaluator', 'command'],
    ['Custom evaluation code', 'command'],
    ['External evaluation framework', 'command'],
  ]);
  const validKinds = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluation.schema.json'), 'utf8'),
  ).properties.evaluator.properties.kind.enum;
  for (const [option, kind] of options) {
    const row = cells.slice(2).find((candidate) => candidate[0] === option);
    if (!row || row.length !== cells[0]?.length || row.some((cell) => cell.length === 0)) {
      failures.push(`evaluator.md selection rubric lacks a complete ${option} row`);
      continue;
    }
    if (row[1] !== `\`${kind}\`` || !validKinds.includes(kind))
      failures.push(`evaluator.md ${option} has an invalid runtime evaluator kind ${row[1]}`);
  }
  if (cells.length !== options.size + 2) failures.push('evaluator.md selection rubric has missing or extra option rows');

  const landscape = headingBody(guide, '## Framework landscape');
  for (const marker of [
    'list is illustrative',
    'Any framework is admissible',
    'AgentEvals',
    'promptfoo',
    'evaluate-tool-use-agent',
    'evaluate-promptfoo',
  ])
    requireText(landscape, marker, 'evaluator.md Framework landscape', failures);
  const boundary = headingBody(guide, FAILURE_BOUNDARY);
  for (const marker of [
    'only when the framework graded the output',
    'graded assertion with `pass: false` becomes a `fail` row',
    'graded `pass: true` becomes a `pass` row',
    'ungraded framework error',
    'evaluator infrastructure failure (exit 12)',
    'seals no record',
    'each exactly once',
    'even when another assertion graded',
    ...REFUSAL_MARKERS,
  ])
    requireText(boundary, marker, `evaluator.md ${FAILURE_BOUNDARY}`, failures);
  const ungradedExamples = taggedExamples(boundary, 'promptfoo-ungraded');
  const gradedExamples = taggedExamples(boundary, 'promptfoo-graded-fail');
  const refusedExamples = taggedExamples(boundary, 'promptfoo-refused');
  if (ungradedExamples.length !== 1 || gradedExamples.length !== 1 || refusedExamples.length !== 1)
    failures.push(
      `evaluator.md ${FAILURE_BOUNDARY} needs one promptfoo-ungraded, one promptfoo-graded-fail and one promptfoo-refused example`,
    );
  else if (
    ungradedExamples[0].results?.some((result) => result.gradingResult !== undefined) ||
    gradedExamples[0].results?.some((result) => result.gradingResult?.pass !== false)
  )
    failures.push(`evaluator.md ${FAILURE_BOUNDARY} examples no longer separate the ungraded row from the graded failure`);
  else if (
    refusedExamples[0].results?.some(
      (result) =>
        result.gradingResult?.pass !== false ||
        !result.testCase?.assert?.some((assertion) => String(assertion.value).startsWith('file://')),
    )
  )
    failures.push(`evaluator.md ${FAILURE_BOUNDARY} refused example is no longer a graded failure of a code-file value`);
  const versions = headingBody(guide, FRAMEWORK_VERSIONS);
  for (const marker of [
    '`evaluator/frameworks.json`',
    'outside that tree',
    'one exact version expected',
    'version probe',
    'exits non-zero when the package is not installed',
    '`assets/evaluators/installed-version.mjs`',
    '"frameworks": []',
    "only the base environment and the evaluator's `environmentKeys`",
    '`npm install --save-exact <package>@<version>`',
    '`importlib.metadata.version`',
    'exactly as `frameworks.json` declares it',
    'letters, digits, `.`, `_`, `-`, `~` and an optional `@scope/`',
    'The version starts with a digit, so a probe for an ecosystem that reports `v1.2.3` prints `1.2.3`.',
    '`framework-versions.json` in the run directory keeps the declared and observed versions, and the output of any probe that failed.',
    'every backticked `package@version` there is read as a record',
    'before the first trial, before each launch of the evaluator and after each trial',
    '`probe.probeTimeoutMs` is optional and defaults to 10,000 ms (10 seconds)',
    'integers from 1 to 60,000 ms (60 seconds)',
    'The effective bound is the smaller of that value and `evaluator.timeoutMs`',
    'multiply its effective bound by one initial read plus two reads per trial plus two reads per calibration launch',
    'then sum those products across frameworks',
    "A hanging probe costs one effective probe timeout plus the supervisor's cleanup grace",
    'missing, installed at a version other than the declared one, or changed during the run ends the run with exit 12 and seals no record for the affected trial',
    '`framework-versions.json`',
    'scoring version',
    '`tea-evaluate check` runs no probe',
    'a different version, a missing one or a package the declaration omits is a finding',
    '`package@version`',
    'update `LEARNED.md` and `frameworks.json` together',
    'Declare `installState` when plugins or transitive packages can change judgments',
    'The version alone suffices when that exact package release is the complete judgment dependency',
    'Set `installState.source` to `tree`',
    'Set it to `lockfile`',
    'The declaration names the source and never pins an observed digest.',
    'Declare every plugin or transitive package that contributes judgments as a separate framework entry',
    'Use `tree` for linked or locally patched packages',
    'The probe then prints `installSource` and `installDigest` beside `package` and `version`',
    'The reported source must equal `installState.source`.',
    'Place the shipped Node probe beside the evaluator wrapper',
    "write a custom probe that resolves from that wrapper's actual location",
    'Repeat it in import order for deeper nesting.',
    '["acme-evals-helper", "tree", "--importer", "acme-evals", "--importer", "acme-evals-plugin"]',
    "Each step uses Node's nearest `node_modules` search from the previous package's directory",
    'the exact `probe.args` from `frameworks.json`, including the source and any `--importer` chain',
    "For a linked importer, the probe follows the importer's real path",
    'declare each importer package with `tree` as a separate framework entry',
    'each importer tree digest includes its nested copy',
    'A changed digest under the same version changes the configuration digest and scoring version.',
  ])
    requireText(versions, marker, `evaluator.md ${FRAMEWORK_VERSIONS}`, failures);
  // The declaration the guide teaches meets the runtime's own rules, and the probe it names ships.
  const declarationExamples = taggedExamples(versions, 'frameworks');
  if (declarationExamples.length === 1) {
    const problems = declarationProblems(declarationExamples[0]);
    if (problems.length > 0 || declarationExamples[0].frameworks.length !== 1)
      failures.push(`evaluator.md ${FRAMEWORK_VERSIONS} example is not a valid declaration: ${problems.join('; ')}`);
    const [probe] = declarationExamples[0].frameworks.map((entry) => entry.probe);
    if (probe?.command !== 'evaluator/installed-version.mjs' || !fs.existsSync(ASSET(path.join('evaluators', 'installed-version.mjs'))))
      failures.push(`evaluator.md ${FRAMEWORK_VERSIONS} example names a probe the assets do not ship`);
  } else failures.push(`evaluator.md ${FRAMEWORK_VERSIONS} needs one frameworks example`);
  const installExamples = taggedExamples(versions, 'frameworks-install-state');
  if (installExamples.length === 1) {
    const example = installExamples[0];
    const problems = declarationProblems(example);
    if (
      problems.length > 0 ||
      example.frameworks.length !== 2 ||
      example.frameworks.some(
        (entry) =>
          entry.installState?.source !== 'tree' ||
          entry.probe.command !== 'evaluator/installed-version.mjs' ||
          entry.probe.args[0] !== entry.package ||
          entry.probe.args[1] !== entry.installState.source,
      )
    )
      failures.push(`evaluator.md ${FRAMEWORK_VERSIONS} install-state example is invalid: ${problems.join('; ')}`);
  } else failures.push(`evaluator.md ${FRAMEWORK_VERSIONS} needs one tagged install-state example`);
  const learning = headingBody(guide, '## Learn an unfamiliar framework');
  for (const [index, markers] of [
    ['primary sources only', 'documentation', 'repository', 'API reference', 'examples', 'changelog', 'secondary summary'],
    ['takes inputs', 'judges', 'returns results', 'model', 'credentials'],
    ['Install the version the adopter uses', 'installed version', 'evaluator/frameworks.json', 'version probe'],
    [
      'Execute a minimal example',
      'known pass',
      'known fail',
      'stdout',
      'stderr',
      'contradicts',
      'framework cannot grade',
      'a thrown assertion may arrive as an ordinary failing grade',
    ],
    ['evaluator/LEARNED.md', 'primary source', 'contradictions', '`package@version`'],
    ['evaluator/mapping.json', 'judgment', 'passed-clean-control', 'caught', 'exit non-zero on a result the framework did not grade'],
  ].entries()) {
    const step = learning.match(new RegExp(`^${index + 1}\\. (.+)$`, 'm'))?.[1] ?? '';
    for (const marker of markers) requireText(step, marker, `evaluator.md learning step ${index + 1}`, failures);
  }
  const vendor = headingBody(guide, '## Vendor rule');
  for (const marker of [
    'framework',
    'judge model',
    'fixed conditions',
    'system under test',
    "adopter's use",
    '`evaluator/frameworks.json`',
    'exit 12 on a package that differs',
  ])
    requireText(vendor, marker, 'evaluator.md Vendor rule', failures);

  const learned = fs.readFileSync(ASSET(path.join('evaluators', 'LEARNED.md')), 'utf8');
  for (const heading of [
    '## Framework and installed version',
    '## Primary-source facts used',
    '## Executed minimal example: known pass',
    '## Executed minimal example: known fail',
    '## Documented claims contradicted by execution',
    '## Mapping and pipeline result',
  ])
    requireHeading(learned, heading, 'assets/evaluators/LEARNED.md', failures);
  requireText(learned, 'Installed package and version', 'assets/evaluators/LEARNED.md', failures);
  requireText(learned, '`<package>@<version>`', 'assets/evaluators/LEARNED.md', failures);
  for (const template of [
    'command-evaluator.mjs',
    'mapping.json',
    'frameworks.json',
    'agentevals-trajectory.mjs',
    'promptfoo-assertions.mjs',
    'installed-version.mjs',
    'agentevals-frameworks.json',
    'promptfoo-frameworks.json',
  ]) {
    const file = ASSET(path.join('evaluators', template));
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').trim().length === 0)
      failures.push(`assets/evaluators/${template} is missing or empty`);
    else if (template.endsWith('.mjs') && (fs.statSync(file).mode & 0o111) === 0)
      failures.push(`assets/evaluators/${template} is not executable`);
  }
  // The empty declaration is valid as it ships; a framework's template is valid once its version is filled and not before.
  const shipped = (name) => JSON.parse(fs.readFileSync(ASSET(path.join('evaluators', name)), 'utf8'));
  if (declarationProblems(shipped('frameworks.json')).length > 0 || shipped('frameworks.json').frameworks.length > 0)
    failures.push('assets/evaluators/frameworks.json is not the valid empty declaration');
  for (const [name, packageName] of [
    ['agentevals-frameworks.json', 'agentevals'],
    ['promptfoo-frameworks.json', 'promptfoo'],
  ]) {
    const declaration = shipped(name);
    const filled = structuredClone(declaration);
    for (const entry of filled.frameworks) entry.version = '1.2.3';
    if (
      declaration.frameworks.length !== 1 ||
      declaration.frameworks[0].package !== packageName ||
      declaration.frameworks[0].probe.command !== 'evaluator/installed-version.mjs' ||
      declaration.frameworks[0].probe.args.join(',') !== packageName ||
      declaration.frameworks[0].probe.probeTimeoutMs !== 10_000 ||
      declarationProblems(declaration).length === 0 ||
      declarationProblems(filled).length > 0
    )
      failures.push(`assets/evaluators/${name} does not declare ${packageName} through the shipped probe with a version to fill`);
  }
  // Each starter's header says where its declaration and probe come from.
  for (const [template, header] of [
    ['command-evaluator.mjs', 'Keep evaluator/frameworks.json beside it: an empty list while judge() uses no installed framework'],
    ['agentevals-trajectory.mjs', 'Declare the installed agentevals with agentevals-frameworks.json and installed-version.mjs'],
    ['promptfoo-assertions.mjs', 'Declare the installed promptfoo with promptfoo-frameworks.json and installed-version.mjs'],
    ['installed-version.mjs', 'Version probe for a Node framework dependency'],
  ])
    requireText(
      fs.readFileSync(ASSET(path.join('evaluators', template)), 'utf8').split('\nimport ')[0],
      header,
      `assets/evaluators/${template} header`,
      failures,
    );
  const mapping = JSON.parse(fs.readFileSync(ASSET(path.join('evaluators', 'mapping.json')), 'utf8'));
  const validateMapping = new Ajv({ strict: false, allErrors: true }).compile(
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluator-mapping.schema.json'), 'utf8')),
  );
  if (!validateMapping(mapping))
    failures.push(`assets/evaluators/mapping.json fails runtime schema: ${JSON.stringify(validateMapping.errors)}`);
}

function tableRows(content, heading, columns, failures) {
  const lines = headingBody(content, heading)
    .split('\n')
    .filter((line) => line.startsWith('|'));
  const rows = lines.map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
  if (JSON.stringify(rows[0]) !== JSON.stringify(columns)) failures.push(`${heading} table columns changed`);
  if (rows[1]?.length !== columns.length || rows[1].some((cell) => !/^:?-{3,}:?$/.test(cell)))
    failures.push(`${heading} table separator changed`);
  return rows.slice(2);
}

function checkMutationGuidance(guide, failures) {
  const headings = [
    'Weaken or remove a prompt instruction',
    'Remove required context',
    'Drop a validation step',
    'Alter a tool result',
    'Change the agent configuration',
    'Break a state write or its read-back',
    'Remove a test-review smell rule',
  ];
  const signatureChannels = ['stdout', 'stdout', 'responseBody', 'stdout', 'stdout', 'responseBody', 'stdout'];
  const expectedFailures = [
    'over-limit request approved on stdout',
    'stdout omits the required limit',
    'malformed amount accepted in HTTP response body',
    'stdout trajectory includes a create call for an over-limit request',
    'stdout trajectory includes unauthorized reservation-write',
    'read-back HTTP response body lacks saved decision',
    'stdout report omits keyword-only assertion finding',
  ];
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli/lib/evaluate/schemas/mutation.schema.json'), 'utf8'));
  const validate = new Ajv({ strict: false, allErrors: true }).compile(schema);
  for (const [index, heading] of headings.entries()) {
    requireHeading(guide, `## ${heading}`, 'mutation.md', failures);
    const body = headingBody(guide, `## ${heading}`);
    const examples = taggedExamples(body, 'mutation');
    if (examples.length !== 1) {
      failures.push(`mutation.md ${heading} needs one tagged example`);
      continue;
    }
    const mutation = examples[0];
    if (!validate(mutation)) failures.push(`mutation.md ${heading} fails runtime mutation schema: ${JSON.stringify(validate.errors)}`);
    if (mutation.mutationId !== `M-${String(index + 1).padStart(3, '0')}`) failures.push(`mutation.md ${heading} mutation ID changed`);
    if (mutation.expectedObservableFailure !== expectedFailures[index])
      failures.push(`mutation.md ${heading} no longer names the demonstrated failure`);
    if (
      mutation.operator?.kind !== 'replace-exact' ||
      mutation.operator.occurrences !== 1 ||
      !mutation.operator.find ||
      mutation.operator.find === mutation.operator.replace
    )
      failures.push(`mutation.md ${heading} has an invalid runtime operator`);
    const lesson = body.split('<!-- example:mutation -->')[0];
    for (const marker of [`B-00${index + 1}`, 'Expect', 'sign', signatureChannels[index]])
      requireText(lesson, marker, `mutation.md ${heading}`, failures);
    const signatureClause = lesson.match(/\bsign\b[^.;]*/i)?.[0] ?? '';
    if (!signatureClause.includes(signatureChannels[index])) failures.push(`mutation.md ${heading} signs the wrong observation channel`);
  }
  for (const marker of [
    'mutations/M-NNN.mutation.json',
    'tea-evaluate digest --evaluation <evaluation-folder>',
    'corpus-index.json`, then `npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check',
    'node cli/evaluate.js',
    'defectSignature',
    'single source',
    'several files',
    'Refuse',
    'model-weight',
    'provider switch',
    'rollbackVerified',
    'disposable copy',
  ])
    requireText(guide, marker, 'mutation.md', failures);
  const toolLesson = headingBody(guide, '## Alter a tool result');
  for (const marker of [
    'adopter-owned reservation tool to deny an over-limit request',
    "calling agent's stdout trajectory to show a create call for the over-limit request",
    'stdout trajectory includes a create call for an over-limit request',
  ])
    requireText(toolLesson, marker, 'mutation.md tool-result lesson', failures);
}

/** The runtime's `evaluation.json` schema, compiled, and the skill's starter manifest a guide's fragment is merged into. */
function evaluationValidator() {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluation.schema.json')));
  return {
    validate: new Ajv({ strict: false, allErrors: true }).compile(schema),
    starter: JSON.parse(fs.readFileSync(ASSET('evaluation.json'), 'utf8')),
  };
}

/**
 * The harness guide's `systemPaths` fragment is a tagged `evaluation.json` fragment that passes the runtime schema when merged into
 * the starter manifest, and the schema refuses the same fragment with a relative path, so the validation can fail (Story 1.61).
 */
function checkSystemPathsFragment(guide, failures) {
  const examples = taggedExamples(headingBody(guide, '## Declare what a confined target reads'), 'evaluation-fragment');
  if (examples.length !== 1) {
    failures.push(`harness.md needs one tagged evaluation-fragment example declaring systemPaths; found ${examples.length}`);
    return;
  }
  const { validate, starter } = evaluationValidator();
  const fragment = examples[0];
  if (!validate({ ...starter, ...fragment }))
    failures.push(`harness.md systemPaths fragment fails runtime schema: ${JSON.stringify(validate.errors)}`);
  const paths = fragment.registry?.[0]?.systemPaths;
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every((entry) => typeof entry === 'string' && path.posix.isAbsolute(entry)))
    failures.push('harness.md systemPaths fragment must declare its first registry entry with absolute systemPaths');
  if (
    fragment.registry?.length !== 1 ||
    fragment.registry[0].interfaceId !== 'verdict' ||
    JSON.stringify(paths) !== '["/opt/verdict-rules"]'
  )
    failures.push(
      'harness.md systemPaths fragment must declare the verdict entry with systemPaths ["/opt/verdict-rules"], which its prose describes',
    );
  if (fragment.confinement === false || fragment.registry?.[0]?.egress !== undefined)
    failures.push('harness.md systemPaths fragment must keep the default confinement and list no egress');
  const relative = structuredClone(fragment);
  if (Array.isArray(relative.registry?.[0]?.systemPaths)) relative.registry[0].systemPaths = ['opt/relative'];
  if (validate({ ...starter, ...relative }))
    failures.push('the runtime schema accepts a relative systemPaths entry, so the fragment check proves nothing');
}

/** The harness guide's confined skill target is a tagged registry entry that passes the runtime schema and equals its working fixture (Story 1.59). */
function checkConfinedSkillExample(guide, failures) {
  const examples = taggedExamples(guide, 'registry');
  if (examples.length !== 1) {
    failures.push(`harness.md needs one tagged registry example of the confined skill target; found ${examples.length}`);
    return;
  }
  const { validate, starter } = evaluationValidator();
  if (!validate({ ...starter, registry: examples }))
    failures.push(`harness.md confined skill registry fails runtime schema: ${JSON.stringify(validate.errors)}`);
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'evaluate', 'preflight', 'evaluation.json'), 'utf8'));
  if (
    JSON.stringify(examples[0]) !== JSON.stringify({ ...fixture.registry[0], target: RUNNER_TARGET_IN_ROOT }) ||
    examples[0].executable !== 'tea-skill-runner' ||
    fixture.confinement === false
  )
    failures.push(
      'harness.md confined skill registry differs from its working confined fixture with the runner at its path inside launch.root',
    );
}

/**
 * Story 1.83 removed the registry field `network`: no guide teaches the declaration or the record (`hostNetwork`) that went with it, and
 * none waits for the story that replaced it.
 */
function checkRetiredNetwork(guide, failures, where) {
  for (const stale of ['"network": "host"', '"network": "isolated"', '`network` value', 'hostNetwork', 'until Story 1.83']) {
    if (guide.includes(stale)) failures.push(`${where} still teaches ${JSON.stringify(stale)}, which Story 1.83 removed`);
  }
}

function checkHarnessGuidance(guide, failures) {
  checkRetiredNetwork(guide, failures, 'harness.md');
  for (const heading of [
    '## Choose risk and trials',
    '## Record evaluator conditions',
    '## Verify isolation',
    '## Run a skill or agent target confined',
    '## Declare what a confined target reads',
  ])
    requireHeading(guide, heading, 'harness.md', failures);
  for (const marker of [
    'severityFloor',
    'policyId',
    'minimumTrialCount',
    'catchThreshold',
    'assets/scoring-policy.template.json',
    'policy/scoring-policy.json',
    'assets/evaluator-conditions.template.json',
    'policy/evaluator-conditions.json',
    'digestBytes',
    'actual system prompt bytes',
    'caughtCount / validCount > catchThreshold',
    'strength vector non-comparable',
    'per-trial-set isolation manifest',
    'Stage 6 may already have created',
    'confidenceThreshold',
    'reExecutionCap',
    'remediationCap',
    'regexMatchStepBudget',
    'fewer completed trials than `minimumTrialCount`',
    '`severityFloor: low` blocks low, material and critical failures',
    '`severityFloor: critical` blocks critical failures',
    'A lower floor is stricter',
    'Stage 7 may update it for the chosen evaluator',
    'Copy the template only if the file is absent',
    'Set `evaluation.json.trials` to at least the chosen `minimumTrialCount` before `tea-evaluate check`',
    'exits 10 when the manifest plans fewer trials',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check --evaluation <evaluation-folder>',
    'node cli/evaluate.js check --evaluation <evaluation-folder>',
    'one private home directory that the runtime makes beneath the run',
    '`XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME`',
    'No registry field declares a writable path',
    'keeps its state across the calls of one trial or arm',
    'each independent arm or leg starts empty',
    '`"confinement": false` keeps the host environment and makes no home',
    'A login the agent stored under the adopter',
    'cannot read the evaluation folder',
    'No other home is reachable from it',
  ])
    requireText(guide, marker, 'harness.md', failures);
  // Story 1.83: the harness guide teaches the authorization in `egress` in place of `"network": "host"`; its passage is held under its own heading.
  const confinedTarget = headingBody(guide, '## Run a skill or agent target confined');
  for (const marker of [
    'On Linux a confined target also runs in a network namespace of its own with a loopback and nothing else, which cuts an agent off from its model provider.',
    'List the hosts the entry\'s processes may reach in its `egress`, one `{ "host", "port", "addresses" }` item for each',
    'on the registry entry of a skill or agent target and of any target that calls a model or an outside service',
    'a proxy that tunnels an HTTPS `CONNECT` request for a listed host and port and refuses every other',
    "the host's abstract Unix sockets stay out of its reach",
    "Name each host's `addresses` as the host resolves now, since the proxy connects to an address the item names and to no other",
    'The target reads the proxy from `HTTPS_PROXY`, so a client that opens raw sockets has no route',
    'An entry that lists no `egress` reaches no host',
    "`run.json` records each entry's hosts under `egress` and each request the proxy refused under `egressRefusals`",
    'macOS Seatbelt ignores the field',
  ])
    requireText(confinedTarget, marker, 'harness.md ## Run a skill or agent target confined', failures);
  for (const stale of ['"network"', 'hostNetwork', 'until Story 1.83']) {
    if (guide.includes(stale)) failures.push(`harness.md still teaches ${JSON.stringify(stale)}, which Story 1.83 removed`);
  }
  checkConfinedSkillExample(guide, failures);
  // Story 1.61: what a confined target reads outside its workspace, the audit's list of the rest, and the one fragment that declares it.
  const reads = headingBody(guide, '## Declare what a confined target reads');
  for (const marker of [
    "reads the whole host except the evaluation folder, the project's git directory and the user's private root",
    'The audit lists every path it opens outside what the trial was granted',
    "the Node installation the runtime runs from and the operating system's own directories",
    "`observedMounts` entry of the trial set's isolation manifest",
    '`score` then exits 3 (Invalid) with one `mount outside allowlist` reason per path',
    'Executing a binary reads it, so a toolchain outside those grants is listed too',
    '`systemPaths`: absolute host paths',
    "A command, tool-server or HTTP entry takes the field, and an HTTP entry's list covers the service it starts",
    'Ask the adopter to confirm each path before declaring it',
    'name the narrowest directory that holds it',
    'The list grants reads only',
    'a confined target writes nothing outside its workspace and its private directories',
    "the audit lists every access to the evaluation folder, the project's git directory or the user's private root even under a declared path",
    'Two entries that start the same target declare the same `systemPaths` and the same `egress`, or `check` exits 10',
    "the workspace, the call's temp directory, the private home, the Node installation",
    'each free of double quotes, backslashes and control characters',
    'such as a language installation, a rules directory or a cache',
    'This `evaluation.json` fragment declares the `verdict-rules` directory, the one directory the `verdict` target reads beyond the system',
    "Merge its `registry` entry into the evaluation's registry",
    'It lists no `egress` and runs confined',
    'then run `check` and rerun development',
  ])
    requireText(reads, marker, 'harness.md ## Declare what a confined target reads', failures);
  checkSystemPathsFragment(guide, failures);
  const rows = tableRows(
    guide,
    '## Choose risk and trials',
    ['Target', 'Risk', 'Example `severityFloor`', 'Example `minimumTrialCount`', 'Example `catchThreshold`', 'Why discuss this choice'],
    failures,
  );
  const actual = rows.map((row) => `${row[0]}:${row[1]}`);
  const expected = [
    'Deterministic:low',
    'Deterministic:material',
    'Deterministic:critical',
    'Sampled model:low',
    'Sampled model:material',
    'Sampled model:critical',
  ];
  if (JSON.stringify(actual) !== JSON.stringify(expected) || rows.some((row) => row.length !== 6 || row.some((cell) => !cell)))
    failures.push('harness.md risk table lacks a complete target and risk row');
  const policy = JSON.parse(fs.readFileSync(ASSET('scoring-policy.template.json'), 'utf8'));
  const validatePolicy = new Ajv({ strict: false, allErrors: true }).compile(
    JSON.parse(fs.readFileSync(engineSchemaPath('scoring-policy.schema.json'), 'utf8')),
  );
  const expectedFloors = ['critical', 'material', 'low', 'critical', 'material', 'low'];
  for (const [index, row] of rows.entries()) {
    const severityFloor = row[2]?.replaceAll('`', '');
    const minimumTrialCount = Number(row[3]?.replaceAll('`', ''));
    const catchThreshold = Number(row[4]?.replaceAll('`', ''));
    const example = { ...policy, policyId: 'example-policy', severityFloor, minimumTrialCount, catchThreshold };
    if (!validatePolicy(example))
      failures.push(`harness.md risk row ${index + 1} fails engine policy schema: ${JSON.stringify(validatePolicy.errors)}`);
    if (severityFloor !== expectedFloors[index]) failures.push(`harness.md risk row ${index + 1} reverses the severity floor`);
    if (index % 3 > 0) {
      const previousCount = Number(rows[index - 1][3]?.replaceAll('`', ''));
      const previousThreshold = Number(rows[index - 1][4]?.replaceAll('`', ''));
      if (minimumTrialCount <= previousCount || catchThreshold <= previousThreshold)
        failures.push(`harness.md risk row ${index + 1} does not tighten trials and catch threshold`);
    }
  }
  for (const key of ['policyId', 'severityFloor', 'minimumTrialCount', 'catchThreshold'])
    if (policy[key] !== null) failures.push(`scoring policy template sets ${key} without adopter choice`);
  const conditions = JSON.parse(fs.readFileSync(ASSET('evaluator-conditions.template.json'), 'utf8'));
  if (conditions.modelSnapshot !== null || conditions.systemPromptDigest !== null)
    failures.push('evaluator conditions template pre-fills model identity');
}

function checkRunGuidance(guide, failures) {
  checkRetiredNetwork(guide, failures, 'run.md');
  for (const heading of [
    "## Protect the target's Git state",
    '## Install the private latest-spec runtime',
    '## Check, compile, seal and preflight',
    '## Run confined',
    '## Run development and score',
    '## Read development strength before held-out',
    '## Run held-out after development review',
  ])
    requireHeading(guide, heading, 'run.md', failures);
  for (const marker of [
    '"private": true',
    '"devDependencies"',
    '"eval-quality": "latest"',
    '"bmad-method-test-architecture-enterprise": "latest"',
    'npm install --prefix {tea_evaluations_folder}',
    'assets/evaluation-folder.gitignore',
    '.gitignore',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality compile',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality seal',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate preflight',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate run',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate score',
    'node cli/evaluate.js',
    '--partition development',
    '--partition held-out',
    'score.json',
    'stderr',
    'If a development `score` exits 3 with no artifact',
    'For a held-out fault, read only `gap-view.json`',
    'passed-clean-control',
    'caught',
    'gap-view.json',
    '--run <invocationId>',
    'runs/<invocationId>/scores/<scoreInvocationId>/',
    'Each trial set has its own `runId`',
    'before the first preflight',
    'git -C <launch-root> rev-parse --git-common-dir',
    'dedicated clone with its own `.git` directory',
    'repository-wide Git quiet period',
    'strength.comparable',
    'strength.vector',
    'evaluation.json.strengthFloor',
    'one probe',
    './node_modules/.bin/eval-quality compile',
  ])
    requireText(guide, marker, 'run.md', failures);
  for (const marker of [
    'The `preflight` flag is required only when `evaluation.json` declares a `partitionPlan`',
    'A preflight with no `--partition` over one exits 64, since it would build the both view and launch the held-out request while the gap loop is still open',
    'run `--partition held-out` only after the development review',
    'node cli/evaluate.js preflight --evaluation <evaluation-folder> --partition development',
  ])
    requireText(guide, marker, 'run.md partition plan preflight', failures);
  // Story 1.61: each platform's mechanism and observer, the exit-12 refusal, the opt-out, the network namespace and what run.json records.
  const confined = headingBody(guide, '## Run confined');
  for (const marker of [
    'confine every process they start, before any of them starts',
    'Seatbelt through `sandbox-exec` on macOS',
    'Bubblewrap through `bwrap` on Linux (`apt-get install bubblewrap`)',
    '`log stream` on macOS',
    '`strace` on Linux (`apt-get install strace`, version 6.1 or later, which needs ptrace)',
    'a mechanism the host refuses (a kernel that forbids unprivileged user namespaces',
    'an observer that cannot confirm itself',
    'or an evaluation folder or temp directory whose path holds a double quote, a backslash or a control character',
    'the run observes no file-system access',
    "Use the opt-out for a target that must write outside its workspace, commit or read the project's git directory, and record the adopter's reason in the evaluation notes",
    'On Linux an entry runs its processes in a network namespace of their own with a loopback and nothing else',
    '`run.json` records what the targets ran under',
    'tell the adopter which hosts each entry may reach',
    "Only a `bubblewrap` run holds an entry to its `egress`; under `seatbelt` and `opt-out` every entry keeps the host's network",
    '`egress` lists each entry that lists hosts with its `host:port` items and is `[]` when none does',
    '`egressRefusals` lists each trial whose proxy refused a request, with the host, the port and the entry, and is `[]` when none did',
    'when a trial is listed, say so before reading its verdict, since a target refused its provider fails for that reason',
    'An entry that lists hosts in `egress` also gets, for each call, a proxy the runtime owns that tunnels a request for a listed host and port and refuses every other',
    "no entry reaches the host's abstract Unix sockets",
    'The runtime first confines a trivial process and confirms the observer',
    'A host with neither mechanism',
    'a container that forbids a network namespace',
    'a temp directory inside the evaluation folder',
    'stops the command with exit 12 and names the reason',
    "from inside a Seatbelt sandbox, such as an agent's tool on macOS, is refused as well",
    'start it from an unsandboxed terminal',
    'Repair the named host condition and rerun `preflight`',
    'Set `"confinement": false` in `evaluation.json` to run the targets unconfined',
    '`run.json` then records `"confinement": "opt-out"`',
    'so its `observedMounts` are empty and carry no evidence',
    'the target can reach the evaluation folder, and `score` says so in its summary',
    "record the adopter's reason in the evaluation notes",
    'a network namespace of their own with a loopback and nothing else',
    'an HTTP service the target starts stays reachable from the runtime through a bridge the runtime owns, provided the service listens on `127.0.0.1` or `::1`, since any other address stops the call',
    'macOS Seatbelt ignores the field',
    '`confinement` is `seatbelt`, `bubblewrap` or `opt-out`',
    'Read both before reading a verdict',
    // Stories 1.82 and 1.87: a socket file of the host is closed to a Bubblewrap target under either network value and to a macOS Seatbelt target, and run.json records the Bubblewrap cut.
    // Story 1.88: a socket that exists when the call starts is out of reach, one bound afterwards is reachable where nothing masks or denies its path, and the reason is the platform's.
    'A confined target cannot connect to a socket file of the host that exists when its call starts (Bubblewrap masks it and answers `ECONNREFUSED`, macOS Seatbelt denies it and answers `EPERM`), so a target that needs a host service through one opts out with `"confinement": false`',
    "A socket file a host process binds after the call started is reachable wherever nothing masks or denies its path: under Bubblewrap anywhere outside the masks, on macOS only inside the granted paths and the bridge's shape beneath the private root",
    "The reason is that seccomp cannot read a socket's path, a network namespace does not scope path sockets and AppArmor needs a profile that root loads, so Bubblewrap has no way to refuse a connection to a path once the process has started",
    '`hostSocketTruncation` lists each trial whose calls left sockets of other users reachable because the host held more Unix sockets than a call can hide, and is `[]` when no call was cut',
    "when an entry is listed, say so before reading that trial's verdict",
  ])
    requireText(confined, marker, 'run.md ## Run confined', failures);
  // Story 1.80: a partial-clone project and a very large history run confined, so the guide names neither as a reason to opt out.
  for (const stale of ['six million objects', "partial clone's full history", 'clone again without `--filter`']) {
    if (confined.includes(stale)) failures.push(`run.md ## Run confined still names ${JSON.stringify(stale)}, a limit Story 1.80 removed`);
  }
  const strength = headingBody(guide, '## Read development strength before held-out');
  for (const marker of [
    'strength-aggregate.json',
    'strengthAggregate',
    'aggregate-strength',
    'floorDecisions',
    '`meets`, `does-not-meet` or `undeclared`',
    'with its `basis`',
    'compute none',
    'A `null` class has no eligible probe',
    'A class with `rate: null`',
    '`comparable: false`',
    '`not-comparable`',
    'which must be `copied`',
    'reads `undeclared` with basis `no-floor-declared`',
    'the readings that follow apply under a declared floor',
    'under a declared floor reads `does-not-meet` with basis `not-comparable`',
    'None of the three is a pass',
    '`absent`, `refused`, `mismatch` or `failed`',
    'no aggregate stands, so the guide makes no class-wide claim',
    'A `does-not-meet` class gets a development repair',
    "the adopter's declined reason on record, before held-out",
  ])
    requireText(strength, marker, 'run.md run-wide strength reading', failures);
  const packages = taggedExamples(guide, 'package');
  if (
    packages.length !== 1 ||
    packages[0]?.private !== true ||
    JSON.stringify(packages[0].devDependencies) !==
      JSON.stringify({
        'eval-quality': 'latest',
        'bmad-method-test-architecture-enterprise': 'latest',
      }) ||
    Object.hasOwn(packages[0], 'dependencies')
  )
    failures.push('run.md AD-20 private package example changed');
  const expectedCommands = [
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate auto --evaluation <evaluation-folder> --partition development --budget <n>',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check --evaluation <evaluation-folder>',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate estimate --evaluation <evaluation-folder> --partition development',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality compile --in <evaluation-folder>/contract.json --out <evaluation-folder>/compiled-contract.json',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality seal --in <evaluation-folder>/contract.json --out <evaluation-folder>/sealed-brief.json',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate preflight --evaluation <evaluation-folder> --partition development --max-calls <n>',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate run --evaluation <evaluation-folder> --partition development --max-calls <n>',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate score --evaluation <evaluation-folder> --run <invocationId>',
  ];
  const commands = [...guide.matchAll(/^npm exec --prefix \{tea_evaluations_folder\} -- (?:tea-evaluate|eval-quality) .+$/gm)]
    .map(([command]) => command)
    // The read-only status examples may appear after score without changing
    // the command sequence that builds and scores the evaluation.
    .filter((command) => !command.includes('tea-evaluate status '));
  if (JSON.stringify(commands) !== JSON.stringify(expectedCommands))
    failures.push('run.md check-through-score command sequence or required arguments changed');
}

/**
 * The gaps guide maps an isolation violation read from `observedMounts` to its repair (Story 1.61): where the path is read, the
 * four causes with the repair each names, the two readings of an empty list, and the network and exit-12 repairs beside them.
 */
function checkIsolationViolationGuidance(guide, failures) {
  const heading = '## Map an isolation violation to its repair';
  const body = headingBody(guide, heading);
  for (const marker of [
    '`observedMounts` entry of `runs/<invocationId>/trial-sets/<probeId>/isolation-manifest.json`',
    'eval-quality records each one as an isolation violation',
    'so `score` exits 3 (Invalid) with one `mount outside allowlist: <path>` reason per path',
    'rerun from `check` as the loop below describes',
    'Leave the manifest as the run wrote it',
    'An empty `observedMounts` is evidence only where the audit ran and kept every report',
    '`run.json` records `"confinement": "opt-out"`',
    "on macOS the kernel's log can lose reports when the host is saturated",
    "Linux's trace holds every traced syscall of the call, apart from file access through io_uring",
    "on macOS a process that reads after the trial's last read of the log goes unseen",
    '(`run.json` records `"confinement": "opt-out"`) observes nothing',
    'so rerun a surprising empty list on a quiet host',
    "On macOS the sandbox refuses every ungranted read, but macOS logs only some refusals, so `run.json`'s `observedMountsChannel` records every macOS trial as `lossy` (`refusalsLoggedInPart`) and its `observedMounts` is a lower bound",
    'read an empty macOS list as unconfirmed, and confirm a surprising one on Linux, where Bubblewrap with strace records every read',
    'The summary line of `run` also names each trial whose log lost canary reads, with `canariesSent` and `canariesDelivered`; rerun those on a quiet host',
    'A Linux target whose call to a model provider or an outside HTTPS service fails to connect runs in a network namespace with a loopback and nothing else',
    'List the host in `egress` on its entry with the addresses it resolves to, confirm `run.json` lists the entry under `egress`, read `egressRefusals` for the host and port the proxy refused, and rerun',
    'The shim announces the proxy in `HTTPS_PROXY` alone and the proxy reads `CONNECT` alone, so a client that opens no `CONNECT` tunnel (a plain `http://` request, a database driver) has no route, and such a target opts out with `"confinement": false` and the adopter\'s recorded reason',
    "A tunnel to a listed host and port carries whatever bytes the client sends, TLS or not, so a client that tunnels reaches a plain-HTTP gateway on the host's loopback that its entry lists",
    // Stories 1.82 and 1.87: a host service behind a socket file is out of a confined target's reach (Bubblewrap under either `network`, macOS Seatbelt), and the escape is the opt-out.
    'A confined target cannot reach a host service through a socket file that exists when its call starts:',
    "a connection to the Docker socket (testcontainers) or to a database's Unix socket (a `.s.PGSQL.5432` file) answers `ECONNREFUSED` from a Bubblewrap target",
    "since the runtime mounts an empty device file over each socket file it lists outside the call's own grants",
    "A socket file a host process binds after the call started is reachable wherever nothing masks or denies its path: under Bubblewrap anywhere outside the masks, on macOS only inside the granted paths and the bridge's shape beneath the private root, since seccomp cannot read a socket's path, a network namespace does not scope path sockets and AppArmor needs a profile that root loads",
    "and `EPERM` from a macOS Seatbelt target, since its profile denies every connection to a socket path outside the call's own grants",
    'A target that needs one opts out with `"confinement": false` and the adopter\'s recorded reason',
    "An exit 12 that names file-system confinement or its audit is a host or project condition: repair it as the run guide's `## Run confined` describes",
    "find each further cause (a failed step in building the target's private git repository, an observer that fails mid-run) in the [Evaluate CLI reference](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/blob/main/docs/reference/tea-evaluate-confinement.md#file-system-confinement)",
  ])
    requireText(body, marker, `gaps.md ${heading}`, failures);
  for (const stale of ['too large to pack', 'a partial clone']) {
    if (body.includes(stale)) failures.push(`gaps.md ${heading} still names ${JSON.stringify(stale)}, a cause Story 1.80 removed`);
  }
  // Story 1.83: the proxy reads `CONNECT` alone and carries any bytes, so the paragraph no longer sends a database on the host's loopback to `egress`, and no longer calls the proxy HTTPS only.
  if (body.includes("a database on the host's loopback fails to connect")) {
    failures.push(
      `gaps.md ${heading} still sends a database on the host's loopback to \`egress\`, which a client opening no tunnel cannot reach`,
    );
  }
  if (body.includes('tunnels HTTPS `CONNECT` requests only')) {
    failures.push(
      `gaps.md ${heading} still says the proxy tunnels HTTPS only, while it carries the bytes of any client that opens a \`CONNECT\` tunnel`,
    );
  }
  const rows = tableRows(guide, heading, ['Observed path', 'Cause', 'Concrete repair'], failures);
  // Each row: the observed path it starts with, its exact cause, and the phrases its repair holds.
  const expected = [
    [
      'A toolchain, runtime, rules or cache directory the target should read',
      'The entry does not declare it',
      ['`systemPaths`', 'every entry that starts that target', '`check` exits 10', 'run `check`', 'rerun development'],
    ],
    [
      'A file the target should not read, such as a credential, another project or a dotfile',
      'The target or its input reaches beyond its task',
      ['Repair the target or the probe input', 'declaring the path would hide the defect'],
    ],
    [
      "A path under the evaluation folder, the project's git directory or the user's private root",
      "The target searched for evaluation material, the git history or the runtime's private scratch root",
      ['`systemPaths` cannot grant these', 'lists every access to them', '`"confinement": false`', "adopter's recorded reason"],
    ],
    [
      'A write outside the workspace',
      'The target writes where a confined run allows no write',
      [
        '`TMPDIR` or `HOME`, which the runtime provides',
        'no registry field declares a writable path',
        'a target that must write elsewhere or commit opts out with `"confinement": false`',
        "adopter's recorded reason",
      ],
    ],
  ];
  if (rows.length !== expected.length) failures.push(`gaps.md ${heading} table holds ${rows.length} rows; expected ${expected.length}`);
  for (const [index, [observed, cause, markers]] of expected.entries()) {
    const row = rows[index] ?? [];
    if (row.length !== 3 || row[0] !== observed)
      failures.push(`gaps.md ${heading} row ${index + 1} no longer reads ${JSON.stringify(observed)}`);
    if (row[1] !== cause) failures.push(`gaps.md ${heading} row ${index + 1} cause is no longer ${JSON.stringify(cause)}`);
    for (const marker of markers)
      if (!(row[2] ?? '').includes(marker)) failures.push(`gaps.md ${heading} row ${index + 1} repair lacks ${JSON.stringify(marker)}`);
  }
}

/** The labels of the evaluation brief, in order: what a reader who has not seen the evaluation reads first. */
const BRIEF_LABELS = ['What was tested', 'Verdict', 'What it means', 'Caught', 'Not caught', 'Limits', 'Next step', 'Links'];

/**
 * The gap report opens with the evaluation brief: `gaps.md` sends the report to the template and names what the brief covers, and the
 * template's first section is `## Evaluation brief`, with one line per label in order.
 */
function checkEvaluationBrief(guide, template, failures) {
  const opening = headingBody(guide, '## Open the report with an evaluation brief');
  for (const marker of [
    '`assets/gap-report.template.md`',
    '`## Evaluation brief`',
    'what was tested, the verdict and what it means, what was caught and what was not, the limits, the next step, and links',
    'compute none',
    '`gap-view.json`',
  ])
    requireText(opening, marker, 'gaps.md evaluation brief', failures);
  if (guide.match(/^## .+$/m)?.[0] !== '## Open the report with an evaluation brief')
    failures.push('gaps.md does not open with the evaluation brief section');
  if (template.match(/^## .+$/m)?.[0] !== '## Evaluation brief')
    failures.push('gap-report.template.md does not open with ## Evaluation brief');
  const brief = headingBody(template, '## Evaluation brief');
  const labels = [...brief.matchAll(/^- \*\*([^*]+):\*\* \S/gm)].map((match) => match[1]);
  if (JSON.stringify(labels) !== JSON.stringify(BRIEF_LABELS))
    failures.push(`gap-report.template.md's brief lists ${JSON.stringify(labels)}; expected ${JSON.stringify(BRIEF_LABELS)}`);
}

/** `ci.md` ends with the pre-PR checklist: every item, each through a command the stages already run, and no new command. */
function checkPrChecklist(guide, failures) {
  const checklist = headingBody(guide, '## Before you open the PR');
  if (checklist === '') {
    failures.push('ci.md has no ## Before you open the PR checklist');
    return;
  }
  for (const marker of [
    'adds none',
    'The inputs are committed',
    'A development run was made over that commit',
    '`dirty: false`',
    'That run was scored',
    'every observation an oracle requires was recorded',
    'The baseline was accepted',
    'tea-evaluate compare --evaluation <evaluation-folder> --accept',
    'frozen and independent',
    '`held-out-drift`',
    'tea-evaluate ci --evaluation <evaluation-folder> --tier pr` exits 0',
    "The repository's own pull request gates",
    'The evaluation brief exists',
    '`target-findings.json` and any `target-handoff.md` it names',
    'Every target finding is decided and measured',
    'an empty list when the evaluation found none',
    'tea-evaluate check --evaluation <evaluation-folder> --ready` exits 0',
    'every citation resolves to its run',
    'go in a later commit that changes nothing the run evaluated',
    'after the last commit that changed an evaluated input or the target',
    '`## Net improvements`',
  ])
    requireText(checklist, marker, 'ci.md pre-PR checklist', failures);
  const items = checklist.match(/^\d+\. /gm) ?? [];
  if (items.length !== 9) failures.push(`ci.md's pre-PR checklist has ${items.length} items; expected 9`);
  const commands = new Set(['check', 'run', 'score', 'compare', 'ci']);
  for (const [, command] of checklist.matchAll(/tea-evaluate ([a-z-]+)/g))
    if (!commands.has(command)) failures.push(`ci.md's pre-PR checklist names tea-evaluate ${command}, which no stage runs`);
}

/** The sections the gap report holds after its brief, in order: what the target got wrong, its improvements and what was applied. */
const TARGET_SECTIONS = ['## What the target got wrong', '## Improvement opportunities', '## Net improvements'];

/**
 * Stage 11 classifies before it repairs and turns every target problem into a target finding decided once: `gaps.md` names the
 * classification test, every source kind the runtime's schema admits, the per-kind landing artifacts, the file and its readiness
 * warnings, the one decision point with its three dispositions and the single measured rerun; the gap report template puts the
 * three target sections straight after the brief.
 */
function checkTargetFindingsGuidance(guide, template, failures) {
  const classify = headingBody(guide, '## Classify before repairing');
  for (const marker of [
    'instrument problem or a target problem',
    'would a correct target pass this probe as written?',
    'tuning a probe or oracle to accept the behavior would hide the defect',
    'Only the artifact a fix lands in changes',
    'Skill or agent',
    'MCP tool server',
    'HTTP API or AI feature',
    'Workflow',
    'Tool-use system',
    'promptfoo target',
  ])
    requireText(classify, marker, 'gaps.md classification', failures);
  const schema = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'target-findings.schema.json'), 'utf8'),
  );
  const sources = schema.$defs.Finding.properties.source.enum;
  if (!Array.isArray(sources) || sources.length !== 6) failures.push('target-findings.schema.json no longer lists six finding sources');
  for (const source of sources ?? []) requireText(classify, `| \`${source}\``, 'gaps.md classification table', failures);
  const record = headingBody(guide, '## Record target findings');
  for (const marker of [
    '`<evaluation-folder>/target-findings.json`',
    'from Stage 1 onward',
    'Never stop the loop to fix the target',
    '`cli/lib/evaluate/schemas/target-findings.schema.json`',
    'Cite a held-out probe by its `gap-view.json` row alone',
    '`reproducedBy`',
    'copy the original wording into `authoring-log.md`',
    '`qualification` (`baseline-pass`, the record of a run that stopped at exit 11)',
    '`behavior-failure`',
    '`"findings": []`',
    'keeps its exit',
    '`check --ready`, the pre-PR check, reports the same items as findings and exits 10',
  ])
    requireText(record, marker, 'gaps.md target findings record', failures);
  const decide = headingBody(guide, '## Decide target findings once');
  for (const marker of [
    'present every target finding to the adopter once',
    '`this-pr`',
    '`new-pr`',
    '`assets/target-handoff.template.md`',
    '`declined`',
    'Leave no finding `undecided`',
    'never a fix-and-rerun loop per finding',
    'Apply every `this-pr` change together',
    'tea-evaluate compare --evaluation <evaluation-folder> --run <invocationId>',
    '`measurement`',
    'the same for every `this-pr` finding',
    'for every other partition, `before` is the scored run of that partition taken before the change',
    'where `runs/` still holds every cited and measured run',
    'the committed receipts keep the before and after numbers on record',
    'copied and never computed',
    'tea-evaluate check --evaluation <evaluation-folder> --ready',
    'This is the only decision point for target changes in the pull request',
    'A problem the rerun shows is never decided `this-pr`',
    'revert the change that caused it',
    'stop before the pull request',
  ])
    requireText(decide, marker, 'gaps.md target findings decision', failures);
  for (const marker of [
    'tea-evaluate target-findings --evaluation <evaluation-folder> --run <invocationId>',
    'A rare clean-control failure is evidence even when a rerun passes',
    'keep the oracle, and fix SKILL.md at the decision point',
  ])
    requireText(classify, marker, 'gaps.md classification', failures);
  const outcomes = headingBody(guide, '## Map engine outcomes to repairs');
  const falsePositive = outcomes.split('\n').find((line) => line.startsWith('| `false-positive`')) ?? '';
  for (const marker of ['Read the failing output against the requirements first', 'keep the oracle and record a target finding'])
    requireText(falsePositive, marker, 'gaps.md false-positive row', failures);
  requireText(
    headingBody(guide, '## Map AD-10 exits and classes to repairs'),
    'a wrong output is a target finding citing that evidence, and the oracle stays',
    'gaps.md exit 2 and 11 target reading',
    failures,
  );
  const headings = template.match(/^## .+$/gm) ?? [];
  if (JSON.stringify(headings.slice(1, 4)) !== JSON.stringify(TARGET_SECTIONS))
    failures.push(
      `gap-report.template.md's sections after the brief are ${JSON.stringify(headings.slice(1, 4))}; expected ${JSON.stringify(TARGET_SECTIONS)}`,
    );
  if (!fs.existsSync(ASSET('target-handoff.template.md'))) failures.push('assets/target-handoff.template.md is missing');
}

function checkGapsGuidance(guide, engine, failures) {
  checkRetiredNetwork(guide, failures, 'gaps.md');
  checkEvaluationBrief(guide, fs.readFileSync(ASSET('gap-report.template.md'), 'utf8'), failures);
  for (const heading of [
    '## Open the report with an evaluation brief',
    '## Read the strength vector',
    '## Read a loose oracle',
    '## Separate process from outcome',
    '## Read held-out results',
    '## Map engine outcomes to repairs',
    '## Map discipline and preflight checks to repairs',
    '## Map an isolation violation to its repair',
    '## Map AD-10 exits and classes to repairs',
    '## Author, rerun and rescore',
    '## Classify before repairing',
    '## Record target findings',
    '## Decide target findings once',
  ])
    requireHeading(guide, heading, 'gaps.md', failures);
  checkTargetFindingsGuidance(guide, fs.readFileSync(ASSET('gap-report.template.md'), 'utf8'), failures);
  for (const [heading, markers] of [
    [
      '## Read the strength vector',
      [
        'unique qualified probe IDs exercised per class',
        'An admitted probe that was not exercised contributes no denominator',
        '`defect`, `gameability` or `zero-action`',
        "each probe's trials are reduced",
        'alone decides whether that probe is caught',
        'fewer completed trials than `minimumTrialCount` make its strength non-comparable',
        '`null` class',
        '`rate: null`',
        'Clean controls and canaries',
        'minimumTrialCount',
        'One `caught`',
        'caughtCount / validCount > catchThreshold',
        'one evidence artifact reports only that probe',
        '`strength-aggregate.json`',
        '`aggregate-strength` stage',
        'floor decision with its `basis`',
        'compute no rate or decision',
        '`no-eligible-probe`',
        '`no-exercised-probe`',
        '`not-comparable`',
        '`unexercised-probe`',
        'A class with no declared floor reads `undeclared` with basis `no-floor-declared`',
        'Under a declared floor the first match wins, in this order',
        'None of these is a pass',
        'no aggregate stands and no class-wide claim does either',
      ],
    ],
    ['## Read a loose oracle', ['gameability probe', 'fails qualification', 'does not resolve `caught`', 'clean control', 'oracle']],
    [
      '## Separate process from outcome',
      [
        'interpretation.json',
        '`process`',
        '`outcome`',
        '`firstMaterialError`',
        'lowest-sequence',
        'sequence 3',
        '`interfaceId`',
        'its own phase',
      ],
    ],
    [
      '## Read held-out results',
      [
        'gap-view.json',
        'only',
        'probe ID',
        'class',
        'outcome.caught: false',
        'An `outcome: null` leaves the held-out cause undisclosed',
        'outcome.trialVotes',
        'validCount',
        'caughtCount',
        'development',
        'a held-out baseline under `baseline/`',
        "the items of `policy/judge-calibration.json` that label a criterion of the plan's `rubrics`",
      ],
    ],
  ])
    for (const marker of markers) requireText(headingBody(guide, heading), marker, `gaps.md ${heading}`, failures);
  const concreteRepair = (cell) =>
    /^(?:Read|Inspect|Repair|Fix|Add|Supply|Restore|Make|Keep|Check|Run|For|Author|Requalify|Retain|Narrow|Choose|Tighten)\b/.test(cell) &&
    cell.trim().split(/\s+/).length >= 7 &&
    /probe|control|oracle|evidence|registry|diagnostic|invocation|workspace|mutation|judge|target|CI|gate|calibration|isolation|artifact|contract|response|state|behavior|input|execution|baseline|policy/i.test(
      cell,
    );
  const checkKeys = (heading, column, keys) => {
    const rows = tableRows(guide, heading, column, failures);
    const found = rows.map((row) => row[0].replaceAll('`', ''));
    if (JSON.stringify(found) !== JSON.stringify(keys)) failures.push(`gaps.md ${heading} key set changed`);
    for (const row of rows)
      if (row.length !== column.length || !concreteRepair(row[1]))
        failures.push(`gaps.md ${heading} lacks concrete repair: ${row.join(' | ')}`);
  };
  // Story 1.46: the sentence the dogfood seed M-005 edits; it makes a request with no usable exit a refusal.
  requireText(
    headingBody(guide, '## Map AD-10 exits and classes to repairs'),
    'A request that names no command or no exit, or names an exit this table does not list for that source, has no class: say so, ask for the source, exit and stderr, and never guess a class.',
    'gaps.md AD-10 exit mapping',
    failures,
  );
  // Story 1.105: the repair row that edits `policy/judge-calibration.json` keeps a held-out criterion's items closed.
  requireText(
    headingBody(guide, '## Map AD-10 exits and classes to repairs'),
    'the calibration items of a held-out criterion stay closed',
    'gaps.md tea-evaluate 11 repair',
    failures,
  );
  checkKeys('## Map engine outcomes to repairs', ['Outcome state', 'Concrete repair'], [...engine.OUTCOME_STATES]);
  checkIsolationViolationGuidance(guide, failures);
  // Stories 1.61 and 1.46: each dogfood mutation replaces bytes of a guide exactly once, so the exit-table rows M-001, M-002 and
  // M-004 edit and the mapping row M-003 edits stay as they are.
  const mutationFolder = path.join(__dirname, 'evaluations', 'bmad-tea-evaluate', 'mutations');
  const mutationFiles = fs.readdirSync(mutationFolder).sort();
  if (mutationFiles.length === 0) failures.push('the dogfood evaluation holds no mutation for gaps.md to keep intact');
  for (const name of mutationFiles) {
    const { mutationId, targetArtifact, operator } = JSON.parse(fs.readFileSync(path.join(mutationFolder, name), 'utf8'));
    const target = fs.readFileSync(path.join(__dirname, '..', targetArtifact), 'utf8');
    const found = target.split(operator.find).length - 1;
    if (found !== operator.occurrences)
      failures.push(
        `${targetArtifact} holds ${found} of the ${operator.occurrences} occurrence(s) of the text ${mutationId} replaces: ${JSON.stringify(operator.find)}`,
      );
  }
  const allTables = headingBody(guide, '## Map discipline and preflight checks to repairs');
  const wholeBodyRow = allTables.split('\n').find((line) => /^\| `whole-body`\s+\|/.test(line)) ?? '';
  for (const phrase of ['every required response key pointer', 'parent pointer'])
    if (!wholeBodyRow.includes(phrase)) failures.push(`gaps.md whole-body row lacks "${phrase}"`);
  const requestShapes = taggedExamples(allTables, 'request-shape');
  const inputBindings = taggedExamples(allTables, 'input-binding');
  if (requestShapes.length !== 1 || inputBindings.length !== 1 || [...allTables.matchAll(/```json\n/g)].length !== 2) {
    failures.push('gaps.md malformed-input examples need one tagged request shape and one tagged input binding');
  } else {
    const requestShape = requestShapes[0];
    const inputBinding = inputBindings[0];
    const contract = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/evaluate-gap-loop/after/evaluation/contract.json'), 'utf8'));
    const operation = contract.permittedInterfaces.flatMap((entry) => entry.operations).find((entry) => entry.operationId === 'review');
    const typedStep = contract.interactionPlan.find((step) => step.stepId === 'typed-file');
    if (!operation || !typedStep) {
      failures.push('gaps.md malformed-input example fixture is missing its review operation or typed step');
    } else {
      const key = Object.keys(inputBinding)[0];
      if (
        Object.keys(inputBinding).length !== 1 ||
        inputBinding[key]?.matcher !== 'type-violating' ||
        !requestShape.permittedKeys?.includes(key) ||
        requestShape.types?.[key] !== 'string'
      )
        failures.push('gaps.md malformed-input examples must bind a declared string key with a type-violating matcher');
      operation.requestShape.stdin.requiredKeys.push(...requestShape.requiredKeys);
      operation.requestShape.stdin.permittedKeys.push(...requestShape.permittedKeys);
      Object.assign(operation.requestShape.stdin.types, requestShape.types);
      Object.assign(typedStep.inputBinding.stdin, inputBinding);
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-gaps-example-'));
      try {
        assertEngineSuccess('compile', contract, tempRoot, 'gaps.md malformed-input examples', failures);
      } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      }
    }
  }
  const discipline = allTables.split('\n\n| Preflight check')[0];
  const preflight = '| Preflight check' + (allTables.split('\n\n| Preflight check')[1] ?? '');
  const mappingRows = (content) =>
    content
      .split('\n')
      .filter((line) => line.startsWith('| `'))
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
  const keys = (content) => mappingRows(content).map((row) => row[0].replaceAll('`', ''));
  if (JSON.stringify(keys(discipline)) !== JSON.stringify([...engine.DISCIPLINE_RULES]))
    failures.push('gaps.md discipline rule key set changed');
  const preflightSchema = JSON.parse(fs.readFileSync(engineSchemaPath('preflight-verdict.schema.json'), 'utf8'));
  const preflightKinds = preflightSchema.properties.checks.items.properties.kind.enum;
  if (JSON.stringify(keys(preflight)) !== JSON.stringify(preflightKinds)) failures.push('gaps.md preflight check key set changed');
  for (const row of [...mappingRows(discipline), ...mappingRows(preflight)])
    if (row.length !== 2 || !concreteRepair(row[1])) failures.push(`gaps.md lacks concrete repair: ${row.join(' | ')}`);
  const ad10 = fs
    .readFileSync(path.join(__dirname, '..', '_bmad-output/planning-artifacts/evaluate/ARCHITECTURE-SPINE.md'), 'utf8')
    .split('### AD-10:')[1]
    ?.split('### AD-11:')[0];
  if (!ad10) failures.push('AD-10 source table is unavailable');
  const sourceClasses = new Map(
    [...(ad10 ?? '').matchAll(/^\|\s*(\d+)\s*\|\s*`?(eval-quality(?:-gates)?|tea-evaluate)`?\s*\|\s*([^|]+)\|/gm)].map(
      ([, exit, source, classText]) => [`${source} ${exit}`, classText.trim().replaceAll(/\s+/g, ' ')],
    ),
  );
  const exits = [...sourceClasses.keys()];
  const expectedClasses = new Map([
    ['eval-quality 0', ['pass or CONCERNS', 'pass. CONCERNS']],
    ['eval-quality 2', ['target behavior failure or evidence integrity', 'target behavior failure, or evidence or lineage integrity']],
    ['eval-quality 3', ['infrastructure or integrity', 'infrastructure or integrity']],
    ['eval-quality 4', ['contract authoring defect', 'contract authoring defect']],
    ['eval-quality 5', ['runtime fault', 'runtime fault']],
    ['eval-quality 64', ['wiring defect', 'wiring defect']],
    ['tea-evaluate 10', ['authoring defect', 'authoring defect']],
    ['tea-evaluate 11', ['evaluation weakness', 'evaluation weakness']],
    ['tea-evaluate 12', ['infrastructure', 'infrastructure: workspace']],
    ['tea-evaluate 13', ['evaluation evidence drift', 'evaluation evidence drift']],
    ['tea-evaluate 64', ['wiring defect', 'wiring defect']],
    ['eval-quality-gates 1', ['repository policy violation', 'repository policy violation']],
    ['eval-quality-gates 64', ['wiring defect', 'wiring defect']],
  ]);
  const rows = tableRows(
    guide,
    '## Map AD-10 exits and classes to repairs',
    ['Source and exit', 'AD-10 class', 'Concrete repair'],
    failures,
  );
  if (
    exits.length !== expectedClasses.size ||
    JSON.stringify(rows.map((row) => row[0].replaceAll('`', '')).sort()) !== JSON.stringify(exits.sort()) ||
    rows.some((row) => {
      const key = row[0].replaceAll('`', '');
      const [guideClass, sourceClass] = expectedClasses.get(key) ?? [];
      return row.length !== 3 || row[1] !== guideClass || !sourceClasses.get(key)?.includes(sourceClass) || !concreteRepair(row[2]);
    })
  )
    failures.push('gaps.md AD-10 exit mapping changed');
  requireText(guide, '`ci --tier pr` exits 13 on drift', 'gaps.md exit 13', failures);
  requireText(guide, 'run `tea-evaluate compare --accept` once the adopter confirms', 'gaps.md exit 13 accept', failures);
  requireText(guide, 'a framework result with no grade', 'gaps.md exit 12', failures);
  requireText(
    guide,
    'an assertion that runs adopter code, calls a model or would report a grade the target did not earn; see `evaluator.md`',
    'gaps.md exit 12',
    failures,
  );
  // Story 1.44: an installed framework that is missing, different or changed is the same class, with its two recoveries.
  requireText(
    guide,
    'an installed framework that is missing, differs from `evaluator/frameworks.json` or changes during the run',
    'gaps.md exit 12',
    failures,
  );
  requireText(guide, 'update `frameworks.json` and `LEARNED.md` together after a deliberate upgrade', 'gaps.md exit 12', failures);
  for (const marker of [
    'score` exit 3',
    'For a development `score` exit 3',
    'For a held-out score failure, read only its `gap-view.json` row',
    'score.json',
    'stdout and stderr diagnostics',
    'gap-view.json',
    '{test_artifacts}/evaluate/<evaluationId>/gap-report.md',
    'prior and new invocation IDs',
    'runs/<invocationId>/scores/<scoreInvocationId>/<probeId>/score.json',
  ])
    requireText(guide, marker, 'gaps.md', failures);
  const loop = headingBody(guide, '## Author, rerun and rescore');
  requireText(loop, 'corpus-index.json', 'gaps.md rerun loop', failures);
  for (const command of [
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate digest --evaluation <evaluation-folder>',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check --evaluation <evaluation-folder>',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality compile --in <evaluation-folder>/contract.json --out <evaluation-folder>/compiled-contract.json',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality seal --in <evaluation-folder>/contract.json --out <evaluation-folder>/sealed-brief.json',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate run --evaluation <evaluation-folder> --partition development',
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate score --evaluation <evaluation-folder> --run <invocationId>',
    './node_modules/.bin/eval-quality',
    'node cli/evaluate.js',
  ])
    requireText(loop, command, 'gaps.md executable repair loop', failures);
  const steps = loop.split('\n').filter((line) => /^\d+\. /.test(line));
  if (steps.length !== 6 || steps.some((step, index) => !step.startsWith(`${index + 1}. `)))
    failures.push('gaps.md author, rerun and rescore loop order changed');
  for (const [index, marker] of [
    'Name one gap',
    'Author the missing probe',
    'tea-evaluate digest --evaluation <evaluation-folder>',
    'run --evaluation <evaluation-folder> --partition development',
    'before and after',
    'held-out partition',
  ].entries())
    if (!steps[index]?.includes(marker)) failures.push(`gaps.md loop step ${index + 1} changed`);
  for (const marker of [
    'strength-aggregate.json',
    'does-not-meet',
    '`absent`, `refused`, `mismatch` or `failed`',
    'blocks every class-wide claim',
  ])
    if (!steps[5]?.includes(marker)) failures.push(`gaps.md loop step 6 no longer reads the run-wide aggregate (${marker})`);
  if (
    !steps[2]?.includes('tea-evaluate check --evaluation <evaluation-folder>') ||
    steps[2].indexOf('tea-evaluate digest') >= steps[2].indexOf('tea-evaluate check')
  )
    failures.push('gaps.md must digest the corpus before check');
}

/** The gate names the installed eval-quality-gates binary lists, read from its own help text. */
function installedGateNames() {
  const packagePath = require.resolve('eval-quality/package.json');
  const manifest = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  const binary = path.join(path.dirname(packagePath), manifest.bin['eval-quality-gates']);
  const run = spawnSync(process.execPath, [binary, '--help'], { encoding: 'utf8' });
  return [...run.stdout.matchAll(/^ {2}([a-z]+(?:-[a-z]+)*) {2,}every /gm)].map((match) => match[1]);
}

/** A repository file a reason cites. */
const CI_FILE_TOKEN = /[.\w/-]+\.(?:yml|yaml|md|json|mjs)\b/g;

/** The paragraph that starts with `Worked example.` in a section. */
function workedExample(body) {
  return body.split('\n\n').find((paragraph) => paragraph.startsWith('Worked example.')) ?? '';
}

/** The assets the ci guide is held to, read once and replaceable by a negative case. */
function ciAssets() {
  return {
    template: JSON.parse(fs.readFileSync(ASSET('evaluation-ci-plan.template.json'), 'utf8')),
    readme: fs.readFileSync(ASSET('README.md'), 'utf8'),
  };
}

/** The template as the stage leaves it: the evaluation folder replaced in every command and the reasons written. */
function filledTemplate(template) {
  return JSON.parse(
    JSON.stringify(template)
      .replaceAll('<evaluation-folder>', 'evals/example')
      .replaceAll('"reason":""', '"reason":"The inspection read .github/workflows/ci.yml."'),
  );
}

/** The ci stage guide (Story 2.4): inspection headings, placement rules, the plan template and the tagged plan examples. */
function checkCiGuidance(guide, failures, assets = ciAssets(), egressProblems = []) {
  const plan = require('../cli/lib/evaluate/ci-plan');
  checkPrChecklist(guide, failures);
  const INSPECTIONS = [
    [
      '## Inspect existing CI',
      [
        'platform',
        'workflow',
        'events that start it',
        'checks the adopter requires before merge',
        'which events receive which secrets',
        'in one message',
        'hands off in create mode',
      ],
      [
        '.github/workflows/ci.yml',
        '.github/workflows/nightly.yml',
        '${{ secrets.RESERVATION_MODEL_KEY }}',
        'The adopter confirms that `ci` is the one required check',
        'a scheduled run has the key, so a live check that calls the model has a home on `scheduled`',
      ],
    ],
    [
      '## Inspect the merge flow',
      ['branch protection', 'merge queue', 'review', 'Every repository has a post-merge event', 'no reason to move a `merge` check'],
      ['`CONTRIBUTING.md`', '`merge_group`', 'keeps its `merge` default', 'ten minutes', 'forty'],
    ],
    [
      '## Inspect the release flow',
      [
        'tag-triggered publish workflows',
        'deploy workflows',
        'cadence',
        "whatever starts the repository's release or deploy workflow",
        'A `scheduled` run gates nothing unless the deploy waits for it',
      ],
      ['`.github/workflows/release.yml`', '`NPM_TOKEN`', '`docs/RELEASING.md`', 'The tag push is the `release` event'],
    ],
    [
      '## Inspect the risk profile',
      ['severities', 'cost of one live trial', 'reach of a missed defect', '`critical` behaviors justify blocking `release`'],
      [
        'one `critical` behavior',
        'three trials over thirteen probes',
        'about forty model calls',
        'run the live set nightly on `scheduled` and again on `release`, and never on `pr`',
      ],
    ],
  ];
  for (const heading of [
    ...INSPECTIONS.map(([name]) => name),
    '## Place each check',
    '## Gate the publish or deploy job',
    '## Keep the deterministic checks on pr',
    '## Place the live checks',
    '## Offer eval-quality-gates',
    '## Write the plan',
    '## Hand the plan to framework setup with CI scope',
  ])
    requireHeading(guide, heading, 'ci.md', failures);
  for (const [heading, markers, example] of INSPECTIONS) {
    for (const marker of markers) requireText(headingBody(guide, heading), marker, `ci.md ${heading}`, failures);
    const paragraph = workedExample(headingBody(guide, heading));
    if (paragraph === '') failures.push(`ci.md ${heading} has no paragraph that starts with "Worked example."`);
    for (const marker of example) requireText(paragraph, marker, `ci.md ${heading} worked example`, failures);
  }

  // The defaults are the runtime's: the guide points at them and the template carries them, and no table copies them.
  const place = headingBody(guide, '## Place each check');
  for (const marker of [
    "Start every check at AD-10's default tier",
    '`DEFAULT_TIERS` in the installed `ci-plan.js`',
    '`assets/evaluation-ci-plan.template.json` carries every one as data',
    'copy no table',
  ])
    requireText(place, marker, 'ci.md default tiers', failures);
  if (/^\|.*\|\s*$/m.test(guide)) failures.push('ci.md carries a table, which would copy AD-10 default tiers');
  for (const [label, ids] of [
    ['deterministic', plan.DETERMINISTIC_CHECKS],
    ['live', plan.LIVE_CHECKS],
  ]) {
    const sentence = place.match(new RegExp(`The ${label} set \\(([^)]*)\\)`))?.[1];
    const named = [...(sentence ?? '').matchAll(/`([a-z-]+)`/g)].map((match) => match[1]);
    if (JSON.stringify(named) !== JSON.stringify(ids))
      failures.push(`ci.md names the ${label} set as ${JSON.stringify(named)}, the runtime holds ${JSON.stringify(ids)}`);
  }
  for (const marker of [
    '`placement`: the chosen `tier`, the `defaultTier` and a `reason`',
    'Write the `reason` for every check, default placements included',
    "name the file or the adopter's answer the placement came from",
    'Record `defaultTier` as the tier AD-10 gives the check for this adopter',
    'is a deviation: the runtime refuses it without a reason',
    'has the tier of its own entry as its default',
    '`preflight-live` defaults to `merge` on every entry the plan keeps',
    'lists every deviation with its reason',
    '`preflight-live` defaults to `merge` when the target needs no secret',
  ])
    requireText(place, marker, 'ci.md placement rules', failures);
  const pr = headingBody(guide, '## Keep the deterministic checks on pr');
  for (const marker of [
    'the gameability arm (`gameability`), contract-source freshness (part of `check`) and oracle-versus-scorer agreement (`oracle-agreement`) on `pr`',
    'No inspection moves them',
    'CAP-11 requires them on every pull request and the runtime refuses a plan that places one elsewhere',
    'Every check that reads `baseline/` (`replay`, `gameability`, `oracle-agreement`, and `twin-run` and `strength-comparison` on the live tiers) exits 64',
    'tea-evaluate compare --evaluation <evaluation-folder> --accept',
  ])
    requireText(pr, marker, 'ci.md pr placement', failures);
  const live = headingBody(guide, '## Place the live checks');
  for (const marker of [
    'the held-out partition (`held-out`) on `scheduled` and `release`',
    'judge calibration (`judge-calibration`) on `scheduled` and `release` whenever the contract declares a rubric',
    'Never place a live check on `pr`',
    'a live `preflight-live` on `merge` when the target needs no secret and the merge flow allows its run time',
    "A skill or agent target always needs the runner's model credentials, so its live tiers are `scheduled`, `release` and manual dispatch only",
    '`schedule` and `manual-dispatch` for `scheduled`',
    "Declare the runner's credential keys as `permittedEnvironmentKeys`",
    'registry `environmentKeys`',
    'Keys carry names alone.',
    'the same names as the CI secrets to add',
    "Keep the template's `enforcement` values",
  ])
    requireText(live, marker, 'ci.md live placement', failures);
  // Story 1.84: on Linux the live checks need the entry's `egress` authorization, which the proxy serves as `CONNECT` tunnels.
  for (const line of [
    "On Linux the live checks also need the target's registry entry to carry the `egress` authorization for the hosts it reaches.",
    "A confined Linux target runs in a network namespace with a loopback and nothing else, so read the entry's `egress` and add the model provider's host, port and the addresses the host resolves to now when an item is missing, as the example shows.",
    "The runtime's proxy carries `CONNECT` tunnels for a listed host and port, so a client that opens none has no route.",
    'An entry that lists no `egress` reaches no host, and macOS ignores the field.',
  ])
    requireLine(live, line, 'ci.md live placement', failures);
  checkRetiredNetwork(guide, failures, 'ci.md');
  const gate = headingBody(guide, '## Gate the publish or deploy job');
  for (const line of [
    'An evaluation job that no other job waits for reports and blocks nothing that ships.',
    'When the release flow inspection found a publish or deploy job that must not run before the evaluation passes, set `gates` on a check of the tier whose evaluation job should stop it, with the job\'s id from its workflow file: `"gates": ["publish"]` for a job `publish` in `release.yml`.',
    "The `release` tier is the usual home, since its event is the one that starts the repository's release or deploy workflow.",
    "Name in the `trigger` of every check on the gating tier each event that starts the gated job's workflow.",
    "When that workflow also starts on `workflow_dispatch`, as a nightly `deploy.yml` does, list `manual-dispatch` beside `release`, since the CI skill refuses a gate whose job already ran on an event where the tier's evaluation job is skipped.",
    "The jobs a tier gates are the union of `gates` over the checks the plan places on that tier, so name a job once, on any check of the tier, and a name repeated across the tier's checks is merged.",
    '`check` accepts a job id and reports any other name under rule `gates`; it cannot tell whether the repository holds that job, which `bmad-tea-framework` answers when it renders the wait.',
    "The wait holds best when the job lives in the workflow file the CI skill edits, which holds the evaluation jobs too: the job then waits through `needs`, and the step refuses the plan when the job already ran in a run where the tier's evaluation job is skipped, such as a deploy on every `push` beside an evaluation job guarded to tags, or when the evaluation job runs on a run the job did not run on before, such as a `workflow_dispatch` the plan adds to a tag-push release file, while a run the render adds that the evaluation job skips is skipped through the wait and is no conflict.",
    'A job in another workflow file waits through a `workflow_run` trigger, which the step refuses for a pull request tier, for a tier whose evaluation job carries a ref or cron guard, and for a job with its own `needs`, `if:` or ref and event contexts, so hand the CI skill the workflow file that holds the job when you can.',
    'Leave `gates` out when the inspection found no such job or the adopter declined the gate, and say which in the `reason` of the release entries.',
    "The field creates no event: a tier whose only event another tier took still has no event of its own, and the CI skill's summary names it.",
  ])
    requireLine(gate, line, 'ci.md gating', failures);
  const gates = headingBody(guide, '## Offer eval-quality-gates');
  for (const marker of [
    'is opt-in',
    'add only the ones the adopter adopts',
    'npm exec --prefix {tea_evaluations_folder} -- eval-quality-gates --help',
    'never guess a section',
    'add a section for each adopted gate and never rewrite, reorder or reformat a section that exists',
    'adopt it as it stands',
    'joins the plan as a `gate` check on `pr`',
    'its `command` is led by `eval-quality-gates`',
  ])
    requireText(gates, marker, 'ci.md gates', failures);
  const write = headingBody(guide, '## Write the plan');
  for (const marker of [
    'assets/evaluation-ci-plan.template.json',
    '<evaluation-folder>/ci/evaluation-ci-plan.json',
    'fill every `reason`',
    '`evaluation.json` `tiers` that differ from the tiers the plan places a check on',
    'a `<evaluation-folder>` left in a command or an evidence path',
    'each with the repair in its message',
    'so apply the repair its message names',
    'A contract that declares a rubric keeps `judge-calibration` on every live tier the plan uses.',
    'repair every `ci-plan` finding',
    'leave `<invocationId>` literal',
    'Delete the checks the evaluation cannot run',
    '`judge-calibration` when the contract declares no rubric and `gameability` when no probe takes the gameability route, which pass as no-ops',
    'Keep the one `preflight-live` set that fits',
    'set `gates` as `Gate the publish or deploy job` says',
    '`api-conformance` for an evaluation that declares no HTTP target, which `check` reports as an `applicability` finding',
    'edit it in place',
    'Show the adopter the placement table with each deviation and its reason before the hand-off.',
    'once they confirm it, accept it with',
    'tea-evaluate compare --evaluation <evaluation-folder> --accept',
    'An adopter who declines leaves the baseline an open item',
    'With no accepted baseline and no pending plan, skip the tier runs and record that in the `## CI` section',
    "and Stage 11's guide lists the repair for each exit",
    'tea-evaluate ci --evaluation <evaluation-folder> --tier <tier>',
    'for each tier that can run on this machine',
    'show the adopter each exit',
    'A blocking exit names the stage that owns its repair',
    'an oracle that disagrees with its scorer returns to Stage 5',
    'a strength floor on a class with no eligible probe returns to Stage 3 or Stage 8',
    'Record the exit and that stage in the `## CI` section, tell the adopter, and carry on with the hand-off',
    'Record every tier the plan places a check on, with its exit or the reason it was not run',
    'or a single entry moved off its default',
    'the `merge` entry when the target needs no secret, the `scheduled` and `release` entries when it does',
  ])
    requireText(write, marker, 'ci.md write the plan', failures);
  const handoff = headingBody(guide, '## Hand the plan to framework setup with CI scope');
  for (const marker of [
    'Invoke `bmad-tea-framework` with explicit CI setup scope and Edit operation',
    'or Create when the inspection found no pipeline file',
    'Its CI phase detects `ci/evaluation-ci-plan.json`, validates it and renders it',
    'the rendering rules belong to `bmad-tea-framework`, so never read or apply its files from here',
    'Name in the request the concrete event of this repository for each tier it should render',
    "Framework's CI phase renders each `gates` entry as a wait of the named job on the evaluation job of the tier",
    'its summary reports the edit to the job, a name that matches no job and a conflicting gate',
    'so relay that report to the adopter',
    'When the plan gates a job, invoke it on the workflow file that holds that job.',
    "give the adopter the request and the plan's path and record the hand-off as an open item in the inspection record",
    'a declined baseline or a missing `bmad-tea-framework` stays a named open item in the `## CI` section and does not reopen the stage',
    'Stage 12 is complete when the plan passes `check`',
    'the secrets the live tiers need',
    'every tier that exited non-zero with the stage that owns its repair',
    'each publish or deploy job that waits for the evaluation job through `gates`, with every such job the plan leaves ungated and the reason',
  ])
    requireText(handoff, marker, 'ci.md hand-off', failures);
  if (guide.includes('bmad-tea-framework/'))
    failures.push('ci.md names a file inside bmad-tea-framework; invoke the skill instead of reaching into it');
  for (const marker of [
    "Write the findings of every inspection as a `## CI` section of the run's inspection record at `{test_artifacts}/evaluate/<evaluationId>/inspection-record.md`",
    'end the section with the hand-off status',
  ])
    requireText(headingBody(guide, '## Inspect existing CI'), marker, 'ci.md working state', failures);
  for (const marker of [
    'name the missing prerequisite and return to its stage before inspecting CI',
    "Inside TeA's own package, run `node cli/evaluate.js` from the repository root.",
  ])
    requireText(guide, marker, 'ci.md orientation', failures);

  // Round 2: the rules the first markers left unread, one sentence each.
  const roundTwo = [
    [
      '## Inspect the merge flow',
      [
        'Squash merges and the absence of a queue are therefore no reason to move a `merge` check.',
        'The reason to move one is cost or risk the adopter states',
        'Every repository has a post-merge event',
      ],
    ],
    [
      '## Inspect the release flow',
      [
        "or the deploy workflow's own trigger, a nightly one included",
        'A repository with none of these gets a published release from step-03b, and the reason says so.',
        'A `scheduled` run gates nothing unless the deploy waits for it.',
        'Record each publish or deploy job by the id of the job and the workflow file that holds it, since the plan names a job to gate by that id.',
      ],
    ],
    [
      '## Inspect the risk profile',
      [
        'When severity and cost do not justify a scheduled run, delete the scheduled entries and say why in the `reason` of the release entries.',
      ],
    ],
    [
      '## Place each check',
      [
        '`preflight-live` defaults to `merge` when the target needs no secret and to `scheduled` and `release` otherwise.',
        'a target needs a secret when the registry names `environmentKeys` or the target is a skill or agent runner.',
        '`replay`) needs no secret and calls no model.',
        'needs a live target, a model judge or a run to compare.',
      ],
    ],
    [
      '## Place the live checks',
      [
        'Without a schedule trigger in the repository, say so in the `reason` and put the set on `release`.',
        'and `release` for `release`, with `manual-dispatch` beside it when the gated workflow starts on `workflow_dispatch`.',
        'places the live set twice at its defaults: on `scheduled` for `.github/workflows/nightly.yml`, and on `release` for the trigger of the deploy workflow in `.github/workflows/deploy.yml`',
        'That workflow also starts on `workflow_dispatch`, so the release checks list `manual-dispatch` beside `release`.',
      ],
    ],
    [
      '## Write the plan',
      [
        'it reports a `trigger` its tier does not use',
        'a `preflight-live` default that disagrees with the registry and a check with no `reason`',
        'A deterministic check placed off `pr`, a live check on `pr` and a command not led by its tool are authoring defects too.',
        'show the adopter the latest clean scored run and, once they confirm it, accept it',
        '(`pr` always, and each live tier whose target launches here and whose credentials exist)',
      ],
    ],
  ];
  for (const [heading, markers] of roundTwo)
    for (const marker of markers) requireText(headingBody(guide, heading), marker, `ci.md ${heading} (round 2)`, failures);

  // Rendering belongs to the CI skill, and an adopter never runs the unclaimed registry name.
  const prose = guide.replaceAll(/```[\s\S]*?```/g, '');
  for (const forbidden of [
    'if: always()',
    'upload-artifact',
    'continue-on-error',
    'actions/checkout',
    'npm ci --prefix',
    'npm install --prefix',
    'job per tier',
    'step per tier',
    'runs/` upload',
    'upload of the',
    'runs the `pr` tier first',
  ])
    if (prose.includes(forbidden)) failures.push(`ci.md restates a rendering rule of bmad-tea-framework: ${forbidden}`);
  // Phrases that would turn an AC-critical rule around.
  for (const forbidden of [
    'on `pr` too',
    'adopter prefers',
    'Add all the gates',
    'every gate',
    'Show the adopter nothing',
    'optional step',
    'a missing merge queue',
    'may run on `pr`',
    'may need a secret',
    'may be moved off `pr`',
  ]) {
    if (prose.includes(forbidden)) failures.push(`ci.md carries a phrase that reverses a rule: ${forbidden}`);
  }
  const warning = 'A bare `npx tea-evaluate` fetches an unclaimed registry name, so never write it for an adopter.';
  requireText(guide, warning, 'ci.md AD-20', failures);
  const withoutWarning = prose.replace(warning, '');
  if (/\bnpx\b/.test(withoutWarning)) failures.push('ci.md writes npx outside its one warning sentence');
  const spans = [...withoutWarning.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
  for (const span of spans) {
    for (const tool of ['tea-evaluate', 'eval-quality-gates']) {
      if (!new RegExp(`\\b${tool}\\b`).test(span)) continue;
      const adopter = span.includes(`npm exec --prefix {tea_evaluations_folder} -- ${tool}`);
      const local = tool === 'tea-evaluate' && span.startsWith('node cli/evaluate.js');
      if (!adopter && !local && /\s/.test(span.trim())) failures.push(`ci.md writes a command without the --prefix form: ${span}`);
    }
  }
  const unticked = withoutWarning.replaceAll(/`[^`\n]+`/g, '');
  if (/\b(?:tea-evaluate|eval-quality-gates) [a-z-]+ /.test(unticked)) failures.push('ci.md writes a command outside a code span');
  const installed = '{tea_evaluations_folder}/node_modules/bmad-method-test-architecture-enterprise/cli/lib/evaluate';
  for (const pointer of [`${installed}/schemas/evaluation-ci-plan.schema.json`, `${installed}/ci-plan.js`])
    requireText(guide, pointer, 'ci.md runtime pointer', failures);

  // The plan examples meet the runtime's schema and placement rules and the shape of the template.
  const plans = taggedExamples(guide, 'ci-plan');
  if (plans.length !== 2) failures.push(`ci.md needs two tagged ci-plan examples; found ${plans.length}`);
  for (const [index, example] of plans.entries()) {
    const found = plan.planFindings(example);
    if (found.length > 0) failures.push(`ci.md ci-plan example ${index + 1} fails the runtime: ${JSON.stringify(found)}`);
    for (const entry of example.checks ?? []) {
      for (const problem of planEntryShapeProblems(entry, `ci.md ci-plan example ${index + 1}`, { subsetTriggers: index === 1 }))
        failures.push(problem);
      if ((entry.placement?.reason?.match(CI_FILE_TOKEN) ?? []).length === 0)
        failures.push(`ci.md ci-plan example ${index + 1} gives ${entry.id} a reason that cites no file`);
    }
  }
  for (const entry of plans[1]?.checks ?? []) {
    const reason = entry.placement?.reason ?? '';
    const anchors = {
      scheduled: ['.github/workflows/nightly.yml', '.github/workflows/deploy.yml'],
      release: ['.github/workflows/deploy.yml', '.github/workflows/nightly.yml'],
    }[entry.placement?.tier];
    if (anchors === undefined || !reason.includes(anchors[0]) || reason.includes(anchors[1]))
      failures.push(`ci.md second ci-plan example anchors ${entry.id} on ${entry.placement?.tier} to the wrong workflow`);
  }
  for (const entry of plans[0]?.checks ?? [])
    if (
      entry.placement?.defaultTier === 'merge' &&
      entry.placement.tier !== 'merge' &&
      /merge queue|no queue|squash/i.test(entry.placement.reason ?? '')
    )
      failures.push('ci.md first ci-plan example moves a merge check for the lack of a queue, which the merge-flow section rules out');
  const deviation = plans[0]?.checks?.find((entry) => entry.placement.tier !== entry.placement.defaultTier);
  if (deviation === undefined) failures.push('ci.md has no ci-plan example that deviates from the default tier');
  else {
    const stripped = structuredClone(plans[0]);
    for (const entry of stripped.checks) delete entry.placement.reason;
    if (!plan.planFindings(stripped).some((item) => item.rule === 'placement-reason'))
      failures.push('ci.md deviation example does not exercise the runtime reason rule');
  }
  if (!plans[0]?.checks?.some((entry) => entry.placement.tier === entry.placement.defaultTier))
    failures.push('ci.md first ci-plan example shows no placement at its default');
  if (plans[1]?.checks?.some((entry) => entry.placement.tier !== entry.placement.defaultTier))
    failures.push('ci.md second ci-plan example moves a check off its default, where the text says it keeps the defaults');
  if (plans[0] && plans[1] && JSON.stringify(plans[0]) === JSON.stringify(plans[1]))
    failures.push('ci.md two ci-plan examples are identical, so the guide does not show a placement that differs');
  // The first example gates a job the release workflow holds, by the id the runtime accepts, on one check of the release tier.
  const gated = (plans[0]?.checks ?? []).filter((entry) => entry.gates !== undefined);
  if (gated.length !== 1 || gated[0].placement?.tier !== 'release' || JSON.stringify(gated[0].gates) !== JSON.stringify(['publish']))
    failures.push('ci.md first ci-plan example does not gate the publish job on one check of the release tier');
  if (gated[0] !== undefined && !/publish job of \.github\/workflows\/release\.yml/.test(gated[0].placement?.reason ?? ''))
    failures.push('ci.md first ci-plan example gives the gated check a reason that does not name the job and its workflow');
  if (!plans[1]?.checks?.some((entry) => entry.placement?.tier === 'release' && entry.trigger?.includes('manual-dispatch')))
    failures.push(
      'ci.md second ci-plan example does not list manual-dispatch beside release for a deploy workflow that starts on workflow_dispatch',
    );
  if (plans[1]?.checks?.some((entry) => entry.gates !== undefined))
    failures.push('ci.md second ci-plan example gates a job, where the text leaves the nightly deploy ungated');

  // The credential keys sit in a registry entry the runtime accepts.
  const registries = taggedExamples(guide, 'ci-registry');
  if (registries.length !== 1 || !(registries[0]?.environmentKeys?.length > 0))
    failures.push('ci.md needs one registry example that declares credential keys');
  else {
    const validate = new Ajv({ strict: false, allErrors: true }).compile(
      JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluation.schema.json'), 'utf8')),
    );
    const starter = JSON.parse(fs.readFileSync(ASSET('evaluation.json'), 'utf8'));
    if (!validate({ ...starter, registry: registries }))
      failures.push(`ci.md registry example fails the runtime schema: ${JSON.stringify(validate.errors)}`);
    if (registries[0].environmentKeys.some((key) => !/^[A-Z][A-Z0-9_]*$/.test(key)))
      failures.push('ci.md registry example names a value or a non-key');
    // Story 1.84: the skill target's entry authorizes the model provider with the harness guide's `egress` item, and `check` accepts it.
    const [harnessEntry] = taggedExamples(fs.readFileSync(REFERENCE('harness'), 'utf8'), 'registry');
    if (!Array.isArray(harnessEntry?.egress) || harnessEntry.egress.length === 0)
      failures.push("harness.md's tagged registry example lists no `egress` for ci.md's example to match");
    else if (!util.isDeepStrictEqual(registries[0].egress, harnessEntry.egress))
      failures.push("ci.md registry example's `egress` differs from the harness guide's registry example");
    for (const problem of egressProblems) failures.push(`ci.md registry example fails the runtime's egress check: ${problem}`);
  }

  // The gate example: a gate the installed binary lists, a section added beside untouched ones, a check led by the binary.
  const names = installedGateNames();
  if (names.length < 8) failures.push(`the installed eval-quality-gates lists ${names.length} gates; expected eight or more`);
  const [before] = taggedExamples(guide, 'gates-config-before');
  const [after] = taggedExamples(guide, 'gates-config-after');
  const [gatePlan] = taggedExamples(guide, 'gate-check');
  if (!before || !after || !gatePlan) failures.push('ci.md lacks the gates-config-before, gates-config-after or gate-check example');
  else {
    const added = Object.keys(after).filter((key) => !(key in before));
    for (const key of Object.keys(before))
      if (JSON.stringify(after[key]) !== JSON.stringify(before[key]))
        failures.push(`ci.md gates example rewrites the existing ${key} section`);
    if (added.length !== 1 || !names.includes(added[0]))
      failures.push(`ci.md gates example adds ${JSON.stringify(added)}, which is not one gate the binary lists`);
    const found = plan.planFindings(gatePlan);
    if (found.length > 0) failures.push(`ci.md gate-check example fails the runtime: ${JSON.stringify(found)}`);
    const entry = gatePlan.checks?.[0];
    if (
      entry?.kind !== 'gate' ||
      entry.id !== added[0] ||
      entry.command?.[0] !== 'eval-quality-gates' ||
      entry.command[1] !== added[0] ||
      entry.placement?.tier !== 'pr'
    )
      failures.push('ci.md gate-check example is not the adopted gate as a pr gate check');
    for (const problem of planEntryShapeProblems(entry ?? { placement: {} }, 'ci.md gate-check example')) failures.push(problem);
  }

  // The plan template: it fails `check` until the stage replaces `<evaluation-folder>` and writes the reasons, and it validates once
  // they are in; every default is present with its shape.
  const { template, readme } = assets;
  const rawRules = new Set(plan.planFindings(template).map((found) => found.rule));
  for (const rule of ['placeholder', 'placement-reason'])
    if (!rawRules.has(rule))
      failures.push(`assets/evaluation-ci-plan.template.json passes the ${rule} rule as shipped, so check would not ask the stage for it`);
  const stageFilled = filledTemplate(template);
  const templateFindings = plan.planFindings(stageFilled);
  if (templateFindings.length > 0)
    failures.push(`assets/evaluation-ci-plan.template.json fails the runtime once the stage fills it: ${JSON.stringify(templateFindings)}`);
  const present = new Set(template.checks.map((entry) => `${entry.id}:${entry.placement.tier}`));
  for (const [id, tiers] of Object.entries(plan.DEFAULT_TIERS))
    for (const tier of id === 'preflight-live' ? ['merge', 'scheduled', 'release'] : tiers)
      if (!present.has(`${id}:${tier}`)) failures.push(`assets/evaluation-ci-plan.template.json lacks ${id} on ${tier}`);
  for (const entry of template.checks) {
    const where = `template ${entry.id} on ${entry.placement.tier}`;
    if (entry.placement.tier !== entry.placement.defaultTier) failures.push(`${where} leaves its default tier`);
    if (entry.placement.reason !== '') failures.push(`${where} ships a reason the stage did not write`);
    if (!entry.command.includes('<evaluation-folder>')) failures.push(`${where} names no <evaluation-folder> to replace`);
    if (entry.kind !== 'evaluate') failures.push(`${where} is not an evaluate check`);
    for (const problem of planEntryShapeProblems(entry, 'template')) failures.push(problem);
  }
  requireText(readme, '`evaluation-ci-plan.template.json` becomes `ci/evaluation-ci-plan.json`', 'assets/README.md', failures);
}

/** SKILL.md runs Stage 12: its goal, its resume reads, its body, and no stage reported as pending or unavailable. */
function checkSkillStage12(skillContent, failures) {
  if (!skillContent.includes('finish it with the CI plan that enforces it'))
    failures.push('SKILL.md goal does not finish the evaluation with the CI plan');
  const workflow = skillContent.match(/## Workflow\n([\s\S]*?)(?:\n## |$)/)?.[1] ?? '';
  for (const phrase of ['pending', 'not yet available', 'not available', 'Placeholder'])
    if (workflow.includes(phrase) || /completes through Stage 11/.test(skillContent))
      failures.push(`SKILL.md reports a stage as unfinished: ${phrase}`);
  requireText(skillContent, '`<evaluation-folder>/ci/evaluation-ci-plan.json`, any', 'SKILL.md resume', failures);
  requireText(skillContent, 'any `<evaluation-folder>/target-findings.json`, and any', 'SKILL.md resume', failures);
  const stage11 = headingBody(skillContent, '### Stage 11: Gaps');
  for (const marker of [
    'instrument problem or a target problem',
    '`<evaluation-folder>/target-findings.json`',
    'present every target finding once',
    'this PR, a new PR with a handoff, or declined with a reason',
    'Apply every this-PR change together',
    'run `check --ready` until it exits 0',
    'Load `references/gaps.md`.',
  ])
    requireText(stage11, marker, 'SKILL.md Stage 11', failures);
  for (const marker of ['continue from Stage 7 with `run --before-state`', 'Any other preflight failure stays a stop'])
    requireText(headingBody(skillContent, '### Stage 6: Adapters'), marker, 'SKILL.md Stage 6', failures);
  requireText(
    fs.readFileSync(path.join(SKILL_ROOT, 'references', 'authoring-routing.md'), 'utf8'),
    'to `<evaluation-folder>/target-findings.json`, with every record its findings cite',
    'authoring-routing.md',
    failures,
  );
  requireText(headingBody(skillContent, '## Workflow'), 'Capture target findings from the start', 'SKILL.md workflow', failures);
  if (skillContent.indexOf('Capture target findings from the start') > skillContent.indexOf('### Stage 1: Inspection'))
    failures.push('SKILL.md asks for target findings only after Stage 1');
  for (const [file, marker] of [
    ['inspection.md', 'as an `authoring` target finding as soon as it is seen'],
    ['intake.md', 'record an `authoring` target finding'],
    ['corpus.md', 'is an `authoring` target finding'],
  ])
    requireText(fs.readFileSync(path.join(SKILL_ROOT, 'references', file), 'utf8'), marker, file, failures);
  const stage12 = headingBody(skillContent, '### Stage 12: CI').trim();
  if (
    stage12 !==
    "Inspect the adopter's repository, place each check in a tier, write `<evaluation-folder>/ci/evaluation-ci-plan.json` and hand it to `bmad-tea-framework` with CI setup scope. Load `references/ci.md`."
  )
    failures.push(`SKILL.md Stage 12 reads ${JSON.stringify(stage12)}`);
}

async function main() {
  const failures = [];
  let skillContent;
  try {
    skillContent = fs.readFileSync(SKILL_MD_PATH, 'utf8');
  } catch (error) {
    console.error(`evaluate-guidance: ${error.message}`);
    process.exit(1);
  }

  // Scoped to the "## Workflow" section alone, so an unrelated references/
  // mention elsewhere (the Conventions bullet's own example path) can never
  // shift or pad the extracted stage order.
  const workflowSectionMatch = skillContent.match(/## Workflow\n([\s\S]*?)(?:\n## |$)/);
  if (!workflowSectionMatch) failures.push('SKILL.md has no "## Workflow" section');
  const workflowSection = workflowSectionMatch ? workflowSectionMatch[1] : '';

  const referencedStages = [...workflowSection.matchAll(/^.*\bLoad `references\/([a-z-]+)\.md`/gm)].map((match) => match[1]);
  const uniqueStages = [...new Set(referencedStages)];

  try {
    assert.deepStrictEqual(uniqueStages, EXPECTED_STAGES);
  } catch (error) {
    failures.push(
      `SKILL.md's stage list is ${JSON.stringify(uniqueStages)}, expected ${JSON.stringify(EXPECTED_STAGES)}: ${error.message}`,
    );
  }

  for (const stage of EXPECTED_STAGES) {
    const referencePath = path.join(SKILL_ROOT, 'references', `${stage}.md`);
    if (!fs.existsSync(referencePath)) {
      failures.push(`references/${stage}.md does not exist`);
      continue;
    }
    if (fs.readFileSync(referencePath, 'utf8').trim().length === 0) {
      failures.push(`references/${stage}.md is empty`);
    }
  }

  // The verdict boundary applies to every stage.
  if (!workflowSection.includes('never compute a verdict')) {
    failures.push("SKILL.md's Workflow section has no rule against computing a verdict outside eval-quality's CLI");
  }
  checkSkillStage12(skillContent, failures);
  if (/Placeholder\./.test(fs.readFileSync(REFERENCE('ci'), 'utf8'))) failures.push('references/ci.md is still a placeholder');
  if (!/^description:.*scored behavioral evaluations and repair gaps/m.test(skillContent))
    failures.push('SKILL.md discovery description omits scoring or gap repair');
  const stage6 = headingBody(skillContent, '### Stage 6: Adapters');
  const ignoreBeforePreflight = stage6.indexOf('copy `assets/evaluation-folder.gitignore` to `<evaluation-folder>/.gitignore`');
  const firstPreflight = stage6.indexOf('tea-evaluate preflight');
  if (ignoreBeforePreflight === -1 || firstPreflight === -1 || ignoreBeforePreflight >= firstPreflight)
    failures.push('SKILL.md must install the evaluation ignore file before first preflight');
  const checkMutationBeforeValidation = (content, found) => {
    const local = headingBody(content, '### Stage 6: Adapters');
    const author = local.indexOf('author every `mutations/<mutationId>.mutation.json`');
    const digest = local.indexOf('tea-evaluate digest --evaluation <evaluation-folder>');
    const check = local.indexOf('tea-evaluate check --evaluation <evaluation-folder>');
    if (author === -1 || digest === -1 || check === -1 || author >= digest || digest >= check)
      found.push('SKILL.md must author and digest nominated mutations before Stage 6 check');
    requireText(local, 'load `references/mutation.md`', 'SKILL.md early mutation guide', found);
    requireText(local, 'node cli/evaluate.js digest --evaluation <evaluation-folder>', 'SKILL.md local Stage 6 digest', found);
  };
  checkMutationBeforeValidation(skillContent, failures);
  const mutationOrderingFailures = [];
  checkMutationBeforeValidation(
    skillContent.replace('author every `mutations/<mutationId>.mutation.json`', 'plan every mutation file'),
    mutationOrderingFailures,
  );
  if (mutationOrderingFailures.length === 0) failures.push('SKILL.md Stage 6 mutation authoring removal passed its guidance check');
  const checkLocalStage6 = (content, found) => {
    const local = headingBody(content, '### Stage 6: Adapters');
    for (const command of [
      'node cli/evaluate.js check --evaluation <evaluation-folder>',
      './node_modules/.bin/eval-quality compile --in <evaluation-folder>/contract.json --out <evaluation-folder>/compiled-contract.json',
      './node_modules/.bin/eval-quality seal --in <evaluation-folder>/contract.json --out <evaluation-folder>/sealed-brief.json',
      'node cli/evaluate.js preflight --evaluation <evaluation-folder>',
    ])
      requireText(local, command, 'SKILL.md local Stage 6 sequence', found);
  };
  checkLocalStage6(skillContent, failures);
  const removedLocalEngine = skillContent.replace(
    './node_modules/.bin/eval-quality compile --in <evaluation-folder>/contract.json',
    'eval-quality compile --in <evaluation-folder>/contract.json',
  );
  const localFailures = [];
  checkLocalStage6(removedLocalEngine, localFailures);
  if (localFailures.length === 0) failures.push('SKILL.md local Stage 6 engine removal passed its guidance check');
  // Story 1.111: Stage 6 preflights the development partition in both forms, says when the flag is required and keeps the held-out
  // preflight after the development review, so a worker that follows SKILL.md alone never launches the held-out request.
  const STAGE6_DEVELOPMENT_ADOPTER =
    'npm exec --prefix {tea_evaluations_folder} -- tea-evaluate preflight --evaluation <evaluation-folder> --partition development';
  const STAGE6_DEVELOPMENT_LOCAL = 'node cli/evaluate.js preflight --evaluation <evaluation-folder> --partition development';
  const STAGE6_FLAG_RULE =
    'The flag is required only when `evaluation.json` declares a `partitionPlan`, and a preflight with no `--partition` over one exits 64.';
  const STAGE6_HELD_OUT_CLAUSE = 'Held-out preflight (`--partition held-out`) runs only after the development review.';
  const checkStage6Partition = (content, found) => {
    const local = headingBody(content, '### Stage 6: Adapters');
    for (const marker of [STAGE6_DEVELOPMENT_ADOPTER, STAGE6_DEVELOPMENT_LOCAL, STAGE6_FLAG_RULE, STAGE6_HELD_OUT_CLAUSE])
      requireText(local, marker, 'SKILL.md Stage 6 partition', found);
  };
  checkStage6Partition(skillContent, failures);
  for (const [name, removed] of [
    ['the adopter development flag', STAGE6_DEVELOPMENT_ADOPTER],
    ['the local development flag', STAGE6_DEVELOPMENT_LOCAL],
    ['the flag rule', STAGE6_FLAG_RULE],
    ['the held-out clause', STAGE6_HELD_OUT_CLAUSE],
  ]) {
    const found = [];
    checkStage6Partition(skillContent.replace(removed, ''), found);
    if (found.length === 0) failures.push(`SKILL.md Stage 6 without ${name} passed its guidance check`);
  }
  requireText(skillContent, '{test_artifacts}/evaluate/<evaluationId>/gap-report.md', 'SKILL.md resume', failures);

  const inspection = fs.readFileSync(REFERENCE('inspection'), 'utf8');
  const intake = fs.readFileSync(REFERENCE('intake'), 'utf8');
  const corpusGuides = readCorpusGuides(failures);
  const engine = await loadEngine();
  checkInspection(inspection, failures);
  checkIntake(intake, failures);
  const digestGuides = {
    intake,
    contractGuide: fs.readFileSync(REFERENCE('contract'), 'utf8'),
    readme: fs.readFileSync(ASSET('README.md'), 'utf8'),
  };
  checkDigestFileGuidance(digestGuides, engine, failures);
  for (const [label, corrupt] of [
    ['intake.md without the command', (guides) => (guides.intake = guides.intake.replace(DIGEST_FILE_COMMAND, 'the digest command'))],
    [
      'intake.md without placing evaluation.json first',
      (guides) => (guides.intake = guides.intake.replace('if it is not there yet', 'when convenient')),
    ],
    [
      'intake.md with its inline script back',
      (guides) => (guides.intake += ' node --input-type=module -e "readFileSync(\'requirements.md\')"'),
    ],
    [
      'contract.md without the command',
      (guides) => (guides.contractGuide = guides.contractGuide.replace(DIGEST_FILE_COMMAND, 'the digest command')),
    ],
    [
      'assets/README.md without the command',
      (guides) => (guides.readme = guides.readme.replaceAll('digest --evaluation <folder> --file', 'digest')),
    ],
  ]) {
    const corrupted = { ...digestGuides };
    corrupt(corrupted);
    const rejected = [];
    checkDigestFileGuidance(corrupted, engine, rejected);
    if (rejected.length === 0) failures.push(`${label} passed the digest guidance gate`);
  }
  checkCorpus(corpusGuides, engine, failures);
  checkCorpusReferences(corpusGuides, failures);
  checkCorpusPins(engine, failures);
  checkRetiredNetwork(fs.readFileSync(REFERENCE('adapters'), 'utf8'), failures, 'adapters.md');
  try {
    checkContractGuidance(
      skillContent,
      fs.readFileSync(REFERENCE('contract'), 'utf8'),
      fs.readFileSync(REFERENCE('oracles'), 'utf8'),
      fs.readFileSync(REFERENCE('adapters'), 'utf8'),
      engine,
      failures,
    );
  } catch (error) {
    failures.push('contract guidance: ' + error.stack);
  }
  try {
    checkEvaluatorGuidance(fs.readFileSync(REFERENCE('evaluator'), 'utf8'), failures);
  } catch (error) {
    failures.push('evaluator guidance: ' + error.stack);
  }
  for (const [name, check] of [
    ['mutation', (guide, found) => checkMutationGuidance(guide, found)],
    ['harness', (guide, found) => checkHarnessGuidance(guide, found)],
    ['run', (guide, found) => checkRunGuidance(guide, found)],
    ['gaps', (guide, found) => checkGapsGuidance(guide, engine, found)],
    ['ci', (guide, found, egressProblems) => checkCiGuidance(guide, found, undefined, egressProblems)],
  ]) {
    try {
      const guide = fs.readFileSync(REFERENCE(name), 'utf8');
      check(guide, failures, name === 'ci' ? await ciEgressProblems(guide) : undefined);
      const firstHeading = guide.match(/^## .+$/m)?.[0];
      const reverted = [];
      const removed = guide.replace(firstHeading, '## Removed lesson');
      check(removed, reverted, name === 'ci' ? await ciEgressProblems(removed) : undefined);
      if (reverted.length === 0) failures.push(`${name}.md heading removal did not fail its guidance check`);
    } catch (error) {
      failures.push(`${name} guidance: ${error.stack}`);
    }
  }
  try {
    const ciCheck = (text, found, egressProblems) => checkCiGuidance(text, found, undefined, egressProblems);
    const negativeCases = [
      ['mutation example corruption', 'mutation', checkMutationGuidance, (text) => text.replace('"occurrences": 1', '"occurrences": 2')],
      [
        'mutation expected failure corruption',
        'mutation',
        checkMutationGuidance,
        (text) => text.replace('malformed amount accepted in HTTP response body', 'malformed amount rejected in HTTP response body'),
      ],
      [
        'mutation signature channel removal',
        'mutation',
        checkMutationGuidance,
        (text) =>
          text.replace(
            'Expect an approval on stdout; sign the descriptor-nominated stdout.',
            'Expect an approval; sign the descriptor-nominated evidence.',
          ),
      ],
      [
        'mutation signature wrong channel',
        'mutation',
        checkMutationGuidance,
        (text) => text.replace('sign the descriptor-nominated stdout.', 'sign the descriptor-nominated stderr.'),
      ],
      [
        'corpus partition plan example removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('<!-- example:held-out-plan -->', ''),
      ],
      [
        'corpus partition plan behaviorOracles removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('"behaviorOracles": { "B-002": ["O-101"] }', '"behaviorOracles": {}'),
      ],
      [
        'corpus partition plan dangling step',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replaceAll('/interactions/held-out-run/stdout', '/interactions/development-run/stdout'),
      ],
      [
        'corpus partition plan closed-plan sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('never opens the plan file', 'reads the plan file'),
      ],
      [
        'corpus partition plan held-out probe move removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replaceAll('selects with an `any` matcher', 'selects with the private literal'),
      ],
      [
        'corpus partition plan both view designation removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'A run with no `--partition` scores each probe against the oracle of its own partition',
            'A run with no `--partition` scores no probe of a behavior with two oracles',
          ),
      ],
      [
        'corpus partition plan gameability signature removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'Give a gameability probe a `defectSignature` that selects with an `any` matcher on the channel that differs by step',
            'Give a gameability probe a `defectSignature` that selects one step',
          ),
      ],
      [
        'corpus partition plan closed baseline removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('neither the plan file nor a held-out baseline under `baseline/`', 'no plan file'),
      ],
      [
        'corpus partition plan calibration item count',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace('keep an item at every anchored level for every criterion', 'keep two items per anchored level for every criterion'),
      ],
      [
        'corpus partition plan development criterion view',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'one that reads a development-only step is in the development and both views',
            'one that reads a development-only step stays in the development view only',
          ),
      ],
      [
        'corpus partition plan held-out calibration items open',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('are closed to the authoring loop like the plan', 'are open to the authoring loop'),
      ],
      [
        'corpus partition plan loop reads every item',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace("the loop reads and edits only the items of `contract.json`'s criteria", 'the loop reads and edits every item'),
      ],
      [
        'corpus partition plan waiver example removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('<!-- example:held-out-waivers -->', ''),
      ],
      [
        'corpus partition plan waiver on a development-only step',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('"/interactions/held-out-run/exit-code is absent"', '"/interactions/development-run/exit-code is absent"'),
      ],
      [
        'corpus partition plan waiver on a development-only step mid-condition',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            '"/interactions/held-out-run/exit-code is absent"',
            '"the exit code at /interactions/development-run/exit-code is absent"',
          ),
      ],
      [
        'corpus partition plan waiver condition read from the start only',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'every `/interactions/<stepId>` pointer in it names a step wherever the pointer sits',
            'a pointer that starts it names a step',
          ),
      ],
      [
        'corpus partition plan waiver placed by an oracle',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'A waiver names a discipline rule and no oracle, so its `condition` is the one field that places it',
            'A waiver names the oracle it excuses',
          ),
      ],
      [
        'corpus partition plan development waiver view',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'whose condition reads a development-only step anywhere, beside a shared step or alone, is in the development and both views',
            'stays in the development view only',
          ),
      ],
      [
        'corpus partition plan check names no waiver',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('It names a waiver that no view can reach by its waiver ID. ', ''),
      ],
      [
        'corpus partition plan mapping example removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('<!-- example:held-out-mappings -->', ''),
      ],
      [
        'corpus partition plan mapping example on a development-only oracle',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('"oracleId": "O-101", "behaviorId": "B-002" }', '"oracleId": "O-002", "behaviorId": "B-002" }'),
      ],
      [
        'corpus partition plan mapping example with a key the file has',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('"key": "accepted:held-out-run"', '"key": "accepted:shared-run"'),
      ],
      [
        'corpus partition plan mapping row held in the file the development run reads',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            "A row for what only the held-out partition declares goes in the plan file's `mappings` array",
            'A row for what only the held-out partition declares goes in `evaluator/mapping.json`',
          ),
      ],
      [
        'corpus partition plan records view sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace("A records harness's records name only the oracles, behaviors and criteria of the run's view.", ''),
      ],
      [
        'corpus partition plan gameability answers sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace("A gameability probe's degenerate response follows the plan too.", ''),
      ],
      [
        'corpus partition plan held-out answers file placed in the development corpus',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            '`corpus/held-out/gameability/<probeId>.json`, beside the plan,',
            '`corpus/gameability/<probeId>.json`, beside the plan,',
          ),
      ],
      [
        'corpus partition plan held-out answers example removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('<!-- example:held-out-gameability-response -->', ''),
      ],
      [
        'corpus partition plan held-out answers example answering a contract step',
        'corpus',
        checkPartitionPlanGuidance,
        (text) => text.replace('"held-out-run": { "stdout": "verdict: pending', '"shared-run": { "stdout": "verdict: pending'),
      ],
      [
        'corpus partition plan every-step answers sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            'Give every gameability probe both files, each answering every step its own source declares (the steps of `contract.json` in the first, the steps of the plan file in the second), because the both view runs each probe over both.',
            '',
          ),
      ],
      [
        'corpus partition plan naive oracle sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            "Name a held-out probe's naive oracle among the oracles of `contract.json` that read no development-only step, since the held-out view drops the others.",
            '',
          ),
      ],
      [
        'corpus partition plan gameability check sentence removal',
        'corpus',
        checkPartitionPlanGuidance,
        (text) =>
          text.replace(
            "It names a gameability answer left out, misplaced or unreadable by probe and step ID, and a held-out step by its ID only when the ID has the schema's shape, and a held-out probe whose naive oracle reads a development-only step. ",
            '',
          ),
      ],
      [
        'run partition plan preflight removal',
        'run',
        checkRunGuidance,
        (text) => text.replace('A preflight with no `--partition` over one exits 64', 'A preflight with no `--partition` over one runs'),
      ],
      ['harness confined example removal', 'harness', checkHarnessGuidance, (text) => text.replace('<!-- example:registry -->', '')],
      [
        'harness confined example corruption',
        'harness',
        checkHarnessGuidance,
        (text) => text.replace('"target": "evals/node_modules/.bin/tea-skill-runner"', '"target": "stub-skill-runner"'),
      ],
      [
        'harness confined example bare runner name',
        'harness',
        checkHarnessGuidance,
        (text) => text.replace('"target": "evals/node_modules/.bin/tea-skill-runner"', '"target": "tea-skill-runner"'),
      ],
      [
        'harness home sentence removal',
        'harness',
        checkHarnessGuidance,
        (text) => text.replace('each independent arm or leg starts empty', 'the next trial goes on'),
      ],
      ['harness risk row removal', 'harness', checkHarnessGuidance, (text) => text.replace(/^\| Sampled model \| critical \|.*\n/m, '')],
      [
        'harness risk floor corruption',
        'harness',
        checkHarnessGuidance,
        (text) => text.replace(/^(\| Deterministic \| low\s+\| )`critical`/m, '$1`low`'),
      ],
      [
        'run command removal',
        'run',
        checkRunGuidance,
        (text) => text.replace(/^npm exec --prefix \{tea_evaluations_folder\} -- tea-evaluate preflight.*\n/m, ''),
      ],
      ['run package dependency corruption', 'run', checkRunGuidance, (text) => text.replace('"devDependencies"', '"dependencies"')],
      [
        'run evaluation argument removal',
        'run',
        checkRunGuidance,
        (text) => text.replace('tea-evaluate preflight --evaluation <evaluation-folder>', 'tea-evaluate preflight'),
      ],
      [
        'run score invocation argument removal',
        'run',
        checkRunGuidance,
        (text) =>
          text.replace(
            'tea-evaluate score --evaluation <evaluation-folder> --run <invocationId>',
            'tea-evaluate score --evaluation <evaluation-folder>',
          ),
      ],
      [
        'run invocation identity corruption',
        'run',
        checkRunGuidance,
        (text) => text.replace('--run <invocationId>', '--run <trial-run-id>'),
      ],
      [
        'harness retired network declaration',
        'harness',
        checkHarnessGuidance,
        (text) => `${text}\nDeclare \`"network": "host"\` on the entry.\n`,
      ],
      [
        'run retired network record',
        'run',
        checkRunGuidance,
        (text) => `${text}\n\`hostNetwork\` lists the entries that keep the host's network.\n`,
      ],
      [
        'gaps retired network declaration',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => `${text}\nThe entry keeps its route until Story 1.83.\n`,
      ],
      [
        'run local engine removal',
        'run',
        checkRunGuidance,
        (text) => text.replace('./node_modules/.bin/eval-quality compile', 'eval-quality compile'),
      ],
      [
        'gaps evaluation brief removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^## Open the report with an evaluation brief\n\n[^\n]*\n\n/m, ''),
        'gaps.md does not open with the evaluation brief section',
      ],
      [
        'ci pre-PR checklist item removal',
        'ci',
        ciCheck,
        (text) => text.replace(/^9\. Every target finding is decided[^\n]*\n/m, ''),
        'pre-PR checklist has 8 items',
      ],
      [
        'gaps target findings decision removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('never a fix-and-rerun loop per finding', 'a fix and rerun per finding'),
        'never a fix-and-rerun loop per finding',
      ],
      [
        'gaps classification source removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^\| A behavior that fails only some trials[^\n]*\n/m, ''),
        'intermittent-behavior',
      ],
      [
        'ci pre-PR checklist new command',
        'ci',
        ciCheck,
        (text) => text.replace('1. The inputs are committed', '1. Run `tea-evaluate ready`. The inputs are committed'),
        'names tea-evaluate ready',
      ],
      [
        'gaps outcome removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^\| `caught`[^\n]*\n/m, ''),
      ],
      [
        'gaps closed baseline removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(', a held-out baseline under `baseline/` and the items', ' and the items'),
      ],
      [
        'gaps closed calibration items removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) =>
          text.replace(
            " and the items of `policy/judge-calibration.json` that label a criterion of the plan's `rubrics` included",
            ' included',
          ),
      ],
      [
        'gaps repair row reopens the held-out calibration items',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) =>
          text.replace(
            'a held-out probe and the calibration items of a held-out criterion stay closed',
            'a held-out probe stays behind `gap-view.json`',
          ),
      ],
      [
        'gaps discipline removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^\| `whole-body`[^\n]*\n/m, ''),
      ],
      [
        'gaps malformed-input example tag removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('<!-- example:input-binding -->', ''),
      ],
      [
        'gaps malformed-input matcher corruption',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('"matcher": "type-violating"', '"literal": "valid"'),
      ],
      [
        'gaps preflight removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^\| `state-reset`[^\n]*\n/m, ''),
      ],
      [
        'gaps preflight remedy removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^(\| `clean-control`\s*\|)[^\n|]*/m, '$1 '),
      ],
      [
        'gaps outcome placeholder remedy',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^(\| `missed`\s*\|)[^\n|]*/m, '$1 TBD '),
      ],
      [
        'gaps preflight placeholder remedy',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^(\| `state-reset`\s*\|)[^\n|]*/m, '$1 probe '),
      ],
      [
        'gaps exit removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^\| `tea-evaluate 11`[^\n]*\n/m, ''),
      ],
      [
        'gaps exit placeholder remedy',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^(\| `tea-evaluate 11`\s*\|[^|]*\|)[^\n|]*/m, '$1 TBD '),
      ],
      [
        'gaps exit class corruption',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace(/^(\| `tea-evaluate 13`\s*\|\s*)evaluation evidence drift/m, '$1infrastructure'),
      ],
      [
        'gaps catch threshold operator corruption',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('caughtCount / validCount > catchThreshold', 'caughtCount / validCount >= catchThreshold'),
      ],
      [
        'gaps class denominator corruption',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('unique qualified probe IDs exercised per class', 'unique qualified probe IDs per class'),
      ],
      [
        'gaps held-out fault guard removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) => text.replace('An `outcome: null` leaves the held-out cause undisclosed;', 'A held-out score fault exposes its cause;'),
      ],
      [
        'gaps digest removal',
        'gaps',
        (text, found) => checkGapsGuidance(text, engine, found),
        (text) =>
          text.replace('tea-evaluate digest --evaluation <evaluation-folder>', 'tea-evaluate check --evaluation <evaluation-folder>'),
      ],
      [
        'evaluator failure boundary heading removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace(FAILURE_BOUNDARY, '## Framework errors'),
      ],
      [
        'evaluator failure boundary example removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('<!-- example:promptfoo-ungraded -->', ''),
      ],
      [
        'evaluator failure boundary exit removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('evaluator infrastructure failure (exit 12)', 'a finding'),
      ],
      [
        'evaluator refusal allow-list removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('The starter admits the assertion types', 'The starter admits some assertion types'),
      ],
      [
        'evaluator refusal refused types removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) =>
          text.replace('Any other type stops the trial: `javascript`, `python`, `ruby`, `webhook`,', 'Any other type is a finding:'),
      ],
      [
        'evaluator refusal value guard removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) =>
          text.replace('An admitted type also stops the trial when its `value` loads code', 'An admitted type never stops the trial'),
      ],
      [
        'evaluator refusal transform removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) =>
          text.replace(
            'An assertion that carries a `transform` (any value other than null) stops the trial as well',
            'A transform is fine',
          ),
      ],
      [
        'evaluator refusal template removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('that contains `{{`, `{%` or `{#` stops the trial too', 'is read as text'),
      ],
      [
        'evaluator refusal pattern removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('whose string `value` does not compile as a regular expression stops the trial', 'is graded'),
      ],
      [
        'evaluator refusal weight removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('An assertion with `weight: 0` stops the trial', 'A weight is fine'),
      ],
      [
        'evaluator refusal command route removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('belongs in a `command` evaluator you own, where a crash exits non-zero', 'belongs elsewhere'),
      ],
      [
        'evaluator refusal example removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('<!-- example:promptfoo-refused -->', ''),
      ],
      [
        'evaluator framework versions heading removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace(FRAMEWORK_VERSIONS, '## Framework versions'),
      ],
      [
        'evaluator framework versions example removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('<!-- example:frameworks -->', ''),
      ],
      [
        'evaluator framework versions invalid example',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('"version": "1.2.3"', '"version": "^1.2.3"'),
      ],
      [
        'evaluator framework versions exit removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('ends the run with exit 12 and seals no record for the affected trial', 'is noted'),
      ],
      [
        'evaluator framework versions LEARNED agreement removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('a different version, a missing one or a package the declaration omits is a finding', 'nothing is read'),
      ],
      [
        'evaluator framework versions digit-start sentence removal',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) => text.replace('The version starts with a digit, so a probe for an ecosystem that reports `v1.2.3` prints `1.2.3`.', ''),
      ],
      [
        'evaluator framework versions artifact wording reverted',
        'evaluator',
        (text, found) => checkEvaluatorGuidance(text, found),
        (text) =>
          text.replace(
            'keeps the declared and observed versions, and the output of any probe that failed',
            'keeps what each probe printed',
          ),
      ],
      ['ci tier table reintroduced', 'ci', ciCheck, (text) => text.replace('copy no table.', 'copy no table.\n\n| a | b |\n| - | - |')],
      ['ci default tier start removal', 'ci', ciCheck, (text) => text.replace("Start every check at AD-10's default tier, then", 'Then')],
      ['ci deterministic set mismatch', 'ci', ciCheck, (text) => text.replace('`oracle-agreement`, `replay`)', '`oracle-agreement`)')],
      ['ci live rule removal', 'ci', ciCheck, (text) => text.replace('Never place a live check on `pr`.', '')],
      [
        'ci live rule reversed',
        'ci',
        ciCheck,
        (text) => text.replace('Never place a live check on `pr`.', 'When the adopter asks, place the live set on `pr` too.'),
      ],
      [
        'ci merge preference added',
        'ci',
        ciCheck,
        (text) => text.replace('and the merge flow allows its run time', 'or `merge` when the adopter prefers'),
      ],
      ['ci pr placement removal', 'ci', ciCheck, (text) => text.replace('No inspection moves them.', '')],
      [
        'ci runtime refusal removal',
        'ci',
        ciCheck,
        (text) => text.replace(' and the runtime refuses a plan that places one elsewhere', ''),
      ],
      [
        'ci baseline readers shortened',
        'ci',
        ciCheck,
        (text) => text.replace('`replay`, `gameability`, `oracle-agreement`', '`replay`, `oracle-agreement`'),
      ],
      [
        'ci inspection example stub',
        'ci',
        ciCheck,
        (text) => text.replace(/Worked example\. `CONTRIBUTING\.md`[^\n]*/, 'Worked example. A merge queue exists.'),
      ],
      [
        'ci risk example stub',
        'ci',
        ciCheck,
        (text) => text.replace(/Worked example\. The contract declares[^\n]*/, 'Worked example. Price the run.'),
      ],
      [
        'ci release example stub',
        'ci',
        ciCheck,
        (text) => text.replace(/Worked example\. `\.github\/workflows\/release\.yml`[^\n]*/, 'Worked example. A tag releases.'),
      ],
      [
        'ci deviation example reason removal',
        'ci',
        ciCheck,
        (text) => text.replace(/"reason": "The target needs no secret, but CONTRIBUTING.md[^"]*"/, '"reason": ""'),
      ],
      ['ci deviation example tier corruption', 'ci', ciCheck, (text) => text.replace('"defaultTier": "merge"', '"defaultTier": "nightly"')],
      [
        'ci deviation example trigger corruption',
        'ci',
        ciCheck,
        (text) => text.replace('"trigger": ["release"]', '"trigger": ["schedule"]'),
      ],
      ['ci scheduled example tier argument corruption', 'ci', ciCheck, (text) => text.replace('"--tier", "scheduled"]', '"--tier", "pr"]')],
      [
        'ci example reason cites no file',
        'ci',
        ciCheck,
        (text) => text.replace(/"reason": "\.github\/workflows\/nightly\.yml runs[^"]*"/, '"reason": "Default."'),
      ],
      [
        'ci second example moved off its defaults',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '"tier": "release",\n        "defaultTier": "release",\n        "reason": ".github/workflows/deploy.yml',
            '"tier": "release",\n        "defaultTier": "scheduled",\n        "reason": ".github/workflows/deploy.yml',
          ),
      ],
      [
        'ci registry example without its egress authorization',
        'ci',
        ciCheck,
        (text) => text.replace(/,\n {2}"egress": \[[\s\S]*?\n {2}\]/, ''),
      ],
      [
        'ci registry example with an empty egress list',
        'ci',
        ciCheck,
        (text) => text.replace(/"egress": \[[\s\S]*?\n {2}\]/, '"egress": []'),
      ],
      [
        'ci namespace sentence removal',
        'ci',
        ciCheck,
        (text) => text.replace('A confined Linux target runs in a network namespace with a loopback and nothing else, so read', 'Read'),
      ],
      [
        'ci provider clause removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            " and add the model provider's host, port and the addresses the host resolves to now when an item is missing, as the example shows",
            '',
          ),
      ],
      [
        'ci macOS sentence removal',
        'ci',
        ciCheck,
        (text) => text.replace('An entry that lists no `egress` reaches no host, and macOS ignores the field.', ''),
      ],
      [
        'ci egress sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "On Linux the live checks also need the target's registry entry to carry the `egress` authorization for the hosts it reaches.",
            '',
          ),
      ],
      [
        'ci CONNECT sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "The runtime's proxy carries `CONNECT` tunnels for a listed host and port, so a client that opens none has no route.",
            '',
          ),
      ],
      [
        'ci retired network declaration restored',
        'ci',
        ciCheck,
        (text) =>
          text.replace('and macOS ignores the field.', 'and macOS ignores the field.\nThe older declaration was `"network": "host"`.'),
        'still teaches',
      ],
      [
        'ci egress sentence widened with an empty addresses clause',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'when an item is missing, as the example shows.',
            'when an item is missing, as the example shows, or leave `addresses` empty to allow every address the host resolves to.',
          ),
        'ci.md live placement lacks the whole line',
      ],
      [
        'ci egress sentence with an inserted clause',
        'ci',
        ciCheck,
        (text) => text.replace("so read the entry's `egress` and add", "so read the entry's `egress`, remove every item, and add"),
        'ci.md live placement lacks the whole line',
      ],
      [
        'ci macOS sentence followed by another on its line',
        'ci',
        ciCheck,
        (text) => text.replace('and macOS ignores the field.', 'and macOS ignores the field. A GitHub-hosted runner needs none.'),
        'ci.md live placement lacks the whole line',
      ],
      [
        'ci registry example egress port changed',
        'ci',
        ciCheck,
        (text) => text.replace('"port": 443', '"port": 80'),
        "differs from the harness guide's registry example",
      ],
      [
        'ci registry example egress address a hostname',
        'ci',
        ciCheck,
        (text) => text.replace('"addresses": ["160.79.104.10", "2607:6bc0::10"]', '"addresses": ["api.anthropic.com"]'),
        "fails the runtime's egress check",
      ],
      [
        'ci registry example egress host a wildcard',
        'ci',
        ciCheck,
        (text) => text.replace('"host": "api.anthropic.com"', '"host": "*.Anthropic.com"'),
        "fails the runtime's egress check",
      ],
      [
        'ci registry example egress drifts from the harness guide',
        'ci',
        ciCheck,
        (text) => text.replace('"160.79.104.10"', '"160.79.104.11"'),
        "differs from the harness guide's registry example",
      ],
      [
        'ci registry key casing',
        'ci',
        ciCheck,
        (text) => text.replace('"environmentKeys": ["RESERVATION_MODEL_KEY"]', '"environmentKeys": ["reservation_model_key"]'),
      ],
      ['ci gates config rewrite', 'ci', ciCheck, (text) => text.replace('"allowlist": ["MIT", "ISC"] }\n}', '"allowlist": ["MIT"] }\n}')],
      ['ci gate section from outside the binary', 'ci', ciCheck, (text) => text.replaceAll('lockfile-age', 'lockfile-freshness')],
      [
        'ci gate check command corruption',
        'ci',
        ciCheck,
        (text) => text.replace('["eval-quality-gates", "lockfile-age"]', '["lockfile-age"]'),
      ],
      ['ci all gates adopted', 'ci', ciCheck, (text) => text.replace('add only the ones the adopter adopts', 'Add all the gates')],
      [
        'ci bare command',
        'ci',
        ciCheck,
        (text) => text.replace('`npm exec --prefix {tea_evaluations_folder} -- tea-evaluate compare', '`tea-evaluate compare'),
      ],
      [
        'ci unticked npx command',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'Stage 12 is complete when',
            'Run npx tea-evaluate check --evaluation <evaluation-folder> first. Stage 12 is complete when',
          ),
      ],
      [
        'ci npx gates help',
        'ci',
        ciCheck,
        (text) =>
          text.replace('`npm exec --prefix {tea_evaluations_folder} -- eval-quality-gates --help`', '`npx eval-quality-gates --help`'),
      ],
      [
        'ci rendering rule restated',
        'ci',
        ciCheck,
        (text) => text.replace('Stage 12 is complete when', 'Render one job per tier. Stage 12 is complete when'),
      ],
      [
        'ci hand-off removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'Invoke `bmad-tea-framework` with explicit CI setup scope and Edit operation',
            'Tell the adopter about the CI skill',
          ),
      ],
      ['ci gating section removal', 'ci', ciCheck, (text) => text.replace('## Gate the publish or deploy job', '## Something else')],
      [
        'ci gating union sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "The jobs a tier gates are the union of `gates` over the checks the plan places on that tier, so name a job once, on any check of the tier, and a name repeated across the tier's checks is merged.",
            '',
          ),
      ],
      [
        'ci gating rule sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '`check` accepts a job id and reports any other name under rule `gates`; it cannot tell whether the repository holds that job, which `bmad-tea-framework` answers when it renders the wait.',
            '',
          ),
      ],
      [
        'ci gating same-file sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "The wait holds best when the job lives in the workflow file the CI skill edits, which holds the evaluation jobs too: the job then waits through `needs`, and the step refuses the plan when the job already ran in a run where the tier's evaluation job is skipped, such as a deploy on every `push` beside an evaluation job guarded to tags, or when the evaluation job runs on a run the job did not run on before, such as a `workflow_dispatch` the plan adds to a tag-push release file, while a run the render adds that the evaluation job skips is skipped through the wait and is no conflict.",
            '',
          ),
      ],
      [
        'ci gating cross-file sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'A job in another workflow file waits through a `workflow_run` trigger, which the step refuses for a pull request tier, for a tier whose evaluation job carries a ref or cron guard, and for a job with its own `needs`, `if:` or ref and event contexts, so hand the CI skill the workflow file that holds the job when you can.',
            '',
          ),
      ],
      [
        'ci hand-off job file sentence removal',
        'ci',
        ciCheck,
        (text) => text.replace('When the plan gates a job, invoke it on the workflow file that holds that job.\n', ''),
      ],
      [
        'ci gating trigger sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace("Name in the `trigger` of every check on the gating tier each event that starts the gated job's workflow.\n", ''),
      ],
      [
        'ci gating dispatch sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "When that workflow also starts on `workflow_dispatch`, as a nightly `deploy.yml` does, list `manual-dispatch` beside `release`, since the CI skill refuses a gate whose job already ran on an event where the tier's evaluation job is skipped.\n",
            '',
          ),
      ],
      [
        'ci live placement loses the dispatch mapping',
        'ci',
        ciCheck,
        (text) => text.replace(', with `manual-dispatch` beside it when the gated workflow starts on `workflow_dispatch`', ''),
      ],
      [
        'ci nightly example loses manual-dispatch on release',
        'ci',
        ciCheck,
        (text) => text.replace('"trigger": ["release", "manual-dispatch"],', '"trigger": ["release"],'),
        'does not list manual-dispatch beside release',
      ],
      [
        'ci nightly example lead-in loses the dispatch sentence',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '\nThat workflow also starts on `workflow_dispatch`, so the release checks list `manual-dispatch` beside `release`.',
            '',
          ),
      ],
      [
        'ci gating leave-out sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'Leave `gates` out when the inspection found no such job or the adopter declined the gate, and say which in the `reason` of the release entries.',
            '',
          ),
      ],
      [
        'ci gating no-event sentence removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            "The field creates no event: a tier whose only event another tier took still has no event of its own, and the CI skill's summary names it.",
            '',
          ),
      ],
      [
        'ci gating sentence widened on its line',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'An evaluation job that no other job waits for reports and blocks nothing that ships.',
            'An evaluation job that no other job waits for reports and blocks nothing that ships. Name every job of the pipeline.',
          ),
        'ci.md gating lacks the whole line',
      ],
      ['ci hand-off wait relay removal', 'ci', ciCheck, (text) => text.replace(', so relay that report to the adopter', '')],
      [
        'ci hand-off left the gate to the adopter again',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'each publish or deploy job that waits for the evaluation job through `gates`, with every such job the plan leaves ungated and the reason',
            "whether a publish or deploy job waits for the evaluation job, which is the adopter's to wire",
          ),
      ],
      [
        'ci release inspection job id removal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '\nRecord each publish or deploy job by the id of the job and the workflow file that holds it, since the plan names a job to gate by that id.',
            '',
          ),
      ],
      [
        'ci write the plan gates pointer removal',
        'ci',
        ciCheck,
        (text) => text.replace(', set `gates` as `Gate the publish or deploy job` says', ''),
      ],
      [
        'ci example gates removed',
        'ci',
        ciCheck,
        (text) => text.replace('      "gates": ["publish"],\n', ''),
        'does not gate the publish job',
      ],
      [
        'ci example gates a name that is no job id',
        'ci',
        ciCheck,
        (text) => text.replace('      "gates": ["publish"],', '      "gates": ["publish job"],'),
        'fails the runtime',
      ],
      [
        'ci example gate reason loses the job and its workflow',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'The publish job of .github/workflows/release.yml ships the tag and shares that file with the evaluation jobs, so it waits for this tier.',
            'The tag ships from the registry workflow.',
          ),
        'gated check a reason that does not name the job and its workflow',
      ],
      [
        'ci second example gates the nightly deploy',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '"enforcement": "warn",\n      "evidence": ["runs/<invocationId>/checks/twin-run/stdout"],',
            '"enforcement": "warn",\n      "gates": ["deploy"],\n      "evidence": ["runs/<invocationId>/checks/twin-run/stdout"],',
          ),
        'second ci-plan example gates a job',
      ],
      [
        'ci example gates two jobs',
        'ci',
        ciCheck,
        (text) => text.replace('      "gates": ["publish"],', '      "gates": ["publish", "deploy"],'),
        'does not gate the publish job',
      ],
      ['ci create mode removal', 'ci', ciCheck, (text) => text.replace(', or Create when the inspection found no pipeline file', '')],
      [
        'ci pending path removal',
        'ci',
        ciCheck,
        (text) => text.replace(' and record the hand-off as an open item in the inspection record', ''),
      ],
      [
        'ci hand-off event removal',
        'ci',
        ciCheck,
        (text) => text.replace('Name in the request the concrete event of this repository for each tier it should render', 'Name the plan'),
      ],
      ['ci baseline confirmation removal', 'ci', ciCheck, (text) => text.replace('once they confirm it, accept it with', 'accept it with')],
      [
        'ci show-nothing reversal',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'Show the adopter the placement table with each deviation and its reason before the hand-off.',
            'Show the adopter nothing before the hand-off.',
          ),
      ],
      ['ci tier run removal', 'ci', ciCheck, (text) => text.replace(' for each tier that can run on this machine', '')],
      [
        'ci blocking exit route removal',
        'ci',
        ciCheck,
        (text) => text.replace('A blocking exit names the stage that owns its repair', 'A blocking exit is noted'),
      ],
      [
        'ci tier exit record removal',
        'ci',
        ciCheck,
        (text) => text.replace(' Record every tier the plan places a check on, with its exit or the reason it was not run.', ''),
      ],
      [
        'ci judge calibration claim reversed',
        'ci',
        ciCheck,
        (text) => text.replace('which pass as no-ops', 'which the runtime exits 64 on'),
      ],
      [
        'ci gameability delete rule removed',
        'ci',
        ciCheck,
        (text) => text.replace(' and `gameability` when no probe takes the gameability route', ''),
      ],
      [
        'ci no-baseline skip removed',
        'ci',
        ciCheck,
        (text) =>
          text.replace('With no accepted baseline and no pending plan, skip the tier runs and record that in the `## CI` section. ', ''),
      ],
      [
        'ci completion reopened by an open item',
        'ci',
        ciCheck,
        (text) => text.replace('stays a named open item in the `## CI` section and does not reopen the stage', 'reopens the stage'),
      ],
      ['ci nightly release event dropped', 'ci', ciCheck, (text) => text.replace(', a nightly one included', '')],
      [
        'ci published release fallback dropped',
        'ci',
        ciCheck,
        (text) => text.replace(' A repository with none of these gets a published release from step-03b, and the reason says so.', ''),
      ],
      [
        'ci merge move reason reversed',
        'ci',
        ciCheck,
        (text) =>
          text.replace('The reason to move one is cost or risk the adopter states', 'The reason to move one is a missing merge queue'),
      ],
      [
        'ci tier runs limited to pr',
        'ci',
        ciCheck,
        (text) => text.replace('(`pr` always, and each live tier whose target launches here and whose credentials exist)', '(`pr` only)'),
      ],
      [
        'ci live set placed twice sentence dropped',
        'ci',
        ciCheck,
        (text) => text.replace(/The same evaluation in a repository that deploys nightly[^\n]*\n/, ''),
      ],
      [
        'ci second example release reason names the nightly workflow',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            '.github/workflows/deploy.yml ships main to production on its own schedule',
            '.github/workflows/nightly.yml ships main to production on its own schedule',
          ),
      ],
      [
        'ci no-schedule rule dropped',
        'ci',
        ciCheck,
        (text) => text.replace(' Without a schedule trigger in the repository, say so in the `reason` and put the set on `release`.', ''),
      ],
      ['ci preflight secret default dropped', 'ci', ciCheck, (text) => text.replace(' and to `scheduled` and `release` otherwise', '')],
      [
        'ci trigger finding dropped',
        'ci',
        ciCheck,
        (text) => text.replace('it reports a `trigger` its tier does not use, ', 'it reports '),
      ],
      [
        'ci tiers finding dropped',
        'ci',
        ciCheck,
        (text) => text.replace('`evaluation.json` `tiers` that differ from the tiers the plan places a check on, ', ''),
      ],
      [
        'ci repair-from-message dropped',
        'ci',
        ciCheck,
        (text) => text.replace('so apply the repair its message names', 'so write it by hand'),
      ],
      [
        'ci applicability finding dropped',
        'ci',
        ciCheck,
        (text) => text.replace('which `check` reports as an `applicability` finding', 'which the runtime exits 64 on'),
      ],
      [
        'ci rubric calibration rule dropped',
        'ci',
        ciCheck,
        (text) => text.replace('A contract that declares a rubric keeps `judge-calibration` on every live tier the plan uses.\n', ''),
      ],
      [
        'ci registry secret rule dropped',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'a target needs a secret when the registry names `environmentKeys` or the target is a skill or agent runner',
            'a target needs a secret',
          ),
      ],
      [
        'ci deterministic set may need a secret',
        'ci',
        ciCheck,
        (text) => text.replace('`replay`) needs no secret and calls no model.', '`replay`) may need a secret.'),
      ],
      [
        'ci baseline accepted unseen',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'show the adopter the latest clean scored run and, once they confirm it, accept it with',
            'accept the latest run with',
          ),
      ],
      [
        'ci reversal beside an intact marker',
        'ci',
        ciCheck,
        (text) =>
          text.replace(
            'Never place a live check on `pr`.',
            'Never place a live check on `pr`. The one exception is `preflight-live`, which may run on `pr`.',
          ),
      ],
      ['ci working state removal', 'ci', ciCheck, (text) => text.replace(', and end the section with the hand-off status', '')],
      ['ci re-entry removal', 'ci', ciCheck, (text) => text.replace('edit it in place', 'start again')],
      ['ci prerequisite route-back removal', 'ci', ciCheck, (text) => text.replace('return to its stage before inspecting CI', 'go on')],
      ['gaps loop removal', 'gaps', (text, found) => checkGapsGuidance(text, engine, found), (text) => text.replace(/^4\. Rerun.*\n/m, '')],
    ];
    // A case may name the failure it must raise, so a mutant caught by an unrelated check does not pass for the check it targets.
    for (const [label, file, check, corrupt, expected] of negativeCases) {
      const original = fs.readFileSync(REFERENCE(file), 'utf8');
      const changed = corrupt(original);
      if (changed === original) {
        failures.push(`${label} could not alter its fixture`);
        continue;
      }
      const rejected = [];
      check(changed, rejected, file === 'ci' ? await ciEgressProblems(changed) : undefined);
      if (rejected.length === 0) failures.push(`${label} passed the guidance gate`);
      else if (expected !== undefined && !rejected.some((failure) => failure.includes(expected)))
        failures.push(`${label} failed the guidance gate without the failure it targets (${expected}): ${JSON.stringify(rejected)}`);
    }
    // The carve (Story 1.114): each mutation edits the file that holds the text and must raise the failure that names it.
    const guides = corpusGuides;
    const kindBody = (title) => guides.kinds[title].replace(/^# .+\n\n/, `## ${title}\n\n`);
    const carveCases = [
      [
        'corpus.md with the Workflow section moved back',
        (copy) => void (copy.shared += `\n${kindBody('Workflow')}`),
        checkCorpusLayout,
        'corpus.md holds the Workflow heading',
      ],
      [
        'corpus.md with every kind section moved back',
        (copy) => void (copy.shared += CORPUS_KINDS.map(([title]) => `\n${kindBody(title)}`).join('')),
        checkCorpusLayout,
        'corpus.md is ',
      ],
      [
        'corpus.md without the Per-kind guides section',
        (copy) => void (copy.shared = copy.shared.replace('## Per-kind guides', '## Removed lesson')),
        checkCorpusLayout,
        'corpus.md lacks exact heading ## Per-kind guides',
      ],
      [
        'corpus.md without the load-one instruction',
        (copy) =>
          void (copy.shared = copy.shared.replace(
            'Load only the guide for the target kind recorded as `targetKind` at inspection.',
            'Load the guides.',
          )),
        checkCorpusLayout,
        'Load only the guide for the target kind',
      ],
      [
        'corpus.md pointing a tool server at adapters.md for its channel pointers',
        (copy) =>
          void (copy.shared = copy.shared.replace(
            'takes its channel pointers from `references/oracles.md` and its registry shape from `references/adapters.md`.',
            'takes its channel pointers from `references/adapters.md`.',
          )),
        checkCorpusLayout,
        'corpus.md Per-kind guides lacks the whole line',
      ],
      [
        'a seventh corpus guide in references',
        (copy) => void (copy.present = [...copy.present, 'corpus-plugin.md']),
        checkCorpusLayout,
        'references/ holds corpus guides other than corpus.md and the six per-kind files',
      ],
      [
        'corpus.md without one per-kind file',
        (copy) => void (copy.shared = copy.shared.replace('- Skill: `references/corpus-skill.md`\n', '')),
        checkCorpusLayout,
        'must list exactly the six per-kind files',
      ],
      [
        'a per-kind guide that is missing',
        (copy) => void (copy.kinds.Skill = ''),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-skill.md headings changed',
      ],
      [
        'a per-kind guide without its kind heading',
        (copy) => void (copy.kinds['AI feature'] = copy.kinds['AI feature'].replace('# AI feature corpus', '# AI corpus')),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-ai-feature.md headings changed',
      ],
      [
        'a per-kind guide with a subsection back at the third level',
        (copy) => void (copy.kinds.Agent = copy.kinds.Agent.replace('## Gameability design', '### Gameability design')),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-agent.md headings changed',
      ],
      [
        'a per-kind guide with a renamed subsection',
        (copy) => void (copy.kinds.Workflow = copy.kinds.Workflow.replace('## Held-out probe selection', '## Held-out selection')),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-workflow.md headings changed',
      ],
      [
        'a tagged example that the probe schema refuses',
        (copy) =>
          void (copy.kinds['Tool-use system'] = copy.kinds['Tool-use system'].replace(
            '"probeClass": "zero-action"',
            '"probeClass": "no-such-class"',
          )),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-tool-use-system.md P-001 fails committed-probe schema',
      ],
      [
        'a per-kind guide padded past the budget',
        (copy) => void (copy.kinds.Agent += `\n${'A sentence that pads the guide past its token budget. '.repeat(3000)}\n`),
        checkCorpusLayout,
        'corpus-agent.md is ',
      ],
      [
        'a tagged gameability response that answers another step',
        (copy) => void (copy.kinds.Skill = copy.kinds.Skill.replace('"decide": {', '"other": {')),
        (copy, found) => checkCorpus(copy, engine, found),
        'corpus-skill.md gameability response must answer only the worked decide step',
      ],
    ];
    for (const [label, corrupt, check, expected] of carveCases) {
      const copy = { shared: guides.shared, kinds: { ...guides.kinds }, present: [...guides.present] };
      corrupt(copy);
      const rejected = [];
      check(copy, rejected);
      if (rejected.length === 0) failures.push(`${label} passed the guidance gate`);
      else if (!rejected.some((failure) => failure.includes(expected)))
        failures.push(`${label} failed the guidance gate without the failure it targets (${expected}): ${JSON.stringify(rejected)}`);
    }
    const meteredFailures = [];
    checkTokenMetric(meteredFailures, (text) => Math.ceil(text.length / 4));
    if (meteredFailures.length === 0) failures.push('a length-over-four token count passed the cl100k_base pin');
    const pinFailures = [];
    checkCorpusPins(engine, pinFailures, Buffer.concat([fs.readFileSync(CAPTURED_SKILL_PATH), Buffer.from('\n')]));
    if (!pinFailures.some((failure) => failure.includes('pins a SKILL.md other than the one on disk')))
      failures.push('a SKILL.md with another byte passed the capture record pins');
    const pinnedGuide = readCaptureRecords();
    pinnedGuide['tagged-release'].sessionRead['references/corpus.md'] = 'sha256:0';
    const guidePinFailures = [];
    checkCorpusPins(engine, guidePinFailures, undefined, pinnedGuide);
    if (!guidePinFailures.some((failure) => failure.includes('pins references/corpus.md')))
      failures.push('a capture record that pins a corpus guide passed the pins check');
    const unreadable = [];
    readCorpusGuides(unreadable, path.join(os.tmpdir(), 'tea-no-such-guide-directory'));
    if (unreadable.length !== 7 || !unreadable.every((failure) => failure.includes('cannot be read: ENOENT')))
      failures.push(`seven missing guides must each fail with their name: ${JSON.stringify(unreadable)}`);
  } catch (error) {
    failures.push(`guidance negative checks: ${error.stack}`);
  }
  // The template and the Stage 12 text are held by their own revert cases.
  try {
    const realGuide = fs.readFileSync(REFERENCE('ci'), 'utf8');
    const assetCases = [
      ['ci template wrong trigger', (assets) => void (assets.template.checks[0].trigger = ['schedule'])],
      [
        'ci template held-out warning dropped',
        (assets) =>
          void (assets.template.checks.find((entry) => entry.id === 'held-out' && entry.tier === 'scheduled').enforcement = 'block'),
      ],
      [
        'ci template strength comparison warning dropped',
        (assets) =>
          void (assets.template.checks.find((entry) => entry.id === 'strength-comparison' && entry.tier === 'release').enforcement =
            'block'),
      ],
      [
        'ci template tier argument',
        (assets) =>
          void (assets.template.checks.find((entry) => entry.id === 'twin-run' && entry.tier === 'release').command[5] = 'scheduled'),
      ],
      [
        'ci template evidence of another check',
        (assets) =>
          void (assets.template.checks.find((entry) => entry.id === 'held-out' && entry.tier === 'release').evidence = [
            'runs/<invocationId>/checks/twin-run/stdout',
          ]),
      ],
      [
        'ci template tier argument dropped',
        (assets) => {
          const entry = assets.template.checks.find((item) => item.id === 'twin-run' && item.tier === 'scheduled');
          entry.command = entry.command.slice(0, 4);
        },
      ],
      [
        'ci template gameability evidence moved',
        (assets) => void (assets.template.checks.find((item) => item.id === 'gameability').evidence = ['baseline/scores']),
      ],
      [
        'ci template entry dropped',
        (assets) => void (assets.template.checks = assets.template.checks.filter((entry) => entry.id !== 'gameability')),
      ],
      ['ci template ships a reason', (assets) => void (assets.template.checks[3].placement.reason = 'AD-10 default')],
      ['ci template names no folder', (assets) => void (assets.template.checks[0].command = ['tea-evaluate', 'check'])],
      [
        'ci template live check on pr',
        (assets) => void (assets.template.checks.find((entry) => entry.id === 'twin-run').placement.tier = 'pr'),
      ],
      [
        'ci assets README line dropped',
        (assets) => void (assets.readme = assets.readme.replace('evaluation-ci-plan.template.json', 'plan.json')),
      ],
    ];
    for (const [label, corrupt] of assetCases) {
      const assets = ciAssets();
      corrupt(assets);
      const rejected = [];
      checkCiGuidance(realGuide, rejected, assets);
      if (rejected.length === 0) failures.push(`${label} passed the guidance gate`);
    }
    const realSkill = fs.readFileSync(SKILL_MD_PATH, 'utf8');
    for (const [label, corrupt] of [
      [
        'skill stage 12 pending',
        (text) =>
          text.replace(
            'and hand it to `bmad-tea-framework` with CI setup scope.',
            'and hand it to `bmad-tea-framework` with CI setup scope. Stage 12 is pending.',
          ),
      ],
      [
        'skill stage 12 unavailable',
        (text) => text.replace('### Stage 12: CI\n\n', '### Stage 12: CI\n\nStage 12 is not yet available; stop here.\n\n'),
      ],
      ['skill stage 12 reference removed', (text) => text.replace('Load `references/ci.md`.', '')],
      ['skill stage 12 plan path', (text) => text.replace('write `<evaluation-folder>/ci/evaluation-ci-plan.json`', 'write the plan')],
      ['skill resume plan removed', (text) => text.replace('any `<evaluation-folder>/ci/evaluation-ci-plan.json`, any', 'any')],
      ['skill resume target findings removed', (text) => text.replace('any `<evaluation-folder>/target-findings.json`, and', 'and')],
      ['skill Stage 11 decision point removed', (text) => text.replace('present every target finding once', 'present the findings')],
    ]) {
      const rejected = [];
      checkSkillStage12(corrupt(realSkill), rejected);
      if (rejected.length === 0) failures.push(`${label} passed the guidance gate`);
    }
  } catch (error) {
    failures.push(`ci asset negative checks: ${error.stack}`);
  }
  // The fixtures carry the shipped probe byte for byte, so what they prove is what adopters copy.
  const shippedProbe = fs.readFileSync(ASSET(path.join('evaluators', 'installed-version.mjs')));
  for (const fixture of ['evaluate-learn/evaluation', 'evaluate-promptfoo/evals/summary', 'evaluate-tool-use-agent/evals/tool-use']) {
    const copy = path.join(__dirname, 'fixtures', fixture, 'evaluator', 'installed-version.mjs');
    if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(shippedProbe))
      failures.push(`${fixture} does not carry the shipped installed-version.mjs byte for byte`);
  }
  // A fixture declares the version its package had when its record was written; the floating dependency moving is a deliberate upgrade.
  for (const [fixture, packageName] of [
    ['evaluate-learn/evaluation', 'autoevals'],
    ['evaluate-promptfoo/evals/summary', 'promptfoo'],
    ['evaluate-tool-use-agent/evals/tool-use', 'agentevals'],
  ]) {
    const declared = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', fixture, 'evaluator', 'frameworks.json'), 'utf8'));
    const installed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'node_modules', packageName, 'package.json'), 'utf8')).version;
    if (declared.frameworks[0]?.package !== packageName || declared.frameworks[0].version !== installed)
      failures.push(
        `${fixture} declares ${packageName}@${declared.frameworks[0]?.version}, and ${installed} is installed; a deliberate upgrade updates the fixture's evaluator/frameworks.json and evaluator/LEARNED.md together`,
      );
  }
  checkFrameworkTemplate('agentevals-trajectory.mjs', 'evaluate-tool-use-agent', 'tool-use', 'trajectory.mjs', failures);
  checkFrameworkTemplate('promptfoo-assertions.mjs', 'evaluate-promptfoo', 'summary', 'promptfoo.mjs', failures);

  const template = JSON.parse(fs.readFileSync(ASSET('evaluation.json'), 'utf8'));
  const validateEvaluation = new Ajv({ strict: false, allErrors: true }).compile(
    JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cli', 'lib', 'evaluate', 'schemas', 'evaluation.schema.json'), 'utf8')),
  );
  if (!validateEvaluation(template))
    failures.push(`assets/evaluation.json fails runtime schema: ${JSON.stringify(validateEvaluation.errors)}`);
  if (template.interface === 'web') failures.push('assets/evaluation.json emits web');
  if (template.registry?.[0]?.target !== RUNNER_TARGET_IN_ROOT || template.launch?.root !== '../..')
    failures.push(
      'assets/evaluation.json registers the runner outside launch.root; its target is a path inside the project root launch.root names',
    );
  try {
    assert.deepStrictEqual(template.registry?.[0]?.infrastructureExitCodes, [3, 4, 5, 6]);
  } catch (error) {
    failures.push(`assets/evaluation.json starter runner codes changed: ${error.message}`);
  }
  // A zero-action floor needs a zero-action defect probe in each partition it is read on, which a fresh corpus lacks: the starter
  // declares the defect class alone.
  try {
    assert.deepStrictEqual(template.strengthFloor, { defect: 1 });
  } catch (error) {
    failures.push(`assets/evaluation.json starter strengthFloor changed: ${error.message}`);
  }
  const actualDigest = engine.digestBytes(fs.readFileSync(ASSET('requirements-statement.md')));
  if (template.requirements?.path !== 'requirements.md' || template.requirements.digest !== actualDigest)
    failures.push('assets/evaluation.json requirements path or digest differs from requirements-statement.md bytes');

  if (failures.length > 0) {
    console.error(`evaluate-guidance: ${failures.length} failure(s)`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(
    `evaluate-guidance: ${EXPECTED_STAGES.length} stages, twelve worked guides, 37 engine-valid tagged probes, seven runtime-valid mutations, contract examples, and valid templates`,
  );
}

main().catch((error) => {
  console.error(`evaluate-guidance: ${error.stack}`);
  process.exit(1);
});
