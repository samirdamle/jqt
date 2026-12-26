import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compile, deepEqual, evaluate, JqtError, type JsonValue } from "../src/index.js";

const SEED = 20261219;

const finiteNumber = fc.double({
  noNaN: true,
  noDefaultInfinity: true,
  min: -1e6,
  max: 1e6,
});

const safeKey = fc
  .string({ minLength: 1, maxLength: 8 })
  .filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
  .filter((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype");

const safeJsonValue: fc.Arbitrary<JsonValue> = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 2 },
    fc.constant(null),
    fc.boolean(),
    finiteNumber,
    fc.string({ maxLength: 16 }),
    fc.array(tie("value") as fc.Arbitrary<JsonValue>, { maxLength: 4 }),
    fc.dictionary(safeKey, tie("value") as fc.Arbitrary<JsonValue>, { maxKeys: 4 }),
  ),
})).value;

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe("JQT property-based fuzz & invariant tests", () => {
  it("never throws unhandled errors on arbitrary JSON query inputs", () => {
    fc.assert(
      fc.property(safeJsonValue, safeJsonValue, (maybeQuery, doc) => {
        try {
          const compiled = compile(maybeQuery, {
            mode: "strict",
            packs: ["stats"],
            budgets: { maxSteps: 5_000, maxDepth: 24, maxOutputBytes: 100_000 },
          });
          const res = evaluate(compiled, doc);
          expect(res.kind === "match" || res.kind === "noMatch").toBe(true);
        } catch (err) {
          expect(err).toBeInstanceOf(JqtError);
        }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("never mutates deeply frozen input objects", () => {
    const query = compile(
      {
        "=": {
          "...": true,
          updated: { $set: { input: "@meta", path: "tag", value: "new" } },
          merged: { $merge: ["@meta", { extra: true }] },
          sorted: { $sortBy: { input: "@nums", as: "n", key: "@n" } },
        },
      },
      { mode: "strict" },
    );
    fc.assert(
      fc.property(
        fc.dictionary(safeKey, safeJsonValue, { maxKeys: 4 }),
        fc.array(finiteNumber, { maxLength: 10 }),
        (meta, nums) => {
          const doc = deepFreeze({ meta, nums });
          const snapshot = JSON.stringify(doc);
          const res = evaluate(query, doc);
          expect(res.kind).toBe("match");
          expect(JSON.stringify(doc)).toBe(snapshot);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("blocks prototype-pollution keys in both strict and lenient modes", () => {
    const forbiddenArb = fc.constantFrom("__proto__", "constructor", "prototype");
    const modeArb = fc.constantFrom("strict" as const, "lenient" as const);
    fc.assert(
      fc.property(forbiddenArb, modeArb, (key, mode) => {
        const queries = [
          { "=": { bad: `@["${key}"]` } },
          { "=": { [key]: "x" } },
          { "?": { [`a["${key}"]`]: { "==": 1 } } },
        ];
        for (const q of queries) {
          try {
            compile(q, { mode });
            expect.unreachable(`Should reject forbidden key ${key}`);
          } catch (err) {
            expect(err).toBeInstanceOf(JqtError);
            expect((err as JqtError).code).toBe("FORBIDDEN_KEY");
          }
        }
      }),
      { seed: SEED, numRuns: 30 },
    );
  });

  it("satisfies deepEqual reflexivity and symmetry", () => {
    fc.assert(
      fc.property(safeJsonValue, safeJsonValue, (a, b) => {
        expect(deepEqual(a, a)).toBe(true);
        expect(deepEqual(a, b)).toBe(deepEqual(b, a));
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("satisfies $stats mathematical invariants on random finite arrays", () => {
    const q = compile(
      {
        "=": {
          min: { $min: "@xs" },
          max: { $max: "@xs" },
          med: { "$stats.median": "@xs" },
          q0: { "$stats.quantile": { input: "@xs", q: 0 } },
          q1: { "$stats.quantile": { input: "@xs", q: 1 } },
          rng: { "$stats.range": "@xs" },
          iqr: { "$stats.iqr": "@xs" },
          var: { "$stats.variance": { input: "@xs" } },
          sd: { "$stats.stdDev": { input: "@xs" } },
          corrSelf: { "$stats.correlation": { x: "@xs", y: "@xs" } },
        },
      },
      { packs: ["stats"] },
    );

    fc.assert(
      fc.property(fc.array(finiteNumber, { minLength: 1, maxLength: 30 }), (xs) => {
        const res = evaluate(q, { xs });
        expect(res.kind).toBe("match");
        if (res.kind !== "match") return;
        const o = res.output as Record<string, number>;
        expect(o.q0).toBe(o.min);
        expect(o.q1).toBe(o.max);
        expect(o.med).toBeGreaterThanOrEqual(o.min as number);
        expect(o.med).toBeLessThanOrEqual(o.max as number);
        expect(o.rng).toBeGreaterThanOrEqual(0);
        expect(o.iqr).toBeGreaterThanOrEqual(0);
        if (o.var !== undefined && o.sd !== undefined) {
          expect(o.var).toBeGreaterThanOrEqual(0);
          expect(o.sd).toBeGreaterThanOrEqual(0);
          expect(Math.abs(o.sd * o.sd - o.var)).toBeLessThanOrEqual(
            Math.max(1e-9, Math.abs(o.var) * 1e-12),
          );
        }
        if (o.corrSelf !== undefined) {
          expect(o.corrSelf).toBeCloseTo(1, 9);
        }
      }),
      { seed: SEED, numRuns: 150 },
    );
  });

  it("satisfies collection invariants ($sortBy length/order, $uniq dedupe, $compact preserves falsy)", () => {
    const q = compile({
      "=": {
        sorted: { $sortBy: { input: "@xs", as: "x", key: "@x" } },
        uniq: { $uniq: "@xs" },
        compact: { $compact: "@mixed" },
      },
    });
    fc.assert(
      fc.property(
        fc.array(finiteNumber, { maxLength: 20 }),
        fc.array(fc.constantFrom(null, false, 0, "", "ok"), { maxLength: 15 }),
        (xs, mixed) => {
          const res = evaluate(q, { xs, mixed });
          expect(res.kind).toBe("match");
          if (res.kind !== "match") return;
          const out = res.output as { sorted: number[]; uniq: number[]; compact: unknown[] };
          expect(out.sorted.length).toBe(xs.length);
          for (let i = 1; i < out.sorted.length; i++) {
            expect(out.sorted[i] as number).toBeGreaterThanOrEqual(out.sorted[i - 1] as number);
          }
          expect(out.uniq.length).toBeLessThanOrEqual(xs.length);
          expect(new Set(out.uniq).size).toBe(out.uniq.length);
          expect(out.compact.every((v) => v !== null)).toBe(true);
          expect(out.compact.length).toBe(mixed.filter((v) => v !== null).length);
        },
      ),
      { seed: SEED, numRuns: 120 },
    );
  });
});
