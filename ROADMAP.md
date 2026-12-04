# Onyx client roadmap

*Updated 2026-11-06.* The detailed plan and evidence live in
[`docs/elm-roadmap/`](docs/elm-roadmap/README.md); this page is the short
version. The July 2026 strategy document this file used to hold is in
[`docs/archive/ROADMAP-strategy-2026-07.md`](docs/archive/ROADMAP-strategy-2026-07.md).

## Where things stand

- **Shipped to eshmaki.me:** connect gate, five-destination shell, room header
  and details, grouped transcript, message menu, reactions, replies, edits,
  deletes, pins, search, media, inbox, voice calls, encrypted DMs, encrypted
  rooms, themes and Appearance, PWA with safe automatic updates, history on
  device, You > Advanced, and the public site built from real screenshots.
- **Tested:** elm-test 2895, runtime 385, Chromium mock 36, a 628-check
  Playwright audit (desktop, light, reduced motion, three phone profiles), 60
  ports smokes, deploy controller 122, foundation lab 4/4, encrypted-room lab
  8/8, live shell verification 42/42 (all at `d1025b7f`).
- **Formally accepted:** 4 of 53 roadmap packages (E00, E02, E03, E04).
  Acceptance needs receipts bound to a frozen source cut; most recent work has
  not been through that yet. "Implemented and tested" is not "accepted".

## Open work

Evidence and acceptance:

- Real-device cohorts: Safari, iOS and Android.
  The WebKit iPhone 13 emulation audit passed 123 checks, including the
  invite-to-chat flow and one- and two-tab app updates.
  [WebKit browser evidence](docs/elm-roadmap/README.md#session-2026-11-27--webkit-phone-audit-and-message-actions).
- The foundation, session, history, and encrypted-room labs ran against a
  build tied to the captured Onyx Server source. Foundation passed, and the
  one-node encrypted-room journey passed all ten stages with four browser
  contexts in Chromium and Firefox.
  Session gaps include three-node
  exact restore, two-node logical delivery, and deterministic fault injection.
  The history lab verifies Elm paging past a short reply and recovery from a
  labeled access refusal on real WSS.
  Archived search results open the exact message through a message-ID history
  request, verified over local WSS in Chromium and Firefox.
  The client can retry scoped throttles and requests that receive no response.
  History discovery also retries a labeled query once after a timeout.
  Real-server throttle handling still needs evidence. Equal-time continuation
  fails on the captured server build, which excludes older messages sharing
  the cursor timestamp.
  [Current local lab results](docs/elm-roadmap/README.md#session-2026-11-27--equal-time-history-boundary)
  [Archived search evidence](docs/elm-roadmap/README.md#session-2026-11-27--open-archived-search-results)
- Independent security review of device-trust review for encrypted rooms.
- Encrypted rooms above four members and cross-node encrypted rooms.
  The latest cross-node Firefox run reached five of eight stages. The
  founder's server completed its roster reply without listing the remote
  member.
  [Local evidence](docs/elm-roadmap/README.md#session-2026-11-27--four-member-encrypted-rooms).
- Stock Firefox passed real-server registration, history pagination, sign-in,
  exact attachment recovery, and explicitly authorized legacy attachment
  recovery after reauthentication. It also passed all ten stages of the
  four-browser encrypted-room journey on one node.
  [Firefox lab evidence](docs/elm-roadmap/README.md#session-2026-11-27--four-member-encrypted-rooms)

Performance:

- The retained transcript changes completed all five ingest and write
  cycles in both lanes. Emulated-mobile tasks over 200 ms fell from 13 to six,
  with a 357 ms peak. The 200 ms target remains open. In a separate emulated
  mobile search test, query-to-highlight p95 fell from 126 to 27 ms.
  [Transcript and search evidence](docs/elm-roadmap/README.md#session-2026-11-27--transcript-search-and-replay-costs)
- Two follow-up vault experiments were reverted after they increased mobile
  replay settlement and task duration in the full workload.
  [Vault replay results](docs/elm-roadmap/README.md#session-2026-11-27--vault-replay-experiments)
- An earlier paired run completed all five ingest and persistence cycles in
  each lane. Median persistence settlement fell from 2.00 to 1.54 seconds on
  desktop and from 5.56 to 3.91 seconds in mobile emulation. Desktop met all
  proposed thresholds in this run. Emulated-mobile tasks above 200 ms fell
  from 44 to 8, and the peak rose to 372 ms. That threshold remains open.
  [Paired comparison](docs/elm-roadmap/README.md#session-2026-11-27--atomic-history-retention-writes)
- A follow-up trace found mobile timer tasks that included vault-pump
  startup, plus a 301 ms render task. The follow-up candidates were
  reverted after slower mobile persistence.
  [Trace and replay results](docs/elm-roadmap/README.md#session-2026-11-27--history-snapshot-preparation)

Product gaps known in source:

- No localization layer.
- No operator dashboard.

Home offers a resume point for the last conversation, a separate list of
unread rooms, and a bulk catch-up action. The resume point survives a reload
after signing back in to the same account and network on that browser. Guest
resume points last for the current tab.
See the [Home verification entry](docs/elm-roadmap/README.md).

Browse rooms supports the extended room directory on confirmed IRCX
connections and falls back to LIST when needed.

Room Details shows server history access and AI consent in joined IRCX
rooms. Room operators can change these settings and see the server-confirmed
values.

The Members panel lets room moderators list, add, and remove IRCX access
rules. Changes follow the server's rank requirements.

The ordered package view is in
[`docs/elm-roadmap/prioritized-gaps.md`](docs/elm-roadmap/prioritized-gaps.md)
and the full ledger in
[`docs/elm-roadmap/acceptance-ledger.json`](docs/elm-roadmap/acceptance-ledger.json).

## Out of scope here

Daemon work belongs to the [Onyx Server](https://github.com/devinkbrown/onyx-server)
repository. Server-side gaps that limit the client are noted in the evidence
log when they're observed.
