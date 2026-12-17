<!--
When a spec is required: three or more of these hold:
  - touches 3+ files
  - has 4+ acceptance criteria
  - crosses a domain boundary
  - changes a schema or a public API contract
  - involves auth, permissions or personal data
Otherwise the issue text plus its acceptance criteria is enough. Keep a spec to intent and criteria: no code.
-->
# <Feature name>
Status: draft | approved | shipped    Owner: <person>    Issue: #<n>    Exec plan: [link](../exec-plans/active/<feature>.md)  <!-- completed/ once the finishing PR files it; set Status to shipped in that PR -->

## Goal
<One sentence: the outcome for the user or the system.>

## Scope
In: ...
Out: ...

## Acceptance criteria (each links to its test)
- AC1: WHEN <event> THE SYSTEM SHALL <behaviour>.  → <test file>:<test or scenario name>
- AC2: IF <unwanted condition> THEN THE SYSTEM SHALL <response>.  → <test file>:<test or scenario name>

## Roles and access
<Which roles may do what. Each needs an AC.>

## Inputs, outputs and data changes
<Fields, validation, schema changes, API contracts.>

## Edge cases and errors

## Constraints
<Performance, security, accessibility, mobile, compatibility.>

## Must not change
<Files, interfaces and behaviours that are off limits.>

## Terms
<New or changed domain terms. Update the glossary in the same PR.>
