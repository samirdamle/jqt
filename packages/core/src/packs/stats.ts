import type { BudgetTracker } from "../budget.js";
import { jqtError } from "../errors.js";
import {
  compareCodePoints,
  hasOwn,
  isPlainObject,
  type JsonObject,
  MISSING,
  type Mode,
  type RuntimeValue,
  valueKind,
} from "../values.js";

export const STATS_FUNCTION_NAMES: ReadonlySet<string> = new Set([
  "$stats.median",
  "$stats.mode",
  "$stats.percentile",
  "$stats.quantile",
  "$stats.variance",
  "$stats.stdDev",
  "$stats.range",
  "$stats.iqr",
  "$stats.covariance",
  "$stats.correlation",
  "$stats.zScore",
  "$stats.describe",
]);

function handleStatsError(
  mode: Mode,
  code: "TYPE_ERROR" | "INVALID_NUMBER",
  path: string,
  message: string,
): RuntimeValue {
  if (mode === "lenient") return MISSING;
  throw jqtError(code, "eval", path, message);
}

function extractNumbers(
  val: RuntimeValue,
  fnName: string,
  mode: Mode,
  budget: BudgetTracker,
  errPath: string,
): number[] | null {
  if (!Array.isArray(val)) {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", errPath, `${fnName} requires a numeric array`);
  }
  const nums: number[] = [];
  for (let i = 0; i < val.length; i++) {
    budget.step(errPath);
    const el = val[i];
    if (typeof el !== "number") {
      if (mode === "lenient") return null;
      throw jqtError(
        "TYPE_ERROR",
        "eval",
        errPath,
        `${fnName} requires finite numbers, got ${valueKind(el as RuntimeValue)}`,
      );
    }
    if (!Number.isFinite(el)) {
      if (mode === "lenient") return null;
      throw jqtError("INVALID_NUMBER", "eval", errPath, `${fnName} received non-finite number`);
    }
    nums.push(el === 0 ? 0 : el);
  }
  return nums;
}

function neumaierSum(nums: readonly number[]): number {
  let sum = 0;
  let c = 0;
  for (const x of nums) {
    const t = sum + x;
    c += Math.abs(sum) >= Math.abs(x) ? sum - t + x : x - t + sum;
    sum = t;
  }
  return sum + c;
}

function welford(nums: readonly number[]): { n: number; mean: number; m2: number } {
  let n = 0;
  let mean = 0;
  let m2 = 0;
  for (const x of nums) {
    n += 1;
    const dx = x - mean;
    mean += dx / n;
    m2 += dx * (x - mean);
  }
  return { n, mean, m2 };
}

function quantileR7(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 1) return sorted[0] as number;
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  const frac = h - lo;
  const loVal = sorted[lo] as number;
  const hiVal = sorted[hi] as number;
  return loVal + frac * (hiVal - loVal);
}

function ensureFinite(val: number, fnName: string, mode: Mode, errPath: string): RuntimeValue {
  if (!Number.isFinite(val)) {
    return handleStatsError(mode, "INVALID_NUMBER", errPath, `${fnName} overflow`);
  }
  return val === 0 ? 0 : val;
}

function requireObj(arg: RuntimeValue, fnName: string, errPath: string): JsonObject {
  if (!isPlainObject(arg)) {
    throw jqtError("ARITY_ERROR", "eval", errPath, `${fnName} requires a named-object argument`);
  }
  return arg;
}

function readSampleFlag(
  obj: JsonObject,
  fnName: string,
  mode: Mode,
  errPath: string,
): boolean | null {
  if (!hasOwn(obj, "sample")) return true;
  if (typeof obj.sample !== "boolean") {
    if (mode === "lenient") return null;
    throw jqtError("TYPE_ERROR", "eval", errPath, `${fnName}.sample must be boolean`);
  }
  return obj.sample;
}

function computeCoMoments(
  xs: readonly number[],
  ys: readonly number[],
): { n: number; cXY: number; m2X: number; m2Y: number } {
  const n = xs.length;
  let meanX = 0;
  let meanY = 0;
  let cXY = 0;
  let m2X = 0;
  let m2Y = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] as number;
    const y = ys[i] as number;
    const dx = x - meanX;
    meanX += dx / (i + 1);
    const dy = y - meanY;
    meanY += dy / (i + 1);
    const dy2 = y - meanY;
    cXY += dx * dy2;
    m2X += dx * (x - meanX);
    m2Y += dy * dy2;
  }
  return { n, cXY, m2X, m2Y };
}

