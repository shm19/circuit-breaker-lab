// phase 1 lets add a Promise.race timer
export type State = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions<R> {
  failureThreshold: number;
  successThreshold?: number;
  openDurationMs: number;
  timeOutMs?: number;
  fallback?: () => R | Promise<R>;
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

export class CircuitBreaker<A extends unknown[], R> {
  private state: State = "CLOSED";

  private failures = 0;
  private successes = 0;
  private openedAt: number | null = null;

  private readonly failureThreshold: number;
  private readonly openDurationMs: number;
  private readonly successThreshold: number;
  private readonly timeoutMs: number;
  private readonly fallback?: () => R | Promise<R>;

  constructor(
    private readonly fn: (...args: A) => Promise<R>,
    opts: CircuitBreakerOptions<R>,
  ) {
    this.failureThreshold = opts.failureThreshold;
    this.openDurationMs = opts.openDurationMs;
    this.successThreshold = opts.successThreshold ?? 1;
    this.timeoutMs = opts.timeOutMs ?? 5000;
    this.fallback = opts.fallback;
  }

  getState(): State {
    return this.state;
  }

  /** CLOSED -> OPEN (or HALF_OPEN -> OPEN). Starts the cooldown clock. */
  private trip(): void {
    this.state = "OPEN";
    this.openedAt = Date.now();
    this.failures = 0;
    this.successes = 0;
  }

  /** -> CLOSED. Clears all counters. */
  private close(): void {
    this.state = "CLOSED";
    this.failures = 0;
    this.successes = 0;
    this.openedAt = null;
  }

  /** OPEN -> HALF_OPEN. Lets a trial through; resets the trial success count. */
  private enterHalfOpen(): void {
    this.state = "HALF_OPEN";
    this.successes = 0;
  }

  /** Has the OPEN cooldown elapsed? (lazy timer — no setInterval needed) */
  private cooldownElapsed(): boolean {
    return (
      this.openedAt !== null &&
      Date.now() - this.openedAt >= this.openDurationMs
    );
  }

  private async callExecWithTimeout(...args: A): Promise<R> {
    let handle: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      handle = setTimeout(() => reject(new TimeoutError()), this.timeoutMs);
    });

    return await Promise.race([this.fn(...args), timeout]).finally(() =>
      clearTimeout(handle!),
    );
  }

  /**
   * Wrap a call to the dependency with circuit-breaker logic.
   * Return the dependency's result, throw CircuitBreakerOpenError when OPEN,
   * or rethrow the dependency's error when a real call fails.
   *
   * Remember: `await this.fn(...args)` (with await, and pass args through).
   */
  async exec(...args: A): Promise<R> {
    switch (this.state) {
      case "OPEN": {
        if (this.cooldownElapsed()) {
          this.enterHalfOpen();
          // this automatically should go to half open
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
          this.successes++;
          if (this.successes >= this.successThreshold) {
            this.close();
          }
          return result;
        } catch (e) {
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
          this.failures = 0;
          return result;
        } catch (e) {
          this.failures++;
          if (this.failures >= this.failureThreshold) {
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
