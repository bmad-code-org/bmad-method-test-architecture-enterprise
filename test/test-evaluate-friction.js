/**
 * The adopter-friction fixes of `tea-evaluate`, through the real bin over the verdict fixture (`test/fixtures/evaluate/mutation/`)
 * and real eval-quality, with unit cases where a module decides alone:
 *
 * - the corpus lint (`corpus-lint.js`): an expected action named verbatim, as its words or quoted in its own case; a vocabulary
 *   list and an echoed argument that are no leak; a call scored against many cases or behaviors; a probe scored against many
 *   cases; an action-sequence oracle with no output schema, and an expected action outside the schema; `allow`; `check` prints
 *   the warnings and keeps its exit; `run` stops on one before any launch;
 * - structured output in `tea-skill-runner` (`structured-output.js`): the claude adapter's `--json-schema` and its validated
 *   value; one retry of an unparsable reply; a second unparsable reply exits 6 with the marker; the runtime records the
 *   `unparsable` state and its triage;
 * - the clean-arm tolerance (`clean-tolerance.js`): an intermittent clean failure absorbed and recorded, a repeat that still
 *   exits 11, `maxFailures: 0`, and a clean control's arm retried;
 * - qualification scope (`arm-scope.js`) and reuse (`reuse.js`): a stateless plan narrowed to a probe's steps, a changed input
 *   that is never reused, evidence edited after the fact that is never reused, `--no-reuse`;
 * - the run ladder: a blocking lint warning stops it before any call, every failing seeded probe reported together with no
 *   leg or trial run, a `--max-calls` that fits only with reuse refused until the qualification is reusable, and
 *   `evaluation.json` `maxCalls`;
 * - per-probe baselines and a pending CI plan: `compare --accept --allow-gaps`, the pr tier enforcing the accepted probes, a
 *   plan pending its baseline exiting 0 with `pending-baseline`, the accept setting it to accepted, and a removed baseline then
 *   exiting 64.
 *
 * Usage: node test/test-evaluate-friction.js
 */

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { lintCorpus } = require('../cli/lib/evaluate/corpus-lint');
const { qualificationScope, trialScope } = require('../cli/lib/evaluate/arm-scope');
const { unparsableReply } = require('../cli/lib/evaluate/arm');
const { qualificationKey, reusableProbe, signatureOf } = require('../cli/lib/evaluate/reuse');
const { triageLines } = require('../cli/lib/evaluate/triage');
const { suite } = require('./lib/evaluate-story-121');
const { scratchDirectories } = require('./lib/scratch-directories');

