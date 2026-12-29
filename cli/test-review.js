#!/usr/bin/env node
/**
 * tea-test-review — headless runner for the bmad-tea-test-review skill.
 *
 * Runs the review skill shipped in this package (or, with --project-skill, the
 * copy a consuming project vendored), splits the PR diff into
 * the test files to review and the rest of the change to read as context,
 * builds a headless prompt that bypasses the skill's interactive menu, spawns
 * the agent with the prompt on stdin (optionally under filesystem isolation),
 * and parses the strict-schema test-review.md into a JSON verdict with a
 * CI-friendly exit code.
 *
 * The context set takes no configuration: if the story is in the PR it is in
 * the diff. The report must publish the resulting Context Basis, so an Approve
 * reached without requirements says so on its face.
 *
 * Exit codes: 0 pass/skip (or a verdict failure waived with --waive), 1 review
 * verdict fail (or a skip with --fail-on-skip / a deletions-only diff),
 * 2 environment/config error, 3 agent, parse, or report-artifact failure. A
 * waiver never applies to exit 2 or 3: infrastructure failures are never
 * waivable.
 *
 * The payload shapes are declared as VERDICT_KEYS and SKIP_KEYS and exported,
 * because this repository's own test-review contract states the verdict's key
 * set and types and had no way to check that claim against this file.
 *
 * Usage:
 *   tea-test-review --base origin/main --agent claude --json test-review.json
 *   tea-test-review --agent none --files x.spec.ts   # print prompt bundle only
 */

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Command } = require('commander');

const { resolveSkill, resolvePackagedSkill } = require('./lib/resolve-skill');
const { assertAgentReady } = require('./lib/agent-presence');
const { resolvePrBaseRef, parseRepository, tokenFromEnv } = require('./lib/github-api');
const { createPublisher, resolveTarget, workflowRunUrl, readEventPayload, DEFAULT_CHECK_NAME } = require('./lib/github-publisher');
const { renderComment, renderCheck, renderSummary, looksLikeVerdict, contradiction } = require('./lib/render');
const {
  getChangedFiles,
  getChangedTestFiles,
  getContextFiles,
  getUnscorableTestArtifacts,
  getForcedUnscorableCandidates,
  getDeletedTestFiles,
  contextBasisFor,
  isTestFile,
  assertSafePaths,
  registerExtraTestPattern,
} = require('./lib/changed-tests');
const { buildPrompt } = require('./lib/build-prompt');
const {
  parseReport,
  normalizeReportScore,
  deriveRecommendation,
  effectiveScoreFor,
  verdictRuleFor,
  verdictFor,
  scoreFails,
  rawScoreForViolations,
  findingBlockSpans,
  assessmentForRecommendation,
  PARSED_VERDICT_KEYS,
} = require('./lib/parse-report');
const { getDiffEvidence, applyFindingProvenance, subtractCounts } = require('./lib/diff-evidence');
const { scopeReportToPullRequest, restateVerdictLines } = require('./lib/pr-scope-report');
const {
  stripResumeState,
  stampReviewer,
  presentCriteriaRows,
  tidyProseSections,
  firstThatAgrees,
  renderPullRequestGate,
} = require('./lib/report-presentation');
const { computeConventionBaseline, listGitTrackedFiles } = require('./lib/convention-baseline');
const { createSurfaceDetector, usesMobilewright } = require('./lib/mobilewright');
const { loadRegistryRowSeverities } = require('./lib/registry-rows');
const { runAgent } = require('./lib/run-agent');
const { neutralizeWorkflowCommands } = require('./lib/safe-log');
const { AGENT_ADAPTERS, resolveModel, resolvedModelFromAnswer, agentAnswerText } = require('./lib/agent-adapters');
const { withIsolation, selectBackend, noBackendReason, recoverInterruptedLock } = require('./lib/isolate');
const { resolveTeaConfig, PACT_MCP_VALUES, EXECUTION_MODE_VALUES } = require('./lib/resolve-tea-config');
const { RUBRIC_VERSION, TEA_CLI_VERSION, buildReviewProvenance, skillRubricVersion } = require('./lib/review-provenance');
const { validInterval } = require('./lib/heartbeat');

const HEARTBEAT_SCRIPT = path.join(__dirname, 'lib', 'heartbeat.js');
const DEFAULT_HEARTBEAT_SECONDS = 15;

/** The heartbeat interval TEA_TEST_REVIEW_HEARTBEAT_SECONDS asks for, or the default when it is unset or out of range. */
function heartbeatSecondsFrom(env) {
  const requested = Number(env.TEA_TEST_REVIEW_HEARTBEAT_SECONDS);
  return env.TEA_TEST_REVIEW_HEARTBEAT_SECONDS !== undefined && validInterval(requested) ? requested : DEFAULT_HEARTBEAT_SECONDS;
}

const EXIT = {
  PASS: 0,
  VERDICT_FAIL: 1,
  ENV_ERROR: 2,
  AGENT_OR_PARSE_ERROR: 3,
};

const AGENTS = new Set([...Object.keys(AGENT_ADAPTERS), 'none']);
const SCOPES = new Set(['single', 'directory', 'suite']);
const FAIL_ON_LEVELS = new Set(['request-changes', 'block']);
const GATE_ON_MODES = new Set(['introduced', 'all']);
const MAX_RETRIES = 5;
const DEFAULT_TIMEOUT_MS = 1_800_000; // 30 minutes: the ceiling, and the value for a large review set
// Nothing bounds how many turns the agent takes, and no supported vendor CLI
// offers a turn cap (claude 2.1.266 has --max-budget-usd and no --max-turns;
// codex exec has neither). The wall clock is the only vendor-agnostic bound, so
// it scales with the one thing that legitimately makes a review longer: how many
// files are in it. A flat 30 minutes let a one-file review spin for half an hour
// before anyone found out.
//
// The allowances below are deliberately generous. This clock has to end a stuck
// run on a CI runner of unknown speed, and the file count is a coarse proxy: it
// says nothing about how large those files are, how much context travelled with
// them, or that four parallel workers each open the review set independently
// where one sequential parent opened it once. The base sits well above the
// longest one-file review observed locally, which ran about 12 minutes, so a
// coarse proxy spends margin, and --timeout-ms still overrides all of it.
const TIMEOUT_BASE_MS = 1_200_000; // 20 minutes before the per-file allowance
const TIMEOUT_PER_FILE_MS = 120_000; // 2 minutes per reviewed file

/**
 * Default agent wall-clock timeout for a review set of this size.
 *
 * @param {number} reviewFileCount - Files in the authoritative review set.
 * @returns {number} Timeout in ms, never above DEFAULT_TIMEOUT_MS.
 */
function defaultTimeoutMs(reviewFileCount) {
  return Math.min(DEFAULT_TIMEOUT_MS, TIMEOUT_BASE_MS + TIMEOUT_PER_FILE_MS * Math.max(0, reviewFileCount));
}
const ENV_PASS_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const AGENT_OUTPUT_TAIL_LINES = 20;
const AGENT_OUTPUT_TAIL_CHARS = 8000;

// The adapter a run uses when --agent is not given. Named because
// tools/generate-contracts.js supplies it on the contract's sensitivity-witness
// legs, and a leg has to be a request this CLI could actually be handed.
const DEFAULT_AGENT = 'claude';

/**
 * Every key the verdict payload can carry, with the JSON type of each.
 *
 * This composes what parseReport contributes with the wrapper metadata, the
 * delta-gate fields, the CLI-computed diagnostics, and waiver metadata.
 * tools/generate-contracts.js derives
 * test-review.contract.json's response descriptor from it, so the contract's
 * requiredKeys, permittedKeys and types are read off the CLI. The transcription
 * they replaced permitted fifteen keys against the twenty-two named here.
 *
 * `model` is typed `null` ("declared, type not stated") because an adapter with
 * no model flag resolves no model and the key carries null on those runs, so no
 * single JSON type is true for it.
 */
const VERDICT_KEYS = {
  always: {
    report: 'string',
    files: 'array',
    agent: 'string',
    model: null,
    reviewMode: 'string',
    gateOn: 'string',
    gatingQualityScore: 'number',
    gatingViolations: 'object',
    reviewProvenance: 'object',
    ...PARSED_VERDICT_KEYS.always,
  },
  conditional: {
    ...PARSED_VERDICT_KEYS.conditional,
    unscorableTestArtifacts: 'array',
    gateFailures: 'array',
    waived: 'boolean',
    waiveReason: 'string',
    waiveUntil: 'string',
  },
};

/**
 * Every key the skip payload can carry.
 *
 * A skip is a different shape from a verdict: no agent ran, so it states a null
 * recommendation and score and carries none of the fields a review produces. It
 * is deliberately excluded from the contract's response descriptor, because one
 * descriptor covering both shapes could only declare the union, and a union
 * whose recommendation and score are sometimes null asserts nothing about the
 * verdict the contract exists to check. Declared and asserted here so the
 * exclusion stays a tracked decision.
 */
const SKIP_KEYS = {
  always: {
    skipped: 'boolean',
    reason: 'string',
    recommendation: null,
    qualityScore: null,
    files: 'array',
    contextBasis: 'string',
    contextFiles: 'array',
    gateOn: 'string',
    reviewProvenance: 'object',
  },
  conditional: {
    unscorableTestArtifacts: 'array',
    deletedFiles: 'array',
    waived: 'boolean',
    waiveReason: 'string',
    waiveUntil: 'string',
  },
};

/**
 * Refuse to publish a payload whose keys disagree with its declaration.
 *
 * The contract's descriptor is generated from these constants, so an undeclared
 * key would ship a verdict the published contract forbids, and a declared
 * `always` key gone missing would ship one the contract's requiredKeys demand.
 * Both are code defects rather than report content, so this throws instead of
 * routing through an exit code.
 */
function assertDeclaredKeys(payload, declaration, label) {
  for (const key of Object.keys(declaration.always)) {
    if (!Object.hasOwn(payload, key)) {
      throw new Error(`tea-test-review: the ${label} payload is missing declared key "${key}"`);
    }
  }
  for (const key of Object.keys(payload)) {
    if (!Object.hasOwn(declaration.always, key) && !Object.hasOwn(declaration.conditional, key)) {
      throw new Error(`tea-test-review: the ${label} payload carries "${key}", which its key declaration does not name`);
    }
  }
  return payload;
}

/**
 * A run that ends with an exit code and a message. Thrown rather than exited on, so the finalize
 * step (the comment file, the check run, the PR comment) still sees every outcome, including the
 * environment and agent failures that never produce a verdict.
 */
class CliExit extends Error {
  constructor(exitCode, message) {
    super(message);
    this.name = 'CliExit';
    this.exitCode = exitCode;
  }
}

function fail(exitCode, message) {
  throw new CliExit(exitCode, message);
}

function collect(value, previous) {
  return [...previous, value];
}

/**
 * Keep the pre-multi-vendor passthrough spelling working while exposing the
 * generic name as the only documented interface. Normalizing argv before
 * Commander parses it preserves the exact order when old and new spellings
 * are mixed, which matters for paired vendor arguments such as `-c value`.
 *
 * @param {string[]} argv - Process argv.
 * @returns {{ argv: string[], usedDeprecatedAlias: boolean }}
 */
