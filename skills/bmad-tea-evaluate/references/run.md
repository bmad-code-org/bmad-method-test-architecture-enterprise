# Run

Run from the sealed evaluation folder after its target registry, evaluator, mutations, policy and conditions pass `check`. Save each command, exit status, stderr and resulting artifact path in the run log. Stop the command sequence on a nonzero stage exit; retain diagnostics and route the failure through the gaps guide before retrying. eval-quality alone decides verdict and strength.

## Protect the target's Git state

A `git` workspace makes detached worktrees from `launch.root`. Every worktree of one repository shares its Git common directory, including refs, config and hooks. When confinement is disabled, Evaluate checks that shared state before and after qualification and trials. A branch creation, commit, rebase, fetch, push that updates tracking refs, worktree addition, hook edit, or test that writes refs in another worktree can stop an unconfined run with exit 12 after a costly target call. Separate worktrees alone do not isolate this state.

Before the first live preflight, resolve `launch.root` and run `git -C <launch-root> rev-parse --git-common-dir`. Record the resolved common directory and target commit in the run log. If development or CI-related Git work must continue in the same repository during a long evaluation, use a dedicated clone with its own `.git` directory as `launch.root`. Confirm its common directory differs from the active development repository, update `evaluation.json`, then repeat `check`, `compile`, `seal` and `preflight`. A local clone may share object files but has independent refs; do not add a worktree to the active repository as the substitute.

When the target uses the active repository, reserve a repository-wide Git quiet period before the first live preflight and keep it through `run` and `score`. During that period, do not commit, branch, rebase, fetch, push, add worktrees, edit hooks or config, or run tools that change refs in any worktree sharing its common directory. Read-only status inspection and `tea-evaluate status --follow` can continue. If a run stops for shared Git state, record its command, exit 12 and diagnostic as an infrastructure stop, establish an independent clone or quiet period, and rerun; it has no scored verdict.

## Install the private latest-spec runtime

In `{tea_evaluations_folder}`, create a private `package.json` with TeA and eval-quality as `devDependencies` at the `latest` spec. The adopter decides whether to track this manifest and its lockfile for reproducibility. Keep the installed versions in the run log. Node >=22.20.0 is required. Install with `npm install --prefix {tea_evaluations_folder}`. Stage 6 installs `assets/evaluation-folder.gitignore` as `<evaluation-folder>/.gitignore` before the first preflight; verify that it still ignores `runs/`, `compiled-contract.json` and `sealed-brief.json` before this run. When `{project-root}` is TeA's own package, invoke `node cli/evaluate.js` from the repository root for TeA commands so the local source is tested. Use the same local engine installation for `eval-quality`.

<!-- example:package -->

```json
{ "private": true, "devDependencies": { "eval-quality": "latest", "bmad-method-test-architecture-enterprise": "latest" } }
```

## Run the ladder with auto

`tea-evaluate auto` is the default path from a checked folder to a scored development run: one command, one budget, one report. Ask the adopter once for the call budget, then run it and report what it prints; do not run `estimate`, `preflight`, `run` and `score` by hand unless a stop asks for one of them.

```sh
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate auto --evaluation <evaluation-folder> --partition development --budget <n>
```

The ladder runs these rungs and stops at the first that fails or would pass the budget:

1. `check` with the corpus lint, offline. Every lint warning (`answer-leak`, `corpus-fanout`, `probe-fanout`, `open-vocabulary`, `vocabulary-mismatch`) stops it with exit 10 before any call. Repair the case, step or schema, or record a reviewed warning in `evaluation.json` `corpusLint.allow` with the adopter's reason.
2. The estimate. A budget below the smoke rung's maximum exits 64 with the figure it needs.
3. Smoke: every seeded probe qualified on its own. A probe that fails does not stop the others, so one report names every failing probe with its triage.
4. The full `run`, with what is left of the budget as its `--max-calls`. Each qualification the smoke made is reused (the same key: same probe, mutation, steps, target bytes, registry, model and policy), so the run calls only its legs, its clean controls and its trials. It starts only when its maximum, less the qualifications actually found reusable, fits what is left.
5. `score`, which calls no target.

