export type State = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions<R> {
  failureThreshold: number;
  successThreshold?: number;
  minVolumeThreshold?: number;
  openDurationMs: number;
  timeOutMs?: number;
  fallback?: () => R | Promise<R>;
  maxConcurrent?: number;
}

export class CircuitBreakerOpenError extends Error {
  constructor() {
    super(
      "CircuitBreaker is OPEN — request rejected without calling dependency",
    );
    this.name = "CircuitBreakerOpenError";
  }
}

export class TimeoutError extends Error {
  constructor() {
    super("Timeout error - the request reaches the time limit");
    this.name = "TimeoutError";
  }
}

export class BulkheadFullError extends Error {
  constructor() {
    super("Bulkhead is full - cannot accept more concurrent calls");
    this.name = "BulkheadFullError";
  }
}


export class CircuitBreaker<A extends unknown[], R> {
  private state: State = "CLOSED";

  private openedAt: number | null = null;

  private readonly failureThreshold: number;
  private readonly successThreshold: number;
  private readonly minVolumeThreshold: number;
  private readonly openDurationMs: number;
  private readonly timeoutMs: number;
  private readonly fallback?: () => R | Promise<R>;
  private readonly maxConcurrent: number;
  private runningPromises: number = 0;
  // create an array of 20 elemetns
  private rollingWindow: (boolean | null)[] = Array.from(
    { length: 20 },
    () => null,
  );
  private runningCalls: number = 0;
  private rollingWindowWriteIndex: number = 0;

  constructor(
    private readonly fn: (...args: A) => Promise<R>,
    opts: CircuitBreakerOptions<R>,
  ) {
    this.failureThreshold = opts.failureThreshold;
    this.openDurationMs = opts.openDurationMs;
    this.successThreshold = opts.successThreshold ?? 1;
    this.timeoutMs = opts.timeOutMs ?? 5000;
    this.fallback = opts.fallback;
    this.maxConcurrent = opts.maxConcurrent ?? Infinity;
    this.minVolumeThreshold = opts.minVolumeThreshold ?? 5;
  }

  getState(): State {
    return this.state;
  }

  /** CLOSED -> OPEN (or HALF_OPEN -> OPEN). Starts the cooldown clock. */
  private trip(): void {
    this.state = "OPEN";
    this.openedAt = Date.now();
    this.rollingWindow = Array.from(
      { length: this.rollingWindow.length },
      () => null,
    );
    this.runningCalls = 0;
    this.rollingWindowWriteIndex = 0;
  }

  /** -> CLOSED. Clears all counters. */
  private close(): void {
    this.state = "CLOSED";
    this.openedAt = null;
  }

  /** OPEN -> HALF_OPEN. Lets a trial through; resets the trial success count. */
  private enterHalfOpen(): void {
    this.state = "HALF_OPEN";
    this.rollingWindow = Array.from(
      { length: this.rollingWindow.length },
      () => null,
    );
    this.runningCalls = 0;
    this.rollingWindowWriteIndex = 0;
  }

  /** Has the OPEN cooldown elapsed? (lazy timer — no setInterval needed) */
  private cooldownElapsed(): boolean {
    return (
      this.openedAt !== null &&
      Date.now() - this.openedAt >= this.openDurationMs
    );
  }

  private writeRollingWindow(result: boolean) {
    this.rollingWindow[this.rollingWindowWriteIndex] = result;
    this.rollingWindowWriteIndex =
      (this.rollingWindowWriteIndex + 1) % this.rollingWindow.length;
  }

  private async callExecWithTimeout(...args: A): Promise<R> {
    if(this.maxConcurrent!==null && this.runningPromises >= this.maxConcurrent) {
      throw new BulkheadFullError();
    }
    this.runningPromises = this.runningPromises + 1;

    let handle: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      handle = setTimeout(() => reject(new TimeoutError()), this.timeoutMs);
    });
    try {
      return await Promise.race([this.fn(...args), timeout]);
    } finally {
      this.runningPromises = this.runningPromises - 1;
      clearTimeout(handle!)
    }
  }

  /**
   * Wrap a call to the dependency with circuit-breaker logic.
   * Return the dependency's result, throw CircuitBreakerOpenError when OPEN,
   * or rethrow the dependency's error when a real call fails.
   *
   * Remember: `await this.fn(...args)` (with await, and pass args through).
   */
  async exec(...args: A): Promise<R> {
    this.runningCalls = this.runningCalls + 1 > this.rollingWindow.length
      ? this.rollingWindow.length
      : this.runningCalls + 1;

    switch (this.state) {
      case "OPEN": {
        if (this.cooldownElapsed()) {
          // this automatically should go to half open
          this.enterHalfOpen();
        } else {
          if (this.fallback) {
            return this.fallback();
          }
          throw new CircuitBreakerOpenError();
        }
      }
      case "HALF_OPEN": {
        try {
          const result = await this.callExecWithTimeout(...args);
          this.writeRollingWindow(true);
          const successCalls = this.rollingWindow.filter(Boolean).length;
          if (successCalls >= this.successThreshold) {
            this.close();
          }
          return result;
        } catch (e) {
          this.writeRollingWindow(false);
          this.trip();
          if (this.fallback) {
            return this.fallback();
          }
          throw e;
        }
      }
      case "CLOSED": {
        try {
          const result = await this.callExecWithTimeout(...args);
          this.writeRollingWindow(true)
          return result;
        } catch (e) {
          this.writeRollingWindow(false)
          // count the number of booleans in
          const fails = this.rollingWindow.filter((r) => r === false).length;
          if (this.runningCalls >= this.minVolumeThreshold && fails / this.runningCalls >= this.failureThreshold) {
            this.trip();
          }
          if (this.fallback) {
            return this.fallback();
          }
          throw e;
        }
      }
    }
  }
}
