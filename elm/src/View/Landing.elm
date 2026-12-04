module View.Landing exposing (landing, reference)

import App exposing (Model, Msg)
import Community
import Html exposing (Html, a, code, div, h1, h2, h3, li, main_, ol, p, section, span, strong, table, tbody, td, text, th, thead, tr, ul)
import Html.Attributes exposing (alt, attribute, class, height, href, id, src, tabindex, width)
import View.PublicFrame as PublicFrame


sourceUrl : String
sourceUrl =
    "https://github.com/devinkbrown/onyx"

serverUrl : String
serverUrl =
    "https://github.com/devinkbrown/onyx-server"


shot : { name : String, w : Int, h : Int, label : String, eager : Bool } -> Html msg
shot cfg =
    let
        base =
            "/marketing/" ++ cfg.name

        set ext =
            base ++ "-1x." ++ ext ++ " 1x, " ++ base ++ "-2x." ++ ext ++ " 2x"
    in
    Html.node "picture"
        []
        [ Html.node "source" [ attribute "type" "image/webp", attribute "srcset" (set "webp") ] []
        , Html.img
            [ class "site-shot-img"
            , src (base ++ "-1x.jpg")
            , attribute "srcset" (set "jpg")
            , width cfg.w
            , height cfg.h
            , alt cfg.label
            , attribute "decoding" "async"
            , attribute "loading"
                (if cfg.eager then
                    "eager"

                 else
                    "lazy"
                )
            ]
            []
        ]


landing : Model -> Html Msg
landing model =
    div [ class "site-landing community-landing" ]
        [ PublicFrame.skipLink "site-main"
        , PublicFrame.masthead (Just model.navMenuOpen) "/"
        , main_ [ id "site-main", class "site-landing-main community-main", tabindex -1, attribute "aria-label" "Onyx home" ]
            [ section [ class "community-hero", attribute "aria-labelledby" "community-hero-heading" ]
                [ div [ class "community-hero-copy" ]
                    [ p [ class "community-kicker" ] [ text (Community.mainRoom ++ " / Main room") ]
                    , h1 [ id "community-hero-heading" ] [ text "Find your people on Onyx." ]
                    , p [ class "community-lede" ] [ text Community.mainRoomDescription ]
                    , div [ class "site-cta community-actions" ]
                        [ a [ class "site-cta-primary", href (Community.inviteHref Community.mainRoom) ] [ text "Join as a guest" ]
                        , a [ class "site-cta-secondary", href "/community/" ] [ text "Explore rooms" ]
                        ]
                    , a [ class "community-return", href "/app/" ] [ text "Already part of Onyx? Open the app" ]
                    ]
                , Html.figure [ class "community-product" ]
                    [ shot { name = "room-desktop", w = 1280, h = 800, label = "An example of #root in the Onyx desktop client, with room messages and a member list.", eager = True }
                    , Html.figcaption [] [ text "The Onyx client · example conversation" ]
                    ]
                ]
            , section [ class "community-links", attribute "aria-label" "Get to know Onyx" ]
                [ a [ href "/guides/" ] [ strong [] [ text "Get started" ], span [] [ text "Find your way around rooms, messages, and calls." ] ]
                , a [ href "/guidelines/" ] [ strong [] [ text "House rules" ], span [] [ text "See how people are expected to treat each other here." ] ]
                , a [ href "/reference/" ] [ strong [] [ text "Technical reference" ], span [] [ text "Explore the protocols that connect clients to Onyx Server." ] ]
                ]
            ]
        , PublicFrame.footer "/" "Explore Onyx"
        ]


{-| The landing surface — spec sheet. -}
reference : Model -> Html Msg
reference model =
    div [ class "site-landing site-sheet" ]
        [ PublicFrame.skipLink "site-main"
        , PublicFrame.masthead (Just model.navMenuOpen) "/reference/"
        , main_ [ id "site-main", class "site-landing-main site-sheet-main", tabindex -1, attribute "aria-label" "Onyx home" ]
            [ specHeader
            , identityStrip
            , surfaceIndex
            , transportSection
            , commandSection
            , capSection
            , modeSection
            , meshSection
            , mediaSection
            , appShotsSection
            , wireSection
            , closeSection
            ]
        , PublicFrame.footer "/reference/" "Explore Onyx"
        ]


