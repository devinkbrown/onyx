# Onyx Experience Organization

The UI effort is organized as a Grokbot studio network, not a pile of
independent prompts. Studios research and build different parts of the
experience, QA testers challenge every candidate, councils resolve conflicts,
and Codex is reserved for proven server-side contracts.

## Mission

Make Onyx feel like one confident product from first visit through a real
connected conversation: distinctive, understandable, accessible, fast, private,
and honest about what the client and Onyx Server actually do.

## Studios

| Studio | Primary question | Required output |
| --- | --- | --- |
| Research | What do users need to understand, decide, and recover from? | Evidence-backed opportunity map and risk register |
| Brand and Web | Does the public site make the right promise and first action obvious? | Route IA, copy map, prototypes, browser checkpoints |
| Product Experience | Does the connected shell help people gather and keep their place? | Home/Rooms/Messages/Calls/You state matrix |
| Design Systems | Does every surface share an intentional visual language? | Tokens, typography, primitives, motion, contrast evidence |
| Trust, Safety, and Continuity | Can the interface explain privacy, identity, failure, and resume behavior truthfully? | Claim ledger and locked-state review |
| Platform Partnership | Is a requested behavior actually a daemon/protocol responsibility? | Narrow Codex handoff with server paths and acceptance test |
| Onyx Server Feature Research | What does the current server actually prove, and how should the UI represent it? | Verified capability map, lifecycle states, claim ledger, and bounded handoff candidates |
| Quality and Inclusive Design | Can people use every route with keyboard, zoom, mobile, and reduced motion? | Reproducible browser/a11y/performance findings |
| Quality Assurance Test | Does the candidate work across journeys, browsers, states, and regressions? | Test strategy, defect reports, retest evidence, regression matrix |
| Launch Operations | Is the candidate releasable, reversible, and supported by evidence? | Gate report, journey matrix, and release packet |

Each studio has at most six members because that is the Grok Bot group limit.
Membership is deliberately overlapping: the overlap is for review and
reconciliation, while source writing remains serial and path-owned.

The Quality Assurance Test Studio is a named Grokbot test team, not a final
checkbox. It includes a QA lead plus functional, browser, accessibility,
visual-regression, and performance testers. All six are read-only: they report
reproducible defects and retest the same candidate after a fix, but they cannot
silently change the implementation they grade.

## Councils

- Experience Council: product lead, public web, shell, and visual leads settle
  narrative, information architecture, and visual direction before implementation.
- Trust Council: security, accessibility, content, and server-bridge leads can
  block a design that leaks data, lies about capability, or makes a failure
  unrecoverable.
- Launch Council: the lead, QA lead, release, performance, and server-bridge
  lanes decide whether Grokbot's source, tests, browser evidence, and UI
  contract are sufficient. Only a proven daemon requirement leaves this council
  for Codex.

Councils do not become additional writers. Their output is a bounded decision or
an explicit remediation packet.

## Working sequence

```text
intake
  -> research
  -> opportunity map
  -> verified Onyx Server feature map
  -> experience brief
  -> visual direction
  -> one writer lane
  -> Grokbot QA test pass
  -> defect repair and retest
  -> Grokbot UI gate packet
  -> Codex server handoff only if proven
  -> launch council decision
```

The three implementation lanes are deliberately sequential:

1. Public website and route materialization.
2. Connected shell and application surfaces.
3. Theme, primitives, and atmosphere.

The first lane cannot silently redesign the store, IRC, E2EE, vault, media
kernel, or daemon. The Server Feature Research Studio may inspect the daemon
read-only and translates verified behavior into UI states and claims. Those
concerns are reviewed by the Trust and Platform studios and handed to their
actual owners when evidence requires it.

## Artifact contract

Every studio packet names the task ID, current client SHA, owner, exact paths,
user journey, evidence, unsupported claims rejected, risks, tests, and next
decision. Server Feature Research additionally names exact server file:line
and test/metric/runtime evidence for each capability. A Grokbot implementation
report and a QA report are inputs to the Launch Council—not proof of completion
on their own. Codex receives only a proven server contract.

## Safety boundary

This organization is local to `/home/kain/onyx`. It has no authority over the
Uber legal workspace, Legal's Grok Bot profiles/groups, external recipients,
production output, deployment, or GitHub. Its only server authority is
read-only capability research; server writes remain Codex-owned and only begin
from a verified client-observed contract.