Add `--accept` once the adopter has reviewed a previous scored run and agreed that the next clean one becomes the baseline: the ladder then accepts it with `compare --accept --allow-gaps` and sets a pending CI plan to accepted. Every rung keeps its own exit codes, and `auto` exits with the code of the rung it stopped on.

A budget stop (exit 64) prints no triage: its message names the budget the next rung needs, so ask the adopter for that budget and rerun `auto`. Every other stop prints `triage:` lines: each failure's class (`infrastructure`, `instrument` or `possible-target`), its evidence files and the cheapest next command, usually `preflight --probe <probeId>`. Route each through `references/gaps.md` `## Read the triage`. After a repair, run `auto` again: probes whose inputs did not change are reused, so the rerun calls only what changed. Run `--partition held-out` the same way after the development review.

## Check, compile, seal and preflight

For an adopter installation, execute these commands in order. Replace `<evaluation-folder>` with the chosen folder and stop at any nonzero exit. `compile` checks the contract; `seal` freezes the brief; `preflight` exercises the actual registry and clean control. Re-run from `check` after changing an input.

```sh
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate check --evaluation <evaluation-folder>
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate estimate --evaluation <evaluation-folder> --partition development
npm exec --prefix {tea_evaluations_folder} -- eval-quality compile --in <evaluation-folder>/contract.json --out <evaluation-folder>/compiled-contract.json
npm exec --prefix {tea_evaluations_folder} -- eval-quality seal --in <evaluation-folder>/contract.json --out <evaluation-folder>/sealed-brief.json
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate preflight --evaluation <evaluation-folder> --partition development --max-calls <n>
```

The `preflight` flag is required only when `evaluation.json` declares a `partitionPlan`. A preflight with no `--partition` over one exits 64, since it would build the both view and launch the held-out request while the gap loop is still open; run `--partition held-out` only after the development review. Under a `partitionPlan` `eval-quality compile` and `eval-quality seal` cover the development view alone (see Compile and seal in `contract.md`).

`preflight` also refuses a path every one of its legs opened outside the allowlist, and `run` refuses the paths its sealed trials opened, which is the check `score` makes of each trial set's isolation manifest; each exits 3 with the paths it found. A registry entry that names `tea-skill-runner` by its bare name, with TeA installed outside the trial's workspace (under `{tea_evaluations_folder}/node_modules`, say), is refused this way; make `target` a path inside `launch.root` (`node_modules/.bin/tea-skill-runner` over a copy workspace, or over a git workspace with `workspace.provision`), or keep the bare name and list the install's directories, and the bin directory that holds its link, in `systemPaths`. The check grants nothing, so repair the setup and rerun from `check`.

Inside TeA, run `node cli/evaluate.js` from the repository root for every `tea-evaluate` subcommand, retaining its arguments. Run compile and seal through `./node_modules/.bin/eval-quality` from that same root. For example, `node cli/evaluate.js preflight --evaluation <evaluation-folder> --partition development` and `./node_modules/.bin/eval-quality compile --in <evaluation-folder>/contract.json --out <evaluation-folder>/compiled-contract.json` use the repository's one local eval-quality installation. The Stage 6 sequence uses this same branch before the first preflight.

## Budget target calls

Every target invocation of a live agent is a model call, and a stopped `preflight` or `run` restarts qualification from the first probe. Budget before the first live call:

