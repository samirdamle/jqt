import { describe, expect, it } from "vitest";
import { compile, evaluate, JqtError, STATS_FUNCTION_NAMES } from "../src/index.js";

function expectErr(fn: () => unknown, code: string) {
  try {
    fn();
    expect.unreachable(`Expected ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(JqtError);
    expect((err as JqtError).code).toBe(code);
  }
}

describe("$stats.* domain pack edge cases", () => {
  it("exports exactly 12 stats functions", () => {
    expect(STATS_FUNCTION_NAMES.size).toBe(12);
  });

  it("handles Welford numerical stability on large-offset data", () => {
    const compiled = compile(
      {
        ">": {
          var: { "$stats.variance": { input: [1e9 + 1, 1e9 + 2, 1e9 + 3] } },
          sd: { "$stats.stdDev": { input: [1e9 + 1, 1e9 + 2, 1e9 + 3] } },
        },
      },
      { packs: ["stats"] },
    );
    const res = evaluate(compiled, {});
    expect(res.kind).toBe("match");
    if (res.kind === "match") {
      const out = res.output as { var: number; sd: number };
      expect(out.var).toBeCloseTo(1, 10);
      expect(out.sd).toBeCloseTo(1, 10);
    }
    // Regression caught by fast-check: subnormal underflow in sqrt(m2X * m2Y)
    const tiny = compile(
      { ">": { r: { "$stats.correlation": { x: [1.77e-81, 0], y: [1.77e-81, 0] } } } },
      { packs: ["stats"] },
    );
    const tinyRes = evaluate(tiny, {});
    expect(tinyRes.kind).toBe("match");
    if (tinyRes.kind === "match") {
      expect((tinyRes.output as { r: number }).r).toBeCloseTo(1, 12);
    }
  });

  it("handles single-element describe, population covariance, empty modes, and lenient mode", () => {
    const c1 = compile(
      {
        ">": {
          d1: { "$stats.describe": [42] },
          covPop: { "$stats.covariance": { x: [1, 2], y: [3, 5], sample: false } },
          emptyMode: { "$stats.mode": [] },
          emptyRange: { "$stats.range": [] },
          emptyIqr: { "$stats.iqr": [] },
        },
      },
      { packs: ["stats"] },
    );
    const r1 = evaluate(c1, {});
    expect(r1.kind).toBe("match");
    if (r1.kind === "match") {
      const out = r1.output as Record<string, unknown>;
      expect(out.d1).toEqual({
        count: 1,
        min: 42,
        q1: 42,
        median: 42,
        mean: 42,
        q3: 42,
        max: 42,
        iqr: 0,
        range: 0,
      });
      expect(out.covPop).toBe(0.5);
      expect("emptyMode" in out).toBe(false);
    }

    // Strict errors
    const strictErrors: Array<[unknown, string]> = [
      [{ ">": { x: { "$stats.quantile": { input: [1, 2], q: 1.5 } } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.correlation": { x: [1, 2], y: [1] } } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.mode": [1, "a"] } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.mode": [true] } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.mode": "bad" } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.median": "bad" } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.median": ["bad"] } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.variance": { input: [1, 2], sample: "yes" } } } }, "TYPE_ERROR"],
      [{ ">": { x: { "$stats.variance": {} } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.percentile": { input: [1] } } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.quantile": { input: [1] } } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.covariance": { x: [1] } } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.correlation": { x: [1] } } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.zScore": {} } } }, "ARITY_ERROR"],
      [{ ">": { x: { "$stats.variance": "not-obj" } } }, "ARITY_ERROR"],
    ];
    for (const [q, code] of strictErrors) {
      expectErr(() => evaluate(compile(q, { packs: ["stats"] }), {}), code);
    }

    // Lenient fallbacks return MISSING instead of throwing
    const len = compile(
      {
        ">": {
          ok: 1,
          a: { "$stats.median": "bad" },
          b: { "$stats.mode": [1, "x"] },
          c: { "$stats.percentile": { input: [1, 2], p: -1 } },
          d: { "$stats.quantile": { input: [1, 2], q: 2 } },
          e: { "$stats.variance": { input: [1, 2], sample: 1 } },
          f: { "$stats.covariance": { x: [1, 2], y: [1] } },
          g: { "$stats.correlation": { x: [1, 2], y: [1] } },
          h: { "$stats.zScore": { input: [1, 2], sample: "no" } },
        },
      },
      { mode: "lenient", packs: ["stats"] },
    );
    expect(evaluate(len, {})).toMatchObject({ kind: "match", output: { ok: 1 } });
  });
});
