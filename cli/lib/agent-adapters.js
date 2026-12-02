/**
 * Agent adapter table: how to invoke each supported headless CLI.
 *
 * Each adapter supplies the default executable, the argv the CLI needs for a
 * non-interactive run with file read/write access to the working directory,
 * and the vendor-specific env var names to layer on top of run-agent.js's
 * BASE_ENV_NAMES (PATH/HOME/USER/LOGNAME/locale/proxy). HOME is already in the
 * base set, and both vendors store subscription credentials in files keyed by
 * it, which is what a developer machine normally uses.
 *
 * The envNames below are NOT a uniform API-key fallback. claude reads
 * ANTHROPIC_API_KEY / CLAUDE_CODE_OAUTH_TOKEN from the environment; codex
 * 0.146.0 does not read OPENAI_API_KEY at all and authenticates only from
 * ~/.codex/auth.json. Verified 2026-08-03 with HOME pointed at an empty
 * directory: with only the variable set, the request carries no credential
 * ("Missing bearer or basic authentication in header"); after
 * `printenv OPENAI_API_KEY | codex login --with-api-key` the same request
 * fails as "Incorrect API key provided", which proves the key is now sent.
 * OPENAI_API_KEY stays listed because the login step consumes it, and because
 * a future codex may read it directly. A caller with no auth.json — every CI
 * runner — must run that login before invoking this adapter.
 *
 * claude argv verified live against claude CLI 2.1.220, codex argv against
 * codex-cli 0.146.0 (both 2026-08-03, same review target: a real Playwright
 * spec, not a stub) — see the TEA documentation's tea-test-review CLI reference
 * (https://bmad-code-org.github.io/bmad-method-test-architecture-enterprise/reference/tea-test-review-cli/)
 * for what "verified" means per vendor.
 *
 * Each adapter also pins a defaultModel. Left unpinned, the model is whatever
 * the vendor CLI resolves from its own config — ~/.codex/config.toml or
 * ~/.claude/settings.json on a developer machine, and the vendor's built-in
 * default on a CI runner, which has neither file. That makes the model an
 * unstated input to a scored gate: cost, latency, and the verdict itself move
 * when a developer edits a dotfile or a vendor ships a new default. Pinning
 * here makes the local run and the CI run the same run. --model overrides it.
 *
 * The pinned values are aliases, not immutable snapshots: "sonnet" follows
 * Anthropic's current Sonnet and "gpt-6.1-sol" is a family slug. They hold the
 * tier steady, not the exact weights. Pass a fully-qualified slug to --model
 * when a run has to be reproducible across model generations.
 *
 * A built-in gemini adapter was drafted and partially probed (the real `-p`/
 * `--approval-mode yolo`/`--skip-trust` flag surface, and that --skip-trust
 * clears the headless trusted-folder gate) but dropped from this table: this
 * account's `gemini` CLI OAuth login is on a since-deprecated Code Assist
 * free tier (IneligibleTierError) and no GEMINI_API_KEY/GOOGLE_API_KEY was
 * available to fall back to, so it was never verified end-to-end with a
 * parseable report. Re-add once it can actually be run. Until then, Gemini and
 * other headless CLIs can use the custom adapter with an explicit executable
 * and argv. That path makes no vendor-specific claims and keeps its runner
 * contract visible at the call site.
 */

/**
 * What a runner may do to the filesystem, in the words the eval suite manifest
 * declares per suite. The three are tiers: `command-execution` includes
 * `scoped-artifact-writes`, which includes `read-only`, because a runner that can
 * run a shell can write with it, so granting the shell and withholding the write
 * tools would be a declaration the argv does not honour.
 *
 * Each built-in adapter turns the strongest declared tier into its own vendor
 * argv below. `custom` and `agy` receive no capability argv at all: the custom
 * contract puts the tool policy on the caller's command line, and agy exposes
 * no flag that narrows its tool set. A harness that declares `read-only` for one
 * of those runners has to enforce it itself, which the fragment-selection eval harness
 * does by running in an empty scratch directory and failing any run that leaves
 * a file behind.
 */
const RUNNER_CAPABILITIES = ['read-only', 'scoped-artifact-writes', 'command-execution'];

