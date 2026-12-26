# ADR-0003: Query Operators and Embedded Predicates

- **Status:** Accepted; superseded in part by [ADR-0011](0011-conditional-expressions-and-cases.md), which replaces `$if` (§2), and [ADR-0012](0012-transform-equality-and-spread-symbols.md), which renames the `=` equality operator to `==` and adds `>`, `>=`, `<`, `<=` alongside the named comparisons (§1), and [ADR-0013](0013-logical-and-or-symbols.md), which renames the `&` and `|` logical operators to `&&` and `||` (§1).
- **Date:** 2026-12-19
- **Proposal references:** §3, §6.1, §11, §13 #8, #9
- **Interview log:** [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md)

## Context

The initial proposal mixed three operator naming styles in `?` (`=`, `!=`, `~`; `$gt`, `$gte`, `$lt`, `$lte`; and bare words `in`, `exists`, `contains`) and left the syntax for embedding query predicates inside expression operators (`$if`, `$filter`, etc.) unfinalized.

## Decision

### 1. Query operator naming (§13 #8)
- Compact symbol operators remain: `=`, `!=`, `~` (pattern match).
- All named query comparison operators use the **`$` prefix**:
  - `$gt` (greater than)
  - `$gte` (greater than or equal)
  - `$lt` (less than)
  - `$lte` (less than or equal)
  - `$in` (membership test)
  - `$exists` (property existence test)
  - `$contains` (value or substring containment test)
- Logical composition operators remain `&` (AND), `|` (OR), and `!` (NOT).
- Implicit AND for sibling field conditions in `?` remains valid.
- Bare `in`, `exists`, and `contains` are **not** valid operator names.

### 2. Embedded predicates in expressions (§13 #9)
- Expression operators that evaluate boolean conditions reuse the **exact `?` predicate grammar**.
- Control-flow and collection operators with predicates use **named-object arguments** instead of positional arrays:

```json
{
  ">": {
    "tier": {
      "$if": {
        "when": { "@age": { "$gte": 18 } },
        "then": "Adult",
        "else": "Minor"
      }
    },
    "large_orders": {
      "$filter": {
        "input": "@orders",
        "as": "order",
        "where": {
          "&": [
            { "@order.amount": { "$gt": 100 } },
            { "@order.status": { "$in": ["PAID", "SHIPPED"] } }
          ]
        }
      }
    }
  }
}
```

- Keys in predicate objects inside expressions are `@`-prefixed references (such as `@age` or `@order.amount`), using the scoping rules from [ADR-0001](0001-references-scoping-and-path-grammar.md).

## Alternatives Considered

- **All `$`-prefixed including `$eq`, `$ne`, `$match`:** Rejected to keep the most common equality and match conditions concise (`=`, `!=`, `~`).
- **Keep bare `in`, `exists`, `contains`:** Rejected because it mixes three naming styles and creates ambiguity with literal field names (`in`, `exists`, `contains`).
- **Positional array args (`{ "$if": [cond, then, else] }`):** Rejected as harder to read, validate, and generate reliably than named keys (`when`, `then`, `else`).

## Consequences

- **Positive:** One predicate AST and evaluator serve both `?` and expression operators (`$if`, `$filter`, `$countBy`, etc.). Every named operator uses `$` consistently.
- **Follow-up:** Formalize exact semantics of `~` (regex flavor, flags, ReDoS protection), `$in`, `$exists`, and `$contains` across strings, arrays, objects, `null`, and `MISSING`.