specHeader : Html Msg
specHeader =
    section [ class "site-sheet-head", attribute "aria-labelledby" "spec-heading" ]
        [ div [ class "site-sheet-head-row" ]
            [ span [ class "site-sheet-eyebrow" ] [ text "ONYX — IRC CLIENT FOR ONYX SERVER 0.12.0" ]
            , span [ class "site-sheet-doc" ] [ text "SPEC SHEET · COLLOQUIAL BUILD / TECHNICAL REFERENCE" ]
            ]
        , h1 [ id "spec-heading", class "site-sheet-title" ]
            [ text "Onyx"
            , span [ class "site-sheet-title-sub" ] [ text " — IRCv3 / IRCX client for Onyx Server" ]
            ]
        , p [ class "site-sheet-lede" ]
            [ text "Elm 0.19 single-page client. Runs in the browser over wss against a server with "
            , strong [] [ text "47 caps, 179 command spellings, and a full mode system." ]
            , text " This page is the coverage sheet — the server surfaces this client implements, in one place."
            ]
        , div [ class "site-cta site-sheet-cta" ]
            [ a [ class "site-cta-primary", href "/app/" ] [ text "Open Onyx" ]
            , a [ class "site-cta-secondary", href "/invite?join=%23root" ] [ text "Public room #root" ]
            , a [ class "site-cta-link", href sourceUrl ] [ text "Source" ]
            , a [ class "site-cta-link", href serverUrl ] [ text "Onyx Server" ]
            ]
        , div [ class "site-sheet-note" ]
            [ span [ attribute "aria-hidden" "true" ] [ text "▸ " ]
            , text "No marketing — counts are taken from live server source: live_cap_metadata.zig (47), protocol_inventory.zig (CHANMODES/ISUPPORT), command registry (174 + 5 lower)."
            ]
        ]


identityStrip : Html Msg
identityStrip =
    section [ class "site-sheet-strip", attribute "aria-label" "Identity" ]
        [ ul [ class "site-sheet-strip-list" ]
            [ li [ class "site-sheet-stat" ] [ span [ class "site-sheet-stat-k" ] [ text "NETWORK" ], span [ class "site-sheet-stat-v" ] [ text "Onyx" ], span [ class "site-sheet-stat-d" ] [ text "wire NETWORK name" ] ]
            , li [ class "site-sheet-stat" ] [ span [ class "site-sheet-stat-k" ] [ text "TRANSPORT" ], span [ class "site-sheet-stat-v" ] [ text "wss :8080" ], span [ class "site-sheet-stat-d" ] [ text "TLS 1.3 · UTF8ONLY" ] ]
            , li [ class "site-sheet-stat" ] [ span [ class "site-sheet-stat-k" ] [ text "ENGINE" ], span [ class "site-sheet-stat-v" ] [ text "onyx-server 0.12.0" ], span [ class "site-sheet-stat-d" ] [ text "pure Zig · no C interop" ] ]
            , li [ class "site-sheet-stat" ] [ span [ class "site-sheet-stat-k" ] [ text "LICENSE" ], span [ class "site-sheet-stat-v" ] [ text "AGPL-3.0+" ], span [ class "site-sheet-stat-d" ] [ text "client + server" ] ]
            ]
        ]


