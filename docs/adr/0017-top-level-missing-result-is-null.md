# ADR-0017: A Missing Top-Level Result Is `null`

- **Status:** Accepted
- **Date:** 2026-12-27
- **Supersedes:** the top-level "no result" rule of [ADR-0011](0011-conditional-expressions-and-cases.md) §2 (spec `01` §1 rule 9, spec `02` §10 rule 7)
- **Related ADRs:** [ADR-0004](0004-missing-values-type-coercion-and-errors.md), [ADR-0010](0010-typed-contracts-and-shapes.md)

## Context

Under ADR-0011, a selected `=` or `:` that evaluated to `MISSING` turned the whole document into a non-match: `{"=": "@email"}` on a record without `email` returned `noMatch`, the CLI exited with `1`, and batch and stream output dropped the record.

This mixed two questions: *did the document match?* (answered by `?`) and *what is the result?* (answered by `=` / `:`). A record that passed `?` silently disappeared from batch output because one field was absent, and the CLI reported "no match" for a document that matched.

## Decision

1. **Only `?` decides matching.** A failed `?` without `:` is still the non-match sentinel. When `=` or `:` is selected and evaluates to `MISSING`, the result is `null`, and the document counts as a match (`{"kind": "match", "output": null}`, CLI exit code `0`, kept in batch and stream output).
2. **Only the whole result changes.** `MISSING` inside the result keeps its ADR-0004 behavior: object fields that evaluate to `MISSING` are omitted, and so on.
3. **Inference follows.** Output inference (ADR-0010) adds `null` to a top-level branch that may be `MISSING` (`"@email"` with `"email?": "string"` infers `"string|null"`), so a `$out` of `"string"` now fails at compile time with `CONTRACT_ERROR`, as it should.

To drop records without a value, say so in `?`: `{"?": {"email": {"$exists": true}}, "=": "@email"}`.

## Alternatives Considered

- **Keep the non-match sentinel:** Rejected for the reasons above: it hides matched records and makes the CLI exit code depend on the transform.
- **Raise an error in `strict` mode:** Rejected: a missing optional field is not an error elsewhere in JQT.

## Consequences

- **Positive:** Matching depends only on `?`; every matched document produces exactly one output; batch output lines up with matched input.
- **Negative:** Breaking change for queries that relied on a missing result to filter records; they now need the condition in `?`.
- **Follow-up:** conformance cases in `08-conditionals-symbols.json`, spec `01` and `02`, the engine, inference, proposal §13.
