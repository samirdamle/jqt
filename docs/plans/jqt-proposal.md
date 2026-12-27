# JQT — JSON Query Transformer

**Pronunciation:** "Jacket"
**Expansion:** JSON Query Transformer  
**Purpose:** A declarative, JSON-based language for querying, selecting, and transforming JSON data into target JSON structures.

> **Positioning:** Swift JSON querying. Smart transformations.

> **Syntax note:** This proposal predates some symbol decisions. Its examples and tables now use the current syntax from [ADR-0011](../adr/0011-conditional-expressions-and-cases.md), [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) and [ADR-0013](../adr/0013-logical-and-or-symbols.md): `=` is the transform (was `>`), `:` is the else branch, `...` copies fields (was `=`), `==` is equality (was `=`), and `&&` / `||` are AND / OR (were `&` / `|`). The normative grammar is in [`docs/spec/01-grammar-and-paths.md`](../spec/01-grammar-and-paths.md). The open questions in §10 are kept as originally asked; §13 records how each was settled.

---

## 1. Vision and design philosophy

JQT is intended to be a compact but highly expressive language for general-purpose JSON querying and transformation.

A JQT document should make three things clear:

1. **Selection:** Which source objects qualify?
2. **Adaptation:** How should qualifying source data be reshaped?
3. **Output:** What target JSON structure should be produced?

The language should be:

- **Declarative:** Describe the desired result rather than an imperative sequence of steps.
- **Composable:** Complex behavior should be expressible by combining a small set of primitives.
- **Compact for simple cases:** Copying a few fields should require very little syntax.
- **Expressive for complex cases:** Nested conditions, arrays, calculations, and conditional transformations should be possible.
- **JSON-native:** The language definition and documents should use JSON structures.
- **Extensible:** New built-in and application-specific functions should be addable without changing the core grammar.
- **Predictable:** Missing values, nulls, type coercion, errors, and mutation must have clearly defined semantics.

A central design principle:

> JQT should be capable of expressing general transformations through composition of its core operators, rather than requiring a new special-purpose syntax for every use case.

---

## 2. Core structural operators

The proposed top-level structure uses four compact symbols.

| Symbol | Name | Purpose |
|---|---|---|
| `?` | Query | Defines which source objects qualify |
| `&&` | Match all | Logical AND; every condition must match |
| `\|\|` | Match any | Logical OR; at least one condition must match |
| `=` | Transform | Defines the output and its transformations |
| `:` | Else | Output for records that do not match `?` (optional) |

Conceptually:

```json
{
  "?": {
    "&&": [
      {
        "dept": {
          "==": "DEV"
        }
      },
      {
        "dob": {
          "$gte": "2002-01-01"
        }
      }
    ]
  },
  "=": {
    "...": [
      "first_name",
      "last_name"
    ]
  }
}
```

The symbols are JSON property names, not native JSON operators. JQT defines their meaning and the contexts in which they are valid.

### 2.1 Query and adaptation separation

The `?` section determines which source records qualify. The `=` section determines how each qualifying record is adapted into the target structure. The same `{ "?", "=", ":" }` form also works as a conditional expression anywhere a value is expected (ADR-0011).

This separation should remain a fundamental part of the language.

---

## 3. Query language

### 3.1 Logical composition

Support arbitrarily nested logical expressions.

| Operator | Meaning |
|---|---|
| `&&` | AND — all nested conditions must match |
| `\|\|` | OR — at least one nested condition must match |
| `!` | NOT — negates a condition |

Example:

```json
{
  "?": {
    "&&": [
      {
        "dept": {
          "==": "DEV"
        }
      },
      {
        "||": [
          {
            "salary": {
              "$gt": 100000
            }
          },
          {
            "designation": {
              "$in": [
                "Lead",
                "Architect"
              ]
            }
          }
        ]
      },
      {
        "email": {
          "$exists": true
        }
      },
      {
        "status": {
          "!=": "INACTIVE"
        }
      }
    ]
  }
}
```

### 3.2 Implicit AND

For common queries, multiple field conditions may be implicitly ANDed.

