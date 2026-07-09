/**
 * Assertion-based checks — THIS IS THE HARNESS, no need to edit.
 * Run with: npm test
 *
 * Rate-based breaker: it trips on the FAILURE RATE over a rolling window,
 * gated by a minimum sample volume. Options used here:
 *   failureRateThreshold : number   // 0..1, trip when failRate >= this
 *   minVolumeThreshold   : number   // min samples in the window before judging
 *   successThreshold     : number   // trial successes in HALF_OPEN to close
 *   openDurationMs        : number
 */
import { FlakyService, sleep } from "./flakyService.ts";
import {
  CircuitBreaker,
  CircuitBreakerOpenError,
  BulkheadFullError,
} from "./CircuitBreaker.ts";

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.log(`  ❌ ${name}`);
  }
}

async function expectThrows(fn: () => Promise<unknown>): Promise<Error | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e as Error;
  }
}

const rateOpts = {
  failureThreshold: 0.5, // interpreted as a failure RATE (0..1) in this build
  minVolumeThreshold: 5,
  openDurationMs: 300,
  successThreshold: 2,
};

async function run() {
  console.log("Test: closed passes through when healthy");
  const s1 = new FlakyService();
  s1.setHealthy(true);
  const b1 = new CircuitBreaker(() => s1.call(), rateOpts);
  const r = await b1.exec();
  check("returns dependency payload", r === "OK: payload from dependency");
  check("state is CLOSED", b1.getState() === "CLOSED");

  console.log("Test: does NOT trip below the volume threshold");
  const s2 = new FlakyService();
  s2.setHealthy(false);
  const b2 = new CircuitBreaker(() => s2.call(), rateOpts);
  for (let i = 0; i < 4; i++) await expectThrows(() => b2.exec()); // 4 fails, volume < 5
  check("stays CLOSED below volume threshold", b2.getState() === "CLOSED");

  console.log("Test: trips once volume reached and failure rate exceeded");
  await expectThrows(() => b2.exec()); // 5th fail: volume=5, 100% >= 50%
  check("state is OPEN after rate exceeded", b2.getState() === "OPEN");

  console.log("Test: OPEN fails fast without calling dependency");
  const callsBefore = s2.callCount;
  const err = await expectThrows(() => b2.exec());
  check("throws CircuitBreakerOpenError", err instanceof CircuitBreakerOpenError);
  check("dependency was NOT called", s2.callCount === callsBefore);

  console.log("Test: HALF_OPEN after openDurationMs, recovers to CLOSED");
  await sleep(350);
  s2.setHealthy(true);
  await b2.exec(); // promote -> trial 1 (success)
  check("not closed yet (needs successThreshold)", b2.getState() === "HALF_OPEN");
  await b2.exec(); // trial 2 -> close
  check("state is CLOSED after enough trial successes", b2.getState() === "CLOSED");

  console.log("Test: a failed HALF_OPEN trial reopens the breaker");
  const s3 = new FlakyService();
  s3.setHealthy(false);
  const b3 = new CircuitBreaker(() => s3.call(), rateOpts);
  for (let i = 0; i < 5; i++) await expectThrows(() => b3.exec()); // trip
  check("OPEN again", b3.getState() === "OPEN");
  await sleep(350);
  await expectThrows(() => b3.exec()); // half-open trial fails
  check("back to OPEN after failed trial", b3.getState() === "OPEN");

  console.log("Test: stays CLOSED when failure rate is below threshold");
  const s4 = new FlakyService();
  const b4 = new CircuitBreaker(() => s4.call(), rateOpts);
  s4.setHealthy(false);
  for (let i = 0; i < 3; i++) await expectThrows(() => b4.exec()); // 3 failures
  s4.setHealthy(true);
  for (let i = 0; i < 7; i++) await b4.exec(); // 7 successes -> 3/10 = 30% < 50%
  check("stays CLOSED below rate threshold", b4.getState() === "CLOSED");

  console.log("Test: rate uses a bounded window, not all-time calls (>window volume)");
  const s5 = new FlakyService();
  const b5 = new CircuitBreaker(() => s5.call(), rateOpts);
  s5.setHealthy(true);
  for (let i = 0; i < 20; i++) await b5.exec(); // fill the window with successes
  check("still CLOSED after 20 successes", b5.getState() === "CLOSED");
  s5.setHealthy(false);
  // With an all-time denominator this never reaches 50%; with a bounded window it must.
  for (let i = 0; i < 10 && b5.getState() === "CLOSED"; i++) {
    await expectThrows(() => b5.exec());
  }
  check("trips within 10 failures (bounded-window rate)", b5.getState() === "OPEN");

  // ---------------------------------------------------------------------------
  // PHASE 4 — bulkhead (concurrency limit)
  // Add optional `maxConcurrent?: number` to CircuitBreakerOptions (default:
  // Infinity, so the earlier tests are unaffected). Export a BulkheadFullError.
  // Track how many calls are currently in-flight to the dependency; when a new
  // call arrives while in-flight >= maxConcurrent, reject it with
  // BulkheadFullError WITHOUT calling the dependency. Decrement the in-flight
  // count when a call settles (success OR failure) — release the slot in a
  // finally so it's never leaked.
  // ---------------------------------------------------------------------------
  console.log("Test: bulkhead caps concurrent in-flight calls");
  const s6 = new FlakyService();
  s6.setHealthy(true);
  s6.setLatency(100); // keep calls in-flight long enough to overlap
  const b6 = new CircuitBreaker(() => s6.call(), {
    ...rateOpts,
    maxConcurrent: 2,
  });

  // Fire 4 at once WITHOUT awaiting, so all four start before any resolves.
  const settled = await Promise.allSettled([
    b6.exec(),
    b6.exec(),
    b6.exec(),
    b6.exec(),
  ]);
  const fulfilled = settled.filter((s) => s.status === "fulfilled").length;
  const rejectedFull = settled.filter(
    (s) => s.status === "rejected" && s.reason instanceof BulkheadFullError,
  ).length;
  check("2 calls allowed through", fulfilled === 2);
  check("2 calls rejected as bulkhead-full", rejectedFull === 2);
  check("dependency called only up to the limit", s6.callCount === 2);

  console.log("Test: bulkhead releases slots after calls settle");
  const after = await b6.exec(); // slots freed -> this should go through
  check("call succeeds once slots free up", after === "OK: payload from dependency");

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run();
