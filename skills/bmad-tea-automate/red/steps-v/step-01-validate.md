---
name: 'step-01-validate'
description: 'Validate workflow outputs against checklist'
outputFile: '{test_artifacts}/atdd/atdd-validation-report-{validation_scope}-{run_timestamp}.md'
validationChecklist: '{skill-root}/red/checklist.md'
---

# Step 1: Validate Outputs

For a `skip-and-report` checklist, scaffold requirements apply to the testable subset. Read the full registry from `acceptanceCriteria` or the acceptance-criteria section of a legacy checklist. Check each `unusableCriteria` entry and skipped scaffold row against that registry. A skipped ID needs its criterion text in the full registry and a skip reason in the checklist. Record a missing registry entry as a coverage gap. A documented unusable criterion needs no scaffold.

## STEP GOAL:

Validate outputs using the workflow checklist and record findings.

## MANDATORY EXECUTION RULES (READ FIRST):

### Universal Rules:

- 📖 Read the complete step file before taking any action
- ✅ Speak in `{communication_language}`

### Role Reinforcement:

- ✅ You are the Master Test Architect

### Step-Specific Rules:

- 🎯 Validate against `{validationChecklist}`
- 🚫 Do not skip checks
- 🚫 Never overwrite an existing validation report

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Write findings to `{outputFile}`

## CONTEXT BOUNDARIES:

- Available context: user-selected workflow outputs and checklist
- Focus: validation only
- Limits: do not modify outputs in this step

## MANDATORY SEQUENCE

**CRITICAL:** Follow this sequence exactly.

### 1. Select Scope and Resolve Report Path

Use the artifact paths the user supplied with the Validate request. If none were supplied, list the likely outputs for this workflow and ask which exact file or files to validate. When several candidates exist, do not guess.

Likely outputs for this workflow:

- `{test_artifacts}/atdd/atdd-checklist-{story_key}.md` (one per story)
- the red-phase test files listed in that checklist

Files written by older TEA versions sit at the root of `{test_artifacts}`: `{test_artifacts}/atdd-checklist-{story_key}.md`. Offer them as candidates when present.

Read the selected artifacts. Derive `validation_scope` from their shared story, epic, system, pull request, or other meaningful scope. Use an artifact basename without its extension when no broader scope is available. Normalize the value to lowercase ASCII with only letters, numbers, and single hyphens. Remove leading and trailing hyphens. Ask for a short scope label if normalization leaves an empty value.

Set `run_timestamp` to the current UTC time with milliseconds in `YYYYMMDDTHHmmssSSSZ` format and resolve `{outputFile}` with both values. Create the `{test_artifacts}/atdd/` folder if it does not exist. Atomically reserve that path using an exclusive-create operation that fails if the file already exists. A separate existence check followed by a normal write is forbidden. On collision, generate a fresh timestamp, resolve a new path, and retry exclusive creation until it succeeds. Initialize the reserved file with `validation_scope`, `run_timestamp`, `validated_artifacts`, and `status: IN_PROGRESS`. This run may update only the file it reserved. If the workflow stops, leave that reservation in place. Never delete, truncate, or reuse a report from another run. Always refuse to overwrite prior validation history.

### 2. Load Checklist

Read `{validationChecklist}` and list all criteria.

### 3. Validate Outputs

Evaluate outputs against each checklist item.
Execution and healing checklist items inspect existing evidence only: record PASS/WARN/FAIL or unavailable execution.
Do not run-and-heal, repair tests, require a passing full suite, or change Create checkpoints.
A validation report completes even when its verdict is FAIL.

For ATDD test artifacts, reconstruct the criterion registry from the selected checklist. Confirm supplied ids were preserved and generated ids follow the lowest-unused `AC-<n>` rule in source order. Use the pytest function docstring or JUnit display name as the native title. Extract all `\bAC-\d+\b` tokens from every executable leaf title. Require exactly one token and require it to exist in the registry. Require exactly one red-phase leaf per testable criterion. For every scaffold, confirm the first assertion directly isolates the exact newly promised status, scalar, or property. Confirm API setup responses from unimplemented endpoints remain opaque before that assertion. For each E2E scaffold, confirm the criterion-defining assertion is the first potentially failing operation and owns the complete browser journey.

### 4. Write Report

Replace the `IN_PROGRESS` body in this run's reserved `{outputFile}` with the final validation report. Include PASS/WARN/FAIL per section plus the original `validation_scope`, `run_timestamp`, and `validated_artifacts` metadata. Record every selected artifact using its exact project-relative path.

## 🚨 SYSTEM SUCCESS/FAILURE METRICS:

### ✅ SUCCESS:

- Validation report written
- All checklist items evaluated
- All selected artifacts recorded in the report

### ❌ SYSTEM FAILURE:

- Skipped checklist items
- No report produced

## On Complete

Execute the non-empty `workflow.on_complete` retained from selected-mode activation as the final terminal instruction, then exit normally; never run the other mode's hook.
If it was not retained, resolve it from the selected key:

Run: `uv run "{project-root}/_bmad/scripts/resolve_customization.py" --skill "{skill-root}" --project-root "{project-root}" --key {workflow-key}.on_complete`

If the resolver succeeds and returns a non-empty value for `{workflow-key}.on_complete`, execute that value as the final terminal instruction before exiting.

If the resolver fails or returns no output, use the selected `workflow.on_complete` block already resolved during activation (or resolve the selected defaults/team/user files with the same structural merge rules).
Execute its non-empty value as the final terminal instruction.
An explicitly resolved empty value means no completion hook; exit normally.
