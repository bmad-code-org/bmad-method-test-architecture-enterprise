---
title: 'How to Evaluate a Skill or Agent with TEA'
description: Check a skill or an agent against requirements you confirm, from the Evaluate conversation to a scored run
---

# How to Evaluate a Skill or Agent with TEA

**Bottom line:** Use Evaluate to check whether your skill or agent follows the requirements you confirm, and whether the evaluation can detect known defects. Start Evaluate in your coding agent and point it at the target.

Your coding agent handles this sequence:

1. **Confirm requirements.** Agree on behavior, boundaries, evidence, and important failures in `requirements.md`.
2. **Author, then check.** The skill writes the contract, probes, oracles (evidence checks), and any mutations. `check` validates these files; it does not author them.
3. **Preflight.** In a confined disposable project copy, each seeded mutation being qualified must show: clean pass → expected failure with the planted defect → original bytes and mode restored → clean pass again.
4. **Run.** `run` repeats preflight, executes the required clean and defective trials at the configured count, and seals evidence. An uncaught qualified defect exposes a detection gap.
5. **Score.** `score` uses `eval-quality` to assess that evidence: clean controls, catches or misses, and coverage gaps. Catching a broken target is a success for the evaluation, not a pass for the defective target.

The commands below let you inspect or repeat this work.

This guide's minimal smoke example has one clean control, one trial, and no seeded defect. It checks runner behavior, not defect detection. Use the [first-skill tutorial](/docs/tutorials/evaluate-your-first-skill.md) for a clean-and-mutated example.

## When to Use This

- You wrote a skill and want evidence that it follows its own instructions
- You run an agent from a command line and want checks on the decisions it makes
- You changed a prompt or a rule file and want to know whether the behavior moved

## Prerequisites

- Node.js 22.20 or later
- A host that can confine processes: macOS with `sandbox-exec` and `log stream`, or Linux with Bubblewrap (`bwrap`) and `strace`.
  A host with neither stops `preflight` and `run` with exit 12 and names what is missing.
- For an agent that calls a model: the name of its credential variable and, on Linux, the hosts it connects to

## Steps

### 1. Start the Evaluate Skill

- **Claude Code / Cursor / Windsurf:** `/bmad-tea-evaluate`
- **Codex:** `$bmad-tea-evaluate`
- **Inside a `/bmad-tea` chat:** `EV`