function normalizeAgentArgAliases(argv) {
  let usedDeprecatedAlias = false;
  const normalized = argv.map((arg) => {
    if (arg === '--claude-arg') {
      usedDeprecatedAlias = true;
      return '--agent-arg';
    }
    if (arg.startsWith('--claude-arg=')) {
      usedDeprecatedAlias = true;
      return `--agent-arg=${arg.slice('--claude-arg='.length)}`;
    }
    return arg;
  });
  return { argv: normalized, usedDeprecatedAlias };
}

function boundedAgentOutputTail(value) {
  const byLines = String(value || '')
    .trim()
    .split(/\r?\n/)
    .slice(-AGENT_OUTPUT_TAIL_LINES)
    .join('\n');
  const tail = byLines.length > AGENT_OUTPUT_TAIL_CHARS ? byLines.slice(-AGENT_OUTPUT_TAIL_CHARS) : byLines;
  return neutralizeWorkflowCommands(tail);
}

function printMissingReportDiagnostics(agentResult, agent) {
  for (const [label, value] of [
    ['stdout', agentResult && agentAnswerText(agent, agentResult.stdout)],
    ['stderr', agentResult && agentResult.stderr],
  ]) {
    const tail = boundedAgentOutputTail(value);
    if (tail) {
      console.error(`Agent ${label} before missing report (bounded tail):\n${tail}`);
    }
  }
}

function printAgentFailureDiagnostics(error, agent) {
  const tail = boundedAgentOutputTail(agentAnswerText(agent, error.stdout));
  if (tail) console.error(`Agent stdout on failure (bounded tail):\n${tail}`);
}

/**
 * Validate a --waive-until value: it must be a real calendar date in YYYY-MM-DD
 * form, strictly after the local today (day granularity, local timezone).
 *
 * @param {string} value - The --waive-until option value.
 * @returns {string|null} The trimmed date string when valid, else null.
 */
function parseWaiveUntil(value) {
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null; // rolled over (e.g. 2026-02-30): not a real calendar date
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return date.getTime() > today.getTime() ? trimmed : null;
}

function writeJsonFile(jsonPath, payload) {
  try {
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch (error) {
    fail(EXIT.ENV_ERROR, `Failed to write JSON verdict to ${jsonPath}: ${error.message}`);
  }
}

function reportArtifactFailure(action, artifactPath, cause) {
  const error = new Error(`Failed to ${action} report artifact ${artifactPath}: ${cause.message}`);
  error.code = 'REPORT_ARTIFACT';
  return error;
}

function reportTemporaryPath(artifactPath) {
  return path.join(path.dirname(artifactPath), `.${path.basename(artifactPath)}.${randomUUID()}.tmp`);
}

function replaceReportArtifact(artifactPath, temporaryPath, writeTemporary) {
  let temporaryReady = false;
  try {
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    writeTemporary(temporaryPath);
    temporaryReady = true;
    fs.renameSync(temporaryPath, artifactPath);
  } catch (error) {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {
      // Preserve the artifact error that caused the failure.
    }
    throw reportArtifactFailure(temporaryReady ? 'replace' : 'prepare', artifactPath, error);
  }
}

function copyReportArtifact(sourcePath, artifactPath, temporaryPath) {
  replaceReportArtifact(artifactPath, temporaryPath, (temporary) => {
    fs.copyFileSync(sourcePath, temporary);
  });
}

function writeReportArtifact(artifactPath, temporaryPath, content) {
  replaceReportArtifact(artifactPath, temporaryPath, (temporary) => {
    fs.writeFileSync(temporary, content, 'utf8');
  });
}

/**
 * Put the review mode in the report, whatever the agent wrote. The mode is a fact
 * of the invocation, so the CLI states it: it replaces the template's old
 * "Review Scope" line, or an agent-written "Review Mode" line, and adds the line
 * above the Executive Summary when neither is there.
 */
function stampReviewMode(report, reviewMode) {
  const line = `**Review Mode**: ${reviewMode}`;
  const existing = /^[ \t]*\*\*Review (?:Scope|Mode)\*\*:[^\r\n]*(\r?)$/;
  const lines = report.split('\n');
  const first = lines.findIndex((entry) => existing.test(entry));
  if (first !== -1) {
    // One mode line: the first is restated, any later Review Scope or Review Mode line goes.
    return lines
      .flatMap((entry, index) => {
        if (index === first) return [entry.replace(existing, `${line}$1`)];
        return existing.test(entry) ? [] : [entry];
      })
      .join('\n');
  }
  const summary = /^## Executive Summary[ \t]*$/m.exec(report);
  return summary ? `${report.slice(0, summary.index)}${line}\n\n${report.slice(summary.index)}` : `${report.trimEnd()}\n\n${line}\n`;
}

/** Per finding block, the end of a `path:4-8` Location range, or null. */
function locationEnds(report, spans) {
  const lines = report.split('\n');
  return spans.map((span) => {
    for (let index = span.start; index < span.end; index += 1) {
      if (!/^\*\*Location:?\*\*/.test(lines[index])) continue;
      const range = /:(\d+)\s*[-–]\s*(\d+)/.exec(lines[index]);
      return range ? Number.parseInt(range[2], 10) : null;
    }
    return null;
  });
}

/** The exact line count of each review file, so the report states no count it only estimated. */
function fileStatsFor(projectRoot, files) {
  const stats = {};
  for (const file of files) {
    try {
      const text = fs.readFileSync(path.join(projectRoot, file), 'utf8');
      stats[file] = text === '' ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length;
    } catch {
      // A file the CLI cannot read has no count to state.
    }
  }
  return stats;
}

/** The changed ranges of each review file as the prompt states them: "7" or "10-14". */
function changedLinesForPrompt(diffEvidence) {
  const entries = (evidence) => [
    ...evidence.changedRanges.map((range) => (range.start === range.end ? String(range.start) : `${range.start}-${range.end}`)),
    ...evidence.deletedAfter.map((line) => `deleted-after:${line}`),
  ];
  return Object.fromEntries([
    ...[...diffEvidence].map(([file, evidence]) => [file, entries(evidence)]),
    ...[...(diffEvidence.contexts ?? [])].map(([file, evidence]) => [file, entries(evidence)]),
  ]);
}

/** Case-folded where the filesystem usually is, so `R.md` and `r.md` are one file there. */
function foldPath(file) {
  return process.platform === 'linux' ? file : file.toLowerCase();
}

/**
 * What a command line states, read the way the parser reads it, for a line the parser refused.
 * An option that takes a value consumes the next token as that value, whatever it looks like, so
 * `--focus --pr=99` states a focus and no pull request; reading the line with a plain token scan
 * would let a value steer the broken gate onto another pull request. Nothing after `--` is a flag.
 * The last occurrence wins, as it does when the parser accepts the line.
 *
 * @param {string[]} argv
 * @param {import('commander').Command} program - Declares which options take a value.
 * @returns {Map<string, string|true|null>} Long name to its value; true for a switch, null for a
 *   value-taking option given without one.
 */
function statedFlags(argv, program) {
  const declared = new Map(program.options.filter((option) => option.long).map((option) => [option.long, option]));
  const stated = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--') {
      break;
    }
    if (!token.startsWith('--')) {
      continue;
    }
    const equals = token.indexOf('=');
    const name = equals === -1 ? token : token.slice(0, equals);
    const option = declared.get(name);
    if (!option) {
      continue;
    }
    if (!option.required && !option.optional) {
      // A switch takes no value: `--github=false` is an unknown option to the parser, not --github.
      if (equals === -1) {
        stated.set(name, true);
      }
    } else if (equals === -1) {
      stated.set(name, argv[index + 1] ?? null);
      index += 1;
    } else {
      stated.set(name, token.slice(equals + 1));
    }
  }
  return stated;
}

/** A value of `--publish-as` the comment marker can carry as it is: it keeps to the marker's alphabet. */
const PUBLISH_TAG = /^[A-Za-z0-9][\w.-]*$/;

/**
 * The identity a run publishes under: the tag on its comment marker and in its "running on" text.
 * An unusable stated identity (a typo'd --agent, a --publish-as the marker cannot carry, or one
 * given without a value) is `unknown`, never `claude`: publishing as another reviewer would
 * overwrite that reviewer's real comment, and adopt its live check run.
 */
function reviewerTag(agent, publishAs) {
  if (publishAs !== undefined) {
    return typeof publishAs === 'string' && PUBLISH_TAG.test(publishAs.trim()) ? publishAs.trim() : 'unknown';
  }
  if (agent === undefined) {
    return DEFAULT_AGENT;
  }
  return AGENTS.has(agent) ? agent : 'unknown';
}

/**
 * Open the GitHub publisher from whatever the command line states, before anything is validated.
 * A bad flag, an absent agent or an unreadable skill is exactly a failure the pull request should
 * show as a broken gate, so the publisher must exist for those exits too. It reads each value
 * leniently: one it cannot use falls back to its default here, and the validation that follows
 * still refuses it with exit 2. A stated but unusable --pr or --check-name never falls back to
 * another pull request's or another job's check run. Publishing never changes an exit code.
 *
 * @param {object} session - Receives the publisher on its surface.
 * @param {object} raw - The flags as written, undefined when not stated: github, repo, pr,
 *   checkName, checkRun, prComment, headSha, agent, publishAs.
 */
async function openPublisher(session, raw) {
  if (!raw.github) {
    return;
  }
  const trimmed = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
  const usablePr = /^0*[1-9]\d*$/.test(String(raw.pr ?? '').trim());
  // undefined lets the event name the pull request; null says the flag was stated and is no pull request.
  const prNumber = raw.pr === undefined ? undefined : usablePr ? Number.parseInt(raw.pr, 10) : null;
  const headSha = /^[0-9a-f]{7,64}$/i.test(String(raw.headSha ?? '').trim()) ? raw.headSha.trim() : undefined;
  // A blank --check-name would publish under the default name and adopt a live run of another job.
  const blankCheckName = raw.checkName !== undefined && trimmed(raw.checkName) === undefined;
  const agent = reviewerTag(raw.agent, raw.publishAs);
  session.surface.agent = agent;
  session.prCache = new Map();
  try {
    session.surface.publisher = createPublisher({
      // A stated --repo that is blank reaches resolveTarget as '', which it refuses, not as the environment's repository.
      target: resolveTarget({
        repo: raw.repo === undefined ? undefined : String(raw.repo).trim(),
        prNumber,
        runUrl: session.surface.runUrl,
      }),
      agent,
      checkName: trimmed(raw.checkName) ?? DEFAULT_CHECK_NAME,
      comment: raw.prComment,
      checkRun: raw.checkRun && !blankCheckName,
      headSha,
      artifactName: session.surface.artifactName,
      cache: session.prCache,
    });
    await session.surface.publisher.begin();
  } catch (error) {
    console.error(`tea-test-review WARNING: could not open the GitHub publisher: ${error.message}`);
  }
}

/**
 * The comment file path, or undefined when it would overwrite the report or the verdict. Compared
 * case-insensitively where the filesystem usually is, so `R.md` and `r.md` are one file there.
 */