export function callStatsFunction(
  name: string,
  arg: RuntimeValue,
  mode: Mode,
  budget: BudgetTracker,
  errPath: string,
): RuntimeValue {
  switch (name) {
    case "$stats.median": {
      const nums = extractNumbers(arg, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      nums.sort((a, b) => a - b);
      return ensureFinite(quantileR7(nums, 0.5), name, mode, errPath);
    }

    case "$stats.mode": {
      if (!Array.isArray(arg)) {
        return handleStatsError(mode, "TYPE_ERROR", errPath, "$stats.mode requires an array");
      }
      if (arg.length === 0) return MISSING;
      const first = arg[0];
      if (typeof first !== "number" && typeof first !== "string") {
        return handleStatsError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$stats.mode requires numbers or strings",
        );
      }
      const counts = new Map<number | string, number>();
      let maxCount = 0;
      for (const el of arg) {
        budget.step(errPath);
        if (typeof el !== typeof first) {
          return handleStatsError(
            mode,
            "TYPE_ERROR",
            errPath,
            "$stats.mode requires homogeneous types",
          );
        }
        if (typeof el === "number" && !Number.isFinite(el)) {
          return handleStatsError(
            mode,
            "INVALID_NUMBER",
            errPath,
            "$stats.mode received non-finite number",
          );
        }
        const key = el === 0 ? 0 : (el as number | string);
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        if (next > maxCount) maxCount = next;
      }
      const modes: Array<number | string> = [];
      for (const [k, count] of counts) {
        if (count === maxCount) modes.push(k);
      }
      if (typeof first === "number") {
        (modes as number[]).sort((a, b) => a - b);
      } else {
        (modes as string[]).sort(compareCodePoints);
      }
      return modes;
    }

    case "$stats.percentile": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "p")) {
        throw jqtError(
          "ARITY_ERROR",
          "eval",
          errPath,
          '$stats.percentile requires "input" and "p"',
        );
      }
      const p = obj.p;
      if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 100) {
        return handleStatsError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$stats.percentile requires p in [0, 100]",
        );
      }
      const nums = extractNumbers(obj.input as RuntimeValue, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      nums.sort((a, b) => a - b);
      return ensureFinite(quantileR7(nums, p / 100), name, mode, errPath);
    }

    case "$stats.quantile": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "input") || !hasOwn(obj, "q")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$stats.quantile requires "input" and "q"');
      }
      const q = obj.q;
      if (typeof q !== "number" || !Number.isFinite(q) || q < 0 || q > 1) {
        return handleStatsError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$stats.quantile requires q in [0, 1]",
        );
      }
      const nums = extractNumbers(obj.input as RuntimeValue, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      nums.sort((a, b) => a - b);
      return ensureFinite(quantileR7(nums, q), name, mode, errPath);
    }

    case "$stats.variance":
    case "$stats.stdDev": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "input")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, `${name} requires "input"`);
      }
      const sample = readSampleFlag(obj, name, mode, errPath);
      if (sample === null) return MISSING;
      const nums = extractNumbers(obj.input as RuntimeValue, name, mode, budget, errPath);
      if (nums === null) return MISSING;
      if (sample ? nums.length < 2 : nums.length === 0) return MISSING;
      const { n, m2 } = welford(nums);
      const variance = m2 / (sample ? n - 1 : n);
      const val = name === "$stats.stdDev" ? Math.sqrt(Math.max(0, variance)) : variance;
      return ensureFinite(val, name, mode, errPath);
    }

    case "$stats.range": {
      const nums = extractNumbers(arg, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      let min = nums[0] as number;
      let max = nums[0] as number;
      for (let i = 1; i < nums.length; i++) {
        const v = nums[i] as number;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      return ensureFinite(max - min, name, mode, errPath);
    }

    case "$stats.iqr": {
      const nums = extractNumbers(arg, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      nums.sort((a, b) => a - b);
      return ensureFinite(quantileR7(nums, 0.75) - quantileR7(nums, 0.25), name, mode, errPath);
    }

    case "$stats.covariance": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "x") || !hasOwn(obj, "y")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$stats.covariance requires "x" and "y"');
      }
      const sample = readSampleFlag(obj, name, mode, errPath);
      if (sample === null) return MISSING;
      const xs = extractNumbers(obj.x as RuntimeValue, name, mode, budget, errPath);
      const ys = extractNumbers(obj.y as RuntimeValue, name, mode, budget, errPath);
      if (xs === null || ys === null) return MISSING;
      if (xs.length !== ys.length) {
        return handleStatsError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$stats.covariance requires equal-length arrays",
        );
      }
      if (sample ? xs.length < 2 : xs.length === 0) return MISSING;
      const { n, cXY } = computeCoMoments(xs, ys);
      return ensureFinite(cXY / (sample ? n - 1 : n), name, mode, errPath);
    }

    case "$stats.correlation": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "x") || !hasOwn(obj, "y")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$stats.correlation requires "x" and "y"');
      }
      const xs = extractNumbers(obj.x as RuntimeValue, name, mode, budget, errPath);
      const ys = extractNumbers(obj.y as RuntimeValue, name, mode, budget, errPath);
      if (xs === null || ys === null) return MISSING;
      if (xs.length !== ys.length) {
        return handleStatsError(
          mode,
          "TYPE_ERROR",
          errPath,
          "$stats.correlation requires equal-length arrays",
        );
      }
      if (xs.length < 2) return MISSING;
      const meanX = neumaierSum(xs) / xs.length;
      const meanY = neumaierSum(ys) / ys.length;
      let maxAbsX = 0;
      let maxAbsY = 0;
      for (let i = 0; i < xs.length; i++) {
        const ax = Math.abs((xs[i] as number) - meanX);
        const ay = Math.abs((ys[i] as number) - meanY);
        if (ax > maxAbsX) maxAbsX = ax;
        if (ay > maxAbsY) maxAbsY = ay;
      }
      if (
        maxAbsX === 0 ||
        maxAbsY === 0 ||
        !Number.isFinite(maxAbsX) ||
        !Number.isFinite(maxAbsY)
      ) {
        return MISSING;
      }
      // Normalize deviations to avoid IEEE-754 subnormal underflow and overflow.
      let dot = 0;
      let normX = 0;
      let normY = 0;
      for (let i = 0; i < xs.length; i++) {
        const dx = ((xs[i] as number) - meanX) / maxAbsX;
        const dy = ((ys[i] as number) - meanY) / maxAbsY;
        dot += dx * dy;
        normX += dx * dx;
        normY += dy * dy;
      }
      const denom = Math.sqrt(normX * normY);
      if (denom === 0 || !Number.isFinite(denom)) return MISSING;
      const r = Math.max(-1, Math.min(1, dot / denom));
      return ensureFinite(r, name, mode, errPath);
    }

    case "$stats.zScore": {
      const obj = requireObj(arg, name, errPath);
      if (!hasOwn(obj, "input")) {
        throw jqtError("ARITY_ERROR", "eval", errPath, '$stats.zScore requires "input"');
      }
      const sample = readSampleFlag(obj, name, mode, errPath);
      if (sample === null) return MISSING;
      const nums = extractNumbers(obj.input as RuntimeValue, name, mode, budget, errPath);
      if (nums === null) return MISSING;
      if (sample ? nums.length < 2 : nums.length === 0) return MISSING;
      const { n, mean, m2 } = welford(nums);
      const sd = Math.sqrt(Math.max(0, m2 / (sample ? n - 1 : n)));
      if (sd === 0 || !Number.isFinite(sd)) return MISSING;
      const out: number[] = [];
      for (const v of nums) {
        const z = ensureFinite((v - mean) / sd, name, mode, errPath);
        if (z === MISSING) return MISSING;
        out.push(z as number);
      }
      return out;
    }

    case "$stats.describe": {
      const nums = extractNumbers(arg, name, mode, budget, errPath);
      if (nums === null || nums.length === 0) return MISSING;
      const sorted = [...nums].sort((a, b) => a - b);
      const min = sorted[0] as number;
      const max = sorted[sorted.length - 1] as number;
      const q1 = quantileR7(sorted, 0.25);
      const median = quantileR7(sorted, 0.5);
      const q3 = quantileR7(sorted, 0.75);
      const mean = neumaierSum(nums) / nums.length;
      const range = max - min;
      const iqr = q3 - q1;
      const out: JsonObject = {
        count: nums.length,
        min,
        q1,
        median,
        mean: ensureFinite(mean, name, mode, errPath) as number,
        q3,
        max,
        iqr: ensureFinite(iqr, name, mode, errPath) as number,
        range: ensureFinite(range, name, mode, errPath) as number,
      };
      if (nums.length >= 2) {
        const { n, m2 } = welford(nums);
        const variance = m2 / (n - 1);
        out.variance = ensureFinite(variance, name, mode, errPath) as number;
        out.stdDev = ensureFinite(Math.sqrt(Math.max(0, variance)), name, mode, errPath) as number;
      }
      return out;
    }

    default:
      throw jqtError("UNKNOWN_FUNCTION", "eval", errPath, `Unknown stats function "${name}"`);
  }
}
