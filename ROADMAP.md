# Circuit Breaker Lab — Phase Plan

Building from a bare circuit breaker to a small production-grade resilience toolkit,
then watching it prevent a real cascade. Same working rule throughout: I scaffold
the harness and tests, you write the core logic.

---

## Phase 0 — Count-based state machine ✅ (done 2026-07-08)

The three-state breaker: CLOSED → OPEN → HALF_OPEN → CLOSED, count-based
thresholds, lazy cooldown (no `setInterval`). All 10 tests green, typecheck clean.

**Learned:** breaker is local in-memory per-caller state; every path returns or
throws; generics + `Promise<R>` + async unwrap/rewrap.

---

## Phase 1 — Per-call timeout (next)

**Why:** *slow* is more dangerous than *down* — a hanging dependency exhausts your
pool while you wait. A breaker without a timeout still lets one slow call tie up
resources. This is the single most important extension.

**Build:** wrap `this.fn(...args)` in a race against a timer; if the timer wins,
treat it as a failure (increment failures / trip logic runs) and reject with a
`TimeoutError`. Add `timeoutMs` to `CircuitBreakerOptions`.

**Key ideas:** `Promise.race`, distinguishing a timeout from a real rejection,
making sure a late-resolving call can't corrupt state after you've moved on.

**Done when:** a dependency with latency > `timeoutMs` trips the breaker even though
it never technically "fails."

---

## Phase 2 — Fallback & graceful degradation

**Why:** a breaker alone just fails faster. A fallback turns an outage into a
degraded-but-working experience (cached value, default, "temporarily unavailable").

**Build:** optional `fallback` fn invoked when the breaker is OPEN or a call fails,
instead of throwing. Decide the contract: does fallback run on fail-fast only, or
on real failures too?

**Key ideas:** separating "the call failed" from "the user's request failed";
where fallbacks belong in a real system.

---

## Phase 3 — Rate-based sliding window

**Why:** count-based ("5 consecutive failures") is crude under mixed traffic. Real
breakers trip on a *failure rate* over a *recent window*, gated by a minimum request
volume so a single early failure can't trip it. (This is what you originally reached
for — now you'll do it with the state machine already solid.)

**Build:** a rolling window (ring buffer or time-bucketed counts) tracking
success/failure over the last N calls or T ms. Trip when
`failureRate >= threshold && volume >= requestVolumeThreshold`.

**Key ideas:** sliding vs. tumbling windows, `requestVolumeThreshold`, why cumulative
all-time counters can't recover (the bug from your first draft).

---

## Phase 4 — Bulkhead (resource isolation)

**Why:** even with a breaker, one dependency's in-flight calls can starve everything
else. Bulkheads cap concurrent calls per dependency so a drowning one can't consume
all your capacity.

**Build:** a max-concurrency limiter around the breaker (semaphore / in-flight
counter); reject or queue when at capacity.

**Key ideas:** the ship-compartment metaphor, interaction between bulkhead limits and
breaker thresholds.

---

## Phase 5 — Observability

**Why:** in production you must *see* a breaker trip. Silent breakers hide outages.

**Build:** emit state-change events + counters (trips, rejections, fallbacks,
timeouts); a tiny snapshot method for a dashboard/log line.

**Key ideas:** what to alert on, state-transition logging.

---

## Phase 6 — Real HTTP cascade

**Why:** payoff. Watch the pattern actually save a system.

**Build:** two tiny Express services — B → A → a flaky "DB." Hammer B with load,
kill the DB, and watch (a) the cascade without a breaker vs. (b) B staying responsive
with the breaker + fallback. Then compare your implementation against `opossum`.

**Key ideas:** seeing pool exhaustion and cascading latency for real; where a breaker
lives in a real app (in-process vs. service mesh sidecar).

---

### Suggested order
1 → 2 → 3 are the core resilience trio. 4–5 are production hardening. 6 is the
capstone. Each phase reuses the previous state machine; you're layering, not
rewriting.
