import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFINED_BUILTINS } from "../src/builtins/index.js";
import {
  BUILTIN_FUNCTION_NAMES,
  CORE_FUNCTION_NAMES,
  compile,
  evaluate,
  inferOutput,
  JqtError,
  type JqtShape,
  type JsonValue,
} from "../src/index.js";

const MANIFEST = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../../docs/spec/stdlib-v1.json"),
    "utf8",
  ),
) as {
  functions: {
    name: string;
    category: string;
    group: string;
    paramForm: string;
    requiredArgs?: string[];
    optionalArgs?: string[];
  }[];
};

function run(transform: JsonValue, doc: JsonValue = {}, mode?: "lenient"): JsonValue | "noMatch" {
  const result = evaluate(compile({ "=": transform }, mode ? { mode } : {}), doc);
  return result.kind === "match" ? result.output : "noMatch";
}

function errorOf(fn: () => unknown): JqtError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(JqtError);
    return err as JqtError;
  }
  return expect.unreachable("expected a JqtError");
}

describe("stdlib-v1.json and the engine agree", () => {
  it("lists exactly the engine's built-in functions, in the right category", () => {
    const names = MANIFEST.functions.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(names)).toEqual(BUILTIN_FUNCTION_NAMES);
    for (const f of MANIFEST.functions) {
      expect(f.category).toBe(CORE_FUNCTION_NAMES.has(f.name) ? "Core" : "Standard");
    }
  });

  it("matches each defined built-in's group and arguments", () => {
    for (const def of DEFINED_BUILTINS.values()) {
      const entry = MANIFEST.functions.find((f) => f.name === def.name);
      expect(entry?.group, def.name).toBe(def.group);
      if (def.params.form === "object") {
        expect(entry?.paramForm, def.name).toBe("object");
        expect(entry?.requiredArgs, def.name).toEqual(def.params.required);
        expect(entry?.optionalArgs ?? [], def.name).toEqual(def.params.optional);
      } else {
        expect(entry?.paramForm, def.name).not.toBe("object");
      }
    }
  });
});

describe("argument checks", () => {
  it("rejects unknown and missing keys of a literal argument at compile time", () => {
    const unknown = errorOf(() => compile({ "=": { $split: { value: "a", by: "," } } }));
    expect(unknown).toMatchObject({
      code: "SCHEMA_ERROR",
      phase: "validate",
      path: "$.=.$split.by",
    });
    const missing = errorOf(() =>
      compile({ "=": { $dateAdd: { value: "2026-01-01", amount: 1 } } }),
    );
    expect(missing).toMatchObject({
      code: "ARITY_ERROR",
      phase: "validate",
      path: "$.=.$dateAdd.unit",
    });
  });

  it("checks keys at run time when the argument comes from the document", () => {
    const q = compile({ "=": { $padStart: "@args" } });
    expect(evaluate(q, { args: { value: "7", length: 3, fill: "0" } })).toMatchObject({
      output: "007",
    });
    expect(errorOf(() => evaluate(q, { args: { value: "7" } }))).toMatchObject({
      code: "ARITY_ERROR",
      phase: "eval",
    });
    expect(errorOf(() => evaluate(q, { args: "7" }))).toMatchObject({ code: "ARITY_ERROR" });
  });

  it("rejects bad literal formats, offsets and units at compile time", () => {
    const cases: [JsonValue, string][] = [
      [{ $formatDate: { value: "@d", format: "yyyy-MM-dd" } }, "$.=.$formatDate.format"],
      [{ $formatDate: { value: "@d", format: "[open" } }, "$.=.$formatDate.format"],
      [{ $formatDate: { value: "@d", format: "YYYY", offset: "+5:30" } }, "$.=.$formatDate.offset"],
      [{ $parseDate: { value: "@d", format: "DD MM MMM" } }, "$.=.$parseDate.format"],
      [{ $parseDate: { value: "@d", format: "YY" } }, "$.=.$parseDate.format"],
      [{ $parseDate: { value: "@d", format: "HH A" } }, "$.=.$parseDate.format"],
      [{ $dateDiff: { start: "@a", end: "@b", unit: "days" } }, "$.=.$dateDiff.unit"],
    ];
    for (const [transform, path] of cases) {
      expect(errorOf(() => compile({ "=": transform }))).toMatchObject({
        code: "TYPE_ERROR",
        phase: "validate",
        path,
      });
    }
  });

  it("returns MISSING for invalid input in lenient mode", () => {
    const lenient: JsonValue[] = [
      { $trim: 1 },
      { $split: { value: "a", separator: 1 } },
      { $join: { input: ["a", 1] } },
      { $padEnd: { value: "a", length: 3, fill: "" } },
      { $startsWith: { value: 1, search: "a" } },
      { $floor: "1" },
      { $formatNumber: { value: 1, decimals: 21 } },
      { $formatDate: { value: "27/12/2026", format: "YYYY" } },
      { $formatDate: { value: 0, format: "@fmt" } },
      { $formatDate: { value: 0, format: "YYYY", offset: "@off" } },
      { $parseDate: { value: "31/02/2026", format: "DD/MM/YYYY" } },
      { $dateAdd: { value: "9999-12-31", amount: 1, unit: "day" } },
      { $dateAdd: { value: 0, amount: 1.5, unit: "day" } },
      { $dateDiff: { start: 0, end: 1, unit: "@unit" } },
      { $keys: [1] },
      { $slice: { input: [1], start: 0.5 } },
      { $last: "abc" },
    ];
    const doc = { fmt: "qq", off: "Mars", unit: "fortnight" };
    for (const transform of lenient) {
      expect(run({ v: transform }, doc, "lenient"), JSON.stringify(transform)).toEqual({});
      expect(() => run(transform, doc), JSON.stringify(transform)).toThrow(JqtError);
    }
  });
});