/** What a caller gets when it declares nothing: the tier the review CLI has always run at. */
const DEFAULT_CAPABILITIES = ['scoped-artifact-writes'];
const { decimalNumber, parseUsageReport, validateUsage } = require('./evaluate/usage-report');

const WRITE_TOOLS = ['Write', 'Edit'];
const COMMAND_TOOLS = ['Bash'];
// Delegation, which claude spells `Task` on the command line and exposes to the
// model as `Agent`. step-03-quality-evaluation.md dispatches four quality workers
// and resolves its execution mode from a runtime capability probe, so without this
// the probe finds no launcher and every headless run collapses to `sequential` no
// matter what tea_execution_mode says.
//
// A launched subagent inherits this exact list, verified live against claude
// 2.1.266 under the argv below: the child reported `Agent, Edit, Glob, Grep, Read,
// Write` and no shell. So "the shell only under command-execution" holds at the four
// workers as well as at the parent, and granting delegation does not widen the tool
// surface by the back door.
//
// It is granted from `scoped-artifact-writes` upward, that being the first tier
// at which the workers' declared outputs can exist: each writes
// /tmp/tea-test-review-<dimension>-<run_key>-<timestamp>.json, and step-03 section 5 aborts
// the workflow when one of them is missing. A `read-only` runner cannot finish
// that step in any mode, so handing it a launcher would widen the tool surface
// while enabling nothing.
const DELEGATE_TOOLS = ['Task'];

/** The tier a capability list resolves to: the strongest one named. */
function strongestCapability(capabilities = DEFAULT_CAPABILITIES) {
  let strongest = 'read-only';
  for (const capability of capabilities) {
    if (RUNNER_CAPABILITIES.indexOf(capability) > RUNNER_CAPABILITIES.indexOf(strongest)) strongest = capability;
  }
  return strongest;
}

/** claude's `--tools` list for a capability tier; the default tier spells the list the CLI has always passed. */
function claudeTools(capabilities) {
  const tier = strongestCapability(capabilities);
  return [
    'Read',
    ...(tier === 'read-only' ? [] : WRITE_TOOLS),
    'Glob',
    'Grep',
    ...(tier === 'read-only' ? [] : DELEGATE_TOOLS),
    ...(tier === 'command-execution' ? COMMAND_TOOLS : []),
  ].join(',');
}

/**
 * codex's `--sandbox` mode for a capability tier. `workspace-write` grants
 * read, write, and exec inside cwd, so it is the mode for both upper tiers;
 * codex has no mode that writes without executing.
 */
function codexSandbox(capabilities) {
  return strongestCapability(capabilities) === 'read-only' ? 'read-only' : 'workspace-write';
}

/** The tool list the review CLI runs with, kept under its historical name for the callers that read it. */
const TOOLS = claudeTools(DEFAULT_CAPABILITIES);
const MODEL_VALUE_PATTERN = /^[\w.:[\]/-]+$/;
const AGENT_VERSION_TIMEOUT_MS = 3000;
const { supervisedAgentCeilingMs } = require('./agent-supervisor-bounds');
/** The maximum wall time reserved for one supervised version read. */
const AGENT_VERSION_CEILING_MS = supervisedAgentCeilingMs(AGENT_VERSION_TIMEOUT_MS);

function modelArgumentError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Validate a model value before it reaches a vendor argv.
 *
 * @param {string} value - Candidate model slug.
 * @param {string} source - User-facing source label for errors.
 * @returns {string} The validated value.
 */
