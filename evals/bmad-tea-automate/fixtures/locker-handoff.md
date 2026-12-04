---
testMode: red
runScope: story
runKey: story-4-2-reserve-a-locker
storyKey: 4-2-reserve-a-locker
workflowStatus: completed
stepsCompleted:
  [step-01-preflight-and-context, step-02-generation-mode, step-03-test-strategy, step-04c-aggregate, step-05-validate-and-complete]
lastStep: step-05-validate-and-complete
unusable_criteria: skip-and-report
acceptanceCriteria:
  - id: AC-1
    text: A member can reserve an available locker.
  - id: AC-2
    text: A member can choose a confirmation channel.
unusableCriteria:
  - id: AC-3
    reason: The acceptance criterion does not specify which response to assert.
---

# Locker handoff

This checkpoint covers the reservation API before the feature lands.

| Criterion | Scaffold                             |
| --------- | ------------------------------------ |
| AC-1      | `tests/api/reservations.spec.ts`     |
| AC-2      | `tests/api/reservations.spec.ts`     |
| AC-3      | Skipped because the response is open |
