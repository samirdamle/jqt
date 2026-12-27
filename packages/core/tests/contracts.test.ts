import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  compile,
  createExtensionRegistry,
  evaluate,
  evaluateMany,
  evaluateStream,
  fromJsonSchema,
  JqtError,
  type JqtShape,
  type JsonObject,
  validateAgainstSchema,
} from "../src/index.js";

function expectJqtError(fn: () => unknown, code: string, phase: "validate" | "eval"): JqtError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(JqtError);
    const jerr = err as JqtError;
    expect(jerr.code).toBe(code);
    expect(jerr.phase).toBe(phase);
    return jerr;
  }
  throw new Error(`Expected JqtError(${code}, ${phase}), but no error was thrown`);
}

describe("fromJsonSchema & validateAgainstSchema", () => {
  it("converts Draft 2020-12 subset schemas into JQT Shapes", () => {
    const schema: JsonObject = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: { type: "number" },
        name: { type: "string" },
        nick: { type: ["string", "null"] },
        role: { enum: ["DEV", "OPS"] },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["id", "name", "role"],
      additionalProperties: false,
    };

    expect(fromJsonSchema(schema)).toEqual({
      id: "number",
      name: "string",
      "nick?": "string|null",
      role: { $enum: ["DEV", "OPS"] },
      "tags?": ["string"],
      $closed: true,
    });
  });

  it("converts open objects, wildcard maps, and bare primitives", () => {
    expect(fromJsonSchema({ type: "string" })).toBe("string");
    expect(fromJsonSchema({ type: ["boolean", "null"] })).toBe("boolean|null");
    expect(fromJsonSchema({ type: "object", additionalProperties: { type: "number" } })).toEqual({
      "*": "number",
    });
    expect(fromJsonSchema({ type: "object", additionalProperties: true })).toEqual({
      $open: true,
    });
  });

  it("validates payloads safely with own-key checks", () => {
    const schema: JsonObject = {
      type: "object",
      properties: {
        name: { type: "string" },
        count: { type: "number" },
        nick: { type: ["string", "null"] },
        role: { enum: ["DEV", "OPS"] },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["name", "count"],
      additionalProperties: false,
    };

    expect(validateAgainstSchema({ name: "Ada", count: 1 }, schema)).toEqual({ ok: true });
    expect(
      validateAgainstSchema({ name: "Ada", count: 1, nick: null, role: "DEV" }, schema),
    ).toEqual({
      ok: true,
    });

    // Missing required
    expect(validateAgainstSchema({ name: "Ada" }, schema).ok).toBe(false);
    // Inherited property must not satisfy required
    const withProto = Object.create({ name: "Ada", count: 1 });
    expect(validateAgainstSchema(withProto, schema).ok).toBe(false);
    // Extra property rejected
    expect(validateAgainstSchema({ name: "Ada", count: 1, extra: true }, schema).ok).toBe(false);
    // Wrong type / enum / array element
    expect(validateAgainstSchema({ name: "Ada", count: "1" }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: "Ada", count: 1, role: "ADMIN" }, schema).ok).toBe(false);
    expect(validateAgainstSchema({ name: "Ada", count: 1, tags: [1] }, schema).ok).toBe(false);
  });

  it("validates additionalProperties schema maps", () => {
    const schema: JsonObject = {
      type: "object",
      additionalProperties: { type: "number" },
    };
    expect(validateAgainstSchema({ a: 1, b: 2 }, schema)).toEqual({ ok: true });
    expect(validateAgainstSchema({ a: "nope" }, schema).ok).toBe(false);
  });

  it("keeps { type: 'string', id: 'number' } treated as a JQT Shape", () => {
    const q = compile(
      { "=": { "...": ["type", "id"] } },
      { in: { type: "string", id: "number" }, out: { type: "string", id: "number" } },
    );
    expect(q.diagnostics).toEqual([]);
  });

  it("emits UNSUPPORTED_SCHEMA_KEYWORD warning for Draft keywords outside the subset", () => {
    const q = compile(
      { "=": { a: "@a" } },
      {
        in: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            a: { oneOf: [{ type: "string" }, { type: "number" }] },
          },
          required: ["a"],
        },
      },
    );
    expect(q.diagnostics.some((d) => d.code === "UNSUPPORTED_SCHEMA_KEYWORD")).toBe(true);
  });
});

