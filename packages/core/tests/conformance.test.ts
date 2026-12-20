import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Budgets,
  compile,
  createExtensionRegistry,
  deepEqual,
  evaluate,
  evaluateMany,
  JqtError,
  type JsonObject,
  type JsonValue,
  type Mode,
  type OutputType,
  type PackName,
} from "../src/index.js";

interface MockExtension {
  name: string;
  version: string;
  inputSchema: JsonObject;
  outputType: OutputType;
  pure?: boolean;
  deterministic?: boolean;
  mockBehavior:
    | { kind: "return"; value: JsonValue }
    | { kind: "throw"; message: string }
    | { kind: "invalidReturn"; valueType: "NaN" | "Infinity" | "undefined" | "function" };
}

interface ConformanceCase {
  id: string;
  description: string;
  category: string;
  specRef: string;
  mode: Mode;
  execution: "document" | "batch";
  packs?: PackName[];
  budgets?: Partial<Budgets>;
  extensions?: MockExtension[];
  query: unknown;
  input: unknown;
  expected:
    | { kind: "match"; output: JsonValue }
    | { kind: "noMatch" }
    | { kind: "error"; code: string; phase: string; path?: string };
}

interface ConformanceSuite {
  suite: string;
  version: string;
  cases: ConformanceCase[];
}

const here = dirname(fileURLToPath(import.meta.url));
const casesDir = resolve(here, "../../../conformance/cases");
const files = readdirSync(casesDir)
  .filter((f) => f.endsWith(".json"))
  .sort();

function buildExtensions(mocks: MockExtension[] | undefined) {
  const registry = createExtensionRegistry();
  for (const mock of mocks ?? []) {
    registry.register({
      name: mock.name,
      version: mock.version,
      inputSchema: mock.inputSchema,
      outputType: mock.outputType,
      ...(mock.pure !== undefined ? { pure: mock.pure } : {}),
      ...(mock.deterministic !== undefined ? { deterministic: mock.deterministic } : {}),
      handler: () => {
        if (mock.mockBehavior.kind === "return") return mock.mockBehavior.value;
        if (mock.mockBehavior.kind === "throw") throw new Error(mock.mockBehavior.message);
        switch (mock.mockBehavior.valueType) {
          case "NaN":
            return Number.NaN;
          case "Infinity":
            return Number.POSITIVE_INFINITY;
          case "undefined":
            return undefined;
          case "function":
            return () => 1;
        }
      },
    });
  }
  return registry;
}

describe("JQT v1 Conformance Suite", () => {
  for (const file of files) {
    const suite = JSON.parse(readFileSync(join(casesDir, file), "utf8")) as ConformanceSuite;
    describe(suite.suite, () => {
      for (const tc of suite.cases) {
        it(`${tc.id}: ${tc.description}`, () => {
          const run = () => {
            const compiled = compile(tc.query, {
              mode: tc.mode,
              ...(tc.packs ? { packs: tc.packs } : {}),
              ...(tc.budgets ? { budgets: tc.budgets } : {}),
              extensions: buildExtensions(tc.extensions),
            });
            if (tc.execution === "batch") {
              return {
                kind: "match" as const,
                output: evaluateMany(compiled, tc.input as unknown[]),
              };
            }
            return evaluate(compiled, tc.input);
          };

          if (tc.expected.kind === "error") {
            try {
              const res = run();
              expect.unreachable(`Expected error ${tc.expected.code}, got ${JSON.stringify(res)}`);
            } catch (err) {
              expect(err).toBeInstanceOf(JqtError);
              const je = err as JqtError;
              expect(je.code).toBe(tc.expected.code);
              expect(je.phase).toBe(tc.expected.phase);
              if (tc.expected.path !== undefined) {
                expect(je.path).toBe(tc.expected.path);
              }
            }
            return;
          }

          const res = run();
          if (tc.expected.kind === "noMatch") {
            expect(res.kind).toBe("noMatch");
          } else {
            expect(res.kind).toBe("match");
            if (res.kind === "match") {
              expect(deepEqual(res.output, tc.expected.output)).toBe(true);
            }
          }
        });
      }
    });
  }
});