function safeCommentOut(options, commentOut, protectedPaths) {
  if (typeof commentOut !== 'string') {
    return;
  }
  const root = fs.existsSync(options.projectRoot) ? path.resolve(options.projectRoot) : process.cwd();
  const fold = foldPath;
  const target = fold(path.resolve(root, commentOut));
  return protectedPaths.some((file) => typeof file === 'string' && fold(path.resolve(root, file)) === target) ? undefined : commentOut;
}

async function runReview(session) {
  const program = new Command();

  program
    .name('tea-test-review')
    .version(TEA_CLI_VERSION)
    .description(
      "Headless runner for the bmad-tea-test-review skill: scopes the review to the PR's changed test files, reads the rest of the diff as context, and emits a JSON verdict with CI-friendly exit codes. `tea-test-review render --help` renders a verdict into the comment, check-run and summary text.",
    )
    .option(
      '--base <ref>',
      'git base ref used to diff changed files (default: origin/main, or the pull request base with --pr)',
      'origin/main',
    )
    .option(
      '--pr <number>',
      'pull request number. When --base is not given, resolve its base branch through the GitHub API (needs GITHUB_TOKEN and GITHUB_REPOSITORY or --repo; GITHUB_API_URL for GitHub Enterprise); a failed lookup exits 2 and --base bypasses it. With --github it is also the pull request that is published to',
    )
    .option('--repo <owner/name>', 'repository for --pr and --github (default: GITHUB_REPOSITORY)')
    .option(
      '--comment-out <file>',
      'also write the pull-request comment, rendered from the final verdict (or from the failure when there is none), to this file',
    )
    .option('--run-url <url>', 'link to this CI run, shown in the comment (default: built from the GITHUB_* variables)')
    .option(
      '--artifact-name <name>',
      'name of the artifact the CI job uploads the report and verdict to; the comment names it as available once the upload step has finished. Without it the comment promises no artifact',
    )
    .option(
      '--github',
      'publish to GitHub: open a check run before the review, close it with the verdict, and upsert one pull-request comment. Repository, pull request, token and API URL come from flags and the GITHUB_* variables. Failures are warnings and never change the exit code',
    )
    .option(
      '--head-sha <sha>',
      'pull request head commit: the check run attaches to it and the comment shows it (default: the event payload, then the GitHub API). Needs --github or --comment-out',
    )
    .option('--check-name <name>', `check run name; branch protection matches it exactly (default: ${DEFAULT_CHECK_NAME})`)
    .option(
      '--publish-as <tag>',
      'tag the pull-request comment marker and the check run\'s "running on" text with this instead of the agent, so a custom vendor run as `--agent claude --agent-cmd X` keeps a comment of its own (default: the agent). Needs --github or --comment-out',
    )
    .option('--no-check-run', 'with --github, publish the comment only')
    .option('--no-pr-comment', 'with --github, publish the check run only')
    .option(
      '--retries <n>',
      'extra attempts after an agent or report-parse failure (exit 3), clearing the report and verdict between attempts; exit 1 and 2 are never retried (default: 1 when CI is set, else 0)',
    )
    .option(
      '--files <list>',
      'file list used verbatim as the review set; repeatable and comma-separated (skips git diff and the test-file filter)',
      collect,
      [],
    )
    .option(
      '--scope <scope>',
      'review_scope override passed to the skill (single|directory|suite); default derives from the review set size (single for one file, directory otherwise)',
    )
    .option('--test-dir <dir>', 'test directory hint passed to the skill', 'tests')
    .option(
      '--focus <text>',
      'requester focus note handed to the reviewer verbatim (e.g. the text after an @mention that triggered the run); may raise scrutiny, never waives findings, and is quoted as a **Focus**: line in the report',
    )
    .option(
      '--test-glob <substring-or-regex>',
      'extra test-file matcher appended to the built-in rules: a plain substring or a /regex/ matched against the repo-relative path (repeatable)',
      collect,
      [],
    )
    .option('--project-root <dir>', 'consuming project root', process.cwd())
    .option(
      '--skill-root <path>',
      'explicit trusted skill root (directory containing SKILL.md); skips both the packaged skill and the install probe. When it resolves outside --project-root the control-plane guard is moot: the PR diff cannot touch a reviewer that lives outside the checkout',
    )
    .option(
      '--project-skill',
      'review with the skill installed in --project-root (probes .claude/skills, .agents/skills, skills, _bmad) instead of the one shipped in this package; the control-plane guard applies to it, because the PR under review can edit that copy',
    )
    .option('--output <file>', 'report path the agent must write', 'test-review.md')
    .option('--json <file>', 'also write the verdict JSON to this file')
    .option(
      '--agent <agent>',
      `review executor: ${[...Object.keys(AGENT_ADAPTERS), 'none'].join('|')} (none prints the prompt bundle only)`,
      DEFAULT_AGENT,
    )
    .option(
      '--model <model>',
      `model the review agent runs on, overriding whatever the vendor CLI would resolve from its own config (pinned defaults: ${Object.entries(
        AGENT_ADAPTERS,
      )
        .filter(([, adapter]) => adapter.defaultModel)
        .map(([name, adapter]) => `${name}=${adapter.defaultModel}`)
        .join(', ')})`,
    )
    .option(
      '--agent-cmd <path>',
      'override the selected adapter executable; required with --agent custom for any stdin-driven headless CLI',
    )
    .option('--agent-arg <arg>', 'extra argument appended to the selected agent CLI argv (repeatable)', collect, [])
    .option(
      '--env-pass <NAME>',
      'environment variable name allowed through to the agent beyond the minimal default set (repeatable)',
      collect,
      [],
    )
    .option(
      '--timeout-ms <n>',
      'agent wall-clock timeout in milliseconds (SIGTERM on expiry); default scales with the review set, 20 min plus 2 min per file, capped at 30 min',
    )
    .option('--min-score <n>', 'verdict fails when the report quality score is below n (integer 0-100)')
    .option('--max-critical <n>', 'verdict fails when the report declares more than n Critical violations (integer; default: no cap)')
    .option('--min-files <n>', 'verdict fails when the report reviews fewer than n files (integer)', '1')
    .option('--fail-on <level>', 'weakest recommendation that fails CI: request-changes or block', 'request-changes')
    .option(
      '--gate-on <mode>',
      'findings that affect the verdict: introduced or all (default: introduced for git-diff PR reviews, all with --files)',
    )
    .option('--fail-on-skip', 'exit 1 instead of 0 when the review is skipped (no changed test files)')
    .option(
      '--waive <reason>',
      'waive any verdict-fail outcome (exit 0 instead of 1) and record this reason in the verdict payload; requires --waive-until. Exit 2/3 (environment, agent, or parse failures) are NEVER waivable',
    )
    .option(
      '--waive-until <YYYY-MM-DD>',
      'expiry for --waive; must be a real calendar date strictly in the future (compared at day granularity against the local date)',
    )
    .option('--isolate', 'run the agent under filesystem isolation (sandbox-exec, bwrap, or chmod fallback)')
    .option('--no-isolate', 'disable filesystem isolation (default: isolated when CI is set, otherwise off)')
    .option(
      '--use-playwright-utils',
      'force tea_use_playwright_utils on, overriding the resolved [modules.tea] value (default when nothing states it: true)',
    )
    .option('--no-use-playwright-utils', 'force tea_use_playwright_utils off, overriding the resolved [modules.tea] value')
    .option(
      '--use-pactjs-utils',
      'force tea_use_pactjs_utils on, overriding the resolved [modules.tea] value (default when nothing states it: true)',
    )
    .option('--no-use-pactjs-utils', 'force tea_use_pactjs_utils off, overriding the resolved [modules.tea] value')
    .option(
      '--pact-mcp <mode>',
      `force tea_pact_mcp, overriding the resolved [modules.tea] value (${PACT_MCP_VALUES.join('|')}; default: mcp)`,
    )
    .option(
      '--execution-mode <mode>',
      `force tea_execution_mode, overriding the resolved [modules.tea] value (${EXECUTION_MODE_VALUES.join('|')}; default: auto)`,
    )
    .option('--capability-probe', 'force tea_capability_probe on, overriding the resolved [modules.tea] value (default: true)')
    .option('--no-capability-probe', 'force tea_capability_probe off, so the requested execution mode is honored strictly');

  program.exitOverride();
  const normalizedArgv = normalizeAgentArgAliases(process.argv);
  if (normalizedArgv.usedDeprecatedAlias) {
    console.error('tea-test-review: --claude-arg is deprecated; use --agent-arg.');
  }
  try {
    program.parse(normalizedArgv.argv);
  } catch (error) {
    // --help/--version print their output and throw with exitCode 0.
    if (error.exitCode === 0) {
      return EXIT.PASS;
    }
    // A flag commander refused still owes the surfaces: the comment file and, with --github, the
    // broken gate on the pull request. Read the flags that name them the way the parser reads them.
    const stated = statedFlags(normalizedArgv.argv, program);
    const text = (name) => (typeof stated.get(name) === 'string' ? stated.get(name) : undefined);
    const statedRunUrl = text('--run-url')?.trim();
    session.options = { projectRoot: text('--project-root') ?? process.cwd() };
    session.surface = {
      agent: reviewerTag(
        text('--agent') ?? (stated.has('--agent') ? null : undefined),
        stated.has('--publish-as') ? (text('--publish-as') ?? null) : undefined,
      ),
      artifactName: text('--artifact-name')?.trim() || undefined,
      runUrl: statedRunUrl && /^https?:\/\/\S+$/.test(statedRunUrl) ? statedRunUrl : workflowRunUrl() || undefined,
      commentOut: safeCommentOut(session.options, text('--comment-out'), [text('--output') ?? 'test-review.md', text('--json')]),
      publisher: null,
    };
    await openPublisher(session, {
      github: stated.get('--github') === true,
      repo: stated.has('--repo') ? (text('--repo') ?? '') : undefined,
      pr: stated.has('--pr') ? (text('--pr') ?? null) : undefined,
      checkName: stated.has('--check-name') ? (text('--check-name') ?? '') : undefined,
      checkRun: stated.get('--no-check-run') !== true,
      prComment: stated.get('--no-pr-comment') !== true,
      headSha: text('--head-sha'),
      agent: text('--agent') ?? (stated.has('--agent') ? null : undefined),
      publishAs: stated.has('--publish-as') ? (text('--publish-as') ?? null) : undefined,
    });
    fail(EXIT.ENV_ERROR, error.message);
  }
  const options = program.opts();
  session.options = options;
  // The comment file is owed for every outcome, a refused flag included, so the surface exists
  // before anything is validated. A stale file from an earlier run must never be the answer.
  // Only values this CLI would accept reach it: a refused --run-url or --head-sha is not published.
  const acceptedRunUrl =
    typeof options.runUrl === 'string' && /^https?:\/\/\S+$/.test(options.runUrl.trim()) ? options.runUrl.trim() : undefined;
  const acceptedHeadSha =
    typeof options.headSha === 'string' && /^[0-9a-f]{7,64}$/i.test(options.headSha.trim()) ? options.headSha.trim() : undefined;
  session.surface = {
    agent: reviewerTag(options.agent, options.publishAs),
    focus: options.focus,
    runUrl: acceptedRunUrl ?? (options.runUrl === undefined ? workflowRunUrl() || undefined : undefined),
    artifactName: options.artifactName?.trim() || undefined,
    commentOut: safeCommentOut(options, options.commentOut, [options.output, options.json]),
    headSha: acceptedHeadSha ?? (options.headSha === undefined ? readEventPayload()?.pull_request?.head?.sha || undefined : undefined),
    reportPath: options.output,
    publisher: null,
  };
  // Opened before the first validation, so every exit 2 below reaches the pull request as a broken gate.
  await openPublisher(session, {
    github: options.github,
    repo: options.repo,
    pr: options.pr,
    checkName: options.checkName,
    checkRun: options.checkRun,
    prComment: options.prComment,
    headSha: options.headSha,
    agent: options.agent,
    publishAs: options.publishAs,
  });

  if (!AGENTS.has(options.agent)) {
    fail(EXIT.ENV_ERROR, `--agent must be one of ${[...AGENTS].join(', ')}; got "${options.agent}".`);
  }
  if (options.agent === 'custom' && !options.agentCmd) {
    fail(EXIT.ENV_ERROR, '--agent custom requires --agent-cmd <path>.');
  }
  if (options.scope !== undefined && !SCOPES.has(options.scope)) {
    fail(EXIT.ENV_ERROR, `--scope must be one of ${[...SCOPES].join(', ')}; got "${options.scope}".`);
  }
  if (!FAIL_ON_LEVELS.has(options.failOn)) {
    fail(EXIT.ENV_ERROR, `--fail-on must be one of ${[...FAIL_ON_LEVELS].join(', ')}; got "${options.failOn}".`);
  }
  if (options.gateOn !== undefined && !GATE_ON_MODES.has(options.gateOn)) {
    fail(EXIT.ENV_ERROR, `--gate-on must be one of ${[...GATE_ON_MODES].join(', ')}; got "${options.gateOn}".`);
  }
  if (options.pactMcp !== undefined && !PACT_MCP_VALUES.includes(options.pactMcp)) {
    fail(EXIT.ENV_ERROR, `--pact-mcp must be one of ${PACT_MCP_VALUES.join(', ')}; got "${options.pactMcp}".`);
  }
  // Rejected rather than ignored: --agent none runs no agent, so honoring a
  // model here would be a lie, and silently dropping a stated input is the
  // failure mode --model exists to remove.
  if (options.model !== undefined && options.agent === 'none') {
    fail(EXIT.ENV_ERROR, '--model has no meaning with --agent none, which runs no agent; drop one of the two.');
  }
  let resolvedModel = null;
  if (options.agent !== 'none') {
    try {
      resolvedModel = resolveModel(options.agent, options.model, options.agentArg);
    } catch (error) {
      if (error.code === 'MODEL_ARG_INVALID' || error.code === 'MODEL_ARG_CONFLICT' || error.code === 'MODEL_UNSUPPORTED') {
        fail(EXIT.ENV_ERROR, error.message);
      }
      throw error;
    }
  }
  // null means "not stated": the effective timeout is then derived from the size
  // of the review set, which is not known until the review set is resolved below.
  let explicitTimeoutMs = null;
  if (options.timeoutMs !== undefined) {
    // Tested on the raw string before the parse. Number.parseInt truncates, so
    // values such as `20abc` and `1e9` otherwise become valid small timeouts.
    if (!/^[0-9]+$/.test(String(options.timeoutMs).trim())) {
      fail(EXIT.ENV_ERROR, `--timeout-ms must be a positive integer; got "${options.timeoutMs}".`);
    }
    explicitTimeoutMs = Number.parseInt(options.timeoutMs, 10);
    if (!Number.isInteger(explicitTimeoutMs) || explicitTimeoutMs <= 0) {
      fail(EXIT.ENV_ERROR, `--timeout-ms must be a positive integer; got "${options.timeoutMs}".`);
    }
  }
  let minScore;
  if (options.minScore !== undefined) {
    if (!/^\d+$/.test(options.minScore.trim())) {
      fail(EXIT.ENV_ERROR, `--min-score must be an integer 0-100; got "${options.minScore}".`);
    }
    minScore = Number.parseInt(options.minScore, 10);
    if (minScore > 100) {
      fail(EXIT.ENV_ERROR, `--min-score must be an integer 0-100; got "${options.minScore}".`);
    }
  }
  let maxCritical;
  if (options.maxCritical !== undefined) {
    if (!/^\d+$/.test(options.maxCritical.trim())) {
      fail(EXIT.ENV_ERROR, `--max-critical must be a non-negative integer; got "${options.maxCritical}".`);
    }
    maxCritical = Number.parseInt(options.maxCritical, 10);
  }
  if (!/^\d+$/.test(options.minFiles.trim())) {
    fail(EXIT.ENV_ERROR, `--min-files must be a non-negative integer; got "${options.minFiles}".`);
  }
  const minFiles = Number.parseInt(options.minFiles, 10);
  if (options.waiveUntil !== undefined && options.waive === undefined) {
    fail(EXIT.ENV_ERROR, '--waive-until requires --waive <reason>.');
  }
  let waiver = null;
  if (options.waive !== undefined) {
    if (options.waiveUntil === undefined) {
      fail(EXIT.ENV_ERROR, '--waive requires --waive-until <YYYY-MM-DD> (a real calendar date strictly in the future).');
    }
    const waiveUntil = parseWaiveUntil(options.waiveUntil);
    if (waiveUntil === null) {
      fail(
        EXIT.ENV_ERROR,
        `--waive-until must be a real calendar date in YYYY-MM-DD form, strictly in the future; got "${options.waiveUntil}".`,
      );
    }
    waiver = { reason: options.waive, until: waiveUntil };
  }
  for (const name of options.envPass) {
    if (!ENV_PASS_NAME.test(name)) {
      fail(EXIT.ENV_ERROR, `--env-pass must be an environment variable name; got "${name}".`);
    }
  }
  try {
    for (const glob of options.testGlob) {
      registerExtraTestPattern(glob);
    }
  } catch (error) {
    if (error.code === 'INVALID_TEST_GLOB') {
      fail(EXIT.ENV_ERROR, error.message);
    }
    throw error;
  }

  let retries = process.env.CI ? 1 : 0;
  if (options.retries !== undefined) {
    // Every attempt is a paid agent run of up to the timeout, so the count is bounded.
    if (!/^\d+$/.test(String(options.retries).trim()) || Number.parseInt(options.retries, 10) > MAX_RETRIES) {
      fail(EXIT.ENV_ERROR, `--retries must be a non-negative integer no greater than ${MAX_RETRIES}; got "${options.retries}".`);
    }
    retries = Number.parseInt(options.retries, 10);
  }
  let prNumber = null;
  if (options.pr !== undefined) {
    if (!/^[1-9]\d*$/.test(String(options.pr).trim())) {
      fail(EXIT.ENV_ERROR, `--pr must be a pull request number; got "${options.pr}".`);
    }
    prNumber = Number.parseInt(options.pr, 10);
    if (options.files.length > 0 && !options.github) {
      fail(EXIT.ENV_ERROR, '--pr resolves the git base ref, and --files skips git; use --pr with --github only, or drop one of the two.');
    }
  }
  if (options.repo !== undefined && parseRepository(options.repo) === null) {
    fail(EXIT.ENV_ERROR, `--repo must be owner/name; got "${options.repo}".`);
  }
  if (options.projectSkill && options.skillRoot !== undefined) {
    fail(EXIT.ENV_ERROR, '--project-skill and --skill-root both name the skill; drop one of the two.');
  }
  if (options.headSha !== undefined && !options.github && !options.commentOut) {
    fail(EXIT.ENV_ERROR, '--head-sha only applies to --github or --comment-out; add one or drop it.');
  }
  if (options.publishAs !== undefined) {
    if (!options.github && !options.commentOut) {
      fail(EXIT.ENV_ERROR, '--publish-as only applies to --github or --comment-out; add one or drop it.');
    }
    if (!PUBLISH_TAG.test(options.publishAs.trim())) {
      fail(
        EXIT.ENV_ERROR,
        `--publish-as must be letters, digits, dots, dashes and underscores, starting with a letter or digit; got "${options.publishAs}".`,
      );
    }
  }
  if (options.github && options.agent === 'none') {
    fail(EXIT.ENV_ERROR, '--github publishes a review, and --agent none runs none; drop one of the two.');
  }
  for (const [flag, given] of [
    ['--check-name', options.checkName !== undefined],
    ['--no-check-run', program.getOptionValueSource('checkRun') === 'cli'],
    ['--no-pr-comment', program.getOptionValueSource('prComment') === 'cli'],
  ]) {
    if (given && !options.github) {
      fail(EXIT.ENV_ERROR, `${flag} only applies to --github; add --github or drop it.`);
    }
  }
  if (options.headSha !== undefined && !/^[0-9a-f]{7,64}$/i.test(options.headSha.trim())) {
    fail(EXIT.ENV_ERROR, `--head-sha must be a commit SHA; got "${options.headSha}".`);
  }
  if (options.checkName !== undefined && options.checkName.trim() === '') {
    fail(EXIT.ENV_ERROR, '--check-name must not be empty.');
  }
  if (options.github && !options.checkRun && !options.prComment) {
    fail(EXIT.ENV_ERROR, '--no-check-run and --no-pr-comment together leave --github nothing to publish.');
  }
  if (options.runUrl !== undefined && !/^https?:\/\/\S+$/.test(options.runUrl.trim())) {
    fail(EXIT.ENV_ERROR, `--run-url must be an http(s) URL; got "${options.runUrl}".`);
  }
  if (options.artifactName !== undefined && options.artifactName.trim() === '') {
    fail(EXIT.ENV_ERROR, '--artifact-name must not be empty.');
  }

  const prCache = session.prCache ?? new Map();

  const projectRoot = path.resolve(options.projectRoot);
  const outputPath = path.resolve(projectRoot, options.output);
  const jsonPath = options.json ? path.resolve(projectRoot, options.json) : null;
  if (jsonPath && foldPath(jsonPath) === foldPath(outputPath)) {
    fail(EXIT.ENV_ERROR, '--output and --json must resolve to different files.');
  }
  if (options.commentOut !== undefined && session.surface.commentOut === undefined) {
    fail(
      EXIT.ENV_ERROR,
      '--comment-out must not resolve to the same file as --output or --json: it would overwrite the report or the verdict.',
    );
  }

  // An explicit --skill-root is the trusted source of truth: it bypasses every
  // probe and is validated directly. Without one the skill is the copy shipped
  // beside this CLI, so the two are one version and the pull request under
  // review cannot edit its own reviewer. --project-skill opts into the project's
  // vendored copy, which the control-plane guard below then protects.
  let skillRoot;
  let skillSource = 'packaged';
  if (options.skillRoot === undefined) {
    try {
      skillSource = options.projectSkill ? 'project' : 'packaged';
      skillRoot = options.projectSkill ? resolveSkill(projectRoot) : resolvePackagedSkill();
    } catch (error) {
      if (error.code === 'SKILL_MISSING') {
        fail(EXIT.ENV_ERROR, error.message);
      }
      throw error;
    }
  } else {
    skillSource = '--skill-root';
    skillRoot = path.resolve(projectRoot, options.skillRoot);
    if (!fs.existsSync(path.join(skillRoot, 'SKILL.md'))) {
      fail(EXIT.ENV_ERROR, `--skill-root "${options.skillRoot}" does not contain a SKILL.md (resolved: ${skillRoot}).`);
    }
  }

  console.error(`tea-test-review: skill ${skillRoot} (${skillSource})`);

  // The skill reads its knowledge base from the bmod-tea folder beside it. Without it a headless run
  // would stop at activation after the paid agent call has started, so refuse before any call.
  const knowledgeIndex = path.join(skillRoot, '..', 'bmod-tea', 'knowledge', 'tea-index.csv');
  if (!fs.existsSync(knowledgeIndex)) {
    fail(
      EXIT.ENV_ERROR,
      `The TEA knowledge base is not installed beside the skill (expected ${path.resolve(knowledgeIndex)}).\n` +
        'Install bmod-tea next to bmad-tea-test-review: npx skills add bmad-code-org/bmad-method-test-architecture-enterprise --skill bmod-tea',
    );
  }

  /** Evaluate every verdict gate against the selected finding set; returns failure reasons (empty = pass). */
  function evaluateGates(parsed) {
    const failures = [];
    if (verdictFor(parsed.recommendation, options.failOn) === 'fail') {
      failures.push(`Verdict "${parsed.recommendation}" under --gate-on ${gateOn} fails --fail-on ${options.failOn}.`);
    }
    if (minScore !== undefined && scoreFails(parsed.gatingQualityScore, minScore)) {
      failures.push(`Gating quality score ${parsed.gatingQualityScore} under --gate-on ${gateOn} fails --min-score ${minScore}.`);
    }
    if (maxCritical !== undefined && parsed.gatingViolations.critical > maxCritical) {
      failures.push(
        `Critical violations ${parsed.gatingViolations.critical} exceeds --max-critical ${maxCritical} under --gate-on ${gateOn}.`,
      );
    }
    if (parsed.reviewedFiles.length < minFiles) {
      failures.push(`insufficient evidence: ${parsed.reviewedFiles.length} files reviewed (${minFiles} required)`);
    }
    return failures;
  }

  /**
   * When a failing outcome is waived, print a prominent WAIVED banner to stdout
   * (so the CI log cannot hide it) and attach the waiver fields to the payload.
   * Only verdict-fail outcomes reach here; exit 2/3 never do.
   */
  function applyWaiver(payload, failing) {
    if (!failing || !waiver) {
      return payload;
    }
    console.log('==========================================================');
    console.log(`WAIVED: test-review gate failure waived until ${waiver.until}`);
    console.log(`Reason: ${waiver.reason}`);
    console.log('==========================================================');
    return { ...payload, waived: true, waiveReason: waiver.reason, waiveUntil: waiver.until };
  }

  // One diff, both lists. Test files are the review set and get scored;
  // everything else is the context set and gets read. If the story is in the
  // PR it is in the diff, which is why there is no flag for any of this.
  // An explicit --files list is authoritative user intent and never consults
  // git, so it produces a review set and no context.
  const filesProvided = options.files.length > 0;
  const gateOn = options.gateOn ?? (filesProvided ? 'all' : 'introduced');
  // A review that gates on what the pull request introduced is a pull request
  // review: it scores and reports only what the PR owns. --files and --gate-on all
  // score whole files.
  const reviewMode = gateOn === 'introduced' ? 'pr' : 'full-file';
  if (filesProvided && gateOn === 'introduced') {
    fail(
      EXIT.ENV_ERROR,
      '--gate-on introduced requires git diff evidence; --files skips git. Drop --files and use --base, or use --gate-on all.',
    );
  }
  // --base wins; otherwise --pr asks the GitHub API which branch the pull request
  // merges into (GITHUB_BASE_REF answers without a request on a pull_request run).
  // Guessing origin/main there would review test files the pull request never touched.
  let baseRef = options.base;
  if (prNumber !== null && !filesProvided && program.getOptionValueSource('base') !== 'cli') {
    const stated = String(process.env.GITHUB_BASE_REF || '').trim();
    if (stated === '') {
      try {
        baseRef = await resolvePrBaseRef({
          prNumber,
          repo: parseRepository(options.repo ?? process.env.GITHUB_REPOSITORY),
          token: tokenFromEnv(),
          apiUrl: process.env.GITHUB_API_URL,
          cache: prCache,
        });
      } catch (error) {
        if (error.code === 'BASE_LOOKUP_FAILED') {
          fail(EXIT.ENV_ERROR, error.message);
        }
        throw error;
      }
    } else {
      baseRef = `origin/${stated}`;
    }
    console.error(`tea-test-review: base ref for #${prNumber}: ${baseRef}`);
  }
  // Resolve config after base lookup so every PR-governing value comes from
  // the selected base tree. An explicit --files run needs no Git unless it
  // also names a base. CLI flags retain precedence.
  let teaConfig;
  let installedPackages;
  let configSnapshot;
  let workflowCustomization;
  let configCommit;
  try {
    const resolvedTeaConfig = resolveTeaConfig({
      projectRoot,
      flags: options,
      skillRoot,
      baseRef: filesProvided && program.getOptionValueSource('base') !== 'cli' ? undefined : baseRef,
    });
    teaConfig = resolvedTeaConfig.values;
    installedPackages = resolvedTeaConfig.installed;
    configSnapshot = resolvedTeaConfig.configSnapshot;
    workflowCustomization = resolvedTeaConfig.workflowCustomization;
    configCommit = resolvedTeaConfig.configCommit;
    console.error(
      resolvedTeaConfig.configPresent
        ? `tea-test-review: config ${resolvedTeaConfig.configPaths.join(', ')}`
        : 'tea-test-review: no config found; using module defaults',
    );
  } catch (error) {
    if (error.code === 'TEA_CONFIG_INVALID') {
      fail(EXIT.ENV_ERROR, error.message);
    }
    throw error;
  }

  let allChangedFiles = null;
  let changedTestFiles;
  let contextFiles = [];
  let contextTruncated = false;
  // Changed test artifacts the ledger has no criteria for (Gherkin features,
  // Robot suites, .http collections). They stay out of the review set, but
  // a reviewed-files manifest that simply omits them reads as though the diff
  // held nothing else, so they are disclosed and carry the --test-glob remedy.
  let unscorableTestArtifacts = [];
  let diffEvidence = new Map();
  try {
    if (filesProvided) {
      changedTestFiles = getChangedTestFiles({ files: options.files, projectRoot });
    } else {
      allChangedFiles = getChangedFiles({ base: configCommit ?? baseRef, projectRoot });
      changedTestFiles = allChangedFiles.filter((file) => isTestFile(file));
      diffEvidence = getDiffEvidence({
        base: configCommit ?? baseRef,
        projectRoot,
        files: changedTestFiles,
        contextFiles: allChangedFiles,
      });
      ({ files: contextFiles, truncated: contextTruncated } = getContextFiles(allChangedFiles));
      unscorableTestArtifacts = getUnscorableTestArtifacts(allChangedFiles);
    }
  } catch (error) {
    if (error.code === 'GIT_DIFF_FAILED' || error.code === 'BASE_UNRESOLVABLE') {
      fail(EXIT.ENV_ERROR, error.message);
    }
    throw error;
  }
  const contextBasis = contextBasisFor({ files: contextFiles, truncated: contextTruncated });
  const reviewProvenance = buildReviewProvenance({
    projectRoot,
    skillRoot,
    baseRef,
    baseCommit: configCommit,
    filesProvided,
    modelIdentifier: resolvedModel,
    gateMode: gateOn,
  });

  // Files --test-glob forced in that no built-in rule recognizes. The CLI cannot
  // tell whether a registry row attached, so it names them to the agent rather
  // than letting a zero-violation run publish 100/Approve over an unread format.
  const forcedUnscorableCandidates = getForcedUnscorableCandidates(changedTestFiles);
  // A web Playwright spec and a Mobilewright spec look alike, and only one of them
  // opens the mobile rows, so the CLI settles it and tells the agent. The answer can be
  // an empty list; null means the repository does not use Mobilewright.
  const deviceSpecs = changedTestFiles.filter(createSurfaceDetector(projectRoot).isMobilewrightTest);
  const mobilewrightFiles =
    deviceSpecs.length > 0 || usesMobilewright(projectRoot, listGitTrackedFiles(projectRoot) ?? []) ? deviceSpecs : null;

  // Fail closed on hostile paths before they reach the prompt (or anywhere
  // else). Context paths travel in their own delimited block and get the same
  // treatment as the review set.
  try {
    assertSafePaths(changedTestFiles);
    assertSafePaths(contextFiles);
    assertSafePaths(unscorableTestArtifacts);
  } catch (error) {
    if (error.code === 'UNSAFE_PATH') {
      fail(EXIT.ENV_ERROR, error.message);
    }
    throw error;
  }

  if (changedTestFiles.length === 0) {
    // A deletions-only diff is never a pass: distinguish it from a
    // zero-test-change diff with a second --diff-filter=D pass.
    let deletedTestFiles = [];
    if (!filesProvided) {
      try {
        deletedTestFiles = getDeletedTestFiles({ base: configCommit ?? baseRef, projectRoot });
      } catch (error) {
        if (error.code === 'GIT_DIFF_FAILED' || error.code === 'BASE_UNRESOLVABLE') {
          fail(EXIT.ENV_ERROR, error.message);
        }
        throw error;
      }
    }
    const deletionsOnly = deletedTestFiles.length > 0;
    const skipFails = deletionsOnly || options.failOnSkip;
    // No `findings` key here, for the same reason there is no `violations` key: no
    // agent ran and no report exists, so an empty array would assert that a review
    // looked and found nothing. An absent field says nothing looked.
    const skipped = {
      skipped: true,
      reason: deletionsOnly ? 'only test deletions in diff; nothing to review' : 'no changed test files in diff',
      recommendation: null,
      qualityScore: null,
      files: [],
      contextBasis,
      contextFiles,
      gateOn,
      reviewProvenance,
    };
    // The worst case for a silent scope cap: a diff whose ONLY test change is a
    // .robot suite or a .feature file skips with "no changed test files", which
    // reads as "this PR touched no tests" when it plainly did.
    if (unscorableTestArtifacts.length > 0) {
      skipped.unscorableTestArtifacts = unscorableTestArtifacts;
      skipped.reason = `${skipped.reason}; ${unscorableTestArtifacts.length} changed test artifact${unscorableTestArtifacts.length === 1 ? '' : 's'} in a format the ledger cannot score (use --test-glob to include)`;
    }
    if (deletionsOnly) {
      skipped.deletedFiles = deletedTestFiles;
      console.log('Only test deletions detected in the diff; nothing to review.');
    } else {
      console.log('No changed test files detected; skipping test review.');
    }
    for (const artifact of unscorableTestArtifacts) {
      console.error(`tea-test-review: changed test artifact not scorable by the ledger: ${artifact} (use --test-glob to include it)`);
    }
    const skippedPayload = assertDeclaredKeys(applyWaiver(skipped, skipFails), SKIP_KEYS, 'skip');
    console.log(JSON.stringify(skippedPayload, null, 2));
    session.verdict = skippedPayload;
    if (jsonPath) {
      writeJsonFile(jsonPath, skippedPayload);
    }
    return skipFails && !waiver ? EXIT.VERDICT_FAIL : EXIT.PASS;
  }

  // step-02-discover-tests.md §2b's convention baseline, computed here instead of
  // left to the agent to sample: see cli/lib/convention-baseline.js's header
  // comment for why an agent-derived sampled fraction cannot be trusted. Computed
  // once and reused for both the printed prompt and (below) the parsed-report
  // cross-check, so the two can never see a different corpus.
  const conventionBaseline = computeConventionBaseline({ projectRoot, reviewFiles: changedTestFiles });

  const timeoutMs = explicitTimeoutMs ?? defaultTimeoutMs(changedTestFiles.length);

  // The workflow's step-03 tells the agent to mint a timestamp for its four worker
  // output paths. A headless agent has no clock and no shell, so it writes a
  // plausible string; nothing cleans /tmp/tea-test-review-*, and step-03 checks only
  // that the four files exist. Two runs that invent the same value aggregate each
  // other's scores. Minting it here costs nothing and removes the class.
  const runId = randomUUID();

  // criteria-registry.md's row -> severity map, read from the skill itself so a
  // report's "**Row**: <id>" citations can be checked against real rows instead of
  // trusted. null on a skill root with no registry file (e.g. a bare test fixture);
  // parseReport treats that as "no grounding available" rather than failing closed.
  const registryRowSeverities = loadRegistryRowSeverities(skillRoot);
  // The parser, the prompt and the convention baseline all encode the current
  // rubric. A skill copy from another rubric would cost paid agent calls and then
  // fail the report check, so refuse it here. A root with no registry is a bare
  // test stub and carries no rubric to compare.
  if (registryRowSeverities) {
    const declared = skillRubricVersion(skillRoot);
    if (declared !== RUBRIC_VERSION) {
      fail(
        EXIT.ENV_ERROR,
        `The skill at ${skillRoot} declares rubric ${declared ?? 'none'}; this CLI scores rubric ${RUBRIC_VERSION}. ${
          skillSource === 'packaged'
            ? 'Reinstall the CLI so the packaged skill matches it.'
            : 'Upgrade that skill copy, or drop --project-skill and --skill-root to use the packaged one.'
        }`,
      );
    }
  }

  if (options.agent === 'none') {
    const prompt = buildPrompt({
      skillRoot,
      files: changedTestFiles,
      outputPath,
      scope: options.scope,
      reviewMode,
      changedLines: changedLinesForPrompt(diffEvidence),
      fileStats: fileStatsFor(projectRoot, changedTestFiles),
      testDir: options.testDir,
      teaConfig,
      configSnapshot,
      workflowCustomization,
      installedPackages,
      contextFiles,
      contextBasis,
      focus: options.focus,
      unscorableTestArtifacts,
      forcedUnscorableCandidates,
      mobilewrightFiles,
      conventionBaseline,
      runId,
    });
    console.log(prompt);
    session.verdict = {
      promptOnly: true,
      files: changedTestFiles,
      contextFiles,
      contextBasis,
      unscorableTestArtifacts,
      gateOn,
      reviewProvenance,
    };
    if (jsonPath) {
      writeJsonFile(jsonPath, session.verdict);
    }
    // `process.exit` here truncated the prompt. `console.log` on a pipe is
    // asynchronous, and exiting discards whatever has not drained, so a caller
    // capturing this output received the first 8 KB and nothing said so. The
    // prompt is 15 KB, and the eval harness digests it to detect a prompt
    // change, so every change past the 8 KB mark was invisible to the digest.
    // Returning the code to a caller that sets it, instead of exiting, lets the write finish.
    session.drain = true;
    return EXIT.PASS;
  }

  // Control-plane guard: a PR that modifies the effective skill rewrites the
  // reviewer gating it. Fail closed unless the user supplied --files explicitly
  // (explicit intent is authoritative). Only applies when the skill lives
  // inside the project root; an explicit --skill-root outside the checkout is
  // untouchable by the diff, so the guard is moot and never runs.
  if (!filesProvided) {
    const relativeSkillRoot = path.relative(projectRoot, skillRoot);
    const skillInsideProject = relativeSkillRoot === '' || (!relativeSkillRoot.startsWith('..') && !path.isAbsolute(relativeSkillRoot));
    if (skillInsideProject) {
      // The reviewer is the skill plus the bmod-tea knowledge base it reads beside itself, so a diff to either rewrites the gate.
      // `npx skills add` links `.claude/skills/<name>` to a canonical folder and git reports the real path, so each root is guarded
      // under its own path and under its resolved path.
      const realRelative = (absolute) => {
        try {
          return path.relative(fs.realpathSync(projectRoot), fs.realpathSync(absolute));
        } catch {
          return null;
        }
      };
      const roots = [skillRoot, path.join(skillRoot, '..', 'bmod-tea')];
      const candidates = roots.flatMap((root) => [path.relative(projectRoot, root), realRelative(root)]);
      const guarded = [...new Set(candidates.filter((relative) => relative !== null))]
        .filter((relative) => relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)))
        .map((relative) => (relative === '' ? './' : relative.split(path.sep).join('/') + '/'));
      for (const prefix of guarded) {
        const touched = prefix === './' ? allChangedFiles : allChangedFiles.filter((file) => file.startsWith(prefix));
        if (touched.length > 0) {
          fail(
            EXIT.ENV_ERROR,
            `The diff modifies the reviewer control plane (${prefix}): ${touched.join(', ')}. ` +
              'The gate cannot trust a review defined by the change under review; review the skill change separately or vendor a pinned skill from outside the checkout.',
          );
        }
      }
    }
  }

  // A chmod-isolated run killed by SIGKILL left the tree read-only; restore it from its marker before the output
  // checks below, which would otherwise fail on the locked directories (#514).
  recoverInterruptedLock(projectRoot);

  // An output the agent cannot write fails every attempt after the paid agent run,
  // so the directories are made and checked once, up front, as an environment error.
  for (const artifact of [outputPath, jsonPath]) {
    if (artifact === null) {
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(artifact), { recursive: true });
      fs.accessSync(path.dirname(artifact), fs.constants.W_OK);
    } catch (error) {
      fail(EXIT.ENV_ERROR, `Cannot write ${artifact}: ${error.message}`);
    }
  }

  // A missing or logged-out agent CLI is an environment error with a fix, so it
  // is named here, before any attempt is paid for and where --retries cannot
  // repeat it. Installing and logging in the agent stays the caller's job.
  try {
    assertAgentReady({ agent: options.agent, agentCommand: options.agentCmd, envPass: options.envPass, cwd: projectRoot });
  } catch (error) {
    if (error.code === 'AGENT_UNAVAILABLE') {
      fail(EXIT.ENV_ERROR, error.message);
    }
    throw error;
  }

  // Isolation defaults on in CI unless explicitly overridden either way.
  const isolateExplicit = program.getOptionValueSource('isolate') === 'cli';
  const isolateRequested = isolateExplicit ? options.isolate : Boolean(process.env.CI);
  let isolationActive = false;
  if (isolateRequested) {
    let backend;
    try {
      backend = selectBackend();
    } catch (error) {
      if (error.code === 'ISOLATION_ERROR') {
        fail(EXIT.ENV_ERROR, error.message);
      }
      throw error;
    }
    if (backend !== null) {
      isolationActive = true;
    } else if (isolateExplicit) {
      fail(EXIT.ENV_ERROR, `--isolate was requested but ${noBackendReason()}.`);
    } else {
      console.error(`tea-test-review: CI requested isolation but ${noBackendReason()}; continuing without it.`);
    }
  }

  // One attempt: a fresh report, verdict, run id and isolation directory each
  // time, so a retry never inherits anything from the attempt that failed.
  const attemptReview = () => {
    session.attempted = true;
    // Never parse a leftover report or verdict from a previous run: delete both
    // first, then require artifacts newer than this run's start time.
    try {
      fs.rmSync(outputPath, { force: true });
      if (jsonPath) {
        fs.rmSync(jsonPath, { force: true });
      }
    } catch (error) {
      // Clearing is what lets a retry start clean; a path that cannot be cleared fails every attempt the same way.
      fail(EXIT.ENV_ERROR, `Failed to clear the previous report or verdict: ${error.message}`);
    }
    const runStart = Date.now();

    const copiedReportTemporaryPath = reportTemporaryPath(outputPath);
    const normalizedReportTemporaryPath = reportTemporaryPath(outputPath);
    let redirectDir = null;
    let gateFailures = [];

    // cli/lib/heartbeat.js prints progress while runAgent's spawnSync blocks
    // this process (see that file for why it is a process of its own, and how
    // it ends when this one is gone). TEA_TEST_REVIEW_HEARTBEAT_SECONDS
    // shortens the 15 s interval so the CLI's tests can watch it within a few
    // seconds; a value outside the heartbeat's accepted range falls back to 15.
    const heartbeatSeconds = heartbeatSecondsFrom(process.env);
    const startHeartbeat = () => {
      console.error(`tea-test-review: agent running (${options.agent}, model ${resolvedModel})...`);
      const heartbeat = spawn(process.execPath, [HEARTBEAT_SCRIPT, String(process.pid), String(heartbeatSeconds)], {
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      // Cosmetic (progress dots for a long blocking spawnSync call): a spawn
      // failure here must never surface as an uncaught 'error' event and take
      // the real review down with it.
      heartbeat.on('error', () => {});
      heartbeat.unref();
      return () => heartbeat.kill();
    };

    // Under isolation the agent writes into a fresh tmpdir. Artifact processing
    // happens after withIsolation restores the project, so an atomic rename never
    // needs a project directory to be writable while the agent is running.
    if (isolationActive) {
      redirectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tea-test-review-'));
    }
    const agentOutputPath = redirectDir ? path.join(redirectDir, 'test-review.md') : outputPath;
    const prompt = buildPrompt({
      skillRoot,
      files: changedTestFiles,
      outputPath: agentOutputPath,
      scope: options.scope,
      reviewMode,
      changedLines: changedLinesForPrompt(diffEvidence),
      fileStats: fileStatsFor(projectRoot, changedTestFiles),
      testDir: options.testDir,
      teaConfig,
      configSnapshot,
      workflowCustomization,
      installedPackages,
      contextFiles,
      contextBasis,
      focus: options.focus,
      unscorableTestArtifacts,
      forcedUnscorableCandidates,
      mobilewrightFiles,
      conventionBaseline,
      runId: randomUUID(),
    });

    // The stop signal an agent that exited 0 ran under: a report it left incomplete is a stopped run, not a retry.
    let agentStoppedBy = null;
    const executeAgent = ({ agentCwd, spawnPrefix }) => {
      const stopHeartbeat = startHeartbeat();
      let agentResult;
      try {
        agentResult = runAgent(prompt, {
          agent: options.agent,
          agentCommand: options.agentCmd,
          agentArgs: options.agentArg,
          model: options.model,
          timeout: timeoutMs,
          cwd: agentCwd,
          envPass: options.envPass,
          spawnPrefix,
          // The structured answer is where the agent names the model that ran.
          usageReport: AGENT_ADAPTERS[options.agent]?.reportsResolvedModel === true,
        });
      } finally {
        stopHeartbeat();
      }

      agentStoppedBy = agentResult.stoppedBy ?? null;
      const ranModel = resolvedModelFromAnswer(options.agent, agentResult.stdout);
      if (ranModel !== null) {
        resolvedModel = ranModel;
        reviewProvenance.modelIdentifier = ranModel;
        reviewProvenance.sources.modelIdentifier = 'model ID reported by the agent run';
      }

      if (!fs.existsSync(agentOutputPath) || fs.statSync(agentOutputPath).mtimeMs <= runStart) {
        printMissingReportDiagnostics(agentResult, options.agent);
        const error = new Error(
          `Agent finished but no fresh report was written to ${agentOutputPath}; refusing to parse a stale or missing report.`,
        );
        error.code = 'REPORT_MISSING';
        throw error;
      }
    };

    const processReport = () => {
      // The report is copied back even when the verdict fails or parsing fails;
      // on agent failure nothing was produced and nothing is copied.
      if (redirectDir) {
        copyReportArtifact(agentOutputPath, outputPath, copiedReportTemporaryPath);
      }

      let rawReport = fs.readFileSync(agentOutputPath, 'utf8').replace(/^\uFEFF/, '');
      const parseAgentReport = (text) => {
        try {
          return parseReport(text, {
            reviewedFiles: changedTestFiles,
            contextFiles,
            contextBasis,
            unscorableTestArtifacts,
            conventionBaseline,
            registryRowSeverities,
          });
        } catch (error) {
          if (error.code === 'REPORT_UNPARSEABLE') {
            const wrapped = new Error(`${error.message} (report: ${outputPath})`);
            wrapped.code = 'REPORT_UNPARSEABLE';
            throw wrapped;
          }
          throw error;
        }
      };

      let parsed = parseAgentReport(rawReport);

      // A pull request review is scoped to the pull request. The prompt asks the agent
      // to write up only what the PR owns; a finding that still sits on a line the PR
      // did not change is cut from the report and the verdict, one attributed to a
      // changed line is cited there, and the result is re-validated by the same strict
      // parse. The finding blocks must line up with the parsed findings one to one, or
      // the cut could remove the wrong one.
      const provenanceOf = (text, report) => {
        if (reviewMode !== 'pr') {
          return { findings: applyFindingProvenance(report.findings, diffEvidence, gateOn), spans: null };
        }
        const spans = findingBlockSpans(text, registryRowSeverities);
        if (spans.length !== report.findings.length) {
          const error = new Error(
            `The report's ${spans.length} finding blocks and the ${report.findings.length} findings the parser read disagree, so the pull request scope cannot be applied safely (report: ${outputPath}).`,
          );
          error.code = 'REPORT_UNPARSEABLE';
          throw error;
        }
        return { findings: applyFindingProvenance(report.findings, diffEvidence, gateOn, locationEnds(text, spans)), spans };
      };
      let classified = provenanceOf(rawReport, parsed);
      parsed.findings = classified.findings;

      let excludedFindings = 0;
      if (reviewMode === 'pr') {
        const drop = parsed.findings.map((finding) => !finding.verdict_impact);
        excludedFindings = drop.filter(Boolean).length;
        const attributed = parsed.findings
          .map((finding, index) => ({ finding, index }))
          .filter(({ finding }) => finding.verdict_impact && finding.changed_line_evidence?.symptomLine !== undefined);
        if (excludedFindings > 0 || attributed.length > 0) {
          const outOfScope = parsed.findings.filter((finding) => !finding.verdict_impact);
          const violations = subtractCounts(parsed.violations, outOfScope);
          const rawQualityScore = rawScoreForViolations(parsed.rawQualityScore, parsed.violations, violations);
          const { qualityScore, scoreCap, scoreOverrideRule } = effectiveScoreFor(rawQualityScore, violations);
          const recommendation = deriveRecommendation(violations, qualityScore);
          const scoped = scopeReportToPullRequest(rawReport, {
            spans: classified.spans,
            findings: parsed.findings,
            drop,
            violations,
            recommendation,
            scores: { raw: rawQualityScore, cap: scoreCap, effective: qualityScore },
          });
          rawReport = normalizeReportScore(scoped, {
            recommendation,
            qualityScore,
            rawQualityScore,
            scoreCap,
            scoreOverrideRule,
            verdictRule: verdictRuleFor(violations, qualityScore),
          });
          const firstPass = parsed.findings;
          const expected = parsed.findings.length - excludedFindings;
          parsed = parseAgentReport(rawReport);
          classified = provenanceOf(rawReport, parsed);
          // The cut keeps the findings in order, so the kept finding at a position is the one the first pass attributed.
          const keptFirstPass = firstPass.filter((_, index) => !drop[index]);
          parsed.findings = classified.findings.map((finding, index) => {
            const first = keptFirstPass[index];
            const same =
              first &&
              first.changed_line_evidence?.symptomLine !== undefined &&
              first.file === finding.file &&
              first.row === finding.row &&
              first.line === finding.line;
            return same
              ? {
                  ...finding,
                  file: first.file,
                  path: first.path,
                  provenance: first.provenance,
                  changed_line_evidence: first.changed_line_evidence,
                }
              : finding;
          });
          if (parsed.findings.length !== expected || parsed.findings.some((finding) => !finding.verdict_impact)) {
            const error = new Error(
              `The pull request scope did not leave exactly the ${expected} finding(s) on lines the pull request changed (report: ${outputPath}).`,
            );
            error.code = 'REPORT_UNPARSEABLE';
            throw error;
          }
          rawReport = restateVerdictLines(rawReport, {
            recommendation: parsed.recommendation,
            assessment: assessmentForRecommendation(parsed.recommendation, parsed.qualityScore),
          });
          if (excludedFindings > 0) {
            console.error(
              `tea-test-review: left ${excludedFindings} finding${excludedFindings === 1 ? '' : 's'} on lines the pull request did not change out of the report and the verdict.`,
            );
          }
        }
      }

      // Findings still outside the gate (--gate-on all never has any) change nothing
      // below; in a pull request review none remain.
      const advisoryFindings = parsed.findings.filter((finding) => !finding.verdict_impact);
      const gatingViolations = subtractCounts(parsed.violations, advisoryFindings);
      const gatingRawQualityScore = rawScoreForViolations(parsed.rawQualityScore, parsed.violations, gatingViolations);
      const { qualityScore: gatingQualityScore } = effectiveScoreFor(gatingRawQualityScore, gatingViolations);

      // The published report says only what the run established: the mode, the reviewer and the pull request
      // decision are the CLI's to state, resume state and unmeasured or inapplicable claims are removed. The
      // edits that remove text are parsed again, and the report is published with them only when it still
      // reads as the verdict that was gated.
      const base = stampReviewMode(normalizeReportScore(rawReport, parsed), reviewMode);
      const present = (text, { tidy }) => {
        let out = stampReviewer(stripResumeState(text), { agent: options.agent, model: resolvedModel });
        if (tidy) out = tidyProseSections(presentCriteriaRows(out, fileStatsFor(projectRoot, changedTestFiles), parsed.findings));
        if (reviewMode === 'pr') {
          out = renderPullRequestGate(out, {
            recommendation: parsed.recommendation,
            qualityScore: gatingQualityScore,
            excluded: excludedFindings,
            headSha: reviewProvenance.headSha,
          });
        }
        return out;
      };
      const readsAsGated = (text) => {
        try {
          const again = parseAgentReport(text);
          const where = (list) => list.map((finding) => `${finding.row}|${finding.file}|${finding.line}`).join(',');
          return (
            again.recommendation === parsed.recommendation &&
            again.qualityScore === parsed.qualityScore &&
            JSON.stringify(again.violations) === JSON.stringify(parsed.violations) &&
            where(again.findings) === where(parsed.findings)
          );
        } catch {
          return false;
        }
      };
      const {
        text: published,
        skipped,
        label,
      } = firstThatAgrees(
        [
          { label: 'row and sentence edits', build: () => present(base, { tidy: true }) },
          { label: 'resume state and reviewer', build: () => present(base, { tidy: false }) },
          { label: 'nothing', build: () => base },
        ],
        readsAsGated,
      );
      if (skipped.length > 0) {
        console.error(
          label === null
            ? 'tea-test-review: the report does not re-read as the verdict that was gated even without the CLI edits; the agent report is published as written.'
            : `tea-test-review: the report no longer read as the verdict that was gated after ${skipped.join(' and ')}; it is published without them.`,
        );
      }
      writeReportArtifact(outputPath, normalizedReportTemporaryPath, published);
      if (parsed.reportedQualityScore !== undefined) {
        console.error(
          `tea-test-review: normalized agent Quality Score ${parsed.reportedQualityScore} to effective score ${parsed.qualityScore} ` +
            `(raw deduction score ${parsed.rawQualityScore}; cap ${parsed.scoreCap}).`,
        );
      }
      // Loudly, because it is the gate that moved. The agent's recommendation is a
      // free-text field; the one the gate acts on is now computed from the counts, so a
      // substitution here means the report would have let something through (or blocked
      // something) that its own findings do not support.
      if (parsed.reportedRecommendation !== undefined) {
        console.error(
          `tea-test-review: normalized agent Recommendation "${parsed.reportedRecommendation}" to "${parsed.recommendation}", ` +
            `required by ${parsed.violations.critical} Critical / ${parsed.violations.high} High / ` +
            `${parsed.violations.medium} Medium / ${parsed.violations.low} Low at score ${parsed.qualityScore}.`,
        );
      }
      const gated = { ...parsed, gatingQualityScore, gatingViolations };
      gateFailures = evaluateGates(gated);

      // The verdict JSON files manifest is the report's own Reviewed Files
      // section — what the agent actually reviewed — never the input list.
      // agent/model travel with it so a stored verdict says what produced it:
      // a score is only comparable against another score from the same reviewer.
      // parsed.findings rides along for the same reason: violations alone is four
      // severity counts, so a consumer that wants to know WHICH defects were found
      // had to re-parse the markdown report to learn it.
      const verdictPayload = {
        report: path.relative(projectRoot, outputPath),
        files: parsed.reviewedFiles,
        agent: options.agent,
        model: resolvedModel,
        reviewMode,
        gateOn,
        gatingQualityScore,
        gatingViolations,
        reviewProvenance,
        ...parsed,
      };
      // Also CLI-computed, so a consumer reading only the verdict learns that a
      // changed test artifact went unscored. parseReport separately refuses a
      // report that dropped any of these from its disclosure section.
      if (unscorableTestArtifacts.length > 0) {
        verdictPayload.unscorableTestArtifacts = unscorableTestArtifacts;
      }
      if (gateFailures.length > 0) {
        verdictPayload.gateFailures = gateFailures;
      }
      const finalPayload = assertDeclaredKeys(applyWaiver(verdictPayload, gateFailures.length > 0), VERDICT_KEYS, 'verdict');
      console.log(JSON.stringify(finalPayload, null, 2));
      session.verdict = finalPayload;

      if (jsonPath) {
        // No freshness check here, unlike the report: the CLI is the only writer of
        // the verdict JSON and writeJsonFile already fails closed on a write error,
        // so a stale verdict is not reachable. The pre-run rm still applies, so a
        // failed run leaves no previous verdict behind.
        writeJsonFile(jsonPath, finalPayload);
      }
    };

    const cleanupRunArtifacts = () => {
      for (const temporaryPath of [copiedReportTemporaryPath, normalizedReportTemporaryPath]) {
        try {
          fs.rmSync(temporaryPath, { force: true });
        } catch (error) {
          console.error(`tea-test-review WARNING: failed to remove temporary report ${temporaryPath}: ${error.message}`);
        }
      }
      if (redirectDir) {
        try {
          fs.rmSync(redirectDir, { recursive: true, force: true });
        } catch (error) {
          console.error(`tea-test-review WARNING: failed to remove temporary directory ${redirectDir}: ${error.message}`);
        }
        redirectDir = null;
      }
    };

    try {
      if (isolationActive) {
        withIsolation(projectRoot, [], executeAgent);
      } else {
        executeAgent({ agentCwd: projectRoot, spawnPrefix: [] });
      }
      processReport();
      return gateFailures;
    } catch (error) {
      // A complete report written before the stop still counts; a missing or broken one is not retried.
      if (agentStoppedBy !== null && error && error.stoppedBy === undefined) error.stoppedBy = agentStoppedBy;
      throw error;
    } finally {
      cleanupRunArtifacts();
    }
  };

  // Only an agent or report-parse failure (exit 3) is retried: it can be transient,
  // while a verdict (1) or an environment error (2) will repeat itself, and so will
  // a failure to write the report artifact.
  let gateFailures;
  for (let attempt = 0; ; attempt += 1) {
    try {
      gateFailures = attemptReview();
      break;
    } catch (error) {
      if (error.code === 'REPORT_ARTIFACT') {
        // An unwritable output path fails the same way every time; a retry would only repeat it.
        fail(EXIT.AGENT_OR_PARSE_ERROR, error.message);
      }
      if (error.code === 'AGENT_FAILED' || error.code === 'REPORT_MISSING' || error.code === 'REPORT_UNPARSEABLE') {
        if (error.code === 'AGENT_FAILED') printAgentFailureDiagnostics(error, options.agent);
        // A run someone stopped (Ctrl-C, a cancelled CI job) is not a transient failure: a retry would start the agent again.
        const stopped = typeof error.stoppedBy === 'string';
        if (attempt < retries && !stopped) {
          console.error(`tea-test-review: ${error.message}`);
          const retryNotice = `attempt ${attempt + 1} of ${retries + 1} failed (exit 3); retrying.`;
          console.error(`tea-test-review: ${retryNotice}`);
          // On GitHub Actions the annotation is what makes a retry visible on the run page.
          // It goes to stderr: stdout is the verdict JSON, and the runner reads commands from either stream.
          if (process.env.GITHUB_ACTIONS) {
            console.error(`::warning::tea-test-review: ${retryNotice}`);
          }
          continue;
        }
        fail(EXIT.AGENT_OR_PARSE_ERROR, stopped ? `${error.message} Not retried: the run was stopped.` : error.message);
      }
      if (error.code === 'ISOLATION_ERROR' || error.code === 'AGENT_NOT_FOUND') {
        fail(EXIT.ENV_ERROR, error.message);
      }
      throw error;
    }
  }

  for (const failure of gateFailures) {
    console.error(failure);
  }
  return gateFailures.length > 0 && !waiver ? EXIT.VERDICT_FAIL : EXIT.PASS;
}

/**
 * Where the report is, said only for a run that was meant to write one: a skip and a dry run
 * write none, and say nothing about it.
 */
function reportContext(session) {
  const { surface, options, verdict } = session;
  // Only a run that got as far as starting the agent has a report to point at; an earlier failure
  // would otherwise cite whatever file an old run left in the workspace.
  if (!session.attempted || !surface || !surface.reportPath || verdict?.skipped === true || verdict?.promptOnly === true) {
    return {};
  }
  const absolute = path.resolve(options.projectRoot, surface.reportPath);
  return fs.existsSync(absolute) ? { reportPath: surface.reportPath } : { reportMissing: true };
}

/** What the run produced, in the words every surface shares. */
function surfaceContext(session, exitCode) {
  const { surface } = session;
  return {
    ...reportContext(session),
    agent: surface.agent,
    runUrl: surface.runUrl,
    artifactName: surface.artifactName,
    focus: surface.focus,
    headSha: surface.publisher?.headSha ?? surface.headSha,
    exitCode,
    cause: session.cause,
  };
}

/**
 * Hand the final outcome to every surface: the comment file and, with --github, the check run
 * and the PR comment. A surface that fails is a warning, because the verdict is the exit code and
 * a cosmetic surface must not turn a failing review green or a passing one red.
 */
async function finalizeSurfaces(session, exitCode) {
  const surface = session.surface;
  if (!surface) {
    return;
  }
  if (surface.commentOut) {
    try {
      // A --project-root that does not exist is a refused flag, so the file lands relative to where the job runs.
      const root = fs.existsSync(session.options.projectRoot) ? session.options.projectRoot : process.cwd();
      const target = path.resolve(root, surface.commentOut);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `${renderComment(session.verdict, surfaceContext(session, exitCode))}\n`, 'utf8');
    } catch (error) {
      console.error(`tea-test-review WARNING: could not write the comment to ${surface.commentOut}: ${error.message}`);
    }
  }
  if (surface.publisher) {
    await surface.publisher.finish({
      exitCode,
      verdict: session.verdict,
      cause: session.cause,
      focus: surface.focus,
      extra: { ...reportContext(session), headSha: surface.headSha },
    });
  }
}