These two expressions should be equivalent:

```json
{
  "?": {
    "dept": {
      "==": "DEV"
    },
    "dob": {
      "$gte": "2002-01-01"
    }
  }
}
```

```json
{
  "?": {
    "&&": [
      {
        "dept": {
          "==": "DEV"
        }
      },
      {
        "dob": {
          "$gte": "2002-01-01"
        }
      }
    ]
  }
}
```

This makes simple queries concise while preserving explicit logical composition for complex queries.

### 3.3 Comparison and matching operators

Proposed query operators:

| Operator | Meaning | Example |
|---|---|---|
| `==` | Equal | `{ "dept": { "==": "DEV" } }` |
| `!=` | Not equal | `{ "status": { "!=": "INACTIVE" } }` |
| `>` or `$gt` | Greater than | `{ "salary": { ">": 100000 } }` or `{ "salary": { "$gt": 100000 } }` |
| `>=` or `$gte` | Greater than or equal | `{ "dob": { ">=": "2002-01-01" } }` or `{ "dob": { "$gte": "2002-01-01" } }` |
| `<` or `$lt` | Less than | `{ "age": { "<": 30 } }` or `{ "age": { "$lt": 30 } }` |
| `<=` or `$lte` | Less than or equal | `{ "age": { "<=": 30 } }` or `{ "age": { "$lte": 30 } }` |
| `~` | Pattern match | `{ "email": { "~": "example\\.com$" } }` |
| `$in` | Value is in a collection | `{ "role": { "$in": ["Lead", "Architect"] } }` |
| `$exists` | Field exists | `{ "email": { "$exists": true } }` |
| `$contains` | Contains a value or substring | `{ "tags": { "$contains": "active" } }` |

**Settled decision:** Query operators use `==`, `!=`, and `~` as symbols and `$` for named operators (`$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$exists`, `$contains`). The four ordering operators also accept the symbols `>`, `>=`, `<`, `<=`. See [ADR-0003](../adr/0003-query-operators-and-predicates.md) and [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md).

The exact semantics of `~`, `$in`, `$exists`, and `$contains` should be specified, including how they behave with strings, arrays, objects, missing values, and nulls.

### 3.4 Nested conditions

Logical operators should be nestable to arbitrary practical depth. This allows users to construct complex boolean expressions without inventing a separate query grammar for each case.

---

## 4. Adaptation and transformation

The `=` section defines the output: usually an object, but any JSON value is allowed.

A transformation can:

- Copy source fields.
- Rename fields.
- Select nested values.
- Construct new objects and arrays.
- Compute values.
- Apply string, numeric, date, and collection functions.
- Include or omit fields conditionally.
- Transform array elements.
- Aggregate or group collections.

### 4.1 Copy fields with `...`

Use the `...` spread key as a concise projection/copy operation. It copies from the current item and works in any object literal, including inside `$map`.

**Copy selected fields:**

```json
{
  "=": {
    "...": [
      "first_name",
      "last_name",
      "profile.id"
    ]
  }
}
```

The listed source paths are copied into the output. The exact behavior for nested paths should be defined—for example, whether `profile.id` produces a nested `profile` object or a flattened output key.

**Copy everything:**

```json
{
  "=": {
    "...": true
  }
}
```

This is a proposed shorthand meaning copy the entire source object.

**Copy and rename fields:**

```json
{
  "=": {
    "...": {
      "first_name": "firstName",
      "last_name": "lastName",
      "profile.id": "userId"
    }
  }
}
```

The proposed mapping convention is **source path → destination path**.

### 4.2 Combining copy and computed fields

The copy operation can coexist with explicitly defined output fields.