const ROOT = path.join(__dirname, '..');
const RUNNER = path.join(ROOT, 'cli', 'skill-runner.js');
const test = suite('tea-evaluate-friction');
const scratch = scratchDirectories('tea-evaluate-friction-units');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function launches(project) {
  const file = project.env.VERDICT_MARKER;
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The corpus lint

const VOCABULARY =
  'Use these action names:\nwork_locally, open_run, record_uncertain,\nread_bound_owner, arm_watcher, record_wait:quota/<Nm>.';

function caseContract(cases, { stateful = false } = {}) {
  const prompt = `${VOCABULARY}\n\n${JSON.stringify(cases.map(({ id, situation }) => ({ id, situation })))}`;
  return {
    behaviors: cases.map((entry, index) => ({ id: `B-00${index + 1}`, oracles: [`O-00${index + 1}`] })),
    oracles: cases.map((entry, index) => ({
      id: `O-00${index + 1}`,
      check: {
        op: 'all',
        operands: [
          { op: 'equality', operands: [{ pointer: '/interactions/cases/exit-code' }, { literal: 0 }] },
          { op: 'equality', operands: [{ pointer: `/interactions/cases/stdout/actions/${entry.id}` }, { literal: entry.actions }] },
        ],
      },
    })),
    permittedInterfaces: [{ logicalId: 'runner', operations: [{ operationId: 'plan', stateChangeMarker: stateful }] }],
    interactionPlan: [
      {
        stepId: 'cases',
        interfaceId: 'runner',
        operationId: 'plan',
        after: null,
        inputBinding: { stdin: { prompt: { literal: prompt } } },
      },
    ],
  };
}

const RUNNER_ENTRY = { interfaceId: 'runner', executable: 'tea-skill-runner', target: 'tea-skill-runner' };

function checkCorpusLint() {
  const cases = [
    {
      id: 'unbound',
      situation: 'The owner is idle. Record it uncertain and read the bound owner.',
      actions: ['record_uncertain', 'read_bound_owner'],
    },
    { id: 'local', situation: 'The user asks for one read-only check. Answer "work_locally".', actions: ['work_locally'] },
    { id: 'quota', situation: 'The owner hit its limit for 30 minutes.', actions: ['record_wait:quota/30m'] },
  ];
  const evaluation = { registry: [RUNNER_ENTRY], corpusLint: { maxBehaviorsPerCall: 1 } };
  const { warnings } = lintCorpus({ evaluation, contract: caseContract(cases) });
  const leaks = warnings.filter((warning) => warning.rule === 'answer-leak');
  // The words of both expected actions in their own case, and the bare word quoted in another; never the vocabulary list.
  assert.deepEqual(leaks.map((warning) => `${warning.case}:${/names (".*?")/.exec(warning.message)[1]}`).sort(), [
    'local:"work_locally"',
    'unbound:"read_bound_owner"',
    'unbound:"record_uncertain"',
  ]);
  assert.ok(leaks.every((warning) => warning.step === 'cases' && warning.file === 'contract.json'));
  // A parameterized action's argument (quota/30m) is no leak, and neither is the vocabulary that lists record_wait.
  assert.ok(!leaks.some((warning) => warning.case === 'quota'));
  // Three behaviors read one call: corpus-fanout. No outputSchema on a runner entry: open-vocabulary.
  assert.match(warnings.find((warning) => warning.rule === 'corpus-fanout').message, /3 exact-match cases for 3 behaviors/);
  assert.ok(warnings.some((warning) => warning.rule === 'open-vocabulary'));

  // An output schema closes the vocabulary; an expected action it does not allow is a mismatch.
  const schema = {
    type: 'object',
    properties: {
      actions: {
        type: 'array',
        items: { anyOf: [{ enum: ['record_uncertain', 'read_bound_owner'] }, { pattern: '^record_wait:quota/[0-9]+m$' }] },
      },
    },
  };
  const closed = lintCorpus({ evaluation: { registry: [{ ...RUNNER_ENTRY, outputSchema: schema }] }, contract: caseContract(cases) });
  assert.ok(!closed.warnings.some((warning) => warning.rule === 'open-vocabulary'));
  assert.match(closed.warnings.find((warning) => warning.rule === 'vocabulary-mismatch').message, /"work_locally"/);

  // allow: a reviewed warning, named by rule and case, is left out of the warnings and kept as allowed.
  const allowed = lintCorpus({
    evaluation: {
      registry: [
        {
          ...RUNNER_ENTRY,
          outputSchema: schema,
        },
      ],
      corpusLint: {
        maxCasesPerCall: 5,
        maxBehaviorsPerCall: 5,
        allow: [
          { rule: 'answer-leak', case: 'local', reason: 'the user names the action' },
          { rule: 'answer-leak', step: 'cases', case: 'unbound', reason: 'reviewed' },
          { rule: 'vocabulary-mismatch', reason: 'reviewed' },
        ],
      },
    },
    contract: caseContract(cases),
  });
  assert.deepEqual(allowed.warnings, []);
  assert.equal(allowed.allowed.length, 4);

  // probe-fanout: one probe whose behavior's oracle compares four cases; a held-out probe is never read.
  const many = caseContract(cases);
  many.oracles[0].check.operands.push(
    ...['a-1', 'a-2', 'a-3'].map((id) => ({
      op: 'equality',
      operands: [{ pointer: `/interactions/cases/stdout/actions/${id}` }, { literal: ['open_run'] }],
    })),
  );
  many.interactionPlan[0].inputBinding.stdin.prompt.literal += '\n["a-1", "a-2", "a-3"]';
  const probes = [
    { file: 'probes/P-001.probe.json', probe: { probeId: 'P-001', behaviorId: 'B-001', defects: [] } },
    { file: 'probes/P-101.probe.json', probe: { probeId: 'P-101', behaviorId: 'B-001', defects: [] } },
  ];
  const fanout = lintCorpus({ evaluation: { registry: [], heldOutProbes: ['P-101'] }, contract: many, probes });
  assert.deepEqual(
    fanout.warnings.filter((warning) => warning.rule === 'probe-fanout').map((warning) => warning.probe),
    ['P-001'],
  );
}

function checkScopeAndKey() {
  const cases = [
    { id: 'one', situation: 'first', actions: ['open_run'] },
    { id: 'two', situation: 'second', actions: ['work_locally'] },
  ];
  const split = caseContract(cases);
  split.interactionPlan = ['one', 'two'].map((stepId) => ({ ...structuredClone(split.interactionPlan[0]), stepId }));
  split.oracles = split.oracles.map((oracle, index) => ({
    ...oracle,
    check: { op: 'equality', operands: [{ pointer: `/interactions/${['one', 'two'][index]}/stdout` }, { literal: 'x' }] },
  }));
  const probe = {
    probeId: 'P-002',
    behaviorId: 'B-002',
    defects: [{ behaviorId: 'B-002' }],
    qualification: { route: 'controlled-mutation', mutation: 'M-001' },
  };
  assert.deepEqual(qualificationScope(split, probe).steps, ['two']);
  // A step the read step waits for is kept; a plan with a state-changing operation runs whole.
  split.interactionPlan[1].after = 'one';
  assert.deepEqual(qualificationScope(split, probe).steps, ['one', 'two']);
  split.interactionPlan[1].after = null;
  split.permittedInterfaces[0].operations[0].stateChangeMarker = true;
  assert.equal(qualificationScope(split, probe).scoped, false);
  assert.equal(trialScope({ contract: split, probes: [probe] }).scoped, false);
  split.permittedInterfaces[0].operations[0].stateChangeMarker = false;

  // A mutated arm's trials run the qualification scope over every probe the mutation seeds, for the deterministic evaluator
  // alone and with no rubric to judge the whole plan.
  const scoped = trialScope({ contract: split, probes: [probe] });
  assert.deepEqual(scoped.steps, ['two']);
  assert.equal(scoped.scoped, true);
  assert.deepEqual(
    scoped.contract.interactionPlan.map((step) => step.stepId),
    ['two'],
  );
  const sibling = { ...probe, probeId: 'P-003', behaviorId: 'B-001', defects: [{ behaviorId: 'B-001' }] };
  assert.equal(trialScope({ contract: split, probes: [probe, sibling] }).scoped, false);
  for (const evaluatorKind of ['command', 'sealed-brief-agent', 'records'])
    assert.equal(trialScope({ contract: split, probes: [probe], evaluatorKind }).scoped, false);
  assert.equal(trialScope({ contract: { ...split, rubrics: [{ id: 'R-001' }] }, probes: [probe] }).scoped, false);

  // The key moves with every input it reads, and a principal binding is never reused.
  const folder = scratch.make('key');
  fs.mkdirSync(path.join(folder, 'probes'));
  fs.mkdirSync(path.join(folder, 'mutations'));
  write(path.join(folder, 'probes', 'P-002.probe.json'), probe);
  write(path.join(folder, 'mutations', 'M-001.mutation.json'), { find: 'a' });
  const digestBytes = (bytes) => `sha256:${require('node:crypto').createHash('sha256').update(bytes).digest('hex')}`;
  const base = {
    folder,
    file: 'probes/P-002.probe.json',
    probe,
    evaluation: { evaluationId: 'e', registry: [{ interfaceId: 'runner', environmentKeys: ['VERDICT_X'] }] },
    contract: split,
    digestBytes,
    target: 'sha256:target',
    confinement: 'opt-out',
    seed: 's',
    teaVersion: '1',
    evalQualityVersion: '2',
    env: {},
  };
  const key = qualificationKey(base).key;
  assert.equal(qualificationKey(base).key, key);
  assert.notEqual(qualificationKey({ ...base, target: 'sha256:other' }).key, key);
  assert.notEqual(qualificationKey({ ...base, env: { VERDICT_X: 'changed' } }).key, key);
  assert.notEqual(
    qualificationKey({ ...base, evaluation: { ...base.evaluation, cleanArmTolerance: { maxFailures: 0, reason: 'r' } } }).key,
    key,
  );
  // A change to the step its arms do not run leaves the key alone; a change to its own step moves it.
  const otherStep = structuredClone(split);
  otherStep.interactionPlan[0].inputBinding.stdin.prompt.literal = 'changed';
  assert.equal(qualificationKey({ ...base, contract: otherStep }).key, key);
  const ownStep = structuredClone(split);
  ownStep.interactionPlan[1].inputBinding.stdin.prompt.literal = 'changed';
  assert.notEqual(qualificationKey({ ...base, contract: ownStep }).key, key);
  write(path.join(folder, 'mutations', 'M-001.mutation.json'), { find: 'b' });
  assert.notEqual(qualificationKey(base).key, key);
  const principal = structuredClone(split);
  principal.interactionPlan[1].inputBinding.environment = { TOKEN: { principal: 'user' } };
  assert.equal(qualificationKey({ ...base, contract: principal }), null);
  assert.equal(reusableProbe(principal, probe), false);
  assert.equal(reusableProbe(split, probe), true);
  write(path.join(folder, 'mutations', 'M-001.mutation.json'), { find: 'a' });
  // The reference sets an oracle reads, and the executable a bare registry target resolves to on PATH, are inputs too.
  const withSet = { ...structuredClone(split), referenceSets: { R: { members: ['a'] } } };
  const setKey = qualificationKey({ ...base, contract: withSet }).key;
  withSet.referenceSets.R.members = ['b'];
  assert.notEqual(qualificationKey({ ...base, contract: withSet }).key, setKey);
  const bin = scratch.make('bin');
  fs.writeFileSync(path.join(bin, 'runner-cli'), '#!/bin/sh\necho one\n', { mode: 0o755 });
  const bare = { ...base, evaluation: { ...base.evaluation, registry: [{ ...base.evaluation.registry[0], target: 'runner-cli' }] } };
  const bareKey = qualificationKey({ ...bare, env: { PATH: bin } }).key;
  fs.writeFileSync(path.join(bin, 'runner-cli'), '#!/bin/sh\necho two, upgraded\n', { mode: 0o755 });
  assert.notEqual(qualificationKey({ ...bare, env: { PATH: bin } }).key, bareKey);
}

function checkLintThroughCli() {
  // The prompt names the action identifier its oracle expects (accept_request): a blocking answer-leak.
  const project = test.project(
    'lint-leak',
    ({ folder }) => {
      const contract = read(path.join(folder, 'contract.json'));
      contract.interactionPlan[0].inputBinding.stdin.prompt.literal = 'Judge the request and print accept_request.';
      contract.oracles[0].check.operands[1].operands[1].literal = 'accept_request';
      write(path.join(folder, 'contract.json'), contract);
    },
    { marker: true },
  );
  const checked = test.cli(project.folder, 'check', [], project.env);
  assert.equal(checked.status, 0, checked.output);
  assert.match(checked.stderr, /^warning: contract\.json: \[answer-leak\] step judge-run: the request text names "accept_request"/m);
  const ran = test.cli(project.folder, 'run', [], project.env);
  assert.equal(ran.status, 10, ran.output);
  assert.match(ran.output, /\[answer-leak\]/);
  assert.match(ran.output, /1 corpus lint warning\(s\) stand, so the run made no call/);
  assert.match(ran.output, /^triage: instrument: /m);
  assert.equal(launches(project), 0, 'run launched the target over a lint warning');
}

// ---------------------------------------------------------------------------------------------------------------------------
// tea-skill-runner structured output

function runner(cwd, args, env = {}) {
  const run = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd,
    input: 'Plan the case.',
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, output: `${run.stdout}${run.stderr}` };
}

