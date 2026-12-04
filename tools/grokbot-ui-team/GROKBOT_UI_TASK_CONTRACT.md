---
task_id: ONYX-GROKBOT-UI-ORG-20260910
base_sha: 177342f2cd60dd69b7c9a27d2a6a5ed834b4becc
owner: grokbot
mode: research-and-implementation
organization: onyx-ui-launch-20260910
writer_order:
  - website
  - shell
  - visual
qa_team:
  - qaLead
  - qaFunctional
  - qaBrowser
  - qaA11y
  - qaVisual
  - qaPerformance
codex_scope: server-only
deployment: disabled-by-default
---

# Grokbot UI organization contract

Grokbot owns the Onyx public website and SolidJS client reinvention. It should
work in studio packets, then implement one declared writer lane at a time. The
QA Test Studio must test the named candidate after every writer lane and must
retest the original reproduction before closing a defect. Grokbot also owns the
UI typecheck, lint, unit, browser, payload, and launch-packet work.

## Required packet

Every Grokbot studio or QA packet must include:

- task ID, candidate SHA, studio, bot owner, and exact paths;
- the user journey and the states exercised;
- source, test, browser, screenshot, or measurement evidence;
- expected versus actual behavior for every defect;
- severity, confidence, smallest safe change boundary, and retest status;
- unsupported claims rejected and any server contract that is genuinely proven;
- required commands and the next council decision.

## Boundaries

- Grokbot may edit only its declared UI writer paths in `/home/kain/onyx`.
- QA testers are read-only and may not grade their own unreviewed changes.
- No bot may edit client kernels (`src/lib/irc`, `store`, `e2ee`, `vault`, or
  `cadence-media`) through this organization.
- No bot may touch `/home/kain/uber`, `/home/kain/uber/.case`, dependencies,
  `out/`, deployment, GitHub, or external services. The `serverFeatures` bot is
  the sole read-only exception for `/home/kain/onyx-server`: it may inspect
  current source, docs, tests, and bounded runtime evidence, but may not edit,
  restart, deploy, or push anything there.
- All UI lanes consume the Server Feature Map and must label server-backed,
  client-only, unavailable, and unknown behavior. A server need is a
  source-backed handoff to Codex; it is not a Grokbot edit.
- Codex is not assigned UI review, UI implementation, or routine UI gates.
- No report, QA pass, build, or model statement is release authorization.

## Stop conditions

Stop and return the packet when the base SHA is stale, a path ownership conflict
appears, evidence is only synthetic, a protected client kernel is required, a
server capability is unproven, the server research lane would need a write, or
Legal isolation would be compromised.

END ONYX GROKBOT UI ORGANIZATION CONTRACT
