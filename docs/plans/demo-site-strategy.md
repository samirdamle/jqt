# JQT GitHub Pages Demo & Playground Strategy

> **Syntax note (2026-12-26):** This plan was written before [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) and [ADR-0013](../adr/0013-logical-and-or-symbols.md). Read `>` as the `=` transform, the `=` projection as the `...` spread, `=` equality as `==`, `&` / `|` as `&&` / `||`, and `$if` as the conditional `{ "?", "=", ":" }`. The `?` → `>` flow narrowing it describes is now `?` → `=`, and also applies to nested conditionals.

- **Date:** 2026-12-19
- **Status:** Accepted strategy (implementation waits on issue #7 / runtime ADR and Phase 1 core engine)
- **Architecture ADR:** [`docs/adr/0006-demo-site-architecture.md`](../adr/0006-demo-site-architecture.md)

---

## 1. Goals

1. Explain the JQT specification (`?`, `@`, `$`, `>`, `&`, `|`, `!`, `=`) in seconds.
2. Show honest, concrete advantages of JQT over `jq`, JSONPath (RFC 9535), and GraphQL.
3. Provide a rich, categorized gallery of executable examples.
4. Let users paste custom JSON and run live JQT queries and transformations directly in the browser.
5. Provide a dedicated validator with plain-language, path-precise errors and quick-fix hints.

---

## 2. Core Architectural Principle

**One engine, zero drift.** Do **not** build a throwaway JavaScript mock evaluator for the demo site.

Run the **real JQT v1 engine** (TypeScript ESM or Rust compiled to WASM, chosen in issue [#7](https://github.com/samirdamle/jqt/issues/7)) inside a **Web Worker**:
- **Zero backend / zero cost:** Hosted entirely as static assets on GitHub Pages.
- **Privacy by construction:** User JSON never leaves the browser.
- **UI safety:** Web Worker enforces step, recursion, timeout, and output-size budgets ([ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md)) and can be terminated if a user query exceeds limits.
- **Single source of truth:** Gallery examples load directly from `conformance/cases/*.json` ([#6](https://github.com/samirdamle/jqt/issues/6)), so every displayed example is CI-verified.

---

## 3. Information Architecture

1. **Landing Overview:** Positioning ("Swift JSON querying. Smart transformations."), the 4-symbol responsibility table (`?`, `@`, `$`, `>`), and a 5-second interactive transform preview.
2. **Advantages & Comparison:** Honest side-by-side matrix and runnable comparisons against `jq`, JSONPath (RFC 9535), and GraphQL.
3. **Interactive Playground:** Three-pane split editor:
   - **Input JSON** (paste/upload/sample datasets, JSON syntax validation).
   - **JQT Query** (editable query with schema-backed linting and autocomplete).
   - **Result & Validator** (formatted JSON output, non-match indicator, or structured error list with line/path highlights and quick-fix hints).
   - Toggles: `mode` (`strict` vs. `lenient`) and `execution` (`document` vs. `batch`).
4. **Example Gallery:** Categorized cards that load directly into the playground:
   - Selection & boolean logic (`&`, `|`, `!`, implicit AND, `$in`, `$exists`, `$contains`, `~`).
   - Projection & renaming (`=`, `"=": true` deep copy + override, nested path preservation).
   - Strings, numbers, & redaction (`$concat`, `$mask`, `$coalesce`, `$date`, `$number`).
   - Nested arrays & lexical scoping (`$map`, `$filter`, `$reduce`, `as` bindings, `@@` root, `["a.b"]`).
   - Edge cases (`MISSING` vs. `null` vs. `false`, `strict` vs. `lenient`).
   - "Try breaking it" safety gallery (bare `in`, shadowed `as`, `__proto__`, duplicate `=` destination, mismatched `$gt`, invalid regex).
5. **Spec & Validator Reference:** Links to `docs/spec/` and `docs/adr/`, plus a paste-only validator tab for checking JQT queries against `jqt-v1.schema.json` and the static validator.

---

## 4. Competitive Comparison Matrix (Draft Copy)

Keep comparisons strictly factual and fair.

| Dimension | JQT | `jq` | JSONPath (RFC 9535) | GraphQL |
|---|---|---|---|---|
| Query syntax | Pure JSON | Custom DSL | Path string | GraphQL query string |
| Selection vs. shaping | Explicit `?` and `>` | Pipe filters | Selection only | Field selection (aliases only; no transforms) |
| Missing vs. `null` vs. `false` | Distinct `MISSING` sentinel | `null` conflates missing | Nodelist omits missing | Schema nullability (`null` only) |
| Schema validation | Native Draft 2020-12 JSON Schema | No | No | GraphQL SDL (server schema) |
| Structured errors | `code`, `phase`, `path`, `message` | Text errors | Parser errors | `message`, `locations`, `path` |
| Controlled extensions | `$ext.<ns>.<fn>` + metadata + budgets | No | Function extensions | Server resolvers |
| Safe defaults | RE2 regex, prototype-key guard, pure | Pure CLI | Query only | Server resolvers (budgets need plugins) |

---

## 5. SOTA Features (Ranked by Impact)

1. **Zero-drift conformance-backed examples.** Build the gallery directly from `conformance/cases/*.json` ([#6](https://github.com/samirdamle/jqt/issues/6)).
   *Justification:* Eliminates stale documentation and guarantees every example passes CI.
2. **Schema-driven editor intelligence.** Wire `docs/spec/jqt-v1.schema.json` into CodeMirror 6 or Monaco for autocomplete, hover documentation, and pre-run structural validation.
   *Justification:* Gives newcomers IDE-grade feedback immediately without installing anything.
3. **Actionable errors with quick-fix hints.** Render structured errors (`code`, `phase`, `path`, `message` per [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md)) with editor underlines and one-click fixes:
   - `"in"` → `"$in"`, `"exists"` → `"$exists"`, `"contains"` → `"$contains"`
   - Unescaped literal `"@john"` → `{"$literal": "@john"}`
   - Shadowed `as` binding suggestion
   - Forbidden key warning (`__proto__`, `constructor`, `prototype`)
   *Justification:* Turns JQT's strict validator into an interactive teacher.
4. **Query trace & provenance inspector.** Toggle an explain overlay showing:
   - Pass/fail (`✓` / `✗`) per clause in `?` for each record.
   - Output field provenance (`=` copy, `=` rename, or explicit `>` override).
   *Justification:* Makes debugging nested logic faster than inspecting opaque one-liner query languages.
5. **URL-hash shareable links.** Compress `{ input, query, mode, execution }` into `#...` via browser `CompressionStream` + base64url (with size guard).
   *Justification:* Enables one-click sharing of reproducible bugs and examples with zero backend storage.
6. **Live side-by-side comparator.** Pair key JQT examples with equivalent `jq`, JSONPath, and GraphQL snippets (pre-verified fixtures in CI or labeled reference snippets).
   *Justification:* Proves readability and composability objectively.
7. **Privacy + sandbox budget telemetry badge.** Display "Runs locally in your browser" plus live execution metrics (`elapsed ms`, `steps`, `output size`, budget limits).
   *Justification:* Builds trust for sensitive payloads and substantiates performance claims honestly.
8. **One-click "Copy as conformance case" export.** Export current playground state as valid `conformance/case.schema.json` JSON (or formatted JQT query / output JSON).
   *Justification:* Converts user exploration directly into regression tests and GitHub issue reports.
9. **Accessible, fast static deploy.** Deploy via GitHub Actions on `main` with strict CSP headers (where supported via meta tag), keyboard navigation, dark/light theme, and Lighthouse/a11y checks.
   *Justification:* Fast, inclusive, low-maintenance developer docs experience.
10. **"Try breaking it" adversarial gallery.** One-click demos for invalid syntax, type mismatches, ReDoS-safe regex errors, and prototype-pollution blocking.
    *Justification:* Demonstrates JQT's security and fail-fast guarantees concretely.

---

## 6. Phased Delivery Plan

| Phase | Scope | Gate / Dependency |
|---|---|---|
| **Phase 0 — Spec & Runtime ADR** | Complete specs [#4](https://github.com/samirdamle/jqt/issues/4) (PR #9), [#5](https://github.com/samirdamle/jqt/issues/5), [#6](https://github.com/samirdamle/jqt/issues/6), and runtime decision [#7](https://github.com/samirdamle/jqt/issues/7). | All ADRs and v1 specs merged to `develop`. |
| **Phase 1 — Core Engine (TDD)** | Implement parser, static validator, and evaluator (≥80% coverage) passing `conformance/cases/*.json`. Produce browser artifact (TS ESM or WASM). | 100% conformance pass; coverage ≥80%. |
| **Phase 2 — MVP GitHub Pages Site** | Static site: overview, comparison matrix, conformance-backed example gallery, split playground + validator in a Web Worker, privacy badge, GitHub Actions deploy. | E2E Playwright tests (deterministic), keyboard/a11y checks, zero console errors. |
| **Phase 3 — SOTA Enhancements** | Schema autocomplete/hover, quick-fix actions, URL-hash sharing, `?` clause trace & `=`/`>` provenance inspector, live comparator, conformance export. | Deterministic E2E tests covering share round-trip, quick fixes, and Worker timeout termination. |

---

## 7. Visual Design System & Brand Identity

Built around the JQT logo (`design/jqt-logo.png`, with `design/jqt-logo.svg` available for crisp favicon/HiDPI scaling). Exact logo colors: **`#D5FF00`** (neon lime-yellow) and **`#000000`** (black).

### Color tokens (soothing neutrals + disciplined accent)
Use `#D5FF00` **strictly as an accent** (logo badge, primary CTA button fill with `#0E100C` text, active tab indicator, focus ring). Never place `#D5FF00` text on light backgrounds or use it as a large reading surface.

| Token | Light theme (default) | Dark theme (toggle) | Role |
|---|---|---|---|
| Canvas | `#FAFBF8` | `#0E100C` | Soft page background |
| Surface | `#FFFFFF` | `#151812` | Cards and code editors |
| Subtle | `#F1F3EE` | `#1D211A` | Gutters, chips, table headers |
| Border | `#E2E5DC` | `#2A2F26` | Hairline `1px` dividers (avoid heavy shadows) |
| Text | `#111310` | `#F2F4EE` | Primary copy (WCAG AAA) |
| Muted | `#575C52` | `#A1A79A` | Secondary copy and labels (WCAG AA+) |
| Accent | `#D5FF00` | `#D5FF00` | Primary CTA fill, active indicator, focus ring |
| Accent wash | `#EFF8C4` | `rgba(213, 255, 0, 0.10)` | Soft highlight and selection tint |
| Success | `#1B6E3A` on `#E8F5EC` | `#6CE99A` on `#122619` | Valid queries and matched clauses |
| Error | `#B42318` on `#FDECEC` | `#FDA29B` on `#2A1412` | Validation and runtime errors |

### Typography, layout, and motion
- **UI & headings:** `Inter` (or `Plus Jakarta Sans`), tight display tracking (`-0.03em`).
- **Code & JSON playground:** `JetBrains Mono` (clear `0`/`O` and `1`/`l` glyphs; ligatures disabled inside editable JSON).
- **Whitespace & grid:** `max-width: 1200px` layout container, `68ch` prose measure, `96–128px` vertical section spacing on desktop.
- **Logo placement:** Display `design/jqt-logo.png` cleanly in the sticky navbar, hero showcase, and footer with generous clearspace (`>= 0.5×` icon width). Never recolor the logo mark.
- **Responsive playground:** Three-pane desktop split (`Input JSON` | `JQT Query` | `Result & Validator`) collapsing cleanly to tabs on tablet/mobile.
- **Motion:** Subtle `150–200ms` transitions honoring `prefers-reduced-motion`.

---

## 8. Testing & Quality Requirements

- Follow spec-driven development, then TDD (target ≥80% coverage on site logic, validator-to-UI mapping, URL compression, and quick-fix generators).
- Run deterministic E2E tests driving the real Worker playground (no mocked evaluator).
- Include explicit regression tests for:
  - Worker termination on infinite/budget-exceeded queries.
  - Prototype-pollution payloads (`__proto__`, `constructor`, `prototype`).
  - Corrupt/oversized URL-hash state handling.
  - Every `conformance/cases/*.json` gallery card rendering and matching its expected outcome.
