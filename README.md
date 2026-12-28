<p align="center">
  <img src="design/jqt-logo.png" alt="JQT Logo" width="96" height="96" />
</p>

<h1 align="center">JQT — JSON Query Transformer</h1>

<p align="center">
  <strong>Pronounced "Jacket"</strong> · Declarative, JSON-native querying and transformation.<br />
  Media type: <code>application/jqt+json</code> · Pure · Deterministic · Schema-validated · Zero Lodash runtime dependency.
</p>

---

## Why JQT?

Most JSON query languages force you to embed custom DSL strings inside JSON or run unsafe expressions. **JQT documents are pure JSON** with four clean responsibilities:

| Symbol | Role | Question answered |
| --- | --- | --- |
| `?` | Query root | Which data qualifies? |
| `@` | Source value reference | Which value? |
| `$` | Function or expression operator | What operation? |
| `=` | Transform | What output? |

Supporting symbols: `:` (else, for records that don't match `?`), `...` (spread: copy fields), `==` and `!=` (equality), `>` `>=` `<` `<=` or `$gt` `$gte` `$lt` `$lte` (ordering), and `&&` (AND), `||` (OR), `!` (NOT).

## 10-Second Example

Query:

```json
{
  "$version": "1.0",
  "?": {
    "&&": [
      { "dept": { "==": "DEV" } },
      { "price": { ">": "@cost" } }
    ]
  },
  "=": {
    "...": ["first_name", "last_name"],
    "email": {
      "$mask": { "value": "@email", "keepStart": 2, "keepEnd": 4, "mask": "***" }
    },
    "margin": { "$subtract": ["@price", "@cost"] }
  }
}
```

Input:

```json
{
  "first_name": "Ada",
  "last_name": "Lovelace",
  "dept": "DEV",
  "email": "ada@example.com",
  "price": 120,
  "cost": 80
}
```

Output:

```json
{
  "first_name": "Ada",
  "last_name": "Lovelace",
  "email": "ad***.com",
  "margin": 40
}
```

Ordering comparisons have two equivalent spellings, symbolic and named. These two queries are the same:

```json
{ "?": { "age": { ">=": 18, "<": 65 }, "status": { "!=": "INACTIVE" } } }
```

```json
{ "?": { "age": { "$gte": 18, "$lt": 65 }, "status": { "!=": "INACTIVE" } } }
```

## Conditionals

A JQT document reads as "if `?` matches, produce `=`, otherwise `:`". The same `{ "?", "=", ":" }` form works anywhere a value is expected, and `$cases` picks the first matching branch:

```json
{
  "=": {
    "name": "@name",
    "adult": { "?": { "age": { ">=": 18 } }, "=": true, ":": false },
    "tier": {
      "$cases": [
        { "?": { "age": { "$gte": 65 } }, "=": "Senior" },
        { "?": { "age": { "$gte": 18 } }, "=": "Adult" },
        { "=": "Minor" }
      ]
    },
    "paid": {
      "$map": {
        "input": "@orders",
        "value": { "?": { "status": { "==": "PAID" } }, "=": { "...": ["id", "amount"] } }
      }
    }
  }
}
```

Inside the `$map`, `?` and `...` act on each order, and orders that don't match are left out. The transform `=` can return any JSON value, not only an object: `{ "=": "@email" }` returns a string.

## Shorthand Operators

`+`, `??` and `|>` cover the most common steps, and loops don't need to name their element:

```json
{
  "=": {
    "name": { "+": ["@first", " ", "@last"] },
    "display": { "??": ["@nick", "@first", "Unknown"] },
    "topPaid": {
      "|>": [
        "@orders",
        { "$filter": { "where": { "status": { "==": "PAID" } } } },
        { "$orderBy": { "key": "@amount", "direction": "desc" } },
        { "$map": { "value": "@id" } }
      ]
    }
  }
}
```

- `+` adds numbers, joins strings or concatenates arrays. It never converts types: `{"+": [1, "a"]}` is an error, not `"1a"`.
- `??` returns the first value that is neither missing nor `null`; `false`, `0` and `""` count as values.
- `|>` passes each result to the next step as `@`. Loops take `@` as their `input` when it is omitted, and `as` is only needed when an inner loop refers to an outer element.

## Search at Any Depth

`..` finds a field at any depth and returns every match as a list, in the order the input lists them:

| Query | Result |
|---|---|
| `{ "=": "@store..price" }` | Every `price` under `store` |
| `{ "=": { "$sum": "@store..price" } }` | Their total |
| `{ "=": "@..[0]" }` | The first element of every array |
| `{ "=": "@store..[*]" }` | Every value under `store` |

Start from the narrowest path you know (`@store..price`, not `@..price`), so unrelated fields with the same name aren't picked up. With an input shape, the compiler warns when a `..` name can match more than one field.

## Text, Numbers and Dates

The everyday transformations are built in. They work the same in every implementation: no locale or time zone database is consulted.

| Query | Result |
|---|---|
| `{ "$split": { "value": "a,b,c", "separator": "," } }` | `["a", "b", "c"]` |
| `{ "$join": { "input": "@tags", "separator": ", " } }` | `"math, poetry"` |
| `{ "$trim": "@name" }` | `"Ada"` from `"  Ada "` |
| `{ "$padStart": { "value": "7", "length": 3, "fill": "0" } }` | `"007"` |
| `{ "$replace": { "value": "@phone", "search": "[^0-9]", "replace": "", "regex": true, "all": true } }` | `"15551234567"` |
| `{ "$formatNumber": { "value": 1234567.891, "decimals": 2, "thousands": "," } }` | `"1,234,567.89"` |
| `{ "$formatDate": { "value": "@at", "format": "DD MMM YYYY, HH:mm:ss" } }` | `"27 Dec 2026, 21:05:09"` |
| `{ "$formatDate": { "value": "@at", "format": "h:mm A", "offset": "+05:30" } }` | `"2:35 AM"` |
| `{ "$parseDate": { "value": "27/12/2026", "format": "DD/MM/YYYY" } }` | `"2026-12-27T00:00:00.000Z"` |
| `{ "$dateAdd": { "value": "@invoiced", "amount": 30, "unit": "day" } }` | The due date |
| `{ "$dateDiff": { "start": "@born", "end": "@today", "unit": "year" } }` | Age in whole years |
| `{ "$slice": { "input": "@events", "start": -3 } }` | The last three events |

Also: `$trimStart`, `$trimEnd`, `$padEnd`, `$startsWith`, `$endsWith`, `$floor`, `$ceil`, `$keys`, `$values`, `$entries`, `$reverse` and `$last`. See [spec 03](docs/spec/03-stdlib-v1.md) for every function and the date format tokens.

## How JQT Compares

| Dimension | JQT | `jq` | JSONPath (RFC 9535) | GraphQL |
| --- | --- | --- | --- | --- |
| Query syntax | Pure JSON | Custom DSL | Path string | GraphQL query string |
| Query vs. reshape | Explicit `?` and `=` | Pipe filters | Selection only | Field selection (aliases only; no transforms) |
| Missing vs. `null` vs. `false` | Distinct `MISSING` sentinel | `null` conflates missing | Nodelist omits missing | Schema nullability (`null` only) |
| Schema validation | Native Draft 2020-12 JSON Schema | No | No | GraphQL SDL (server schema) |
| Structured errors | `code`, `phase`, `path`, `message` | Text errors | Parser errors | `message`, `locations`, `path` |
| Safe defaults | RE2 regex, `FORBIDDEN_KEY` guard, budgets | Pure CLI | Query only | Server resolvers (budgets need plugins) |

## Quick Start (Workspace)

Requires Node.js `>=22` and `pnpm`:

```bash
pnpm install
pnpm check
```

### Library (`@jqt/core`)

Runtime-agnostic strict ESM (works in Node.js, browsers, Web Workers, Deno, Bun, and edge runtimes):

```ts
import { compile, evaluate, evaluateMany, createJqtTransformStream } from "@jqt/core";

const query = compile({
  "?": { dept: { "==": "DEV" } },
  "=": { "...": ["name"], email: { $mask: { value: "@email", keepStart: 2, keepEnd: 4 } } },
});

const single = evaluate(query, { name: "Ada", dept: "DEV", email: "ada@example.com" });
const batch = evaluateMany(query, records);
const stream = readable.pipeThrough(createJqtTransformStream(query));
```

### CLI (`@jqt/cli`)

```bash
# Single JSON document from stdin
node packages/cli/dist/bin.js \
  -q '{"?":{"dept":{"==":"DEV"}},"=":{"...":["name"]}}' \
  <<< '{"name":"Ada","dept":"DEV"}'

# Validate query without input
node packages/cli/dist/bin.js -f query.json --validate-only

# Batch JSON array or NDJSON stream
node packages/cli/dist/bin.js -f query.json -i data.json --batch
node packages/cli/dist/bin.js -f query.json -i data.ndjson --ndjson
```

Exit codes: `0` success/match, `1` noMatch (single-document mode), `2` structured error JSON on stderr.

## Specifications, ADRs, and Conformance

- **Language spec:** [`docs/spec/01-grammar-and-paths.md`](docs/spec/01-grammar-and-paths.md) · [`02-operators-and-semantics.md`](docs/spec/02-operators-and-semantics.md) · [`03-stdlib-v1.md`](docs/spec/03-stdlib-v1.md) · [`04-pack-stats-v1.md`](docs/spec/04-pack-stats-v1.md)
- **Machine-readable assets:** [`jqt-v1.schema.json`](docs/spec/jqt-v1.schema.json) · [`stdlib-v1.json`](docs/spec/stdlib-v1.json) · [`pack-stats-v1.json`](docs/spec/pack-stats-v1.json)
- **Architecture decisions:** [`docs/adr/README.md`](docs/adr/README.md) (`ADR-0001`–`ADR-0017`)
- **Language-agnostic conformance suite:** [`conformance/README.md`](conformance/README.md) (197 deterministic cases, including the opt-in `$stats` pack)
- **Security model:** [`SECURITY.md`](SECURITY.md)
- **Roadmap (proposed, not yet decided):** [`docs/plans/roadmap.md`](docs/plans/roadmap.md)

## License

MIT — see [`LICENSE`](LICENSE).
