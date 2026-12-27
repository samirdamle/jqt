import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  compile,
  createExtensionRegistry,
  evaluate,
  inferOutput,
  inferOutputSchema,
  JqtError,
  type JqtShape,
  type JsonObject,
  type JsonValue,
  shapeToJsonSchema,
} from "../src/index.js";

const DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

function matchesSchema(value: JsonValue, schema: JsonObject): boolean {
  if (Object.keys(schema).length === 0) return true;
  if ("enum" in schema) {
    const allowed = schema.enum as JsonValue[];
    return allowed.some((item) => item === value);
  }
  const typeSpec = schema.type;
  if (typeSpec !== undefined) {
    const types = Array.isArray(typeSpec) ? (typeSpec as string[]) : [typeSpec as string];
    const kind =
      value === null
        ? "null"
        : Array.isArray(value)
          ? "array"
          : typeof value === "object"
            ? "object"
            : typeof value;
    if (!types.includes(kind)) return false;
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    const itemSchema = schema.items as JsonObject;
    return value.every((el) => matchesSchema(el, itemSchema));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as JsonObject;
    const req = (schema.required as string[] | undefined) ?? [];
    for (const key of req) {
      if (!Object.hasOwn(obj, key)) return false;
    }
    const props = (schema.properties as Record<string, JsonObject> | undefined) ?? {};
    for (const key of Object.keys(obj)) {
      const val = obj[key] as JsonValue;
      if (Object.hasOwn(props, key)) {
        if (!matchesSchema(val, props[key] as JsonObject)) return false;
      } else if (schema.additionalProperties === false) {
        return false;
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        if (!matchesSchema(val, schema.additionalProperties as JsonObject)) return false;
      }
    }
  }
  return true;
}

