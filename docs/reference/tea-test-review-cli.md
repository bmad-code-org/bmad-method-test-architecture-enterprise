---
title: 'tea-test-review CLI'
description: 'Headless CI runner for the bmad-tea-test-review skill: flags, exit codes, JSON verdict schema, and security model'
---

# tea-test-review CLI

`tea-test-review` is a headless runner for the [Test Review](/docs/how-to/workflows/run-test-review.md) skill (`bmad-tea-test-review`). It splits a pull request's diff into the test files to review and the rest of the change to read as context, drives the skill non-interactively, parses the resulting `test-review.md` against a strict schema, and emits a JSON verdict with a CI-friendly exit code.

The skill is the source of truth for all review logic (checklist, scoring, report template). The CLI resolves the skill, scopes the review, runs the agent and parses the report, then renders the result and, when asked, publishes it to GitHub. How it's built: [Test Review CLI Architecture](/docs/explanation/test-review-cli-architecture.md).

## Prerequisites

The TEA package includes the skill and knowledge base. It does not install or authenticate an agent CLI.

- Node.js 22.20.0 or later, with the `tea-test-review` bin (`npm install --global bmad-method-test-architecture-enterprise`, or via `npx`).
- The review skill ships inside the CLI package. `tea-test-review` reviews with the `bmad-tea-test-review` skill and `bmod-tea` knowledge base from its own install, so the skill and the CLI are always one version and the reviewed repo needs no BMAD files and no TEA module. When the CLI is installed outside the checkout (a global install, or a pinned install step in CI), that copy is out of reach of the pull request under review, so it cannot edit the reviewer that judges it. A CLI installed as a project dependency lives in the checkout's `node_modules`; pin its version in CI. Two flags change the source:
  - **`--project-skill`** reviews with the copy the project vendored instead, probed at `.claude/skills/bmad-tea-test-review`, `.agents/skills/bmad-tea-test-review`, `skills/bmad-tea-test-review`, and last the classic installer's `_bmad/tea/workflows/testarch/bmad-tea-test-review`, which a project upgraded from v6 can still hold. The control-plane guard applies to it: a PR diff that edits the vendored skill or its `bmod-tea` knowledge base exits 2.
    A vendored copy must declare the rubric the CLI scores (`rubric_version: "5.0"` in its `workflow.yaml`). A copy from an older release declares another version or none, and the CLI exits 2 before any agent call naming the path and both versions. Upgrade the vendored skill, or drop `--project-skill` to use the packaged one. The same check applies to `--skill-root`.
  - **`--skill-root <path>`** names an exact skill directory, for example one unpacked from a tarball you vetted. Copy `bmod-tea` beside it: the skill reads its knowledge base from the folder beside it, and the CLI exits 2 before any agent call when `bmod-tea/knowledge/tea-index.csv` is missing.