- `check` plans the preflight legs offline over each partition's seeded probes, as eval-quality plans them from the qualified probes. A plan eval-quality refuses, such as two manifestation witnesses that claim one `legId`, is a `preflight-plan` finding (exit 10) before any target runs. Give every seeded probe its own leg ID, and never rely on a one-probe pilot to clear the full suite.
- `estimate` prints, as JSON, the minimum and maximum target invocations of `preflight` and of `run` (which includes its preflight) for the partition. The minimum is a passing run whose restored re-passes hold at the first attempt; the maximum spends every `reExecutionCap` re-pass. Read `notes` for evaluator calls it does not count (a rubric judge, a sealed-brief agent, a command evaluator). Quote both figures and the calls already spent to the adopter, and record them in the run log. Never compute the estimate by hand.
- Pass the approved remaining budget as `--max-calls <n>` on every `preflight` and `run`. A command whose maximum exceeds it exits 64 before anything starts; re-estimate after any suite change, and lower `n` by the calls each stopped run spent.
- To prove one seeded probe cheaply (a repaired mutation, a new witness), run `preflight --probe <probeId>`, repeatable, with `--partition` as above. It qualifies and plans legs over the named seeded probes alone, records them as `probeSelection` in `run.json`, and its verdict covers them alone. `run` still qualifies every probe of the partition, but reuses each qualification an earlier run made under the same inputs.
- A qualification is reused when its key matches: the probe and mutation bytes, the steps its arms ran with their operations and oracles, the target workspace's content, the registry entries and their environment, the agent CLI the runner launches, the confinement mode, the model snapshot, the scoring policy, the clean-arm tolerance and the TeA and eval-quality versions. Any change to one of them qualifies the probe again. `run.json` `reused` names each reused probe and the run it came from, and `compare` reports it. `--no-reuse` qualifies every probe again.
- When every operation of the plan declares `stateChangeMarker: false`, a seeded probe's qualification arms run only the steps its oracles read and the steps those wait for: a step named in an oracle's step's `after`, or one whose output a captured binding of it reads, is counted too. One behavior per independent step therefore costs one call per arm. An oracle that reads no plan step, or reads an interaction's `sequence`, runs the whole plan, and so do trials always.
- One intermittent clean-arm qualification failure per run is retried once and absorbed when the retry passes, recorded in `run.json` `cleanArmTolerance.absorbed` with both arms' evidence; a failure that repeats still exits 11. Declare `evaluation.json` `cleanArmTolerance` (`maxFailures` and the adopter's `reason`) to change the count; `0` turns the retry off. The tolerance never changes a scored verdict: eval-quality still scores every clean-control trial.

## Run confined

`preflight` and `run` confine every process they start, before any of them starts, through the mechanism the host provides: Seatbelt through `sandbox-exec` on macOS and Bubblewrap through `bwrap` on Linux (`apt-get install bubblewrap`). Each mechanism also needs the observer its audit reads: `log stream` on macOS, and `strace` on Linux (`apt-get install strace`, version 6.1 or later, which needs ptrace). The runtime first confines a trivial process and confirms the observer. A host with neither mechanism, a mechanism the host refuses (a kernel that forbids unprivileged user namespaces, a container that forbids a network namespace), an observer that cannot confirm itself, a temp directory inside the evaluation folder, or an evaluation folder or temp directory whose path holds a double quote, a backslash or a control character stops the command with exit 12 and names the reason. A `tea-evaluate` started from inside a Seatbelt sandbox, such as an agent's tool on macOS, is refused as well, since `sandbox-exec` cannot apply a profile there; start it from an unsandboxed terminal. Repair the named host condition and rerun `preflight`.

Set `"confinement": false` in `evaluation.json` to run the targets unconfined. `run.json` then records `"confinement": "opt-out"`, the run observes no file-system access, so its `observedMounts` are empty and carry no evidence, the target can reach the evaluation folder, and `score` says so in its summary. Use the opt-out for a target that must write outside its workspace, commit or read the project's git directory, and record the adopter's reason in the evaluation notes.

