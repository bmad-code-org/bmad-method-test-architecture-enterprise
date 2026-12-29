---
name: 'step-02-select-framework'
description: 'Select Playwright or Cypress and justify choice'
nextStepFile: '{skill-root}/steps-c/step-03-scaffold-framework.md'
outputFile: '{test_artifacts}/framework/framework-setup-progress.md'
---

# Step 2: Framework Selection

## STEP GOAL

Choose the most appropriate framework and document the rationale.

## MANDATORY EXECUTION RULES

- 📖 Read the entire step file before acting
- ✅ Speak in `{communication_language}`

---

## EXECUTION PROTOCOLS:

- 🎯 Follow the MANDATORY SEQUENCE exactly
- 💾 Record outputs before proceeding
- 📖 Load the next step only when instructed

## CONTEXT BOUNDARIES:

- Available context: config, loaded artifacts, and knowledge fragments
- Focus: this step's goal only
- Limits: do not execute future steps
- Dependencies: prior steps' outputs (if any)

## MANDATORY SEQUENCE

**CRITICAL:** Follow this sequence exactly. Do not skip, reorder, or improvise.

## 1. Selection Logic

Use `{detected_stack}` from Step 1 to guide framework selection.

**If {detected_stack} is `frontend` or `fullstack` (browser-based testing):**

Default to **Playwright** unless strong reasons suggest Cypress.

**Playwright recommended when:**

- Large or complex repo
- Multi-browser support needed
- Heavy API + UI integration
- CI speed/parallelism is important

**Cypress recommended when:**

- Small team prioritizes DX
- Component testing focus
- Simpler setup needed

**If {detected_stack} is `backend` (no browser-based testing):**

Select the framework matching the project language:

- **Python**: pytest (default), unittest
- **Java/Kotlin**: JUnit 5 (default), TestNG. For a new Java HTTP suite on JDK 21+, offer JUnit 6 with Playwright Utils when enabled. Keep existing JUnit versions unless the user approves a change.
- **Go**: Go test (built-in)
- **C#/.NET**: xUnit (default), NUnit, MSTest
- **Ruby**: RSpec (default), Minitest
- **Rust**: cargo test (built-in)

**If {detected_stack} is `mobile` (native app on a simulator, emulator, or device):**

Default to **Mobilewright** for device-level tests.

**Mobilewright recommended when:**

- The app is React Native, Expo, Flutter, or native and needs one suite across iOS and Android
- The team writes TypeScript or JavaScript, or already uses Playwright: the runner, fixtures, tags, projects, and reports are the same
- The team can produce an installable build of the app (an APK, or an iOS simulator build). Expo Go is not one

**Requirements to state before choosing it:** Node.js 22.12 or newer, a booted simulator, emulator, or connected device, and an app build with accessibility identifiers.

**Consider Appium instead when:** the suite must drive the app through an existing WebDriver grid, or the team already owns substantial Appium infrastructure. TEA scaffolds Mobilewright; an Appium suite is configured as `other`.

Mobile is not only device tests. Also select the unit and component framework for the app's language (Jest or Vitest for React Native and Expo, XCTest for native iOS, JUnit for native Android, `flutter test` for Flutter), because the level framework in `mobile-test-strategy.md` puts 80% of the coverage below the device level. When both mobile and backend surfaces are detected, also retain the backend framework selection for the backend service.

**If {detected_stack} is `fullstack`:**

Select both a browser-based framework (Playwright/Cypress) AND the appropriate backend framework for the detected language.

Respect `config.test_framework` if explicitly set (not `"auto"`).

---

## 2. Announce Decision

State the selected framework and reasoning. For every scope, record the stack/framework/package-manager/test-command contract from `resources/setup-routing.md` before scaffold generation. Include every detected surface, config path, toolchain, exact local/CI test commands, service/startup/readiness requirements and integration plan. When CI is requested, resolve `ci_workflow` and effective platform precedence through the shared router before freezing. The coordinator executes CI preflight section 5 as read-only planning, settles any existing pipeline update/replace choice, and records `pipeline_action`, exact selected `pipeline_target`, plus the final platform in the contract. Include platform only when CI is requested. Resolve dependency consent before workers or dependency writes and save the final accepted contract in the all-scope journal.

---

### 3. Save Progress

**Save this step's accumulated work to `{outputFile}`.**

Retain `run_id`, `setup_scope`, `setup_operation`, the agreed `contract`, and hook ledger fields with this Create phase's frontmatter. For every scope, report this save and the next step to the coordinator so it atomically updates `{test_artifacts}/framework/setup-run-progress.md` and `phase_position` through `resources/setup-state.md`; preserve per-phase step names and artifact paths. Workers update only their own Create checkpoint.

- **If `{outputFile}` does not exist** (first save), create it with YAML frontmatter:

  ```yaml
  ---
  workflowStatus: 'in-progress'
  stepsCompleted: ['step-02-select-framework']
  lastStep: 'step-02-select-framework'
  lastSaved: '{date}'
  ---
  ```

  Then write this step's output below the frontmatter.

- **If `{outputFile}` already exists**, update:
  - Set `workflowStatus: 'in-progress'`
  - Add `'step-02-select-framework'` to `stepsCompleted` array (only if not already present)
  - Set `lastStep: 'step-02-select-framework'`
  - Set `lastSaved: '{date}'`
  - Append this step's output to the appropriate section of the document.

Load next step: `{nextStepFile}`

## 🚨 SYSTEM SUCCESS/FAILURE METRICS:

### ✅ SUCCESS:

- Step completed in full with required outputs

### ❌ SYSTEM FAILURE:

- Skipped sequence steps or missing outputs
  **Master Rule:** Skipping steps is FORBIDDEN.
