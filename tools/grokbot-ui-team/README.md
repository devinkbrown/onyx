# Onyx Grokbot UI team

This is the Onyx-only adaptation of the private Grok Bot team pattern used for
the legal workspace. It is a planning, handoff, and verification boundary for
the public website and the SolidJS client. It does not read, write, or steer the
Uber `.case` team.

## Ownership

- Grokbot owns the UI and website implementation lanes described in `team.json`.
- Grokbot's dedicated QA testers independently exercise every UI slice and own
  defect reproduction, retest, and regression evidence; they are read-only.
- Grokbot owns UI research, implementation, QA, browser validation, and the UI
  launch packet. Codex is reserved for a proven server contract and server-side
  integration only.
- The Server Feature Research Studio gives Grokbot a bounded, read-only lane to
  map current Onyx Server capabilities into UI states, copy, recovery flows,
  and acceptance criteria. It may inspect server source/docs/tests but cannot
  edit the server.
- `src/daemon/server.zig` remains owned only by the Onyx Server integrator.
- Astra is not an active UI owner or execution dependency for this organization.

The package includes a pinned local copy of the Grokbot CLI. Runtime is still
guarded: it reads the existing Grokbot/Cursor access token from
`/home/kain/.config/cursor/auth.json` only in memory, provisions only the
Onyx-prefixed remote roster, and never points at Legal's workspace or receipts.
The xAI OAuth credential in `~/.grok/auth.json` belongs to the standalone Grok
coding CLI and is deliberately not sent to the Grokbot gateway.

## Check the team

```sh
node tools/grokbot-ui-team/team.mjs check
node --test tools/grokbot-ui-team/control_plane.node-test.mjs tools/grokbot-ui-team/dispatch.node-test.mjs
```

Before any future remote Grok Bot operation, use a separately installed or
explicitly configured `gbot` binary, a UI-prefixed roster, and a distinct
session/receipt directory. Never point it at `/home/kain/uber/.case`, reuse a
Legal group, or use Legal's receipt files as UI evidence.

Check the remote agent computer before dispatching additional work:

```sh
ONYX_GROKBOT_CREDENTIAL_FILE=/home/kain/.config/cursor/auth.json \
ONYX_GROKBOT_WORKSPACE=/home/kain/onyx \
ONYX_GROKBOT_ISOLATION_ACK=SEPARATE_ONYX_GROKBOT_GATEWAY \
node tools/grokbot-ui-team/health.mjs
```

Exit status 2 means a planned agent has a non-retryable remote failure such as
`SAND-E0405`; the dispatcher refuses to enqueue more work in that state. The
safe recovery is in the Grok Bot app: Retry or reopen the conversation, restart
the app, then Recover or Update Agent Computer. Re-run the health probe after
the remote records show a healthy turn. Do not reset the Agent Computer without
preserving unsynced work and explicit operator approval.

The guarded dispatcher is `dispatch.mjs`. It considers only explicit
`ONYX_GROKBOT_*` variables, requires the acknowledgement
`SEPARATE_ONYX_GROKBOT_GATEWAY`, and uses the copied CLI by default. The
provisioner is `provision.mjs`; it is create-only and idempotent:

```sh
export ONYX_GROKBOT_CREDENTIAL_FILE=/home/kain/.config/cursor/auth.json
export ONYX_GROKBOT_WORKSPACE=/home/kain/onyx
export ONYX_GROKBOT_ISOLATION_ACK=SEPARATE_ONYX_GROKBOT_GATEWAY
node tools/grokbot-ui-team/provision.mjs create
```

After the roster is verified, dispatch bounded UI/QA work:

```sh
node tools/grokbot-ui-team/dispatch.mjs run all
```

Do not copy credentials into the repository or use the xAI `grok` CLI as the
worker. Codex remains reserved for a source-backed server handoff.

## Operating loop

1. Refresh the client base SHA and run `team.mjs check`.
2. Let Grokbot's Research, Brand/Web, Product, Design Systems, and Trust
   studios produce the experience brief and implementation packet.
3. Let Grokbot implement one declared UI writer lane at a time: public routes,
   shell/app surfaces, then theme/primitives.
4. Have the QA Test Studio run functional, cross-browser, accessibility,
   visual, performance, and recovery checks against the named candidate.
5. Require focused tests and browser evidence after each lane, with every
   defect retested before closure.
6. Keep server-facing UI claims tied to the Server Feature Map. Send only a
   concrete, client-observed, source-backed server contract to Codex. Grokbot
   never edits `/home/kain/onyx-server` directly.
7. Keep Codex idle for UI work; human authorization remains required for deploy
   and GitHub actions.

No generated transcripts, credentials, tokens, cookies, remote receipts, or
production output belong in this directory.
