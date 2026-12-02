# TEA → BMAD Integration Handoff

## Purpose

This super helpful document bridges TEA's test design outputs with BMAD's epic and story decomposition workflow.

## Epic-Level Integration Guidance

### Risk References

- R-001 (score 9) and R-002 (score 6) are the P0 risks that really need to be front and center for every single epic that touches exports.

## Story-Level Integration Guidance

### P0/P1 Test Scenarios → Story Acceptance Criteria

- P0-001 and P0-002 (R-001, R-002): Basically, exports should be robust and secure in every situation, so a batch that fails partway should never leave a consumer-visible file behind and a request for tenant B's export that is signed with tenant A's key should get rejected with `401` and the body `{"error":"signature_tenant_mismatch"}`.
- P1-001 (R-003): Given a 1,000,000-row export, When the export runs, Then it finishes in < 15 minutes.

## Risk-to-Story Mapping

| Risk ID | Category | P×I | Recommended Story/Epic         | Test Level |
| ------- | -------- | --- | ------------------------------ | ---------- |
| R-001   | DATA     | 9   | Epic 2: Atomic export writes   | API        |
| R-002   | SEC      | 6   | Epic 3: Per-tenant signing     | API        |
| R-003   | PERF     | 4   | Epic 2: Export performance     | API        |