On Linux an entry runs its processes in a network namespace of their own with a loopback and nothing else, and an HTTP service the target starts stays reachable from the runtime through a bridge the runtime owns, provided the service listens on `127.0.0.1` or `::1`, since any other address stops the call.
An entry that lists hosts in `egress` also gets, for each call, a proxy the runtime owns that tunnels a request for a listed host and port and refuses every other, so the target reaches those hosts and nothing else, and no entry reaches the host's abstract Unix sockets.
macOS Seatbelt ignores the field.
A confined target cannot connect to a socket file of the host that exists when its call starts (Bubblewrap masks it and answers `ECONNREFUSED`, macOS Seatbelt denies it and answers `EPERM`), so a target that needs a host service through one opts out with `"confinement": false`.
A socket file a host process binds after the call started is reachable wherever nothing masks or denies its path: under Bubblewrap anywhere outside the masks, on macOS only inside the granted paths and the bridge's shape beneath the private root.
The reason is that seccomp cannot read a socket's path, a network namespace does not scope path sockets and AppArmor needs a profile that root loads, so Bubblewrap has no way to refuse a connection to a path once the process has started.

`run.json` records what the targets ran under. `confinement` is `seatbelt`, `bubblewrap` or `opt-out`. `egress` lists each entry that lists hosts with its `host:port` items and is `[]` when none does.
Read both before reading a verdict, and tell the adopter which hosts each entry may reach.
Only a `bubblewrap` run holds an entry to its `egress`; under `seatbelt` and `opt-out` every entry keeps the host's network.
`egressRefusals` lists each trial whose proxy refused a request, with the host, the port and the entry, and is `[]` when none did; when a trial is listed, say so before reading its verdict, since a target refused its provider fails for that reason. `hostSocketTruncation` lists each trial whose calls left sockets of other users reachable because the host held more Unix sockets than a call can hide, and is `[]` when no call was cut; when an entry is listed, say so before reading that trial's verdict.

## Run development and score

```sh
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate run --evaluation <evaluation-folder> --partition development --max-calls <n>
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate score --evaluation <evaluation-folder> --run <invocationId>
```

Use the `invocationId` emitted by `run`; it names `runs/<invocationId>/` and is the value `score --run` accepts. Each trial set has its own `runId`, which is a different identifier. The runtime qualifies mutations against a passing baseline, calibrates any rubric judge, qualifies a sealed-brief agent evaluator on the clean and mutated arms, executes clean and mutated trials through the chosen evaluator, verifies rollback, and seals records and isolation manifests. `score` delegates every probe to eval-quality and persists per-probe diagnostics under `runs/<invocationId>/scores/<scoreInvocationId>/`, plus evidence artifacts, the run-wide `strength-aggregate.json`, `interpretation.json`, `partitions.json` and `gap-view.json`. Preserve both the command exit and each per-probe exit. A clean control should resolve `passed-clean-control` and the seeded defect `caught`; read those states from the evidence artifact. If a development `score` exits 3 with no artifact, read its persisted `score.json`, stdout and stderr diagnostics and route the fault through the gaps guide. For a held-out fault, read only `gap-view.json` and reproduce the class failure in development before inspecting diagnostics.

For a long run, use its invocation ID from another terminal to read progress without disturbing the run:

```sh
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate status --evaluation <evaluation-folder> --run <invocationId>
npm exec --prefix {tea_evaluations_folder} -- tea-evaluate status --evaluation <evaluation-folder> --run <invocationId> --follow
```

Inside TeA, use `node cli/evaluate.js status` with the same arguments. `status` reads the current phase, time spent in that phase, completed and planned trials, whole-run elapsed time, completed phase durations, last heartbeat, and trial usage from the run directory. `--follow` keeps reporting changes until the run ends. The running `run` command also prints periodic heartbeat lines during a long call. If a heartbeat is old, report when it was last seen without claiming the process is still alive. Show the whole-run elapsed time alongside phase timing; the sum of trial durations omits qualification and preflight. Count a shared arm's trials once when reporting totals.

Usage in progress covers scored trials only. Qualification and preflight costs are not fully captured, so full-run cost is unknown even when all trials report. If a trial call lacks complete usage, trial cost is also unknown; the reported amount is a subtotal. An explicit reported zero is a measured zero. Progress carries no verdict and provides no ETA. Continue through `score` to read the evaluation result.

## Record a before state