describe("shapeToJsonSchema", () => {
  it("lowers scalar primitives and nullable forms", () => {
    expect(shapeToJsonSchema("string")).toEqual({ $schema: DRAFT_2020_12, type: "string" });
    expect(shapeToJsonSchema("number")).toEqual({ $schema: DRAFT_2020_12, type: "number" });
    expect(shapeToJsonSchema("boolean")).toEqual({ $schema: DRAFT_2020_12, type: "boolean" });
    expect(shapeToJsonSchema("null")).toEqual({ $schema: DRAFT_2020_12, type: "null" });
    expect(shapeToJsonSchema("any")).toEqual({ $schema: DRAFT_2020_12 });
    expect(shapeToJsonSchema("string|null")).toEqual({
      $schema: DRAFT_2020_12,
      type: ["string", "null"],
    });
    expect(shapeToJsonSchema("number|null")).toEqual({
      $schema: DRAFT_2020_12,
      type: ["number", "null"],
    });
    expect(shapeToJsonSchema("boolean|null")).toEqual({
      $schema: DRAFT_2020_12,
      type: ["boolean", "null"],
    });
    expect(shapeToJsonSchema("any|null")).toEqual({ $schema: DRAFT_2020_12 });
  });

  it("supports includeSchemaUri: false", () => {
    expect(shapeToJsonSchema("string", { includeSchemaUri: false })).toEqual({ type: "string" });
  });

  it("lowers $enum and single-element arrays", () => {
    expect(shapeToJsonSchema({ $enum: ["DEV", "OPS", null, 1, true] })).toEqual({
      $schema: DRAFT_2020_12,
      enum: ["DEV", "OPS", null, 1, true],
    });
    expect(shapeToJsonSchema(["number"])).toEqual({
      $schema: DRAFT_2020_12,
      type: "array",
      items: { type: "number" },
    });
    expect(shapeToJsonSchema([{ id: "string" }])).toEqual({
      $schema: DRAFT_2020_12,
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    });
  });

  it("encodes optional, nullable, escaped keys, and openness defaults", () => {
    const shape: JqtShape = {
      id: "string",
      "nick?": "string",
      email: "string|null",
      "bio?": "string|null",
      "foo\\?": "boolean",
      "bar\\??": "number",
    };

    expect(shapeToJsonSchema(shape)).toEqual({
      $schema: DRAFT_2020_12,
      type: "object",
      properties: {
        id: { type: "string" },
        nick: { type: "string" },
        email: { type: ["string", "null"] },
        bio: { type: ["string", "null"] },
        "foo?": { type: "boolean" },
        "bar?": { type: "number" },
      },
      required: ["id", "email", "foo?"],
      additionalProperties: false,
    });

    const openIn = shapeToJsonSchema({ id: "string" }, { role: "in" });
    expect(openIn.additionalProperties).toBe(true);

    const closedIn = shapeToJsonSchema({ id: "string", $closed: true }, { role: "in" });
    expect(closedIn.additionalProperties).toBe(false);

    const openOut = shapeToJsonSchema({ id: "string", $open: true }, { role: "out" });
    expect(openOut.additionalProperties).toBe(true);
  });

  it("supports wildcard record maps and mixed objects", () => {
    expect(shapeToJsonSchema({ "*": "number" })).toEqual({
      $schema: DRAFT_2020_12,
      type: "object",
      additionalProperties: { type: "number" },
    });

    expect(shapeToJsonSchema({ id: "string", "*": "number" })).toEqual({
      $schema: DRAFT_2020_12,
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: { type: "number" },
    });
  });

  it("rejects forbidden keys and invalid shapes with structured errors", () => {
    const expectCode = (fn: () => unknown, code: string) => {
      expect(fn).toThrowError(JqtError);
      try {
        fn();
      } catch (err) {
        expect((err as JqtError).code).toBe(code);
        expect((err as JqtError).phase).toBe("validate");
      }
    };

    const protoObj = JSON.parse('{"__proto__":"string"}') as JqtShape;
    expectCode(() => shapeToJsonSchema(protoObj), "FORBIDDEN_KEY");
    expectCode(() => shapeToJsonSchema({ constructor: "string" }), "FORBIDDEN_KEY");
    expectCode(() => shapeToJsonSchema({ prototype: "string" }), "FORBIDDEN_KEY");

    expectCode(() => shapeToJsonSchema("int" as JqtShape), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema("string|number" as JqtShape), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ $enum: [] }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ $enum: [{ a: 1 } as unknown as string] }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ $enum: ["a"], extra: "string" }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema([] as unknown as JqtShape), "SCHEMA_ERROR");
    expectCode(
      () => shapeToJsonSchema(["string", "number"] as unknown as JqtShape),
      "SCHEMA_ERROR",
    );
    expectCode(() => shapeToJsonSchema({ $open: true, $closed: true }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ $open: "yes" as unknown as boolean }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ "?": "string" }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema({ "": "string" }), "SCHEMA_ERROR");
    expectCode(() => shapeToJsonSchema(123 as unknown as JqtShape), "SCHEMA_ERROR");
  });
});

