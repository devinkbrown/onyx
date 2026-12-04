# Grokbot UI usage policy

The Onyx Grokbot organization stays productive by keeping useful UI work
queued, not by generating duplicate reports or spending Codex usage on work
Grokbot can own.

- Six read-only research or QA packets may run in parallel.
- Only one Grokbot writer packet may modify a declared UI lane at a time.
- Grokbot owns the UI checks, browser checks, QA retests, and UI launch packet;
  Codex is not used for those activities.
- Reuse the same evidence ledger and candidate SHA across related packets.
- Rerun only the affected focused tests after a change; run the full gates at a
  lane boundary or when the candidate changes materially.
- QA testers retest the original reproduction and close only verified defects.
- Reserve one bounded Grokbot research lane for `/home/kain/onyx-server` source,
  docs, tests, and bounded runtime evidence. That lane produces the Server
  Feature Map; it is read-only, does not restart or deploy anything, and does
  not replace Codex server ownership.
- Every UI writer, reviewer, and QA tester designs against the Server Feature
  Map and must distinguish proven server behavior from client-only UI, unknowns,
  and gaps.
- Do not spend usage on Legal, external services, deployment, GitHub, or
  speculative hardware/media claims.
- Stop a packet when it has no new evidence, the base SHA is stale, or the next
  action belongs to another owner.

Run the offline queue check with:

```sh
node tools/grokbot-ui-team/queue.mjs check
node tools/grokbot-ui-team/queue.mjs plan
```

This queue is a saved work plan, not a live Grokbot session. A future `gbot`
session must be isolated from Legal before dispatch is enabled. The guarded
`dispatch.mjs` runner enforces that boundary and writes only local, private
task receipts.
