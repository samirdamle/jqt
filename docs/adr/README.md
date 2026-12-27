# Architecture Decision Records (ADRs)

This directory records JQT's accepted architectural and language-specification decisions.

| ADR | Title | Status | Proposal refs |
|---|---|---|---|
| [ADR-0001](0001-references-scoping-and-path-grammar.md) | References, Scoping, and Path Grammar | Accepted | §5, §8, §10.5, §13 #1–#3 |
| [ADR-0002](0002-projection-renaming-and-collisions.md) | Projection, Renaming, and Collision Precedence | Accepted (symbols superseded by ADR-0012) | §4, §10.3, §13 #4–#7 |
| [ADR-0003](0003-query-operators-and-predicates.md) | Query Operators and Embedded Predicates | Accepted (superseded in part by ADR-0011, ADR-0012, ADR-0013) | §3, §6.1, §11, §13 #8–#9 |
| [ADR-0004](0004-missing-values-type-coercion-and-errors.md) | Missing Values, Type Coercion, and Error Policy | Accepted | §10.1–§10.4, §13 #10, #14 |
| [ADR-0005](0005-stdlib-extensions-and-execution-model.md) | Standard Library, Extensions, and Execution Model | Accepted | §7, §10.6–§10.7, §13 #11–#13 |
| [ADR-0006](0006-demo-site-architecture.md) | GitHub Pages Demo Site Architecture | Accepted | [`demo-site-strategy.md`](../plans/demo-site-strategy.md), #6, #7 |
| [ADR-0007](0007-runtime-language-and-tooling.md) | Runtime Language, Package Layout, and Tooling | Accepted | #7, ADR-0005, ADR-0006 |
| [ADR-0008](0008-spec-v1-hardening-and-api-contract.md) | Spec v1.0 Hardening, Compile Contract, and Versioning | Accepted | Audit hardening, `stdlib-v1.json`, `application/jqt+json` |
| [ADR-0009](0009-stats-domain-pack.md) | First-Party Domain Packs and `$stats.*` v1 | Accepted | `04-pack-stats-v1.md`, `pack-stats-v1.json` |
| [ADR-0010](0010-typed-contracts-and-shapes.md) | Typed Contracts and Minimal JQT Shapes | Accepted | [`typed-contracts-strategy.md`](../plans/typed-contracts-strategy.md) |
| [ADR-0011](0011-conditional-expressions-and-cases.md) | Conditional Expressions with `?` / `=` / `:` and `$cases` | Accepted | §6.1; supersedes ADR-0003 §2 in part |
| [ADR-0012](0012-transform-equality-and-spread-symbols.md) | `=` for Transform, `==` for Equality, `...` for Spread | Accepted | §2–§4, §11; supersedes ADR-0002 and ADR-0003 §1 symbols in part |
| [ADR-0013](0013-logical-and-or-symbols.md) | `&&` and `\|\|` for Logical AND and OR | Accepted | §3.1, §11; supersedes ADR-0003 §1 and ADR-0012 §6 in part |
| [ADR-0014](0014-shorthand-operators-and-optional-as.md) | Shorthand Operators `+`, `??`, `\|>`, Optional `as` and Optional `input` | Accepted | §6, §8; extends ADR-0012 §4 discrimination |
| [ADR-0015](0015-recursive-descent.md) | Recursive Descent (`..`) in Reference Paths | Accepted | §10.5; extends spec `01` §4 path grammar |
| [ADR-0016](0016-text-number-date-and-collection-functions.md) | Text, Number Formatting, Date and Collection Functions | Accepted | §7; extends spec `03` (17 Core + 53 Standard) |
| [ADR-0017](0017-top-level-missing-result-is-null.md) | A Missing Top-Level Result Is `null` | Accepted | §10.1; amends ADR-0011 §2 |

Source interview: [`docs/interviews/2026-12-19-section-13-design-interview.md`](../interviews/2026-12-19-section-13-design-interview.md).
