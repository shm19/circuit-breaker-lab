/**
 * A simulated remote dependency (think: "DB A" or "service A").
 * THIS FILE IS THE HARNESS — you don't need to edit it.
 *
 * It lets us script health so the scenario is deterministic:
 *   svc.setHealthy(false)  -> calls will reject (simulating an outage / choke)
 *   svc.setLatency(2000)   -> calls take 2s (simulating slowness)
 */

export interface FlakyServiceOptions {
  latencyMs?: number;
}

export class FlakyService {
  private healthy = true;
  private latencyMs: number;
  public callCount = 0; // how many times the REAL service was actually hit

  constructor(opts: FlakyServiceOptions = {}) {
    this.latencyMs = opts.latencyMs ?? 20;
  }

  setHealthy(healthy: boolean) {
    this.healthy = healthy;
  }

  setLatency(ms: number) {
    this.latencyMs = ms;
  }

  /** The call your circuit breaker will wrap. Resolves with a payload or rejects. */
  async call(): Promise<string> {
    this.callCount++;
    await sleep(this.latencyMs);
    if (!this.healthy) {
      throw new Error("ServiceUnavailable: dependency is down");
    }
    return "OK: payload from dependency";
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