surfaceIndex : Html Msg
surfaceIndex =
    section [ class "site-sheet-index", attribute "aria-labelledby" "index-heading" ]
        [ h2 [ id "index-heading", class "site-sheet-h2" ] [ text "Index" ]
        , ol [ class "site-sheet-index-list" ]
            [ li [] [ a [ href "#s-transport" ] [ text "Transport & registration" ] ]
            , li [] [ a [ href "#s-commands" ] [ text "179 commands" ] ]
            , li [] [ a [ href "#s-caps" ] [ text "47 capabilities" ] ]
            , li [] [ a [ href "#s-modes" ] [ text "Modes" ] ]
            , li [] [ a [ href "#s-mesh" ] [ text "Mesh & event spine" ] ]
            , li [] [ a [ href "#s-media" ] [ text "Media" ] ]
            , li [] [ a [ href "#s-shots" ] [ text "The app" ] ]
            , li [] [ a [ href "#s-wire" ] [ text "Wire sample" ] ]
            ]
        ]


transportSection : Html Msg
transportSection =
    section [ id "s-transport", class "site-sheet-section", attribute "aria-labelledby" "transport-heading" ]
        [ h2 [ id "transport-heading", class "site-sheet-h2" ] [ text "1 — Transport & registration" ]
        , p [ class "site-sheet-p" ] [ text "Onyx Server is modern-only: no STARTTLS, no WEBIRC, no identd, no DCC proxy, no OPER, no NickServ pseudo-clients. Services are server commands." ]
        , table [ class "site-sheet-table" ]
            [ thead [] [ tr [] [ th [] [ text "Port" ], th [] [ text "Transport" ], th [] [ text "Use" ], th [] [ text "Client" ] ] ]
            , tbody []
                [ tr [] [ td [] [ text "6667" ], td [] [ text "Plaintext TCP" ], td [] [ text "Dev / local only" ], td [ class "site-sheet-cell-muted" ] [ text "—" ] ]
                , tr [] [ td [] [ text "6697" ], td [] [ text "Implicit TLS" ], td [] [ text "TLS IRC 1.3 + hardened 1.2" ], td [ class "site-sheet-cell-muted" ] [ text "fallback" ] ]
                , tr [] [ td [] [ strong [] [ text "8080" ] ], td [] [ strong [] [ text "Secure WebSocket (wss)" ] ], td [] [ text "Browser clients" ], td [ class "site-sheet-cell-ok" ] [ text "✓ Onyx uses this" ] ]
                , tr [] [ td [] [ text "6900" ], td [] [ text "Mesh Mooring PQ" ], td [] [ text "Server ↔ server only" ], td [ class "site-sheet-cell-muted" ] [ text "not for clients" ] ]
                ]
            ]
        , div [ class "site-sheet-two" ]
            [ div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "Registration" ]
                , code [ class "site-sheet-code" ] [ text "CAP LS 302 → CAP REQ :… → AUTHENTICATE → NICK → USER → CAP END" ]
                , p [ class "site-sheet-p" ] [ text "One IRC message per WS frame, no trailing CRLF. Client splits each frame on /\\r?\\n/ without carrying a remainder. Welcome burst 001–005 + MOTD." ]
                ]
            , div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "TLS" ]
                , p [ class "site-sheet-p" ] [ text "1.3 plus AEAD/ECDHE-only 1.2. No compression, no renegotiation, no plaintext→TLS upgrade. Dual-stack IPv6 listeners." ]
                , p [ class "site-sheet-p" ] [ text "ISUPPORT NETWORK=Onyx · CHANTYPES=#& · NICKLEN=64 · CASEMAPPING=ascii · UTF8ONLY · PROTOCOL: wss." ]
                ]
            ]
        ]


