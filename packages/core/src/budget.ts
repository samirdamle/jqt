import { jqtError } from "./errors.js";
import type { Budgets } from "./values.js";
import { utf8ByteLength } from "./values.js";

export class BudgetTracker {
  readonly budgets: Budgets;
  readonly startedAt: number;
  steps = 0;
  depth = 0;

  constructor(budgets: Budgets) {
    this.budgets = budgets;
    this.startedAt = performance.now();
  }

  elapsedMs(): number {
    return Math.max(0, performance.now() - this.startedAt);
  }

  step(path: string, count = 1): void {
    this.steps += count;
    if (this.steps > this.budgets.maxSteps) {
      throw jqtError(
        "BUDGET_EXCEEDED",
        "eval",
        path,
        `Evaluation exceeded maxSteps budget (${this.budgets.maxSteps})`,
      );
    }
    if ((this.steps & 0xff) === 0 && this.elapsedMs() > this.budgets.maxTimeoutMs) {
      throw jqtError(
        "BUDGET_EXCEEDED",
        "eval",
        path,
        `Evaluation exceeded maxTimeoutMs budget (${this.budgets.maxTimeoutMs}ms)`,
      );
    }
  }

  enterDepth(path: string): void {
    this.depth += 1;
    if (this.depth > this.budgets.maxDepth) {
      throw jqtError(
        "BUDGET_EXCEEDED",
        "eval",
        path,
        `Evaluation exceeded maxDepth budget (${this.budgets.maxDepth})`,
      );
    }
  }

  leaveDepth(): void {
    this.depth -= 1;
  }

  checkOutputSize(value: unknown, path: string): number {
    const serialized = JSON.stringify(value) ?? "";
    const bytes = utf8ByteLength(serialized);
    if (bytes > this.budgets.maxOutputBytes) {
      throw jqtError(
        "BUDGET_EXCEEDED",
        "eval",
        path,
        `Output size (${bytes} bytes) exceeded maxOutputBytes budget (${this.budgets.maxOutputBytes})`,
      );
    }
    return bytes;
  }
}