describe("budgets", () => {
  it("charges output size before building padded strings and arrays", () => {
    for (const transform of [
      { $padStart: { value: "", length: 1e9 } },
      { $split: { value: "@big", separator: "" } },
    ]) {
      expect(errorOf(() => run(transform, { big: "x".repeat(200_000) }))).toMatchObject({
        code: "BUDGET_EXCEEDED",
      });
    }
  });
});

describe("$replace with regex", () => {
  it("replaces capture groups, first or all matches", () => {
    const doc = { phone: "+1 (555) 123-4567" };
    expect(
      run(
        { $replace: { value: "@phone", search: "\\D", replace: "", regex: true, all: true } },
        doc,
      ),
    ).toBe("15551234567");
    expect(
      run({ $replace: { value: "@phone", search: "(\\d+)", replace: "<$1>", regex: true } }, doc),
    ).toBe("+<1> (555) 123-4567");
    expect(
      run({ $replace: { value: "a.b", search: ".", replace: "$$", regex: true, all: true } }),
    ).toBe("$$$");
    expect(run({ $replace: { value: "a.b", search: ".", replace: "-", all: true } })).toBe("a-b");
  });

  it("reports invalid patterns and non-boolean flags", () => {
    expect(
      errorOf(() => run({ $replace: { value: "a", search: "(", replace: "", regex: true } })),
    ).toMatchObject({
      code: "INVALID_REGEX",
      phase: "validate",
      path: "$.=.$replace.search",
    });
    const dynamic = { $replace: { value: "a", search: "@p", replace: "", regex: true } };
    expect(errorOf(() => run(dynamic, { p: "(" }))).toMatchObject({
      code: "INVALID_REGEX",
      phase: "eval",
    });
    expect(run({ r: dynamic }, { p: "(" }, "lenient")).toEqual({});
    // A cached pattern behaves the same on the next document.
    expect(run(dynamic, { p: "a" })).toBe("");
    expect(run(dynamic, { p: "a" })).toBe("");
    expect(
      errorOf(() => run({ $replace: { value: "a", search: "a", replace: "", regex: "yes" } })),
    ).toMatchObject({
      code: "TYPE_ERROR",
    });
  });
});

describe("contracts and inference", () => {
  const input: JqtShape = {
    name: "string",
    price: "number",
    tags: ["string"],
    meta: { "*": "number" },
    when: "string",
  };

  it("rejects arguments proven to have the wrong type", () => {
    const bad: JsonValue[] = [
      { $trim: "@price" },
      { $floor: "@name" },
      { $keys: "@tags" },
      { $reverse: "@meta" },
      { $split: { value: "@price", separator: "," } },
      { $formatDate: { value: "@tags", format: "YYYY" } },
      { $slice: { input: "@name", start: 0 } },
    ];
    for (const transform of bad) {
      expect(errorOf(() => compile({ "=": transform }, { in: input }))).toMatchObject({
        code: "CONTRACT_ERROR",
        phase: "validate",
      });
    }
    expect(() =>
      compile({ "=": { $formatDate: { value: "@price", format: "YYYY" } } }, { in: input }),
    ).not.toThrow();
  });

  it("infers output shapes from the definitions", () => {
    const q = compile({
      "=": {
        words: { $split: { value: "@name", separator: " " } },
        label: { $formatNumber: { value: "@price", decimals: 2 } },
        keys: { $keys: "@meta" },
        newest: { $reverse: "@tags" },
        top: { $slice: { input: "@tags", start: 0, end: 3 } },
        last: { $last: "@tags" },
        age: { $dateDiff: { start: "@when", end: "2026-12-27", unit: "year" } },
      },
    });
    expect(inferOutput(q, input)).toEqual({
      words: ["string"],
      label: "string",
      keys: ["string"],
      newest: ["string"],
      top: ["string"],
      "last?": "string",
      age: "number",
    });
    const lenient = compile({ "=": { t: { $trim: "@name" } } }, { mode: "lenient" });
    expect(inferOutput(lenient, input)).toEqual({ "t?": "string" });
  });
});