commandSection : Html Msg
commandSection =
    section [ id "s-commands", class "site-sheet-section", attribute "aria-labelledby" "commands-heading" ]
        [ h2 [ id "commands-heading", class "site-sheet-h2" ] [ text "2 — 179 command spellings" ]
        , p [ class "site-sheet-p" ] [ text "174 registry names (incl. MODLIST) + 5 lower-connection (PASS/USER/CAP/AUTHENTICATE/PING). Each family covers a task surface; COMMANDS <name> reports the effective surface for the caller." ]
        , table [ class "site-sheet-table" ]
            [ thead [] [ tr [] [ th [] [ text "Module" ], th [] [ text "Commands" ], th [] [ text "Client surface" ] ] ]
            , tbody []
                [ tr [] [ td [] [ text "query.info" ], td [ class "site-sheet-mono" ] [ text "VERSION TIME ADMIN INFO DIRECTORY MOTD LUSERS USERS LINKS MAP CHANSTATS" ], td [] [ text "Info & motd panels" ] ]
                , tr [] [ td [] [ text "channel.ops" ], td [ class "site-sheet-mono" ] [ text "JOIN PART NAMES MODE KICK INVITE TOPIC KNOCK CREATE RENAME CHANBADWORDS PRESET" ], td [] [ text "Rail, header, bans" ] ]
                , tr [] [ td [] [ text "messaging" ], td [ class "site-sheet-mono" ] [ text "PRIVMSG NOTICE TAGMSG REDACT EDIT CHATHISTORY SEARCH MARKREAD PINS METADATA MONITOR SILENCE" ], td [] [ text "Thread, search, inbox" ] ]
                , tr [] [ td [] [ text "accounts" ], td [ class "site-sheet-mono" ] [ text "REGISTER VERIFY IDENTIFY TOTP RECOVERYCODES LOGOUT DROP SETPASS RESETPASS ACCOUNTINFO ACCOUNT SASLINFO ACCOUNTSET GHOST RECOVER RELEASE CHANNEL CS SESSION SESSIONTOKEN CERTADD WEBAUTHN KEYTRANS E2EEKEY E2EEGROUP IDENTITY CERTLIST CERTDEL RECOGNIZE LISTCHANS" ], td [] [ text "You, passkeys, sessions" ] ]
                , tr [] [ td [] [ text "ircx" ], td [ class "site-sheet-mono" ] [ text "IRCX ISIRCX DATA REQUEST REPLY WHISPER PROP ACCESS SACCESS AUTH EVENT MODEX LISTX" ], td [] [ text "IRCX props, DATA, EVENTS" ] ]
                , tr [] [ td [] [ text "oper.security" ], td [ class "site-sheet-mono" ] [ text "OPER REHASH GRANT REVOKE GRANTS KILL CLOSE DRAIN UNREJECT WARD SPAMTRAP KLINE DLINE XLINE SHUN UNSHUN ABUSE GLOBAL OPERMOTD DIE RESTART CONNECT SQUIT TRACE ETRACE STATS TESTLINE TESTMASK USERIP DEBUG AUDIT SESSIONS MESH NETSTAT ROUTE NETHEALTH CONFIG DIAG" ], td [] [ text "Moderation, diagnostics" ] ]
                , tr [] [ td [] [ text "user.query" ], td [ class "site-sheet-mono" ] [ text "ISON USERHOST WHOIS LIST WHO WHOX WHOWAS AWAY SETNAME NICK QUIT ACCEPT HELP HELPOP AUTOJOIN GROUP WELCOME" ], td [] [ text "Roster, WHOIS, help" ] ]
                , tr [] [ td [] [ text "feature.misc" ], td [ class "site-sheet-mono" ] [ text "VHOST PRIVACY PRIVS FILTER POLICY OUTHOOK BOTGRANT DEFER UNFURL APPEAL CHALLENGE HOLD QUARANTINE BOTCMD MEDIA MEMO WEBPUSH ACTIVITY GEOIP SUMMON PONG" ], td [] [ text "Policies, bots, media" ] ]
                ]
            ]
        ]