```json
{
  "=": {
    "...": [
      "first_name",
      "last_name",
      "profile.id"
    ],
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

The intent is to copy ordinary fields as-is and compute the `email` output separately.

The language specification must define collision precedence if a copied field and an explicitly defined output field target the same destination.

### 4.3 Shorthand for same-name copying

A possible additional shorthand is:

```json
{
  "=": {
    "first_name": true,
    "last_name": true
  }
}
```

Here, `true` means copy the source field with the same name. This is optional; the `...` spread key may be sufficient and more consistent.

---

## 5. References with `@`

Use `@` to reference values in the source JSON.

This distinguishes **data references** from **function calls**:

- `@` means access a value.
- `$` means invoke a function or expression.

Examples:

```json
{ "$": "@first_name" }
```

The above is not the proposed reference syntax. The intended reference representation is a string whose content begins with `@`:

```json
"@first_name"
```

A reference can be used as a value in an output expression:

```json
{
  "=": {
    "first_name": "@first_name",
    "last_name": "@last_name"
  }
}
```

References can also be passed to functions:

```json
{
  "=": {
    "full_name": {
      "$concat": [
        "@first_name",
        " ",
        "@last_name"
      ]
    }
  }
}
```

### 5.1 Reference paths

Proposed path forms:

```text
@customer.profile.name
@orders[0].amount
@orders[*].amount
```

These represent:

- Nested object access.
- Array index access.
- Wildcard access across array elements.

The path grammar should eventually define escaping for property names containing dots, brackets, or other reserved characters.

### 5.2 Contextual references

Array mapping and nested transformations will need a clear model for the current item and root input.

Possible conventions to evaluate:

| Proposed form | Possible meaning |
|---|---|
| `@field` | Field in the current object/context |
| `@` | Current object or current value |
| `@@` | Root source object |

These are proposals, not finalized semantics. Define them before implementation, especially for nested `$map` and `$filter` operations.

### 5.3 Literal strings beginning with `@`

A literal string such as `"@john"` must not accidentally be interpreted as a reference.

Use an explicit literal expression:

```json
{
  "$literal": "@john"
}
```

The specification must define whether all strings beginning with `@` are references by default and how literal escaping works.

---

## 6. Functions with `$`

Use `$` as the prefix for built-in functions and expression operators.

Examples:

- `$concat`
- `$uppercase`
- `$lowercase`
- `$substring`
- `$replace`
- `$mask`
- `$cases`
- `$coalesce`
- `$add`
- `$date`
- `$map`
- `$filter`
- `$flatten`
- `$reduce`
- `$sort`
- `$group`
- `$sum`
- `$avg`
- `$min`
- `$max`
- `$count`
- `$merge`
- `$omit`
- `$array`
- `$object`

### 6.1 Function examples

**Concatenation:**

```json
{
  "$concat": [
    "@first_name",
    " ",
    "@last_name"
  ]
}
```

**Uppercase:**

```json
{
  "$uppercase": "@name"
}
```

**Fallback:**

```json
{
  "$coalesce": [
    "@preferred_name",
    "@first_name",
    "Unknown"
  ]
}
```

**Conditional expression:**

```json
{
  "?": {
    "@age": {
      "$gte": 18
    }
  },
  "=": "Adult",
  ":": "Minor"
}
```

A conditional is a JQT document used as a value: `?` is tested against the current item, `=` is returned on a match and `:` otherwise. For three or more outcomes, `$cases` returns the first matching branch. See [ADR-0011](../adr/0011-conditional-expressions-and-cases.md).

**Arithmetic:**

```json
{
  "$add": [
    "@price",
    "@tax"
  ]
}
```

**Masking:**

```json
{
  "$mask": {
    "value": "@email",
    "keepStart": 4,
    "keepEnd": 6,
    "mask": "***"
  }
}
```

### 6.2 Function invocation conventions

The function namespace should have consistent rules:

- Function names begin with `$`.
- Arguments are expressed as JSON values, arrays, or objects.
- References can be passed as argument values.
- Functions should have documented input and output types.
- Error and missing-value behavior should be consistent.
- Functions should be composable and nestable.

---

## 7. Lodash-inspired standard library

A major proposal is to make Lodash functionality available through JQT's `$` function namespace.

This is a strong way to provide a mature, useful standard library without reinventing common data manipulation operations.

Examples of potential functions:

| Function | Purpose |
|---|---|
| `$get` | Retrieve a nested value |
| `$set` | Set a nested value in a constructed result |
| `$has` | Check whether a path exists |
| `$map` | Transform collection elements |
| `$filter` | Filter collection elements |
| `$groupBy` | Group elements by a property or expression |
| `$keyBy` | Index elements by a key |
| `$uniq` | Remove duplicates |
| `$uniqBy` | Remove duplicates based on a criterion |
| `$sortBy` | Sort a collection |
| `$orderBy` | Sort with explicit direction |
| `$pick` | Select object properties |
| `$omit` | Exclude object properties |
| `$merge` | Merge objects |
| `$flatten` | Flatten arrays |
| `$chunk` | Split arrays into chunks |
| `$sum` | Sum numeric values |
| `$mean` | Calculate the mean |
| `$min` | Find the minimum |
| `$max` | Find the maximum |
| `$countBy` | Count elements by a criterion |
| `$compact` | Remove falsey values, if that behavior is explicitly desired |
| `$find` | Find an element |
| `$includes` | Test collection or string inclusion |
| `$size` | Get collection/string size |

The exact function inventory and signatures should be documented separately.

### 7.1 Recommended integration strategy

Do not make JQT's language definition depend on Lodash itself.

Instead:

1. Treat Lodash as an implementation foundation and source of familiar function behavior.
2. Expose selected functions through JQT's `$` namespace.
3. Preserve familiar Lodash semantics where they make sense for JSON.
4. Add JQT-native functions for JSON references, conditionals, masking, construction, and other language-specific operations.
5. Allow applications to register custom functions.
6. Keep the function API stable even if the underlying implementation changes.

### 7.2 Three function categories

| Category | Contents |
|---|---|
| Core | JSON access, references, construction, control flow, and essential expressions |
| Standard | Lodash-inspired utility functions and common data operations |
| Extensions | Application-specific and user-registered functions |

### 7.3 Important Lodash caveats

Lodash is a JavaScript utility library, not a JSON language specification. Some of its behavior is JavaScript-specific.

Therefore:

- Do not expose every Lodash function indiscriminately.
- Review functions that mutate objects or arrays.
- Avoid functions that depend on JavaScript runtime objects or behavior that JSON cannot represent.
- Define behavior for `undefined`, missing values, `null`, and falsey values explicitly.
- Prefer pure, deterministic functions by default.
- Document any deviations from Lodash behavior.
- Consider security, execution limits, and denial-of-service risks for expensive operations.
- Pin and review dependency versions; do not let an underlying library upgrade silently change JQT semantics.

The goal is a **Lodash-inspired JQT standard library**, not a thin wrapper that inherits every Lodash quirk.

---

## 8. Arrays, nested objects, and collection operations

JQT should support arbitrarily nested JSON objects and arrays.

Example source:

```json
{
  "customer": {
    "name": "John",
    "orders": [
      { "id": 101, "amount": 200 },
      { "id": 102, "amount": 350 }
    ]
  }
}
```

Possible target:

```json
{
  "=": {
    "name": "@customer.name",
    "total": {
      "$sum": {
        "$map": {
          "input": "@customer.orders",
          "as": "order",
          "value": "@order.amount"
        }
      }
    },
    "order_ids": {
      "$map": {
        "input": "@customer.orders",
        "as": "order",
        "value": "@order.id"
      }
    }
  }
}
```

Expected result:

```json
{
  "name": "John",
  "total": 550,
  "order_ids": [101, 102]
}
```

This example illustrates the need for:

- `$map` to transform every array element.
- `$filter` to retain matching elements.
- `$reduce` to aggregate values.
- Scoped variables such as `order`.
- A way to reference the current element and root source object.
- Nested function composition.

The exact variable and reference syntax needs to be finalized. In particular, the relationship between `@order.amount`, the `as` binding, and root references must be unambiguous.

Other collection capabilities to consider:

- Sorting.
- Grouping.
- Distinct/unique values.
- Flattening.
- Chunking.
- Counting.
- Aggregation.
- Joining or combining collections.
- Conditional mapping and filtering.

---

## 9. Full illustrative example

This example combines selection, projection, references, and transformation.

```json
{
  "?": {
    "&&": [
      {
        "dept": {
          "==": "DEV"
        }
      },
      {
        "dob": {
          "$gte": "2002-01-01"
        }
      }
    ]
  },
  "=": {
    "...": [
      "first_name",
      "last_name"
    ],
    "email": {
      "$mask": {
        "value": "@email",
        "keepStart": 4,
        "keepEnd": 6,
        "mask": "***"
      }
    },
    "full_name": {
      "$concat": [
        "@first_name",
        " ",
        "@last_name"
      ]
    }
  }
}
```

The intended behavior:

1. Select source records where `dept` equals `DEV`.
2. Also require `dob` to be on or after `2002-01-01`.
3. Copy `first_name` and `last_name`.
4. Mask the email address.
5. Construct `full_name` by concatenating the first and last names.

The example assumes that `$mask` keeps the requested number of characters at the beginning and end and replaces the middle with the mask string. Exact behavior for short strings and invalid arguments must be specified.

---

## 10. Semantics and edge cases to define

These decisions are essential to a reliable language.

### 10.1 Missing, null, and false

Treat these as distinct states:

- Missing property.
- Explicit `null`.
- Boolean `false`.

Do not use truthiness to determine whether a property exists.

### 10.2 Type coercion

Define whether comparisons are strict.

For example:

- Does `"100"` equal `100`?
- Can a numeric string be compared with a number?
- Are dates compared lexically or as dates?
- Are booleans ever coerced into numbers?

**Suggested default:** strict type comparisons, with explicit conversion functions when coercion is needed.

### 10.3 Copy and projection behavior

Define:

- What happens when a selected source field is missing?
- Does an explicit `null` get copied?
- How are nested paths represented in the output?
- Are arrays copied in full or transformed?
- What happens when two source fields map to the same destination?
- What takes precedence when `=` and an explicit output field target the same destination?

A suggested default is to omit missing fields and preserve explicit nulls, but this should be formally adopted.

### 10.4 Errors

Define behavior when:

- A referenced field does not exist.
- A function receives an incompatible type.
- An array operation receives a non-array.
- A path is malformed.
- A function receives an invalid number of arguments.

Prefer predictable, structured errors by default. If lenient behavior is supported, make it explicit rather than implicit.

### 10.5 Path syntax

Specify a consistent path grammar for:

- Nested object properties.
- Array indexes.
- Array wildcards.
- Property names containing dots or brackets.
- Escaped or unusual property names.
- Dynamic paths, if supported.

### 10.6 Execution model

Specify whether a JQT query operates on:

- One JSON object.
- An array of JSON objects.
- A stream of JSON objects.

This affects filtering, mapping, grouping, aggregation, memory usage, and execution efficiency.

### 10.7 Purity and mutation

Prefer pure functions by default: a transformation should produce a result without unexpectedly modifying the input.

If mutation-like behavior is needed during construction, define it as an operation on the output being built, not an implicit modification of the source JSON.

---

## 11. Suggested operator and function overview

| Area | Proposed notation | Role |
|---|---|---|
| Query root | `?` | Selection criteria |
| Logical AND | `&&` | All conditions |
| Logical OR | `\|\|` | Any condition |
| Logical NOT | `!` | Negation |
| Transform | `=` | Output transformation |
| Else | `:` | Output when `?` does not match |
| Copy/spread | `...` | Copy selected fields |
| Reference | `@path` | Read a source value |
| Function | `$function` | Evaluate an expression |
| Literal escape | `$literal` | Explicit literal value |
| Equality | `==` | Equal comparison |
| Inequality | `!=` | Not equal |
| Greater than | `>` or `$gt` | Numeric/date comparison |
| Greater/equal | `>=` or `$gte` | Inclusive comparison |
| Less than | `<` or `$lt` | Numeric/date comparison |
| Less/equal | `<=` or `$lte` | Inclusive comparison |
| Pattern | `~` | Pattern matching |
| Membership | `$in` | Membership test |
| Existence | `$exists` | Property existence |
| Containment | `$contains` | Contains test |

The original proposal used `=` for both projection and equality. ADR-0012 resolved this: `...` copies fields and `==` tests equality, leaving `=` for the transform.

---

## 12. Recommended design decisions

The current direction can be summarized as follows.

### Proposed core conventions

- `?` introduces the query.
- `&&` means match all.
- `||` means match any.
- `=` introduces the transformation, and `:` the output for non-matching records.
- `...` copies selected source fields.
- `@` references source values.
- `$` introduces functions and expression operators.
- `$literal` represents a literal value that might otherwise be interpreted as a reference or expression.

### Recommended design principles

1. Keep the structural syntax small.
2. Make common field copying extremely concise.
3. Use explicit functions for complex transformations.
4. Support arbitrary nesting and composition.
5. Make missing/null/type behavior predictable.
6. Prefer pure, deterministic functions.
7. Keep the standard library independent of its underlying implementation.
8. Support application-defined functions through a controlled extension mechanism.
9. Define formal grammar and semantics before implementation.
10. Maintain backward compatibility as the language evolves.

---

## 13. Design decisions (settled)

All 14 initial design questions (plus §10.2 type coercion) were settled on 2026-12-19 and recorded in topic-grouped ADRs. See the [interview log](../interviews/2026-12-19-section-13-design-interview.md) and [ADR index](../adr/README.md).

| # | Area | Decision | ADR |
|---|---|---|---|
| 1 | Reference parsing | All strings starting with `@` are references; use `{"$literal": "..."}` only (no backslash escape) | [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md) |
| 2 | Current context | `@` = current item, `@field` = current field, `@alias.field` = `as` binding, `@@` = root | [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md) |
| 3 | Path grammar | Dot, index, wildcard, and quoted bracket keys (`["a.b"]`) with JSON escaping (RFC 9535 subset) | [ADR-0001](../adr/0001-references-scoping-and-path-grammar.md) |
| 4 | Projection | Preserve nested structure for copied paths (`"profile.id"` -> `{"profile": {"id": ...}}`) | [ADR-0002](../adr/0002-projection-renaming-and-collisions.md) |
| 5 | Renaming | `=` object form maps source path -> destination path | [ADR-0002](../adr/0002-projection-renaming-and-collisions.md) |
| 6 | Copy-all | `"=": true` deep-copies the source immutably; sibling keys in `>` may override | [ADR-0002](../adr/0002-projection-renaming-and-collisions.md) |
| 7 | Collision precedence | Explicit `>` fields override `=`; duplicate targets inside `=` fail static validation | [ADR-0002](../adr/0002-projection-renaming-and-collisions.md) |
| 8 | Query operators | Symbols `=`, `!=`, `~` plus `$`-prefixed names (`$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$exists`, `$contains`) | [ADR-0003](../adr/0003-query-operators-and-predicates.md) |
| 9 | Expression predicates | Reuse `?` predicate AST with named-object args (`when`/`then`/`else`, `input`/`as`/`where`) | [ADR-0003](../adr/0003-query-operators-and-predicates.md) |
| 10 | Missing values | Distinct `MISSING` sentinel; omit on `=` copy; preserve `null`; `$exists: false` only for missing; `$coalesce` skips missing and `null` | [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md) |
| 11 | Lodash compatibility | Curated JSON-pure v1 allowlist (`Core` + `Standard`); diverge from JS quirks; conformance-tested | [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md) |
| 12 | Custom functions | Namespaced host registry (`$ext.<ns>.<fn>`) with schema, version, purity flag, and budgets; no built-in overrides | [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md) |
| 13 | Execution scope | Pure per-document core; array batch and streaming adapters on top; array ops inside documents | [ADR-0005](../adr/0005-stdlib-extensions-and-execution-model.md) |
| 14 | Error policy | Strict fail-fast default with structured errors; explicit opt-in `mode: "lenient"` | [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md) |
| §10.2 | Type coercion | Strict types; lexical string compare; explicit conversions (`$date`, `$number`, `$string`, `$boolean`) | [ADR-0004](../adr/0004-missing-values-type-coercion-and-errors.md) |
| 15 | Symbols | `=` is the transform (was `>`), `==` is equality (was `=`), `...` copies fields (was `=` inside `>`) and works in any object literal | [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) |
| 16 | Comparison spellings | `>`, `>=`, `<`, `<=` accepted alongside `$gt`, `$gte`, `$lt`, `$lte`; docs show both side by side; formatters keep the author's spelling | [ADR-0012](../adr/0012-transform-equality-and-spread-symbols.md) |
| 17 | Conditionals | A document is also an expression: `{"?": Q, "=": A, ":": B}` replaces `$if`; a bare `{"?": Q}` returns the current item; a top-level `:` returns the else value for non-matching records | [ADR-0011](../adr/0011-conditional-expressions-and-cases.md) |
| 18 | Multiple branches | `$cases`: first matching branch wins; a final branch without `?` is the default | [ADR-0011](../adr/0011-conditional-expressions-and-cases.md) |
| 19 | Predicate paths | In every predicate, a bare path reads the current item; `@` paths keep their ADR-0001 meaning | [ADR-0011](../adr/0011-conditional-expressions-and-cases.md) |
| 20 | Logical operators | `&&` is AND (was `&`), `\|\|` is OR (was `\|`); single-character forms are rejected; `!` unchanged | [ADR-0013](../adr/0013-logical-and-or-symbols.md) |

| 21 | Shorthand operators | `+` adds numbers or joins strings or arrays, never coercing; `??` is `$coalesce`; `\|>` pipes each result to the next step as `@`; operator keys are classified before conditionals | [ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) |
| 22 | Optional loop arguments | `as` is optional in loops and quantifiers; loop `input` defaults to `@` | [ADR-0014](../adr/0014-shorthand-operators-and-optional-as.md) |
| 23 | Recursive descent | `..name`, `..["key"]`, `..[n]` and `..[*]` search at any depth in references and predicate keys; results are a list in input order (as in jq); one step per visited value; `AMBIGUOUS_DESCENT` warning with an input shape | [ADR-0015](../adr/0015-recursive-descent.md) |
| 24 | Everyday functions | 22 `Standard` functions for text (`$split`, `$join`, `$trim`, `$pad*`, `$startsWith`, `$endsWith`), numbers (`$floor`, `$ceil`, `$formatNumber` with fixed decimals and explicit separators), dates (`$formatDate` / `$parseDate` with `YYYY-MM-DD HH:mm:ss` tokens and fixed UTC offsets, `$dateAdd`, `$dateDiff`) and collections (`$keys`, `$values`, `$entries`, `$reverse`, `$slice`, `$last`); regex `$replace`; no locales, named time zones or `$now` | [ADR-0016](../adr/0016-text-number-date-and-collection-functions.md) |
| 25 | Missing top-level result | Only a failed `?` without `:` is a non-match; a selected `=` / `:` that evaluates to `MISSING` returns `null` (a match), and inference adds `null` to such results | [ADR-0017](../adr/0017-top-level-missing-result-is-null.md) |

Rows 1–14 record the original decisions in the symbols of their time. Under ADR-0012 and ADR-0013, read `>` as `=`, projection `=` as `...`, equality `=` as `==`, `&` as `&&`, and `|` as `||`.
| Typed contracts | JQT Shapes (`$in`/`$out`) | Optional minimal JSON shapes lowering to Draft 2020-12 JSON Schema; inference + `compile()` options first; warn on unknown `$in` paths, `CONTRACT_ERROR` on `$out` mismatches, warnings in `diagnostics[]` | [ADR-0010](../adr/0010-typed-contracts-and-shapes.md) |

---

## 14. Closing vision

JQT should combine the readability of declarative JSON, the flexibility of a query language, and the composability of an expression language.

Its most distinctive design idea is the separation of responsibilities:

- `?` — Which data?
- `@` — Which value?
- `$` — What operation?
- `>` — What result?

With `&`, `|`, and `=` providing concise logical composition and projection, the core can remain small while the function library grows.

**JQT — JSON Query Transformer.**

*Swift JSON querying. Smart transformations.*
