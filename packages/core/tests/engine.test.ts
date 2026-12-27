import { describe, expect, it } from "vitest";
import {
  BUILTIN_FUNCTION_NAMES,
  CORE_FUNCTION_NAMES,
  compile,
  createExtensionRegistry,
  createJqtTransformStream,
  deepEqual,
  evaluate,
  evaluateMany,
  evaluateStream,
  JqtError,
  STANDARD_FUNCTION_NAMES,
} from "../src/index.js";

function expectJqtError(fn: () => unknown, code: string, phase?: string): JqtError {
  try {
    fn();
    expect.unreachable(`Expected JqtError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(JqtError);
    const je = err as JqtError;
    expect(je.code).toBe(code);
    if (phase) expect(je.phase).toBe(phase);
    return je;
  }
}

describe("stdlib manifest counts", () => {
  it("exposes 17 Core and 53 Standard built-in functions (70 total)", () => {
    expect(CORE_FUNCTION_NAMES.size).toBe(17);
    expect(STANDARD_FUNCTION_NAMES.size).toBe(53);
    expect(BUILTIN_FUNCTION_NAMES.size).toBe(70);
  });
});

describe("compiler & validation edge cases", () => {
  it("rejects non-object top-level query and unknown keys", () => {
    expectJqtError(() => compile([]), "SCHEMA_ERROR", "validate");
    expectJqtError(() => compile({ "?": { a: { "==": 1 } }, extra: true }), "SCHEMA_ERROR");
  });

  it("rejects invalid logical compositions and empty structures", () => {
    expectJqtError(() => compile({ "?": "nope" }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "?": {} }), "SCHEMA_ERROR");
    expectJqtError(
      () => compile({ "?": { "&&": [{ a: { "==": 1 } }], b: { "==": 2 } } }),
      "SCHEMA_ERROR",
    );
    expectJqtError(() => compile({ "?": { "||": [] } }), "INVALID_OPERATOR");
    expectJqtError(() => compile({ "?": { a: {} } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "?": { a: { $bogus: 1 } } }), "INVALID_OPERATOR");
    expectJqtError(() => compile({ "?": { a: { $exists: "yes" } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "?": { a: { $in: "not-array" } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "?": { a: { "~": 42 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "?": { a: { $some: "bad" } } }), "SCHEMA_ERROR");
    expectJqtError(
      () => compile({ "?": { a: { $some: { as: "true", where: { "@true": { "==": 1 } } } } } }),
      "PARSE_ERROR",
    );
    expectJqtError(
      () => compile({ "?": { a: { $some: { as: "bad-id", where: { "@a": { "==": 1 } } } } } }),
      "PARSE_ERROR",
    );
  });

  it("rejects invalid projections and malformed paths", () => {
    expect(evaluate(compile({ "=": "text" }), {})).toMatchObject({ kind: "match", output: "text" });
    expectJqtError(() => compile({ ">": { a: "@a" } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": 1, ":": 2 }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": false } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": [] } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": ["a", "a"] } }), "COLLISION_ERROR");
    expectJqtError(() => compile({ "=": { "...": [123] } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": {} } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": { a: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { "...": { a: "x[*]" } } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { "...": { a: "x[0]" } } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { $bad: 1 } }), "UNKNOWN_FUNCTION");
    expectJqtError(() => compile({ "=": { "...": true, $bad: 1 } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $concat: ["a"], extra: 1 } } }), "SCHEMA_ERROR");
    expect(compile({ "=": { x: "" } }).version).toBe("1.0");
    expectJqtError(() => compile({ "=": { x: "@.a" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a." } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@@foo" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a[01]" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a[foo]" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: '@a["unterminated' } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: '@a["ok"extra]' } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a[*foo]" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a[" } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: '@a["bad\\q"]' } }), "INVALID_PATH");
    expectJqtError(() => compile({ "=": { x: "@a!b" } }), "INVALID_PATH");
  });

  it("rejects bad conditional/$cases/$map/$filter/$reduce/$find/$byCall shapes and duplicate as/acc", () => {
    expectJqtError(() => compile({ "=": { x: { $if: 1 } } }), "UNKNOWN_FUNCTION");
    expectJqtError(() => compile({ "=": { x: { ":": 1 } } }), "SCHEMA_ERROR");
    expectJqtError(
      () => compile({ "=": { x: { "?": { a: { "==": 1 } }, y: 1 } } }),
      "SCHEMA_ERROR",
    );
    expectJqtError(() => compile({ "=": { x: { "?": { a: { "=": 1 } } } } }), "INVALID_OPERATOR");
    expectJqtError(() => compile({ "?": { "&": [{ a: { "==": 1 } }] } }), "INVALID_OPERATOR");
    expectJqtError(() => compile({ "?": { "|": [{ a: { "==": 1 } }] } }), "INVALID_OPERATOR");
    expectJqtError(() => compile({ "=": { x: { $cases: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $cases: [] } } }), "ARITY_ERROR");
    expectJqtError(() => compile({ "=": { x: { $cases: [1] } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $cases: [{}] } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $cases: [{ "=": 1, y: 2 }] } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $map: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $filter: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $reduce: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(
      () =>
        compile({
          "=": {
            x: {
              $reduce: { input: "@a", as: "it", acc: "it", initial: 0, value: "@it" },
            },
          },
        }),
      "SHADOWED_BINDING",
    );
    expectJqtError(() => compile({ "=": { x: { $groupBy: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $find: 1 } } }), "SCHEMA_ERROR");
    expectJqtError(() => compile({ "=": { x: { $unknown: 1 } } }), "UNKNOWN_FUNCTION");
  });

  it("enforces extension registry rules", () => {
    const reg = createExtensionRegistry();
    expectJqtError(
      () =>
        reg.register({
          name: "$sum",
          version: "1.0.0",
          inputSchema: {},
          outputType: "number",
          handler: () => 0,
        }),
      "SCHEMA_ERROR",
    );
    expectJqtError(
      () =>
        reg.register({
          name: "$badName",
          version: "1.0.0",
          inputSchema: {},
          outputType: "number",
          handler: () => 0,
        }),
      "SCHEMA_ERROR",
    );
    reg.register({
      name: "$ext.demo.echo",
      version: "1.0.0",
      inputSchema: { type: "string" },
      outputType: "string",
      handler: (x) => x,
    });
    expect(reg.list()).toHaveLength(1);
    const badRet = createExtensionRegistry();
    badRet.register({
      name: "$ext.demo.wrong",
      version: "1.0.0",
      inputSchema: {},
      outputType: "number",
      handler: () => "oops",
    });
    const compiled = compile({ "=": { v: { "$ext.demo.wrong": 1 } } }, { extensions: badRet });
    expectJqtError(() => evaluate(compiled, {}), "EXTENSION_ERROR", "eval");
  });
});

describe("complete stdlib coverage", () => {
  it("evaluates $get, $has, $concat, $string, $boolean, $array, $object", () => {
    const compiled = compile({
      "=": {
        g1: { $get: { input: "@u", path: "a.b", default: "fallback" } },
        g2: { $get: { input: "@u", path: "a.nullVal", default: "fallback" } },
        g3: { $get: { input: "@u", path: "missing" } },
        h1: { $has: { input: "@u", path: "a.nullVal" } },
        h2: { $has: { input: "@u", path: "a.nope" } },
        cat: { $concat: ["Ada", " ", "Lovelace"] },
        sNum: { $string: 42 },
        sBool: { $string: true },
        sNull: { $string: null },
        sArr: { $string: [1, 2] },
        b0: { $boolean: 0 },
        b1: { $boolean: 5 },
        bStr: { $boolean: "" },
        bNull: { $boolean: null },
        bObj: { $boolean: {} },
        aWrap: { $array: "one" },
        aList: { $array: [1, "@missing", 2] },
        aMiss: { $array: "@missing" },
        obj: {
          $object: [
            ["k1", 1],
            ["k2", "@missing"],
            ["k1", 2],
          ],
        },
      },
    });
    const res = evaluate(compiled, { u: { a: { b: 9, nullVal: null } } });
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      expect(res.output).toEqual({
        g1: 9,
        g2: null,
        h1: true,
        h2: false,
        cat: "Ada Lovelace",
        sNum: "42",
        sBool: "true",
        sNull: "null",
        sArr: "[1,2]",
        b0: false,
        b1: true,
        bStr: false,
        bNull: false,
        bObj: true,
        aWrap: ["one"],
        aList: [1, 2],
        aMiss: [],
        obj: { k1: 2 },
      });
    }
  });

  it("evaluates string and number functions including edge cases", () => {
    const compiled = compile({
      "=": {
        up: { $uppercase: "ada" },
        lo: { $lowercase: "ADA" },
        sub: { $substring: { value: "a😀b", start: 1, end: 2 } },
        rep1: { $replace: { value: "a-b-a", search: "a", replace: "x" } },
        repAll: { $replace: { value: "a-b-a", search: "a", replace: "x", all: true } },
        numStr: { $number: " -12.5 " },
        numBool: { $number: true },
        numPass: { $number: 0 },
        dtEpoch: { $date: 0 },
        sumEmpty: { $sum: [] },
        minN: { $min: [3, 1, 2] },
        maxS: { $max: ["a", "z", "m"] },
        mod: { $modulo: [10, 4] },
      },
    });
    const res = evaluate(compiled, {});
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      expect(res.output).toEqual({
        up: "ADA",
        lo: "ada",
        sub: "😀",
        rep1: "x-b-a",
        repAll: "x-b-x",
        numStr: -12.5,
        numBool: 1,
        numPass: 0,
        dtEpoch: "1970-01-01T00:00:00.000Z",
        sumEmpty: 0,
        minN: 1,
        maxS: "z",
        mod: 2,
      });
    }
    expectJqtError(
      () => evaluate(compile({ "=": { d: { $date: "2026-02-30" } } }), {}),
      "TYPE_ERROR",
    );
    expectJqtError(
      () => evaluate(compile({ "=": { d: { $date: "2026-02-30T10:00:00Z" } } }), {}),
      "TYPE_ERROR",
    );
    expectJqtError(
      () => evaluate(compile({ "=": { d: { $date: "2026-02-01T10:00:00+25:00" } } }), {}),
      "TYPE_ERROR",
    );
    expectJqtError(
      () => evaluate(compile({ "=": { d: { $date: "01/02/2026" } } }), {}),
      "TYPE_ERROR",
    );
    expectJqtError(() => evaluate(compile({ "=": { d: { $date: true } } }), {}), "TYPE_ERROR");
    expectJqtError(
      () => evaluate(compile({ "=": { n: { $number: "1e999" } } }), {}),
      "INVALID_NUMBER",
    );
    expectJqtError(() => evaluate(compile({ "=": { n: { $number: null } } }), {}), "TYPE_ERROR");
  });

  it("evaluates collection and object utilities ($groupBy, $keyBy, $countBy, $uniqBy, $sortBy, $orderBy, $flatten, $chunk, $find, $includes, $pick, $omit, $size)", () => {
    const compiled = compile({
      "=": {
        grp: { $groupBy: { input: "@rows", as: "r", key: "@r.g" } },
        kby: { $keyBy: { input: "@rows", as: "r", key: "@r.id" } },
        cby: { $countBy: { input: "@rows", as: "r", key: "@r.g" } },
        uby: { $uniqBy: { input: "@rows", as: "r", key: "@r.g" } },
        sby: { $sortBy: { input: "@rows", as: "r", key: "@r.n" } },
        oby: { $orderBy: { input: "@rows", as: "r", key: "@r.n", direction: "desc" } },
        flat: { $flatten: { input: [1, [2, [3]]], depth: 2 } },
        chk: { $chunk: { input: [1, 2, 3, 4, 5], size: 2 } },
        fnd: { $find: { input: "@rows", as: "r", where: { "@r.n": { "==": 2 } } } },
        fndMiss: { $find: { input: "@rows", as: "r", where: { "@r.n": { "==": 99 } } } },
        incA: { $includes: { input: [1, 2, 3], value: 2 } },
        incS: { $includes: { input: "hello world", value: "world" } },
        pck: { $pick: { input: { a: 1, b: 2, c: 3 }, keys: ["a", "c", "absent"] } },
        omt: { $omit: { input: { a: 1, b: 2, c: 3 }, keys: ["b"] } },
        szA: { $size: [1, 2, 3] },
        szO: { $size: { a: 1, b: 2 } },
        szS: { $size: "a😀" },
      },
    });
    const rows = [
      { id: "r1", g: "a", n: 2 },
      { id: "r2", g: "b", n: 1 },
      { id: "r3", g: "a", n: 3 },
    ];
    const res = evaluate(compiled, { rows });
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      const out = res.output as Record<string, unknown>;
      expect(out.cby).toEqual({ a: 2, b: 1 });
      expect(out.uby).toEqual([rows[0], rows[1]]);
      expect(out.sby).toEqual([rows[1], rows[0], rows[2]]);
      expect(out.oby).toEqual([rows[2], rows[0], rows[1]]);
      expect(out.flat).toEqual([1, 2, 3]);
      expect(out.chk).toEqual([[1, 2], [3, 4], [5]]);
      expect(out.fnd).toEqual(rows[0]);
      expect("fndMiss" in out).toBe(false);
      expect(out.incA).toBe(true);
      expect(out.incS).toBe(true);
      expect(out.pck).toEqual({ a: 1, c: 3 });
      expect(out.omt).toEqual({ a: 1, c: 3 });
      expect(out.szA).toBe(3);
      expect(out.szO).toBe(2);
      expect(out.szS).toBe(2);
      expect(out.kby).toEqual({ r1: rows[0], r2: rows[1], r3: rows[2] });
      expect(out.grp).toEqual({ a: [rows[0], rows[2]], b: [rows[1]] });
    }
  });

  it("covers lenient error fallbacks, non-matching $map/$filter/$reduce, and mixed sorts", () => {
    const lenient = compile(
      {
        "=": {
          m: { $map: { input: "nope", as: "x", value: "@x" } },
          f: { $filter: { input: "nope", as: "x", where: { "@x": { "==": 1 } } } },
          r: { $reduce: { input: "nope", as: "x", acc: "a", initial: 0, value: "@a" } },
          g: { $groupBy: { input: [1, 2], as: "x", key: "@x" } },
          s: {
            $sortBy: {
              input: [{ v: "b" }, { v: 1 }, { v: null }, { v: true }],
              as: "x",
              key: "@x.v",
            },
          },
          div: { $divide: [1, 0] },
          mod: { $modulo: [1, 0] },
          inc: { $includes: { input: 123, value: 1 } },
          wild: "@notArr[*]",
          ok: 1,
        },
      },
      { mode: "lenient" },
    );
    const res = evaluate(lenient, { notArr: 42 });
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      expect(res.output).toEqual({
        s: [{ v: 1 }, { v: "b" }, { v: null }, { v: true }],
        ok: 1,
      });
    }

    expectJqtError(() => evaluate(compile({ "=": { w: "@x[*]" } }), { x: 42 }), "TYPE_ERROR");
    expectJqtError(
      () =>
        evaluate(
          compile({
            "=": { s: { $orderBy: { input: [1], as: "x", key: "@x", direction: "sideways" } } },
          }),
          {},
        ),
      "SCHEMA_ERROR",
    );
    expectJqtError(
      () =>
        evaluate(compile({ "=": { s: { $sortBy: { input: [1, "a"], as: "x", key: "@x" } } } }), {}),
      "TYPE_ERROR",
    );
  });

  it("produces structured JSON error, traces, provenance, and enforces maxDepth", () => {
    const compiled = compile({
      "?": { a: { "==": 1 }, b: { $gt: 2 } },
      "=": { "...": true, b: 99, c: "new" },
    });
    const res = evaluate(compiled, { a: 1, b: 5 }, { trace: true });
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      expect(res.trace).toEqual([
        { path: "a", op: "==", passed: true },
        { path: "b", op: "$gt", passed: true },
      ]);
      expect(res.provenance).toEqual({
        a: "copy",
        b: "override",
        c: "explicit",
      });
      expect(res.telemetry.steps).toBeGreaterThan(0);
      expect(res.telemetry.outputBytes).toBeGreaterThan(0);
    }

    const err = expectJqtError(() => compile({}), "SCHEMA_ERROR", "validate");
    expect(err.toJSON()).toEqual({
      code: "SCHEMA_ERROR",
      phase: "validate",
      path: "$",
      message: 'JQT document must contain "?" or "="',
    });

    const deep = compile(
      { "?": { "!": { "!": { "!": { "!": { a: { "==": 1 } } } } } } },
      { budgets: { maxDepth: 2 } },
    );
    expectJqtError(() => evaluate(deep, { a: 1 }), "BUDGET_EXCEEDED", "eval");
  });

  it("streams documents via AsyncIterable and Web TransformStream", async () => {
    const compiled = compile({
      "?": { active: { "==": true } },
      "=": { "...": ["id"] },
    });
    async function* gen() {
      yield { id: 1, active: true };
      yield { id: 2, active: false };
      yield { id: 3, active: true };
    }
    const streamed: unknown[] = [];
    for await (const item of evaluateStream(compiled, gen())) {
      streamed.push(item);
    }
    expect(streamed).toEqual([{ id: 1 }, { id: 3 }]);

    const readable = new ReadableStream({
      start(controller) {
        controller.enqueue({ id: 10, active: true });
        controller.enqueue({ id: 11, active: false });
        controller.close();
      },
    });
    const out: unknown[] = [];
    const reader = readable.pipeThrough(createJqtTransformStream(compiled)).getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      out.push(value);
    }
    expect(out).toEqual([{ id: 10 }]);
    expect(evaluateMany(compiled, [{ id: 1, active: true }])).toEqual([{ id: 1 }]);
  });

  it("validates deepEqual edge cases and rejects non-finite input", () => {
    expect(deepEqual(-0, 0)).toBe(true);
    expect(deepEqual([1, 2], [1, 2])).toBe(true);
    expect(deepEqual([1, 2], [1])).toBe(false);
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqual({ a: 1 }, { b: 1 })).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expectJqtError(() => evaluate(compile({ "=": { a: 1 } }), { n: Number.NaN }), "INVALID_NUMBER");
  });

  it("covers strict/lenient boundary checks across stdlib, query operators, and dynamic paths", () => {
    const strictCases: Array<[unknown, unknown, string]> = [
      [{ "=": { x: { $add: [1] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $subtract: [1] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $multiply: [1] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $divide: [1] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $modulo: [1] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $concat: [] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $merge: [] } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $merge: ["not-obj"] } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $get: { input: {} } } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $has: { input: {} } } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $set: { input: {} } } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $set: { input: 5, path: "a", value: 1 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $pick: { input: 5, keys: ["a"] } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $omit: { input: 5, keys: ["a"] } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $chunk: { input: [1, 2], size: 0 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $min: [1, "a"] } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $min: [true] } } }, {}, "TYPE_ERROR"],
      [
        { "=": { x: { $replace: { value: "a", search: "a", replace: "b", all: "yes" } } } },
        {},
        "TYPE_ERROR",
      ],
      [{ "=": { x: { $substring: { value: "abc", start: -1 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $mask: { value: "abc", keepStart: -1, keepEnd: 0 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $includes: { input: "a" } } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $includes: { input: 5, value: 1 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $size: 123 } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $string: "@missing" } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $boolean: "@missing" } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $object: [[1, "v"]] } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $object: [["onlyOne"]] } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $add: [1e308, 1e308] } } }, {}, "INVALID_NUMBER"],
      [{ "=": { x: { $multiply: [1e308, 10] } } }, {}, "INVALID_NUMBER"],
      [{ "=": { x: { $sum: [1e308, 1e308] } } }, {}, "INVALID_NUMBER"],
      [{ "=": { x: { $mean: [1e308, 1e308] } } }, {}, "INVALID_NUMBER"],
      [{ "=": { x: { $round: { value: 1, precision: -1 } } } }, {}, "TYPE_ERROR"],
      [{ "=": { x: { $get: "not-obj" } } }, {}, "ARITY_ERROR"],
      [{ "=": { x: { $coalesce: [] } } }, {}, "ARITY_ERROR"],
      [
        { "?": { a: { $some: { as: "it", where: { "@it": { "==": 1 } } } } } },
        { a: 42 },
        "TYPE_ERROR",
      ],
      [{ "?": { a: { "~": "abc" } } }, { a: 42 }, "TYPE_ERROR"],
      [{ "?": { a: { $contains: 1 } } }, { a: "str" }, "TYPE_ERROR"],
      [{ "?": { a: { $contains: 1 } } }, { a: {} }, "TYPE_ERROR"],
      [{ "?": { a: { $contains: 1 } } }, { a: 42 }, "TYPE_ERROR"],
      [{ "?": { a: { $in: "@notArr" } } }, { a: 1, notArr: "x" }, "TYPE_ERROR"],
      [{ "?": { a: { $gt: "x" } } }, { a: 1 }, "TYPE_ERROR"],
      [{ "=": { "...": true } }, "not-an-obj", "TYPE_ERROR"],
    ];
    for (const [query, doc, code] of strictCases) {
      expectJqtError(() => evaluate(compile(query), doc), code);
    }

    // Exercise lenient predicate/expression fallbacks on the same patterns
    const lenientQ = compile(
      {
        "?": {
          a: { $some: { as: "it", where: { "@it": { "==": 1 } } } },
        },
      },
      { mode: "lenient" },
    );
    expect(evaluate(lenientQ, { a: 42 }).kind).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { $in: "@notArr" } } }, { mode: "lenient" }), {
        a: 1,
        notArr: "x",
      }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { $contains: 1 } } }, { mode: "lenient" }), { a: 42 }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { $contains: 1 } } }, { mode: "lenient" }), { a: {} }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { $contains: 1 } } }, { mode: "lenient" }), { a: "s" }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { "~": "x" } } }, { mode: "lenient" }), { a: 1 }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "?": { a: { "~": "@bad" } } }, { mode: "lenient" }), {
        a: "hi",
        bad: "[unclosed",
      }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(compile({ "=": { "...": true, ok: 1 } }, { mode: "lenient" }), "not-obj").kind,
    ).toBe("match");
    expect(
      evaluate(
        compile(
          {
            "=": {
              ok: 1,
              k: { $keyBy: { input: [1], as: "x", key: "@x" } },
              c: { $countBy: { input: [1], as: "x", key: "@x" } },
              u: { $uniqBy: { input: [{ id: 1 }, {}], as: "x", key: "@x.id" } },
              f: { $find: { input: "bad", as: "x", where: { "@x": { "==": 1 } } } },
              m: { $mask: { value: 123, keepStart: 1, keepEnd: 1 } },
              s: { $substring: { value: 123, start: 0 } },
              r: { $replace: { value: 123, search: "a", replace: "b" } },
              sz: { $size: 123 },
              p: { $pick: { input: 1, keys: ["a"] } },
              o: { $omit: { input: 1, keys: ["a"] } },
              mg: { $merge: [1] },
              ch: { $chunk: { input: [1], size: -1 } },
              fl: { $flatten: { input: "x" } },
              un: { $uniq: "x" },
              mn: { $mean: "x" },
              sm: { $sum: "x" },
              mx: { $max: "x" },
              ab: { $abs: "x" },
              rd: { $round: { value: "x" } },
              ad: { $add: ["x", 1] },
              sb: { $subtract: ["x", 1] },
              ml: { $multiply: ["x", 1] },
              ct: { $concat: [1] },
              up: { $uppercase: 1 },
              lo: { $lowercase: 1 },
              st: { $set: { input: 1, path: "a", value: 1 } },
              gt: { $get: { input: {}, path: 1 } },
              hs: { $has: { input: {}, path: 1 } },
              ob: { $object: "x" },
            },
          },
          { mode: "lenient" },
        ),
        {},
      ),
    ).toMatchObject({ kind: "match", output: { ok: 1, u: [{ id: 1 }] } });

    // Dynamic $in with @ref and object $contains / $exists / empty quantifier
    const q2 = compile({
      "?": {
        role: { $in: "@allowed" },
        emptyArr: { $every: { as: "x", where: { "@x": { "==": 1 } } } },
        emptyNone: { $none: { as: "x", where: { "@x": { "==": 1 } } } },
        emptySome: { $some: { as: "x", where: { "@x": { "==": 1 } } } },
      },
    });
    expect(
      evaluate(q2, {
        role: "dev",
        allowed: ["dev", "ops"],
        emptyArr: [],
        emptyNone: [],
        emptySome: [],
      }).kind,
    ).toBe("noMatch");
    expect(
      evaluate(
        compile({
          "?": {
            role: { $in: "@allowed" },
            a: { $every: { as: "x", where: { "@x": { "==": 1 } } } },
            b: { $none: { as: "x", where: { "@x": { "==": 1 } } } },
          },
        }),
        { role: "dev", allowed: ["dev"], a: [], b: [] },
      ).kind,
    ).toBe("match");
    // $set with missing value leaves copy unchanged
    expect(
      evaluate(
        compile({ "=": { out: { $set: { input: { a: 1 }, path: "b", value: "@missing" } } } }),
        {},
      ),
    ).toMatchObject({ kind: "match", output: { out: { a: 1 } } });
    // $date with fractional seconds & valid offset
    expect(
      evaluate(compile({ "=": { d: { $date: "2026-03-04T05:06:07.12Z" } } }), {}),
    ).toMatchObject({ kind: "match", output: { d: "2026-03-04T05:06:07.120Z" } });
    // Code point comparison with supplementary planes (emoji)
    expect(evaluate(compile({ "?": { s: { $gt: "a" } } }), { s: "😀" }).kind).toBe("match");
    // Dynamic regex matching via @ref pattern
    expect(
      evaluate(compile({ "?": { email: { "~": "@pat" } } }), { email: "a@b.com", pat: "b\\.com$" })
        .kind,
    ).toBe("match");
    // $object dynamic non-literal pair evaluation
    expect(
      evaluate(compile({ "=": { o: { $object: "@pairs" } } }), { pairs: [["k", 1]] }),
    ).toMatchObject({ kind: "match", output: { o: { k: 1 } } });
  });
});

describe("shorthand operators and optional loop arguments (ADR-0014)", () => {
  const run = (doc: unknown, input: unknown, mode?: "lenient") =>
    evaluate(compile(doc, mode ? { mode } : {}), input);

  it("raises INVALID_NUMBER when + overflows, MISSING in lenient mode", () => {
    const big = { a: Number.MAX_VALUE };
    expectJqtError(() => run({ "=": { "+": ["@a", "@a"] } }, big), "INVALID_NUMBER", "eval");
    expect(run({ "=": { x: { "+": ["@a", "@a"] }, y: 1 } }, big, "lenient")).toMatchObject({
      output: { y: 1 },
    });
    expect(run({ "=": { "+": [-0, 0] } }, {})).toMatchObject({ output: 0 });
  });

  it("rejects + over objects and booleans", () => {
    expectJqtError(() => run({ "=": { "+": [{ a: 1 }, { b: 2 }] } }, {}), "TYPE_ERROR", "eval");
    expectJqtError(() => run({ "=": { "+": [true, false] } }, {}), "TYPE_ERROR", "eval");
  });

  it("keeps $reduce acc rules when as is omitted or reused", () => {
    expect(
      run({ "=": { $reduce: { acc: "n", initial: 0, value: { "+": ["@n", 1] } } } }, [1, 2, 3]),
    ).toMatchObject({ output: 3 });
    expectJqtError(
      () =>
        compile({
          "=": { $reduce: { input: "@xs", as: "n", acc: "n", initial: 0, value: "@n" } },
        }),
      "SHADOWED_BINDING",
      "validate",
    );
  });

  it("does not leak loop bindings when as is omitted", () => {
    expectJqtError(
      () =>
        compile({
          "=": {
            $map: { input: "@xs", as: "x", value: { $map: { input: "@ys", as: "x", value: 1 } } },
          },
        }),
      "SHADOWED_BINDING",
      "validate",
    );
    expect(
      run(
        {
          "=": { $map: { input: "@xs", value: { $map: { input: "@ys", as: "x", value: "@x" } } } },
        },
        { xs: [{ ys: [1] }, { ys: [2, 3] }] },
      ),
    ).toMatchObject({ output: [[1], [2, 3]] });
  });
});

describe("recursive descent (ADR-0015)", () => {
  it("counts every visited value against maxSteps", () => {
    const deep = { items: Array.from({ length: 500 }, (_, i) => ({ id: i, tags: ["a", "b"] })) };
    const ids = evaluate(compile({ "=": "@..id" }), deep);
    expect(ids).toMatchObject({ kind: "match" });
    expect((ids as { output: unknown[] }).output).toHaveLength(500);
    expectJqtError(
      () => evaluate(compile({ "=": "@..id" }, { budgets: { maxSteps: 200 } }), deep),
      "BUDGET_EXCEEDED",
      "eval",
    );
  });

  it("walks deep input without recursion", () => {
    let nested: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 3_000; i++) nested = { n: nested };
    const result = evaluate(compile({ "=": "@..v" }, { budgets: { maxSteps: 1_000_000 } }), nested);
    expect(result).toMatchObject({ output: [1] });
  });
});

describe("top-level MISSING result (ADR-0017)", () => {
  const q = compile({ "?": { age: { ">": 18 } }, "=": "@email", ":": "@nick" });

  it("returns null for a missing branch and noMatch only for a failed query", () => {
    expect(evaluate(q, { age: 30 })).toMatchObject({ kind: "match", output: null });
    expect(evaluate(q, { age: 10 })).toMatchObject({ kind: "match", output: null });
    const noElse = compile({ "?": { age: { ">": 18 } }, "=": "@email" });
    expect(evaluate(noElse, { age: 10 }).kind).toBe("noMatch");
  });

  it("keeps null in batch and stream output", async () => {
    const docs = [{ age: 30, email: "a@x" }, { age: 30 }];
    expect(evaluateMany(q, docs)).toEqual(["a@x", null]);
    const out: unknown[] = [];
    for await (const v of evaluateStream(q, docs)) out.push(v);
    expect(out).toEqual(["a@x", null]);
  });
});