function validateModelValue(value, source) {
  if (!value || !MODEL_VALUE_PATTERN.test(value) || value.startsWith('-')) {
    throw modelArgumentError(
      'MODEL_ARG_INVALID',
      `${source} must be a bare model name (letters, digits, and . _ - : / [ ]) and may not start with "-"; got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

/**
 * Extract the single model selected through passthrough argv.
 *
 * Both separated and equals forms are supported. Multiple declarations are
 * rejected because their precedence differs by vendor and codex rejects a
 * repeated model flag outright.
 *
 * @param {string[]} flags - Every spelling that sets the model for this vendor.
 * @param {string[]} extra - Passthrough argv.
 * @returns {string|null} The selected model, or null when absent.
 */
function modelFromArgs(flags, extra = []) {
  const declared = [];
  for (let index = 0; index < extra.length; index++) {
    const arg = extra[index];
    for (const flag of flags) {
      if (arg === flag) {
        declared.push(validateModelValue(extra[index + 1], `${flag} passthrough value`));
        break;
      }
      if (arg.startsWith(`${flag}=`)) {
        declared.push(validateModelValue(arg.slice(flag.length + 1), `${flag} passthrough value`));
        break;
      }
    }
  }
  if (declared.length > 1) {
    throw modelArgumentError(
      'MODEL_ARG_CONFLICT',
      `Passthrough argv declares the model ${declared.length} times; provide exactly one model source.`,
    );
  }
  return declared[0] ?? null;
}

/**
 * Model argv for an adapter, suppressed when the --agent-arg passthrough
 * already sets the model itself.
 *
 * The suppression is not politeness, it is required for codex: clap rejects a
 * repeated --model outright ("the argument '--model <MODEL>' cannot be used
 * multiple times", verified against codex-cli 0.146.0), so emitting the pinned
 * default alongside a passthrough -m would turn every such run into a usage
 * error. claude 2.1.220 takes the last occurrence instead, but both vendors go
 * through this same path so the passthrough behaves identically either way.
 *
 * @param {string[]} flags - Every spelling that sets the model for this vendor.
 * @param {string} [model] - Resolved model, or falsy to emit nothing.
 * @param {string[]} extra - The passthrough argv, scanned for those spellings.
 * @returns {string[]}
 */
function modelArgv(flags, model, extra) {
  if (!model) {
    return [];
  }
  const alreadySet = extra.some((arg) => flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
  return alreadySet ? [] : [flags[0], model];
}

/**
 * The bytes of a bridged run's MCP configuration file for claude's `--mcp-config` flag: the one
 * stdio server `server` describes (`{ name, command, args, env }`), under `mcpServers.<name>` as
 * `{ type: 'stdio', command, args, env }`.
 *
 * @param {{ name: string, command: string, args: string[], env: Record<string, string> }} server
 * @returns {string}
 */
function mcpServersConfig({ name, command, args, env }) {
  return `${JSON.stringify({ mcpServers: { [name]: { type: 'stdio', command, args, env } } })}\n`;
}

const AGENT_ADAPTERS = {
  claude: {
    command: 'claude',
    versionArgv: (extra = []) => [...extra, '--version'],
    parseVersion: (output) => parseInstalledVersion(output),
    defaultModel: 'sonnet',
    modelFlags: ['--model'],
    // The --output-format json answer names the model IDs that served the run
    // (modelUsage), so a verdict can record the model that ran.
    reportsResolvedModel: true,
    // --safe-mode strips repo customizations for the review run; --tools/
    // --allowedTools scope the run to the tool surface the caller's declared
    // capabilities allow: search and read always, write and delegation only
    // above read-only, the shell only under command-execution. Both flags carry
    // the same list because --tools decides what exists and --allowedTools
    // decides what runs without a prompt; naming a tool in one and not the other
    // either hides it or stops the headless run to ask about it.
    //
    // claude 2.1.266 has no turn cap to pair with these. `--max-budget-usd`
    // is the nearest vendor bound and is reachable through the passthrough
    // (--agent-arg --max-budget-usd --agent-arg 2.00); it stays out of this
    // table for the same reason codex's reasoning effort does, since it is one
    // vendor's flag and the other adapters cannot honor it. The vendor-agnostic
    // bound is the wall-clock timeout in run-agent.js, which the CLI scales to
    // the size of the review set.
    buildArgv: (extra = [], model, capabilities = DEFAULT_CAPABILITIES) => [
      '-p',
      '--output-format',
      'text',
      '--tools',
      claudeTools(capabilities),
      '--allowedTools',
      claudeTools(capabilities),
      '--safe-mode',
      ...modelArgv(AGENT_ADAPTERS.claude.modelFlags, model, extra),
      ...extra,
    ],
    buildUsageArgv: (extra = [], model, capabilities = DEFAULT_CAPABILITIES) => [
      '-p',
      '--output-format',
      'json',
      '--tools',
      claudeTools(capabilities),
      '--allowedTools',
      claudeTools(capabilities),
      '--safe-mode',
      ...modelArgv(AGENT_ADAPTERS.claude.modelFlags, model, extra),
      ...extra,
    ],
    // A run whose only tools are one MCP server's (tea-evaluate's sealed-brief evaluator and its
    // bridge, AD-21), the server named in the configuration file `bridge.configFile`. Verified live
    // against claude 2.1.282 (2026-09-25): `--tools ""` leaves no built-in tool (asked to read a
    // file, the model has none to call), `--allowedTools mcp__<name>` runs the server's tools without
    // a prompt, `--mcp-config` with `--strict-mcp-config` loads that server and no other,
    // `--setting-sources ""` keeps the user's and the project's settings and CLAUDE.md out of the
    // run, and `--no-session-persistence` writes no transcript, so the prompt's answer nonce never
    // sits on disk while the target runs. `--safe-mode` is left out because it drops the servers
    // --mcp-config names, so the model then sees no tool at all.
    buildBridgedArgv: (extra = [], model, bridge) => [
      '-p',
      '--output-format',
      'text',
      '--tools',
      '',
      '--allowedTools',
      `mcp__${bridge.name}`,
      '--mcp-config',
      bridge.configFile,
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      ...modelArgv(AGENT_ADAPTERS.claude.modelFlags, model, extra),
      ...extra,
    ],
    // The configuration file `--mcp-config` reads.
    buildBridgeConfig: mcpServersConfig,
    // Structured output (`structured-output.js`): `--json-schema` takes the schema as JSON text, and the JSON answer then carries
    // the validated value as `structured_output` beside the `result` text.
    structuredOutputArgv: (schema) => ['--json-schema', JSON.stringify(schema)],
    structuredAnswer: (stdout) => {
      try {
        const answer = JSON.parse(stdout);
        return answer !== null && typeof answer === 'object' && Object.hasOwn(answer, 'structured_output')
          ? answer.structured_output
          : undefined;
      } catch {
        return;
      }
    },
    // Passthrough flags that would reopen what the bridged argv closes (built-in tools, other MCP
    // servers or tool sources, plugins, settings, directories, permissions, another agent, a saved
    // or remote session), refused for a bridged run.
    bridgeLockedFlags: [
      '--tools',
      '--allowedTools',
      '--allowed-tools',
      '--disallowedTools',
      '--disallowed-tools',
      '--mcp-config',
      '--strict-mcp-config',
      '--setting-sources',
      '--settings',
      '--add-dir',
      '--permission-mode',
      '--dangerously-skip-permissions',
      '--allow-dangerously-skip-permissions',
      '--plugin-dir',
      '--agents',
      '--safe-mode',
      '--bare',
      '--continue',
      '-c',
      '--resume',
      '-r',
      '--fork-session',
      '--session-id',
      '--from-pr',
      '--teleport',
      '--plugin-url',
      '--chrome',
      '--ide',
      '--agent',
      '--cloud',
    ],
    envNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'],
  },
  codex: {
    command: 'codex',
    defaultModel: 'gpt-6.1-sol',
    modelFlags: ['-m', '--model'],
    // `codex exec` reads the prompt from stdin when no PROMPT arg is given.
    // --sandbox workspace-write grants read/write/exec inside cwd without
    // needing --dangerously-bypass-approvals-and-sandbox: verified live that
    // a workspace-write file write completes with no approval prompt and no
    // TTY, because approval is only for escalating past the sandbox. A caller
    // declaring read-only gets --sandbox read-only instead, which is the
    // vendor's own enforcement of that tier. Command execution does not
    // grant network access by itself. A caller can opt in through `extra`;
    // Codex grants unrestricted outbound access when that setting is true.
    // --skip-git-repo-check matters under --isolate, where the agent's cwd
    // is a fresh tmpdir with no .git.
    //
    // No parallel-worker argv here, deliberately. `codex exec` exposes no
    // subagent launcher for step-03's four quality workers to run on, so the
    // prompt's tea_execution_mode=auto resolves through the capability probe to
    // sequential on this adapter, which is the same run codex did before. The
    // output contract, the aggregation, and the score are identical in either
    // mode (step-03: "Mode changes orchestration only"), so codex loses the
    // wall-clock gain and nothing else.
    //
    // Reasoning effort is deliberately not pinned here. It is a second
    // unstated input (a local model_reasoning_effort = "max" costs ~10s even
    // on a one-word prompt, measured 2026-08-03), but it is codex-only, so
    // pinning it in this vendor-agnostic table would give the flag a meaning
    // no other adapter can honor. Set it per run with
    // --agent-arg -c --agent-arg model_reasoning_effort=low.
    buildArgv: (extra = [], model, capabilities = DEFAULT_CAPABILITIES) => [
      'exec',
      '--skip-git-repo-check',
      '--sandbox',
      codexSandbox(capabilities),
      '--color',
      'never',
      ...modelArgv(AGENT_ADAPTERS.codex.modelFlags, model, extra),
      ...extra,
    ],
    buildUsageArgv: (extra = [], model, capabilities = DEFAULT_CAPABILITIES) => [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      codexSandbox(capabilities),
      '--color',
      'never',
      ...modelArgv(AGENT_ADAPTERS.codex.modelFlags, model, extra),
      ...extra,
    ],
    envNames: ['OPENAI_API_KEY'],
    // Structured output (`structured-output.js`): `codex exec --output-schema` reads the schema from a file, and the final agent
    // message is the JSON reply.
    structuredOutputArgv: (schema, schemaFile) => ['--output-schema', schemaFile],
  },
  custom: {
    command: null,
    versionArgv: (extra = []) => [...extra, '--version'],
    // A custom command names its own version: stdout is one line of JSON, `{"agentVersion":"1.2.3"}`.
    // Free text could carry a dependency's version as easily as the agent's, so stderr stays free for
    // the command's own logging and no free-text fallback exists.
    parseVersion: (output) => parseCustomAgentVersion(output),
    versionStreams: 'stdout',
    versionExpectation: 'one line of JSON on stdout, such as {"agentVersion":"1.2.3"}, whose agentVersion is a three-part semantic version',
    defaultModel: null,
    modelFlags: [],
    // The custom runner contract is intentionally small: read the complete
    // prompt from stdin, operate in cwd, write any requested artifact named in
    // the prompt, print the final response to stdout, and exit nonzero on
    // failure. Every process left in the runner's process group is killed
    // when it exits, and output written after that is dropped
    // (agent-supervisor.js), so it finishes its writes first. Every argv value is supplied explicitly with --agent-arg, so a
    // declared capability adds nothing here; see RUNNER_CAPABILITIES.
    buildArgv: (extra = []) => [...extra],
    // A bridged custom runner gets its argv and then `--mcp-config <file>`, the configuration file
    // of the one MCP server it may act through, in the `{ mcpServers: { <name>: { type, command,
    // args, env } } }` shape claude's flag reads, so a wrapper over any MCP-capable agent can hand it
    // on. Keeping to that server is the runner's own contract, not something TeA verifies, as every
    // other capability of this adapter is.
    buildBridgedArgv: (extra = [], model, bridge) => [...extra, '--mcp-config', bridge.configFile],
    buildBridgeConfig: mcpServersConfig,
    bridgeLockedFlags: ['--mcp-config'],
    envNames: [],
  },
  agy: {
    command: 'agy',
    defaultModel: null,
    modelFlags: ['--model'],
    promptViaArgv: true,
    // agy always runs with --dangerously-skip-permissions and has no flag that narrows its tools, so it
    // cannot run read-only; a caller that needs read-only (tea-evaluate's rubric judge) refuses it.
    runsReadOnly: false,
    // agy reads its prompt from the --print argument on argv.
    buildArgv: (extra = [], model) => [
      '--print',
      '__PROMPT__',
      '--output-format',
      'text',
      '--dangerously-skip-permissions',
      ...modelArgv(AGENT_ADAPTERS.agy.modelFlags, model, extra),
      ...extra,
    ],
    envNames: [],
  },
};

/** A bounded, supervised read of the CLI that will run a sealed-brief evaluator. */
async function observeAgentVersion({ evaluator, scratch, env = process.env, spawnPrefix = [] }) {
  const adapter = AGENT_ADAPTERS[evaluator.agent];
  if (!adapter?.versionArgv || !adapter.parseVersion) throw new Error(`the ${evaluator.agent} adapter cannot report its version`);
  if ((evaluator.agentArgs ?? []).includes('--'))
    throw new Error('agentArgs contains a standalone --, which hides the adapter version flag');
  const command = evaluator.agentCommand || adapter.command;
  if (!command) throw new Error(`the ${evaluator.agent} adapter has no configured executable`);
  const { runSupervised, buildMinimalEnv } = require('./run-agent');
  const { launchPrefix } = require('./isolation-primitives');
  const { makeScratchDirectory, releaseScratchDirectory } = require('./evaluate/workspace');
  const cwd = makeScratchDirectory(scratch, 'tea-evaluate-agent-version-');
  const args = adapter.versionArgv(evaluator.agentArgs ?? []);
  try {
    // The prefix as it is at this start: the evaluation layer's lists the host's sockets again, and `settle` closes the start once the process has ended (Story 1.88).
    const { prefix, settle } = launchPrefix(spawnPrefix);
    const isolated = prefix.length > 0;
    let result;
    try {
      result = await runSupervised({
        command: isolated ? prefix[0] : command,
        args: isolated ? [...prefix.slice(1), command, ...args] : args,
        cwd,
        env: buildMinimalEnv(evaluator.environmentKeys ?? [], env, adapter.envNames),
        timeout: AGENT_VERSION_TIMEOUT_MS,
      });
    } finally {
      settle();
    }
    if (result.outcome.timedOut) throw new Error(`the agent version probe timed out after ${AGENT_VERSION_TIMEOUT_MS} ms`);
    if (result.outcome.spawnError || result.outcome.failure || result.outcome.status !== 0)
      throw new Error(`the agent version probe failed: ${JSON.stringify(result.outcome)}`);
    const version = adapter.parseVersion(adapter.versionStreams === 'stdout' ? result.stdout : `${result.stdout}\n${result.stderr}`);
    if (version === null)
      throw new Error(
        `the agent version probe returned no parseable version${adapter.versionExpectation ? `; expected ${adapter.versionExpectation}` : ''}`,
      );
    return version;
  } finally {
    releaseScratchDirectory(scratch, cwd);
  }
}

/** The longest version string a record may carry; a longer answer is not a version. */
const MAX_AGENT_VERSION_LENGTH = 256;

/** Semantic Versioning 2.0.0: no leading zeros in numeric parts, no empty prerelease or build identifier. */
const SEMANTIC_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Common CLI version shape, with vendor-specific argv kept in this adapter table. */
function parseInstalledVersion(output) {
  const matches = [...output.matchAll(/(?:^|\s)v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?=\s|$)/g)];
  return matches.length === 1 && matches[0][1].length <= MAX_AGENT_VERSION_LENGTH ? matches[0][1] : null;
}

/** True when `"agentVersion"` is a key of the top-level object more than once; JSON.parse would keep the last silently. */
function repeatsAgentVersionKey(line) {
  // The line is already valid JSON, so the scan only tracks strings, containers and where a key may stand.
  const containers = [];
  let expectKey = false;
  let seen = 0;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    switch (char) {
      case '"': {
        let end = at + 1;
        while (line[end] !== '"') end += line[end] === '\\' ? 2 : 1;
        if (containers.at(-1) === '{' && expectKey) {
          expectKey = false;
          if (containers.length === 1 && JSON.parse(line.slice(at, end + 1)) === 'agentVersion') seen += 1;
        }
        at = end;

        break;
      }
      case '{':
      case '[': {
        containers.push(char);
        expectKey = char === '{';

        break;
      }
      case '}':
      case ']': {
        containers.pop();
        expectKey = false;

        break;
      }
      case ',': {
        expectKey = containers.at(-1) === '{';

        break;
      }
      // No default
    }
  }
  return seen > 1;
}

/** A custom command's keyed version response: one line of JSON whose `agentVersion` is a semantic version, or null. */
function parseCustomAgentVersion(output) {
  const line = output.replace(/\r?\n$/, '');
  if (line.length === 0 || /[\r\n]/.test(line)) return null;
  let response;
  try {
    response = JSON.parse(line);
  } catch {
    return null;
  }
  const version = response !== null && typeof response === 'object' && !Array.isArray(response) ? response.agentVersion : undefined;
  if (typeof version !== 'string' || version.length > MAX_AGENT_VERSION_LENGTH || !SEMANTIC_VERSION.test(version)) return null;
  return repeatsAgentVersionKey(line) ? null : version;
}

/**
 * The model ID a run resolved to, read off the agent's structured answer.
 *
 * `--model sonnet` is an alias; the claude JSON answer names the model IDs that
 * served the run in `modelUsage`, which is what a score should be tied to. More
 * than one ID (a worker subagent on another model) is listed, most output first.
 * Returns null when the answer is not that JSON or names no model, and the caller
 * keeps the configured value.
 *
 * @param {string} agent - Adapter key.
 * @param {string} stdout - What the agent printed.
 * @returns {string|null}
 */
function resolvedModelFromAnswer(agent, stdout) {
  if (agent !== 'claude') return null;
  let usage;
  try {
    usage = JSON.parse(stdout)?.modelUsage;
  } catch {
    return null;
  }
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const outputTokens = (entry) => (Number.isFinite(entry?.outputTokens) ? entry.outputTokens : 0);
  const models = Object.keys(usage)
    .filter((model) => model.length > 0)
    .sort((left, right) => outputTokens(usage[right]) - outputTokens(usage[left]) || left.localeCompare(right));
  return models.length > 0 ? models.join(', ') : null;
}

/** What the agent said: the `result` of a claude JSON answer, or the raw output when it is not one. */
function agentAnswerText(agent, stdout) {
  if (agent !== 'claude') return stdout;
  try {
    const result = JSON.parse(stdout)?.result;
    return typeof result === 'string' ? result : stdout;
  } catch {
    return stdout;
  }
}

/** Turn a built-in CLI's structured answer into its reply and a complete usage report, when available. */
function agentReplyAndUsage(agent, stdout, stderr) {
  if (agent === 'claude') {
    let result;
    try {
      result = JSON.parse(stdout);
    } catch {
      throw new Error('claude returned malformed JSON while usage reporting was enabled');
    }
    if (typeof result?.result !== 'string') throw new Error('claude JSON report has no answer text');
    const usage = result.usage;
    const cost = result.total_cost_usd;
    if (usage === undefined && cost === undefined) return { stdout: result.result, usage: null };
    if (usage === undefined || cost === undefined) throw new Error('claude JSON report has incomplete token or cost usage');
    const inputTokens = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
    const outputTokens = usage.output_tokens;
    return {
      stdout: result.result,
      usage: validateUsage(
        {
          inputTokens,
          outputTokens,
          costUsd: typeof cost === 'number' ? decimalNumber(cost, 'claude usage report costUsd') : String(cost),
        },
        'claude usage report',
      ),
    };
  }
  if (agent === 'codex') {
    let answer = '';
    let usage = null;
    for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        throw new Error('codex returned malformed JSONL while usage reporting was enabled');
      }
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text ?? answer;
      if (event.type === 'turn.completed') {
        const reported = event.usage;
        if (reported?.input_tokens !== undefined || reported?.output_tokens !== undefined || event.cost_usd !== undefined) {
          if (reported?.input_tokens === undefined || reported?.output_tokens === undefined || event.cost_usd === undefined) {
            // Current codex CLI reports tokens but no cost. A partial report has no neutral meaning.
            usage = null;
          } else {
            usage = validateUsage(
              { inputTokens: reported.input_tokens, outputTokens: reported.output_tokens, costUsd: String(event.cost_usd) },
              'codex usage report',
            );
          }
        }
      }
    }
    return { stdout: answer, usage };
  }
  return { stdout, usage: parseUsageReport(stderr, `${agent} agent`) };
}