Full invocation rules: [Invoking a TEA Skill](/docs/reference/commands.md#invoking-a-tea-skill).

Tell the skill what to evaluate, for example:

```text
Evaluate the skill in skills/refund-review.
```

The skill inspects the target first.
It reads the entry points, the documented promises, the existing tests and the failure history, then classifies the target.
A skill runs through the generic `tea-skill-runner` command.
An agent runs through its own non-interactive command, or through `tea-skill-runner` when it has none.
When a description fits two kinds, the skill asks which behavior you want proven.

The skill then asks six questions that inspection cannot answer:

1. Which decisions matter most
2. Which outputs count as proof
3. Which commands, endpoints and files are in scope
4. Where the behavior changes at a boundary
5. Which time, budget and secret limits apply
6. Which failures happened or would hurt most

It writes your answers as a requirements statement and stops until you confirm it.
The confirmed text becomes `requirements.md`, and the skill records its digest in `evaluation.json`.

After confirmation the skill designs the probes, authors the contract and the oracles, and writes the target entry.
It installs the private package that provides `tea-evaluate` and the skill runner:

```bash
npm install --prefix evals
```

The install puts the runner at `evals/node_modules/.bin/tea-skill-runner`.
Every evaluation folder lives under `evals/` by default.
The example project below keeps its skill and its stand-in agent at the project root:

```text
app/
  skill/SKILL.md
  agent.js
  evals/
    node_modules/
    stub-skill-preflight/
      evaluation.json
      requirements.md
      contract.json
      probes/P-001.probe.json
      policy/evaluator-conditions.json
      policy/scoring-policy.json
      corpus-index.json
```

The example is a minimal runner smoke check: one clean control and no seeded defect.
A passed control shows only that the runner works; catching a defect takes a seeded one.
Evaluations with seeded defects add `mutations/`, and the [tutorial](/docs/tutorials/evaluate-your-first-skill.md) shows a complete clean and mutated run.

### 2. Read the Target Entry the Skill Wrote

The `registry` in `evaluation.json` lists every command a run may start.
A skill target registers the generic runner and names the skill in `launch.skillRoot`:

```json
{
  "interfaceId": "stub-skill",
  "executable": "tea-skill-runner",
  "target": "evals/node_modules/.bin/tea-skill-runner",
  "subcommandPaths": [[]],
  "artifacts": {},
  "environmentKeys": [],
  "maxElapsedMs": 160000,
  "infrastructureExitCodes": [3, 4, 5, 6],
  "egress": [{ "host": "api.anthropic.com", "port": 443, "addresses": ["160.79.104.10", "2607:6bc0::10"] }]
}
```

```json
{
  "launch": { "root": "../..", "skillRoot": "skill" },
  "workspace": { "kind": "copy", "provision": [] }
}
```

`launch.root` is the project root.
Each trial runs in a disposable copy of it, so the `target` path resolves inside the copy and the runner is part of the trial's workspace.
Keep the `target` a path inside `launch.root`.
A project whose workspace is a git checkout ignores `node_modules`, so name the install there:

```json
{ "workspace": { "kind": "git", "provision": ["evals/node_modules"] } }
```

An agent target registers the agent's own command, which must print what the oracles read and exit with an infrastructure code when it cannot run:

```json
{
  "interfaceId": "calling-agent",
  "executable": "calling-agent",
  "target": "bin/calling-agent.js",
  "subcommandPaths": [[]],
  "artifacts": {},
  "environmentKeys": [],
  "maxElapsedMs": 30000,
  "infrastructureExitCodes": [3]
}
```

The registry is a default-deny list.
A request for an executable, interface or tool that no entry carries is denied before anything starts.

The examples above come from repository fixtures whose stand-in agents call no model.
The skill entry's `egress` shows real-model wiring, which the run records.
For a real agent, three entries change:

- `environmentKeys` lists the credential variable names the agent needs.
  The run passes their host values.
- `egress` lists each host, port and resolved address the agent may reach.
  Linux enforces it, and macOS ignores it.
- The contract's interaction plan names the agent adapter that `tea-skill-runner` starts, such as `claude`.

### 3. Check the Folder

```bash
npm exec --prefix evals -- tea-evaluate check --evaluation evals/stub-skill-preflight
```

```text
tea-evaluate check: /work/app/evals/stub-skill-preflight has no authoring defects
```

`check` exits 10 and lists every defect it finds, one line each.
Fix them and run `check` again before anything else.
The [reference](/docs/reference/tea-evaluate-cli.md#check) lists what `check` validates.

### 4. Preflight the Target

```bash
npm exec --prefix evals -- tea-evaluate preflight --evaluation evals/stub-skill-preflight
```

```text
tea-evaluate preflight: leg "witness-alpha": observed
tea-evaluate preflight: leg "witness-beta": observed
tea-evaluate preflight: leg "preflight-control-observe": observed
tea-evaluate preflight: leg "preflight-control-observe-2": observed
tea-evaluate preflight: eval-quality preflight exited 0; its verdict and diagnostics are in runs/20261007T112819775Z-8e531f56 (exit 0, /work/app/evals/stub-skill-preflight/runs/20261007T112819775Z-8e531f56)
```

Preflight launches the real target in a confined disposable copy.
It sends two different requests to prove the output depends on the input, then sends the clean request twice to prove the starting state resets.
Exit 0 means the registry reaches the target and the clean control passes.

`check` has validated the evaluation files, and `preflight` has shown that the target starts and answers from a clean state.
Next, run the trials and read the score.

### 5. Run and Score

```bash
npm exec --prefix evals -- tea-evaluate run --evaluation evals/stub-skill-preflight
```

`run` repeats the preflight, qualifies each seeded defect and the clean control, then runs every arm as a set of trials in fresh copies.
This folder holds one clean control and one trial:

```text
tea-evaluate run: probes/P-001.probe.json: qualified; its baseline passed
tea-evaluate run: clean: trial 1 of 1
tea-evaluate run: 1 trial set(s) of 1 trial(s) sealed over clean; score them with tea-evaluate score --run 20261007T112821798Z-9c1c180d (exit 0, /work/app/evals/stub-skill-preflight/runs/20261007T112821798Z-9c1c180d)
```

After a successful run, score it; with no `--run`, `score` takes the most recent run:

```bash
npm exec --prefix evals -- tea-evaluate score --evaluation evals/stub-skill-preflight
```

`score` hands each probe to eval-quality and prints its exit:

```text
tea-evaluate score: scoring run 20261007T112821798Z-9c1c180d
tea-evaluate score: P-001: eval-quality score exited 0
tea-evaluate score: strength aggregate: eval-quality aggregate-strength exited 0
tea-evaluate score: eval-quality score ran for 1 probe(s) of run 20261007T112821798Z-9c1c180d; each call's diagnostics and evidence are in runs/20261007T112821798Z-9c1c180d/scores/20261007T112829281Z-36dd5e16 (exit 0, /work/app/evals/stub-skill-preflight/runs/20261007T112821798Z-9c1c180d)
```

A folder with seeded defects adds a `mutated:<id>` set of trials for each one, as [How to Read the Gaps and Fix Them](/docs/how-to/evaluate/read-the-gaps-and-fix-them.md) shows.

Once the folder checks clean, steps 3 to 5 also run as one command with one call budget:

```bash
npm exec --prefix evals -- tea-evaluate auto --evaluation evals/stub-skill-preflight --budget 50
```

`auto` lints the corpus, qualifies each seeded probe on its own, runs with those qualifications reused and scores, and stops before any rung the budget cannot cover; a stop prints `triage:` lines naming each failure's class and the next command (see [auto](/docs/reference/tea-evaluate-cli.md#auto)).

### 6. Read the Run

Only `score` produces a PASS, WAIVED, or CONCERNS verdict; a successful `run` means trials were recorded. Both exit 0 when successful.
Read the verdict and outcome states from the run's newest score:

```bash
(cd evals/stub-skill-preflight/runs && cd "$(command ls | tail -n 1)/scores" && cd "$(command ls | tail -n 1)" &&
  grep -o '"contractVerdict":"[A-Z]*"' P-*/evidence-artifact.json &&
  grep -o '"state":"[a-z-]*"' P-001/evidence-artifact.json | sort -u)
```

```text
"contractVerdict":"CONCERNS"
"state":"passed-clean-control"
```

The clean control reads `passed-clean-control`.
In a folder with a seeded defect, check that the defect reads `caught`: seeding one does not guarantee the checks catch it, and a defect they miss reads `missed`.
The CONCERNS verdict lists coverage gaps that still need probes.
[How to Read the Gaps and Fix Them](/docs/how-to/evaluate/read-the-gaps-and-fix-them.md) shows how to close them.

Then read what the run executed under:

```bash
(cd evals/stub-skill-preflight/runs && grep -A8 '"confinement"' "$(command ls | tail -n 1)/run.json")
```

```text
  "confinement": "seatbelt",
  "egress": [
    {
      "interfaceId": "stub-skill",
      "hosts": [
        "api.anthropic.com:443"
      ]
    }
  ],
```

`confinement` is `seatbelt` on macOS, `bubblewrap` on Linux, or `opt-out` when `evaluation.json` sets `"confinement": false`.
Only a `bubblewrap` run holds an agent to its `egress` list.

<a id="if-preflight-exits-3-with-mount-outside-allowlist"></a>

## If Preflight Reports a Path Outside the Workspace

If `preflight` exits 3 with `mount outside allowlist`, ask Evaluate to inspect the path the target opened.
For an installed skill runner, the agent can point the registry at its path inside the disposable workspace and rerun `check` and `preflight`.
Review unexpected access to credentials or other projects before allowing it.

[Where the runner lives](/docs/reference/tea-evaluate-cli.md#where-the-runner-lives) has the exact configuration and platform diagnostics.

## If Your Target Already Has Known Defects

Ask Evaluate to record a before state when a known defect makes the clean control fail.
The skill labels the failing control and runs it with `--before-state` so you have a record to compare after the fix.
That result cannot become a baseline.
After the target is fixed, ask Evaluate to run it again, then review and accept the clean result.

[Record a before state](/docs/reference/tea-evaluate-cli.md#record-a-before-state) gives the probe fields, command and exit behavior.

## How You Know It Worked

- `check` prints `has no authoring defects`
- `preflight` exits 0
- `run` exits 0 and prints the `sealed over` line
- `score` exits 0, the clean control reads `passed-clean-control` and each seeded defect reads `caught`
- `run.json` names the confinement you expect

## Related Guides

- [How to Read the Gaps and Fix Them](/docs/how-to/evaluate/read-the-gaps-and-fix-them.md): Close the coverage gaps a run reports
- [How to Compare Runs and Accept a Baseline](/docs/how-to/evaluate/compare-runs-and-accept-a-baseline.md): Keep an accepted result to compare later runs against
- [How to Choose an Evaluator and Calibrate a Judge](/docs/how-to/evaluate/choose-an-evaluator-and-calibrate-a-judge.md): Pick the layer that reads the target's output

## Reference

- [tea-evaluate CLI](/docs/reference/tea-evaluate-cli.md): Every command, option and exit code
- [Exit codes](/docs/reference/tea-evaluate-cli.md#exit-codes)
- [File-system confinement](/docs/reference/tea-evaluate-confinement.md#file-system-confinement)
- [The evaluation folder](/docs/reference/tea-evaluate-cli.md#the-evaluation-folder)
- [How Evaluate Works](/docs/explanation/how-evaluate-works.md): Why runs are confined and scored this way
