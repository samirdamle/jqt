# ADR-0007: Runtime Language, Package Layout, and Tooling

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related issue:** [#7](https://github.com/samirdamle/jqt/issues/7)
- **Related ADRs:** [ADR-0005](0005-stdlib-extensions-and-execution-model.md) (portability & conformance suite), [ADR-0006](0006-demo-site-architecture.md) (browser playground)

## Context

All v1 specifications (`01-grammar-and-paths.md`, `02-operators-and-semantics.md`, `03-stdlib-v1.md`, `jqt-v1.schema.json`) and the language-agnostic conformance suite (`conformance/`) are merged on `develop`. Before scaffolding source code or CI, JQT needs a concrete choice for its v1 implementation language, package layout, dependency policy, and quality gates.

## Candidate Evaluation

| Criterion | TypeScript (ESM, Node 22+) | Rust (+ WASM) | Go |
|---|---|---|---|
| GitHub Pages / browser fit | Native Web Worker ESM, tiny bundle | Good WASM bundle, extra build step | Heavy WASM (~2+ MB) |
| Iteration speed | Fastest | Moderate | Fast |
| Throughput & latency | Good (V8) | Best (no GC) | Very good |
| RE2 linear-time regex | Pure-JS `re2js` (pinned) | Native `regex` crate | Native `regexp` |
| AST type safety | Strict discriminated unions | Exhaustive enums | Weak sum types |
| Test & coverage gate | Vitest + V8 (`>=80%`) | `cargo test` + `cargo-llvm-cov` | `go test -cover` |

## Decision

1. **Primary v1 runtime:** **TypeScript (strict ESM, Node 22+ LTS)**.
   - Ship the core evaluator as runtime-agnostic ESM (no Node-only APIs inside `packages/core`) so it runs identically in Node.js, browsers, Web Workers, and edge runtimes.
   - Keep `conformance/cases/*.json` as the portability contract so a future Rust or Go implementation can achieve exact parity.
2. **Package layout:** **`pnpm` workspaces**:
   - `packages/core` — Path parser, static validator, single-document kernel, batch/stream adapters, extension registry, and conformance test runner.
   - `packages/cli` — CLI wrapper for JSON / NDJSON querying, validation, and formatting.
   - `packages/playground` — GitHub Pages demo site and Web Worker playground (added in issue [#10](https://github.com/samirdamle/jqt/issues/10)).
3. **Dependency policy:** **Zero Lodash runtime dependency** in `packages/core`.
   - Implement JQT's 17 `Core` and 25 `Standard` functions natively as small, pure, JSON-safe helpers so Lodash quirks never leak into semantics.
   - Pin all dependencies strictly (exact versions + committed `pnpm-lock.yaml`).
   - Use pure-JS **`re2js`** (exact pinned version) for linear-time RE2-compatible `~` matching without native binary build requirements.
4. **Static analysis & test tooling:**
   - **Biome** for linting and formatting (single fast tool replacing ESLint + Prettier).
   - **`tsc --noEmit`** with strict mode (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`).
   - **Vitest** with **V8 coverage** enforcing a hard minimum **80%** threshold across lines, branches, functions, and statements.
   - Purposeful, deterministic tests only: execute all `conformance/cases/*.json` fixtures plus targeted unit/regression tests (no tautological or flaky tests).
5. **CI pipeline (GitHub Actions):**
   - Run on every PR targeting `develop` and `main`: `pnpm install --frozen-lockfile`, `biome check`, `tsc --noEmit`, `vitest run --coverage`, and JSON Schema validation of `docs/spec/*.json` and `conformance/cases/*.json`.
6. **Security policy:**
   - Keep `packages/core` free of `eval`, `new Function`, dynamic `RegExp` on user patterns (use `re2js`), and prototype-chain reads/writes (`Object.hasOwn` / null-prototype maps + `FORBIDDEN_KEY` guards).

## Alternatives Considered

- **Rust + WASM for v1:** Stronger peak throughput and native RE2, but slower initial iteration and extra npm/WASM packaging overhead before the language sees real usage. Revisit for a v2 native engine verified against `conformance/cases/*.json`.
- **Go for v1:** Great CLI/streaming ergonomics, but weaker AST sum types and heavy WASM bundles for the GitHub Pages playground.
- **Wrapping `lodash-es` inside `packages/core`:** Rejected because JQT diverges from Lodash on `$compact`, `$set`, `$merge`, `$mean`, `$uniq`, `MISSING`, `FORBIDDEN_KEY`, and code-point indexing.
- **ESLint + Prettier:** Rejected in favor of Biome to keep configuration and CI fast and minimal.

## Consequences

- **Positive:** One strict TypeScript core serves Node, CLI, edge, and Web Worker playground with zero mock evaluator. Minimal dependency surface reduces CVE and upgrade-drift risk.
- **Negative / Tradeoff:** Throughput is bounded by V8 rather than native code; `re2js` must be pinned and tested against the conformance regex cases (including non-RE2 rejection tests such as backreferences/lookarounds).
- **Follow-up:** Scaffold the `pnpm` workspace and CI workflow, then implement `packages/core` via strict TDD against `conformance/cases/*.json`.