describe("inferOutput & inferOutputSchema", () => {
  it("handles query-only documents", () => {
    const q = compile({ "?": { price: { $gt: 0 } } });
    expect(inferOutput(q)).toBe("any");
    expect(inferOutput(q, { "price?": "number", name: "string" })).toEqual({
      price: "number",
      name: "string",
    });
  });

  it("infers literals, = copy-all, = pick, = rename, and override precedence", () => {
    const input: JqtShape = {
      first_name: "string",
      "nick?": "string|null",
      profile: { id: "number", "tag?": "string" },
      price: "number",
      cost: "number",
    };

    const pickRename = compile({
      "=": {
        "...": { first_name: "firstName", "profile.id": "meta.userId", nick: "alias" },
        flag: true,
        count: 3,
        empty: null,
        label: "ok",
        litArr: { $literal: [1, 2, 3] },
        litObj: { $literal: { a: "x" } },
      },
    });

    expect(inferOutput(pickRename, input)).toEqual({
      firstName: "string",
      meta: { userId: "number" },
      "alias?": "string|null",
      flag: "boolean",
      count: "number",
      empty: "null",
      label: "string",
      litArr: ["number"],
      litObj: { a: "string" },
    });

    const copyAll = compile({
      "=": {
        "...": true,
        price: { "?": { "@cost": { $gt: 0 } }, "=": "discounted" },
      },
    });
    const outAll = inferOutput(copyAll, input) as Record<string, JqtShape>;
    // Optional explicit entry over required projected key preserves projected key or overrides
    expect(outAll.price).toBe("any");
    expect(outAll.first_name).toBe("string");

    const pickArr = compile({
      "=": {
        "...": ["first_name", "profile.id"],
      },
    });
    expect(inferOutput(pickArr, input)).toEqual({
      first_name: "string",
      profile: { id: "number" },
    });
  });

  it("infers Core functions ($if, $coalesce, $get, $has, $set, $map, $filter, $reduce, $array, $object, conversions, $mask)", () => {
    const input: JqtShape = {
      first: "string",
      "nick?": "string|null",
      email: "string",
      items: [{ name: "string", price: "number" }],
      nested: { a: "number", "b?": "string" },
    };

    const q = compile({
      "=": {
        branchFull: { "?": { "@first": { "==": "Ada" } }, "=": "yes", ":": "no" },
        branchNoElse: { "?": { "@first": { "==": "Ada" } }, "=": 1 },
        branchMixed: { "?": { "@first": { "==": "Ada" } }, "=": 1, ":": null },
        display: { $coalesce: ["@nick", "@first"] },
        maybeNick: { $coalesce: ["@nick", null] },
        gotStatic: { $get: { input: "@nested", path: "a" } },
        gotDefault: { $get: { input: "@nested", path: "b", default: "none" } },
        gotDynamic: { $get: { input: "@nested", path: "@first" } },
        hasA: { $has: { input: "@nested", path: "a" } },
        updated: { $set: { input: "@nested", path: "c", value: true } },
        names: { $map: { input: "@items", as: "it", value: "@it.name" } },
        cheap: { $filter: { input: "@items", as: "it", where: { "@it.price": { $lt: 10 } } } },
        total: {
          $reduce: {
            input: "@items",
            as: "it",
            acc: "sum",
            initial: 0,
            value: { $add: ["@sum", "@it.price"] },
          },
        },
        full: { $concat: ["@first", " ", "@email"] },
        dt: { $date: "2026-01-01" },
        num: { $number: "42" },
        str: { $string: 42 },
        bool: { $boolean: 1 },
        arrWrap: { $array: "@first" },
        arrList: { $array: ["@first", 1] },
        objStatic: {
          $object: [
            ["k", "@first"],
            ["n", 1],
          ],
        },
        objDyn: { $object: [["@first", 1]] },
        masked: { $mask: { value: "@email", keepStart: 2, keepEnd: 4 } },
      },
    });

    expect(inferOutput(q, input)).toEqual({
      branchFull: "string",
      "branchNoElse?": "number",
      branchMixed: "number|null",
      display: "string",
      "maybeNick?": "string",
      gotStatic: "number",
      gotDefault: "string",
      "gotDynamic?": "any",
      hasA: "boolean",
      updated: { a: "number", "b?": "string", c: "boolean" },
      names: ["string"],
      cheap: [{ name: "string", price: "number" }],
      total: "number",
      full: "string",
      dt: "string",
      num: "number",
      str: "string",
      bool: "boolean",
      arrWrap: ["string"],
      arrList: ["any"],
      objStatic: { k: "string", n: "number" },
      objDyn: { "*": "number" },
      masked: "string",
    });
  });

  it("infers Standard functions and collection byCall helpers", () => {
    const input: JqtShape = {
      nums: ["number"],
      words: ["string"],
      items: [{ cat: "string", score: "number" }],
      rec: { a: "number", b: "string", c: "boolean" },
    };

    const q = compile({
      "=": {
        up: { $uppercase: "@words[0]" },
        low: { $lowercase: "@words[0]" },
        sub: { $substring: { value: "@words[0]", start: 0, end: 2 } },
        rep: { $replace: { value: "@words[0]", search: "a", replace: "b" } },
        sum: { $sum: "@nums" },
        mean: { $mean: "@nums" },
        minN: { $min: "@nums" },
        maxS: { $max: "@words" },
        sz: { $size: "@nums" },
        inc: { $includes: { input: "@nums", value: 1 } },
        abs: { $abs: -5 },
        rnd: { $round: { value: 1.5, precision: 0 } },
        subN: { $subtract: [5, 2] },
        mul: { $multiply: [2, 3] },
        div: { $divide: [6, 2] },
        mod: { $modulo: [7, 2] },
        uniq: { $uniq: "@nums" },
        compact: { $compact: "@nums" },
        flat: { $flatten: { input: "@nums" } },
        chunk: { $chunk: { input: "@nums", size: 2 } },
        found: { $find: { input: "@items", as: "it", where: { "@it.score": { $gt: 1 } } } },
        grouped: { $groupBy: { input: "@items", as: "it", key: "@it.cat" } },
        keyed: { $keyBy: { input: "@items", as: "it", key: "@it.cat" } },
        counted: { $countBy: { input: "@items", as: "it", key: "@it.cat" } },
        uniqBy: { $uniqBy: { input: "@items", as: "it", key: "@it.cat" } },
        sorted: { $sortBy: { input: "@items", as: "it", key: "@it.score" } },
        ordered: { $orderBy: { input: "@items", as: "it", key: "@it.score", direction: "desc" } },
        picked: { $pick: { input: "@rec", keys: ["a", "b"] } },
        omitted: { $omit: { input: "@rec", keys: ["c"] } },
        merged: { $merge: ["@rec", { d: "x" }] },
      },
    });

    expect(inferOutput(q, input)).toEqual({
      up: "string",
      low: "string",
      sub: "string",
      rep: "string",
      sum: "number",
      "mean?": "number",
      "minN?": "number",
      "maxS?": "string",
      sz: "number",
      inc: "boolean",
      abs: "number",
      rnd: "number",
      subN: "number",
      mul: "number",
      div: "number",
      mod: "number",
      uniq: ["number"],
      compact: ["number"],
      flat: ["any"],
      chunk: [["number"]],
      "found?": { cat: "string", score: "number" },
      grouped: { "*": [{ cat: "string", score: "number" }] },
      keyed: { "*": { cat: "string", score: "number" } },
      counted: { "*": "number" },
      uniqBy: [{ cat: "string", score: "number" }],
      sorted: [{ cat: "string", score: "number" }],
      ordered: [{ cat: "string", score: "number" }],
      picked: { a: "number", b: "string" },
      omitted: { a: "number", b: "string" },
      merged: { a: "number", b: "string", c: "boolean", d: "string" },
    });
  });

  it("infers $stats.* pack including exact $stats.describe optional fields", () => {
    const q = compile(
      {
        "=": {
          med: { "$stats.median": "@xs" },
          modes: { "$stats.mode": "@xs" },
          z: { "$stats.zScore": { input: "@xs" } },
          summary: { "$stats.describe": "@xs" },
        },
      },
      { packs: ["stats"] },
    );

    expect(inferOutput(q, { xs: ["number"] })).toEqual({
      "med?": "number",
      "modes?": ["number"],
      "z?": ["number"],
      "summary?": {
        count: "number",
        min: "number",
        q1: "number",
        median: "number",
        mean: "number",
        q3: "number",
        max: "number",
        iqr: "number",
        range: "number",
        "variance?": "number",
        "stdDev?": "number",
      },
    });
  });

  it("infers custom $ext.* extension output types", () => {
    const extensions = createExtensionRegistry();
    extensions.register({
      name: "$ext.demo.tag",
      version: "1.0.0",
      inputSchema: { type: "string" },
      outputType: "string",
      handler: (v) => String(v),
    });
    extensions.register({
      name: "$ext.demo.bag",
      version: "1.0.0",
      inputSchema: { type: "object" },
      outputType: "object",
      handler: () => ({}),
    });
    extensions.register({
      name: "$ext.demo.list",
      version: "1.0.0",
      inputSchema: { type: "array" },
      outputType: "array",
      handler: () => [],
    });

    const q = compile(
      {
        "=": {
          t: { "$ext.demo.tag": "@x" },
          b: { "$ext.demo.bag": "@y" },
          l: { "$ext.demo.list": "@z" },
        },
      },
      { extensions },
    );

    expect(inferOutput(q)).toEqual({
      t: "string",
      b: { "*": "any" },
      l: ["any"],
    });
  });
});

