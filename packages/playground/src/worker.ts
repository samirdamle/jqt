import {
  type ClauseTrace,
  compile,
  type EvalTelemetry,
  evaluate,
  evaluateMany,
  inferOutput,
  inferOutputSchema,
  JqtError,
  type Mode,
  type ProvenanceKind,
  type StructuredError,
} from "@jqt/core";

export interface WorkerRequest {
  readonly id: number;
  readonly queryText: string;
  readonly inputText: string;
  readonly mode: Mode;
  readonly execution: "document" | "batch";
}

export type WorkerResponse =
  | {
      readonly id: number;
      readonly kind: "match";
      readonly output: unknown;
      readonly telemetry: EvalTelemetry;
      readonly trace: readonly ClauseTrace[];
      readonly provenance: Readonly<Record<string, ProvenanceKind>>;
      readonly inferredShape?: unknown;
      readonly inferredSchema?: unknown;
    }
  | {
      readonly id: number;
      readonly kind: "noMatch";
      readonly telemetry: EvalTelemetry;
      readonly trace: readonly ClauseTrace[];
      readonly inferredShape?: unknown;
      readonly inferredSchema?: unknown;
    }
  | {
      readonly id: number;
      readonly kind: "error";
      readonly error: StructuredError;
    };

function parseJson(raw: string, path: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new JqtError("PARSE_ERROR", "parse", path, `Invalid JSON: ${detail}`);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { id, queryText, inputText, mode, execution } = event.data;
  try {
    const parsedQuery = parseJson(queryText, "$query");
    const compiled = compile(parsedQuery, { mode, packs: ["stats"] });
    const inferredShape = inferOutput(compiled);
    const inferredSchema = inferOutputSchema(compiled);
    const parsedInput = parseJson(inputText, "$input");

    if (execution === "batch") {
      if (!Array.isArray(parsedInput)) {
        throw new JqtError(
          "TYPE_ERROR",
          "eval",
          "$input",
          "Batch mode requires a JSON array input.",
        );
      }
      const started = performance.now();
      const outputs = evaluateMany(compiled, parsedInput);
      const elapsedMs = Math.max(0, performance.now() - started);
      const outputBytes = new TextEncoder().encode(JSON.stringify(outputs)).byteLength;
      const response: WorkerResponse = {
        id,
        kind: "match",
        output: outputs,
        telemetry: { steps: outputs.length, elapsedMs, outputBytes },
        trace: [],
        provenance: {},
        inferredShape,
        inferredSchema,
      };
      self.postMessage(response);
      return;
    }

    const res = evaluate(compiled, parsedInput, { trace: true });
    if (res.kind === "noMatch") {
      const response: WorkerResponse = {
        id,
        kind: "noMatch",
        telemetry: res.telemetry,
        trace: res.trace ?? [],
        inferredShape,
        inferredSchema,
      };
      self.postMessage(response);
      return;
    }
    const response: WorkerResponse = {
      id,
      kind: "match",
      output: res.output,
      telemetry: res.telemetry,
      trace: res.trace ?? [],
      provenance: res.provenance ?? {},
      inferredShape,
      inferredSchema,
    };
    self.postMessage(response);
  } catch (err) {
    const structured: StructuredError =
      err instanceof JqtError
        ? err.toJSON()
        : {
            code: "PARSE_ERROR",
            phase: "parse",
            path: "$",
            message: err instanceof Error ? err.message : String(err),
          };
    const response: WorkerResponse = { id, kind: "error", error: structured };
    self.postMessage(response);
  }
};