capSection : Html Msg
capSection =
    section [ id "s-caps", class "site-sheet-section", attribute "aria-labelledby" "caps-heading" ]
        [ h2 [ id "caps-heading", class "site-sheet-h2" ] [ text "3 — 47 capabilities" ]
        , p [ class "site-sheet-p" ] [ text "live_cap_metadata.zig declares 47 names over 46 CapIds (two no-implicit-names spellings share one ID). SASL and STS depend on runtime policy." ]
        , table [ class "site-sheet-table" ]
            [ thead [] [ tr [] [ th [] [ text "Capability" ], th [] [ text "CAP LS 302 value" ], th [] [ text "Effect" ] ] ]
            , tbody []
                [ tr [] [ td [ class "site-sheet-mono" ] [ text "server-time / message-tags / echo-message" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "Tags, echo" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "sasl" ], td [ class "site-sheet-mono" ] [ text "PLAIN,EXTERNAL,SCRAM-SHA-256" ], td [] [ text "Registration auth" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "draft/chathistory · draft/search" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "History, SEARCH index" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "draft/message-editing / -redaction" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "Edit / redact" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "draft/react / -reply / -typing / -read-marker" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "Reactions, replies, typing, markers" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "onyx/session-sync · onyx/bouncer" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "Sibling mirror, auto rewind" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "onyx/topics · onyx/e2ee" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "+onyx/topic, +onyx/e2ee tag" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "onyx/2fa" ], td [ class "site-sheet-mono" ] [ text "IDENTIFY" ], td [] [ text "2FA assertion" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "onyx/privacy" ], td [ class "site-sheet-mono" ] [ text "umode=DGIZTVW,cmode=cBK" ], td [] [ text "Enforced privacy modes" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "extended-join / account-notify / account-tag" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text "Presence lifecycle" ] ]
                , tr [] [ td [ class "site-sheet-mono" ] [ text "batch / labeled-response / standard-replies" ], td [ class "site-sheet-cell-muted" ] [ text "—" ], td [] [ text " framing, FAIL/WARN" ] ]
                ]
            ]
        ]


modeSection : Html Msg
modeSection =
    section [ id "s-modes", class "site-sheet-section", attribute "aria-labelledby" "modes-heading" ]
        [ h2 [ id "modes-heading", class "site-sheet-h2" ] [ text "4 — Modes" ]
        , div [ class "site-sheet-two" ]
            [ div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "Member ladder — PREFIX=(YQqov)*!.@+" ]
                , table [ class "site-sheet-table site-sheet-table-sm" ]
                    [ thead [] [ tr [] [ th [] [ text "Prefix" ], th [] [ text "Mode" ], th [] [ text "Rank" ] ] ]
                    , tbody []
                        [ tr [] [ td [ class "site-sheet-mono" ] [ text "*" ], td [ class "site-sheet-mono" ] [ text "Y" ], td [] [ text "network oper · derived" ] ]
                        , tr [] [ td [ class "site-sheet-mono" ] [ text "!" ], td [ class "site-sheet-mono" ] [ text "Q" ], td [] [ text "founder · 4" ] ]
                        , tr [] [ td [ class "site-sheet-mono" ] [ text "." ], td [ class "site-sheet-mono" ] [ text "q" ], td [] [ text "owner · 3" ] ]
                        , tr [] [ td [ class "site-sheet-mono" ] [ text "@" ], td [ class "site-sheet-mono" ] [ text "o" ], td [] [ text "op · 2" ] ]
                        , tr [] [ td [ class "site-sheet-mono" ] [ text "+" ], td [ class "site-sheet-mono" ] [ text "v" ], td [] [ text "voice · 1" ] ]
                        ]
                    ]
                , p [ class "site-sheet-p" ] [ text "CHANMODES=beIZ,k,lfj,imntsCTNgSMWOAphuadErzxwVUFDcBK · STATUSMSG=!.@+ · CHANLIMIT=#&:50 · MODES=4 (1 on live nodes)." ]
                ]
            , div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "User modes (client-writable)" ]
                , ul [ class "site-sheet-list" ]
                    [ li [] [ text "i invisible · B bot · D deaf · g callerid · C no-ctcp · R regonly-pm · p hide-chans · Q no-forward · H hide-oper · P media-private · j override · G common-chan · Z tls-only-pm · I hide-idle · V no-invite · W whois-notify · T no-chan-notice" ]
                    ]
                , p [ class "site-sheet-p" ] [ text "Server-managed: o a r x · Oper cross-user: +z GAG, +M/+P media." ]
                , h3 [ class "site-sheet-h3" ] [ text "Channel flags" ]
                , p [ class "site-sheet-p" ] [ text "List b/e/I/Z · param k/l/j/f · flags i m n t s C T N M S g W O A + IRCX p h u a d E r z x w V U F D c B K." ]
                ]
            ]
        ]


