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
    expect(await runCli(["-q", '{"?":{"dept":{"=":"DEV"}},">":{"=":["name"]}}'], ok.io)).toBe(0);
    expect(JSON.parse(ok.out[0] as string)).toEqual({ name: "Ada" });

    const miss = makeIo({}, JSON.stringify({ name: "Sam", dept: "OPS" }));
    expect(await runCli(["-q", '{"?":{"dept":{"=":"DEV"}},">":{"=":["name"]}}'], miss.io)).toBe(1);
    expect(miss.out).toEqual([]);
  });

  it("supports --query-file, --input, --pretty, --batch, --ndjson, --validate-only", async () => {
    const q = '{"?":{"n":{"$gt":1}},">":{"=":["id"]}}';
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
      await runCli(["--packs", "stats", "-q", '{">":{"med":{"$stats.median":"@vals"}}}'], ok.io),
    ).toBe(0);
    expect(JSON.parse(ok.out[0] as string)).toEqual({ med: 3 });

    const bad = makeIo({}, "{}");
    expect(await runCli(["--packs", "unknown", "-q", '{">":{}}'], bad.io)).toBe(2);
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
      ["-q", '{">":{"a":1}}', "--batch"],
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
});
