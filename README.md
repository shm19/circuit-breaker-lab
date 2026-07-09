# Circuit Breaker Lab

Build a circuit breaker from scratch. You implement the state machine; the harness
drives it and checks your work.

## The one file you edit

`src/CircuitBreaker.ts` — implement `exec()` and the CLOSED / OPEN / HALF_OPEN
transitions. Everything else (the flaky service, the runner, the tests) is harness.

## Setup

```bash
npm install
```

## Run it

```bash
npm run harness   # watch the lifecycle print out
npm test          # assertion checks (all fail until you implement exec)
```

Right now both fail with "CircuitBreaker.exec not implemented yet" — that's your
starting line.

## The state machine

- **CLOSED** — calls pass through. Count consecutive failures. On success, reset the
  count. When failures hit `failureThreshold`, trip to **OPEN** and remember when.
- **OPEN** — reject immediately with `CircuitBreakerOpenError`, never touch the
  dependency. Once `openDurationMs` has elapsed, move to **HALF_OPEN** and let a
  trial through.
- **HALF_OPEN** — let trial calls run. Count successes; at `successThreshold`, go
  back to **CLOSED**. Any failure sends you back to **OPEN** (reset the timer).

## When the tests pass

Ping me and we'll layer on the next pieces: a per-call **timeout** (so *slow*
trips the breaker, not just *failing*), a **fallback** for graceful degradation,
then a rate-based **sliding window**, and finally wire it into a real two-service
HTTP cascade so you can watch it save the system.