/**
 * `tea-test-review render`: print the comment, check-run or summary text for a verdict file. No
 * network, no review. A run that produced no verdict file renders as a broken gate when the caller
 * says how it ended with --exit-code.
 */
async function renderCommand(argv) {
  const program = new Command();
  program
    .name('tea-test-review render')
    .description('Render a verdict JSON as the pull-request comment, the check-run text, or a plain summary. Pure: no network, no review.')
    .requiredOption('--verdict <file>', 'verdict JSON written by `tea-test-review --json`')
    .option(
      '--as <surface>',
      'comment (with its hidden marker) | summary (the comment without the marker) | check (first line is the title) | conclusion (the check run conclusion: success, neutral or failure)',
      'comment',
    )
    .option('--agent <name>', 'agent that produced the verdict, which tags the comment marker (default: the verdict agent, else claude)')
    .option('--exit-code <n>', 'exit code of the review run; it decides pass or fail and renders a missing verdict as a broken gate')
    .option('--run-url <url>', 'link to the CI run')
    .option('--artifact-name <name>', 'artifact the report and verdict are uploaded to; without it the text promises no artifact')
    .option('--report-path <path>', 'where the report is in the job workspace, said when no artifact is named')
    .option('--head-sha <sha>', 'pull request head commit to show instead of the commit the review ran at')
    .option('--focus <text>', 'requester focus note, acknowledged when the review was skipped')
    .exitOverride();
  try {
    program.parse(argv, { from: 'user' });
  } catch (error) {
    if (error.exitCode === 0) {
      return;
    }
    console.error(`tea-test-review: ${error.message}`);
    process.exit(EXIT.ENV_ERROR);
  }
  const options = program.opts();
  const refuse = (message) => {
    console.error(`tea-test-review: ${message}`);
    process.exit(EXIT.ENV_ERROR);
  };
  if (!['comment', 'check', 'summary', 'conclusion'].includes(options.as)) {
    refuse(`--as must be comment, check, summary or conclusion; got "${options.as}".`);
  }
  if (options.headSha !== undefined && !/^[0-9a-f]{7,64}$/i.test(options.headSha.trim())) {
    refuse(`--head-sha must be a commit SHA; got "${options.headSha}".`);
  }
  let exitCode;
  if (options.exitCode !== undefined) {
    if (!/^[0-3]$/.test(String(options.exitCode).trim())) {
      refuse(`--exit-code must be 0, 1, 2 or 3; got "${options.exitCode}".`);
    }
    exitCode = Number.parseInt(options.exitCode, 10);
  }
  let verdict = null;
  let unreadable = null;
  try {
    verdict = JSON.parse(fs.readFileSync(options.verdict, 'utf8'));
  } catch (error) {
    unreadable = error.message;
  }
  if (unreadable === null && !looksLikeVerdict(verdict)) {
    unreadable = 'it is JSON, but not a verdict or skip payload written by tea-test-review';
  }
  if (unreadable !== null) {
    verdict = null;
    if (exitCode === undefined) {
      refuse(
        `cannot read the verdict ${options.verdict}: ${unreadable}. Pass --exit-code to render a run that produced none as a broken gate.`,
      );
    }
  }
  const conflict = contradiction(verdict, exitCode);
  if (conflict) {
    refuse(`${conflict}.`);
  }
  const context = {
    agent: options.agent,
    runUrl: options.runUrl,
    artifactName: options.artifactName,
    reportPath: options.reportPath,
    headSha: options.headSha?.trim(),
    focus: options.focus,
    exitCode,
    cause: verdict === null ? 'the verdict file is missing or unreadable' : undefined,
  };
  if (options.as === 'check') {
    const check = renderCheck(verdict, context);
    console.log(`${check.title}\n\n${check.summary}`);
  } else if (options.as === 'conclusion') {
    console.log(renderCheck(verdict, context).conclusion);
  } else {
    console.log(options.as === 'summary' ? renderSummary(verdict, context) : renderComment(verdict, context));
  }
}