A target with known defects fails its clean controls, so `run` stops with exit 11 on the first. Record that starting point with `--before-state` and keep the ordinary run for the fixed target.

Declare each known-failing control in its probe: a `qualification.noKnownDefectStatement` that begins `Known defect at this revision:` and names the defect. A passing control keeps `No known defect at this revision.` Then repeat the development `run` command above with `--before-state` appended, and `score` the new invocation as above.

Under the flag only a control that declares a known defect and whose oracles all decided, one violated, may fail its baseline; any other failing control still exits 11, and so does one with an oracle that cannot decide. The flag covers clean controls only: a seeded probe whose clean arm the defect breaks still stops preflight with exit 11, and its `qualification/<probeId>/baseline-pass.json` is the evidence a `clean-control-failure` target finding cites. It exits 64 when no selected control declares a known defect. Evidence for a declared control goes to `qualification/<probeId>/baseline-known-failing.json`, and `run.json` lists it under `beforeState` with the baseline's disposition (`violated`, or `held` when the statement is stale: update it and tell the adopter).

`score` exits 2 here when the trials of a known-failing control violate its oracles, because eval-quality scores that control `false-positive`. Read that and every other state from the evidence artifacts and compute none. The run and score summaries say `BEFORE STATE`; repeat it when you report the numbers. `compare` and `compare --accept` exit 10 on a before state, also when `beforeState` is deleted from `run.json` by hand, so never offer it as a baseline. After the repair, change the declaring statements to `No known defect at this revision.`, run without the flag and accept that run.

## Read development strength before held-out

Read the run-wide aggregate the development `score` invocation copied to `runs/<invocationId>/scores/<scoreInvocationId>/strength-aggregate.json`. The `strengthAggregate` pointer in `partitions.json`, `interpretation.json` and that invocation's `score.json` gives its `status`, which must be `copied`. eval-quality's `aggregate-strength` stage owns every count, rate, comparability and decision in the file, so copy them and compute none. For each class in `floorDecisions`, record the `floor` declared in `evaluation.json.strengthFloor` (copied beside the aggregate as `strength-floors.json`), the engine's floor decision (`meets`, `does-not-meet` or `undeclared`) with its `basis`, and the class's `eligible`, `exercised`, `caught`, `rate` and `comparable`. A class with no floor in `evaluation.json.strengthFloor` reads `undeclared` with basis `no-floor-declared`; the readings that follow apply under a declared floor. A `null` class has no eligible probe. A class with `rate: null` has eligible probes and none exercised. A class with `comparable: false` fell below `minimumTrialCount` or left an oracle unreached, and under a declared floor reads `does-not-meet` with basis `not-comparable`. None of the three is a pass. A `status` of `absent`, `refused`, `mismatch` or `failed` means no aggregate stands, so the guide makes no class-wide claim: record the status and its reason, and route the cause through the gaps guide. Each probe's own evidence artifact still carries `strength.comparable` and `strength.vector` for that one probe, which is where to read a missed probe or an uncovered class. Clean controls and canaries stay outside every denominator. Show the adopter each class decision beside the per-probe evidence and unresolved gaps. A `does-not-meet` class gets a development repair, or the adopter's declined reason on record, before held-out. Make no new verdict.

## Run held-out after development review

After the adopter confirms held-out readiness from the development evidence and recorded gaps, run `npm exec --prefix {tea_evaluations_folder} -- tea-evaluate run --evaluation <evaluation-folder> --partition held-out`, then score that invocation ID with the command form above. In TeA's own package, use `node cli/evaluate.js` from the repository root. Read held-out outcomes through `gap-view.json` only. Keep held-out probe content closed during the authoring loop; use its ID, class and outcome to identify the class needing new development evidence. When `evaluation.json` declares a `partitionPlan`, the held-out run launches only the shared steps and the held-out plan's steps, and `preflight --partition held-out` qualifies the held-out probes over that same view; keep `corpus/held-out/` closed too, and never copy a held-out request into a development file.