describe("dates", () => {
  const instant = fc.integer({
    // 0000-01-01 and 9999-12-31, 15 hours inside, so every offset stays within 0000–9999
    min: -62_167_219_200_000 + 54_000_000,
    max: 253_402_300_799_999 - 54_000_000,
  });
  const offset = fc
    .tuple(fc.constantFrom("+", "-"), fc.integer({ min: 0, max: 14 }), fc.constantFrom(0, 30, 45))
    .map(([s, h, m]) => `${s}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);

  it("parses what it formats, for any instant and offset", () => {
    const format = "YYYY-MM-DD hh:mm:ss.SSS A Z";
    fc.assert(
      fc.property(instant, offset, (ms, off) => {
        const text = run({ $formatDate: { value: ms, format, offset: off } });
        const back = run({ $parseDate: { value: text, format } });
        expect(back).toBe(new Date(ms).toISOString());
      }),
    );
  });

  it("never lets $dateAdd of a $dateDiff pass the end", () => {
    fc.assert(
      fc.property(
        instant,
        instant,
        fc.constantFrom("month", "year", "day", "hour"),
        (a, b, unit) => {
          const start = new Date(a).toISOString();
          const end = new Date(b).toISOString();
          const diff = run({ $dateDiff: { start, end, unit } }) as number;
          const back = run({ $dateAdd: { value: start, amount: diff, unit } }, {}, "lenient");
          if (typeof back !== "string") return; // clamping can leave 0000–9999 only at the edges
          if (b >= a) expect(back <= end).toBe(true);
          else expect(back >= end).toBe(true);
        },
      ),
    );
  });

  it("formats and parses every token", () => {
    const at = "2026-03-04T05:06:07.008Z";
    expect(
      run({
        $formatDate: {
          value: at,
          format: "YYYY YY MMMM MMM MM M dddd ddd DD D HH H hh h mm m ss s SSS A a Z ZZ X x",
        },
      }),
    ).toBe(
      "2026 26 March Mar 03 3 Wednesday Wed 04 4 05 5 05 5 06 6 07 7 008 AM am +00:00 +0000 1772600767 1772600767008",
    );
    const parses: [string, string, string][] = [
      ["4 March 2026 5:6:7", "D MMMM YYYY H:m:s", "2026-03-04T05:06:07.000Z"],
      ["3/4/2026 12:00 am", "M/D/YYYY hh:mm a", "2026-03-04T00:00:00.000Z"],
      ["2026-03-04 05:06:07.008 -0130", "YYYY-MM-DD HH:mm:ss.SSS ZZ", "2026-03-04T06:36:07.008Z"],
      ["2026-03-04 Z", "YYYY-MM-DD ZZ", "2026-03-04T00:00:00.000Z"],
    ];
    for (const [value, format, expected] of parses) {
      expect(run({ $parseDate: { value, format } }), format).toBe(expected);
    }
    for (const [value, format] of [
      ["13:00 PM", "hh:mm A"],
      ["2026 +2400", "YYYY ZZ"],
    ]) {
      expect(
        errorOf(() => run({ $parseDate: { value, format } })),
        value,
      ).toMatchObject({
        code: "TYPE_ERROR",
      });
    }
  });

  it("handles years 0000–0099 without moving them to the 1900s", () => {
    expect(run({ $date: "0001-02-03" })).toBe("0001-02-03T00:00:00.000Z");
    expect(run({ $formatDate: { value: "0099-12-31T23:00:00-02:00", format: "YYYY-MM-DD" } })).toBe(
      "0100-01-01",
    );
    expect(run({ $parseDate: { value: "0050", format: "YYYY" } })).toBe("0050-01-01T00:00:00.000Z");
  });

  it("rejects a local date outside years 0000–9999", () => {
    expect(
      errorOf(() =>
        run({ $formatDate: { value: "0000-01-01", format: "YYYY", offset: "-01:00" } }),
      ),
    ).toMatchObject({ code: "TYPE_ERROR", phase: "eval" });
  });

  it("rejects $date input outside years 0000–9999", () => {
    expect(errorOf(() => run({ $date: 253_402_300_800_000 }))).toMatchObject({
      code: "TYPE_ERROR",
    });
    expect(errorOf(() => run({ $date: 1e300 }))).toMatchObject({ code: "TYPE_ERROR" });
  });
});

describe("$formatNumber", () => {
  it("shows the same value as $round, in plain notation", () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 6 }),
        (value, decimals) => {
          const text = run({ $formatNumber: { value, decimals } }) as string;
          expect(text).not.toMatch(/e/);
          expect(text).toMatch(
            decimals === 0 ? /^-?\d+$/ : new RegExp(`^-?\\d+\\.\\d{${decimals}}$`),
          );
          if (Math.abs(value) < 1e15) {
            const rounded = run({ $round: { value, precision: decimals } }) as number;
            expect(Number(text)).toBe(rounded === 0 ? 0 : rounded);
          }
        },
      ),
    );
  });

  it("round-trips shortest digits without decimals", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (value) => {
        const text = run({ $formatNumber: { value } }) as string;
        expect(Number(text)).toBe(value === 0 ? 0 : value);
      }),
    );
  });
});