describe("flow narrowing and strict vs lenient inference", () => {
  it("narrows top-level conjunction predicates from ? into >", () => {
    const input: JqtShape = {
      "a?": "string",
      "b?": "string|null",
      "c?": "any|null",
      "d?": "number|null",
      "e?": "string|null",
      "f?": "string",
      "g?": "string",
    };

    const q = compile({
      "?": {
        "&&": [
          { a: { $exists: true } },
          { b: { "!=": null } },
          { c: { "==": "fixed" } },
          { d: { $gt: 0 } },
          { "||": [{ e: { $exists: true } }, { f: { $exists: true } }] },
          { "!": { g: { $exists: false } } },
        ],
      },
      "=": {
        "...": ["a", "b", "c", "d", "e", "f", "g"],
      },
    });

    expect(inferOutput(q, input)).toEqual({
      a: "string",
      b: "string",
      c: "string",
      d: "number",
      "e?": "string|null",
      "f?": "string",
      "g?": "string",
    });
  });

  it("does not narrow on $exists: false or = null", () => {
    const q = compile({
      "?": {
        "&&": [{ x: { $exists: false } }, { y: { "==": null } }],
      },
      "=": { "...": ["x", "y"] },
    });
    expect(inferOutput(q, { "x?": "string", "y?": "string|null" })).toEqual({
      "x?": "string",
      "y?": "string|null",
    });
  });

  it("marks unproven fallible calls and div/mod optional in lenient mode", () => {
    const unproven = compile(
      {
        "=": {
          diff: { $subtract: ["@a", "@b"] },
          ratio: { $divide: ["@a", "@b"] },
          hasA: { $has: { input: "@@", path: "a" } },
        },
      },
      { mode: "lenient" },
    );
    expect(inferOutput(unproven)).toEqual({
      "diff?": "number",
      "ratio?": "number",
      hasA: "boolean",
    });

    const proven = compile(
      {
        "=": {
          diff: { $subtract: ["@a", "@b"] },
          ratio: { $divide: ["@a", "@b"] },
        },
      },
      { mode: "lenient" },
    );
    expect(inferOutput(proven, { a: "number", b: "number" })).toEqual({
      diff: "number",
      "ratio?": "number",
    });

    const strict = compile(
      {
        "=": {
          diff: { $subtract: ["@a", "@b"] },
          ratio: { $divide: ["@a", "@b"] },
        },
      },
      { mode: "strict" },
    );
    expect(inferOutput(strict)).toEqual({
      diff: "number",
      ratio: "number",
    });
  });

  it("proves string and number calls in lenient mode when inputShape matches", () => {
    const q = compile(
      {
        "=": {
          joined: { $concat: ["@s", "!"] },
          up: { $uppercase: "@s" },
          masked: { $mask: { value: "@s", keepStart: 1, keepEnd: 1 } },
          dt: { $date: "@n" },
          added: { $add: ["@n", 1] },
          absVal: { $abs: "@n" },
          rounded: { $round: { value: "@n", precision: 1 } },
          total: { $sum: "@nums" },
        },
      },
      { mode: "lenient" },
    );

    expect(inferOutput(q, { s: "string", n: "number", nums: ["number"] })).toEqual({
      joined: "string",
      up: "string",
      masked: "string",
      dt: "string",
      added: "number",
      absVal: "number",
      rounded: "number",
      total: "number",
    });

    // Unproven calls turn optional in lenient mode
    expect(inferOutput(q)).toEqual({
      "joined?": "string",
      "up?": "string",
      "masked?": "string",
      "dt?": "string",
      "added?": "number",
      "absVal?": "number",
      "rounded?": "number",
      "total?": "number",
    });
  });

  it("joins enums, objects, arrays, and handles wildcard refs and dynamic fallbacks", () => {
    const input: JqtShape = {
      role: { $enum: ["DEV", "OPS"] },
      altRole: { $enum: ["OPS", "ADMIN"] },
      bag: { "*": "number" },
      items: [{ id: "number", meta: { tag: "string" } }],
      dyn: "any",
    };

    const q = compile({
      "?": { n: { $gt: "@base" } },
      "=": {
        mergedRole: { "?": { "@dyn": { "==": 1 } }, "=": "@role", ":": "@altRole" },
        roleOrNull: { "?": { "@dyn": { "==": 1 } }, "=": "@role", ":": null },
        objJoin: { "?": { "@dyn": { "==": 1 } }, "=": { a: 1, b: "x" }, ":": { a: 2, c: true } },
        arrJoin: { "?": { "@dyn": { "==": 1 } }, "=": [1], ":": ["x"] },
        tags: "@items[*].meta.tag",
        ids: "@items[*]",
        pickWild: { $pick: { input: "@bag", keys: ["k1"] } },
        dynMerge: { $merge: ["@dyn", { x: 1 }] },
        badSet: { $set: { input: "@dyn", path: "a", value: 1 } },
        badGet: { $get: { input: "@bag", path: "bad..path", default: "fallback" } },
        minAny: { $min: "@dyn" },
      },
    });

    expect(inferOutput(q, { ...input, "n?": "any", base: "number" })).toEqual({
      mergedRole: { $enum: ["DEV", "OPS", "ADMIN"] },
      roleOrNull: { $enum: ["DEV", "OPS", null] },
      objJoin: { a: "number", "b?": "string", "c?": "boolean" },
      arrJoin: ["any"],
      tags: ["string"],
      ids: [{ id: "number", meta: { tag: "string" } }],
      pickWild: { "k1?": "number" },
      dynMerge: { "*": "any" },
      badSet: { "*": "any" },
      badGet: "any",
      "minAny?": "any",
    });
  });
});

