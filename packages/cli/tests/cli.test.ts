import { describe, expect, it } from "vitest";
import { type CliIo, runCli } from "../src/cli.js";

function makeIo(
  files: Record<string, string> = {},
  stdinText = "",
): {
  io: CliIo;
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      readFile: (p) => {
        const val = files[p];
        if (val === undefined) throw new Error(`File not found: ${p}`);
        return val;
      },
      readStdin: async () => stdinText,
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    },
  };
}

describe("@jqt/cli", () => {
  it("prints help and version", async () => {
    const h = makeIo();
    expect(await runCli(["--help"], h.io)).toBe(0);
    expect(h.out[0]).toContain("JQT — JSON Query Transformer");

    const v = makeIo();
    expect(await runCli(["-v"], v.io)).toBe(0);
    expect(v.out).toEqual(["0.1.0"]);
  });

  it("evaluates inline query from stdin (match and noMatch)", async () => {
    const ok = makeIo({}, JSON.stringify({ name: "Ada", dept: "DEV" }));
    expect(await runCli(["-q", '{"?":{"dept":{"==":"DEV"}},"=":{"...":["name"]}}'], ok.io)).toBe(0);
    expect(JSON.parse(ok.out[0] as string)).toEqual({ name: "Ada" });

    const miss = makeIo({}, JSON.stringify({ name: "Sam", dept: "OPS" }));
    expect(await runCli(["-q", '{"?":{"dept":{"==":"DEV"}},"=":{"...":["name"]}}'], miss.io)).toBe(
      1,
    );
    expect(miss.out).toEqual([]);

    // A missing top-level result is null, a match (ADR-0017).
    const nul = makeIo({}, JSON.stringify({ name: "Ada" }));
    expect(await runCli(["-q", '{"=":"@email"}'], nul.io)).toBe(0);
    expect(nul.out).toEqual(["null"]);
  });

  it("supports --query-file, --input, --pretty, --batch, --ndjson, --validate-only", async () => {
    const q = '{"?":{"n":{"$gt":1}},"=":{"...":["id"]}}';
    const val = makeIo({ "q.json": q });
    expect(await runCli(["-f", "q.json", "--validate-only", "--pretty"], val.io)).toBe(0);
    expect(JSON.parse(val.out[0] as string)).toEqual({ valid: true, version: "1.0" });

    const batch = makeIo({
      "q.json": q,
      "in.json": JSON.stringify([
        { id: "a", n: 1 },
        { id: "b", n: 2 },
      ]),
    });
    expect(await runCli(["-f", "q.json", "-i", "in.json", "--batch"], batch.io)).toBe(0);
    expect(JSON.parse(batch.out[0] as string)).toEqual([{ id: "b" }]);

    const ndjson = makeIo(
      {},
      ['{"id":"x","n":0}', "", '{"id":"y","n":5}', '{"id":"z","n":9}'].join("\n"),
    );
    expect(await runCli(["-q", q, "--ndjson"], ndjson.io)).toBe(0);
    expect(ndjson.out.map((l) => JSON.parse(l))).toEqual([{ id: "y" }, { id: "z" }]);
  });

  it("supports --packs stats and rejects unknown packs", async () => {
    const ok = makeIo({}, JSON.stringify({ vals: [1, 2, 3, 4, 5] }));
    expect(
      await runCli(["--packs", "stats", "-q", '{"=":{"med":{"$stats.median":"@vals"}}}'], ok.io),
    ).toBe(0);
    expect(JSON.parse(ok.out[0] as string)).toEqual({ med: 3 });

    const bad = makeIo({}, "{}");
    expect(await runCli(["--packs", "unknown", "-q", '{"=":{}}'], bad.io)).toBe(2);
    expect((JSON.parse(bad.err[0] as string) as { code: string }).code).toBe("PARSE_ERROR");
  });

  it("supports lenient mode and reports structured JSON errors with exit code 2", async () => {
    const len = makeIo({}, JSON.stringify({ age: "bad" }));
    expect(await runCli(["-q", '{"?":{"age":{"$gte":18}}}', "-m", "lenient"], len.io)).toBe(1);

    const cases: string[][] = [
      [],
      ["--unknown"],
      ["-q"],
      ["-m", "bogus"],
      ["-q", "{bad json"],
      ["-q", '{"?":{"role":{"in":["a"]}}}', "--validate-only"],
      ["-q", '{"=":{"a":1}}', "--batch"],
      ["-f", "missing.json"],
    ];
    for (const argv of cases) {
      const m = makeIo({}, "{}");
      expect(await runCli(argv, m.io)).toBe(2);
      const parsed = JSON.parse(m.err[0] as string) as { code: string; phase: string };
      expect(parsed.code).toBeTruthy();
      expect(parsed.phase).toBeTruthy();
    }
  });

  it("supports --in-schema, --out-schema, --validate-only diagnostics, and CONTRACT_ERROR", async () => {
    const okFiles = {
      "q.json": JSON.stringify({
        "?": { price: { $gt: "@cost" } },
        "=": {
          "...": ["name"],
          margin: { $subtract: ["@price", "@cost"] },
        },
      }),
      "in.json": JSON.stringify({ name: "string", price: "number", cost: "number" }),
      "out.json": JSON.stringify({ name: "string", margin: "number" }),
    };
    const ok = makeIo(okFiles);
    expect(
      await runCli(
        ["-f", "q.json", "--in-schema", "in.json", "--out-schema", "out.json", "--validate-only"],
        ok.io,
      ),
    ).toBe(0);
    expect(JSON.parse(ok.out[0] as string)).toEqual({ valid: true, version: "1.0" });

    // Unknown $in path produces diagnostics on --validate-only and stderr on normal eval
    const warnFiles = {
      "q.json": JSON.stringify({ "=": { name: "@nmae" } }),
      "in.json": JSON.stringify({ name: "string" }),
      "doc.json": JSON.stringify({ name: "Ada" }),
    };
    const warnVal = makeIo(warnFiles);
    expect(
      await runCli(["-f", "q.json", "--in-schema", "in.json", "--validate-only"], warnVal.io),
    ).toBe(0);
    const parsedVal = JSON.parse(warnVal.out[0] as string) as {
      valid: boolean;
      diagnostics: { code: string }[];
    };
    expect(parsedVal.valid).toBe(true);
    expect(parsedVal.diagnostics[0]?.code).toBe("UNKNOWN_INPUT_PATH");

    const warnRun = makeIo(warnFiles);
    expect(
      await runCli(["-f", "q.json", "--in-schema", "in.json", "-i", "doc.json"], warnRun.io),
    ).toBe(0);
    expect(JSON.parse(warnRun.out[0] as string)).toEqual({});
    expect((JSON.parse(warnRun.err[0] as string) as { code: string }).code).toBe(
      "UNKNOWN_INPUT_PATH",
    );

    // Output contract mismatch returns exit code 2 with CONTRACT_ERROR
    const mismatch = makeIo({
      "q.json": JSON.stringify({ "=": { price: "@name" } }),
      "in.json": JSON.stringify({ name: "string" }),
      "out.json": JSON.stringify({ price: "number" }),
    });
    expect(
      await runCli(
        ["-f", "q.json", "--in-schema", "in.json", "--out-schema", "out.json", "--validate-only"],
        mismatch.io,
      ),
    ).toBe(2);
    expect((JSON.parse(mismatch.err[0] as string) as { code: string }).code).toBe("CONTRACT_ERROR");
  });

  it("supports --emit-shape and --emit-schema without reading input", async () => {
    const files = {
      "q.json": JSON.stringify({
        "=": {
          "...": ["name"],
          margin: { $subtract: ["@price", "@cost"] },
        },
      }),
      "in.json": JSON.stringify({ name: "string", price: "number", cost: "number" }),
    };

    const shapeOut = makeIo(files);
    expect(
      await runCli(["-f", "q.json", "--in-schema", "in.json", "--emit-shape"], shapeOut.io),
    ).toBe(0);
    expect(JSON.parse(shapeOut.out[0] as string)).toEqual({
      name: "string",
      margin: "number",
    });

    const schemaOut = makeIo(files);
    expect(
      await runCli(
        ["-f", "q.json", "--in-schema", "in.json", "--emit-schema", "--pretty"],
        schemaOut.io,
      ),
    ).toBe(0);
    const schema = JSON.parse(schemaOut.out[0] as string) as { $schema: string; type: string };
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.type).toBe("object");

    // Mutually exclusive flags fail with PARSE_ERROR
    const both = makeIo(files);
    expect(await runCli(["-f", "q.json", "--emit-shape", "--emit-schema"], both.io)).toBe(2);
    expect((JSON.parse(both.err[0] as string) as { code: string }).code).toBe("PARSE_ERROR");
  });

  it("supports --validate-input, --validate-output, and rejects bad schema JSON", async () => {
    const files = {
      "q.json": JSON.stringify({ "=": { price: "@price" } }),
      "in.json": JSON.stringify({ price: "number" }),
      "out.json": JSON.stringify({ price: "number" }),
      "badDoc.json": JSON.stringify({ price: "free" }),
      "badSchema.json": "{not valid",
    };

    const badIn = makeIo(files);
    expect(
      await runCli(
        ["-f", "q.json", "--in-schema", "in.json", "--validate-input", "-i", "badDoc.json"],
        badIn.io,
      ),
    ).toBe(2);
    expect((JSON.parse(badIn.err[0] as string) as { code: string }).code).toBe("CONTRACT_ERROR");

    const badOut = makeIo(files);
    expect(
      await runCli(
        ["-f", "q.json", "--out-schema", "out.json", "--validate-output", "-i", "badDoc.json"],
        badOut.io,
      ),
    ).toBe(2);
    expect((JSON.parse(badOut.err[0] as string) as { code: string }).code).toBe("CONTRACT_ERROR");

    const badSchema = makeIo(files);
    expect(
      await runCli(
        ["-f", "q.json", "--in-schema", "badSchema.json", "--validate-only"],
        badSchema.io,
      ),
    ).toBe(2);
    expect((JSON.parse(badSchema.err[0] as string) as { code: string }).code).toBe("PARSE_ERROR");
  });
});
