# JQT v1 Domain Pack — `$stats.*`

- **Status:** Accepted ([ADR-0009](../adr/0009-stats-domain-pack.md))
- **Pack ID:** `"stats"` (opt-in via `compile(query, { packs: ["stats"] })`, CLI `--packs stats`)
- **Manifest:** [`pack-stats-v1.json`](pack-stats-v1.json)
- **Normative keywords:** `MUST`, `MUST NOT`, `SHOULD`, `MAY` follow RFC 2119.

---

## 1. Global Pack Rules

1. **Opt-in registration:** Calling any `$stats.*` function without enabling `"stats"` in `options.packs` `MUST` fail static validation with `UNKNOWN_FUNCTION` (`phase: "validate"`).
2. **Purity and determinism:** Every `$stats.*` function `MUST` be pure, deterministic, and non-mutating.
3. **Numerical stability:**
   - Means and sums `MUST` use **Neumaier compensated summation**.
   - Variance, standard deviation, and covariance `MUST` use **Welford's online algorithm**.
   - Percentiles and quantiles `MUST` use **Hyndman–Fan R-7** linear interpolation:
     - Sort finite numbers ascending as `x[0..n-1]`.
     - `h = (n - 1) * q`, `lo = floor(h)`, `hi = ceil(h)`, `frac = h - lo`.
     - Return `x[lo] + frac * (x[hi] - x[lo])`.
4. **No `NaN` or `Infinity`:** Empty arrays, `n < 2` for sample estimators, and zero-variance correlation/z-scores return `MISSING`. Overflow raises `INVALID_NUMBER` (`strict`) or `MISSING` (`lenient`).
5. **Step accounting:** Every element iteration increments `maxSteps` by `1` ([ADR-0008](../adr/0008-spec-v1-hardening-and-api-contract.md)).

---

## 2. Function Inventory (12)

| Function | Parameter form | Return type | Semantics & edge cases |
|---|---|---|---|
| `$stats.median` | `number[]` | `number \| MISSING` | R-7 at `q = 0.5`. Returns `MISSING` on `[]`. Non-number elements → `TYPE_ERROR`. |
| `$stats.mode` | `number[] \| string[]` | `number[] \| string[] \| MISSING` | Returns **sorted ascending array of all tied modes**. Homogeneous finite numbers or code-point strings. `MISSING` on `[]`. |
| `$stats.percentile` | `{ input, p }` | `number \| MISSING` | R-7 with `p` in `[0, 100]`. Out-of-range `p` → `TYPE_ERROR`. `MISSING` on `[]`. |
| `$stats.quantile` | `{ input, q }` | `number \| MISSING` | R-7 with `q` in `[0, 1]`. Out-of-range `q` → `TYPE_ERROR`. `MISSING` on `[]`. |
| `$stats.variance` | `{ input, sample? }` | `number \| MISSING` | Welford variance. `sample` defaults to `true` (`n - 1`; `MISSING` if `n < 2`). `sample: false` uses `n` (`MISSING` if `n === 0`). |
| `$stats.stdDev` | `{ input, sample? }` | `number \| MISSING` | `Math.sqrt($stats.variance)`. Same `sample` default and `MISSING` rules. |
| `$stats.range` | `number[]` | `number \| MISSING` | `max - min`. Returns `MISSING` on `[]`. Overflow → `INVALID_NUMBER`. |
| `$stats.iqr` | `number[]` | `number \| MISSING` | `Q3 - Q1` using R-7 (`q = 0.75`, `q = 0.25`). Returns `MISSING` on `[]`. |
| `$stats.covariance` | `{ x, y, sample? }` | `number \| MISSING` | Welford/co-moment covariance over equal-length `number[]`. Mismatched lengths → `TYPE_ERROR`. `sample` defaults to `true` (`n < 2` → `MISSING`; `sample: false` with `n === 0` → `MISSING`). |
| `$stats.correlation` | `{ x, y }` | `number \| MISSING` | Pearson `r` in `[-1, 1]` over equal-length `number[]`. Mismatched lengths → `TYPE_ERROR`. Returns `MISSING` if `n < 2` or either variance is `0`. |
| `$stats.zScore` | `{ input, sample? }` | `number[] \| MISSING` | Standardizes each element as `(v - mean) / stdDev`. `sample` defaults to `true`. Returns `MISSING` if `stdDev` is `MISSING` or `0`. |
| `$stats.describe` | `number[]` | `object \| MISSING` | Summary object `{ count, min, q1, median, mean, q3, max, variance, stdDev, iqr, range }`. Omits `variance`/`stdDev` when `n < 2` (sample default). Returns `MISSING` on `[]`. |
