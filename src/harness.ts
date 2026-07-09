/**
 * Scenario runner — THIS IS THE HARNESS, no need to edit.
 * Run with: npm run harness
 *
 * It drives your breaker through the full lifecycle and prints what happens.
 * When your CircuitBreaker is correct, you'll see it: pass -> trip -> fail fast
 * -> half-open trial -> recover.
 */
import { FlakyService, sleep } from "./flakyService.ts";
import { CircuitBreaker, CircuitBreakerOpenError } from "./CircuitBreaker.ts";

const svc = new FlakyService();
const breaker = new CircuitBreaker(() => svc.call(), {
  failureThreshold: 0.5,
  minVolumeThreshold: 3,
  openDurationMs: 500,
  successThreshold: 2,
});

async function fire(label: string) {
  const before = breaker.getState();
  let outcome: string;
  try {
    const r = await breaker.exec();
    outcome = `success (${r})`;
  } catch (e) {
    outcome =
      e instanceof CircuitBreakerOpenError
        ? "REJECTED FAST (breaker open, dependency NOT called)"
        : `failed (${(e as Error).message})`;
  }
  const after = breaker.getState();
  const arrow = before === after ? after : `${before} -> ${after}`;
  console.log(
    `[${label.padEnd(22)}] state:${arrow.padEnd(20)} realCalls:${svc.callCount}  ${outcome}`,
  );
}

async function main() {
  console.log("=== Phase 1: dependency healthy — breaker stays CLOSED ===");
  svc.setHealthy(true);
  await fire("healthy call");
  await fire("healthy call");

  console.log("\n=== Phase 2: dependency dies — breaker should trip to OPEN ===");
  svc.setHealthy(false);
  await fire("fail 1");
  await fire("fail 2");
  await fire("fail 3 (should trip)");

  console.log("\n=== Phase 3: OPEN — calls fail fast, dependency untouched ===");
  const callsBefore = svc.callCount;
  await fire("blocked");
  await fire("blocked");
  console.log(
    `   -> realCalls unchanged? ${svc.callCount === callsBefore ? "YES (good)" : "NO (bug)"}`,
  );

  console.log("\n=== Phase 4: wait out openDurationMs, dependency recovers ===");
  await sleep(600);
  svc.setHealthy(true);
  await fire("half-open trial 1");
  await fire("half-open trial 2 (close)");
  await fire("closed again");
}

main();
