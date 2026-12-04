# Elm roadmap evidence

Newest first. Formal acceptance is recorded only in
[`acceptance-ledger.json`](acceptance-ledger.json) (4 of 53 packages accepted:
E00, E02, E03, E04). Runs not bound to a frozen source cut promote nothing.

## Session 2026-12-04 — The #root community entrance

- The homepage opens an invite to `#root`. The directory uses the public
  room export for names and topics. The protocol reference has its own route.
  A first visit shows the confirmed room topic and opens the room's pins.
  The browser journey covers guest entry, a greeting, reconnect, and opening
  the first unread reply through Home.
- Room hosts can share an invite, set a purpose, pin a welcome, and publish
  or cancel a timed room event. Upcoming events appear in Home and in room
  details, where members can download a calendar entry. An isolated Chromium
  WSS test checked publish, calendar export, and confirmed cancellation from
  a second connection. The public event schedule still needs a host and date.
- Private reporting discloses the configured recipient and confirms only
  reports the server stored. An isolated Chromium WSS test signed in,
  submitted a note, and verified that the designated reviewer could read and
  resolve its receipt. The queue requires a staffed account on the live
  network. The [server reporting guide](https://github.com/devinkbrown/onyx-server/blob/main/docs/reference/protocol/community-reporting.md)
  covers configuration and review.
- Appearance presents the default dark look as Onyx, with Classic Onyx
  for the gold-accented look. Saved theme choices carry over.
- Password sign-in restores the saved session. New sends use the current
  runtime's request IDs so refreshing the page cannot collide with an
  existing message in the signed-in account's outbox.
- The checks passed 3,099 Elm cases, 545 runtime cases, 565 shared cases,
  249 port cases, 40 browser smoke cases, and 145 deployment controller
  cases. The browser audit passed 868 cases with 197 configured skips.
  Type checking and the website deployment dry run passed. Lint reported
  zero errors.

## Session 2026-11-28 — Attachment playback and compact conversations

- The unread jump has its own strip above the transcript. It focuses
  the unread divider and leaves room above it, so it can disappear once
  the divider is visible. On phones the room header omits the empty
  topic placeholder while keeping the member count and room details.
  The room and DM screenshot checks found no overflow or undersized
  visible controls at 320, 390, or 1,280 px.
  [Screenshots](/tmp/onyx-media-ui/screens/report.json)
- The picker stays in the document while open, then detaches on selection
  or cancel. The 10 MB file limit leaves headroom under the upload service's
  10 MiB multipart request limit. Protected conversations refuse plain
  attachments before upload and keep the draft. The isolated service
  returned HTTP 200 for a 10,000,000-byte file and HTTP 413 for an
  11,000,000-byte file.
- A locally isolated copy of the real upload service accepted the
  selected PNG from desktop Chromium, mobile Chromium, and mobile WebKit.
  The test checked the stored bytes, one echoed attachment, image decoding,
  and the in-conversation viewer.
  [Upload service browser runs](/tmp/onyx-media-ui/native-upload.log)
- A generated clip played inline in desktop Chromium and Firefox and
  in mobile Chromium. The Linux WebKit test browser rejected its WebM
  and MP4 clips both in Onyx and in a standalone video element. Onyx
  offered its attachment link after the failure. Native iPhone video
  playback remains unverified. Chromium's local microphone check
  sampled a fake input signal on desktop and in phone emulation.
  [Inline video](/tmp/onyx-media-ui/playback-final.log)
  [Standalone WebKit check](/tmp/onyx-media-ui/playback-native.log)
  [Microphone check](/tmp/onyx-media-ui/soundcheck.log)
- The previously deployed build failed the connected-picker and unread
  layout checks. The updated build passed both along with 18 related
  browser checks, the 38 browser smoke tests, both typechecks, lint with
  zero errors, all 3,080 Elm tests, 538 runtime tests, and 248 port checks.
  The broader Chromium audit ran on the same UI and bridge before the
  protected-room guard and finished with 862 passed and 197 skipped.
  [Baseline failures](/tmp/onyx-media-ui/baseline/elm-audit/results.json)
  [Updated cross-browser checks](/tmp/onyx-media-ui/protected-cross/elm-audit/results.json)
  [Broader Chromium audit](/tmp/onyx-media-ui/full-audit.log)

## Session 2026-11-28 — Page history across equal timestamps

- The server resolves a message ID to its timestamp and position in the
  retained room history. `BEFORE`, `AFTER`, bounded `LATEST`, `BETWEEN`,
  and `AROUND` keep that position when distinguishing messages stamped in
  the same millisecond. Timestamp-only bounds keep their timestamp
  semantics.
- All 26 history storage tests passed in Debug and ReleaseSafe. The
  regression covers equal-time neighbors on both sides of a cursor,
  reverse ranges, ring wrap, and a redacted cursor. The daemon regression
  seeds three messages at the same timestamp and checks five selectors
  over a real connection.
  [Storage tests](/tmp/onyx-exact-history/unit.log)
  [Protocol regression](/tmp/onyx-exact-history/deterministic.log)
- The source-bound optimized two-node lab passed all six equal-time wire
  assertions, 101 ordinary history assertions, and four browser journeys.
  Its daemon build preceded the addition of the deterministic test. The
  separate history rate-limit trigger remains unavailable.
  [Two-node receipt](/tmp/onyx-exact-history/history.json)
- All 19 selected Debug CHATHISTORY tests passed after the regression
  was added. On the released client, a separate four-run emulated-phone
  probe delivered 500 guest messages in groups of 20. Native loopback
  WebSocket peaks were 151 and 165 ms. The mock socket peaks were 151
  and 159 ms. The full authenticated mobile replay still exceeds the
  proposed 200 ms limit.
  [Debug protocol gate](/tmp/onyx-exact-history/chathistory-final.log)
  [Transport probe](/tmp/onyx-exact-history/transport-probe.log)

## Session 2026-11-28 — Recover missed chat after an empty history page

- **Check for newer messages** refreshes the latest history when the
  transcript has no server-identified row, even after an empty history
  reply. With an identified row, the request uses the newest server
  message by timestamp. Pending sends and rows without a message ID
  cannot advance that cursor. The old build failed the browser regression
  before sending a second request. The new build recovered both missed
  messages and kept the unconfirmed local send queued.
  [Baseline browser](/tmp/onyx-history-catch-up/baseline-browser.log)
  [Candidate browser](/tmp/onyx-history-catch-up/candidate-browser.log)
- Renaming a room carries recent message IDs with its transcript. The
  regression sends an already displayed ID to the new name and then a
  fresh ID. It checks that the original body appears once and the fresh
  message is admitted even when the destination key had stale IDs.
  [Baseline Elm](/tmp/onyx-history-catch-up/rename-baseline.log)
  [Candidate Elm](/tmp/onyx-history-catch-up/rename-candidate.log)
- The release build passed both typechecks, lint with zero errors,
  3,079 Elm tests, 538 runtime tests, 561 shared tests, 246 port checks,
  38 mock browser checks, and 143 deploy-controller checks. The two-node
  history lab passed four browser journeys and all 101 ordinary wire
  assertions. The server still omits one message at the equal-timestamp
  boundary, and the deterministic rate-limit trigger remains unavailable.
  [Mock browser gate](/tmp/onyx-finish-release/mock.log)
  [History lab receipt](/tmp/onyx-finish-release/history.json)
- All twelve targeted desktop and mobile checks passed across Chromium,
  Firefox, and WebKit. The first live verification found that the deploy
  script rewrote the Appearance document after Elm computed its checksum.
  The deploy script now preserves Elm's route documents and checks every
  shell asset before touching the live tree. All 145 controller checks
  passed, and the corrected release publicly verified all 42 shell assets
  for build `635a9370fc5eae2bdd1d15652668793a`.
  [Cross-browser audit](/tmp/onyx-finish-release/audit-artifacts/elm-audit/results.json)
  [Deploy controller](/tmp/onyx-finish-release/deploy-controller-final.log)
  [Live verification](/tmp/onyx-finish-release/live-verification-final.log)

## Session 2026-11-28 — Reduce work per incoming chat row

- The mobile trace completed and recorded three frames over 200 ms in
  the two marked replay cycles. The longest render frame took 288 ms,
  with 261 ms in Elm's callback. Two other frames spent most of their
  time in browser layout and painting. Two roughly 400 ms timer tasks
  originated from timers registered during DevTools evaluation. The
  application callback resolved to Elm's outgoing-port scheduler and
  accounted for under 10 ms of each timer. The rest is unassigned.
  [Phase trace](/tmp/onyx-replay-hotpath/current/phases.json)
  [Long task breakdown](/tmp/onyx-replay-hotpath/current/long-tasks.json)
- A source-mapped profile of the staged build showed repeated Elm model
  copies during delivery. The row insert now updates channel storage,
  message sequence, and row ownership in one copy. The transcript,
  notifications, and topic read tracking reuse the parsed message
  identity, time, and topic. Equal and older receipt stamps reuse the
  current clock value.
  [Browser profile stacks](/tmp/onyx-replay-hotpath/current/burst-stacks.txt)
- In four alternating Chromium runs with 4× CPU throttling, 500 messages
  produced 50 ingress dispatches per run. Time inside the Elm ingress
  port was 2.23 and 2.29 s on the baseline and 1.69 and 1.82 s on the
  candidate. Port p95 fell from 73–74 to 54–59 ms, and the median time for
  a cohort's last message to appear fell from 402–404 to 328–359 ms.
  Tail appearance p95 ranged from 662–764 ms on the baseline and
  654–666 ms on the candidate. All four runs observed identical DOM row
  counts and stayed aligned at the latest message across a resize.
  [Alternating browser observations](/tmp/onyx-replay-hotpath/fold-comparison.log)
- Elm compiled and all 3,076 Elm tests passed, including three PONGs
  with advancing, equal, and older receipt stamps. Both typechecks, lint
  with zero errors, 538 runtime tests, 246 port checks, and 37 mock browser
  checks passed. The mock suite served the same compiled app bytes.
  [Mock browser gate](/tmp/onyx-replay-hotpath/mock-gate.log)
- The paired full replay validated the baseline and completed ten
  transcript checkpoints and all five durable writes in each lane.
  Desktop peaked at 102 ms, down from 223 ms in this baseline run.
  Mobile tasks over 200 ms fell from eight to six, while the longest
  task rose from 443 to 450 ms and input p95 rose from 65 to 74 ms.
  Mobile retained heap grew 9.42%, below the 10% threshold in this run.
  The proposed 200 ms mobile long-task threshold remains open.
  [Paired replay receipt](/tmp/onyx-replay-hotpath/paired.json)
  [Comparison](/tmp/onyx-replay-hotpath/paired-summary.jsonl)

## Session 2026-11-28 — Reduce transcript row moves during live bursts

- A new conversation opens with the default 120-row tail. Live batches
  keep its first visible row until up to 24 additional rows fill the
  overlap, then advance the window. Readers who have scrolled back
  keep that room's expanded window as new rows arrive. Explicit search,
  unread navigation, history pages, and returning to latest retain their
  own window rules.
- In a 400-message room at 4× CPU throttling, both baseline runs made
  1,800 row insertions and 1,800 row removals across fifteen ten-message
  batches. Both candidate runs made 700 of each, with up to 140 rows
  mounted during those batches. All runs began with 120 rows and stayed
  at the latest message through the burst and a desktop resize.
  [Alternating browser observations](/tmp/onyx-thread-tail/dom.log)
- All twelve focused browser checks passed across Chromium, Firefox,
  and WebKit, including reading position and archived search. The Elm
  regression covers the initial tail, the 144-row limit, trimming while
  following, preserving the expanded window while reading earlier, and
  returning to latest. All 42 staged shell assets verified.
  [Focused browser checks](/tmp/onyx-thread-tail/cross/elm-audit/results.json)
  [Focused Elm tests](/tmp/onyx-thread-tail/elm-focused.log)
- The matched v4 replay observations completed all five cycles and
  durable writes in each lane. On emulated mobile, the peak fell from
  419 to 353 ms, tasks over 200 ms fell from eight to six, and median
  persistence settlement fell from 5.09 to 3.96 seconds. The typing
  sample rose from 51 to 68 ms p95. The 200 ms task target remains
  open. Desktop peaked at 105 ms and met the measured thresholds.
  The 63 files used for browser verification and replay matched.
  [Replay receipt](/tmp/onyx-thread-tail/v4-tail.json)
  [Sequential comparison](/tmp/onyx-thread-tail/comparison.log)
- Both typechecks, lint with zero errors, 3,076 Elm tests, 538 runtime
  tests, 246 port checks, and 37 mock browser checks passed. The two-node
  local server passed all four foundation cases. The room and DM
  screenshots reported no issues at 320, 390, and 1280 px.
  [Foundation receipt](/tmp/onyx-thread-tail/foundation.json)
  [Screenshot report](/tmp/onyx-thread-tail/screens/report.json)
- The first audit process was terminated before it produced a final
  report. The isolated rerun passed 850 checks with 197 skipped and
  no failures.
  [Full audit rerun](/tmp/onyx-thread-tail/audit/elm-audit/results.json)
- The isolated typing probe opened the same loaded 400-message room
  on both staged builds and recorded 100 inputs per build at 4× CPU
  throttling. P95 was 49 ms on the baseline and 53 ms on the candidate,
  a smaller difference than the typing sample in the full replay
  workload.
  [Alternating typing observations](/tmp/onyx-thread-tail/typing.log)

## Session 2026-11-28 — Measure replay checkpoints in the browser

- A trace of the previous benchmark captured timer tasks of 422 and
  356 ms that were scheduled during DevTools evaluation. It also
  captured a 336 ms animation frame with 312 ms in Elm's callback.
  The trace completed, and the direct runner reached result collection,
  where it failed because the output file did not exist. A direct run
  now creates its JSONL receipt and appends subsequent observations.
  [Long tasks](/tmp/onyx-replay-attribution/long-tasks.json)
  [Timer origins](/tmp/onyx-replay-attribution/timers.json)
- The benchmark now arms a transcript observer before each cohort and
  checks for a unique exact marker at the tail under the 10-second
  browser deadline. The runner uses a new comparison version. The
  updated baseline observed all ten checkpoints and completed all five
  persistence cycles in each lane on the byte-identical audited build.
  Desktop peaked at 103 ms and measured 10.37% retained heap growth
  against the 10% target. Mobile peaked at 419 ms with eight tasks over
  200 ms and a 5.09-second median settlement.
  [Measurement method](performance-methodology.md)
  [Baseline receipt](/tmp/onyx-replay-attribution/v4-baseline.json)
- A storage-only prototype pipelined reads during pruning. The median
  replacement went from 163 to 203 ms, and the median insert went from
  147 to 199 ms. The prototype was discarded.
  [Pruning observations](/tmp/onyx-replay-attribution/prune-browser.log)
- Increasing write batches from 128 to 200 rows lowered median
  1,000-row snapshot time from 1.88 to 1.53 seconds, while the peak
  task rose from 81 to 119 ms. In a second direct comparison, pacing
  the 200-row transaction across browser tasks lowered median snapshot
  time from 1.81 to 1.68 seconds. Its longest write task was 76 ms
  versus 73 ms in the corresponding baseline. All runs retained the
  most recent 400 rows.
  [Write size](/tmp/onyx-replay-attribution/put-size.log)
  [Paced writes](/tmp/onyx-replay-attribution/segmented-put.log)
- The full paced-write run preserved all five durable cycles in both
  browser lanes. Desktop median settlement fell from 2.00 to 1.23
  seconds. Mobile median settlement fell from 5.09 to 4.80 seconds,
  while input p95 rose from 51 to 62 ms, tasks over 200 ms rose from
  8 to 29, and the peak rose from 419 to 473 ms. The paced-write
  change and its regression test were removed. The runtime files
  match the updated baseline hashes.
  [Paced replay receipt](/tmp/onyx-replay-attribution/v4-paced.json)
  [Sequential comparison](/tmp/onyx-replay-attribution/v4-comparison.log)
- A marked trace of the restored build placed all three captured tasks
  above 200 ms before the final persistence wait for their cycle. The
  two timer tasks measured 356 and 362 ms and were scheduled during
  DevTools evaluation. The 305 ms animation frame spent 282 ms in
  Elm's callback while the second cohort was arriving. No task above
  200 ms was recorded during either marked final persistence wait.
  The phase marks do not rule out background writes during ingestion.
  [Marked trace summary](/tmp/onyx-replay-attribution/final-trace.log)
- The direct trace run created its receipt and recorded all ten mobile
  checkpoints and five durable cycles. The restored source matches
  the updated baseline digest. Typechecks, lint with zero errors,
  3,075 Elm tests, 538 runtime tests, 246 port checks, 37 mock browser
  checks, and three performance fixture tests passed.
  [Direct diagnostic receipt](/tmp/onyx-replay-attribution/v4-trace/result.jsonl)

## Session 2026-11-28 — Keep the same message in view while reading earlier

- A phone transcript reading earlier keeps a visible message at its
  viewport position as newer messages come in. It tracks the first few
  visible messages so the next one can take over if the first leaves the
  render window. It checks the saved position again when the pane or
  transcript resizes. Returning to the latest message releases the saved
  position and the resize observer.
- The browser regression failed on the previous build in Chromium,
  Firefox, and WebKit. On the fix, all twelve repeats passed across the
  same engines. The check delivered three ten-message bursts and expanded
  a rendered row to simulate a late media resize. The same message stayed
  within two pixels of its saved offset. **Back to latest** returned to
  the newest message.
  [Baseline failures](/tmp/onyx-reader-anchor-baseline-final/elm-audit/results.json)
  [Repeated browser regression](/tmp/onyx-reader-anchor-repeat/elm-audit/results.json)
- The latest-message view made zero repeated style reads across 15
  incoming batches in both before and after Chromium runs at 4× CPU
  throttling. All four runs stayed at the tail and resized to desktop.
  [Tail-follow probe](/tmp/onyx-reader-anchor-tail-style.log)
- Both typechecks, lint with zero errors, 3,075 Elm tests, 538 runtime
  tests, 246 port checks, and 37 mock browser checks passed. The port
  regression covers a retired anchor, a delayed automatic scroll event,
  and resize observer cleanup. The keepalive smoke test now advances
  a controlled clock through the idle and timeout boundaries after a
  real-timer failure under concurrent browser load.
  [Port gate rerun](/tmp/onyx-reader-anchor-final-ports-rerun.log)
- Twelve focused browser checks also passed on the final staged build.
  Room and DM screenshots at 320, 390, and 1280 px reported no issues,
  and all 42 shell assets verified.
  [Focused staged audit](/tmp/onyx-reader-anchor-final-cross/elm-audit/results.json)
  [Screenshot report](/tmp/onyx-reader-anchor-final-screens/report.json)
- All four foundation cases passed against the two-node local server.
  [Foundation receipt](/tmp/onyx-reader-anchor-foundation.json)
- The full desktop and phone audit passed 850 checks with 197 skipped.
  [Full browser audit](/tmp/onyx-reader-anchor-final-audit/elm-audit/results.json)

## Session 2026-11-28 — Avoid repeated mobile transcript layout reads

- A transcript following the newest message in a reversed layout stays
  at scroll position zero as rows arrive. The browser bridge skips repeat
  tail measurements there and checks again after a scroll, viewport resize,
  or explicit reveal. It continues to check whether the unread divider is
  visible. A port regression covers appends, a near-tail reader movement,
  and a resize into the normal desktop layout.
- In a 400-message room at 4× CPU throttling, each baseline run read the
  transcript's computed style 15 times over 15 batches of 10 incoming
  messages. Both prototype runs made zero reads. All four runs followed
  the latest message and landed at the desktop tail after resizing.
  [Alternating browser observations](/tmp/onyx-replay-scroll-browser.log)
- Firefox and emulated iPhone WebKit also followed incoming messages,
  stayed away from the tail when scrolled farther back, and correctly
  reached the desktop tail after a resize. A separate test closer to
  the tail reproduced an unintended jump during a ten-message batch
  in both engines on the baseline and candidate.
  [Cross-engine scroll checks](/tmp/onyx-replay-scroll-browser-cross-verified.log)
  [Earlier-reader offsets](/tmp/onyx-replay-scroll-earlier-anchor.log)
- In WebKit, disabling native scroll anchoring held the numeric offset
  through that burst. The message at the same viewport position still
  changed from row 552 to row 564. Preserving the reader's message
  requires more than keeping the offset.
  [Viewport anchor probe](/tmp/onyx-replay-scroll-anchor-row.log)
- The fresh full-replay baseline passed desktop with a 104 ms peak task.
  Its mobile run missed the 10-second assertion for the 1,000th message of
  the second cycle. The follow-up DOM snapshot already showed that message
  at the tail. The run gives no mobile replay comparison.
  [Replay receipt](/tmp/onyx-replay-scroll-baseline.json)
  [Timeout diagnostic](/tmp/onyx-replay-scroll-baseline.log)
- The optimized build completed all five replay and persistence cycles
  in desktop and mobile Chromium. Desktop peaked at 97 ms and met the
  thresholds. Mobile input p95 was 50 ms and retained heap grew 1.9%.
  Mobile replay still exceeded the 200 ms target, with eight tasks above
  it and a peak of 432 ms. The audit and replay stages had identical
  bytes. The observed source change was limited to the scroll bridge and
  its smoke test.
  [Optimized replay receipt](/tmp/onyx-replay-scroll-candidate.json)
- Both typechecks, lint with zero errors, 3,075 Elm tests, 538 runtime
  tests, 245 port checks, and 37 mock browser checks passed. Eight targeted
  Firefox and emulated iPhone WebKit checks passed. Room and DM snapshots
  at 320, 390, and 1280 px reported no issues. All 42 shell assets verified.
  [Targeted browser results](/tmp/onyx-replay-scroll-cross/elm-audit/results.json)
  [Viewport screenshots](/tmp/onyx-replay-scroll-screens/report.json)
- The full desktop and phone audit passed 844 checks with 197 skipped.
  [Full browser audit](/tmp/onyx-replay-scroll-audit/elm-audit/results.json)

## Session 2026-11-28 — Identify the server in connection settings

- Connection settings show the transport's server address. A custom
  server's IRC network name is shown as **Reported network** once it
  advertises one. The address excludes the URL path and query. A disconnected
  custom server's previous network name is hidden, and registered Onyx nodes
  retain their Onyx label.
- The custom-server notice is visible on the sign-in screen before the
  socket opens. Sign-in copy refers to the account on that server.
  The mock wire advertised `NETWORK=Neighborhood`. The dialog previously
  showed Onyx and now shows `fable-audit.test` and Neighborhood.
  [Before](/tmp/onyx-custom-network-label-probe.log)
  [After](/tmp/onyx-network-label-final-probe.log)
- Twelve sign-in and connection checks passed across desktop and phone
  Chromium, Firefox, and emulated iPhone WebKit. Screenshots cover
  320, 390, and 1280 px. All 42 staged shell assets verified.
  [Focused browser results](/tmp/onyx-network-label-cross-audit/elm-audit/results.json)
  [320 px screenshot](/tmp/onyx-network-label-final-screens/gate-signin-320x568.png)
- Both typechecks, lint with zero errors, 3,075 Elm tests, 538 runtime
  tests, 244 port checks, and 37 mock browser checks passed.
  The two-node local-server lab passed all four foundation cases.
  [Foundation receipt](/tmp/onyx-network-label-foundation.json)
- The full desktop and phone audit passed 844 checks with 197 skipped.
  [Full browser audit](/tmp/onyx-network-label-final-audit/elm-audit/results.json)
- The latest staged build kept the search latency gain. In the
  400-message room at 4× CPU throttling, input-to-highlight p95 was
  31 ms versus 138 ms on the earlier baseline. Two baseline runs
  bracketed two staged-build runs, with 24 samples per build.
  [Search benchmark](/tmp/onyx-network-label-latest-search.log)

## Session 2026-11-28 — Review clearing retained drafts

- Clearing retained drafts after reconnect now shows the number of drafts
  affected across this tab's conversations and requires a second action.
  The review focuses **Keep drafts**. Canceling keeps the draft text,
  and a confirmed clear returns focus to the composer. Navigation and
  editing close the review.
- A reconnect journey created drafts in two rooms and verified cancellation,
  confirmation, and focus in Chromium, Firefox, and emulated iPhone WebKit.
  Both confirmation buttons fit at 320 × 568 and measured 44 px in height.
  [Reconnect journey](/tmp/onyx-draft-scope-focus/elm-audit/results.json)
  [320 px screenshot](/tmp/onyx-draft-scope-320.png)
- Both typechecks, lint with zero errors, 3,074 Elm tests, 538 runtime
  tests, 244 port checks, and 37 mock browser checks passed. All 42 staged
  shell assets verified. All 14 CI-selected WebKit checks and eight
  browser stress cases passed locally.
  The full desktop and phone audit passed 838 checks with 197 skipped.
  [Desktop and phone audit](/tmp/onyx-draft-scope-audit/elm-audit/results.json)
  [WebKit CI selection](/tmp/onyx-draft-scope-webkit-ci/elm-audit/results.json)
  [Browser stress receipt](/tmp/onyx-draft-scope-stress.json)
- A separate connection-settings probe found that a custom endpoint
  advertised `NETWORK=Neighborhood` while the dialog displayed Onyx.
  [Connection label probe](/tmp/onyx-custom-network-label-probe.log)

## Session 2026-11-28 — Search on short phone screens

- When search is open on a short phone screen, the transcript uses the
  composer's space. Search keeps an active composer or schedule dialog
  usable during a resize. Closing search restores the draft and returns
  focus to the Search button. The transcript's skip control, Reply, Edit,
  and Quote open the composer directly from search.
- Previous, Next, and Close sit beside the query. The selected message has
  a visible outline, and the floating unread jump leaves the match text
  clear in the compact layout. Saved, device, and archived search controls
  remain available by scrolling the panel.
- At 320 × 568 with an unsent draft, transcript height rose from 13 to
  191 px. The whole 122 px selected row was visible. At 568 × 320 the
  transcript had 99 px and the regression verified the match text and
  search controls. At 844 × 390 the transcript grew from 20 to 168 px
  and showed the full selected row. The 390 × 844 probe measured the
  same transcript height as before.
  [Baseline regression](/tmp/onyx-short-search-baseline/elm-audit/results.json)
  [Geometry observations](/tmp/onyx-short-search-complete-geometry.log)
  [320 px screenshot](/tmp/onyx-short-search-320x568.png)
  [Schedule dialog resize check](/tmp/onyx-short-search-complete-dialog.log)
  [Forced-colors outline](/tmp/onyx-short-search-complete-forced.log)
- The 20 targeted browser checks passed across Chromium, Firefox, and
  WebKit. The 13 CI-selected WebKit checks also passed locally. The
  default gates passed 3,074 Elm tests, 538 runtime tests, 244 port
  checks, and 37 mock browser checks, plus both typechecks and lint with
  zero errors. All 42 staged shell assets verified.
  [Targeted browser checks](/tmp/onyx-short-search-handoff-focus/elm-audit/results.json)
  [WebKit CI selection](/tmp/onyx-short-search-handoff-webkit-ci/elm-audit/results.json)
- The desktop and phone audit passed 831 checks with 197 skipped. One
  Chromium check failed because its relative-time fixture contained no
  messages from today near midnight. With a same-day message in the
  fixture, the check passed in desktop and phone Chromium.
  [Full audit](/tmp/onyx-short-search-handoff-audit/elm-audit/results.json)
  [Corrected separator check](/tmp/onyx-short-search-separator-rerun/elm-audit/results.json)
- The separate browser stress run passed all eight mock cases, including
  a draft surviving an IndexedDB quota failure and same-profile account
  isolation for device history and pending sends.
  [Stress receipt](/tmp/onyx-short-search-stress.json)

## Session 2026-11-27 — Open archived search results

- Selecting an archived search result opens its exact message. If the row
  is already loaded, Onyx focuses it immediately. Otherwise Onyx requests
  `CHATHISTORY AROUND` by message ID and keeps search open until the
  selected row arrives. A missing result or refused request leaves search
  open for retry. Changing the query retires the selection.
- The mock browser test opens an archived result that shares its timestamp
  with a neighboring message. It retries an empty history reply, focuses
  the selected row, and preserves an unsent draft.
- Chromium and Firefox both passed the new browser journey over WSS against
  the build-proven two-node local server. The selected message was outside
  the first history page, and the browser loaded its context and focused
  it. Both labs passed the three other browser cases and 101 raw history
  assertions. Equal-time continuation still failed, and the rate-limit
  test lacked a deterministic trigger.
  [Chromium receipt](/tmp/onyx-archive-verified-history.json)
  [Firefox receipt](/tmp/onyx-archive-firefox-history.json)
- Both typechecks, lint with zero errors, 3,073 Elm tests, 538 runtime tests,
  561 root tests, 244 port checks, and 37 mock browser checks passed.
  The default desktop and phone audit passed 826 checks with 197 skipped.
  The focused mock journey passed in stock Firefox and emulated iPhone
  WebKit. All 42 staged shell assets verified.
  [Desktop and phone audit](/tmp/onyx-archive-verified-audit/elm-audit/results.json)
  [Cross-engine browser checks](/tmp/onyx-archive-verified-cross/elm-audit/results.json)

## Session 2026-11-27 — Keyboard message search

- Chromium reproduced an empty composer after pressing Ctrl+F with an
  unsent message. The shortcut now opens or refocuses message search
  with the draft and query intact. The browser retains its find shortcut
  on public pages and at the connect gate.
  [Baseline reproduction](/tmp/onyx-ime-baseline/elm-audit/results.json)
- Enter and Shift+Enter move through matches with focus in the search
  field. The transcript scrolls to the highlighted row, including system
  events. Escape inside the panel returns focus to the conversation's
  Search button when available. Search shortcuts leave composition
  confirmation and cancellation keys to the input method.
  [Cross-engine regression](/tmp/onyx-ime-cross-engine/elm-audit/results.json)
  [Chromium composition probe](/tmp/onyx-ime-native-probe.log)
- Both typechecks, lint with zero errors, 3,072 Elm tests, 538 runtime
  tests, 244 port checks, and 37 mock browser checks passed. All 42 staged
  shell assets verified. The desktop and phone audit passed 820 checks
  with 197 skipped across the default profiles. All 12 CI-selected
  WebKit checks passed locally.
  [Desktop and phone audit](/tmp/onyx-ime-audit/elm-audit/results.json)
  [WebKit CI selection](/tmp/onyx-ime-webkit-ci/elm-audit/results.json)
- The search panel fit horizontally at 320, 390, and 1280 px. With a
  two-line unsent draft and its session-only storage notice at 320 × 568,
  the transcript had 13 px of height and showed 2 px of the highlighted
  row. The same match was fully visible at 390 × 844 and 1280 × 800.
  These measurements informed the short-screen search change above.
  [Viewport measurements](/tmp/onyx-ime-search-geometry.log)
  [320 px screenshot](/tmp/onyx-ime-search-320.png)
- A later CSS probe gave the transcript 191 px at 320 × 568 by using
  the composer space while search was open. The full 122 px match was
  visible, and Escape restored the draft and returned focus to Search.
  [Short-viewport prototype measurements](/tmp/onyx-search-short-screen-probe.log)
- A mock-server probe confirmed a reproducible archived-result navigation
  gap. Onyx received and displayed a result, then closed search when the
  result was clicked. The click sent no history request and the archived
  message was absent from the transcript.
  [Archived-result probe](/tmp/onyx-archived-click-probe.log)

## Session 2026-11-27 — Vault replay experiments

- Batching record ID digests reduced desktop median write settlement from
  1.55 to 1.32 seconds. In mobile emulation it increased median settlement
  from 4.21 to 4.55 seconds and peak task duration from 357 to 371 ms. The
  batching change was reverted.
  [Replay receipt](/tmp/onyx-vault-hash-candidate.json)
- An IndexedDB count before pruning avoided the cursor for replacements at
  the 400-message cap when expiry was disabled. In Chromium at 4× CPU
  throttling, median write time for 100 replacements fell from 164 to 66 ms
  across 20 samples per build. Median write time for 50 fresh inserts over
  the cap rose from 148 to 158 ms across 12 samples per build.
  [IndexedDB observations](/tmp/onyx-vault-count-browser.log)
- The full count-before-pruning replay run completed all five durable
  cycles per lane on the same host and methodology as the transcript run.
  Desktop median settlement moved from 1.55 to 1.52 seconds. Mobile median
  settlement rose from 4.21 to 4.60 seconds, the peak task rose from 357 to
  424 ms, and tasks over 200 ms went from six to seven. The vault change was
  reverted. Both vault files match the transcript run's source hashes.
  [Transcript receipt](/tmp/onyx-mobile-render-candidate.json)
  [Count-before-pruning receipt](/tmp/onyx-vault-count-candidate.json)
- Verification after reverting both experiments passed both typechecks,
  lint with zero errors, 3,071 Elm tests, 538 runtime tests, 242 port checks,
  and 37 mock browser checks. The local-server lab passed all three browser
  cases and 101 raw history assertions. It reproduced the equal-timestamp
  paging failure, and the rate-limit case lacked a deterministic trigger.
  [Local-server receipt](/tmp/onyx-vault-final-history.json)

## Session 2026-11-27 — Transcript search and replay costs

- Elm looks up a history landing when a reveal is due. The transcript
  shares one search selection across its row highlights, and adjacent
  rows in the same UTC minute reuse their local calendar date. A view
  regression covers messages in the same minute and at local midnight.
- In a 400-message room at 4× CPU throttling, the time from entering a
  query to highlighting the matching transcript row fell from 126 to
  27 ms at p95. Two baseline runs bracketed two candidate runs, with
  24 samples per build.
  [Search observations](/tmp/onyx-mobile-search-paired.log)
- Sequential full replay runs on the same host and methodology completed
  all five ingest and durable write cycles per lane. On mobile emulation,
  the peak fell from 423 to 357 ms, tasks over 200 ms fell from 13 to six,
  input p95 fell from 92 to 61 ms, and median persistence settlement fell
  from 4.40 to 4.21 seconds. The proposed 200 ms peak remains open.
  Desktop peaked at 101 ms and met the proposed thresholds in this run.
  [Baseline receipt](/tmp/onyx-mobile-render-baseline.json)
  [Candidate receipt](/tmp/onyx-mobile-render-candidate.json)
- The push deadline test now waits for the simulated timer to register
  before firing it. The initial runtime run timed out under parallel browser
  load. The rerun passed all 538 tests, with the production bundle unchanged.
  [Runtime rerun](/tmp/onyx-mobile-render-runtime-final.log)
- A Firefox section-link focus failure reproduced on both the baseline and
  transcript candidate. About and Stats now use native navigation for their
  in-page links, as the skip links already do. The final build passed all
  sixteen Firefox repeats. Keyboard activation moved focus and updated the
  fragment for all nine links in Chromium, Firefox, and WebKit.
  [Baseline repeat](/tmp/onyx-mobile-render-anchor-baseline/elm-audit/results.json)
  [Firefox fix repeat](/tmp/onyx-mobile-render-focus-repeat/elm-audit/results.json)
  [Cross-engine keyboard check](/tmp/onyx-mobile-render-focus-all.log)
- One pointer check in the broad Firefox run still missed its link. A probe
  captured a click landing on a `div` and leaving the URL unchanged. The
  Stats audit now waits for the feed to settle before clicking. The full
  Firefox rerun passed 122 checks with 45 skipped, and the updated section
  link check passed in the six Chromium profiles and WebKit.
  [Pointer probe](/tmp/onyx-mobile-render-pointer-probe.log)
  [Firefox rerun](/tmp/onyx-mobile-render-focus-firefox-final/elm-audit/results.json)
  [Other section-link reruns](/tmp/onyx-mobile-render-focus-other-repeat/elm-audit/results.json)
- Final verification covered 1,060 passing browser cases with 285 skipped
  across the full runs and reruns. All eleven CI-selected WebKit cases
  passed locally. Typechecks, lint, 3,071 Elm tests, 242 port checks, and 37
  mock browser checks passed. Room and DM screenshots at 320, 390, and
  1280 px reported no layout issues. All 42 staged shell assets verified.
  [Original Chromium and Firefox run](/tmp/onyx-mobile-render-focus-other/elm-audit/results.json)
  [Full WebKit run](/tmp/onyx-mobile-render-focus-webkit/elm-audit/results.json)
  [CI selector](/tmp/onyx-mobile-render-focus-ci/elm-audit/results.json)

## Session 2026-11-27 — Invite entry on narrow screens

- The invite page shows the room once, followed by the name field and Join
  button. The optional sender, topic, and room access note follow the form.
  A roomless link explains the fallback and labels its primary action
  **Open Onyx**. Share metadata and the room handoff use the existing links.
- At 320 × 568 in Chromium the bottom edge of Join moved from about 589 px
  to 359 px for `#root` and from about 818 px to 487 px for a long room name.
  WebKit also showed the full action with no horizontal overflow. The audit
  covers the long room, preserved context, and the roomless route to `/app/`.
  [Before](/tmp/onyx-invite-before.png)
  [After in Chromium](/tmp/onyx-invite-after-chromium.png)
  [After in WebKit](/tmp/onyx-invite-after-webkit.png)
- An invalid name is announced after submit and linked to the focused
  field. Editing clears the error. The invite journey checks the field's
  accessible description and then continues through nick refusal, retry,
  chat, reconnect, and history.
- The browser audit passed 1,060 cases with 285 skipped and zero failures
  or flaky results. Typechecks, lint, 3,070 Elm tests, 538 runtime tests,
  242 port checks, and 37 mock browser checks passed. The ten CI-selected
  WebKit cases passed locally.
  [WebKit audit](/tmp/onyx-invite-audit-webkit/elm-audit/results.json)
  [Chromium and Firefox audit](/tmp/onyx-invite-audit-other/elm-audit/results.json)
  [CI selector](/tmp/onyx-invite-ci/elm-audit/results.json)
- The final rebuild changed only the clipboard failure text and generated
  build metadata. All ten invite checks passed on that rebuild. Blocking
  clipboard access confirmed the error was announced and Join stayed enabled
  in Chromium, Firefox, and WebKit. All 42 staged shell assets verified.
  [Staged file comparison](/tmp/onyx-invite-copy-artifacts.log)
  [Invite rerun](/tmp/onyx-invite-copy-focused/elm-audit/results.json)
  [Clipboard probe](/tmp/onyx-invite-copy-browser.log)

## Session 2026-11-27 — WebKit phone audit and message actions

- The WebKit 26.4 phone profile reproduced a missing-glyph square in
  the transcript's message-actions button. The button now uses Onyx's
  existing three-dot icon and retains its accessible name. The browser
  audit checks that the icon has a rendered mask.
  [Before](/tmp/onyx-webkit-iphone-screens/room.png)
  [After](/tmp/onyx-webkit-iphone-screens/room-after.png)
  [Forced-colors rendering](/tmp/onyx-webkit-iphone-screens/room-forced-colors.png)
- The opt-in audit uses the iPhone 13 viewport and Playwright touch events.
  The guest journey taps Join, Send, and the room navigation controls.
  CI includes that journey, skip links, message actions, inbox-to-message
  focus, and one- and two-tab worker updates. Physical-device testing
  remains open.
- A repeat run reproduced delayed focus after activating the landing skip
  link in seven of sixteen cases. The focus trace measured approximately
  four to five seconds between the fragment change and Elm's focus call.
  Native fragment navigation focused the destination in all 12 probes
  and is now used by the public and app skip links. The rebuilt client
  passed all 16 repeats under the same eight-worker load.
  [Reproduction](/tmp/onyx-webkit-skip-repeat/elm-audit/results.json)
  [Elm focus trace](/tmp/onyx-webkit-skip-probe.log)
  [Native focus probe](/tmp/onyx-webkit-native-skip-probe.log)
  [Rebuilt-client repeat](/tmp/onyx-webkit-native-repeat/elm-audit/results.json)
- Inbox focus waits for the exact message row to receive focus and enter
  the viewport. The phone profile exercises rail label reveal through
  keyboard focus. The forced-colors checks still verify rendered colors
  and borders and record the missing `forced-color-adjust` CSS property
  on this WebKit build.
- The final WebKit run passed 123 cases with 43 skipped and zero failures
  or flaky results. The Chromium and stock Firefox matrix passed 928 cases
  with 242 skipped and zero failures or flaky results. All nine CI-selected
  cases passed locally. Typechecks, lint, 3,070 Elm tests, 538 runtime tests,
  242 port checks, and 37 mock browser checks passed. The staged worker
  envelope matched all 42 assets.
  [WebKit report](/tmp/onyx-webkit-native-webkit/elm-audit/results.json)
  [Chromium and Firefox report](/tmp/onyx-webkit-native-other/elm-audit/results.json)
  [Local run of the CI selector](/tmp/onyx-webkit-native-ci/elm-audit/results.json)
  [Screenshot report](/tmp/onyx-webkit-native-screens/report.json)

## Session 2026-11-27 — Stock Firefox browser audit

- An empty page reproduced the stackless Firefox BiDi permission error
  from Playwright preloads and DOM snapshots. A page script throwing the
  same message carried a source frame. The Firefox audit retains
  failure actions and screenshots, records the exact stackless preload
  error as a driver annotation, and still checks for application errors.
  [Blank-page probe](/tmp/onyx-firefox-no-app-probe.log)
  [Page-error provenance probe](/tmp/onyx-firefox-error-provenance.log)
- Stock Firefox uses native dark-mode preferences and a separate
  forced-colors profile. The continuation-row check follows the
  browser's actual hover media query. The forced-colors checks assert
  that the media query is active before measuring styles.
- The one- and two-tab worker update cases use a native TLS WebSocket
  with the existing mock IRC replies. All four targeted cases passed
  across Chromium and Firefox, covering draft protection, activation,
  reconnection, and the new build ID after reload.
  [Cross-browser worker checks](/tmp/onyx-firefox-verified-worker/elm-audit/results.json)
- Typechecks, lint, 3,070 Elm tests, 538 runtime tests, 561 shared tests,
  242 port checks, and 37 mock browser checks passed.
- The combined browser audit passed 928 cases with 242 skipped and zero
  failures or flaky results. Stock Firefox passed 119 cases and its native
  forced-colors profile passed both checks. The report records the known
  BiDi preload diagnostic on 36 Firefox cases.
  [Combined browser audit](/tmp/onyx-firefox-verified-audit/elm-audit/results.json)

## Session 2026-11-27 — Single-line drafts surrounded by blank lines

- A plain chat draft with one nonblank line now sends as an ordinary
  PRIVMSG. Content-line spaces are preserved, and the wire plan uses
  the ordinary labeled response when it is available. Extra blank
  lines around the message are omitted on the wire.
- The signed-in foundation browser negotiated multiline, sent one
  labeled PRIVMSG for a padded draft, then cleared its queued marker
  and persisted server acceptance when the held echo was released.
  The same case still exercised a native batch for a draft with two
  nonblank lines. All four local foundation cases passed.
  [Foundation receipt](/tmp/onyx-padded-send-foundation-verified.json)
- Typechecks, lint, 3,070 Elm tests, 538 runtime tests, 561 shared
  tests, 242 port checks, nine lab receipt tests, and 37 mock browser
  checks passed. Home and room screenshots reported no issues at
  390px and 1280px.
  [Screenshot report](/tmp/onyx-padded-send-screens/report.json)
- The Chromium and emulated-phone audit passed 807 checks with 197
  profile-specific skips.
  [Browser audit](/tmp/onyx-padded-send-audit/elm-audit/results.json)

## Session 2026-11-27 — Delivery status for negotiated multiline sends

- Onyx Server routes inbound multiline batches before labeled-response
  capture. In the local lab it echoed each line with its own message ID,
  without a label linking the echo to the original batch.
- Onyx still sends native multiline batches. Once every frame has been
  handed to the socket, the client records delivery as unknown and warns
  before the user sends it again. The transcript shows the server's echoes
  without a duplicate queued row. A partial handoff keeps the draft, and
  a later result preserves newer typing.
- The same outcome reaches the conversation when the outbox sends a
  batch after reconnect. The reducer handles either order of the queue
  result and the outbox dispatch result. Fully admitted batches remain
  ineligible for replay and use the journal's existing retention window.
- Typechecks, lint, 3,069 Elm tests, 538 runtime tests, 561 shared
  tests, 242 port checks, nine lab receipt tests, and 37 mock browser
  checks passed. The four foundation cases passed on local Onyx Server.
  The authenticated case verified one native batch, one transcript row
  per echo, and the unknown outcome in both IndexedDB and the composer.
  Home and room screenshots reported no issues at 390px and 1280px.
  [Foundation receipt](/tmp/onyx-multiline-verified-foundation.json)
  [Screenshot report](/tmp/onyx-multiline-verified-screens/report.json)
- The Chromium and emulated-phone audit passed 807 checks with 197
  profile-specific skips. The public keyboard test waits for the page
  content before sending Tab, and the 35-page width sweep has enough
  time to finish under parallel load.
  [Browser audit](/tmp/onyx-multiline-verified-audit/elm-audit/results.json)

## Session 2026-11-27 — Server rejection in the delivery journal

- The runtime settles an ordinary labeled chat send on a matching server
  refusal, including when it arrives in a labeled response batch. The
  client clears the queued row and shows “Message not delivered.” If
  rejection arrives before the queue result, the composer keeps the draft.
  An authenticated rejection is terminal, so the journal cannot retry it.
- The runtime retains bounded correlation for up to five additional
  minutes after the 30-second response window. A send whose independently
  labeled parts have mixed outcomes stays unresolved. Negotiated outbound
  multiline batches still lack a runtime server-outcome correlation.
- The source-bound Onyx Server foundation passed all four cases. In the
  authenticated browser case a room-membership change caused a real
  labeled rejection, which was committed to IndexedDB and shown in the
  app. Chromium and Firefox also passed the mock browser test that
  delivered a batched rejection after a real 31-second delay.
  [Foundation receipt](/tmp/onyx-journal-runtime-foundation.json)
- Typechecks, lint, 3,068 Elm tests, 535 runtime tests, 561 shared tests,
  242 port checks, nine lab receipt tests, and 37 mock browser checks
  passed. Home and room screenshots reported no issues at 390px and
  1280px.
  [Screenshot report](/tmp/onyx-journal-runtime-screens/report.json)
- The Chromium and emulated-phone audit passed 807 checks, with 197
  profile-specific skips.
  [Browser audit](/tmp/onyx-journal-runtime-audit/elm-audit/results.json)

## Session 2026-11-27 — Late rejections for Elm labeled sends

- An Elm-managed send can now move from “Delivery outcome unknown” to
  “Message not delivered” when a matching rejection arrives on the same
  connection. The client handles both direct and batched replies, clears
  the provisional rows, and emits no retry. The correlation checks cover
  the command, any room or recipient named in a PRIVMSG failure, and the
  current connection and owner.
- Typechecks, lint, 3,068 Elm tests, 532 runtime tests, 241 port
  smokes, and 36 mock browser checks passed. The source-bound foundation
  browser and wire cases passed. The Home and room screenshots reported
  no issues at 390px and 1280px.
  [Foundation receipt](/tmp/onyx-send-rejection-foundation.json)
  [Screenshot report](/tmp/onyx-send-rejection-screens-verified/report.json)
- The browser audit recorded 864 passes, 242 skips, and 64 failures.
  The Chromium width check timed out and passed on its own. Firefox
  recorded 63 failures. Nine targeted checks on the prior build reproduced
  the Firefox failure types, including permission errors, row height,
  color handling, and service-worker updates.
  [Full audit](/tmp/onyx-send-rejection-audit/elm-audit/results.json)
  [Chromium width rerun](/tmp/onyx-send-rejection-audit-route-recheck/elm-audit/results.json)
- Journal-managed sends use the runtime acceptance registry. Its late
  rejection path still needs work. The PRIVMSG arm handles matching echoes
  and bypasses the labeled failure check, and its label expires after 30 seconds.

## Session 2026-11-27 — Unread counts after a read-marker update

- Read-marker and history rebuilds apply the same delivery and notification
  filters used for live chat. System rows, pending sends, ignored senders,
  and muted direct messages stay out of unread counts. Mentions-only rooms
  count matching messages, and out-of-order rows use the oldest qualifying
  timestamp for the unread divider.
- Elm tests cover sender exclusions, muted rooms and DMs, highlight
  keywords, system rows, and the divider. Typechecks, lint, 3,065 Elm tests,
  532 runtime tests, 241 port smokes, and 36 mock browser checks passed.
  Ordinary local history passed 101 wire assertions and three browser
  checks. Equal-time continuation still fails on the server.
  [History receipt](/tmp/onyx-unread-rebuild-history-verified.json)
- The mentions-only regression passed in all seven browser profiles.
  The full audit passed 807 checks with 197 profile-specific skips. Home
  and Rooms screenshots reported no issues at 390px and 1280px.
  [Browser audit](/tmp/onyx-unread-rebuild-audit/elm-audit/results.json)

## Session 2026-11-27 — Opening a conversation and delayed history

- Opening a room or DM, or using `/read`, records the newest loaded
  incoming message as the read position. A later history reply can
  surface unread messages beyond that point. The guest room position
  uses the same message boundary.
- A visit can be saved independently of a read position. An empty room
  can appear in Continue reading after sign-in, and reopening with no
  loaded messages preserves a previously saved read position.
- The source-bound foundation lab passed all four cases, including Home
  resume after signing back in. Normal history again passed 101 wire
  assertions and all three browser checks. The server's equal-time
  continuation case still fails.
  [Foundation receipt](/tmp/onyx-open-read-foundation.json)
  [History receipt](/tmp/onyx-open-read-history.json)
- Typechecks, lint, 3,063 Elm tests, 532 runtime tests, 241 port smokes,
  and 36 mock browser checks passed. The full audit passed 792 checks
  with 197 profile-specific skips. Its seven failures in the new replay
  test passed after narrowing the message selector, and the public-route
  width check passed on an isolated rerun after timing out in the full
  run. Home and room screenshots reported no issues at 390px and 1280px.
  [Full audit](/tmp/onyx-open-read-audit/elm-audit/results.json)
  [Replay rerun](/tmp/onyx-open-read-audit-recheck/elm-audit/results.json)
  [Width rerun](/tmp/onyx-open-read-route-recheck/elm-audit/results.json)

## Session 2026-11-27 — Home catch-up and delayed history

- Home's **Mark all caught up** marks each conversation through the newest
  incoming message already loaded in that conversation. A local send or
  system row cannot move that boundary. A later history reply can still
  surface unread messages beyond it, even when their timestamps precede the
  click.
- Elm checks the resulting MARKREAD timestamp, out-of-order delivery and
  the unread count after replay. All seven browser audit profiles exercised
  the same sequence through Home. Ordinary local history passed all 101 wire
  assertions and three browser checks. The equal-time failure still
  reproduces on the server.
  [History receipt](/tmp/onyx-bulk-read-history.json)
- Typechecks, lint, 3,062 Elm tests, 532 runtime tests, 241 port smokes, and
  36 mock browser checks passed. The full audit passed 793 checks with 197
  profile-specific skips. Home screenshot reports had no issues at 390px
  and 1280px.
  [Browser audit](/tmp/onyx-catch-up-audit/elm-audit/results.json)

## Session 2026-11-27 — Reading during a pending marker lookup

- A new read position can be sent while a lookup or older write is pending.
  The runtime tracks the newest write per conversation and requires the server
  marker to reach that timestamp. Duplicate or older write attempts leave the
  newest entry intact. A failed replacement send preserves earlier tracking.
- The runtime integration tests covered unset, timed-out, and pending
  lookups, late replies, and a socket send failure. Typechecks, lint,
  532 runtime tests, 3,061 Elm tests, 241 port smokes, and 36 mock browser
  checks passed. Normal local history passed all 101 wire assertions and three
  browser checks. The known equal-time continuation failure still reproduces.
  [History receipt](/tmp/onyx-marker-supersession-history.json)

## Session 2026-11-27 — Read-marker retries

- An unset server reply now completes a pending read-marker lookup. A
  silent lookup stops blocking new writes after its 15-second deadline.
  The runtime still admits only one live request per conversation and keeps
  a pending write intact when an older timestamp or unset reply arrives.
- Both runtime integration tests sent a follow-up write and verified its
  valid reply was persisted as confirmed. Typechecks, lint, 531 runtime
  tests, 3,061 Elm tests, 241 port smokes, and 36 mock browser checks passed.
  Ordinary local-server history passed all 101 wire assertions and three
  browser checks. The equal-time server failure still reproduces.
  [History receipt](/tmp/onyx-marker-recovery-history.json)

## Session 2026-11-27 — Local and confirmed read positions

- Opening a conversation records where this device read. The confirmed
  position only advances from a valid server marker or the current runtime
  owner's accepted anchor. A delayed confirmation can update the confirmed
  position without making locally read messages unread again.
- A malformed marker leaves the room and Inbox counts intact. Elm coverage
  checks the marker, the unread boundary, and current-owner and sequence guards.
  The browser regression confirmed an Inbox mention remained unread across
  all seven Chromium desktop and phone profiles.
- Typechecks, lint, 3,061 Elm tests, 529 runtime tests, 241 port smokes, and
  36 mock browser checks passed. Normal local-server history passed all 101
  wire assertions and three browser checks. The equal-time omission still
  reproduces in the server.
  The full audit passed 779 checks with 197 profile-specific skips. Its seven
  failures came from the first version of the new Inbox test, which expected
  an unread count in a Home row that displays mentions. All seven passed
  with the corrected selector. Inbox screenshots had no reported issues at
  390px and 1280px.
  [History receipt](/tmp/onyx-read-authority-history.json)
  [Full audit](/tmp/onyx-read-authority-audit/elm-audit/results.json)
  [Inbox regression](/tmp/onyx-read-authority-audit-recheck/elm-audit/results.json)

## Session 2026-11-27 — Equal-time history boundary

- The local lab now verifies an equal-time boundary from server replay.
  It confirms distinct message IDs at the same timestamp, verifies the
  truncated first page, then asks for the next page using its last message ID.
  Both runs omitted the other message at the cursor timestamp. The raw case
  passed two of three assertions on node A in both topologies.
  [Two-node receipt](/tmp/onyx-history-ties-chromium.json)
  [Three-node receipt](/tmp/onyx-history-ties-firefox.json)
- Onyx Server resolves the message-ID selector to a timestamp. Lotus then
  skips every row at or after that timestamp. Complete continuation needs
  the server to use the cursor's exact row position within the timestamp tie.
- Ordinary history still passed 101 wire assertions and all three browser
  checks in Chromium and Firefox. The rate-limit trigger remains unavailable.
  Typechecks, lint, 3,059 Elm tests, 529 runtime tests, 253 Node checks, and
  36 mock browser checks passed.

## Session 2026-11-27 — History discovery recovery

- History discovery releases a request after 30 seconds without a reply or
  without the end of an open response batch. Incomplete batches leave the
  last completed sweep and the conversation list intact.
- When the server supports labeled standard replies, Onyx retries a timed-out
  discovery once with a fresh label. Late openings and refusals from the first
  request leave the retry alone. On a legacy connection, discovery resumes at
  the next registration on a fresh connection.
- Chromium and stock Firefox observed matching discovery labels on real WSS
  and passed the three browser history checks and 101 raw wire assertions.
  Elm tests covered silent and unfinished responses. Typechecks, lint, 3,059
  Elm tests, 529 runtime tests, 241 port smokes, and 36 mock Chromium checks
  passed. Real-server throttling and equal-time pagination remain unverified.
  [Chromium receipt](/tmp/onyx-history-discovery-chromium.json)
  [Firefox receipt](/tmp/onyx-history-discovery-firefox.json)

## Session 2026-11-27 — History request timeout

- Conversation history requests that receive no opening batch or matching
  refusal release their loading state after 30 seconds. The active conversation
  shows a timeout and keeps the cursor available for a manual retry.
- Elm tests exercise the deadline, an unfinished late labeled batch during a
  retry, and unlabeled replies after an earlier request times out. On a legacy
  connection, valid rows still merge, but an empty page cannot establish
  exhaustion for that target until the connection is replaced.
- At 390px, the mock browser waited 30 seconds for a withheld response, saw
  the timeout, retried the same cursor, and loaded the next older page.
- Chromium and stock Firefox each passed the three browser history checks and
  all 101 ordinary wire assertions against the captured Onyx Server build.
  Real-server throttle and equal-time cases remain blocked.
  [Chromium receipt](/tmp/onyx-history-watchdog-chromium.json)
  [Firefox receipt](/tmp/onyx-history-watchdog-firefox.json)
- Typechecks, lint, 3,057 Elm tests, 529 runtime tests, 241 port smokes, and
  36 mock browser checks passed. The UI audit passed 778 checks with 197
  profile-specific skips. The public-route width test timed out during page
  navigation and passed on an isolated rerun. Room screenshot reports
  contained no issues at 390px and 1280px.
  [Full audit](/tmp/onyx-history-watchdog-audit/elm-audit/results.json)
  [Isolated rerun](/tmp/onyx-history-watchdog-audit-recheck/elm-audit/results.json)

## Session 2026-11-27 — History refusal recovery

- On servers with labeled standard replies, tracked history requests now
  carry a per-request label. A targetless refusal clears the matching
  loader and preserves the conversation and cursor. Late replies with a
  retired label cannot settle a retry. Unlabeled targetless refusals still
  lack a way to identify the failed conversation.
- Chromium and stock Firefox passed all three browser checks and all
  101 wire assertions against the captured Onyx Server build. In a joined
  room with operator-only history, a guest could send a live message,
  receive the history denial, and use the history control again. The raw
  check verified the server echoed the label on a denial without a target.
  Real-server throttle and equal-time cases remain blocked.
  [Chromium receipt](/tmp/onyx-history-refusal-chromium.json)
  [Firefox receipt](/tmp/onyx-history-refusal-firefox.json)
- Typechecks and lint passed with zero lint errors. The gates passed 3,055
  Elm tests, 529 runtime tests, 253 Node checks, 36 mock browser checks, and
  779 UI audit checks with 197 profile-specific skips. Room screenshot
  checks reported no issues at 390px and 1280px.
  [UI audit report](/tmp/onyx-history-refusal-audit/elm-audit/results.json)

## Session 2026-11-27 — Retrying throttled history

- Elm releases the matching request when a target-scoped history rate limit
  arrives as WARN or FAIL. The conversation keeps its messages and cursor.
  The active conversation shows a warning and can retry on demand.
- Chromium at 390px and 1280px exercised the warning through the mock WebSocket
  and confirmed that a second click sends the same message ID and loads the
  older page. An Elm test covers both reply kinds, concurrent target
  isolation, and a reply without a target.
- Against a build tied to the local Onyx Server source, Chromium and stock
  Firefox each passed both history browser checks and all 101 wire assertions.
  The real-server throttle and equal-time cases remain blocked on
  deterministic triggers.
  [Chromium receipt](/tmp/onyx-history-retry-local.json)
  [Firefox receipt](/tmp/onyx-history-retry-local-firefox.json)
- Typechecks and lint passed with zero lint errors. The gates passed 3,054
  Elm tests, 529 runtime tests, 241 port smokes, 36 mock Chromium checks, and
  779 UI audit checks (197 profile-specific skips). The room screenshot
  checks reported no issues at 390px and 1280px.
  [UI audit report](/tmp/onyx-history-retry-audit/elm-audit/results.json)

## Session 2026-11-27 — Four-member encrypted rooms

- Chromium 156.0.8078.79 and Firefox 151.0.3 each passed all ten stages
  against a build tied to the local Onyx Server source. The fourth member
  joined, enrolled, and reviewed peer devices before its first checkpoint.
  All four contexts installed the rotated key, and all three recipients
  decrypted the founder's ciphertext.
  [Chromium receipt](/tmp/onyx-four-member-confirmed-chromium.json)
  [Firefox receipt](/tmp/onyx-four-member-confirmed-firefox.json)
- After the founder removed the first member's device, that device
  received the next epoch's ciphertext without rendering the message. Both
  retained members installed the new key, decrypted the message, and sent
  encrypted replies that the founder could read.
- Firefox reproduced the cross-node failure after five of eight stages.
  The founder's server completed its NAMES reply without listing the
  remote member.
  [Cross-node receipt](/tmp/onyx-four-member-change-firefox-line3.json)
- Local Playwright artifacts use each lab run's private scratch directory.
  Typechecks, lint, 3,053 Elm tests, 529 runtime tests, 253 Node checks,
  and 36 mock Chromium tests passed.

## Session 2026-11-27 — Encrypted rooms in Firefox

- The encrypted-room lab now runs on stock Firefox over native WSS.
  Its observer forwards only public fixture frames needed by assertions
  and counts authentication, credentials and encrypted control frames.
- Firefox 151.0.3 passed all nine stages on node A with three browser
  contexts. It verified ciphertext delivery and decryption, initial
  device review, and key rotation after device removal. Chromium passed
  the same one-node journey.
  [Firefox receipt](/tmp/onyx-group-confirmed-firefox-two.json)
  [Chromium receipt](/tmp/onyx-group-chromium-two.json)
- In the three-node Firefox run, the first five stages passed. The founder
  sent NAMES and saw the end of the server's reply, but the roster lacked
  the remote member. Member bootstrap failed and the two later stages
  were blocked. [Cross-node receipt](/tmp/onyx-group-confirmed-firefox-line3.json)
- The lab typecheck now resolves shared runtime imports. Lab tests,
  runtime and root typechecks, lint, 3,053 Elm tests, 529 runtime tests,
  253 Node checks, and 36 mock Chromium tests passed.

## Session 2026-11-27 — Legacy attachment recovery

- A local legacy credential can create a new attachment from saved session
  state. Advanced explains that behavior and offers **Continue with a new
  attachment**. Automatic recovery skips local legacy credentials, and
  the runtime blocks a resume with one until the user authorizes it.
- Firefox connected to the source-bound local server, remembered a legacy
  credential, reconnected, and signed in again. The browser observed zero
  resume commands before the choice, one resume after it, a legacy
  attachment confirmation, and one settled room message.
  Firefox also passed exact recovery, and Chromium passed all four
  foundation cases.
  [Legacy Firefox](/tmp/onyx-attachment-consent-firefox-logical.json)
  [Exact Firefox](/tmp/onyx-attachment-consent-firefox-exact.json)
  [Chromium foundation](/tmp/onyx-attachment-consent-chromium.json)
- Elm passed 3,053 tests, runtime passed 529, Node smokes and lab tests
  passed 253, and mock Chromium passed 36. Typechecks and lint passed.
  Advanced screenshots at 320, 390, and 1280 px reported no layout issues.
  The Chromium audit passed 779 checks and skipped 197.

## Session 2026-11-27 — Saved attachment recovery in Firefox

- In Advanced, **List saved attachments** now opens the active account's
  recovery credentials and exposes the restore and forget controls.
  Browser attachment intents have a separate list. The runtime test
  verifies that the credential list exposes metadata and opaque references.
- With exact credential issuance enabled, Firefox 151.0.3 signed in,
  remembered and listed the credential, reconnected after the socket closed,
  signed in again, and received the server's recovery confirmation. Its
  room message settled as one transcript row. The source-bound logical
  foundation run also passed Firefox sign-in and delivery.
  [Exact receipt](/tmp/onyx-firefox-foundation-exact-verified.json)
  [Logical receipt](/tmp/onyx-firefox-foundation-logical-verified.json)
- A legacy logical recovery trial sent a resume request but did not reach
  the expected recovery confirmation. The logical foundation result
  covers sign-in and delivery. Chromium passed all four foundation cases.
  [Legacy recovery trial](/tmp/onyx-firefox-recovery-list-logical.json)
  [Chromium foundation](/tmp/onyx-saved-attachments-chromium.json)
- Elm passed 3,053 tests, runtime passed 529, Node passed 253, and mock
  Chromium passed 36. Typechecks and lint passed. Advanced screenshots at
  320, 390, and 1280 px reported no layout issues. The Chromium audit
  passed 779 checks and skipped 197.

## Session 2026-11-27 — Firefox against the local server

- The lab can select stock Firefox and records the browser version in its
  receipt. Firefox history uses native connections. The staged site's
  Content Security Policy limits connections to its own origin and the
  designated loopback WSS endpoint.
- Initial Firefox runs timed out with Playwright network interception.
  Native networking restored registration and rendering. The history case
  observes just the seeded room's requests and replies through the native
  socket because BiDi did not expose its frames to Playwright.
- Firefox 151.0.3 passed registration and real-server pagination, including
  all 80 fixture messages and both message-ID continuations. Chromium also
  passed the history and foundation labs after the harness changes.
  [Firefox history](/tmp/onyx-firefox-history-verified.json)
  [Chromium history](/tmp/onyx-firefox-work-chromium-history.json)
  [Chromium foundation](/tmp/onyx-firefox-work-chromium-foundation.json)
- Elm passed 3,052 tests, runtime passed 529, Node smokes and lab tests
  passed 253, and mock Chromium passed 36. Both typechecks, a strict
  typecheck of the lab browser files, and lint passed.

## Session 2026-11-27 — Paging past short history replies

- The local real-server browser test reproduced a missing-page bug. The
  daemon selected 50 history entries and sent 47 chat rows after filtering
  playback events. Elm marked the conversation exhausted and hid the
  older-history control.
- Nonempty history pages keep the control available. A complete empty
  response to a locally owned LATEST or BEFORE request ends older paging.
  The transcript now says “No earlier messages to show.”
- The browser lab verifies the actual WSS LATEST and BEFORE requests,
  message-ID continuation, all 80 fixture messages in order, and the
  empty continuation. The source-bound two- and three-node-topology labs
  each passed browser registration and pagination on node A, plus
  101 raw wire assertions. Rate-limit denial and equal-time pagination
  remain blocked.
  [Two-node receipt](/tmp/onyx-real-browser-history-fixed.json)
  [Three-node receipt](/tmp/onyx-real-browser-history-line3.json)
- Elm passed 3,052 tests, runtime passed 529, Node smokes and lab tests
  passed 253, and mock Chromium passed 36. Both typechecks passed and lint
  reported zero errors with 142 warnings. Room screenshots at 320, 390,
  and 1280 px reported no layout issues.
- The Chromium audit reran against the same staged build after the first
  process was terminated. It passed 779 checks and skipped 197.

## Session 2026-11-27 — History snapshot preparation

- The previous build's mobile trace captured 352 ms and 399 ms timer
  tasks that included vault-pump startup, plus a 301 ms frame task
  with 279 ms in Elm's animation callback. These diagnostic samples
  used tracing and relaxed guards.
  [Chromium timeline](/tmp/onyx-vault-mobile-trace/mobile.json)
- The candidate canonicalized each target spelling once per history snapshot
  and shared the validated message identity between admission and normalization.
  The runtime test covered case aliases, equal IDs in different conversations,
  and distinct local and wire IDs.
- The paired candidate also suppressed the vault receipt that schedules
  an Elm render. The bridge was restored after the mobile repeat.
- For the paired candidate, Elm passed 3,052 tests, runtime passed 529,
  Node smokes and lab tests passed 254, and mock Chromium passed 36. Both
  typechecks passed and lint reported zero errors with 142 warnings.
- The source-bound history lab passed registration and 101 wire assertions.
  Rate-limit denial and equal-time pagination remain blocked in that suite.
  [History receipt](/tmp/onyx-vault-prep-history.json)
- Both builds completed all five ingest and durable write cycles per lane.
  Desktop peaked at 86 ms, down from 100 ms, and median persistence
  settlement fell from 1.55 to 1.46 seconds. Desktop met all proposed thresholds.
- At 4× mobile CPU throttling, the peak fell from 378 to 318 ms, tasks above
  200 ms increased from six to seven, and median persistence settlement
  increased from 3.83 to 4.45 seconds. Candidate input p95 was 55.5 ms,
  and retained heap grew 0.7%. [Paired receipt](/tmp/onyx-vault-prep-paired.json)
- A mobile repeat of the same stage settled in a median 4.51 seconds
  and peaked at 374 ms. All five writes were durable.
  [Repeat observations](/tmp/onyx-vault-prep-mobile-repeat/results.jsonl)
- Restoring the receipt and measuring only the runtime change gave a
  4.29-second median settlement, a 355 ms peak, and five durable writes.
  The snapshot change was also reverted. The bounded performance source
  digest matches the prior atomic-retention build.
  [Isolated runtime observations](/tmp/onyx-vault-prep-only-mobile/results.jsonl)

## Session 2026-11-27 — Atomic history retention writes

- History writes now read and update the retention record, store the
  projected rows, and prune the target in one transaction. A batch
  reads metadata once per target. The write retains the newest stored
  expiry cutoff across concurrent writes and clock rollback.
- A regression test changes live policy after the metadata read. The
  transaction rolls back the rows and the proposed expiry cutoff. The
  existing concurrent-write, count-cap, and expiry coverage also passed.
- Elm passed 3,052 tests, runtime passed 529, Node smokes and lab tests
  passed 253, and mock Chromium passed 36. Both typechecks passed and lint
  reported zero errors with 142 warnings.
- The source-bound local-server history run passed browser registration and
  101 wire assertions. Rate-limit denial and equal-time pagination still
  require deterministic server triggers. [History receipt](/tmp/onyx-vault-atomic-history.json)
- Both builds completed every ingest and durable write cycle in the paired
  run. Median persistence settlement fell from 2.00 to 1.54 seconds on
  desktop and from 5.56 to 3.91 seconds at 4× mobile CPU throttling.
- On desktop, the peak task fell from 248 to 108 ms and the candidate met
  every proposed threshold in this run. In mobile emulation, tasks above
  200 ms fell from 44 to 8, while the peak rose from 344 to 372 ms.
  Candidate input p95 was 36.3 ms on desktop and 58.9 ms in mobile emulation.
  Retained-heap growth was 0.7% and −7.3%, respectively.
  [Paired receipt](/tmp/onyx-vault-atomic-paired.json)

## Session 2026-11-27 — Render work for closed room panels

- The mobile trace of the previous candidate captured a 286 ms frame
  task, including 262 ms in Elm's animation-frame callback. It also
  captured IndexedDB transaction completion tasks from 204 to 254 ms.
  The trace finished before the diagnostic run's receipt step failed to
  open its output file. [Chromium timeline](/tmp/onyx-current-mobile-trace/mobile.json)
- The transcript computes topic summaries and unread badges once for the
  filter bar and forum. Unlabelled messages require no topic records.
  With no named topics, the transcript skips unread projection.
- While Room Details is closed, Onyx skips its topic controls and
  facepile. In an open panel, the facepile reuses its rendering while
  the room name and membership stay the same.
- Both builds completed every ingest and persistence cycle in the paired
  run. At 4× mobile CPU throttling, the maximum task fell from 372 to
  315 ms, tasks above 200 ms fell from 67 to 38, and input p95 fell from
  70.6 to 45.4 ms.
- Four desktop candidate cycles peaked at 59–66 ms. A fifth hit 244 ms,
  against the paired baseline maximum of 77 ms. The desktop and mobile
  long-task checks remain open. Candidate retained-heap growth was 0.4%
  on desktop and −7.5% on emulated mobile, within the 10% target.
  [Paired receipt](/tmp/onyx-topic-render-paired.json)
- An isolated desktop repeat served the same candidate stage. It peaked at
  190 ms and recorded 11.5% retained-heap growth. Both samples remain in
  the evidence. [Repeat observations](/tmp/onyx-topic-render-desktop-repeat/results.jsonl)
- Elm passed 3,052 tests, runtime passed 529, and Node smokes and lab tests
  passed 253. Typechecks and lint passed. Mock Chromium passed 36, and the
  real-server foundation passed four cases. Room and Details screenshot
  checks passed at 320, 390, and 1280 px.
  [Foundation receipt](/tmp/onyx-topic-render-foundation.json)
- The Chromium audit passed 779 checks and skipped 197.

## Session 2026-11-27 — Transcript window and unread layout

- The transcript keeps the newest-first buffer in place and orders only
  the visible window. Its preceding row still defines the first day
  divider. The incoming-message announcement reads the newest eligible
  row without reversing the buffer twice.
- Mutation callbacks share one unread-divider geometry check per animation
  frame. The scroll still follows only while the reader stays at the
  tail. A latest jump that leaves scroll position unchanged still updates
  divider visibility.
- Both builds completed all five ingest and durable persistence cycles per
  lane. Paired peak tasks were 92 → 86 ms on desktop and 340 → 344 ms at
  4× mobile CPU throttling. Candidate input p95 was 35.8 ms on desktop and
  50.2 ms on emulated mobile.
- Candidate mobile retained-heap growth was 5.8%. Desktop growth was
  24.9% against the 10% target. The candidate's final desktop sample was
  18.85 MB and the baseline's was 18.95 MB. The baseline's third desktop
  sample was 18.71 MB and the candidate's was 15.09 MB, which changes the
  growth comparison. The desktop growth and mobile long-task checks remain
  open. [Paired receipt](/tmp/onyx-tail-paired.json)
- Elm passed 3,052 tests, runtime passed 529, and Node smokes and lab tests
  passed 253. Both typechecks and lint passed. Mock Chromium passed 36.
  The Chromium audit passed 779 checks and skipped 197. Room and DM
  screenshots passed the layout checks at 320, 390, and 1280 px.

## Session 2026-11-27 — Manage room access rules

- Room moderators can load, add, and remove access rules from Members.
  The panel offers the levels the viewer's current rank can manage and
  requires a review step before removing a rule.
- A full server snapshot populates the list. A separate snapshot prevents
  a filtered console listing from replacing the panel's full list. Writes
  wait for server confirmation, using labels on connections that support
  them.
- Permanent and timed rules are supported. Duplicate additions prompt the
  moderator to remove the existing rule before recreating it.
- The foundation lab passed all four cases, including rule loading, timed
  deny creation, and reviewed removal at 390 px. Browser assertions covered
  focus during review and after confirmation, plus horizontal fit.
  Receipt `/tmp/onyx-access-desk-final-foundation.json`.
- Elm passed 3,051 tests, runtime passed 529, Node smokes and lab tests
  passed 251, and mock Chromium passed 36. Both typechecks and lint passed.
  The Chromium audit passed 779 checks and skipped 197. The access panel
  screenshot sweep found no horizontal overflow or undersized visible
  controls at 320, 390, and 1280 px.

## Session 2026-11-27 — Confirm raw room policy deletions

- Raw IRCX deletes and clears update Room Details after a matching server
  reply. The client matches the request label, room, recipient, and server.
  It handles both direct replies and labeled-response batches.
- Deletion replies clear the relevant cached policies without marking a room
  property snapshot complete in Elm or in the private runtime. Refused and
  expired requests preserve the displayed values.
- The local foundation flow covers both delete forms and CLEAR, and checks
  that the signed-in browser updates the controls without rejoining. All
  four foundation cases and all nine same-node encrypted-room cases passed.
  Receipts `/tmp/onyx-policy-delete-verified-foundation.json` and
  `/tmp/onyx-policy-delete-verified-group.json`.
- Elm passed 3,050 tests, runtime passed 529, Node smokes and lab tests
  passed 251, and mock Chromium passed 36. Both typechecks and lint passed.
- Immediate refresh for raw deletes uses the negotiated
  `labeled-response` capability.

## Session 2026-11-27 — Room history access and AI consent

- Room Details shows the confirmed history policy and effective AI consent.
  Joined room operators can change them. The UI commits values from server
  replies and reports refusals or timeouts.
- History access uses `history-policy` with `public`, `members`, and `opers`.
  AI consent uses the three independent `no-ai`, `local-only`, and
  `server-ai-ok` flags. The displayed summary follows server precedence.
- Elm tests cover operator gating, offline edits, unrelated replies,
  refusal, timeout, matching confirmation, and policy refresh after room
  rename. The property registry keeps differently cased UTF-8 room names
  distinct under the server's ASCII case mapping.
- The foundation lab passed all four cases. The signed-in Chromium browser
  used Room Details at 390 px to set history access and toggle all three AI
  flags. It observed the matching `818` replies and verified the displayed
  precedence. Receipt `/tmp/onyx-room-policy-foundation-reviewed.json`.
- The three-member encrypted-room regression passed all nine stages on one
  node. Receipt `/tmp/onyx-room-policy-group.json`.
- Elm passed 3,049 tests, runtime passed 529, Node smokes and lab tests
  passed 251, and mock Chromium passed 36. Runtime and root typechecks and
  lint passed. The Chromium audit passed 778 checks and skipped 197. The
  public route width sweep hit its time limit in parallel and passed its
  isolated rerun against the same staged build.

## Session 2026-11-27 — Three-member encrypted rooms

- Members can review a device fingerprint before receiving their first room
  key. Removing a device requires an installed room key.
- An explicit room-key rotation confirms an owner-bound, one-time plan.
  The plan shows the room and next epoch. The private runtime retains the
  full membership revision and compares it before rotating and creating the
  recoverable encrypted backup.
- The three-browser suite on node A passed all nine stages against the build
  tied to Onyx Server source `833031f8dba8`. Each browser installed the
  rotated epoch. Both members decrypted the founder's next message.
  After the founder removed the first member's device, the retained member
  decrypted the founder's next message and sent a reply the founder could
  decrypt. The removed device received ciphertext and did not render the
  message after removal. The lab parsed both sends as ciphertext at the
  new epoch.
  [Three-browser lab receipt](/tmp/onyx-group-integrated-retained.json)
- The line topology passed five stages. The member joined and enrolled on C.
  A's fresh roster reply still lacked that member.
  [Cross-node lab receipt](/tmp/onyx-group-integrated-final-line3.json)
- Elm 3,047/3,047, runtime 529/529, shared Vitest 561/561, port smokes
  239/239, lab unit tests 12/12, and Chromium mock 36/36 passed. The
  Chromium audit passed 779 checks with 197 skips. Runtime and project
  typechecks passed. Lint reported existing warnings and zero errors.
  [Browser audit](/tmp/onyx-group-integrated-final-audit/elm-audit/results.json)

## Session 2026-11-27 — Identify this device in encrypted rooms

- The encrypted-room directory labels the exact device in use and omits its
  fingerprint review and removal controls. Devices on the same account keep
  their own trust and removal controls. A live browser test checks the current
  row after installing the first verified room epoch.
- The local group suite also supports a three-node line. Each browser verifies
  the source of its own registration. The founder connects to A and the member
  to C, using a common lab network identity. The two-node invocation remains
  the same-node control.
- The same-node run passed all eight stages on Onyx Server 0.11.8, build
  proven against source HEAD `833031f8dba8`.
  [Same-node receipt](/tmp/onyx-group-device-two-copy.json)
- The three-node run passed five stages. The member joined and enrolled on
  C in one run, but a fresh `NAMES` reply from A did not list that member.
  Another run stopped earlier because C did not return the room's
  encryption-required policy. An isolated A–B diagnostic also stopped
  at the member's policy check. Cross-node delivery and removal remain open.
  [Three-node roster receipt](/tmp/onyx-group-device-roster.json)
  [Three-node policy receipt](/tmp/onyx-group-device-line3-copy.json)
  [Adjacent-node diagnostic receipt](/tmp/onyx-group-adjacent-observation.json)
- In an isolated three-browser diagnostic, the third account joined and
  enrolled on A. Its Advanced panel offered no fingerprint review for an
  existing member before the third browser installed its own room key.
  [Three-browser diagnostic receipt](/tmp/onyx-group-third-observation.json)
- An isolated build that exposed review before a room key let the three
  browsers confirm trust. The founder's rotation plan was then accepted by
  the runtime but missing its confirmation button. The Elm plan decoder
  applies a 128-character limit to a revision composed from every member's
  account and directory revision.
  [Three-browser plan diagnostic](/tmp/onyx-group-third-proof.json)
- The isolated prototype kept the full revision in the private runtime and
  confirmed the plan with a short reference. All nine stages passed. Three
  browsers installed the same rotated epoch, and both members decrypted the
  founder's next message. This run used a temporary worktree.
  [Three-browser prototype receipt](/tmp/onyx-group-third-revision.json)
- Elm 3,045/3,045, runtime 528/528, port smokes 239/239, lab unit tests
  12/12, and Chromium mock 36/36 passed. The full Chromium audit reported
  779 passes and 197 skips. Advanced fit at 320, 390, and 1,280 px.
  Typechecks and lint passed, with existing lint warnings.
  [Audit report](/tmp/onyx-group-device-copy-audit/elm-audit/results.json)

## Session 2026-11-27 — Source-bound labs and encrypted-room setup

- The browser can explicitly request a reusable session credential from
  Advanced → Local services after sign-in, including its first sign-in.
  The existing issuance action acquires a tab intent and keeps the
  credential in the private runtime. The view test checks that guests
  lack the control and that pending issuance disables a second request.
- The founder can install the first room epoch from its verified server
  echo. When the exact current device has no saved pin, the runtime
  resolves its signer from the owner-bound local public key. Directory,
  signature, room authorization, and key-install checks still apply.
  Separate devices retain the trust review flow. The regression failed
  before the fix because the welcome remained queued. During that run,
  the Advanced device directory still offered fingerprint review for the
  current device.
- The group lab passed all eight stages, including peer decryption,
  device trust review, key rotation, and removal. Both browsers attached
  to node A. Cross-node delivery and groups of three or more members
  remain open.
  [Group receipt](/tmp/onyx-group-identity-final-proven.json)
- The foundation lab rerun passed all four cases on the final client,
  including extended directory, sign-in, and reload behavior.
  [Foundation receipt](/tmp/onyx-group-identity-foundation.json)
- The labs used an Onyx Server 0.11.8 build from HEAD `833031f8dba8` and
  source manifest `3ade7ae760545d254d0b6bbc5255f818eaa11733ba55a7177f2f8f17febf605c`.
  The build receipt binds the binary to the captured working tree,
  which had local changes.
- The two-node exact session path passed 13/13 raw assertions. The
  three-node logical session path passed 20/20, plus 15/15 for link
  recovery. Three-node exact restore passed 9/10 before the detached
  restore returned `TEMPORARILY_UNAVAILABLE`. The two-node logical
  run passed 10/11 and failed a channel canary's delivery-count check.
  Browser bootstrap passed in all four runs. The separate fault-injection
  case remained blocked.
  [Two-node exact receipt](/tmp/onyx-proven-sessions-two-exact-1127.json)
  [Three-node logical receipt](/tmp/onyx-proven-sessions-logical-1127.json)
  [Three-node exact receipt](/tmp/onyx-proven-sessions-exact-1127.json)
  [Two-node logical receipt](/tmp/onyx-proven-sessions-two-logical-1127.json)
- Two- and three-node history each passed browser bootstrap and 101/101
  retrieval assertions. The rate-limit and equal-time continuation cases
  remain blocked pending deterministic server triggers.
  [Two-node history receipt](/tmp/onyx-proven-history-logical-1127.json)
  [Three-node history receipt](/tmp/onyx-proven-history-line3-1127.json)
- The browser audit's default server now refuses an occupied port.
  Explicit `ONYX_AUDIT_ORIGIN` still permits a pre-staged build. Both
  options were checked after a retry picked up a different local build.
- Elm 3,044/3,044, runtime 528/528, port smokes 239/239, lab unit tests
  12/12, shared Vitest 561/561, and Chromium mock 36/36 passed. The
  fresh-stage Chromium audit recorded 779 passes and 197 skips. Advanced
  fit at 320, 390, and 1,280 px. Runtime and project typechecks and lint
  passed, with existing lint warnings.
  [Audit report](/tmp/onyx-group-identity-verified-audit/elm-audit/results.json)

## Session 2026-11-27 — Extended room directory

- Browse rooms uses LISTX after IRCX confirmation from the current
  server and recipient. It collects the extended reply separately from
  LIST, shows a partial-directory notice on server truncation, and
  falls back to LIST if the extension is refused or times out.
- An identity change clears both visible and cached directory entries.
  An in-flight result drains without repopulating the new owner’s directory.
- The two-node foundation lab saw the browser request LISTX, receive the
  room and end replies over local WSS, and show the room. All four functional
  cases also passed against a fresh Onyx Server 0.11.8 build from
  `833031f8dba8`. The receipt reports `sourceBinding=build-proven` and
  `currentSourceAcceptance=pass` for the foundation suite.
  [Foundation receipt](/tmp/onyx-listx-foundation-proven.json)
- Elm 3,043/3,043, runtime 527/527, port smokes 239/239, Chromium mock
  36/36, and lab unit tests 12/12 passed. The full Chromium audit rerun
  recorded 779 passes and 197 skips after the invite test was updated to
  wait for the first unread row. Home and room screenshot checks reported
  no issues at 320, 390, and 1,280 px. The partial-directory notice also
  fit at 320 and 1,280 px.

## Session 2026-11-27 — Index the recent delivery window

- Each IRC target keeps its 400 most recent delivery IDs in a bounded
  circular buffer with indexed membership. An ordinary new message no
  longer scans or copies the full window. Reconfirming an already-seen
  labelled echo still refreshes its position without consuming a second
  slot. Owner retirement, target removal, and case-mapping changes retain
  their existing behavior.
- Elm 3,037/3,037, runtime 527/527, port smokes 239/239, and Chromium mock
  36/36 passed. The Elm suite compares wraparound and refresh behavior
  against the previous ordered-list implementation.
- A benchmark timeout now reports whether the exact expected marker is
  at the tail when diagnostics run. The workload and guards are unchanged.
- The [standalone performance receipt](/tmp/onyx-seen-ingest-perf.json)
  records five completed ingest and persistence cycles in both lanes.
  Persistence settled in 1.3–2.4 s on desktop and 5.3–7.6 s at 4× mobile
  CPU throttling. The maximum task exceeded the 200 ms target in both
  lanes, reaching 243 ms on desktop and 344 ms on emulated mobile. Input
  p95 was 35.2 ms and 70.8 ms respectively, and both retained heap series
  grew by less than 1%. The long-task gap and paired comparison remain open.

## Session 2026-11-27 — Transcript rendering during bursts

- Settled text rows reuse their keyed rendering when the message, clock,
  ownership, continuation, and menu eligibility are stable. The same row
  renderer presents delivery changes, search hits, opened menus, reactions,
  threads, and media. Attachment parsing keeps caption and receipt order
  and skips splitting ordinary text.
- The keyboard audit confirms that Escape returns focus to the original
  message menu button, including on phone profiles. The full Chromium
  audit recorded 779 passes and 197 skips. The room and direct-message
  screenshot checks reported no issues at 320, 390, and 1,280 px.
  Elm 3,035/3,035, runtime 527/527, port smokes 239/239, and Chromium mock
  36/36 passed.
- Performance failures now report loaded and rendered counts and whether
  the window is on earlier messages. The ingest and persistence guards
  remain 10 seconds.
- The [standalone receipt](/tmp/onyx-transcript-perf.json) recorded a passing
  desktop lane with a 135 ms maximum ingest task. The mobile lane timed out
  at the first 500-message cohort while the browser audit was also running.
  The [isolated mobile retry](/tmp/onyx-transcript-mobile-isolated/run.log)
  settled the first three cycles and then timed out waiting for the 1,000th
  message of cycle four. The diagnostic saw 1,000 loaded rows, 120 rendered
  rows, and the window following the latest messages. The two runs produced
  no complete mobile long-task series.

## Session 2026-11-27 — Vault work during message bursts

- Incoming rows record their local vault ID and target without projecting
  a second copy of the row. A flush builds the storage snapshot only when
  the signature changes. The signature retains the existing FNV-1a output,
  including supplementary Unicode characters.
- The runtime groups up to 128 small rows per storage transaction under a
  128 KiB batch budget. A test verifies that 123 short rows commit together,
  two 32 KB message bodies commit separately, and owner retirement fences
  a pending write.
- Elm 3,034/3,034, runtime 527/527, port smokes 239/239, and Chromium mock
  36/36 passed. Runtime and project typechecks and lint passed.
- The repeated baseline timed out in the throttled mobile cohort, before
  the paired runner could execute the candidate. The baseline trace used
  relaxed timeouts for diagnosis. It showed renderer tasks around 230–246 ms
  combining Elm rendering, style, layout and paint, alongside timer-driven
  work during vault writes. The forced heap collections in that trace were
  outside the measured ingest window.
- The [standalone candidate receipt](/tmp/onyx-mobile-ingest-candidate-1127.json)
  records five successful ingest and persistence cycles in both Chromium
  lanes with the original guards. Desktop passed the proposed thresholds
  with an 87 ms maximum ingest task, 39.4 ms input p95, and 1.0% retained
  heap growth. At 4× mobile CPU throttling, persistence settled in 4.5–7.7 s
  against the 10 s guard, input p95 was 73.9 ms, and retained heap grew 0.6%.
  The mobile maximum ingest task was 239 ms against the 200 ms target.
  This run establishes current candidate behavior in Chromium emulation.
  A paired delta and physical-device results remain unavailable.

## Session 2026-11-27 — Restore Home across reloads

- Home restores the most recently viewed room or direct message after the
  same account signs in again on the same network and browser. It reuses
  the account's existing device read anchors. Guest resume stays in the tab.
- A room opens on selection through ordinary server admission. A direct
  message opens through the normal Messages collection. A stale lookup
  cannot populate Home after an account or workspace change.
- On the final build, the Home journey passed in all seven Chromium profiles,
  and the Chromium mock suite passed 36/36. The full audit of the updated
  Home rendering reported 779 passes and 197 skips. Elm 3,034/3,034, runtime
  527/527, and port smokes 239/239 passed.
- The two-node local foundation lab verified sign-in after a reload and
  exactly one room JOIN on selection. Current-source acceptance remains
  blocked by missing server build provenance.

## Session 2026-11-27 — Home catch-up and resume

- Home offers a return to the last selected conversation in the tab. It
  separates conversations with mentions or unread DMs from ordinary unread
  rooms. Plain unread rooms are ordered by recent activity, and opening one
  lands on the existing first-unread divider.
- Mark all caught up clears unread counts and dividers in the listed
  conversations. It uses the existing read-marker capability where available,
  saves the final topic ledger once, and leaves actionable notifications like
  invites in the inbox. Focus returns to the Home heading after the button
  disappears.
- The Home journey passed in all seven Chromium profiles. The full browser
  audit reported 779 passes and 197 skips. Elm 3,032/3,032, runtime 526/526,
  port smokes 239/239, and Chromium mock 36/36 passed. The Home screenshot
  checks found no layout issues at 320, 390, and 1,280 px.
- The local history lab passed browser bootstrap and history retrieval.
  Its rate-limit, equal-time, and source-binding cases remain open.

## Session 2026-11-27 — app updates across two tabs

- A tab can verify a waiting worker through the browser registration before
  it has made its own registration request. Once a tab has approved the
  update, it reloads when that worker takes control and the tab is still
  safe to reload. A notification from the same controller does not count
  as a takeover.
- The two-tab browser regression confirms that the idle tab's update
  request is blocked while the other tab has a draft. Clearing the draft
  lets both tabs reload once into the new build and reopen their room.
  The previous browser build failed the two-tab reload check.
- The single-tab update, two-tab update, and invite journeys passed in
  all seven Chromium profiles. Runtime 526/526, Elm 3,030/3,030, port
  smokes 239/239, and Chromium mock 36/36 passed. The keyboard and ping
  timing checks passed on rerun.

## Session 2026-11-27 — app updates after an unsent draft

- The runtime rechecks a waiting update when the composer becomes idle.
  Activation still requires the existing client safety check and worker lease.
- The local preview server serves the materialized route documents, so
  worker installation can verify their precache hashes.
- The browser regression uses a real waiting service worker and two build
  envelopes on one isolated preview origin. It keeps a guest draft through
  the startup and visibility checks, then verifies one reload and re-entry to
  the room after the draft clears. Before the fix, the update stayed waiting
  after the draft cleared. The update and invite regressions passed in all seven
  Chromium profiles.
- Root Vitest 561/561, runtime 525/525, Elm 3,030/3,030, port smokes 239/239,
  Chromium mock 36/36 and targeted route audit 43/43 passed. The physical
  device update check remains part of the phone pilot.

## Session 2026-11-27 — guest reconnect without a server marker

- Onyx keeps a timestamp for the last viewed guest room in the open tab.
  A fresh guest connection can use that timestamp when the same room's
  history arrives without a server marker. The position is scoped to the
  endpoint, network and guest nickname. The fallback stores no messages,
  persists nothing, and emits no marker.
- A fresh guest now rejoins its rooms even when the server advertises
  `onyx/session-sync`. Account recovery still uses its server replay.
- The invite regression passed in all seven Chromium profiles with the
  server fixture returning an unset marker. In the isolated two-node
  foundation lab, two browsers verified the guest reconnect and divider
  after the other browser sent a message during the disconnect. All four
  functional lab cases passed. Source binding remained unverified.
- Elm 3,030/3,030, runtime 524/524, port smokes 239/239, and Chromium mock
  36/36 passed.

## Session 2026-11-27 — unread position after history replay

- When a read marker is available, history replay rebuilds the unread count
  and first unread position for a room behind Home or in a hidden tab.
  Replay preserves the marker and does not send a new `MARKREAD`.
- The browser regression reconnects on Home, receives a read marker and
  batched history from the fixture, then checks the room badge and the
  divider before the missed message. It failed on the previous build and
  passed in all seven Chromium audit profiles with the fix. The fixture
  supplies the marker explicitly. A fresh guest connection to Onyx Server
  does not inherit the old connection's marker.
- Elm 3,029/3,029, runtime 524/524, port smokes 239/239, and Chromium mock
  36/36 passed. The local history lab passed browser bootstrap and history
  retrieval. Rate limiting, equal-time history boundaries, and source
  binding remained blocked in the lab.

## Session 2026-11-27 — first room conversation

- Submitting the public invite now carries the room and chosen name into app
  initialization. Onyx waits for the server to confirm the name before joining.
  A taken name keeps the room in the form so the guest can retry. The invite's
  sign-in path joins after account proof.
- Live messages in the last-selected room stay unread while Home is on screen
  or the browser tab is hidden. Reopening the room captures the first unread
  row for the divider.
- The browser journey covers the invite, name refusal and retry, confirmed
  send, reply, socket loss, in-tab draft, unread divider, and duplicate-free
  history on return. It passes in desktop Chromium and iPhone 13 and Pixel 7
  Chromium emulation.
- The isolated two-node foundation lab passed its four functional cases,
  including a guest on a phone-sized viewport exchanging messages with a
  second browser and restoring the transcript after reload. Server source
  binding was unverified, so the lab receipt promotes no package.
- Elm 3,028/3,028, runtime 524/524, port smokes 239/239, and Chromium mock
  36/36 passed. The UI audit had 757 passes and 197 skips. One desktop
  route-width check timed out in the parallel run and passed on an isolated
  rerun. The invite journey passed in all seven audit profiles.
- Physical iPhone Safari and Android Chrome runs with first-time guests
  remain open. [Pilot procedure](../testing-and-release.md#first-room-conversation-on-a-phone).

## Session 2026-11-05/06 (Claude): UI overhaul, Fable audit pass, wire and update fixes

No ledger row was promoted: none of these runs is bound to a frozen source
manifest or archive. Commits: `a6f98902` (SolidJS removed), `c2261070`,
`cb8b7697`, `254190c2`, `dbb3a375`, `d1025b7f`; deployed to eshmaki.me.

- **UI overhaul slice 1 (`c2261070`).** Connect gate (guest, sign in, create
  account through the existing runtime flows; no password in the Elm model).
  Five-destination shell (Home, Rooms, Messages, Calls, You) with a 56px rail
  and 280px sidebar on desktop and a bottom bar with pushed pages on phones.
  Public site redesign.
- **UI overhaul slice 2 (`dbb3a375`).** Room header with details panel; grouped
  transcript with gutter times, day/new dividers, load-older and jump pills;
  one-row composer with a + tray on phones; inbox as a real modal sheet with
  typed, actionable rows; "Local services and recovery" moved to You >
  Advanced; invite links read on first load; new public site built from real
  screenshots (`elm/tools/marketing-capture.mjs`).
- **Fable audit pass (`d1025b7f`).** Theme token layer, working Pearl, "match
  device" default, Graphite/Sepia/Mist/Plum/High contrast looks, applied before
  first paint and AA-checked. Real modal layers with inert backgrounds and focus
  restore. Message menu as anchored popover / phone bottom sheet with quick
  reactions and arrow-key navigation. Members grouped by role. Plain-language
  sweep and clear feedback for failed sends and refused or stuck sign-ins.
  44px touch targets on phones. `/stats` charts fixed (CSS custom properties via
  the style attribute). Retired `ircx.us` removed from the node list. Dead
  Solid-era site generator removed.
- **Wire fixes (`dbb3a375`).** Request `draft/metadata-2` (METADATA had always
  been refused with 421, breaking DM keys and display names); send `EVENT` only
  after IRCX `800`; no `CHATHISTORY` before `001`.
- **Service-worker update fixes.** `cb8b7697`: the legacy worker's
  `onyx-shell-*` cache-first cache kept phones on the October build; the new
  worker takes over, deletes it and reloads once, and the runtime activates a
  waiting build when the page is idle. `254190c2`: `/onyxos/` (served by
  another site) never matched its precache hash, which failed every install;
  it's now excluded, and `tools/verify-live-shell.mjs` checks every shell asset
  hash at the public origin (42/42 after deploy).
- **Encrypted-room lab still passing.** `--suite group` 8/8 stages and
  foundation 4/4 after each slice. Functional only: server source provenance
  is pending onyx-server changes, so these aren't source-bound receipts.
- **Firefox.** Opt-in stock Firefox (WebDriver BiDi, `moz-firefox` channel) in
  both `tests/e2e/elm.config.ts` and the new audit config. Firefox against the
  real lab server is still not run.
- **New permanent audit suite.** `pnpm test:e2e:elm:audit`: 628 checks across
  Chromium dark, light and reduced motion, and iPhone 13, iPhone 13 light and
  iPhone SE emulation. Chromium emulation only, not device evidence.

Final gates at `d1025b7f`: elm-test 2895/2895, runtime 385/385, Chromium mock
36/36, audit 628/628, JS smokes 60/60, lint 0 errors, deploy controller
122/122, foundation lab 4/4, encrypted-room lab 8/8 (functional), live shell
42/42.

Still open: real-device Safari/iOS/Android cohorts; lab source provenance;
independent review of device-trust review; rooms with 3+ members and
cross-node delivery; mobile ingest long task.

Known tooling leftovers found while updating docs: `pnpm dev`, `pnpm build`,
`pnpm preview`, `pnpm site:check` and `pnpm test:e2e` still invoke Vite and
fail (no `index.html`/Vite config since the Solid removal).

## Session 2026-11-05 (Claude): audit fixes, encrypted rooms, Firefox, deploy

No ledger row was promoted. These runs are not bound to a frozen source cut,
and that binding is what acceptance requires.

- **Encrypted rooms work end to end against a real local Onyx Server.** The
  local-server lab (`--suite group`) passes all 8 stages: sign-in,
  required-encryption room, enroll, founder genesis, ciphertext send, member
  trust review and rotation, member decrypt and send, and device removal to a
  new epoch. Receipt: `evidence/group-lab-post-candidate-57.json`
  (build-proven server, `currentSourceAcceptance=pass`). About 15 product bugs
  were fixed on the way. Device-trust review (trust-preview/confirm) is new
  code and needs independent security review. Rooms with three or more members
  and cross-node delivery are unproven.
- **Strict acceptance audits** of E10–E14, E20–E24, E30–E35, E40–E44 and
  E100–E103 found specific test gaps and product defects. About 60 focused tests
  were added and about 25 product defects fixed, each mutation-checked:
  - REDACT arriving before its original
  - read markers moving backwards
  - nick-based message ownership and guest device memory
  - forged EVENT MEDIA accepted from any source
  - optimistic PROP writes
  - fixed rank ladder
  - SASL abort (`AUTHENTICATE *` / 906)
  - serverPrefix not reset on reconnect
  - prefixless session-reissue FAIL not recognised
  - "unknown" integration state treated as enabled
  - auditorium/hidden letters (`x`/`h`)

  Known product gaps that remain:
  - no localization layer
  - no LISTX fold
  - ACCESS write path unused
  - AiPolicy/HistoryPolicy unwired
  - no operator dashboard
- **Performance:** allocation-free `roomPolicyFacts` and `content-visibility`
  on transcript rows. Desktop passes, and mobile (4x CPU emulation) now passes
  the 10 s guards, input latency and heap limits. The mobile ingest long task is
  still open at about 396 ms against the 200 ms target.
- **Firefox 151** (stock build over WebDriver BiDi, opt-in project in
  `tests/e2e/elm.config.ts`): 17 of 21 mock-socket tests pass. The 4 failures
  appear to be BiDi `routeWebSocket` mock artefacts or harness assumptions;
  Firefox against the real lab server is not yet run.
- **Final gates:** runtime 383/383, Elm 2784/2784, Chromium mock 21/21, all JS
  smokes, foundation lab pass, lint 0 errors.
- **Deployed** the Elm client to eshmaki.me (`deploy.sh` now supports the Elm
  service-worker envelope).

## Current verification — post-candidate 57 working tree (2026-11-05)

This run continues the paused candidate 57 wave. It was **not** bound to a
frozen source manifest or archive, so it does not satisfy the ledger's receipt
fields and promotes no package, requirement, or cohort.

Passed on the final tree: runtime strict TypeScript, perf strict TypeScript,
root typecheck, lint (0 errors), ports syntax, Elm compile, runtime 316/316,
Elm 2,718/2,718, Chromium mock 21/21, and the authenticated two-node loopback
foundation ([receipt](evidence/foundation-post-candidate-57.json)).

Source changes in this run:

- **Scheme loss on remember (defect).** `rememberProvenOwner` reselected the
  workspace with a null conversation-key scheme and could fail the in-flight
  record's fence, with no retry. Canonical keys stayed null for the connection,
  so read anchors silently stopped reading and persisting. The `remember`
  handler now re-records the authenticated scheme. Found by the candidate 57
  cache regression, which was failing correctly.
- **Dotted group-control ingress (defect).** Server deliveries of
  `E2EE.KEYPACKAGE`, `E2EE.COMMIT`, and `E2EE.WELCOME` carry the sender's prefix
  and parse with an empty command, so the private ingress filter never matched
  them. They now reach the crypto provider and are consumed before public
  projection. Mutation-checked against the new regression. Mock-wire evidence
  only: no two-party group exchange has run against a real server.
- **Room device removal UI.** `directory-refresh` now returns the verified head,
  and each device row offers a confirmed removal bound to that epoch and commit
  hash. Decoder vectors only: not exercised in a browser or against a server.
- **Ingest cost.** Owner snapshots are memoized and identifier validation no
  longer allocates an encoder per call.

### Measurement: still failing

The current-only v3 receipt is
[`failed`](evidence/measure-post-candidate-57.json). No baseline was available,
so there is no comparison or improvement claim, and all of it is Chromium
emulation, not device evidence.

| Lane | Input p95 (limit) | Max ingest long task (limit) | Post-GC heap growth (limit) | Result |
|---|---:|---:|---:|---|
| Desktop | 39.9 ms (100) | 180 ms (200) | -6.2% (10%) | Within limits |
| Emulated mobile, 4x CPU | none | none | none | Failed: persistence guard expired on `evt-0-999` at 10 s with 2 calls pending |

Desktop heap growth varied between runs of this source (-6.2% to 7.6%).

A separate diagnostic with the persistence guard temporarily raised to 60 s
(not acceptance evidence; spec restored afterwards) gave the only completed
mobile metrics so far: input p95 67.6 ms, heap growth -2.1%, cycle 0 persistence
settlement 14.6 s, and **max ingest long task 465 ms, above the 200 ms limit**.
Open mobile work is therefore persistence settlement and that long task, whose
source is not yet attributed.

## Historical affected verification — candidate 56 (2026-11-05)

Candidate 56 is terminal with all expected stages complete, source unchanged,
and clean children. The aggregate is incomplete because the current-only v2
measurement did not meet its heap target. Its 2,118-file source cut has manifest
digest `f22f69806adf62303cc16f9b000f5650054c74ec3edfe1164e9e74b72da50d61` and
archive SHA-256
`6e9cb7ded1ca986f2890a17b47a32aa6194ff24265ffc01fc2db2b3201a62b42`; candidate
56 changes since 55 are documentation only.

Fresh gates passed: Elm 2,714/2,714 and Chromium mock 21/21. Runtime strict,
the 12-case focused private-provider suite, and 310 existing runtime test passes
are reused prior evidence, not candidate56 reruns. See the
[affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-56-continuation-a6d3d449-8fe9-4b2c-84d2-1c6ecc6d06b2.json),
[source cut](/tmp/onyx-elm-verification-final/source-candidate-56.json),
[measurement receipt](/tmp/onyx-elm-verification-final/measure-candidate-56-a6d3d449-8fe9-4b2c-84d2-1c6ecc6d06b2.json),
and [terminal checkpoint](/tmp/onyx-elm-verification-final/wave56-terminal-checkpoint.json).

The desktop v2 lane recorded input p95 40.4 ms and maximum ingest long task
159 ms, within their 100 ms and 200 ms limits. Active-page post-GC heap growth
was 16.0929%, above the 10% target. The emulated-mobile lane hit its local
10-second wait for cycle 1 item 999; the 600-second lane watchdog did not
expire, and there are no completed mobile metrics. No baseline was available,
so there is no comparison or improvement claim. See the
[performance method](performance-methodology.md). This result does not establish
roadmap completion.

## Historical affected verification — candidate 52 (2026-11-05)

Candidate 52 is terminal with `completeExpectedStageIds: true`,
`sourceUnchanged: true`, and clean children, but the aggregate result is
incomplete because the current-only measurement failed. Its source manifest
digest is
`562dc8747c4d76babcf814947f81ee414ad3e0511636eb7c8911bfae7304cc1c` and
archive SHA-256 is
`8fc53895bfd4b76dd6c252f9b5cd21a329dacf605d5b2e692424b48d7bab665a`. The wave changes only
`elm/ports.js` and `elm/threadReveal.smoke.mjs` from candidate 51. Fresh passes:
ports syntax, thread-reveal smoke, lint, focused live-tail browser (2/2), and
two-node authenticated foundation. Runtime strict typecheck, runtime 310/310,
and Elm 2,714/2,714 are reused candidate 50 evidence because those inputs are
unchanged; they were not rerun in candidate 52. See the
[affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-52-95f4d394a010456abccccdae168f4928.json),
[source cut](/tmp/onyx-elm-verification-final/source-candidate-52.json),
[terminal checkpoint](/tmp/onyx-elm-verification-final/wave52-terminal-checkpoint.json),
and [measurement receipt](/tmp/onyx-elm-verification-final/measure-candidate-52-95f4d394a010456abccccdae168f4928.json).

The candidate-only desktop measurement recorded 100,000 vault rows, 50 rooms,
1,000 roster rows, 120 loaded/rendered messages, 400 durable rows, 50 input
samples, and 5,000 ingest events. Input p95 was 40.4 ms and maximum ingest long
task was 119 ms; last-three-cycle heap growth was 135.16%, above the 10% limit.
The emulated-mobile lane timed out after dataset-ready while waiting for cycle 2
item 999; it produced no completed mobile metrics. No baseline was available,
so there is no performance comparison or improvement claim. This result does
not establish roadmap completion.
## Historical affected verification — candidate 50 (2026-11-05)

Candidate 50 ended incomplete with `sourceUnchanged: true` and all started
children clean. Manifest digest:
`bf130611dda8cd9d7605b0d1ef6f10999b11d2ed52a907c5f322c4ffc64e244d`; archive
SHA-256: `4a4489e6e32c3e2b1ea52c1c7012f69e623ba83722194aec38b7b5629758347f`.
See the [affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-50-ebbfd98a372a43c28d851f22cadd14df.json),
[source cut](/tmp/onyx-elm-verification-final/source-candidate-50.json), and
[terminal checkpoint](/tmp/onyx-elm-verification-final/wave50-terminal-checkpoint.json).

Runtime strict TypeScript and lint passed; runtime tests passed 310/310 and
Elm passed 2,714/2,714. Chromium mock passed 20/21. The desktop 1280px
live-tail test found row 199 outside the viewport before it reached the reading
bar and “Back to latest” checks; the 390px counterpart passed. Foundation auth
and current-only performance stages were not run after the browser failure.
No current-only performance result is available.

The candidate49 profile-only retry exported a first-1,000-event mobile CPU
profile (SHA-256
`20510f00dbe3bd4f0c16f5ec63353cd541dfe0c667316bdf5fddcc441c8993aa`) but
recorded no performance metrics and is not acceptance evidence
([retry receipt](/tmp/onyx-elm-verification-final/wave49-mobile-profile-retry-117bf7860a11477191c8a36db487ca4b.json)).

## Historical scoped verification — candidate 48 (2026-11-05)

Candidate 48 is terminal for its three-stage scope with
`sourceUnchanged: true` and `completeExpectedStageIds: true`. Its manifest
digest is `8532794c8a67b0d73d56f060bef3669e1b47c3eab3ac79539ed67e841640b4e3`;
archive SHA-256 is
`09db58266da6bb00714026c2426ecc9493da5e4230d3382ecf52596b37a9b200`. See the
[affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-48.json),
[source cut](/tmp/onyx-elm-verification-final/source-candidate-48.json), and
[terminal checkpoint](/tmp/onyx-elm-verification-final/wave48-terminal-checkpoint.json).

Runtime strict TypeScript passed, the focused transport-owner suite passed
22/22, and root lint passed. This was a test-only correction to
`elm/runtime/transport-owner.test.ts`; production files are unchanged. It does
not rerun candidate 47's aggregate or performance measurement
([integration receipt](/tmp/onyx-elm-verification-final/wave48-integration.json)).

## Historical affected verification — candidate 47 (2026-11-05)

Candidate 47 is terminal with unchanged source and all expected stages
terminal, but its aggregate result is incomplete. Manifest digest:
`362436f90888ce933cad0d164491a692940ea162efb80e98c558264af52b97f5`; archive
SHA-256: `cc47af557b3df26a9ed655783831c07461225d304f78fb7771997e33e6d7c529`.
See the [affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-47.json)
and [terminal checkpoint](/tmp/onyx-elm-verification-final/wave47-terminal-checkpoint.json).

Fresh passes included root unit tests 7,631/7,631 across 611 files, Elm
2,710/2,710, and Chromium mock 21/21; root typecheck/lint, Node smokes,
stress-browser, foundation auth, and E84/E91 strict typechecks also passed. Runtime strict typecheck and runtime unit tests failed on
test fixture issues corrected in candidate 48. The current-only measurement
did not complete.

E84 observed a server refusal `DTLS_UNAVAILABLE` after sending a valid
32-octet SHA-256 browser fingerprint; browser Opus/VP8 capabilities were
observed. This is not codec or media interoperability. E91 completed
WebTransport registration, ping/pong, text canary, ECHO CAP acknowledgement,
and source refusal of `SESSIONTOKEN`. WSS auth/join/canary and explicit
fallback checks passed; policy parity and media remain unproven
([E84 receipt](/tmp/onyx-elm-verification-final/e84-cadence-dtls-candidate-47.json),
[E91 receipt](/tmp/onyx-elm-verification-final/e91-investigation-candidate-47.json)).

The E90 desktop lane met thresholds: input p95 38.6 ms, maximum ingest long
task 183 ms, and last-three-cycle raw heap growth -35.9995% across 5,000
ingest events. The failure snapshot showed cycle 2 items 880–999; the overall 180-second
timeout occurred while reading the loaded-row attribute, so there is no
completed mobile lane. No baseline rows were available, so there
is no comparison or improvement claim. This was Chromium viewport emulation,
not physical mobile evidence ([measurement receipt](/tmp/onyx-elm-verification-final/measure-candidate-47.json)).

## Historical verification — candidate 46 (2026-11-05)

Candidate 46 is terminal with `completeExpectedStageIds: true` and
`finishedAtUtc: 2026-11-05T05:39:25.247306+00:00`. Its source manifest digest
is `84c40fa51901df1b2b7d4b246012d07da6acf40d22635868c50cb0e67e4de8f7` and
archive SHA-256 is
`eb3e3c160c8ba8882f3c6cf51be77a86dae97bad748012b998c052320801f696`, bound by
the [source cut receipt](/tmp/onyx-elm-verification-final/source-candidate-46.json)
and [affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-46.json).

Ports syntax and lint passed; thread-reveal smoke passed 24/24. E91 was not
rerun: its candidate-45 observation reuses unchanged transport TypeScript and
runtime inputs, and the new `ports.js` follow behavior is outside that prototype
harness. The 2,705/2,705 Elm result remains candidate-44 unchanged-Elm-scope
evidence. Candidate 46 did not rerun the full application, Elm, or runtime
test suites.

Candidate-46 E90 current-only measurement failed without baseline comparison.
Desktop recorded 100,000 vault rows, 50 rooms, 1,000 roster members, 120
initial/loaded rows, 400 durable rows, 50/50 input samples, and 5,000 ingest
events. Input p95 was 40.3 ms and heap growth -53.1967%; the 281 ms maximum
ingest long task exceeded the 200 ms limit. Emulated mobile missed cycle 0 item
499 within 10 seconds after dataset-ready, so no mobile measurement was
recorded ([measurement receipt](/tmp/onyx-elm-verification-final/measure-candidate-46.json), [run log](/tmp/onyx-elm-verification-final/measure-current-only-candidate-46.log)).
No performance comparison or roadmap completion is claimed.

## Historical verification — candidate 45 (2026-11-05)

Candidate 45's observation batch is terminal with `sourceUnchanged: true`;
acceptance remains pending. Its manifest digest is
`f6b786b74753605a0cd9746897f489dd28ebe84ca393e73e23793308c5a585f3` and
archive SHA-256 is
`4886ea94661369cfb5a5020fc06eaf38a87d8bbec041ead161181f841700d82c`. See the
[candidate 45 receipt](/tmp/onyx-elm-verification-final/affected-candidate-45.json).

E91 exited 0 with the expected observation complete: WebTransport registration,
ping/pong, text canary, ECHO CAP acknowledgement, and `SESSIONTOKEN` source
refusal were observed; WSS auth/join/canary and explicit fallback checks also
passed. This does not establish WSS policy parity or media transport
([E91 receipt](/tmp/onyx-elm-verification-final/e91-investigation-candidate-45.json)).

Transport and performance strict typechecks, runner syntax, and lint passed.
The mobile profile diagnostic exited 1 after cycle 0 item 499 was not observed;
it is explicitly excluded from acceptance, though a CPU profile was captured
([diagnostic log](/tmp/onyx-elm-verification-final/mobile-profile-diagnostic-candidate-45.log)).
Its stage hash matched candidate 44 before and after
(`f9888df39f63f5d92d9fe292c7eadb33aa5e583cfe3f5e4752c95a391fd34f34`).
Candidate 45 did not rerun the full application, Elm, or runtime test suites.

Desktop E90 thresholds and metrics remain candidate-44 evidence only; candidate
45 produced no desktop measurement. No roadmap completion is claimed.

## Historical verification — candidate 44 (2026-11-05)

Candidate 44 was terminal with `sourceUnchanged: true` and
`aggregatePass: false`. Its source manifest digest is
`59016b365bf775c04bdeb79799311cd391798f1979fff5c960f9a9dd495ac877`; the
restored archive SHA-256 is
`6758e103fcd99a889aec148683289b7c49257028120fde8878540f585cb268de`. See the
[affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-44.json)
and [terminal checkpoint](/tmp/onyx-elm-verification-final/wave44-terminal-checkpoint.json).

Fresh Elm tests passed 2,705/2,705; strict transport TypeScript, runner syntax,
and lint passed. E91 remains `unknown` after `wt-framing-timeout`: ECHO CAP was
advertised and acknowledged, and the `SESSIONTOKEN` command was source-refused
(separate from SASL `SESSION-TOKEN`). WT JOIN/NAMES and text-canary proof remain
unobserved. WSS authentication, join, canary, and fallback checks passed
([E91 receipt](/tmp/onyx-elm-verification-final/e91-investigation-candidate-44.json)).

E90 desktop reached 100,000 vault rows, 50 rooms, 1,000 roster members, 120
initial/loaded rows, 400 durable rows, 50/50 input samples, and 5,000 ingest
events; p95 was 40 ms, max long task 145 ms, heap growth -33.705%, with all
desktop thresholds met. Emulated mobile missed cycle 0 item 499 within 10
seconds after dataset-ready, so no mobile measurement was recorded. Baseline
and comparison are unavailable; no improvement is claimed ([receipt](/tmp/onyx-elm-verification-final/measure-candidate-44.json), [run log](/tmp/onyx-elm-verification-final/measure-current-only-candidate-44.log)).

Formal package acceptance remains E00, E02, E03, and E04. This is not a roadmap
completion fraction; 0/74 T scenarios and 0/11 M milestones are accepted.

## Historical verification — candidate 43 (2026-11-05)

Candidate 43 was a terminal affected run. Its source manifest digest is
`118455d72ad7110c535cd5828763acffcd623d810deb58896ca61c2ad97e032f` and the
restored source archive SHA-256 is
`d3eb8c5bfa229509dbaa721b9e6b24ce54c8bbf7535e66a8d05b517f5bdba44c`. The
[terminal checkpoint](/tmp/onyx-elm-verification-final/wave43-terminal-checkpoint.json)
records `terminal: true`, `sourceUnchanged: true`, and `aggregatePass: false`;
see the [affected receipt](/tmp/onyx-elm-verification-final/affected-candidate-43.json)
for exact commands and stage results.

Candidate 43 freshly passed runtime strict TypeScript, 278 runtime tests, root
lint, the three HTTPS harness tests, Chromium mock 21/21, and stress-browser
1/1. Its real-browser E84 standards probe returned `server-refused / NO_CODECS`
for the detected `opus,vp8` capabilities with a generated and sent SHA-256
fingerprint. This verifies the expected current-server refusal only; it does
not establish codec or media interoperability.

The E84 Cadence-DTLS probe exited 1 with `unknown` at `server-startup`. Network
containment and the source-bound server build were verified, but the receipt
contains no browser codec/fingerprint evidence and no server reply. The current
runner waits for the two-node mesh metrics before it starts account/browser
setup; the receipt does not preserve the exact topology-startup cause. Treat it
as unresolved startup evidence, not as a client refusal or interoperability
result. The current E91 result is also `unknown` (`cleanup`,
`wt-framing-timeout`): WebTransport registration and raw ping/pong completed,
but its text canary and session-token result are absent. WSS authentication,
join, and canary echo succeeded; transport-policy parity remains unproven.

Candidate 43 did not rerun the full Elm suite. The source-42 initial receipt
records 2,705/2,705 Elm tests and a child-leak observation, with owned children
stopped but `childrenClean: false`. Candidate 43's changed-since-42 list
contains no Elm application or test files, so this is unchanged-Elm-42
evidence, not a fresh candidate-43 stage ([source-42 initial
receipt](/tmp/onyx-elm-verification-final/affected-candidate-42.json)). Root unit
tests remain candidate-37-scoped evidence (7,631/7,631 across 611 files); the
root suite was not rerun in candidate 43.

The candidate-43 E90 current-only measurement failed. Desktop recorded 50/50
input samples at p95 38.5 ms, maximum ingest long task 353 ms, and
last-three-cycle raw heap growth 11.740296%, exceeding the 200 ms and 10%
limits. The emulated-mobile run failed to observe cycle 0 item 499 within its
10-second assertion after dataset-ready and recorded no mobile measurement.
The receipt supplies no baseline rows, so comparison is unavailable and no
performance improvement is established. The result is viewport emulation, not
physical mobile evidence. These E84, E91, and E90 failures leave candidate 43's
aggregate outcome failed.

Formal package acceptance remains four scoped reviews: E00, E02, E03, and E04.
This is not a roadmap completion fraction. No T scenario or M milestone is
accepted (0/74 and 0/11). No T/M promotion, interoperability acceptance, or
roadmap completion is claimed. See the [implementation status](implementation-status.json)
and [acceptance ledger](acceptance-ledger.json).

## Historical verification — source 42 (2026-11-05)

Source 42 is frozen at manifest `757bc49a38946b19a099348d41629a67c987be2473aabb30583d4c2dd98781a7` and archive SHA-256 `07c0c95b8ea268f0ff5cf335a4668668efb9f3d600430bf9aa5c801e78eeb8ff`.
Runtime strict TypeScript passed; runtime tests passed 278/278, and Elm production compilation plus the full suite passed 2,705/2,705.
E84/E91 Node syntax and strict TypeScript checks passed; Chromium mock passed 21/21 and stress-browser passed 1/1.
Three transport probes remain **unknown** because their isolated workers produced no complete child receipt; this establishes neither namespace permission nor server refusal. The overall receipt is incomplete.
A receipt helper failed on a null binding after seven passed stages; the continuation ran only remaining checks and did not rerun those stages. [Source 42 completion receipt](/tmp/onyx-elm-verification-final/affected-candidate-42-completion.json).
E90 paired observation: Ended with open failures: desktop input p95 40.3 ms from 50 samples, max ingest task 458 ms, and raw heap growth 13.46%. Current mobile missed cycle 0 item 499 at the 10-second assertion. The baseline emitted no rows, so comparisons remain unavailable. [Paired receipt](/tmp/onyx-elm-verification-final/paired-observation-candidate-42.json).
Source 42 includes 200-row bootstrap batches, shared visible-thread projection/window day labels, and protected temporary setup.
The earlier 7,631/7,631 root tests across 611 files are source 37 evidence; root source 37 scope remained unchanged and was not rerun on source 42.
Formal package acceptance remains four scoped reviews: E00, E02, E03, and E04. This is not a roadmap completion fraction; no T/M promotion or roadmap completion is claimed.
See [implementation status](implementation-status.json) and the [acceptance ledger](acceptance-ledger.json).

This folder tracks client-side evidence for the Elm roadmap at
/home/kain/onyx-server/docs/design/onyx-elm-client-roadmap.md. The source
roadmap is read-only from this repository. Its work-package inventory is copied
into the acceptance ledger so each E00–E104 package has an explicit status,
evidence list, blockers, and separate source, configuration-permission,
deployment, and client observations. E00, E02, E03, and E04 have bounded
accepted package reviews; all other package, scenario, and milestone acceptance
remains individually pending.

## Historical verification — source 37 (2026-11-05)

The full fresh run is bound to source 37 manifest digest
5ec98ba79e58903f894ef05aea77c94b18b079b14f5fa09b7098d90c5b5b5bc6 and archive
SHA-256 a889b5eed90848a7a379b9b730ee95a1f5a3310cf864b10bcd6c7751c489ff5e.
The affected receipt records sourceUnchanged true. Root tests passed 7,631/7,631
across 611 files; Elm runtime tests passed 278/278 across 42 files; the full Elm
suite passed 2,704/2,704. Root/runtime strict TypeScript and lint, Elm production
compile, Node smokes, expected-failure lane, mock Chromium, stress-browser,
host-bridge checks, and the authenticated two-node foundation passed. The
overall affected run remains failed due to known lab outcomes below; these
passing gates do not imply full roadmap or release acceptance.

The source 37 session lab passed two-node exact sessions 13/13, line3 logical
sessions 20/20, mesh recovery 15/15, and two-node plus line3 logical history
101/101 each. Two-node logical sessions missed both A-side deliveries for the
observed canary (10/11 assertions); line3 exact sessions received
TEMPORARILY_UNAVAILABLE during detached restore after the bounded same-token
retry. Rate-limit, equal-time-boundary, and deterministic fault-injection cases
remain blocked because their server triggers were unavailable. These results
do not establish a server defect. E32 C1/C2 and E63 cache-retirement corrections
are integrated with passing candidate 37 regression evidence; oversized
equal-time history still requires a server-addressable total-order continuation.

The bounded source 38 E00/E04 row review accepts E00 and E04 only. Together with
the existing E02 and E03 reviews, formal package acceptance remains 4/53; 0/74
T scenarios and 0/11 M milestones are accepted. The source-presence 49/4
assessment below remains the historical candidate 36 census, not a current
implementation fraction. No T/M promotion, interoperability acceptance, or
release readiness is claimed.

## Follow-up evidence — sources 38–40

Source 38 is bound to manifest digest
1167bb359e1084b8d24b3736cd448d78ab9ac3b23f909fe2178c68344e60cb1d and archive
SHA-256 9a592c8c7a469630d2288a2b51bf1c695b0d998fc839242c84cb737c6275e09e.
Its scoped E84 and E91 strict TypeScript checks passed. The E84 standards,
E84 Cadence-DTLS, and E91 WebTransport probes remain unknown because isolated
workers did not produce complete child receipts. That does not prove namespace
permission, policy failure, listener startup, or server refusal.

The actual candidate 38 E90 paired observation ended with open failures, not an
in-progress measurement. Both candidate 24 baseline and candidate 38 current
builds exited successfully, but both mobile runs failed to find the configured
#perf-1 room in joinConfiguredRooms at fixtures.ts line 305. The baseline
produced no comparable measurement rows. Candidate 38 produced one desktop row
with 99 measured input samples instead of the requested 50, a maximum ingest
long task of 241 ms, and raw allocated heap growth of 40.06%; the input
cohort, long-task, and heap thresholds failed. This raw allocation metric is not a retained-heap leak
measurement. The comparison is unavailable and no performance improvement is
established. Receipt:
[paired candidate 38 observation](/tmp/onyx-elm-verification-final/paired-observation-candidate38.json)
(SHA-256 25cc6143a516f7a37b01884fbb2456efef2f4252ada93bd2ce6620ce6b352d71).

Candidate 39 changed only bounded mjs investigation files. Its terminal
diagnostic exited 1 with an unknown E91 outcome, cleanup incomplete, network
containment unknown, and no source binding. Startup stderr was unclassified and
818 bytes; the diagnostic records only its digest, not the contents. Whether a
listener started or namespace policy allowed the probe remains unknown. The
candidate 39 strict transport checks were not rerun; candidate 38 checks apply
to the unchanged TypeScript inputs only.
A separate minimal no-daemon probe successfully verified distinct network and
PID namespaces, PID 1, loopback-only networking, and dynamic import of the
current E91 runner and dependencies. It exited before invoking E91 entrypoint
logic and started no daemon, browser, or listener. This proves that bounded
namespace/module-loading probe only; it does not establish containment or
startup behavior for the full investigation. [Origin diagnosis](/tmp/onyx-elm-verification-final/e91-startup-origin-candidate39.json)
(SHA-256 6e7e3d0c22be27483cd2e739fb2f3a292796005c5e0bda6e085920214863b886).
[Candidate 39 terminal checkpoint](/tmp/onyx-elm-verification-final/wave39-terminal-checkpoint.json)
and [sanitized E91 startup diagnostic](/tmp/onyx-elm-verification-final/e91-startup-diagnostic-candidate39.json).

Source 40 is frozen at manifest digest
`aead384e05e87212f40c190cc5fcddb05fcb93da7bf8582bb263910b9d6304be` and archive
SHA-256 `91f2651ed5d7ab8776e5d11ece4effaf621772ed9ca123b9379286439dc8ed97`.
It changes lazy roster derivation, the hidden mobile rail locator, and the
50-input sample cohort. The terminal affected run reports sourceUnchanged true.
Elm full (2,704 tests), mock Chromium, and stress-browser passed; paired E90
exited 2 with `observed-with-open-failures`, so the overall candidate40 run
failed. Candidate37 root/runtime/lab results were not rerun and remain scoped to
candidate37.

Candidate24 baseline emitted no performance rows: desktop failed the exact
item999 locator after 10,000ms; mobile hit its 180,000ms Playwright test timeout
after dataset-ready, with only context closure recorded. Candidate40 desktop
emitted one observation with 50/50 input samples and p95 39.8ms (under the
100ms limit), but its maximum ingestion long task was 248ms (over 200ms) and
raw cycle3-to-cycle5 heap growth was 75.4109479% (over 10%). Candidate40 mobile
failed exact item499 visibility after its 10,000ms locator timeout following
dataset-ready; the test took 2.6m and did not hit the 180-second Playwright
timeout. The baseline has no rows, so comparison is unavailable and no
performance improvement is established. Raw heap growth is not a retained-heap
leak measurement. The source attribution found no measurement defect; it could
not identify the application task responsible for the long task or explain the
baseline visibility failure.

The outer candidate40 runner exited 1 after saving the terminal receipts because
its final `json.dumps(..., flush=True)` raised a TypeError. The terminal
checkpoint binds both receipts and the final source guard; the lane was not
rerun to repair the print. Candidate40 made no transport-source changes, so it
did not rerun E91. Candidate39 E91 startup remains unknown (stderr fingerprint
only, 818 bytes); the held candidate40 transport runner remains unverified.
Receipts: [candidate40 source manifest](evidence/source-candidate-40.json),
[affected receipt](evidence/affected-candidate-40.json),
[paired E90 receipt](evidence/paired-observation-candidate-40.json),
[terminal checkpoint](evidence/wave40-terminal-checkpoint.json), and
[bounded source-cost attribution](evidence/E90-source40-cost-attribution.json).

## Historical candidate 36 evidence checkpoint (2026-11-05)

The candidate-36 source cut is bound to manifest digest `a0253f25212636573d4a49b14fa6fcd4d57461a9b4e9fa3f7f5bb5a4172099aa`. Its affected-run receipt is `/tmp/onyx-elm-verification-final/affected-candidate-36.json`; the source was unchanged during execution, but the aggregate outcome is **failed** because two real lab cases failed. The wave36 terminal checkpoint is `/tmp/onyx-elm-verification-final/wave36-terminal-checkpoint.json`.

Candidate36 ran and passed runtime TypeScript plus 277 tests across 42 files, strict root/runtime TypeScript, root lint, Elm production compilation plus 2,699 Elm tests, Node smokes, expected-failure lane, Chromium mock 21/21, stress-browser, host-bridge schema/vector validation, and the authenticated two-node foundation (five assertions across guest/auth/browser and raw-wire checks, with cleanup). Root unit tests 7,631 across 611 files are reused from candidate35 after guarded source-input equality; they were not rerun on candidate36. Candidate numbers identify source cuts, not test totals.

The isolated lab receipts show both passing and unresolved paths. Two-node exact sessions passed 13/13 plus bootstrap; line3 logical sessions passed 19/19 plus bootstrap. Two-node and line3 logical history each passed 101/101 plus bootstrap. Two-node logical sessions failed one of 10 assertions on event-delivery cardinality; line3 exact sessions failed one of nine when the source returned `TEMPORARILY_UNAVAILABLE`; the cause remains unresolved. Rate-limit, equal-time-boundary, and fault-injection cases were blocked because the deterministic trigger was unavailable. These results do not accept the mapped T rows.

The initial candidate36 inventory reported 50 rows implementation-complete and E00, E32, E84 partial. A bounded independent E60/E63/E64 source review then found a specific E63 retirement defect: `retireWorkspace` deletes the bare owner key, while the intent-MAC cache uses the suffixed `${scope}\0intent-mac-v1` key. This is a concrete private-key-cache retirement failure; the review did not demonstrate cross-owner signing or decryption. The corrected candidate36 classification is **49 complete and 4 partial** (E00, E32, E63, E84). The initial 50/3 result remains historical rather than current independent evidence. At the candidate36 checkpoint, the bounded fix and lifecycle regression had been source-reviewed and integrated in Wave37 but had not yet been executed. Candidate36 remains its audited source snapshot and cannot certify later source. The normalized v2 aggregate is `/tmp/onyx-elm-verification-final/implementation-assessment-53-candidate36-v2.json` (SHA-256 `278e68f2d52cfe589d6e2610ae100f0fd87111a035cfd98832d03bf7b4b312fc`); it rebinds the final B artifact and the review correction. The earlier aggregate is preserved unchanged.

The candidate36 audit recorded these source gaps in that snapshot: E00's archive selector omits pinned `.zigversion` and the referenced native SDK patch; E32 has two concrete client defects plus a separate server continuation prerequisite for complete equal-time groups; E63 has the cache-retirement defect described above; E84 had a mounted same-browser loopback experiment but lacked the remote interoperability/refusal investigation path; E91 had an adapter but lacked the live authenticated listener and policy-equivalence investigation path. These are candidate36 findings, not claims about the later Wave37 source. E04's harness source was present while package delivery evidence remained pending. The T68/T69/T70 clause maps are restricted to E90 performance, E91 WebTransport, and E92 sleep/network/storage work respectively; E84 contains only its T67 interoperability clauses. See [implementation-status.json](implementation-status.json) for the 53 exact clause maps.

At the candidate36 checkpoint, formal acceptance was **2/53 E packages (E02 and E03), 0/74 T scenarios, and 0/11 M milestones**. The source38 row review above supersedes that package count; the candidate36 assessment still does not bind later source.

### Historical Wave37 integration checkpoint — before verification

The [Wave37 integration receipt](/tmp/onyx-elm-verification-final/wave37-integration.json) records the archive, performance, lab, history, and E63 cache-retirement updates, plus both E84 and E91 controllers, browser pages/specs, runners, strict configurations, and the shared namespace helper. The [transport investigation guide](transport-investigations.md) describes their observation scope and external limits. When this integration checkpoint was recorded, no tests, checks, or builds had run and candidate37 had not been cut. The source37 run and source38 follow-up are recorded in the current evidence section above; this older receipt is not an acceptance result.

## Reading status

`implementationStatus` describes source presence: `complete` means the
package's bounded implementation or design/harness deliverables are present;
`partial` names a concrete implementation gap; `unassessed` means the current
source has not been fully mapped. `packageDeliveryStatus` separately records
open verification, review, measurement, investigation, and external work.
`acceptanceStatus` remains independent: E00, E02, E03, and E04 have bounded
accepted reviews; every other package, scenario, and milestone remains pending.
An `unassessed` observation dimension means no receipt was established for that
dimension; it does not mean the implementation is absent. No test total, prose
claim, Git HEAD, or server `production_wired` field is an acceptance receipt by
itself.

Receipts must record the exact command, UTC time, exit/result, client source
manifest digest, relevant server source/artifact/config hashes, browser, OS,
network, and limits. Keep source, configuration permission, deployment, and
client observations independent. Redact credentials and user content; source
manifests contain paths and hashes, never file contents.

## Evidence references

- [Module ownership map](module-ownership.md) — current Elm module boundaries
  and direct Elm test imports.
- [Compatibility matrix](contracts.md) — §15 contract history, source-backed
  corrections, and remaining acceptance.
- [Browser, tab, and performance support](support-matrix.md) — explicitly
  supported, pending, and unproven cases.
- [Deterministic lanes](runner.md) — pinned test commands, runner behavior,
  transcript fixtures, and CI scope.
- [Prioritized package gaps](prioritized-gaps.md) — a non-acceptance planning
  sequence for substantive work after E10–E14.
- [Review source hash plan](reviews/source-hash-plan.md) — accepted E02/E03
  source bindings; the bounded E00/E04 row review is linked in the latest
  evidence checkpoint.

Candidate36 archive and manifest verified the selected source set, but its
source-closure selector omitted two required build inputs referenced by
workspace metadata: `.zigversion` and
`patches/@native-sdk__cli@0.6.2.patch`. Source37 added the bounded selector
correction and its regression passed; the source38 E00 review accepted that
closure work. Generated outputs, caches, dependency stores, and private
material remain excluded from the source archive.

Generate a fresh client source manifest after installing the pinned local
toolchain:

```sh
ELM_BIN=/path/to/elm ELM_TEST_BIN=/path/to/elm-test \
  node elm/tools/source-manifest.mjs > /tmp/onyx-elm-source-manifest.json
```

The manifest records SHA-256 and mode for each selected input plus exact tool
provenance. A reproducible POSIX archive and restore verification can be
captured separately with `node elm/tools/freeze-source-cut.mjs
/tmp/onyx-elm-source-cut`. Both commands write only under `/tmp`; a manifest or
archive is a source fingerprint, not a pass receipt.

## Candidate 26 evidence checkpoint — 2026-11-04

Candidate 26 is the last fully passing affected source cut. Its source manifest is
`c2f3a40addd912cd6f8115a1388ac6cc059899974f2eb5a51faa6a09cbf88ed0`; restored archive SHA-256 is
`4178c8d274d2c328491a7feedfef54aa56e3cd4d6ea6df64f63967afeb1fffae`. `affected-candidate-26.json` reports passed and confirms source
unchanged during the run. Subsequent E01 catalog/consumer work is not covered by
this cut. Candidate 33 later passed the expected-failure lane, but that result
is bound to candidate 33 and does not establish E04 acceptance or cover Wave 34.

Candidate 26 passed the full Elm suite (2,613), Chromium mock 20/20, stress
8/8, and the real two-node foundation's five assertions plus cleanup. Runtime
TypeScript (131 tests across 22 files) and lint (25) are unchanged-scope reuse
from candidate 25, not new candidate-26 runs. Candidate numbers are source cuts,
not test counts. Candidate 25's `elm/src/App.elm`/`AppTest.elm` correction
resolved the prior redaction-test oracle mismatch; candidate 26 adds no new
runtime or lint claim.

Candidate 25's verified storage-path optimization remains in the tested
lineage: immutable admitted-row reuse before normalization with bounded
exact-version/owner cleanup; per-put canonical-target retention reuse; atomic
messages+metadata merge with monotonic expiry-floor merge; one prune per target;
and strict 400-row/TTL limits including late-expired inserts. The 121-snapshot
regression passed with 123 puts, two transactions, and a normalization counter.
Redaction returned 122 public rows while an exact scoped durable tombstone
confirmed all 123 stored. This evidence does not close every storage or
owner-lifecycle scenario.

Earlier scoped lab receipts passed ordinary paths: logical two-node session
(raw 8 assertions plus Elm bootstrap), exact session (raw 9 plus bootstrap),
and logical history (observation 7: grouped cases containing 101 raw assertions,
plus one Elm bootstrap assertion). Aggregate session/history
receipts exited 2 for explicitly untested fault-injection, equal-time, and rate
gates; ordinary paths did not fail. Three-node exact local RESUME deadline and
logical DM mirror timeout remain unresolved observations, not proven deadlocks.
Candidate 26's two-node foundation separately passed five assertions (guest
browser canary 1, authenticated browser canary 1, raw TLS 2, binary-frame
negative 1) and cleanup. Full T27–T28 and broader cross-node/session/history
acceptance remain open.

The terminal candidate-26 paired performance receipt exited 2. Its baseline
failed production-v5 initialization; the current candidate timed out at 180
seconds while `joinConfiguredRooms` was sending joins. No metrics or numeric
comparison were recorded. The receipt's `performanceThresholdStatus` says
`thresholds-met`, but its observations are empty; that is vacuous and must be
treated as unavailable, not a pass. Sol is investigating. Do not claim measured
performance improvement or threshold success.

Candidate 27 was a frozen but failed source cut: strict runtime TypeScript
passed, but runtime tests passed 146/148 with two fixture assertion failures.
That cut is historical. Candidate 30 is the latest completed full affected
Elm run described here:
production and Elm tests compile, but Elm reports 2,635/2,664 tests passed
with 29 failures. Runtime TypeScript (148 tests across 23 files) and strict
TypeScript are unchanged-scope reuse from candidate 28, not candidate-30 runs.
Later Node, expected-failure, lint, Chromium, stress, and real-foundation lanes
were not run after the Elm failures. Candidate 30 is not an aggregate pass.

Candidate 31 later failed during Elm parsing, before the Elm suite and later
affected lanes. Wave 31 source authoring is a historical checkpoint. Candidate
33 later ran to a terminal failed affected-run receipt; Wave 34 corrections are
source-only and unverified, as described below. The E13 keyboard fixture ran in
candidate 33 and failed one journey; screen-reader and real-server acceptance
remain unestablished.

## Wave 34 actual-server-following correction — 2026-11-04

Candidate 33 was the terminal affected-run receipt before the Wave 34 correction
source. Receipt: `/tmp/onyx-elm-verification-final/affected-candidate-33.json`.
Its source manifest digest is
`a86ddd837be220fe7cbfc11d09c8401e7a99630d3266c4529be323cb81351d75`, archive
SHA-256 is
`7d43e61ad49b2d52dae075419b7790b5274d1852ee999d24cddab02277846755`, and the
receipt confirms `sourceUnchanged: true`; overall outcome is **failed**.

Candidate 33 stage results were mixed: host-bridge schema validation, root and
runtime TypeScript, root lint, Node smokes, expected-failure, stress-browser,
and authenticated two-node foundation stages passed. Runtime tests passed
249/268 (19 failed); Elm tests passed 2,669/2,697 (28 failed); Chromium passed
20/21 (one keyboard journey failed); root unit tests passed 7,613/7,628 (15
failed). Two-node session/history aggregate receipts exited 2 with blocked
acceptance gates. The two three-node session variants failed. Candidate 33 is
not an aggregate pass; its individual stage receipts remain scoped to that
source digest.

Wave 34 is a source-only correction after candidate 33. The server-follower
artifact `/tmp/onyx-elm-verification-final/wave34-server-follower-correction.json`
(SHA-256 `93e03daa6a972ee57267ec7cb25b6f9b71c42f599f0067af66735bc4c1c11487`)
clarifies that semantic Event Spine publication does not replace the actual
caller-facing IRC reply. Preserve source-backed caller `EVENT` forms for
MEDIA/WEBAUTHN, and actual NOTICE, standard FAIL/WARN, prefixless failures,
direct replies, and command-specific forms where those are what the server
emits. Do not invent universal EVENT wire forms or synthetic NOTICE/EVENT
translations. This correction does not modify the server.

At the Wave34 checkpoint, current source corrections and the isolated lab's
source-supported OPER plus SQUIT/CONNECT fault scenario were not yet bound to a
new source cut or execution receipt. The lab scenario was being authored
locally; its behavior remained pending. No tests, typechecks, builds, browser
runs, or lab runs had established the Wave34 source at that checkpoint.
Candidate33 results did not transfer to it. This is historical status; source37
and source38 evidence appears above.

The ledger now carries 170 atomic T assertion definitions mapped to T01–T74.
They are definitions only: every scenario and atomic assertion remains pending,
and the source-map's candidate test references are not acceptance evidence.
At the Wave34 checkpoint, formal acceptance was 2/53 E packages, 0/74 T
scenarios, and 0/11 M milestones; E02 and E03 had bounded accepted reviews.
The latest source38 checkpoint above records the later E00/E04 row decisions.
Source presence, review, and candidate-33 stage passes do not imply scenario,
milestone, cohort, or release acceptance.

Contract evidence stays source-candidate-scoped: 123 client and 24 server
contract tests at candidate 6, and candidate-7 concordance from two validators.
Candidate-5 E02 disagreement is historical. Candidate-26 client checker and v2
contract hashes match the candidate-7 receipt; the server checker hash is
recorded in the ledger. E02 accepts only contract correction and validator
concordance; E03 accepts only written planning/support decisions. Candidate
33's expected-failure lane passed after E01 consumer changes; that result is
candidate33-only and is not current-source evidence. E04 was pending at the
Wave34 checkpoint; its source37 proof and source38 row review are recorded
above. Do not extend the historical reviews to M0, T scenarios, browser cohorts,
or release. At Wave34, E00, E01, E04, all T/M rows, and all other package rows
remained pending. See the [integration closure]
(integration-closure.md) and ledger for review scope and external prerequisites.

## Historical candidate 34 terminal checkpoint and Wave35 source — 2026-11-05

Candidate 34 was a terminal affected run before candidate 36 and failed. Receipt:
`/tmp/onyx-elm-verification-final/affected-candidate-34.json`; source manifest
`dfebd14c11443185eb90ea207e958da83b39f71e4cc541862f9972a5c9416906`, archive
SHA-256 `f1a263c2a8e2ff58f807606937d60de02e7c6224a9d51174cc9bfe06f8957fff`,
`sourceUnchanged: true`. Root tests passed 7,626/7,629 across 611 files;
runtime tests passed 274/276; Elm passed 2,688/2,699; Chromium passed 20/21.
Schema validation, root/runtime TypeScript, lint, Node smokes, expected-failure,
stress, and the authenticated two-node foundation passed. Candidate 34 is not
an aggregate pass.

Lab receipts preserve scoped outcomes: two-node ordinary session assertions
passed (logical 8/8 and exact 9/9, each with browser bootstrap 1/1), while
fault-injection assertions were blocked. In the line3 logical session receipt,
mesh-link registration timed out before the expected 381 response because the
operator/group prerequisite was unavailable. The line3 exact receipt observed
`TEMPORARILY_UNAVAILABLE` during detached restore; its cause is unresolved.
History ordinary assertions passed 101/101 with browser bootstrap 1/1; rate-limit
and equal-time assertions were blocked. These receipts do not accept scenarios.

At the candidate34 checkpoint, Wave35 fixture corrections were being authored
in an isolated copy and had not been tested. They did not change candidate 34's
receipt or establish acceptance. Formal acceptance then remained 2/53 E
packages, 0/74 T scenarios, and 0/11 M milestones. Later E00/E04 decisions are
recorded in the source38 checkpoint above; no scenario or milestone status
advances.

