# JQT v1 Benchmark Suite

Reproducible, interleaved benchmarks comparing **`@jqt/core` (compile-once)** against **Plain JS**, **`jsonata 2.3.3`**, **`jmespath 0.16.0`**, and **`jq-1.8.1`** (subprocess CLI).

## Methodology

- **Equivalence check first:** Every engine's output is strictly compared (`JSON.stringify`) against the Plain JS baseline before timing begins.
- **Interleaved runs:** 2 warmup rounds followed by **5 interleaved measured rounds** (A, B, C, …, A, B, C, …) so thermal throttling and background noise affect engines evenly.
- **Error check:** Every run asserts exact matched-row count and `0` errors.
- **Run it yourself:**
  ```bash
  pnpm --filter @jqt/core build
  pnpm --dir benchmarks install --ignore-workspace
  node benchmarks/bench.mjs
  ```

## Recorded Results (2026-12-19)

**Environment:** Node `v24.12.0`, 12 CPUs (`Apple M2 Max`), `loadavg=6.29, 3.79, 2.81`  
**Protocol:** 2 warmup + 5 interleaved runs per engine (**median [min–max], ms**)

### 1. Filter + project + rename (10k users, 1,563 matched)

| Engine | Median | Range | vs. `@jqt/core` |
| --- | ---: | --- | --- |
| Plain JS (ceiling) | 0.08 ms | 0.08–0.11 ms | 67× faster |
| `jmespath 0.16.0` | 1.05 ms | 1.04–1.76 ms | 5.1× faster |
| **`@jqt/core` (compiled)** | **5.39 ms** | **4.81–5.72 ms** | baseline |
| `jsonata 2.3.3` (compiled) | 17.71 ms | 17.49–23.96 ms | 3.3× slower |
| `jq-1.8.1` (CLI subprocess) | 26.98 ms | 26.42–28.51 ms | 5.0× slower |

### 2. Field-to-field + `$subtract` (10k users, 1,876 matched)

| Engine | Median | Range | vs. `@jqt/core` |
| --- | ---: | --- | --- |
| Plain JS (ceiling) | 0.17 ms | 0.15–0.21 ms | 32× faster |
| **`@jqt/core` (compiled)** | **5.46 ms** | **5.44–6.32 ms** | baseline |
| `jsonata 2.3.3` (compiled) | 20.84 ms | 20.41–21.13 ms | 3.8× slower |
| `jq-1.8.1` (CLI subprocess) | 26.03 ms | 25.79–26.47 ms | 4.8× slower |

### 3. Nested `$filter` + `$map` (2k orders, 1,000 matched)

| Engine | Median | Range | vs. `@jqt/core` |
| --- | ---: | --- | --- |
| Plain JS (ceiling) | 0.11 ms | 0.09–0.13 ms | 29× faster |
| **`@jqt/core` (compiled)** | **3.20 ms** | **2.74–3.40 ms** | baseline |
| `jsonata 2.3.3` (compiled) | 8.34 ms | 8.01–9.51 ms | 2.6× slower |
| `jq-1.8.1` (CLI subprocess) | 10.95 ms | 10.78–11.50 ms | 3.4× slower |

## Limiters & Interpretation

1. **`@jqt/core` vs. `jmespath`:** `@jqt/core` validates every input value for finite JSON (`validateJsonValue`), enforces step/depth/timeout budgets, deep-clones outputs for immutability, and measures UTF-8 output bytes (`JSON.stringify` + `TextEncoder`) on every matched record. `jmespath` performs none of those safety checks.
2. **`@jqt/core` vs. `jq`:** `jq` timing includes spawning a subprocess plus NDJSON/JSON pipe serialization on every call (it is not an in-process JS library).
3. **JSONata quirk caught by equivalence check:** In Scenario 3, `items[price>100].sku` collapses single-element arrays into a bare string; the benchmark uses `[items[price>100].sku]` to match JQT's predictable array shape.
4. **High-load note:** `loadavg` was `6.29` during capture; interleaving keeps comparisons fair, though absolute medians will tighten on an idle machine.
5. **Next optimization opportunity:** Skipping redundant `validateJsonValue` + `TextEncoder` work on trusted internal `evaluateMany` paths (or offering an opt-in fast path) is the largest lever toward closing the gap with `jmespath`.
