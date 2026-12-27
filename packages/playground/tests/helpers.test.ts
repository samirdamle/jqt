import type { ErrorCode } from "@jqt/core";
import { describe, expect, it } from "vitest";
import {
  buildConformanceCase,
  decodeStateHash,
  encodeStateHash,
  explainError,
  filterGallery,
  formatBytes,
  formatCategoryLabel,
  formatInferredType,
  formatShortLabel,
  type GalleryCase,
  MAX_SHARE_HASH_LENGTH,
  SHORT_LABELS,
  suggestQuickFixes,
  upgradeLegacyQuery,
} from "../src/helpers.js";

describe("playground helpers", () => {
  it("explains every canonical error code clearly", () => {
    const codes: ErrorCode[] = [
      "PARSE_ERROR",
      "INVALID_PATH",
      "FORBIDDEN_KEY",
      "SCHEMA_ERROR",
      "INVALID_OPERATOR",
      "COLLISION_ERROR",
      "SHADOWED_BINDING",
      "UNKNOWN_FUNCTION",
      "ARITY_ERROR",
      "INVALID_REGEX",
      "INVALID_NUMBER",
      "DIVISION_BY_ZERO",
      "TYPE_ERROR",
      "BUDGET_EXCEEDED",
      "EXTENSION_ERROR",
      "CONTRACT_ERROR",
    ];
    for (const code of codes) {
      expect(explainError({ code, phase: "eval", path: "$", message: "m" }).length).toBeGreaterThan(
        10,
      );
    }
  });

  it("suggests actionable quick fixes", () => {
    const inFix = suggestQuickFixes('{"?":{"role":{"in":["a"]}}}', {
      code: "INVALID_OPERATOR",
      phase: "validate",
      path: "$.?.role.in",
      message: 'Bare operator "in" is invalid; use "$in"',
    });
    expect(inFix[0]?.updatedQuery).toBe('{"?":{"role":{"$in":["a"]}}}');

    const litFix = suggestQuickFixes('{"?":{"handle":{"==":"@john"}}}', {
      code: "INVALID_PATH",
      phase: "parse",
      path: "$.?.handle",
      message: 'Reference must start with "@": "@john"',
    });
    expect(litFix[0]?.updatedQuery).toContain('{"$literal":"@john"}');

    const emptyFix = suggestQuickFixes("{}", {
      code: "SCHEMA_ERROR",
      phase: "validate",
      path: "$",
      message: 'JQT document must contain "?" or "="',
    });
    expect(emptyFix[0]?.updatedQuery).toContain('"...": true');

    const legacy = JSON.stringify({
      "?": { "&": [{ dept: { "=": "DEV" } }, { "|": [{ a: { "=": 1 } }] }] },
      ">": {
        "=": ["name"],
        tier: {
          $if: {
            when: { "@age": { $gte: 18 } },
            // biome-ignore lint/suspicious/noThenProperty: legacy $if syntax used "then"
            then: "Adult",
            else: "Minor",
          },
        },
        paid: {
          $filter: { input: "@orders", as: "o", where: { "@o.status": { "=": "PAID" } } },
        },
        any: { $literal: { "=": 1 } },
      },
    });
    const upgradeFix = suggestQuickFixes(legacy, {
      code: "SCHEMA_ERROR",
      phase: "validate",
      path: "$.>",
      message: 'Unknown top-level key ">"; the transform key is "="',
    });
    expect(JSON.parse(upgradeFix[0]?.updatedQuery ?? "null")).toEqual({
      "?": { "&&": [{ dept: { "==": "DEV" } }, { "||": [{ a: { "==": 1 } }] }] },
      "=": {
        "...": ["name"],
        tier: { "?": { "@age": { $gte: 18 } }, "=": "Adult", ":": "Minor" },
        paid: {
          $filter: { input: "@orders", as: "o", where: { "@o.status": { "==": "PAID" } } },
        },
        any: { $literal: { "=": 1 } },
      },
    });
    for (const message of [
      'Comparison operator "=" is invalid; use "==" for equality',
      'Logical operator "&" is invalid; use "&&"',
    ]) {
      const fix = suggestQuickFixes('{"?":{"a":{"=":1}}}', {
        code: "INVALID_OPERATOR",
        phase: "validate",
        path: "$.?.a.=",
        message,
      });
      expect(fix[0]?.updatedQuery).toContain('"==": 1');
    }
    expect(
      suggestQuickFixes("not json", {
        code: "UNKNOWN_FUNCTION",
        phase: "validate",
        path: "$.=.x.$if",
        message: 'Unknown function "$if"',
      }),
    ).toEqual([]);
    expect(upgradeLegacyQuery([1])).toEqual([1]);
    expect(upgradeLegacyQuery({ ">": "@a", ":": { x: 1 }, $version: "1.0" })).toEqual({
      "=": "@a",
      ":": { x: 1 },
      $version: "1.0",
    });
    expect(
      upgradeLegacyQuery({
        "?": { "!": { tags: { $some: { as: "t", where: { "@t": { "=": "x" } } } } }, b: 1 },
      }),
    ).toEqual({
      "?": { "!": { tags: { $some: { as: "t", where: { "@t": { "==": "x" } } } } }, b: 1 },
    });

    const verFix = suggestQuickFixes('{"$version":"2.0","=":{}}', {
      code: "SCHEMA_ERROR",
      phase: "validate",
      path: "$.$version",
      message: "Unsupported",
    });
    expect(verFix[0]?.updatedQuery).toContain('"$version": "1.0"');
  });

  it("round-trips shareable URL hashes and rejects corrupt or oversized hashes", () => {
    const state = {
      input: '{"a":1}',
      query: '{"=":{"...":["a"]}}',
      mode: "strict" as const,
      execution: "document" as const,
    };
    const hash = encodeStateHash(state);
    expect(hash).toBeTruthy();
    expect(decodeStateHash(hash as string)).toEqual(state);

    expect(decodeStateHash("")).toBeNull();
    expect(decodeStateHash("#jqt=%%%invalid%%%")).toBeNull();
    expect(decodeStateHash(`#jqt=${"a".repeat(MAX_SHARE_HASH_LENGTH)}`)).toBeNull();
    expect(encodeStateHash({ ...state, input: "x".repeat(MAX_SHARE_HASH_LENGTH + 10) })).toBeNull();
  });

  it("filters gallery cases and exports valid conformance case JSON", () => {
    const sample: GalleryCase[] = [
      {
        id: "one",
        title: "Copy one field",
        summary: "Keeps nested object shape",
        description: "Match example",
        category: "projection",
        specRef: "ADR-0002",
        mode: "strict",
        execution: "document",
        galleryFeatured: true,
        query: { "=": { "...": ["a"] } },
        input: { a: 1 },
        expected: { kind: "match", output: { a: 1 } },
      },
      {
        id: "two",
        title: "Require $ prefix",
        description: "Error example",
        category: "query-operators",
        specRef: "ADR-0003",
        mode: "strict",
        execution: "document",
        query: { "?": { role: { in: ["a"] } } },
        input: {},
        expected: { kind: "error", code: "INVALID_OPERATOR", phase: "validate" },
      },
    ];
    expect(filterGallery(sample, "featured")).toHaveLength(1);
    expect(filterGallery(sample, "errors")).toHaveLength(1);
    expect(filterGallery(sample, "projection")).toHaveLength(1);
    expect(filterGallery(sample, "all", "match")).toHaveLength(1);
    expect(filterGallery(sample, "all", "copy one")).toHaveLength(1);
    expect(filterGallery(sample, "all", "nested object")).toHaveLength(1);
    expect(filterGallery(sample, "all", "copy & rename")).toHaveLength(1);
    expect(formatCategoryLabel("stats-pack")).toBe("Stats");
    expect(formatCategoryLabel("missing-types-errors")).toBe("Missing & Types");
    expect(formatCategoryLabel("unknown-cat")).toBe("unknown-cat");

    expect(formatShortLabel({ id: "ref-lexical-as-and-root", title: "Long title" })).toBe(
      "Looping",
    );
    expect(formatShortLabel({ id: "ref-literal-at-string-and-object" })).toBe("Escape @");
    expect(formatShortLabel({ id: "custom-id", title: "Fallback title" })).toBe("Fallback title");
    expect(formatShortLabel({ id: "custom-id" })).toBe("custom-id");
    expect(Object.keys(SHORT_LABELS)).toHaveLength(101);

    const exported = JSON.parse(
      buildConformanceCase(
        { input: '{"a":1}', query: '{"=":{"...":["a"]}}', mode: "strict", execution: "document" },
        { kind: "match", output: { a: 1 } },
      ),
    ) as Record<string, unknown>;
    expect(exported.mode).toBe("strict");
    expect(exported.expected).toEqual({ kind: "match", output: { a: 1 } });

    expect(formatBytes(42)).toBe("42 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.00 MB");
  });

  it("formats inferred output type in shape and JSON Schema views", () => {
    const shape = { name: "string", margin: "number" };
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { name: { type: "string" }, margin: { type: "number" } },
      required: ["name", "margin"],
      additionalProperties: false,
    };
    expect(JSON.parse(formatInferredType(shape, schema, "shape"))).toEqual(shape);
    expect(JSON.parse(formatInferredType(shape, schema, "jsonSchema"))).toEqual(schema);
  });
});