describe("static $in path warnings and proven input-type checks", () => {
  it("warns on unknown $in paths without throwing", () => {
    const q = compile(
      {
        "?": { "usr.emial": { "==": "a@b.com" } },
        "=": { "...": ["usr.name", "missing_key"] },
      },
      {
        in: {
          usr: { name: "string", email: "string" },
        },
      },
    );

    expect(q.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(q.diagnostics.every((d) => d.code === "UNKNOWN_INPUT_PATH")).toBe(true);
    expect(q.diagnostics.every((d) => d.severity === "warning")).toBe(true);
  });

  it("suppresses unknown-key warnings on wildcard record shapes", () => {
    const q = compile({ "=": { val: "@anything" } }, { in: { "*": "number" } });
    expect(q.diagnostics).toEqual([]);
  });

  it("checks sub-paths on lexical bindings without warning on binding names", () => {
    const ok = compile(
      {
        "=": {
          names: { $map: { input: "@items", as: "it", value: "@it.name" } },
        },
      },
      { in: { items: [{ name: "string" }] } },
    );
    expect(ok.diagnostics).toEqual([]);

    const bad = compile(
      {
        "=": {
          names: { $map: { input: "@items", as: "it", value: "@it.nmae" } },
        },
      },
      { in: { items: [{ name: "string" }] } },
    );
    expect(bad.diagnostics.some((d) => d.code === "UNKNOWN_INPUT_PATH")).toBe(true);
  });

  it("throws CONTRACT_ERROR for proven incompatible built-in call inputs", () => {
    expectJqtError(
      () => compile({ "=": { bad: { $subtract: ["@email", 1] } } }, { in: { email: "string" } }),
      "CONTRACT_ERROR",
      "validate",
    );

    expectJqtError(
      () => compile({ "=": { bad: { $uppercase: "@price" } } }, { in: { price: "number" } }),
      "CONTRACT_ERROR",
      "validate",
    );

    expectJqtError(
      () =>
        compile(
          { "=": { bad: { $map: { input: "@email", as: "x", value: "@x" } } } },
          { in: { email: "string" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );
  });

  it("allows unproven 'any' inputs (gradual typing)", () => {
    const q = compile({ "=": { diff: { $subtract: ["@a", 1] } } }, { in: { a: "any" } });
    expect(q.diagnostics).toEqual([]);
  });
});

describe("static $out compatibility checks", () => {
  it("passes when inferred output satisfies $out (including $coalesce and ? narrowing)", () => {
    const q = compile(
      {
        "?": { price: { $gt: "@cost" } },
        "=": {
          "...": ["first_name"],
          margin: { $subtract: ["@price", "@cost"] },
          display: { $coalesce: ["@nick", "@first_name"] },
        },
      },
      {
        in: {
          first_name: "string",
          "nick?": "string|null",
          "price?": "number",
          cost: "number",
        },
        out: {
          first_name: "string",
          margin: "number",
          display: "string",
        },
      },
    );
    expect(q.diagnostics).toEqual([]);
  });

  it("fails with CONTRACT_ERROR on missing, optional, nullable, wrong-type, and leaked fields", () => {
    const baseIn: JqtShape = {
      name: "string",
      "nick?": "string|null",
      price: "number",
      role: { $enum: ["DEV", "OPS", "ADMIN"] },
    };

    // Missing required output field
    expectJqtError(
      () =>
        compile({ "=": { name: "@name" } }, { in: baseIn, out: { name: "string", id: "number" } }),
      "CONTRACT_ERROR",
      "validate",
    );

    // Optional ($if without else) assigned to required field
    expectJqtError(
      () =>
        compile(
          {
            "=": {
              tag: { "?": { "@price": { $gt: 10 } }, "=": "high" },
            },
          },
          { in: baseIn, out: { tag: "string" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );

    // Nullable assigned to non-null field
    expectJqtError(
      () =>
        compile(
          { "=": { nick: "@nick" } },
          { in: { nick: "string|null" }, out: { nick: "string" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );

    // Wrong primitive type
    expectJqtError(
      () => compile({ "=": { price: "@name" } }, { in: baseIn, out: { price: "number" } }),
      "CONTRACT_ERROR",
      "validate",
    );

    // Enum overflow
    expectJqtError(
      () =>
        compile(
          { "=": { role: "@role" } },
          { in: baseIn, out: { role: { $enum: ["DEV", "OPS"] } } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );

    // Extra leaked key on closed $out (default)
    expectJqtError(
      () =>
        compile(
          { "=": { name: "@name", price: "@price" } },
          { in: baseIn, out: { name: "string" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );

    // Extra key allowed when $out has $open: true
    const open = compile(
      { "=": { name: "@name", price: "@price" } },
      { in: baseIn, out: { name: "string", $open: true } },
    );
    expect(open.diagnostics).toEqual([]);
  });

  it("rejects unproven lenient call assigned to required $out", () => {
    expectJqtError(
      () =>
        compile(
          { "=": { diff: { $subtract: ["@a", "@b"] } } },
          { mode: "lenient", out: { diff: "number" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );
  });

  it("fails fast if validateInput/validateOutput is enabled without a schema", () => {
    expectJqtError(
      () => compile({ "=": { a: 1 } }, { validateInput: true }),
      "SCHEMA_ERROR",
      "validate",
    );
    expectJqtError(
      () => compile({ "=": { a: 1 } }, { validateOutput: true }),
      "SCHEMA_ERROR",
      "validate",
    );
  });
});

describe("opt-in runtime boundary validation", () => {
  it("validates inputs and outputs at eval time only when enabled", async () => {
    const extensions = createExtensionRegistry();
    extensions.register({
      name: "$ext.demo.bad",
      version: "1.0.0",
      inputSchema: {},
      outputType: "any",
      handler: () => 123,
    });

    const compiledIn = compile(
      { "?": { price: { $gt: 0 } }, "=": { price: "@price" } },
      {
        in: { price: "number" },
        out: { price: "number" },
        validateInput: true,
        validateOutput: true,
      },
    );

    // Matching valid input passes
    const ok = evaluate(compiledIn, { price: 10 });
    expect(ok.kind).toBe("match");

    // Invalid input throws CONTRACT_ERROR (eval)
    expectJqtError(() => evaluate(compiledIn, { price: "free" }), "CONTRACT_ERROR", "eval");

    // noMatch skips output validation
    const noMatch = evaluate(compiledIn, { price: -5 });
    expect(noMatch.kind).toBe("noMatch");

    // evaluateMany & evaluateStream propagate CONTRACT_ERROR
    expectJqtError(() => evaluateMany(compiledIn, [{ price: "bad" }]), "CONTRACT_ERROR", "eval");
    await expect(async () => {
      for await (const _ of evaluateStream(compiledIn, [{ price: "bad" }])) {
        // noop
      }
    }).rejects.toThrow(JqtError);

    // Invalid runtime output via extension throws CONTRACT_ERROR (eval)
    const compiledOut = compile(
      { "=": { label: { "$ext.demo.bad": 1 } } },
      { out: { label: "string" }, validateOutput: true, extensions },
    );
    expectJqtError(() => evaluate(compiledOut, {}), "CONTRACT_ERROR", "eval");
  });

  it("passes runtime validation for random valid docs matching $in and $out", () => {
    const compiled = compile(
      {
        "?": { price: { $gt: "@cost" } },
        "=": {
          name: "@name",
          margin: { $subtract: ["@price", "@cost"] },
        },
      },
      {
        in: { name: "string", price: "number", cost: "number" },
        out: { name: "string", margin: "number" },
        validateInput: true,
        validateOutput: true,
      },
    );

    fc.assert(
      fc.property(
        fc.record({
          name: fc.string({ maxLength: 12 }),
          price: fc.integer({ min: 0, max: 1000 }),
          cost: fc.integer({ min: 0, max: 1000 }),
        }),
        (doc) => {
          const res = evaluate(compiled, doc);
          if (doc.price > doc.cost) {
            expect(res.kind).toBe("match");
          } else {
            expect(res.kind).toBe("noMatch");
          }
        },
      ),
      { numRuns: 100, seed: 20261220 },
    );
  });
});

describe("additional contract coverage (queries, projections, arrays, JSON Schema out)", () => {
  it("checks paths in or, not, $some quantifiers, and rename projections", () => {
    const q = compile(
      {
        "?": {
          "&&": [
            { "||": [{ a: { "==": 1 } }, { missingOr: { "==": 2 } }] },
            { "!": { missingNot: { "==": 3 } } },
            { rows: { $some: { as: "r", where: { "@r.badCol": { $gt: 0 } } } } },
          ],
        },
        "=": {
          "...": { a: "alpha", missingSrc: "beta" },
        },
      },
      { in: { a: "number", rows: [{ val: "number" }] } },
    );

    const codes = q.diagnostics.filter((d) => d.code === "UNKNOWN_INPUT_PATH");
    expect(codes.length).toBeGreaterThanOrEqual(4);
  });

  it("checks $filter, $find, $reduce, $byCall, $round, $mask, $concat, $sum, and $flatten", () => {
    const inShape: JqtShape = {
      name: "string",
      price: "number",
      rows: [{ id: "number", label: "string" }],
    };

    const ok = compile(
      {
        "=": {
          filt: { $filter: { input: "@rows", as: "r", where: { "@r.id": { $gt: 0 } } } },
          found: { $find: { input: "@rows", as: "r", where: { "@r.id": { "==": 1 } } } },
          tot: {
            $reduce: {
              input: "@rows",
              as: "r",
              acc: "acc",
              initial: 0,
              value: { $add: ["@acc", "@r.id"] },
            },
          },
          grouped: { $groupBy: { input: "@rows", as: "r", key: "@r.label" } },
          rounded: { $round: { value: "@price", precision: 2 } },
          masked: { $mask: { value: "@name", keepStart: 1, keepEnd: 1 } },
          joined: { $concat: ["@name", "!"] },
          flat: { $flatten: { input: "@rows" } },
          summed: { $sum: [1, 2] },
        },
      },
      { in: inShape },
    );
    expect(ok.diagnostics).toEqual([]);

    expectJqtError(
      () => compile({ "=": { x: { $round: { value: "@name" } } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
    );
    expectJqtError(
      () =>
        compile(
          { "=": { x: { $mask: { value: "@price", keepStart: 1, keepEnd: 1 } } } },
          { in: inShape },
        ),
      "CONTRACT_ERROR",
      "validate",
    );
    expectJqtError(
      () => compile({ "=": { x: { $concat: ["@price", "x"] } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
    );
    expectJqtError(
      () => compile({ "=": { x: { $sum: "@name" } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
    );
    expectJqtError(
      () => compile({ "=": { x: { $flatten: { input: "@name" } } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
    );
  });

  it("checks enum-to-primitive, array-element, null-to-non-null, and JSON Schema $out", () => {
    // Enum assignable to matching primitive
    const okEnum = compile(
      { "=": { role: "@role" } },
      { in: { role: { $enum: ["DEV", "OPS"] } }, out: { role: "string" } },
    );
    expect(okEnum.diagnostics).toEqual([]);

    // Enum containing null rejected for non-null string
    expectJqtError(
      () =>
        compile(
          { "=": { role: "@role" } },
          { in: { role: { $enum: ["DEV", null] } }, out: { role: "string" } },
        ),
      "CONTRACT_ERROR",
      "validate",
    );

    // Array element mismatch
    expectJqtError(
      () => compile({ "=": { xs: "@xs" } }, { in: { xs: ["string"] }, out: { xs: ["number"] } }),
      "CONTRACT_ERROR",
      "validate",
    );

    // Null literal rejected for non-null string
    expectJqtError(
      () => compile({ "=": { a: null } }, { out: { a: "string" } }),
      "CONTRACT_ERROR",
      "validate",
    );

    // JSON Schema object as `out`
    const jsonSchemaOut: JsonObject = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        name: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    };
    const okJsOut = compile(
      { "=": { name: "@name" } },
      { in: { name: "string" }, out: jsonSchemaOut, validateOutput: true },
    );
    expect(evaluate(okJsOut, { name: "Ada" }).kind).toBe("match");

    // Non-object passed to fromJsonSchema fails fast
    expectJqtError(
      () => fromJsonSchema("bad" as unknown as JsonObject),
      "SCHEMA_ERROR",
      "validate",
    );
  });

  it("checks spread, conditional and $cases paths against the current item", () => {
    const inShape: JqtShape = {
      name: "string",
      items: [{ id: "number", x: "number" }],
    };
    const warnings = (doc: unknown) =>
      compile(doc, { in: inShape }).diagnostics.map((d) => [d.code, d.path]);
    expect(
      warnings({
        "=": {
          rows: {
            $map: {
              input: "@items",
              as: "x",
              value: { "...": ["id", "nope"], "...x": 1 },
            },
          },
          renamed: { "...": { missing: "m" } },
        },
      }),
    ).toEqual([
      ["UNKNOWN_INPUT_PATH", '$.=.rows.$map.value["..."]'],
      ["UNKNOWN_INPUT_PATH", '$.=.renamed["..."]'],
    ]);
    // A bare predicate key reads the element's own field "x", not the binding named "x".
    expect(
      warnings({
        "=": {
          r: { $filter: { input: "@items", as: "x", where: { x: { ">": 1 } } } },
          c: { $cases: [{ "?": { ghost: { "==": 1 } }, "=": "@name" }, { "=": "@gone" }] },
          k: { "?": { name: { "==": "a" } }, "=": "@name", ":": "@lost" },
        },
      }),
    ).toEqual([
      ["UNKNOWN_INPUT_PATH", "$.=.c.$cases[0].?.ghost"],
      ["UNKNOWN_INPUT_PATH", "$.=.c.$cases[1].="],
      ["UNKNOWN_INPUT_PATH", "$.=.k.:"],
    ]);
    expect(warnings({ "?": { name: { "==": "a" } }, "=": "@name", ":": "@other" })).toEqual([
      ["UNKNOWN_INPUT_PATH", "$.:"],
    ]);
  });

  it("checks +, |> and loops without as (ADR-0014)", () => {
    const inShape: JqtShape = { name: "string", age: "number", items: [{ id: "number" }] };
    expectJqtError(
      () => compile({ "=": { x: { "+": ["@name", "@age"] } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
      '$.=.x["+"]',
    );
    expectJqtError(
      () => compile({ "=": { x: { "+": ["@items", { a: 1 }] } } }, { in: inShape }),
      "CONTRACT_ERROR",
      "validate",
    );
    const warnings = (doc: unknown) =>
      compile(doc, { in: inShape }).diagnostics.map((d) => [d.code, d.path]);
    expect(
      warnings({
        "=": {
          a: { "|>": ["@items", { $map: { value: "@ghost" } }] },
          b: { $filter: { input: "@items", where: { id: { ">": 1 }, nope: { "==": 1 } } } },
          c: { "+": ["@age", 1] },
        },
      }),
    ).toEqual([
      ["UNKNOWN_INPUT_PATH", '$.=.a["|>"][1].$map.value'],
      ["UNKNOWN_INPUT_PATH", "$.=.b.$filter.where.nope"],
    ]);
  });

  it("warns about unknown and ambiguous .. names (ADR-0015)", () => {
    const inShape: JqtShape = {
      store: { books: [{ price: "number" }], bike: { price: "number" } },
      fees: { price: "number" },
    };
    const warnings = (doc: unknown) =>
      compile(doc, { in: inShape }).diagnostics.map((d) => [d.code, d.path]);
    expect(
      warnings({
        "=": {
          a: "@..price",
          b: "@store.bike..price",
          c: "@..ghost",
          d: { $sum: "@store.books..price" },
        },
        // The starting value counts: fees..price finds fees.price, so no warning.
        "?": { "fees..price": { $exists: true } },
      }),
    ).toEqual([
      ["AMBIGUOUS_DESCENT", "$.=.a"],
      ["UNKNOWN_INPUT_PATH", "$.=.c"],
    ]);
  });
});
