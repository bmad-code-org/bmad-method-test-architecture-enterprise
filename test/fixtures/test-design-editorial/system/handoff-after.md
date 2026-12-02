# TEA → BMAD Integration Handoff

## Purpose

This document connects TEA's test design outputs to BMAD's epic and story decomposition workflow.

## Epic-Level Integration Guidance

### Risk References

- R-001 (score 9) and R-002 (score 6) are the P0 risks. Every epic that touches exports carries them.

## Story-Level Integration Guidance

### P0/P1 Test Scenarios → Story Acceptance Criteria

- P0-001 (R-001): When a batch fails partway, the Ledger Export Service shall leave no consumer-visible file.
- P0-002 (R-002): When a request for tenant B's export carries a signature made with tenant A's key, the Ledger Export Service shall respond `401` with the body `{"error":"signature_tenant_mismatch"}`.
- P1-001 (R-003): Given a 1,000,000-row export, When the export runs, Then it finishes in < 15 minutes.

## Risk-to-Story Mapping

| Risk ID | Category | P×I | Recommended Story/Epic       | Test Level |
| ------- | -------- | --- | ---------------------------- | ---------- |
| R-001   | DATA     | 9   | Epic 2: Atomic export writes | API        |
| R-002   | SEC      | 6   | Epic 3: Per-tenant signing   | API        |
| R-003   | PERF     | 4   | Epic 2: Export performance   | API        |