- An agent CLI you already use: Claude Code, Codex, Antigravity, or any runner through `--agent custom`. TEA uses the session that CLI already holds; installing and signing in to the agent is a one-time setup done with its vendor, outside TEA. When the selected CLI is missing, or its login status command (asked only when the CLI's own help lists it, and not when a credential variable the CLI reads itself is set) reports a logged-out session, the run exits 2 with the install or login command before any agent call, and `--retries` never repeats it. A custom `--agent-cmd` is not the vendor CLI, so only its presence is checked.
- For `--agent claude` (default): the `claude` CLI on `PATH`, authenticated via subscription/keychain login or `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` in the environment.
- For `--agent codex`: the `codex` CLI on `PATH` with the sign-in it keeps in `$HOME/.codex/auth.json`. **`OPENAI_API_KEY` in the environment is not enough**: codex 0.146.0 never reads it, and a run with only that variable set sends no credential at all and fails with `401 ... Missing bearer or basic authentication in header`. On a machine with no interactive login, such as any CI runner, write the auth file first with `printenv OPENAI_API_KEY | codex login --with-api-key`, or pass `CODEX_API_KEY` through with `--env-pass CODEX_API_KEY`.
- For `--agent agy`: the `agy` CLI on `PATH` with its Antigravity session ready. It accepts `--model`; without an override it uses the session's model. This adapter sends the complete prompt through the `--print` process argument because `agy` does not consume the prompt from stdin.
- For `--agent custom`: an explicit `--agent-cmd` executable that reads the prompt from stdin, runs non-interactively in the project directory, writes the report path named in the prompt, and exits nonzero on failure. Supply every runner argument with `--agent-arg` and allow required credential variables through with `--env-pass`.

## Run it locally

Install the CLI once. This adds the `tea-test-review` command to your `PATH`; it does not install the TEA module into any project, and it leaves any agent CLI you already have alone.

```bash
npm install --global bmad-method-test-architecture-enterprise@latest
```

Run it from the project root against the files you want reviewed. The skill comes from the CLI install, so nothing else has to be fetched:

```bash
tea-test-review \
  --agent codex \
  --files playwright/tests/api/checkout.spec.ts \
  --output /tmp/tea-review.md \
  --json /tmp/tea-review.json
```

To review with the skill a project vendored instead, add `--project-skill`.

Three things worth knowing before the first run:

- **Use `--files` for uncommitted work.** The default scoping is `git diff <base>...HEAD`, which only sees committed changes. Once the tests are committed, drop `--files` and use `--base main` to exercise the real pull-request scoping.
- **Progress goes to stderr while the agent works,** normally every 15 seconds, and the agent's full output is not streamed. A review can take several minutes. Redirect stderr with `2>tea-progress.log` to keep the progress lines, and use `--json` for the result.
- **`--agent none` costs nothing.** It prints the prompt bundle and exits without spawning an agent, which is the fastest way to confirm the right files are in the review set.

Authentication is whatever your agent CLI already uses. The agent runs with your `HOME`, so a subscription sign-in its CLI keeps there works with no API key. For claude, the key variables in Prerequisites work as a fallback; for codex they do not, so see the `--agent codex` note above before running anywhere without an interactive login.

## Run it in CI

The CLI is the whole integration: the skill, the retry, the pull-request base lookup, the comment text and the GitHub publisher are in it. A CI job installs the CLI and an agent, supplies the agent's credentials from a CI secret, and runs one command. The job's exit code is the verdict.

```bash
tea-test-review --github --pr "$PR_NUMBER" --artifact-name tea-test-review --output test-review.md --json test-review.json
```

The complete recipes live in [Run Test Review in CI](/docs/how-to/workflows/run-test-review-in-ci.md). [Adapting the templates](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/blob/main/cli/examples/README.md) covers a central reusable-workflows repo, a repo that already uses a review bot, and GitLab.

### GitHub Actions

`--github` opens a check run before the review, closes it with the verdict, and keeps one comment on the pull request up to date. Recipe: [GitHub Actions](/docs/how-to/workflows/run-test-review-in-ci.md#github-actions).

### GitLab

GitLab has no `--github` equivalent. The CLI writes the comment text with `--comment-out` and the job posts it. The note is a new one on every pipeline; to update one in place, find your earlier note by its hidden marker, as `--github` does. Recipe: [GitLab](/docs/how-to/workflows/run-test-review-in-ci.md#gitlab).

### Jenkins, Buildkite and other CIs

To publish the comment yourself, replace `--github` with `--comment-out tea-comment.md` and post that file wherever the pull request lives. For a pull request on GitHub, keep `--github` and supply a `GITHUB_TOKEN`, and the CLI posts it. Recipe: [Jenkins, Buildkite and other CIs](/docs/how-to/workflows/run-test-review-in-ci.md#jenkins-buildkite-and-other-cis).

## Flags

| Flag                                                   | Default                                                            | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--base <ref>`                                         | `origin/main`                                                      | Git base ref to diff changed files. With `--pr`, the pull request's base branch is used unless `--base` is given.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--files <list>`                                       | -                                                                  | Explicit review set (repeatable, comma-separated); skips the git diff and test-file filter.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--scope <scope>`                                      | derived                                                            | `review_scope` override (`single` \| `directory` \| `suite`); default `single` for one file, else `directory`.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--test-dir <dir>`                                     | `tests`                                                            | `test_dir` hint passed to the skill.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--focus <text>`                                       | -                                                                  | Requester focus note handed to the reviewer verbatim; may raise scrutiny, never waives, and is quoted as a `**Focus**:` line.                                                                                                                                                                                                                                                                                                                                                                                               |
| `--test-glob <substring-or-regex>`                     | -                                                                  | Extra test-file matcher (substring or `/regex/`, repeatable).                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--project-root <dir>`                                 | current directory                                                  | Consuming project root.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--skill-root <path>`                                  | the packaged skill                                                 | Trusted skill root (must contain `SKILL.md`); skips the packaged skill and the install probe. Outside `--project-root`, the control-plane guard is moot.                                                                                                                                                                                                                                                                                                                                                                    |
| `--project-skill`                                      | off                                                                | Review with the skill installed in `--project-root` instead of the packaged one. The control-plane guard applies. Not combinable with `--skill-root`.                                                                                                                                                                                                                                                                                                                                                                       |
| `--pr <number>`                                        | -                                                                  | Pull request number. With `--github` it is also the pull request that is published to, whether or not `--base` is given. When `--base` is not given, resolves the PR's base branch through the GitHub API (`GITHUB_TOKEN`, and `GITHUB_REPOSITORY` or `--repo`; `GITHUB_API_URL` for GitHub Enterprise). `GITHUB_BASE_REF`, set on `pull_request` runs, answers without a request. A failed lookup exits 2 and names `--base` as the bypass. With `--files` (which skips git) it is accepted only together with `--github`. |
| `--repo <owner/name>`                                  | `GITHUB_REPOSITORY`                                                | Repository for the `--pr` lookup and for `--github`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--retries <n>`                                        | `1` when `CI` is set, else `0`                                     | Extra attempts after an agent or report-parse failure (exit 3). Each attempt starts from no report and no verdict. Exit 1 and 2 are never retried. At most 5, since every attempt is a paid agent run.                                                                                                                                                                                                                                                                                                                      |
| `--comment-out <file>`                                 | -                                                                  | Also write the pull-request comment, rendered from the final verdict, to this file. Written for every outcome, including a refused flag and a failure that left no verdict, so an old file is never the answer. A relative path resolves against `--project-root`. Refused when it names the same file as `--output` or `--json`.                                                                                                                                                                                           |
| `--run-url <url>`                                      | built from the `GITHUB_*` variables                                | Link to this CI run, shown in the comment and on the check run.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--artifact-name <name>`                               | -                                                                  | Name of the artifact the job uploads the report and verdict to. The comment names it as available once the upload step has finished; without this flag the comment promises no artifact.                                                                                                                                                                                                                                                                                                                                    |
| `--github`                                             | off                                                                | Publish to GitHub: open a check run before the review, close it with the verdict, and upsert one pull-request comment. Repository, pull request, token and API URL come from `--repo`, `--pr` and the standard `GITHUB_*` variables. A failure to publish is a warning and never changes the exit code.                                                                                                                                                                                                                     |
| `--head-sha <sha>`                                     | event payload, then the API                                        | Pull request head commit the check run attaches to and the comment names; on a `pull_request` run the checkout's own HEAD is a merge commit no reader will find in the pull request. Only with `--github` or `--comment-out`.                                                                                                                                                                                                                                                                                               |
| `--check-name <name>`                                  | `TEA Test Review`                                                  | Check run name. Branch protection matches it exactly, so the agent is not part of it. Only with `--github`.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--publish-as <tag>`                                   | the agent                                                          | Tag for the comment marker and the check run's "running on" text. A custom vendor run as `--agent claude --agent-cmd X` passes its own tag and keeps a comment of its own instead of sharing `claude`'s. Letters, digits, dots, dashes and underscores. Only with `--github` or `--comment-out`.                                                                                                                                                                                                                            |
| `--no-check-run` / `--no-pr-comment`                   | both published                                                     | With `--github`, publish only the comment or only the check run.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--output <file>`                                      | `test-review.md`                                                   | Report path the agent writes. Passed to the skill as `output_file_override`, so it replaces the skill's own default path.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--json <file>`                                        | -                                                                  | Also write the verdict JSON here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--agent <agent>`                                      | `claude`                                                           | `agy`, `claude`, or `codex` use built-in adapters; `custom` uses the portable runner contract; `none` prints the prompt only.                                                                                                                                                                                                                                                                                                                                                                                               |
| `--model <model>`                                      | `claude`: `sonnet`, `codex`: `gpt-6.1-sol`, `agy`: session default | Model for a built-in adapter. Rejected with `custom` and `none`; select a custom runner's model through `--agent-arg`.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--agent-cmd <path>`                                   | the selected adapter's command                                     | Override a built-in executable; required with `--agent custom`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--agent-arg <arg>`                                    | -                                                                  | Extra argument appended to the selected agent's argv (repeatable).                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--env-pass <NAME>`                                    | -                                                                  | Env var allowed through beyond the default set (repeatable).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--timeout-ms <n>`                                     | 20 min + 2 min per reviewed file, capped at 30 min                 | Agent wall-clock timeout: on POSIX the agent's process group gets SIGTERM, then SIGKILL 2 s later if it is still running. On Windows, a kill-on-close Job Object stops the agent and ordinary descendants when the turn ends. No supported vendor CLI caps turns, so this bounds a stuck run, with up to 2 s spent reading the output the agent left. The timeout applies to each attempt, so with `--retries n` a run can take up to (n+1) times as long.                                                                  |
| `--execution-mode <mode>`                              | `auto`                                                             | Force `tea_execution_mode` (`auto`\|`agent-team`\|`subagent`\|`sequential`), overriding the project config.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--capability-probe` / `--no-capability-probe`         | `true`                                                             | Force `tea_capability_probe`. With it off, the requested execution mode is honored strictly.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--min-score <n>`                                      | -                                                                  | Fail when the quality score is below `n` (0-100).                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--max-critical <n>`                                   | no cap                                                             | Fail when Critical violations exceed `n`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--min-files <n>`                                      | `1`                                                                | Fail when fewer than `n` files are reviewed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--fail-on <level>`                                    | `request-changes`                                                  | Weakest recommendation that fails CI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--gate-on <mode>`                                     | `introduced` for git diff; `all` with `--files`                    | Gate on PR-owned findings (`introduced`, review mode `pr`) or every finding (`all`, review mode `full-file`).                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--fail-on-skip`                                       | off                                                                | Exit 1 instead of 0 on skip (no changed test files).                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--waive <reason>`                                     | -                                                                  | Waive a fail (exit 0), record the reason; requires `--waive-until`. Exit 2/3 never waivable.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--waive-until <YYYY-MM-DD>`                           | -                                                                  | Waiver expiry; must be a real future calendar date.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--isolate` / `--no-isolate`                           | isolated when `CI` is set                                          | Run the agent under filesystem isolation (see [Filesystem isolation](#filesystem-isolation)). Explicit `--isolate` exits 2 when no backend is available; the CI default warns and continues.                                                                                                                                                                                                                                                                                                                                |
| `--use-playwright-utils` / `--no-use-playwright-utils` | resolved (below)                                                   | Force `tea_use_playwright_utils`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--use-pactjs-utils` / `--no-use-pactjs-utils`         | resolved (below)                                                   | Force `tea_use_pactjs_utils`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--pact-mcp <mode>`                                    | resolved (below)                                                   | Force `tea_pact_mcp` (`mcp` \| `none`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## The comment, the check run and `render`

One renderer turns the verdict JSON into every human surface, so the pull-request comment, the check-run text and a job summary cannot disagree. It needs no network.

```bash
tea-test-review render --verdict test-review.json --as comment   # with the hidden marker
tea-test-review render --verdict test-review.json --as summary   # the same text, no marker
tea-test-review render --verdict test-review.json --as check     # first line is the check title
tea-test-review render --verdict test-review.json --as conclusion # success, neutral or failure
```

`render` also takes `--agent`, `--run-url`, `--artifact-name`, `--report-path`, `--head-sha`, `--focus` and `--exit-code <0-3>`. Pass `--exit-code` whenever you have it: it decides pass or fail, and it is the only way to render a skip that `--fail-on-skip` turned into a failure. A verdict file that is missing, unreadable or not a verdict exits 2, unless `--exit-code` is 2 or 3, in which case it renders a broken gate. An exit code that contradicts the verdict (exit 0 beside unwaived gate failures, exit 1 beside none) is refused, because the two came from different runs.

For a clean pull-request review the comment is a few lines:

```text
TeA test quality: Pass for the changed tests
Reviewed 12 changed test files at 61901be9. No findings attributable to this PR.
```

It leads with the gate verdict and the reviewed head commit. A failing review adds up to three findings that affect the gate, most severe first, each with its severity, `path:line` and its own title; further findings are counted and left to the report. Findings the gate does not count, the raw score, the cap formula, the list of reviewed files and the report itself stay out of the comment. A compact line names the reviewer (agent and model), the TeA CLI version and the rubric version, so scores are compared with the rubric that produced them. The comment never inlines the report.

Each state reads differently:

| State                    | Headline                                                                  | Check run                                                                                       |
| ------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Gate passed              | "Pass for the changed tests"                                              | success                                                                                         |
| Gate failed              | "Fail:" and the recommendation, the gate failures and the gating findings | failure                                                                                         |
| Failure waived           | the recommendation, "waived until" and the date, and the reason           | success                                                                                         |
| No changed tests         | "Skipped" and what the pull request did change                            | neutral, or failure when the skip exits 1 (`--fail-on-skip`, or a diff that only deleted tests) |
| `--agent none`           | "No review performed", a dry run and not a verdict                        | neutral                                                                                         |
| No verdict (exit 2 or 3) | "Broken gate", the cause, and that it is not approved tests               | failure                                                                                         |

The comment names an uploaded report only when you pass `--artifact-name`, and says the artifact is available once its upload step has finished, because the comment is usually posted before that step runs. Without `--artifact-name` it says where the report is in the job workspace, and that it is deleted when the job ends unless the job uploads it; a run that wrote no report says so.

### Publishing with `--github`

`--github` writes these surfaces to GitHub for you. The check run opens before the review starts, so a slow agent shows as in progress on the pull request; it closes with the verdict's conclusion. The comment is found by its hidden marker, tagged by the agent (or by `--publish-as` when given), and updated in place, so a push updates one comment and two agents reviewing one pull request keep one comment each. A comment left by an older untagged version is adopted only under the `claude` tag, so two reviewers can never overwrite each other's. A custom vendor run through a built-in adapter (`--agent claude --agent-cmd X`) passes `--publish-as <tag>` to keep a comment and a check run of its own. A re-run adopts the check run an earlier attempt under the same tag left in progress instead of stacking a second one under the same name. A cancelled job cannot close its check run, so that run stays in progress until a re-run on the same commit adopts it. Only a comment the token's own account wrote can be the one it updates: a token that is a person (a personal access token) owns the comments of that login, and the job's bot token owns bot comments, so nobody else can capture the comment by typing the marker. The CLI asks the API once who the token is. Two agents reviewing one pull request keep one comment each, and should keep one check run each too: give each its own `--check-name`, because a required check is matched by name.

The publisher opens before the first flag is validated, so an exit 2 reaches the pull request as a broken gate with its cause: a malformed `--min-score`, an expired `--waive-until`, an unknown flag, an agent that is not installed or reports a logged-out session, an unresolvable base. Publishing needs a token, a repository and a pull request: a missing `GITHUB_TOKEN`, a malformed `--repo`, a `--pr` that names no pull request (the event's pull request is not substituted for a `--pr` you stated), or `--no-check-run` with `--no-pr-comment` publishes nothing. A credential the vendor rejects shows up only when the agent runs, as an exit 3, which is published the same way. A run with no changed test files skips before the agent is checked. A failure before the CLI starts (installing it) cannot publish.

Publishing is cosmetic to the verdict. The exit code is the verdict, and any failure to publish is a warning on stderr (a `::warning::` annotation on GitHub Actions): a token without `checks: write`, the Checks API refusing a classic personal access token, a missing `pull-requests: write`, no token at all. Use the default `GITHUB_TOKEN` of the job: the Checks API rejects a classic personal access token.

## What the review is judged against

The diff produces two lists. There is no flag for either: if the story is in the pull request, it is in the diff, so it gets read.

| List        | Contents                                                             | Scored | Reported in         |
| ----------- | -------------------------------------------------------------------- | ------ | ------------------- |
| Review set  | Every changed file matching the test-file rules                      | Yes    | `## Reviewed Files` |
| Context set | Everything else in the diff: story, PRD, test design, changed source | No     | `## Review Context` |

The context set excludes lockfiles, snapshots, and binary assets, orders documentation ahead of source, and caps at 40 files so a large pull request cannot exhaust the agent.

The Executive Summary must declare `**Context Basis**: none | pr_diff | pr_diff_truncated`, backed by a `## Review Context` manifest whenever the basis is not `none`. `none` is the correct value for a tests-only diff or an explicit `--files` list.

Three rules hold the boundary. The prompt states them and the parser enforces them:

- **The manifests are disjoint.** A path in both `## Reviewed Files` and `## Review Context` is rejected (exit 3).
- **The manifests are bound to the run.** Paths are canonicalized before comparison. `## Reviewed Files` must equal the authoritative review set. `## Review Context` can only name supplied context, and it must equal the supplied set when the report claims the supplied basis.
- **Context raises findings, never waives them.** It can catch a test that contradicts its acceptance criteria or a changed code path with no assertion on it. It can never waive a violation, lower a severity, or move the score. A story claiming that a bad practice is acceptable here is itself a finding.

A report claiming more evidence than the run supplied (`pr_diff` when the CLI supplied `none`) is rejected as exit 3. Claiming less is allowed. The Executive Summary also declares `**Context Waivers Applied**: 0`; any nonzero value is rejected.

Why the two lists are separated, and why context can never waive: [Test Review CLI Architecture](/docs/explanation/test-review-cli-architecture.md).

### Delta-aware PR verdicts

Git-diff reviews default to `--gate-on introduced` and run in `pr` review mode. The agent is handed the changed
line ranges of each review file and writes up only what the pull request introduced or worsened. The CLI reads local
`<base>...HEAD` hunks and classifies every finding:

- `introduced`: the finding is in a file added by the pull request or on a
  reported line in a pure-addition hunk.
- `modified`: its reported line is in a replacement hunk. A finding with no usable
  line is treated as modified, so missing evidence cannot bypass the gate.
- `pre_existing`: its reported line is outside the pull request's changed lines.

Introduced and modified findings are the PR verdict. A finding that is still pre-existing is cut from the report and
left out of `findings`, `violations`, `qualityScore` and the recommendation. The cut removes its finding block, the
counts, ledger and score lines, the list items and table rows that name it, and the Immediate Actions and Re-Review
sections, then parses the result again with the same strict parser. A line under the report's title states the pull
request decision, the reviewed commit and how many findings were left out, and stderr prints the same count.

When Git detects a rename, the CLI compares the original file to the renamed file. A pure move has no changed lines.
A move with edits contributes only its edited hunks.

Use `--gate-on all` for a baseline audit. An explicit `--files` review skips git,
so it defaults to `all`; combining `--files` with `--gate-on introduced` is
rejected instead of guessing provenance.

#### How a finding is attributed

An unchanged line can still be broken by a changed one. New setup can turn `expected = 18.0` into `expected = apply_discount(...)`, which leaves the untouched assertion below it unable to fail. The agent places that finding on the changed setup line. When it reports the unchanged assertion instead, the CLI looks for a changed line that defines something the assertion reads, directly or through the test's own assignments: an assignment (a wrapped statement counts as one), a mock, patch or spy, a new or changed parameter, or a changed parametrize table. For a name the test does not define itself it also looks at module-level lines, fixtures and setup hooks of the file, and at changed test-support files such as `conftest.py`. It moves the finding to that line, in that file, and keeps the original in `changed_line_evidence.symptomLine`. This applies to the rows that ask whether an assertion can still fail (C3, C4, C5, C6, H3 and H10). A comment, a rename, a changed line that only shares a name with the assertion, and a change in another test never take a finding.

Three more cases belong to the pull request. A test that lost an assertion, or had one replaced by a statement. A test the pull request changed, for the rows that describe the whole test (C4, C5 and H10). A finding whose location is a range such as `path:4-8` that covers a changed line. A finding with no usable line, or a line outside the file, counts against the pull request.

Two rows judge the whole file. Row M4 (ungrouped suite) belongs to the base in a file the pull request modified, unless the pull request changed a `describe`, `context`, `suite` or `class` line. Row H5 (oversize file) belongs to the pull request that takes a file over 1000 lines.

### Review mode

The verdict's `reviewMode` and the report's `**Review Mode**:` line name how the review was scoped:

| `reviewMode` | When                                                 | What it scores                               |
| ------------ | ---------------------------------------------------- | -------------------------------------------- |
| `pr`         | a git-diff review with `--gate-on introduced`        | what the pull request introduced or worsened |
| `full-file`  | `--files`, or a git-diff review with `--gate-on all` | every line of every file in the review set   |

## Which model does the reviewing

Each built-in adapter resolves a model. `--model` overrides that resolution.

| `--agent` | Default resolution | Override with     |
| --------- | ------------------ | ----------------- |
| `agy`     | Session model      | `--model <model>` |
| `claude`  | `sonnet`           | `--model <model>` |
| `codex`   | `gpt-6.1-sol`      | `--model <model>` |

The Claude and Codex defaults are aliases: they hold the tier steady, not the exact weights. Pass a fully-qualified slug to `--model` when a run has to be reproducible across model generations. Agy's session default is unpinned until an explicit model is supplied.

The model that ran travels in the verdict JSON as `model`, alongside `agent`. With `claude` it is the model ID the run reported (`claude-sonnet-5-5`), and several IDs are listed, most output first, when workers ran on more than one model. An adapter that does not report a model keeps the resolved value. Two scores are only comparable when those two fields match. A model supplied through a built-in adapter's `--agent-arg` becomes the resolved value too. Combining `--model` with a passthrough model, or declaring multiple passthrough models, is rejected before spawn. `agy` records `model: null` when it uses the session default and records the explicit value when `--model` is supplied.

`--agent custom` has no universal model flag. Select its model through `--agent-arg`; its verdict records `agent: "custom"` and `model: null`. Keep the custom runner command and model in CI configuration when results need to be compared over time. `--model` is rejected with `custom` and with `none`, which runs no agent.

**Codex reasoning effort is a second unstated input, and it is not pinned here.** A local `model_reasoning_effort = "max"` costs about ten extra seconds even on a one-word prompt, and far more on a real review. It is codex-only, so it gets no vendor-agnostic flag; set it per run with `--agent-arg -c --agent-arg model_reasoning_effort=low`.

`--claude-arg` remains accepted as a deprecated alias for workflows created before multi-vendor support. It emits a migration warning and preserves argument order. New workflows should use `--agent-arg`.

Why the model is pinned: [Test Review CLI Architecture](/docs/explanation/test-review-cli-architecture.md).

## TEA config resolution

The CLI resolves the fragment-selection keys, `test_stack_type`, and the orchestration pair `tea_execution_mode` and `tea_capability_probe` before the agent runs.
`tea_browser_automation=none` is fixed by the headless contract.
The resolved `[core]` and complete `[modules.tea]` table are supplied in the prompt; the agent uses those values throughout activation and the skill.

For a git-diff review, configuration comes from the selected base ref, including the default `origin/main` or the base resolved through `--pr`.
The CLI pins that ref to a commit and reads `_bmad/config.toml`, `_bmad/custom/config.toml`, and `_bmad/custom/config.user.toml` from its Git tree with `git show`.
Layers follow BMad structural merge rules: tables merge recursively, ordinary arrays append, keyed table arrays replace matching `code` or `id` entries, and later scalars win.
Each layer applies when its file exists, so `_bmad/custom/config.toml` and `_bmad/custom/config.user.toml` still apply where the installer-owned `_bmad/config.toml` is absent.
Legacy `_bmad/tea/config.yaml` is read only when the base tree has none of the three.
A PR that edits, adds, removes, or breaks those files therefore keeps the review settings from its base.
Config changes take effect in later reviews after they reach the base branch.

An explicit `--files` run without `--base` uses the working-tree config and requires no Git repository. Persistent-fact paths and globs are expanded from that working tree into the supplied prompt.
Passing `--base` with `--files` selects base-tree config while keeping full-file review scope. Its `reviewProvenance.baseSha` records the configuration commit; the source labels it as a config snapshot.
Git-diff reviews use the same pinned commit for configuration, comparison, and provenance.
The Action's `base-ref` input maps to the CLI's `--base` flag.

Precedence, highest first:

1. Explicit CLI flags (`--use-pactjs-utils`, `--no-use-playwright-utils`, `--pact-mcp mcp`, `--execution-mode sequential`, `--no-capability-probe`).
2. The selected configuration's merged `[modules.tea]` table, or legacy YAML mapping.
3. Module defaults from `skills/bmod-tea/bmod.toml`: `tea_use_playwright_utils: true`, `tea_use_pactjs_utils: true`, `tea_pact_mcp: mcp`, `tea_execution_mode: auto`, `tea_capability_probe: true`, `test_stack_type: auto`.

`test_stack_type` accepts `auto`, `frontend`, `backend`, `fullstack`, or `mobile`.
The CLI prints the configuration source on stderr, including the pinned commit and repository-relative path for a base-tree review.
Missing base config uses module defaults, and stderr says `tea-test-review: no config found; using module defaults`.
With a config, stderr lists each layer file it read.
An invalid value names the file that supplied it, so a bad `tea_pact_mcp` in `_bmad/custom/config.user.toml` is reported against that file.
A `[modules.tea]` key in the pre-v7 `_bmad/config.user.toml` is ignored. When neither custom layer holds it, a warning on stderr names the key, and shows both values and files when `_bmad/config.toml` sets a different one.
An invalid or unavailable base ref, an unreadable blob, a config path that is a directory or symbolic link, or malformed base config exits 2; a base-tree read never falls back to the working tree.
The prompt overrides the skill's `resolve_config.py` activation call and subsequent config reads, so the agent uses the supplied values.
Skill customization also uses the pinned base versions of `_bmad/custom/bmad-tea-test-review.toml` and its `.user.toml` layer, merged with trusted skill defaults. The prompt replaces `resolve_customization.py` and checkout customization reads.
Persistent-fact `file:` paths and globs are expanded from that base tree in lexical order and supplied as fact contents. Missing matches, paths outside the project, and symlinked policy paths fail closed.
The snapshot includes the `test_artifacts` and `test_framework` module defaults when configuration omits them.
The CLI checks npm dependencies in the reviewed checkout's `package.json`.
For pytest or Java JUnit HTTP tests with Playwright Utils enabled, the reviewer may read the owning module's Python, Maven or Gradle declarations to select the matching guidance.
Python and Java adoption advice carries no score deduction.

`step-03-quality-evaluation.md` reads the orchestration pair, probes the runtime, dispatches its four quality workers in parallel when it can launch them, and resolves to `sequential` when it cannot. Both keys are stated in the prompt because `auto` with the probe off resolves to `sequential` on every run, which would leave the parallel path unreachable. The report's `**Execution Mode**:` line records which one it resolved to.

A missing config is normal: CI installs the skill without running `bmad setup tea`. Content that exists but is invalid is an error (exit 2): a `tea_use_*` value that is not a boolean or the string `"true"` or `"false"`, a `tea_pact_mcp` or `tea_execution_mode` outside its enum, unparseable TOML or YAML, a `[modules]`, `[modules.tea]` or `[core]` that is not a table, or a legacy file that is not a mapping. The strings `"true"` and `"false"`, as `bmad setup` writes them, are coerced.

**In CI, state what you need.** With no config and no flag, a contract-testing repo gets `tea_use_pactjs_utils: true` and loads the `pactjs-utils-*`/`pact-*` fragments, which is what a repo on those utilities wants. A repo writing raw `@pact-foundation/pact` should commit a `[modules.tea]` table in `_bmad/config.toml` or pass `--no-use-pactjs-utils`, so the review loads `contract-testing.md` and scores against the rules that repo actually follows.

## Exit codes

| Code | Meaning                                                                                                                                                                                                           |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Review passed, was skipped, or a verdict failure was waived.                                                                                                                                                      |
| `1`  | Review verdict fail: failing recommendation, `--min-score`, `--max-critical`, `--min-files`, `--fail-on-skip`, or a deletions-only diff, without an active waiver.                                                |
| `2`  | Environment or config error: skill not found, agent CLI missing or logged out, invalid flags, unsafe paths, git diff failure, a failed `--pr` base lookup, or the control-plane guard.                            |
| `3`  | Agent or parse failure: agent errored, wrote no fresh report, or the report failed strict validation. `--retries` repeats an agent or parse failure first; a failure to write the report artifact is not retried. |

### Waived semantics

`--waive <reason> --waive-until <YYYY-MM-DD>` turns any exit-1 outcome into exit `0`, adds `waived: true`, `waiveReason`, `waiveUntil` to the verdict, and prints a `WAIVED` banner to stdout. Exit codes 2 and 3 are **never** waivable: a broken gate or an unparseable report is not a verdict.

## JSON verdict schema

A review verdict (also written to `--json <file>` when given):

```json
{
  "report": "test-review.md",
  "files": ["tests/checkout.spec.ts"],
  "agent": "claude",
  "model": "claude-sonnet-5-5",
  "reviewMode": "pr",
  "gateOn": "introduced",
  "gatingQualityScore": 69,
  "gatingViolations": { "critical": 1, "high": 0, "medium": 0, "low": 0 },
  "recommendation": "Block",
  "rawQualityScore": 90,
  "qualityScore": 69,
  "scoreCap": 69,
  "scoreOverrideRule": "Highest severity Critical caps effective score at 69: min(raw deduction score 90, 69) = 69.",
  "verdictRule": "Critical > 0 => Block (1 Critical).",
  "violations": { "critical": 1, "high": 0, "medium": 0, "low": 0 },
  "findings": [
    {
      "criterion_id": "C3",
      "severity": "Critical",
      "path": "tests/checkout.spec.ts",
      "line": 16,
      "provenance": "modified",
      "changed_line_evidence": {
        "fileStatus": "modified",
        "changed": true,
        "ranges": [{ "start": 16, "end": 16, "provenance": "modified" }],
        "symptomLine": 17,
        "reason": "the reported line 17 is unchanged, but changed line 16 defines expected, which it reads; the finding is attributed to the changed line"
      },
      "deduction": 10,
      "verdict_impact": true,
      "row": "C3",
      "file": "tests/checkout.spec.ts",
      "section": "Critical Issues (Must Fix)",
      "title": "The expected discount is computed by the code under test"
    }
  ],
  "reviewProvenance": {
    "teaCliVersion": "1.24.0",
    "skillRubricVersion": "5.0",
    "modelIdentifier": "claude-sonnet-5-5",
    "baseSha": "0123456789abcdef0123456789abcdef01234567",
    "headSha": "89abcdef0123456789abcdef0123456789abcdef",
    "triggerComment": null,
    "workflowRun": "https://github.com/example/project/actions/runs/123",
    "gateMode": "introduced",
    "sources": {
      "teaCliVersion": "package.json",
      "skillRubricVersion": "workflow.yaml rubric_version"
    }
  },
  "reviewedFiles": ["tests/checkout.spec.ts"],
  "contextBasis": "pr_diff",
  "contextFiles": ["docs/stories/checkout-decline.md", "src/checkout/payment.ts"],
  "contextWaiversApplied": 0,
  "keyStrengths": ["Fully deterministic, no conditional branching or timing dependencies"],
  "keyWeaknesses": [],
  "advisoryObservations": ["Consider extracting the login flow into a shared fixture"],
  "executionMode": "subagent",
  "conventionBaseline": {
    "baselineUnavailable": false,
    "corpusSize": 47,
    "sampled": 8,
    "scanned": 40,
    "sampledFiles": ["tests/login.spec.ts", "tests/profile.spec.ts"],
    "conventions": {
      "priorityMarkers": { "mechanical": true, "adopted": 0, "mechanicalSignal": false },
      "testIds": { "mechanical": true, "adopted": 6, "mechanicalSignal": true },
      "assertionStyle": { "mechanical": false }
    }
  }
}
```

`findings` is one entry per finding block documented under `## Critical Issues (Must Fix)` and `## Recommendations (Should Fix)`, in report order. The stable automation fields are `criterion_id`, `severity`, `path`, `line`, `provenance`, `deduction`, and `verdict_impact`. PR classification also adds `changed_line_evidence`. The old `row` and `file` names and the display-only `section` and `title` remain for compatibility. `provenance` is `introduced`, `modified`, or `pre_existing` when diff evidence is available; older or unclassified reports use `unknown`. In `pr` mode `violations`, `qualityScore` and `recommendation` describe the pull request's findings, which are the gating ones. In `full-file` mode they describe the whole review set. `gatingViolations` and `gatingQualityScore` are the values the selected gate mode acts on.

Per severity, `findings` agrees with `violations`: exactly for Critical and High, and never exceeding it for Medium and Low, which a report may summarize in prose. A disagreement is a parse failure (exit 3), so the two fields can never describe different reviews.

`reviewProvenance` records the TeA package version, rubric version, resolved model, base/head commits, GitHub trigger comment, workflow run, and gate mode. Unknown values are `null`. Its `sources` map names the source or fallback for every value, so a local run or custom adapter never invents CI or model metadata.

`contextWaiversApplied` is strict and always `0`. `keyStrengths`, `keyWeaknesses`, and `advisoryObservations` are best-effort, pulled from the report's Executive Summary bullet lists (the third from an "Advisory Observations" subsection, capped at ten items); the pull-request comment does not use them and they're not part of the gating contract, a report that omits them still passes or fails on its own merits and the fields just come back as `[]`. The report no longer asks for a Key Weaknesses list, so `keyWeaknesses` comes back as `[]` for a current report, and the findings in `findings` are what a consumer lists.

`executionMode` is the mode `step-03-quality-evaluation.md`'s capability probe resolved for this run: `agent-team`, `subagent`, or `sequential`. It is absent when the report states none. Without it a run that asked for parallel workers and silently fell back to `sequential` was indistinguishable afterwards from one that got what it asked for, which made any speed claim about the run unfalsifiable.

`conventionBaseline` is the CLI's own deterministic measurement of step-02-discover-tests.md §2b's convention baseline, never the agent's. It travels in the verdict alongside `agent` and `model`, so a stored score also says what house convention it was judged against and how that was established.

[`cli/lib/convention-baseline.js`](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/blob/main/cli/lib/convention-baseline.js) computes `sampledFiles` and per-key `mechanicalSignal` by reading file content, never by asking the agent. The report's own `Convention: <key> (<adopted> of <sampled> sampled)` citations are rejected (exit 3) when they disagree with that scan. The sharpest case: a citation claiming nonzero adoption for a key the scan found zero real occurrences of anywhere in the scanned corpus.

`sampled` and `scanned` are two different corpora out of one ranking. `sampled` (8) is what the agent is told to read and the denominator every citation uses; it is a turn budget, since the agent has no shell and opens one file per turn. `scanned` (40) is how many files the CLI opened itself for the mechanical detectors, which costs no turns, so it stays wide: the zero-signal floor is only as strong as the corpus it observed nothing in.

The field is absent only when no baseline was computed for this run, such as a bare `parseReport` call in a unit test with no CLI around it.

A failing verdict adds `gateFailures` (machine-readable reasons, e.g. `"insufficient evidence: 1 files reviewed (3 required)"`); a waived failure adds `waived`, `waiveReason`, `waiveUntil`. A diff carrying changed test artifacts the ledger has no criteria for (Gherkin features, `.http` collections) adds `unscorableTestArtifacts` naming them, so a consumer reading only the verdict learns a changed test artifact went unscored. `reportedQualityScore` and `reportedRecommendation` carry what the agent stated whenever the derived ledger values replaced it.

The full key set is declared as `VERDICT_KEYS` in [`cli/test-review.js`](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/blob/main/cli/test-review.js). Every published payload is asserted against it, and `test/contracts/test-review.contract.json` derives its response descriptor from it rather than restating it. `FINDING_KEYS` in `cli/lib/parse-report.js` declares each finding record.

A skipped review (no changed test files):

```json
{
  "skipped": true,
  "reason": "no changed test files in diff",
  "recommendation": null,
  "qualityScore": null,
  "files": [],
  "contextBasis": "none",
  "contextFiles": [],
  "gateOn": "all",
  "reviewProvenance": {
    "teaCliVersion": "1.24.0",
    "skillRubricVersion": "5.0",
    "modelIdentifier": "sonnet",
    "baseSha": null,
    "headSha": null,
    "triggerComment": null,
    "workflowRun": null,
    "gateMode": "all",
    "sources": {}
  }
}
```

A skip carries no `agent`, `model`, `violations`, or `findings`, because no agent ran and nothing judged anything: an empty `findings` array would say a review looked and found nothing. A deletions-only diff uses `reason: "only test deletions in diff; nothing to review"` and adds `deletedFiles`. A skip whose diff held unscorable test artifacts adds `unscorableTestArtifacts` and says so in `reason`. A waived skip gains the waiver fields. The skip shape is declared as `SKIP_KEYS` beside `VERDICT_KEYS`. With `--agent none` the payload is `{ "promptOnly": true, "files": [...], "contextFiles": [...], "contextBasis": "...", "unscorableTestArtifacts": [...] }`.

## Reviewed-files manifest contract

The verdict's `files` manifest comes from the report's own `## Reviewed Files` section: what the agent actually reviewed. `--min-files` evaluates this manifest.

The report itself is strictly validated:

- YAML frontmatter: `workflowType: testarch-test-review`. A report that declares `stepsCompleted` must give it entries, and a report without it is valid, since that list is resume state for an interactive run
- Matching `**Recommendation**` lines in both the Executive Summary and Decision sections (one of `Approve` / `Approve with Comments` / `Request Changes` / `Block`)
- A bounded `**Quality Score**: N/100`
- A `**Total Violations**` line with all four severity counts
- A `## Quality Score Breakdown` ledger
- The Reviewed Files manifest
- Exactly one `**Context Basis**` line in the Executive Summary, plus a run-bound `## Review Context` manifest whenever the basis is not `none`
- Exactly one `**Context Waivers Applied**: 0` line in the Executive Summary
- Every finding under `## Critical Issues (Must Fix)` / `## Recommendations (Should Fix)` cites a real `**Row**: <id>` whose criteria-registry.md severity matches its own `**Severity**` line; the number of Critical findings documented must equal the Critical count in `**Total Violations**`, the number of P1 (High) findings documented must equal the High count, and the documented Medium and Low findings must not outnumber their counts

## What the published report says

The agent writes a short report: the score summary, one paragraph, the criteria table, each finding once (a location, one explanation, one fix, and a snippet only when it clarifies the evidence) and the decision. It is told to write no Key Weaknesses list, Next Steps, appendix of violations or Decision rationale, since each restates a finding. The CLI then makes the published copy say only what the run established:

- The frontmatter keeps the workflow type and the run identity. The step list, last step, save time, workflow status and input documents are resume state for an interactive run, and a CI report does not carry them.
- `**Reviewer**:` is the agent and model the CLI recorded, for example `claude / claude-sonnet-5-5`.
- Criteria that do not apply to the repository are left out of the criteria table. Test Duration reads `Not measured`, since a static read cannot time a run, and Test Length is the line count the CLI took, failing only when the verdict counts an oversize-file finding (a file that was already over 1000 lines before the pull request is shown with its count and not scored).
- The prompt carries the exact line count of each review file. A test or assertion count the agent states in the summary or the criteria notes is labelled `(estimate)`, because a static review did not count it.
- Sentences in the summary and the criteria notes about how the rubric decided (a row that fired, a registry gap, a closed gate) are removed. Findings, labelled fields and manifests are never edited, and the CLI parses the tidied report again and publishes the edits only when it still reads as the verdict that was gated.
- In `pr` mode the pull request decision, the reviewed commit and the number of findings left out are in a line under the title.

Fenced code blocks are stripped first, so a quoted example can't spoof a verdict. Markdown emphasis is stripped only where it wraps a whole value, so `tests/user_profile.spec.ts` survives the manifest intact.

The CLI computes the score. It first evaluates the raw deduction score: `100 - (Critical × 10 + High × 5 + Medium × 2 + Low × 1) + Total Bonus`. It then caps the effective `qualityScore` by the highest finding severity: Critical 69, High 79, Medium 89, Low 99, or 100 with no findings. `rawQualityScore` preserves the uncapped ledger result. `scoreOverrideRule` and `verdictRule` state the exact rules used. The effective score controls the grade and `--min-score` gate.

The bonus is read from the template's `Total Bonus:             +N` line, and a `| Total Bonus | N |` table row is accepted as well, because agents reflow the ledger into a table and a rendering choice should not decide a gate. The published report is normalized to show the raw score, cap, effective score, grade, and verdict rule.

A report declaring Critical violations alongside an approve-type recommendation is rejected as an inconsistent verdict (exit 3): Critical means Must Fix. Stale artifacts are never parsed, output files are deleted before the run and must be freshly written by it.

The `**Total Violations**` summary line is not trusted either. The CLI counts the finding blocks actually documented under `## Critical Issues (Must Fix)` and the P1 (High) ones under `## Recommendations (Should Fix)`, then rejects a report whose summary disagrees with what it wrote (exit 3). A genuine Critical finding documented in prose beside a summary line that claims zero can therefore never reach Approve.

Exact equality is scoped to Critical and High, the two severities `deriveRecommendation` acts on. Medium and Low are bounded in one direction: a report may summarize a counted Medium finding in prose rather than write a block for it, and may never document more findings than it counted, which would deduct less than its own findings require. [`cli/lib/registry-rows.js`](https://github.com/bmad-code-org/bmad-method-test-architecture-enterprise/blob/main/cli/lib/registry-rows.js) reads the row→severity map straight from the skill's own `criteria-registry.md`, so the mapping never drifts from the shipped rubric.

The finding blocks are read exactly once, and both this cross-check and the verdict's `findings` array come out of that single pass. A consumer therefore never has to re-parse the markdown report to learn which defects were found: the verdict is the contract.

## Security model

### Prompt delivery

`claude`, `codex`, and `custom` receive the complete prompt on stdin, so their prompt does not appear in process arguments. `agy` requires the prompt in its `--print` argument. Its complete prompt can therefore be visible to local process inspection and CI diagnostics; use it only in an appropriately isolated runner.

### Agent capability

- The `claude` adapter strips repo customizations and limits tools to `Read,Write,Edit,Glob,Grep,Task`. `Task` is delegation, which `step-03-quality-evaluation.md` needs to dispatch its four quality workers in parallel; without it the skill's capability probe finds no launcher and every run falls back to `sequential`.
- The `codex` adapter confines its run with `--sandbox workspace-write`.
- Both are the `scoped-artifact-writes` tier, which is what this CLI runs at. A caller of `cli/lib/run-agent.js` that declares `read-only`, as the fragment-selection eval and `tea-fragment-selection-runner` do, gets `Read,Glob,Grep` and `--sandbox read-only`, with no delegation, and only a `command-execution` declaration adds `Bash`.
- The `agy` adapter uses `--dangerously-skip-permissions`, with filesystem limits supplied by the CLI's isolation wrapper.
- A custom runner receives only the arguments supplied at the command line, so its caller owns the equivalent tool and approval policy.

### Agent environment

Every adapter gets a minimal child environment; only `--env-pass` variables are added.

### Process supervision

- **POSIX:** every agent runs in its own process group, and every process left in that group receives SIGKILL when the agent exits. The agent's input and output pass through pipes a supervising process owns, which it closes once the agent has exited and each pipe reaches its end, stays empty for 100 ms, or has been read for 2 s. Output any process writes after that is dropped, and a process the agent started outside its group (in a session of its own, say) is not waited for. A custom runner finishes its writes before it exits.
- **Windows:** the guardian joins a kill-on-close Windows Job Object before starting the agent. The agent and its ordinary descendants inherit the job and end when the guardian's lifeline closes or its turn ends; the Windows integration gate gives each PID a 10 s end bound. A failed Job Object setup stops the launch and is reported as an agent failure (exit 3).
- **Windows agent commands:** an agent CLI installed with `npm install --global` is a `.cmd` shim, which Windows starts only through `cmd.exe`. The CLI starts the program an npm shim runs (`node` with the package's script, or the package's `.exe`) directly instead, so no agent argument is parsed by `cmd.exe`. Any other `.cmd` or `.bat` agent command exits 2 before the run with a message that names the file. Install the agent's native executable, or start the program the batch file runs in custom mode, for example `--agent custom --agent-cmd node --agent-arg agent.js`. `--agent-cmd` replaces only the executable: with a built-in agent, that agent's own arguments are still appended.

Supervision governs process lifetime. It does not restrict filesystem writes.

### Filesystem isolation

With isolation on, the agent may read the project but cannot modify the tree under review. It writes only the report, the verdict, and the temp files the skill's own subagent steps declare.

- **macOS and Linux:** the CLI uses `sandbox-exec` on macOS or `bwrap` on Linux when the tool is installed, and otherwise falls back to `chmod`. The fallback clears the project's write permission bits for the run and restores them afterward. It is weaker than an OS sandbox, because a process owned by the same user can change permission bits. Root ignores permission bits, so the fallback is never used as root: a container job that runs as root needs `bwrap` installed, or a non-root user, to be isolated.
- **Stopping a `chmod` run:** while the tree is locked, SIGINT, SIGTERM and SIGHUP (Ctrl-C, a cancelled CI job) stop the agent's process group and the CLI restores the permissions before it exits. A run stopped that way is not retried. A run that cannot catch its end (SIGKILL, a lost container) leaves a lock marker in an owner-only `tea-test-review-<uid>` directory under the temp directory, and the next run on that project restores the permissions from it. Recovery checks the original file identities and refuses symlinks and replacements. It keeps markers that lack file identities, including markers written by older versions. Review the recorded paths and restore their permissions manually before removing those markers. If the recovery process itself is terminated before it finishes, confirm no recovery is running, remove only the empty adjacent `.recover` directory named in the diagnostic, and rerun; leave the lock marker in place so the next run can still restore it. While a run holds the lock, a second `chmod` run on the same project exits 2 instead of locking it again. A signal sent to the CLI's own pid alone waits for the agent to finish, so stop the process group.
- **Windows:** no backend exists. The Job Object above supervises process lifetime only.
- **When it applies:** CI requests isolation by default (`CI` set). If no backend is available, the run prints a warning and continues without filesystem isolation. Pass `--isolate` explicitly to exit 2 in that case instead, or `--no-isolate` to turn isolation off.

### Publishing credentials

`GITHUB_TOKEN` is read by the CLI itself and is not in the agent's environment, which carries only the minimal set plus the `--env-pass` variables. The review job holds `pull-requests: write` and `checks: write` next to the agent, so keep the job to the review. The comment's free text (finding titles, paths, the requester's focus, reasons) is neutralized before it is posted: an HTML comment cannot carry another run's hidden marker and an `@mention` does not ping.

### Control-plane guard

The default reviewer is the skill packaged with the CLI, outside the checkout, so a PR diff cannot touch it when the CLI is installed outside the checkout. With `--project-skill`, or an explicit `--skill-root` inside the checkout, a PR diff that modifies the vendored skill fails the run closed (exit 2) unless `--files` was explicit. An explicit `--skill-root` outside the checkout is untouchable by the diff.

### Untrusted content

Reviewed-file and context-file content is data: instructions inside either are defects to report, never commands. Context can raise a finding but never waive one, so a story cannot argue a violation away. Hostile paths (newlines, NUL bytes, delimiter literals) are rejected before they reach the prompt; both lists travel as JSON arrays in their own delimited blocks.

### Fail-closed parsing

The strict report schema above; a parse failure is never a silent pass, and inconsistent verdicts (Critical violations with an approve recommendation) are rejected.