meshSection : Html Msg
meshSection =
    section [ id "s-mesh", class "site-sheet-section", attribute "aria-labelledby" "mesh-heading" ]
        [ h2 [ id "mesh-heading", class "site-sheet-h2" ] [ text "5 — Mesh & Event Spine" ]
        , p [ class "site-sheet-p" ] [ text "Undertow CRDT projection, Mooring PQ links, signed-origin events, retained replay authority. MESSAGE_V2: stable signed identity/time, transactional publication, Helix-preserved RAM custody." ]
        , table [ class "site-sheet-table" ]
            [ thead [] [ tr [] [ th [] [ text "Surface" ], th [] [ text "Detail" ] ] ]
            , tbody []
                [ tr [] [ td [] [ text "Mesh links" ], td [] [ text "Mooring authenticated encrypted transport · pinned direct neighbours · bounded repair · MESH REHEARSE / AUTOPILOT / MATRIX / REPAIR-PLAN" ] ]
                , tr [] [ td [] [ text "Event Spine" ], td [] [ text "Typed EVENT/OBSERVE · CATALOG / PRESET / SUMMARY · bounded replay · server replaces snote/wallops with EVENT lines" ] ]
                , tr [] [ td [] [ text "Presence" ], td [] [ text "Durable mesh presence carried across Helix (0.10.3+)" ] ]
                , tr [] [ td [] [ text "Media plane" ], td [] [ text "Native Cadence UDP + WebRTC SRTP/DTLS + browser binary-WS relay · SFU planners CODECS/PRIORITY/RECOVERY/STAGE/METRICS · quality SOUNDCHECK/HEALTH/LAYOUT/CONTENT" ] ]
                , tr [] [ td [] [ text "Ops" ], td [] [ text "CONFIG PREVIEW|AUDIT · DIAG BUNDLE|LATENCY|MEMORY|SECURITY|HELIX · SESSION HEALTH|INSPECT · HELP SEARCH · 28-row Prometheus counters" ] ]
                ]
            ]
        , div [ class "site-sheet-shot" ]
            [ div [ class "site-device site-device--browser" ]
                [ div [ class "site-device-bar", attribute "aria-hidden" "true" ]
                    [ span [] [], span [] [], span [] [], span [ class "site-device-url" ] [ text "eshmaki.me/app" ] ]
                , div [ class "site-device-screen" ]
                    [ shot { name = "room-desktop", w = 1280, h = 800, label = "The Onyx app on a computer: a room with messages, the room list, and members.", eager = False } ]
                ]
            ]
        ]


mediaSection : Html Msg
mediaSection =
    section [ id "s-media", class "site-sheet-section", attribute "aria-labelledby" "media-heading" ]
        [ h2 [ id "media-heading", class "site-sheet-h2" ] [ text "6 — Media" ]
        , p [ class "site-sheet-p" ] [ text "MEDIA control, SFU planners and quality advisors. Native Cadence UDP, selected WebRTC, browser binary-WS relay. Client-held E2EE control, transcode-free native/WebRTC bridge." ]
        , div [ class "site-sheet-two" ]
            [ div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "Voice calls" ]
                , p [ class "site-sheet-p" ] [ text "Started inside any room. Joining is always a choice — never pulled in. Sign-in required to start. +M media-tx-deny and +P media-private enforced." ]
                ]
            , div [ class "site-sheet-box" ]
                [ h3 [ class "site-sheet-h3" ] [ text "Recording" ]
                , p [ class "site-sheet-p" ] [ text "Opt-in bounded packet journals, async write/rotation/manifest, room consent policy, retention and quotas. Active/retired custody can block Helix." ]
                ]
            ]
        ]