describe("property-based invariants and conformance sweep", () => {
  it("never mutates inputShape and is deterministic", () => {
    const input: JqtShape = {
      name: "string",
      "nick?": "string|null",
      price: "number",
      cost: "number",
    };
    const snapshot = structuredClone(input);
    const q = compile({
      "?": { nick: { "!=": null } },
      "=": {
        "...": ["name", "nick"],
        margin: { $subtract: ["@price", "@cost"] },
      },
    });

    const first = inferOutputSchema(q, input);
    const second = inferOutputSchema(q, input);
    expect(input).toEqual(snapshot);
    expect(first).toEqual(second);
  });

  it("satisfies Draft 2020-12 soundness across random valid documents", () => {
    const inputShape: JqtShape = {
      first_name: "string",
      "nickname?": "string|null",
      price: "number",
      cost: "number",
      items: [{ qty: "number", label: "string" }],
    };
    const compiled = compile({
      "?": { price: { $gt: "@cost" } },
      "=": {
        "...": ["first_name"],
        display: { $coalesce: ["@nickname", "@first_name"] },
        margin: { $subtract: ["@price", "@cost"] },
        labels: { $map: { input: "@items", as: "it", value: "@it.label" } },
        bonus: { "?": { "@price": { $gt: 100 } }, "=": true },
      },
    });
    const outSchema = inferOutputSchema(compiled, inputShape);

    fc.assert(
      fc.property(
        fc.record({
          first_name: fc.string({ maxLength: 16 }),
          nickname: fc.option(fc.string({ maxLength: 16 }), { nil: null }),
          includeNick: fc.boolean(),
          price: fc.integer({ min: 0, max: 500 }),
          cost: fc.integer({ min: 0, max: 500 }),
          items: fc.array(
            fc.record({
              qty: fc.integer({ min: 1, max: 10 }),
              label: fc.string({ maxLength: 8 }),
            }),
            { maxLength: 5 },
          ),
        }),
        ({ includeNick, nickname, ...rest }) => {
          const doc: JsonObject = includeNick ? { ...rest, nickname } : { ...rest };
          const result = evaluate(compiled, doc);
          if (result.kind === "match") {
            expect(matchesSchema(result.output, outSchema)).toBe(true);
          }
        },
      ),
      { numRuns: 100, seed: 20261220 },
    );
  });

  it("emits valid Draft 2020-12 schemas across all compilable conformance cases", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const casesDir = resolve(here, "../../../conformance/cases");
    const files = readdirSync(casesDir)
      .filter((f) => f.endsWith(".json"))
      .sort();

    let checked = 0;
    for (const file of files) {
      const suite = JSON.parse(readFileSync(join(casesDir, file), "utf8")) as {
        cases: {
          query: unknown;
          mode?: "strict" | "lenient";
          packs?: "stats"[];
          extensions?: {
            name: string;
            version: string;
            inputSchema: JsonObject;
            outputType: "string" | "number" | "boolean" | "null" | "array" | "object" | "any";
          }[];
          expected: { kind: string; output?: JsonValue };
        }[];
      };
      for (const tc of suite.cases) {
        if (tc.expected.kind === "error") continue;
        const registry = createExtensionRegistry();
        for (const ext of tc.extensions ?? []) {
          registry.register({
            name: ext.name,
            version: ext.version,
            inputSchema: ext.inputSchema,
            outputType: ext.outputType,
            handler: () => null,
          });
        }
        let compiled: ReturnType<typeof compile>;
        try {
          compiled = compile(tc.query, {
            mode: tc.mode,
            packs: tc.packs,
            extensions: registry,
          });
        } catch {
          continue;
        }
        const schema = inferOutputSchema(compiled);
        expect(schema.$schema).toBe(DRAFT_2020_12);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(40);
  });
});

describe("inferOutput for conditionals, $cases and spread (ADR-0011, ADR-0012)", () => {
  const input = {
    first: "string",
    "nick?": "string|null",
    age: "number",
    items: [{ name: "string", price: "number", "tag?": "string" }],
  } satisfies JqtShape;
  const infer = (doc: unknown): JqtShape => inferOutput(compile(doc), input);

  it("infers non-object transforms and joins a top-level fallback", () => {
    expect(infer({ "=": "@first" })).toBe("string");
    expect(infer({ "=": { t: { "=": "@age" } } })).toEqual({ t: "number" });
    expect(infer({ "?": { first: { "==": "Ada" } }, "=": "@first", ":": "?" })).toBe("string");
    expect(infer({ "?": { first: { "==": "Ada" } }, "=": "@first", ":": 0 })).toBe("any");
    expect(infer({ "?": { age: { ">": 1 } } })).toEqual(input);
  });

  it("narrows nested conditionals and marks else-less results optional", () => {
    expect(
      infer({ "=": { x: { "?": { nick: { $exists: true } }, "=": "@nick", ":": "none" } } }),
    ).toEqual({ x: "string|null" });
    expect(infer({ "=": { x: { "?": { nick: { "!=": null } } } } })).toEqual({
      "x?": { first: "string", nick: "string", age: "number", items: input.items },
    });
  });

  it("joins $cases branches and is optional without a default", () => {
    expect(
      infer({
        "=": {
          c: { $cases: [{ "?": { age: { ">=": 65 } }, "=": "S" }, { "=": "T" }] },
          d: { $cases: [{ "?": { age: { ">=": 65 } }, "=": "S" }] },
        },
      }),
    ).toEqual({ c: "string", "d?": "string" });
  });

  it("infers spread inside loops from the current element", () => {
    const rows = (value: unknown) =>
      infer({ "=": { rows: { $map: { input: "@items", as: "it", value } } } });
    expect(rows({ "...": ["name"], p: "@price" })).toEqual({
      rows: [{ name: "string", p: "number" }],
    });
    expect(rows({ "...": { name: "n", tag: "meta.t" } })).toEqual({
      rows: [{ n: "string", "meta?": { "t?": "string" } }],
    });
    expect(rows({ "...": true, price: "@name" })).toEqual({
      rows: [{ name: "string", price: "string", "tag?": "string" }],
    });
    expect(rows({ "?": { tag: { $exists: true } } })).toEqual({
      rows: [{ name: "string", price: "number", tag: "string" }],
    });
  });
});

describe("inferOutput for +, ??, |> and loops without as (ADR-0014)", () => {
  const input = {
    first: "string",
    "nick?": "string|null",
    age: "number",
    tags: ["string"],
    nums: ["number"],
    items: [{ name: "string", price: "number" }],
  } satisfies JqtShape;
  const infer = (doc: unknown, mode?: "lenient"): JqtShape =>
    inferOutput(compile(doc, mode ? { mode } : {}), input);

  it("infers + from proven operand kinds", () => {
    expect(infer({ "=": { "+": ["@age", 1] } })).toBe("number");
    expect(infer({ "=": { "+": ["@first", "!"] } })).toBe("string");
    expect(infer({ "=": { "+": ["@tags", ["x"]] } })).toEqual(["string"]);
    expect(infer({ "=": { "+": ["@tags", "@nums"] } })).toEqual(["any"]);
    expect(infer({ "=": { x: { "+": ["@nick", "!"] } } })).toEqual({ x: "any" });
    expect(infer({ "=": { x: { "+": ["@nick", "!"] } } }, "lenient")).toEqual({ "x?": "any" });
  });

  it("infers ?? like $coalesce", () => {
    expect(infer({ "=": { d: { "??": ["@nick", "@first"] } } })).toEqual(
      inferOutput(compile({ "=": { d: { $coalesce: ["@nick", "@first"] } } }), input),
    );
  });

  it("infers each pipeline step against the previous result", () => {
    expect(
      infer({
        "=": {
          "|>": [
            "@items",
            { $filter: { where: { price: { ">": 1 } } } },
            { $map: { value: "@name" } },
          ],
        },
      }),
    ).toEqual(["string"]);
    expect(
      infer({
        "=": {
          x: { "|>": [{ $find: { input: "@items", where: { price: { ">": 1 } } } }, "@price"] },
        },
      }),
    ).toEqual({
      "x?": "number",
    });
  });

  it("infers loops without as from the current element", () => {
    expect(infer({ "=": { $map: { input: "@items", value: "@price" } } })).toEqual(["number"]);
    expect(
      infer({
        "=": { $reduce: { input: "@nums", acc: "s", initial: 0, value: { "+": ["@s", "@"] } } },
      }),
    ).toBe("number");
  });
});

describe("inferOutput for .. descendant paths (ADR-0015)", () => {
  const input = {
    store: { books: [{ title: "string", price: "number" }], bike: { price: "number" } },
    tags: ["string"],
    "meta?": { "*": "string" },
  } satisfies JqtShape;
  const infer = (doc: unknown): JqtShape => inferOutput(compile(doc), input);

  it("joins every reachable match into an array", () => {
    expect(infer({ "=": "@store..price" })).toEqual(["number"]);
    expect(infer({ "=": "@store..books[*].title" })).toEqual(["string"]);
    expect(infer({ "=": "@store..[0]" })).toEqual([{ title: "string", price: "number" }]);
    // Nested nodelists flatten, as at runtime (spec 01 §4 rule 4).
    expect(
      inferOutput(compile({ "=": "@rows[*].cells[*].v" }), {
        rows: [{ cells: [{ v: "number" }] }],
      }),
    ).toEqual(["number"]);
  });

  it("falls back to any for open shapes and unknown names", () => {
    expect(infer({ "=": "@..price" })).toEqual(["any"]);
    expect(infer({ "=": "@store..nope" })).toEqual(["any"]);
  });
});

describe("top-level MISSING result inference (ADR-0017)", () => {
  it("infers null for a branch that may be MISSING", () => {
    const input: JqtShape = { "email?": "string", name: "string", tags: ["string"] };
    expect(inferOutput(compile({ "=": "@email" }), input)).toBe("string|null");
    expect(inferOutput(compile({ "=": "@name" }), input)).toBe("string");
    expect(inferOutput(compile({ "=": { $last: "@tags" } }), input)).toBe("string|null");
    expect(
      inferOutput(compile({ "?": { name: { "==": "x" } }, "=": "@name", ":": "@email" }), input),
    ).toBe("string|null");
  });

  it("rejects a non-null $out when the result may be MISSING", () => {
    expect(() => compile({ "=": "@email" }, { in: { "email?": "string" }, out: "string" })).toThrow(
      JqtError,
    );
    expect(() =>
      compile({ "=": "@email" }, { in: { "email?": "string" }, out: "string|null" }),
    ).not.toThrow();
  });
});
