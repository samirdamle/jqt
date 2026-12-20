# ADR-0005: Standard Library, Extensions, and Execution Model

- **Status:** Accepted
- **Date:** 2026-12-19
- **Proposal references:** §7, §10.6–§10.7, §13 #11, #12, #13
- **Interview log:** [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md)

## Context

JQT aims to offer a rich, Lodash-inspired standard library without tying the language specification to JavaScript or Lodash quirks. It also needs a safe extension model for host-application functions and a clear execution model that supports single objects, arrays, and streams cleanly.

## Decision

### 1. Lodash compatibility and v1 standard library (§13 #11)
- JQT ships a **curated, JSON-pure v1 allowlist** partitioned into `Core` and `Standard` categories.
- Raw Lodash functions are **never** exposed indiscriminately.
- All v1 built-in functions must:
  - Be pure and deterministic (never mutate source inputs or rely on ambient clock/randomness unless explicitly designed and scoped).
  - Operate strictly on JSON values plus JQT's `MISSING` sentinel (no `undefined`, `NaN`, `Infinity`, `Symbol`, functions, or prototype-chain lookups).
  - Define explicit deviations from Lodash (for example, `$set` returns a new object; `$compact` strips `MISSING` and `null` only — preserving `false`, `0`, and `""`).
  - Guard against prototype pollution (reject `__proto__`, `constructor`, `prototype` hazards or use null-prototype maps in JS implementations).
- Implementation dependencies (such as Lodash, if used internally) must be version-pinned and never dictate the spec.
- Portability is enforced by a **language-agnostic JSON conformance test suite**.

### 2. Custom application functions and sandboxing (§13 #12)
- Applications register custom functions through a host registry using **namespaced names**: `$ext.<namespace>.<name>` (for example, `$ext.billing.taxRate`).
- Built-in `Core` and `Standard` names cannot be overridden by default.
- Each registered function supplies a metadata descriptor:
  - `name` (namespaced identifier)
  - `version` (semver string)
  - `inputSchema` / `outputType` (for validation and documentation)
  - `pure` (boolean; default `true`)
  - `deterministic` (boolean; default `true`)
  - `handler` (callable implementation)
- Evaluators enforce **configurable execution budgets** covering recursion depth, evaluation steps, timeout, and output size. Violations raise a structured `BUDGET_EXCEEDED` error.

### 3. Execution model (§13 #13)
- The **core evaluation contract** is pure and per-document:
  - Evaluates `?` (if present) against a single source document.
  - If `?` does not match, returns a non-match sentinel (record excluded).
  - If `?` matches (or is omitted), evaluates `>` against the source document and returns the transformed JSON value.
- **Batch (`array`)** and **streaming (NDJSON / async iterator)** execution are thin adapters layered over the single-document kernel.
- Within a single document, array operations (`$map`, `$filter`, `$reduce`, `$groupBy`, `$sortBy`, `$sum`, etc.) transform embedded arrays directly.
- Cross-record pipeline stages (top-level streaming group/sort/join) are deferred to a future specification layer so v1 semantics stay small, deterministic, and trivially parallelizable.

## Alternatives Considered

- **Expose most Lodash functions directly:** Rejected because JS-specific behavior (`undefined`, mutation, `_.compact` dropping `false`/`0`/`""`, prototype risks) breaks language purity and cross-runtime portability.
- **Flat `$name` registry for custom functions:** Rejected because future JQT stdlib additions could collide with user-defined function names.
- **First-class stream pipeline syntax in v1:** Rejected to avoid over-scoping v1 before the per-document kernel and conformance suite are proven.

## Consequences

- **Positive:** JQT stays independent of Node.js/Lodash and can be implemented cleanly in TypeScript, Rust, Go, or Python against one conformance suite. Host extensions cannot silently shadow built-ins or hang evaluation. Batch and streaming adapters reuse one engine.
- **Follow-up:** Author the v1 `Core` and `Standard` function inventory spec (names, signatures, error rules, Lodash deviations) and the JSON conformance suite schema.