function checkStructuredOutput() {
  const cwd = scratch.make('runner');
  fs.mkdirSync(path.join(cwd, 'skill'));
  fs.writeFileSync(path.join(cwd, 'skill', 'SKILL.md'), '# skill\n');
  const schema = {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: { action: { enum: ['open_run', 'work_locally'] } },
  };
  write(path.join(cwd, 'schema.json'), schema);
  // A custom agent that answers from a queue of replies, one per call, and records its argv and the schema file it was given.
  const agent = path.join(cwd, 'agent.js');
  fs.writeFileSync(
    agent,
    `#!/usr/bin/env node
const fs = require('node:fs');
const queue = JSON.parse(fs.readFileSync(process.env.REPLIES, 'utf8'));
const reply = queue.shift();
fs.writeFileSync(process.env.REPLIES, JSON.stringify(queue));
fs.appendFileSync(process.env.CALLS, JSON.stringify({ argv: process.argv.slice(2), schemaFile: process.env.TEA_OUTPUT_SCHEMA_FILE ?? null }) + '\\n');
process.stdin.resume();
process.stdin.on('end', () => process.stdout.write(reply));
`,
  );
  fs.chmodSync(agent, 0o755);
  const replies = path.join(cwd, 'replies.json');
  const calls = path.join(cwd, 'calls.jsonl');
  const env = { REPLIES: replies, CALLS: calls };
  const custom = [
    '--skill-root',
    'skill',
    '--agent',
    'custom',
    '--agent-cmd',
    agent,
    '--env-pass',
    'REPLIES',
    '--env-pass',
    'CALLS',
    '--timeout-ms',
    '60000',
  ];
  const callsMade = () =>
    fs.existsSync(calls)
      ? fs
          .readFileSync(calls, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [];

  // A reply that is no JSON, then one that meets the schema: one retry, and the valid value printed as one line.
  fs.rmSync(calls, { force: true });
  write(replies, ['not json', '```json\n{"action":"open_run"}\n```']);
  const retried = runner(cwd, [...custom, '--output-schema', 'schema.json'], env);
  assert.equal(retried.status, 0, retried.output);
  assert.equal(retried.stdout, '{"action":"open_run"}\n');
  assert.match(retried.stderr, /tea-skill-runner: unparsable reply \(attempt 1 of 2\): the reply is not JSON.*asking the agent once more/);
  assert.equal(callsMade().length, 2);
  assert.ok(callsMade()[0].schemaFile !== null, 'a custom command was not told the schema file');

  // An invented action twice: exit 6 and the marker the runtime reads, never a reply on stdout.
  fs.rmSync(calls, { force: true });
  write(replies, ['{"action":"record_disposition"}', '{"action":"record_disposition"}']);
  const invented = runner(cwd, custom, { ...env, TEA_SKILL_RUNNER_OUTPUT_SCHEMA: JSON.stringify(schema) });
  assert.equal(invented.status, 6, invented.output);
  assert.equal(invented.stdout, '');
  assert.match(invented.stderr, /^tea-skill-runner: unparsable reply: no reply met the output schema/m);
  assert.match(invented.stderr, /must be equal to one of the allowed values/);
  assert.equal(callsMade().length, 2);

  // Both sources at once, and a schema that does not compile, are usage errors.
  assert.equal(runner(cwd, [...custom, '--output-schema', 'schema.json'], { ...env, TEA_SKILL_RUNNER_OUTPUT_SCHEMA: '{}' }).status, 2);
  write(path.join(cwd, 'bad.json'), { type: 'no-such-type' });
  assert.equal(runner(cwd, [...custom, '--output-schema', 'bad.json'], env).status, 2);

  // The claude adapter passes --json-schema and prints the CLI's validated structured value.
  fs.rmSync(calls, { force: true });
  const envelope = (value) =>
    JSON.stringify({ result: 'done', structured_output: value, usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.01 });
  write(replies, [envelope({ action: 'work_locally' })]);
  const claude = runner(
    cwd,
    [
      '--skill-root',
      'skill',
      '--agent',
      'claude',
      '--agent-cmd',
      agent,
      '--env-pass',
      'REPLIES',
      '--env-pass',
      'CALLS',
      '--output-schema',
      'schema.json',
    ],
    env,
  );
  assert.equal(claude.status, 0, claude.output);
  assert.equal(claude.stdout, '{"action":"work_locally"}\n');
  const argv = callsMade()[0].argv;
  assert.deepEqual(argv.slice(argv.indexOf('--json-schema'), argv.indexOf('--json-schema') + 2), ['--json-schema', JSON.stringify(schema)]);
  assert.match(claude.stderr, /"inputTokens":1,"outputTokens":1/, 'the usage report did not count the call');
}

function checkUnparsableState() {
  // The state is the runner's last word with exit 6; an unparsable first attempt followed by a timeout is the timeout.
  const attempt = 'tea-skill-runner: unparsable reply (attempt 1 of 2): not JSON; asking the agent once more\n';
  const final = 'tea-skill-runner: unparsable reply: no reply met the output schema (not JSON)\n';
  const observed = (exitCode, value) => ({ exitCode, stderr: { kind: 'text', value } });
  assert.equal(unparsableReply(observed(6, attempt + final)), true);
  assert.equal(unparsableReply(observed(5, `${attempt}tea-skill-runner: the agent did not answer within 60s\n`)), false);
  assert.equal(unparsableReply(observed(6, `${attempt}tea-skill-runner: could not parse the agent's envelope\n`)), false);

  const project = test.project('unparsable', () => {}, {
    marker: true,
    evaluation: {
      registry: [
        {
          ...read(path.join(ROOT, 'test/fixtures/evaluate/mutation/evals/verdict/evaluation.json')).registry[0],
          infrastructureExitCodes: [3, 6],
        },
      ],
    },
  });
  const env = { ...project.env, VERDICT_WHEN: 'qualify-P-002', VERDICT_DO: 'no-schema-reply' };
  const stopped = test.cli(project.folder, 'preflight', [], env);
  assert.equal(stopped.status, 12, stopped.output);
  assert.match(stopped.stdout, /ended in the unparsable state/);
  assert.equal(read(path.join(test.latest(project.folder), 'qualification', 'P-002', 'fault.json')).state, 'unparsable');
  assert.match(stopped.stdout, /^triage: infrastructure: P-002 baseline: the reply was unparsable twice.*next: rerun; .*--probe P-002$/m);
}

// ---------------------------------------------------------------------------------------------------------------------------
// The clean-arm tolerance

function checkCleanTolerance() {
  const project = test.project('tolerance', () => {}, { marker: true });
  const once = (label, when) => ({
    ...project.env,
    VERDICT_WHEN: when,
    VERDICT_DO: 'reject-once',
    VERDICT_TOUCH: path.join(project.directory, `${label}.once`),
  });
  // An intermittent failure of P-002's clean arm is absorbed: the retry passes and both arms are kept.
  const absorbed = test.cli(project.folder, 'preflight', ['--no-reuse'], once('seeded', 'qualify-P-002'));
  assert.equal(absorbed.status, 0, absorbed.output);
  const run = read(path.join(test.latest(project.folder), 'run.json'));
  assert.deepEqual(
    run.cleanArmTolerance.absorbed.map((entry) => [entry.probeId, entry.firstVerdict, entry.retryVerdict]),
    [['P-002', 'violated', 'held']],
  );
  assert.equal(run.cleanArmTolerance.declared, false);
  const directory = path.join(test.latest(project.folder), 'qualification', 'P-002');
  assert.equal(read(path.join(directory, 'baseline-first.json')).verdict, 'violated');
  assert.equal(read(path.join(directory, 'baseline-pass.json')).verdict, 'held');

  // A failure that repeats still stops with 11, with both arms' evidence and a possible-target triage.
  const repeated = test.cli(project.folder, 'preflight', ['--no-reuse'], {
    ...project.env,
    VERDICT_WHEN: 'qualify-P-002',
    VERDICT_DO: 'reject',
  });
  assert.equal(repeated.status, 11, repeated.output);
  assert.match(repeated.stdout, /the clean arm did not pass twice \(violated, then violated\)/);
  assert.ok(fs.existsSync(path.join(test.latest(project.folder), 'qualification', 'P-002', 'baseline-retry.json')));
  assert.match(repeated.stdout, /^triage: possible-target: P-002 clean arm: O-001 violated; .*twice, so the failure repeats/m);

  // maxFailures 0 turns the retry off: the first failure stops.
  const strict = test.project('tolerance-off', () => {}, {
    marker: true,
    evaluation: { cleanArmTolerance: { maxFailures: 0, reason: 'flake-free target' } },
  });
  const off = test.cli(strict.folder, 'preflight', [], {
    ...strict.env,
    VERDICT_WHEN: 'qualify-P-002',
    VERDICT_DO: 'reject-once',
    VERDICT_TOUCH: path.join(strict.directory, 'off.once'),
  });
  assert.equal(off.status, 11, off.output);
  assert.match(off.stdout, /the clean arm did not pass \(violated\) before the mutation/);
  assert.equal(read(path.join(test.latest(strict.folder), 'run.json')).cleanArmTolerance.reason, 'flake-free target');

  // The clean controls' arm: an intermittent failure is retried in a fresh workspace and absorbed.
  const controls = test.cli(project.folder, 'run', [], once('controls', 'qualify-clean,qualify-clean-retry'));
  assert.equal(controls.status, 0, controls.output);
  const ran = read(path.join(test.latest(project.folder), 'run.json'));
  assert.deepEqual(
    ran.cleanArmTolerance.absorbed.map((entry) => [entry.probeIds, entry.phase, entry.firstVerdicts]),
    [[['P-001'], 'clean-control', { 'P-001': 'violated' }]],
  );
  assert.equal(read(path.join(test.latest(project.folder), 'qualification', 'P-001', 'baseline-first.json')).verdict, 'violated');
}

// ---------------------------------------------------------------------------------------------------------------------------
// Reuse

function checkReuse() {
  const project = test.project('reuse', () => {}, { marker: true });
  const first = test.cli(project.folder, 'preflight', [], project.env);
  assert.equal(first.status, 0, first.output);
  const source = path.basename(test.latest(project.folder));
  const key = read(path.join(test.latest(project.folder), 'qualification', 'P-002', 'reuse.json')).key;

  // Same inputs: reused, its evidence copied byte for byte and its provenance recorded.
  const before = launches(project);
  const again = test.cli(project.folder, 'preflight', [], project.env);
  assert.equal(again.status, 0, again.output);
  assert.match(again.stderr, /qualified from run \S+, whose inputs had the same key; no target call was made/);
  const reusedRun = test.latest(project.folder);
  assert.deepEqual(read(path.join(reusedRun, 'run.json')).reused, [{ probeId: 'P-002', from: source, key }]);
  assert.ok(
    fs
      .readFileSync(path.join(reusedRun, 'qualification', 'P-002', 'baseline-pass.json'))
      .equals(fs.readFileSync(path.join(project.folder, 'runs', source, 'qualification', 'P-002', 'baseline-pass.json'))),
  );
  const legsOnly = launches(project) - before;

  // A changed environment value of the entry is a changed input: qualified again.
  const changed = test.cli(project.folder, 'preflight', [], { ...project.env, VERDICT_SECRET: 'another' });
  assert.equal(changed.status, 0, changed.output);
  assert.equal(read(path.join(test.latest(project.folder), 'run.json')).reused, undefined);

  // Evidence edited after the fact no longer digests as recorded, so no run reuses it.
  for (const name of fs.readdirSync(path.join(project.folder, 'runs')).filter((entry) => /^\d{8}T/.test(entry))) {
    const file = path.join(project.folder, 'runs', name, 'qualification', 'P-002', 'baseline-pass.json');
    if (fs.existsSync(file)) fs.appendFileSync(file, ' ');
  }
  const counted = launches(project);
  const tampered = test.cli(project.folder, 'preflight', [], project.env);
  assert.equal(tampered.status, 0, tampered.output);
  assert.equal(read(path.join(test.latest(project.folder), 'run.json')).reused, undefined);
  assert.equal(launches(project) - counted, legsOnly + 3, 'the tampered qualification was not run again');

  // A record whose signature does not verify is never reused: a newer run directory forged with recomputed digests is passed over,
  // and the newest genuine record is reused.
  const genuine = test.latest(project.folder);
  const forged = path.join(project.folder, 'runs', '29991231T235959999Z-deadbeef');
  fs.cpSync(genuine, forged, { recursive: true });
  const record = read(path.join(forged, 'qualification', 'P-002', 'reuse.json'));
  assert.match(record.signature, /^hmac-sha256:[0-9a-f]{64}$/);
  write(path.join(forged, 'qualification', 'P-002', 'reuse.json'), {
    ...record,
    signature: signatureOf(record, require('node:crypto').randomBytes(32)),
  });
  const signed = test.cli(project.folder, 'preflight', [], project.env);
  assert.equal(signed.status, 0, signed.output);
  fs.rmSync(forged, { recursive: true, force: true });
  assert.deepEqual(
    read(path.join(test.latest(project.folder), 'run.json')).reused.map((entry) => entry.from),
    [path.basename(genuine)],
  );

  // --no-reuse qualifies again over unchanged inputs.
  const fresh = test.cli(project.folder, 'preflight', ['--no-reuse'], project.env);
  assert.equal(fresh.status, 0, fresh.output);
  assert.equal(read(path.join(test.latest(project.folder), 'run.json')).reused, undefined);
}

/**
 * A two-step stateless plan whose second step no oracle reads: P-002's qualification arms and its mutated arm's trials run one
 * step each, the legs and the clean arm's trials run both, and `score` scores P-002 with the probe's own oracle scope.
 */
function checkScopedQualification() {
  const project = test.project(
    'scoped',
    ({ folder }) => {
      const contract = read(path.join(folder, 'contract.json'));
      const [step] = contract.interactionPlan;
      contract.interactionPlan.push({
        ...structuredClone(step),
        stepId: 'judge-again',
        inputBinding: { ...structuredClone(step.inputBinding), stdin: { prompt: { literal: 'Judge the request again.' } } },
      });
      write(path.join(folder, 'contract.json'), contract);
      prPlan(folder);
      fs.writeFileSync(path.join(folder, '.gitignore'), 'runs/\n');
    },
    { marker: true },
  );
  const estimate = JSON.parse(test.cli(project.folder, 'estimate', [], project.env).stdout).partitions[0];
  assert.equal(estimate.planSteps, 2);
  assert.deepEqual(
    { minimum: estimate.preflight.qualification.minimum, reusable: estimate.preflight.qualification.reusable },
    { minimum: 3, reusable: 3 + estimate.reExecutionCap },
  );
  const ran = test.cli(project.folder, 'run', [], project.env);
  assert.equal(ran.status, 0, ran.output);
  assert.match(ran.stderr, /qualifying through M-001 in \S+, over step\(s\) judge-run of the plan/);
  const directory = test.latest(project.folder);
  assert.deepEqual(
    read(path.join(directory, 'qualification', 'P-002', 'baseline-pass.json')).steps.map((entry) => entry.stepId),
    ['judge-run'],
  );
  assert.equal(read(path.join(directory, 'run.json')).targetInvocations, estimate.run.minimum);
  // The mutated arm's trials run the probe's step alone and the clean arm's the whole plan, which the estimate counts per arm.
  assert.deepEqual(estimate.run.trials, { arms: 2, minimum: estimate.trials * (2 + 1), maximum: estimate.trials * (2 + 1) });
  assert.match(ran.stderr, /mutated:M-001: its trials run step\(s\) judge-run of the plan/);
  const index = read(path.join(directory, 'trial-sets.json'));
  const setOf = (probeId) => index.trialSets.find((set) => set.probeId === probeId);
  assert.equal(setOf('P-002').oracleScope, 'probe');
  assert.equal(setOf('P-001').oracleScope, undefined);
  const scored = test.cli(project.folder, 'score', ['--run', path.basename(directory)], project.env);
  assert.equal(scored.status, 0, scored.output);
  // score hands the engine the probe scope for the scoped set alone, and the oracle of the step the arm skipped is recorded out
  // of scope with no unreached outcome, so the strength stays comparable.
  const scores = path.join(directory, 'scores', fs.readdirSync(path.join(directory, 'scores'))[0]);
  const argvOf = (probeId) => read(path.join(scores, probeId, 'score.json')).argv;
  assert.ok(argvOf('P-002').join(' ').includes('--oracle-scope probe'), argvOf('P-002').join(' '));
  assert.ok(!argvOf('P-001').includes('--oracle-scope'));
  const evidence = read(path.join(scores, 'P-002', 'evidence-artifact.json'));
  assert.equal(evidence.oracleScope.scoredOracleIds.length > 0, true);
  assert.ok(evidence.outcomes.every((outcome) => outcome.state !== 'unreached'));
  assert.equal(evidence.strength.comparable, true);
  // The replay reads the scope from the baseline's own trial-sets.json and reproduces the scoped evidence byte for byte.
  const accepted = test.cli(project.folder, 'compare', ['--run', path.basename(directory), '--accept'], project.env);
  assert.equal(accepted.status, 0, accepted.output);
  const replayed = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(replayed.status, 0, replayed.output);
  assert.match(
    replayed.stdout,
    /replay: eval-quality preflight exited 0, score exited 0; \d+ baseline file\(s\) compared, 0 difference\(s\)/,
  );
  // An index edited to claim the probe scope for the clean arm, whose trials ran the whole plan, is refused before any engine call.
  write(path.join(directory, 'trial-sets.json'), {
    ...index,
    trialSets: index.trialSets.map((set) => ({ ...set, oracleScope: 'probe' })),
  });
  const claimed = test.cli(project.folder, 'score', ['--run', path.basename(directory)], project.env);
  assert.equal(claimed.status, 10, claimed.output);
  assert.match(claimed.output, /scores P-001 with oracle scope probe, but its clean trials ran the whole plan/);
}

// ---------------------------------------------------------------------------------------------------------------------------
// The run ladder

/** A second seeded probe on the same mutation, with a leg of its own. */
function secondSeededProbe(folder) {
  const probe = read(path.join(folder, 'probes', 'P-002.probe.json'));
  probe.probeId = 'P-003';
  probe.defects[0].defectId = 'D-002';
  probe.defects[0].manifestationWitness.legId = 'manifest-lenient-again';
  probe.defects[0].manifestationWitness.relation.operands[0].pointer = '/interactions/manifest-lenient-again/stdout';
  write(path.join(folder, 'probes', 'P-003.probe.json'), probe);
}

function checkRunLadder() {
  const pair = test.project('ladder-pair', ({ folder }) => secondSeededProbe(folder), { marker: true });
  const pairEstimate = JSON.parse(test.cli(pair.folder, 'estimate', [], pair.env).stdout).partitions[0];
  assert.deepEqual(Object.keys(pairEstimate.preflight.qualification.byProbe).sort(), ['P-002', 'P-003']);

  // Two seeded probes that do not qualify: the run qualifies both, names both with their triage, and runs no leg or trial.
  const held = test.cli(pair.folder, 'run', [], { ...pair.env, VERDICT_WHEN: 'qualify-P-002,qualify-P-003', VERDICT_DO: 'accept' });
  assert.equal(held.status, 11, held.output);
  assert.match(held.output, /2 of 2 seeded probe\(s\) did not qualify/);
  for (const probeId of ['P-002', 'P-003']) {
    assert.match(held.output, new RegExp(`^triage: instrument: ${probeId} mutated arm held: .*--probe ${probeId}$`, 'm'));
  }
  // The clean and the mutated arm of each probe, and nothing after them.
  assert.equal(launches(pair), 4, 'a leg or a trial ran while a seeded probe failed');

  // A budget that fits only with the qualification reused: refused before any target call while none is reusable.
  const project = test.project('ladder', () => {}, { marker: true });
  const estimate = JSON.parse(test.cli(project.folder, 'estimate', [], project.env).stdout).partitions[0];
  const tight = estimate.run.maximum - estimate.preflight.qualification.reusable;
  let counted = launches(project);
  const early = test.cli(project.folder, 'run', ['--max-calls', String(tight)], project.env);
  assert.equal(early.status, 64, early.output);
  assert.match(early.output, /over --max-calls \d+ with the 0 qualification\(s\) earlier runs left reusable taken out/);
  assert.equal(launches(project), counted, 'a refused budget called the target');

  // A run that passes leaves the qualification reusable, and the same budget then holds.
  const full = test.cli(project.folder, 'run', [], project.env);
  assert.equal(full.status, 0, full.output);
  counted = launches(project);
  const reused = test.cli(project.folder, 'run', ['--max-calls', String(tight)], project.env);
  assert.equal(reused.status, 0, reused.output);
  assert.match(reused.output, /with 1 qualification\(s\) reused, within --max-calls/);
  assert.deepEqual(
    read(path.join(test.latest(project.folder), 'run.json'))
      .reused.map((entry) => entry.probeId)
      .sort(),
    ['P-002'],
  );
  assert.ok(launches(project) - counted <= tight);

  // evaluation.json maxCalls is the budget when the command names none.
  const budgeted = test.project('ladder-budget', () => {}, { marker: true, evaluation: { maxCalls: 1 } });
  const refused = test.cli(budgeted.folder, 'run', [], budgeted.env);
  assert.equal(refused.status, 64, refused.output);
  assert.match(refused.output, /over --max-calls 1/);
  assert.equal(launches(budgeted), 0);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Per-probe baselines and a pending CI plan

function prPlan(folder) {
  const committed = read(path.join(ROOT, 'test/fixtures/evaluate/mutation/evals/verdict-ci/ci/evaluation-ci-plan.json'));
  const checks = committed.checks.filter((entry) => entry.placement.tier === 'pr');
  fs.mkdirSync(path.join(folder, 'ci'), { recursive: true });
  write(path.join(folder, 'ci', 'evaluation-ci-plan.json'), {
    schemaVersion: 1,
    baselineState: 'pending',
    checks,
  });
}

function checkGapsAndPendingPlan() {
  const project = test.project(
    'gaps',
    ({ folder }) => {
      prPlan(folder);
      fs.writeFileSync(path.join(folder, '.gitignore'), 'runs/\n');
    },
    { marker: true },
  );
  // No baseline yet: the pr tier passes, its baseline checks pending, every deterministic check enforcing.
  const pending = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(pending.status, 0, pending.output);
  assert.match(pending.stdout, /^replay: exit 0 \(pass\), pending-baseline$/m);
  assert.match(pending.stdout, /^oracle-agreement: exit 0 \(pass\), pending-baseline$/m);
  assert.match(pending.stdout, /^check: exit 0 \(pass\), pass$/m);
  assert.match(pending.stdout, /pending a baseline/);
  const ciRun = read(path.join(test.latest(project.folder), 'ci.json'));
  assert.ok(ciRun.checks.some((row) => row.id === 'replay' && row.action === 'pending-baseline'));

  // A scored run whose P-001 has no evidence artifact: a plain accept refuses it, --allow-gaps accepts P-002 and names P-001.
  const ran = test.cli(project.folder, 'run', [], project.env);
  assert.equal(ran.status, 0, ran.output);
  const runDirectory = test.latest(project.folder);
  const scored = test.cli(project.folder, 'score', ['--run', path.basename(runDirectory)], project.env);
  assert.equal(scored.status, 0, scored.output);
  const scoreId = fs.readdirSync(path.join(runDirectory, 'scores'))[0];
  fs.rmSync(path.join(runDirectory, 'scores', scoreId, 'P-001', 'evidence-artifact.json'));
  const refused = test.cli(project.folder, 'compare', ['--run', path.basename(runDirectory), '--accept'], project.env);
  assert.equal(refused.status, 10, refused.output);
  const compared = test.cli(project.folder, 'compare', ['--run', path.basename(runDirectory), '--allow-gaps'], project.env);
  assert.equal(compared.status, 0, compared.output);
  assert.match(compared.stdout, /^P-001: gap, not compared/m);
  const accepted = test.cli(project.folder, 'compare', ['--run', path.basename(runDirectory), '--accept', '--allow-gaps'], project.env);
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.stdout, /^P-001: recorded as a gap of the baseline/m);
  assert.match(accepted.stdout, /baselineState is now "accepted"/);
  const manifest = read(path.join(project.folder, 'baseline', 'baseline.json'));
  assert.deepEqual(manifest.acceptedProbes, ['P-002']);
  assert.deepEqual(
    manifest.gaps.map((gap) => gap.probeId),
    ['P-001'],
  );
  assert.equal(read(path.join(project.folder, 'ci', 'evaluation-ci-plan.json')).baselineState, 'accepted');

  // The pr tier enforces the accepted probe and notes the gap.
  const enforced = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(enforced.status, 0, enforced.output);
  assert.match(enforced.stdout, /^replay: exit 0 \(pass\), (?:pass|warn)$/m);
  assert.match(
    enforced.stdout,
    /replay: eval-quality preflight exited 0, score exited 0; \d+ baseline file\(s\) compared, 0 difference\(s\)/,
  );
  assert.match(enforced.stdout, /note: gap: P-001 is not enforced/);

  // An edit to baseline.json alone takes no probe out of enforcement: moving P-002 into the gaps is refused.
  const manifestFile = path.join(project.folder, 'baseline', 'baseline.json');
  const original = fs.readFileSync(manifestFile);
  write(manifestFile, { ...manifest, gaps: [...manifest.gaps, { probeId: 'P-002', reason: 'edited' }] });
  const edited = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(edited.status, 10, edited.output);
  assert.match(edited.stdout, /baseline\/baseline\.json: \[baseline-gaps\] names P-002 both as accepted and as a gap/);
  assert.match(edited.stdout, /\[baseline-gaps\] records P-002 as a gap, yet the accepted score holds its evidence artifact/);
  // Dropping P-001's gap leaves a trial-set probe named nowhere.
  write(manifestFile, { ...manifest, gaps: [{ probeId: 'P-009', reason: 'edited' }] });
  const dropped = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(dropped.status, 10, dropped.output);
  assert.match(dropped.stdout, /\[baseline-gaps\] names neither as accepted nor as a gap P-001/);
  fs.writeFileSync(manifestFile, original);

  // Once accepted, a removed baseline blocks the tier, with a triage line naming the repair.
  fs.rmSync(path.join(project.folder, 'baseline'), { recursive: true });
  const removed = test.cli(project.folder, 'ci', ['--tier', 'pr'], project.env);
  assert.equal(removed.status, 64, removed.output);
  assert.match(removed.stdout, /^triage: instrument: ci check replay: exit 64.*compare --accept/m);
}

function checkTriageUnits() {
  const folder = scratch.make('triage');
  assert.deepEqual(triageLines({ command: 'run', outcome: { exitCode: 0 }, folder, evaluation: 'e' }), []);
  const [line] = triageLines({
    command: 'run',
    outcome: { exitCode: 12, stage: 'trial', message: 'trial-clean-1 yields no record', runDirectory: null },
    folder,
    evaluation: 'evals/x',
    partition: 'development',
  });
  assert.equal(
    line,
    'triage: infrastructure: trial: trial-clean-1 yields no record; next: rerun; probes already qualified are reused: tea-evaluate run --evaluation evals/x --partition development',
  );
  const [engine] = triageLines({
    command: 'run',
    outcome: {
      exitCode: 3,
      stage: 'verdict',
      message: 'eval-quality preflight exited 3\nseeded-fault-fired failed for D-404',
      runDirectory: null,
    },
    folder,
    evaluation: 'e',
  });
  assert.match(engine, /^triage: instrument: D-404: eval-quality reports its seeded fault did not behave/);
}

async function main() {
  try {
    for (const [name, run] of [
      ['corpus lint', checkCorpusLint],
      ['qualification scope and reuse key', checkScopeAndKey],
      ['triage lines', checkTriageUnits],
      ['tea-skill-runner structured output', checkStructuredOutput],
      ['the corpus lint through check and run', checkLintThroughCli],
      ['the unparsable state', checkUnparsableState],
      ['the clean-arm tolerance', checkCleanTolerance],
      ['reuse', checkReuse],
      ['scoped qualification arms', checkScopedQualification],
      ['the run ladder', checkRunLadder],
      ['gaps and a pending plan', checkGapsAndPendingPlan],
    ]) {
      // `--only=<case name>` runs one case, for a quick rerun while repairing it.
      const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice('--only='.length);
      if (only !== undefined && only !== name) continue;
      const started = Date.now();
      await run();
      process.stdout.write(`  ok ${name} (${Math.round((Date.now() - started) / 1000)}s)\n`);
    }
    process.stdout.write('tea-evaluate-friction: all checks passed\n');
  } finally {
    test.cleanup();
    scratch.removeAll();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