/**
 * The model a run will actually use: one passthrough declaration, the explicit
 * --model value, or the adapter's pinned default in that precedence order.
 *
 * @param {string} agent - Adapter key.
 * @param {string} [model] - Explicit --model value.
 * @param {string[]} [extra] - Vendor passthrough argv that may declare a model.
 * @returns {string|null} Resolved model, or null for an unknown adapter.
 */
function resolveModel(agent, model, extra = []) {
  const adapter = AGENT_ADAPTERS[agent];
  if (!adapter) {
    return null;
  }
  if (adapter.modelFlags.length === 0) {
    if (model !== undefined && model !== null) {
      throw modelArgumentError(
        'MODEL_UNSUPPORTED',
        `--model is not supported by the ${agent} adapter; pass the runner's model flag with --agent-arg.`,
      );
    }
    return null;
  }
  const hasExplicitModel = model !== undefined && model !== null;
  const passthroughModel = modelFromArgs(adapter.modelFlags, extra);
  if (hasExplicitModel && passthroughModel) {
    throw modelArgumentError(
      'MODEL_ARG_CONFLICT',
      `Model is set by both --model (${JSON.stringify(model)}) and passthrough argv (${JSON.stringify(
        passthroughModel,
      )}); provide exactly one model source.`,
    );
  }
  return passthroughModel || (hasExplicitModel ? validateModelValue(model, '--model') : adapter.defaultModel);
}

