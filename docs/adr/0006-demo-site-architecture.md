# ADR-0006: GitHub Pages Demo Site Architecture

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related strategy:** [`docs/plans/demo-site-strategy.md`](../plans/demo-site-strategy.md)
- **Related issues:** [#6](https://github.com/samirdamle/jqt/issues/6) (conformance suite), [#7](https://github.com/samirdamle/jqt/issues/7) (runtime language ADR)

## Context

JQT needs a public GitHub Pages demo and playground to explain the specification, compare JQT against existing JSON query languages, showcase examples, run live user-supplied queries, and display clear validation errors. Building a separate JavaScript mock evaluator before the real engine exists would create spec drift and duplicate maintenance.

## Decision

1. **Single real engine (no mock evaluator):** Wait for issue [#7](https://github.com/samirdamle/jqt/issues/7) (runtime choice: TypeScript ESM or Rust compiled to WASM) and the Phase 1 core engine before implementing the live playground.
2. **100% client-side Web Worker execution:** Execute parsing, static validation, evaluation, and resource-budget enforcement inside a dedicated Web Worker with zero backend servers. User JSON never leaves the browser.
3. **Zero-drift examples:** Source the playground's interactive example gallery directly from `conformance/cases/*.json` ([#6](https://github.com/samirdamle/jqt/issues/6)) so every example is verified in CI.
4. **Schema-driven validation and editor UX:** Reuse `docs/spec/jqt-v1.schema.json` for structural validation/autocomplete and map [ADR-0004](0004-missing-values-type-coercion-and-errors.md) structured errors (`code`, `phase`, `path`, `message`) to inline highlights and plain-language quick-fix suggestions.
5. **Zero-backend sharing:** Encode shareable playground state (`input`, `query`, `mode`, `execution`) in the URL fragment (`#...`) using compressed base64url with size limits and safe error handling.
6. **Phased rollout:** Ship Phase 2 MVP (overview, comparison matrix, example gallery, Worker playground, structured validator) before Phase 3 SOTA layers (clause trace, provenance highlighting, live comparator, conformance export).
7. **Deterministic quality gate:** Require ≥80% test coverage on playground logic and deterministic E2E tests covering real Worker evaluation, Worker timeout/budget handling, prototype-pollution rejection, and URL-hash round-tripping.
8. **Visual design system:** Feature `design/jqt-logo.png` (`#D5FF00` + `#000000`, with `design/jqt-logo.svg` for crisp favicon/HiDPI use) inside a soothing neutral light/dark palette (`#FAFBF8`/`#0E100C` canvas), `Inter` + `JetBrains Mono` typography, generous whitespace, hairline borders, and WCAG 2.2 AA contrast (`#D5FF00` used strictly as an accent, never as body text on light backgrounds). See [`demo-site-strategy.md`](../plans/demo-site-strategy.md) §7.

## Alternatives Considered

- **Build a standalone JS demo evaluator immediately:** Rejected because it guarantees spec drift against the real engine and wastes effort duplicating parser/validator logic.
- **Server-side evaluation API:** Rejected due to hosting cost, latency, security surface, and user privacy concerns when pasting production JSON.
- **Static textarea without Web Worker:** Rejected because heavy queries or large JSON inputs would freeze the browser main thread and prevent hard timeout termination.

## Consequences

- **Positive:** One engine serves CLI, libraries, conformance tests, and browser playground. Zero hosting cost and strong privacy posture. Gallery examples cannot go stale.
- **Negative / Tradeoff:** The live playground waits on runtime selection ([#7](https://github.com/samirdamle/jqt/issues/7)) and Phase 1 engine completion. If Rust is selected, CI must build and cache a WASM bundle.
- **Follow-up:** Keep issue [#7](https://github.com/samirdamle/jqt/issues/7) tracked as ADR-0007 so ADR numbering stays strictly sequential.
