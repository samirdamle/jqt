# ADR-0009: First-Party Domain Packs and `$stats.*` v1

- **Status:** Accepted
- **Date:** 2026-12-19
- **Related ADRs:** [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0005](0005-stdlib-extensions-and-execution-model.md), [ADR-0007](0007-runtime-language-and-tooling.md), [ADR-0008](0008-spec-v1-hardening-and-api-contract.md)
- **Pack spec:** [`docs/spec/04-pack-stats-v1.md`](../spec/04-pack-stats-v1.md) · [`docs/spec/pack-stats-v1.json`](../spec/pack-stats-v1.json)

## Context

`Core` (17 functions) and `Standard` (31 functions) cover everyday JSON querying and basic aggregates (`$sum`, `$mean`, `$min`, `$max`). Users also asked for statistical functions (`median`, `mode`, `percentile`, `variance`, `stdDev`, `iqr`, `correlation`, `describe`, etc.) without bloating the core language or risking flat namespace collisions.

## Decision

1. **First-party Domain Pack architecture:**
   - Official domain libraries use reserved namespaces (`$<pack>.<fn>`), distinct from user/host extensions (`$ext.<ns>.<fn>`).
   - Packs are **opt-in** at compile time via `compile(query, { packs: ["stats"] })` (CLI: `--packs stats`; browser playground enables `stats` by default).
   - Calling a `$stats.*` function without enabling `"stats"` raises `UNKNOWN_FUNCTION` (`phase: "validate"`).
   - Future packs (`$math.*`, `$time.*`, `$text.*`) follow the same spec + manifest + conformance contract.

2. **`$stats.*` v1 inventory (12 pure, deterministic functions):**
   - `$stats.median`, `$stats.mode`, `$stats.percentile`, `$stats.quantile`
   - `$stats.variance`, `$stats.stdDev`, `$stats.range`, `$stats.iqr`
   - `$stats.covariance`, `$stats.correlation`, `$stats.zScore`, `$stats.describe`

3. **Statistical & numerical contracts:**
   - **Quantiles:** Hyndman–Fan **R-7** linear interpolation (matching NumPy, Pandas, R, and Excel `PERCENTILE.INC`).
   - **Variance / stdDev / covariance / zScore default:** **`sample: true`** (Bessel's `n - 1` correction), with explicit `sample: false` option for population (`n`).
   - **Numerical stability:** Use **Neumaier compensated summation** for means/sums and **Welford's online algorithm** for variance, standard deviation, and covariance.
   - **Modes:** Return a deterministically sorted ascending array of **all** tied modes (`MISSING` on `[]`).
   - **Undefined / empty / zero-variance:** Return `MISSING` (never `NaN`). Non-finite overflow raises `INVALID_NUMBER` (`strict`) or `MISSING` (`lenient`).
   - **Step accounting:** Every element iteration counts against `maxSteps` per ADR-0008.

## Alternatives Considered

- **Add all 12 stats functions directly into flat `Standard`:** Rejected to keep `Standard` focused, avoid flat namespace growth, and allow lean runtimes/bundles to opt out.
- **Population (`n`) default:** Rejected because statistical APIs in Python/R/Excel default to sample (`n - 1`) estimators for unbiased variance estimates.
- **Single-mode tie-breaking (first seen):** Rejected because returning all tied modes in sorted order is unambiguous and order-independent.

## Consequences

- **Positive:** Keeps `Core` (17) and `Standard` (31) small while unlocking numerically stable analytics with zero extra dependencies.
- **Follow-up:** Keep `jqt-v1.schema.json`, `conformance/case.schema.json`, `conformance/cases/07-pack-stats.json`, `@jqt/core`, `@jqt/cli`, and `@jqt/playground` synced.