/**
 * The passthrough arguments a bridged run refuses: each one that is, or sets with `=`, a flag the
 * adapter's bridged argv locks, since a later flag would reopen tools, servers or settings the
 * bridge's sealing closed.
 *
 * @param {string} agent - Adapter key.
 * @param {string[]} [extra] - Passthrough argv.
 * @returns {string[]} The offending arguments, empty when none.
 */
function bridgedArgsRefused(agent, extra = []) {
  const locked = AGENT_ADAPTERS[agent]?.bridgeLockedFlags ?? [];
  return extra.filter((arg) => locked.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
}

/** Capture keeps partial native telemetry and parse errors without discarding raw streams. */
function agentCaptureTelemetry(agent, stdout, stderr) {
  let parsed = { stdout: agentAnswerText(agent, stdout), usage: null };
  const errors = [];
  try {
    parsed = agentReplyAndUsage(agent, stdout, stderr);
  } catch (error) {
    errors.push(error.message);
    // Preserve independently present fields; absent or invalid money stays unknown.
    try {
      const report = agent === 'claude' ? JSON.parse(stdout) : null;
      const usage = report?.usage;
      if (usage) {
        parsed.usage = {};
        const input = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        if (Number.isFinite(input) && input >= 0) parsed.usage.inputTokens = input;
        if (Number.isFinite(usage.output_tokens) && usage.output_tokens >= 0) parsed.usage.outputTokens = usage.output_tokens;
      }
      if (Number.isFinite(report?.total_cost_usd) && report.total_cost_usd >= 0) (parsed.usage ??= {}).costUsd = report.total_cost_usd;
    } catch {
      // Raw streams and parsing errors remain available even for malformed reports.
    }
  }
  if (agent === 'codex' && parsed.usage === null) {
    for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
      try {
        const event = JSON.parse(line);
        if (event.type !== 'turn.completed') continue;
        const available = {};
        if (Number.isSafeInteger(event.usage?.input_tokens) && event.usage.input_tokens >= 0)
          available.inputTokens = event.usage.input_tokens;
        if (Number.isSafeInteger(event.usage?.output_tokens) && event.usage.output_tokens >= 0)
          available.outputTokens = event.usage.output_tokens;
        if (Object.keys(available).length > 0) {
          parsed.usage = available;
          errors.push('codex verified money usage is unavailable; native token fields are retained');
        }
      } catch {
        /* The raw event and any strict parsing error remain available. */
      }
    }
  }
  return { stdout: parsed.stdout, resolvedModel: resolvedModelFromAnswer(agent, stdout), appliedEffort: null, usage: parsed.usage, errors };
}

module.exports = {
  AGENT_ADAPTERS,
  AGENT_VERSION_CEILING_MS,
  AGENT_VERSION_TIMEOUT_MS,
  agentReplyAndUsage,
  agentCaptureTelemetry,
  resolvedModelFromAnswer,
  agentAnswerText,
  bridgedArgsRefused,
  DEFAULT_CAPABILITIES,
  RUNNER_CAPABILITIES,
  TOOLS,
  claudeTools,
  codexSandbox,
  resolveModel,
  modelFromArgs,
  observeAgentVersion,
  strongestCapability,
  validateModelValue,
};
