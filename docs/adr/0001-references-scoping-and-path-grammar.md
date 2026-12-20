# ADR-0001: References, Scoping, and Path Grammar

- **Status:** Accepted
- **Date:** 2026-12-19
- **Proposal references:** §5, §8, §10.5, §13 #1, #2, #3
- **Interview log:** [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md)

## Context

JQT documents are pure JSON and need a way to distinguish source-value references from literal strings, bind loop variables inside nested array operations (`$map`, `$filter`, `$reduce`), and address nested keys including keys containing dots, brackets, or reserved characters.

## Decision

### 1. Reference parsing and escaping (§13 #1)
- Every JSON string value starting with `@` in an expression position is parsed as a **reference**.
- The **only** escape mechanism is `{ "$literal": <value> }`.
  - `{ "$literal": "@john" }` evaluates to the literal string `"@john"`.
  - `{ "$literal": { "$concat": ["a", "b"] } }` evaluates to the literal object without invoking `$concat`.
- Backslash escaping (`\@`) is **not** supported.

### 2. Context and lexical scoping (§13 #2)
- `@` refers to the **current item** (root document at top level, or current element inside an array callback).
- `@field` / `@path` refers to a field relative to the current item.
- `@alias.field` (or `@alias`) refers to a **named lexical binding** introduced by `as`.
- `@@` refers to the **root source document** passed to the query (or `@@.path` / `@@["key"]`).
- When resolving `@name...`, implementations check active lexical `as` bindings from innermost to outermost scope before reading a property named `name` on the current item.
- Static validation should reject `as` names that shadow another active `as` binding in an enclosing scope or collide with reserved syntax tokens.

### 3. Path grammar and escaping (§13 #3)
JQT adopts a deterministic, RFC 9535-inspired subset for reference paths:
- Dot member access: `@customer.profile.name`
- Array index access: `@orders[0].amount` (non-negative integer index; negative indexing is excluded from v1 unless added by a future ADR)
- Array wildcard access: `@orders[*].amount` (evaluates to an array of matched elements)
- Quoted bracket member access for special characters: `@user["first.name"]`, `@data["a[0]"]`, `@data["quote\"key"]`
- Escape rules inside double-quoted bracket keys reuse **standard JSON string escaping** (no custom backslash DSL).

### Examples

```json
{
  ">": {
    "handle": { "$literal": "@john" },
    "country": "@customer.address.country",
    "items": {
      "$map": {
        "input": "@orders",
        "as": "order",
        "value": {
          "id": "@order.id",
          "currency": "@@[\"default.currency\"]"
        }
      }
    }
  }
}
```

## Alternatives Considered

- **`\@` backslash escaping for strings:** Rejected because JSON already uses `\`, forcing `"\\@john"` in raw JSON and `"\\\\@john"` for a literal `\@john`. It also introduces a second escape mechanism alongside `$literal`.
- **Object-only references (`{ "$ref": "path" }`):** Rejected as overly verbose for common field mappings.
- **Dot-notation backslash escaping (`a\.b`):** Rejected in favor of RFC 9535 quoted bracket keys, which reuse JSON escaping directly.
- **`$root` instead of `@@`:** Rejected because `@@` keeps data-access syntax uniformly under `@` and reserves `$` exclusively for operators/functions.

## Consequences

- **Positive:** One escape rule (`$literal`) covers both strings and objects. Lexical `as` bindings plus `@@` eliminate ambiguity in deeply nested transforms. Path syntax aligns with RFC 9535.
- **Negative:** Authors writing literal strings starting with `@` (such as social handles or email-prefix tags) must wrap them in `{ "$literal": "..." }`.
- **Follow-up:** Formalize the exact EBNF grammar for reference paths, wildcard flattening behavior, and `as` identifier rules in the v1 language specification.
