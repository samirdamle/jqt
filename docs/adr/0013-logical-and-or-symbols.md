# ADR-0013: `&&` and `||` for Logical AND and OR

- **Status:** Accepted (2026-12-26). The reviewer delegated this decision; review is through the pull request that adds this ADR.
- **Date:** 2026-12-26
- **Supersedes (in part):** [ADR-0003](0003-query-operators-and-predicates.md) §1 (the `&` and `|` logical operators), [ADR-0012](0012-transform-equality-and-spread-symbols.md) §6 (which listed `&` and `|` as unchanged)
- **Related ADRs:** [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0011](0011-conditional-expressions-and-cases.md)

## Context

ADR-0012 moved JQT's symbols toward common programming conventions: `=` assigns the output and `==` compares. The logical operators still use single characters:

| JQT | Meaning | What developers expect for that meaning |
|---|---|---|
| `&` | AND | `&&` in JavaScript, TypeScript, C, C++, C#, Java, Go, Rust, PHP and Swift |
| `\|` | OR | `\|\|` in the same languages |
| `!` | NOT | `!` (already matches) |

In most of those languages a single `&` or `|` is a *bitwise* operator, so the current symbols borrow a familiar shape with an unfamiliar meaning.

## Decision

### 1. `&&` is AND and `||` is OR

```json
{
  "?": {
    "&&": [
      { "dept": { "==": "DEV" } },
      { "||": [{ "salary": { ">": 100000 } }, { "designation": { "$in": ["Lead", "Architect"] } }] }
    ]
  }
}
```

Semantics are unchanged from spec `01` §2 and spec `02` §9:

- The value is an array of at least one predicate. An empty array raises `INVALID_OPERATOR` (`validate`).
- Operands are evaluated left to right with short-circuiting: `&&` stops at the first `false`, `||` at the first `true`.
- The operator object takes no sibling keys (`SCHEMA_ERROR`).
- In `strict` mode, an error raised by an evaluated operand propagates.

### 2. No single-character aliases

`"&"` and `"|"` as predicate keys `MUST` raise `INVALID_OPERATOR` (`validate`), and implementations `SHOULD` suggest `"&&"` / `"||"` in the message, as they do for the bare `in` / `exists` / `contains` names.

Unlike the comparison aliases of ADR-0012 §5, there is no reason to keep both:

- **No style gap to bridge.** `$gte` and `>=` are two different styles, a named operator and a symbol, and the reviewer chose to support both. `&` and `&&` are the same style one character apart, so an alias adds a second spelling without serving a second audience.
- **No existing users.** v1.0 is unpublished, so nothing depends on `&` and `|` outside this repository.
- **One spelling keeps generated queries uniform.** LLMs and tools would otherwise mix `&` and `&&` within one query.
- **The single forms mislead.** Most languages read `&` and `|` as bitwise operators, which JQT does not have.

### 3. Unchanged

- `!` remains NOT, matching JavaScript.
- Implicit AND (several field conditions, or several entries in one comparison object) is unchanged.
- Field names cannot collide with `&&` or `||`: `&` and `|` are not valid characters in an unquoted path segment (spec `01` §4), so a field with such a name is written as a bracket key, for example `["&&"]`, exactly as before.

### 4. `||` is not a value fallback

In JavaScript, `a || b` also supplies a default value. In JQT, `||` exists only inside predicates and combines conditions. Value fallback remains `$coalesce`, which skips `MISSING` and `null` but keeps `false`, `0` and `""` (ADR-0004). Documentation `SHOULD` point this out where `||` is introduced.

## Migration

| Before | After |
|---|---|
| `{"&": [P1, P2]}` | `{"&&": [P1, P2]}` |
| `{"\|": [P1, P2]}` | `{"\|\|": [P1, P2]}` |
| `{"!": P}` | `{"!": P}` (unchanged) |

## Alternatives Considered

- **Keep `&` and `|`:** No breaking change. Rejected because the symbols would remain the one place where JQT diverges from the programming conventions ADR-0012 adopted.
- **Accept both spellings:** Rejected for the reasons in Decision §2.
- **`$and` / `$or` (MongoDB style):** Rejected because `$` means a function or named operator in JQT, and the names are longer than the symbols.
- **`and` / `or` as words:** Rejected for the same reason ADR-0003 rejected bare `in` / `exists` / `contains`: words collide with plausible field names.

## Consequences

- **Positive:**
  - Every logical and comparison symbol in a predicate now matches mainstream languages: `&&`, `||`, `!`, `==`, `!=`, `>`, `>=`, `<`, `<=`.
  - Clear errors for the old single-character forms.
- **Negative / tradeoffs:**
  - Another breaking change before v1.0, affecting every query that uses explicit AND or OR.
  - Readers may expect JavaScript's value-fallback use of `||` (addressed in Decision §4).
- **Follow-up, kept in sync per the change checklist:**
  - `docs/spec/01-grammar-and-paths.md`: `AndExpr` / `OrExpr` grammar, normative rules 1–2, and the error table.
  - `docs/spec/02-operators-and-semantics.md`: §9 boolean composition and examples.
  - `docs/spec/jqt-v1.schema.json`: `"&&"` and `"||"` keys.
  - `conformance/cases`: migrate every case using `&` or `|`; add cases rejecting `"&"` and `"|"` with `INVALID_OPERATOR`.
  - `@jqt/core` compiler and error messages; `@jqt/playground` quick-fixes (`&` → `&&`, `|` → `||`) and gallery.
  - `README.md` and `docs/plans/jqt-proposal.md` §3, §11 and §13.