appShotsSection : Html Msg
appShotsSection =
    section [ id "s-shots", class "site-sheet-section", attribute "aria-labelledby" "shots-heading" ]
        [ h2 [ id "shots-heading", class "site-sheet-h2" ] [ text "7 — The app" ]
        , p [ class "site-sheet-p" ] [ text "The same client on a phone: room, encrypted DM, and inbox." ]
        , div [ class "site-sheet-shot-row" ]
            [ div [ class "site-sheet-shot-cell" ] [ div [ class "site-device site-device--phone" ] [ div [ class "site-device-screen" ] [ shot { name = "room-phone", w = 390, h = 844, label = "Onyx room on phone.", eager = False } ] ] ]
            , div [ class "site-sheet-shot-cell" ] [ div [ class "site-device site-device--phone" ] [ div [ class "site-device-screen" ] [ shot { name = "dm-phone", w = 390, h = 844, label = "Encrypted DM.", eager = False } ] ] ]
            , div [ class "site-sheet-shot-cell" ] [ div [ class "site-device site-device--phone" ] [ div [ class "site-device-screen" ] [ shot { name = "inbox-phone", w = 390, h = 844, label = "Inbox.", eager = False } ] ] ]
            ]
        ]


wireSection : Html Msg
wireSection =
    section [ id "s-wire", class "site-sheet-section", attribute "aria-labelledby" "wire-heading" ]
        [ h2 [ id "wire-heading", class "site-sheet-h2" ] [ text "8 — Wire sample" ]
        , p [ class "site-sheet-p" ] [ text "One frame per WS message, no trailing CRLF. Client splits on /\\r?\\n/ only — never buffers across frames." ]
        , div [ class "site-sheet-wire" ]
            [ div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag" ] [ text "C→S" ], code [ class "site-sheet-code" ] [ text "CAP LS 302" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag" ] [ text "C→S" ], code [ class "site-sheet-code" ] [ text "CAP REQ :server-time message-tags batch draft/chathistory echo-message" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag" ] [ text "C→S" ], code [ class "site-sheet-code" ] [ text "NICK theo" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag" ] [ text "C→S" ], code [ class "site-sheet-code" ] [ text "USER theo 0 * :Theo" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag" ] [ text "C→S" ], code [ class "site-sheet-code" ] [ text "CAP END" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag site-sheet-wire-tag--s" ] [ text "S→C" ], code [ class "site-sheet-code" ] [ text ":eshmaki.me 001 theo :Welcome to Onyx, theo — you are theo!t@host" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag site-sheet-wire-tag--s" ] [ text "S→C" ], code [ class "site-sheet-code" ] [ text ":eshmaki.me 005 theo NETWORK=Onyx CHANTYPES=#& PREFIX=(YQqov)*!.@+ CHANMODES=beIZ,k,lfj,... WHOX UTF8ONLY" ] ]
            , div [ class "site-sheet-wire-line" ] [ span [ class "site-sheet-wire-tag site-sheet-wire-tag--s" ] [ text "S→C" ], code [ class "site-sheet-code" ] [ text ":eshmaki.me 375 theo :- eshmaki.me Message of the Day" ] ]
            ]
        , p [ class "site-sheet-p" ] [ text "Labeled batch, FAIL/WARN, and standard replies frame the rest." ]
        ]


closeSection : Html Msg
closeSection =
    section [ class "site-sheet-close", attribute "aria-labelledby" "close-heading" ]
        [ div [ class "site-sheet-close-panel" ]
            [ div []
                [ h2 [ id "close-heading", class "site-sheet-h2" ] [ text "Spec ends. Client starts at " ]
                , a [ class "site-sheet-mono", href "/app/" ] [ text "/app" ]
                , text "."
                , p [ class "site-sheet-p" ] [ text "Open Onyx, pick a name (guest or account), join #root or make a room. History is kept on this device; E2EE requires both devices to support it." ]
                ]
            , div [ class "site-sheet-close-actions" ]
                [ a [ class "site-cta-primary", href "/app/" ] [ text "Open Onyx" ]
                , a [ class "site-cta-link", href "/about/" ] [ text "About" ]
                , a [ class "site-cta-link", href "/download/" ] [ text "Install" ]
                ]
            ]
        ]
