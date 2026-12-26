# ADR-0002: Projection, Renaming, and Collision Precedence

- **Status:** Accepted; symbols superseded by [ADR-0012](0012-transform-equality-and-spread-symbols.md), which renames the `>` root to `=` and the `=` projection key to `...`. The semantics here still apply.
- **Date:** 2026-12-19
- **Proposal references:** §4, §10.3, §13 #4, #5, #6, #7
- **Interview log:** [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md)

## Context

Within the `>` adaptation object, `=` acts as a concise projection/copy operator alongside explicit computed output fields. The proposal left nested output shape, rename mapping direction, copy-all semantics, and destination collision rules unsettled.

## Decision

### 1. Nested path projection (§13 #4)
- Copying a nested source path via `=` preserves the nested structure in the output.
  - `"=": ["profile.id"]` with `{ "profile": { "id": 42, "secret": "x" } }` produces `{ "profile": { "id": 42 } }`.
- Missing source paths are omitted (see [ADR-0004](0004-missing-values-type-coercion-and-errors.md)). Explicit `null` values are preserved.
- Users who want a flattened key use rename mapping (`"=": { "profile.id": "userId" }`).

### 2. Rename mapping direction (§13 #5)
- The object form of `=` maps **source path → destination path**:
  ```json
  {
    ">": {
      "=": {
        "first_name": "firstName",
        "profile.id": "userId"
      }
    }
  }
  ```
- Destination paths follow the same nesting rules (e.g., `"a.b": "x.y"` writes `{ "x": { "y": <val> } }`).

### 3. Copy-all shorthand (§13 #6)
- `"=": true` performs an **immutable deep copy** of the entire source object into the output.
- Sibling fields defined in `>` remain valid and act as overrides/additions on top of the deep-copied object.

### 4. Collision precedence (§13 #7)
- **Between `=` and explicit sibling fields in `>`:** Explicit fields in `>` override copied fields from `=` at the same destination path (matching object-spread semantics).
- **Within the same `=` specification:** If two entries target the same destination path (for example, `"=": { "a": "id", "b": "id" }`), static validation rejects the query with a structured error.
- **Note on deep override:** Exact behavior when an explicit `>` field overrides a nested path inside a deep-copied object (replace key vs. deep-merge) must be documented in the formal adaptation spec. Default recommendation: replace at the explicit key path.

### Example

```json
{
  ">": {
    "=": true,
    "email": {
      "$mask": {
        "value": "@email",
        "keepStart": 4,
        "keepEnd": 6,
        "mask": "***"
      }
    }
  }
}
```

## Alternatives Considered

- **Flatten to last segment (`"profile.id"` → `"id"`):** Rejected because it causes silent collisions (`"user.id"` and `"org.id"` both become `"id"`).
- **Destination → source inside `=`:** Rejected to keep `=` consistent with `cp`/`mv` mental models and the initial proposal, though it differs from sibling `destination: expression` keys in `>`.
- **Error on any `=` vs. `>` collision:** Rejected because overriding a copied field (such as masking `email` after `"=": true`) is a primary use case.
- **Runtime last-key-wins inside `=`:** Rejected because JSON object key order is a poor basis for silent overwrites.

## Consequences

- **Positive:** Redaction/enrichment transforms stay compact (`"=": true` plus override). Duplicate renames fail early during static validation. Nested projection preserves input structure without silent key collisions.
- **Negative / Tradeoff:** Inside `>`, the `=` object uses `source → destination` while sibling keys use `destination → expression`. Documentation and validator diagnostics must highlight this distinction clearly.