/**
 * Run one review end to end and exit. Every outcome, including a failure that produced no verdict,
 * reaches the surfaces before the process ends.
 */
async function main() {
  const session = { options: null, verdict: null, surface: null, cause: null, drain: false };
  let exitCode;
  try {
    exitCode = await runReview(session);
  } catch (error) {
    // Exit code 1 is reserved strictly for a failing review verdict; anything unexpected
    // reaching here is an agent/runner failure.
    session.cause = error && error.message ? error.message : String(error);
    exitCode = error instanceof CliExit ? error.exitCode : EXIT.AGENT_OR_PARSE_ERROR;
    console.error(`tea-test-review: ${session.cause}`);
  }
  try {
    await finalizeSurfaces(session, exitCode);
  } catch (error) {
    console.error(`tea-test-review WARNING: a result surface failed: ${error.message}`);
  }
  if (session.drain) {
    process.exitCode = exitCode;
  } else {
    process.exit(exitCode);
  }
}

// Guarded so tools/generate-contracts.js can read VERDICT_KEYS without running a
// review; this file is only ever executed as the `tea-test-review` bin.
if (require.main === module) {
  (process.argv[2] === 'render' ? renderCommand(process.argv.slice(3)) : main()).catch((error) => {
    console.error(`tea-test-review: ${error && error.message ? error.message : String(error)}`);
    process.exit(EXIT.AGENT_OR_PARSE_ERROR);
  });
}

module.exports = { EXIT, VERDICT_KEYS, SKIP_KEYS, DEFAULT_AGENT, DEFAULT_TIMEOUT_MS, defaultTimeoutMs, heartbeatSecondsFrom };
