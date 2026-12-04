module SecElmStateTest exposing (suite)

{-| Security + internals fix pass ("elmstate" lane): casemapping-consistent
conversation keys, vault merge identity, peer-controlled growth caps, owner
quarantine, CTCP reply budget and encrypted-link-preview suppression. Every
vector here failed before its fix.
-}

import App exposing (..)
import Media
import Wire
import Dict
import Expect
import SeenMessageIds
import Set
import Test exposing (..)
import Time
import VaultSeenIds


feed : Model -> String -> ( Model, List Outbound )
feed model line =
    update (WsLineReceived line) model


feedAll : Model -> List String -> Model
feedAll model lines =
    List.foldl (\line acc -> Tuple.first (feed acc line)) model lines


owner : { ownerRef : String, networkId : String, accountId : Maybe String, accountGeneration : Int, connectionGeneration : Int }
owner =
    { ownerRef = "test_owner_000000000000000000000000"
    , networkId = "test_network"
    , accountId = Just "alice"
    , accountGeneration = 1
    , connectionGeneration = 1
    }


{-| A registered client under the live server's CASEMAPPING=rfc1459. -}
rfc : Model
rfc =
    feedAll { blank | ourNick = "me", runtimeOwnerStamp = Just owner, nowMs = 1000 }
        [ ":s 001 me :welcome"
        , ":s 005 me CASEMAPPING=rfc1459 :supported"
        ]


rowsAt : String -> Model -> List ChatMessage
rowsAt key model =
    Maybe.withDefault [] (Maybe.map .messages (Dict.get key model.channels))


persistedBodies : List Outbound -> List String
persistedBodies outs =
    List.concatMap
        (\o ->
            case o of
                VaultPersist p ->
                    List.map .body p.rows

                _ ->
                    []
        )
        outs


suite : Test
suite =
    describe "Security fix pass (elmstate)"
        [ casemapping
        , encryptedPreviews
        , ownerQuarantine
        , editGuards
        , reactionCaps
        , vaultMergeIds
        , unsolicitedHistory
        , seenMsgidLedger
        , joinRosterCap
        , ctcpBudget
        , retention
        , previewSets
        , plaintextFill
        , mediaPerChannel
        ]


casemapping : Test
casemapping =
    describe "elm-state-1 / elm-parsers-1: one casemapping key for every conversation map"
        [ test "a PRIVMSG to #[room] lands in the joined #{room}" <|
            \_ ->
                let
                    joined =
                        feedAll rfc [ ":me!u@h JOIN #[room]", "@msgid=r1 :bob!u@h PRIVMSG #[room] :hello" ]
                in
                Expect.equal [ "hello" ] (List.map .body (List.filter (\m -> m.msgid == Just "r1") (rowsAt "#{room}" joined)))
        , test "selfInRoom resolves #[room] after a self JOIN" <|
            \_ ->
                Expect.equal True (selfInRoom (feedAll rfc [ ":me!u@h JOIN #[room]" ]) "#[room]")
        , test "a DM from bob^ reaches the vault" <|
            \_ ->
                let
                    ( dm, _ ) =
                        feed rfc "@msgid=d1 :bob^!u@h PRIVMSG me :hello vault"

                    ( _, tickOut ) =
                        update (Tick (Time.millisToPosix 5000)) dm
                in
                Expect.equal True (List.member "hello vault" (persistedBodies tickOut))
        , test "a REDACT from bob^ redacts the DM row" <|
            \_ ->
                let
                    redacted =
                        feedAll rfc [ "@msgid=d1 :bob^!u@h PRIVMSG me :oops", ":bob^!u@h REDACT me d1 :gone" ]

                    rows =
                        List.concatMap (\c -> List.filter (\m -> m.msgid == Just "d1") c.messages) (Dict.values redacted.channels)
                in
                Expect.equal [ True ] (List.map .redacted rows)
        , test "dmDesignated bob^ holds when only buffered envelopes prove encryption" <|
            \_ ->
                let
                    m =
                        feedAll rfc [ "@msgid=e1 :bob^!u@h PRIVMSG me :ONYXDM1 xyz" ]
                in
                Expect.equal True (dmDesignated m "bob^")
        , test "a CASEMAPPING change re-keys stored conversations and rosters" <|
            \_ ->
                let
                    ascii =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", ":s 005 me CASEMAPPING=ascii :x", ":me!u@h JOIN #[a]", ":bob^!u@h JOIN #[a]" ]

                    switched =
                        Tuple.first (feed ascii ":s 005 me CASEMAPPING=rfc1459 :x")
                in
                Expect.all
                    [ \_ -> Expect.equal [ "#[a]" ] (Dict.keys ascii.channels)
                    , \_ -> Expect.equal [ "#{a}" ] (Dict.keys switched.channels)
                    , \_ -> Expect.equal True (Maybe.map (\c -> Dict.member "bob~" c.members) (Dict.get "#{a}" switched.channels) == Just True)
                    , \_ -> Expect.equal True (selfInRoom switched "#[a]")
                    ]
                    ()
        , test "a CASEMAPPING change re-keys every per-conversation map" <|
            \_ ->
                let
                    ascii =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", ":s 005 me CASEMAPPING=ascii :x" ]

                    seeded =
                        { ascii
                            | firstUnreadId = Dict.singleton "bob^" 3
                            , composerDrafts = Dict.singleton "#[a]" "draft"
                            , historyLoading = Set.singleton "#[a]"
                            , forumView = Dict.singleton "#[a]" True
                            , vaultDmPrivacy = Dict.singleton "carol^" DmPrivacyEncrypted
                        }

                    switched =
                        Tuple.first (feed seeded ":s 005 me CASEMAPPING=rfc1459 :x")
                in
                Expect.all
                    [ \_ -> Expect.equal (Just 3) (Dict.get (ircCaseKey switched "bob^") switched.firstUnreadId)
                    , \_ -> Expect.equal [ "bob~" ] (Dict.keys switched.firstUnreadId)
                    , \_ -> Expect.equal (Just "draft") (Dict.get "#{a}" switched.composerDrafts)
                    , \_ -> Expect.equal True (Set.member "#{a}" switched.historyLoading)
                    , \_ -> Expect.equal (Just True) (Dict.get "#{a}" switched.forumView)
                    , \_ -> Expect.equal (Just DmPrivacyEncrypted) (Dict.get "carol~" switched.vaultDmPrivacy)
                    ]
                    ()
        , test "an encrypted DM privacy proof survives a re-key collision (fail closed)" <|
            \_ ->
                let
                    ascii =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", ":s 005 me CASEMAPPING=ascii :x" ]

                    -- "bob^" sorts before "bob~", so a last-wins fold would
                    -- let the plain proof overwrite the encrypted one.
                    seeded =
                        { ascii | vaultDmPrivacy = Dict.fromList [ ( "bob^", DmPrivacyEncrypted ), ( "bob~", DmPrivacyPlain ) ] }

                    switched =
                        Tuple.first (feed seeded ":s 005 me CASEMAPPING=rfc1459 :x")
                in
                Expect.equal [ ( "bob~", DmPrivacyEncrypted ) ] (Dict.toList switched.vaultDmPrivacy)
        , test "a WHOIS for bob^ under rfc1459 accepts replies for any case-variant spelling" <|
            \_ ->
                let
                    m =
                        { rfc | whoisTarget = Just "bob^" }
                in
                Expect.all
                    [ \_ -> Expect.equal (Just "bob^") (activeWhoisNick m "bob^")
                    , \_ -> Expect.equal (Just "BOB~") (activeWhoisNick m "BOB~")
                    , \_ -> Expect.equal Nothing (activeWhoisNick m "bob")
                    ]
                    ()
        , test "the pinned-forum toggle and the forum toggle share one key for #[room]" <|
            \_ ->
                let
                    pinned =
                        Tuple.first (update (ForumChannelToggle "#[room]") rfc)

                    closed =
                        Tuple.first (update (ForumToggle "#[room]") pinned)
                in
                Expect.all
                    [ \_ -> Expect.equal [ ( "#{room}", True ) ] (Dict.toList pinned.forumView)
                    , \_ -> Expect.equal [] (Dict.toList closed.forumView)
                    ]
                    ()
        , test "muting bob^ clears the folded unread anchor" <|
            \_ ->
                let
                    seeded =
                        { rfc | firstUnreadId = Dict.singleton "bob~" 2 }

                    muted =
                        Tuple.first (update (MuteDm "bob^") seeded)
                in
                Expect.equal [] (Dict.keys muted.firstUnreadId)
        , test "roomsOwnedByNick finds a founder whose roster key is the rfc1459 fold" <|
            \_ ->
                let
                    room =
                        Dict.get "#{a}" (feedAll rfc [ ":me!u@h JOIN #[a]", ":s 353 me = #[a] :~bob^ me", ":s 366 me #[a] :end" ]).channels

                    founder =
                        { nick = "bob^", modes = Set.fromList [ 'Q' ], away = False }

                    rooms =
                        case room of
                            Just r ->
                                [ { r | members = Dict.singleton "bob~" founder } ]

                            Nothing ->
                                []
                in
                Expect.equal [ "#[a]" ] (roomsOwnedByNick rooms "bob^")
        , test "non-ASCII case variants stay distinct rooms (ASCII-only server fold)" <|
            \_ ->
                let
                    m =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", ":s 005 me CASEMAPPING=ascii :x", ":me!u@h JOIN #привет", "@msgid=x1 :eve!u@h PRIVMSG #ПРИВЕТ :spoof" ]
                in
                Expect.all
                    [ \_ -> Expect.equal False (Dict.member "#ПРИВЕТ" m.channels)
                    , \_ -> Expect.equal [] (List.filter (\r -> r.msgid == Just "x1") (rowsAt "#привет" m))
                    ]
                    ()
        ]


previewFetchUrls : List Outbound -> List String
previewFetchUrls outs =
    List.filterMap
        (\o ->
            case o of
                PreviewFetch p ->
                    Just p.url

                _ ->
                    Nothing
        )
        outs


encryptedPreviews : Test
encryptedPreviews =
    describe "render-1: encrypted conversations never feed /linkpreview"
        [ test "sealed DM and room sends emit no preview fetch" <|
            \_ ->
                let
                    ( _, dmOut ) =
                        update (DmSealed { target = "bob", envelope = "ENC", schedId = Nothing })
                            { blank | ourNick = "me", pendingSeals = Dict.singleton "bob" { text = "see https://example.test/secret", keys = [] } }

                    ( _, roomOut ) =
                        update (RoomSealed { room = "#c", envelope = "ENC" })
                            { blank | ourNick = "me", roomSeals = Dict.singleton "#c" "see https://example.test/secret" }
                in
                Expect.equal [] (previewFetchUrls (dmOut ++ roomOut))
        , test "a link from an E2EE-designated DM peer is not previewed" <|
            \_ ->
                let
                    proved =
                        foldVaultDmPrivacy { blank | ourNick = "me" } "bob" "encrypted"

                    ( _, out ) =
                        feed proved ":bob!u@h PRIVMSG me :see https://example.test/dm"

                    ( _, plainOut ) =
                        feed { blank | ourNick = "me" } ":bob!u@h PRIVMSG me :see https://example.test/dm"
                in
                Expect.all
                    [ \_ -> Expect.equal [] (previewFetchUrls out)
                    , \_ -> Expect.equal [ "https://example.test/dm" ] (previewFetchUrls plainOut)
                    ]
                    ()
        , test "a link in a required-encryption room is not previewed" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me" } [ ":me!u@h JOIN #c" ]

                    props =
                        joined.props

                    required =
                        { joined | props = { props | channelProps = Dict.singleton "#c" (Dict.singleton "encryption-policy" "required") } }

                    ( _, out ) =
                        feed required ":bob!u@h PRIVMSG #c :see https://example.test/room"
                in
                Expect.equal [] (previewFetchUrls out)
        ]


ownerQuarantine : Test
ownerQuarantine =
    describe "elm-state-5: quarantineOwnerChange clears every owner-bound working set"
        [ test "vault ids, translations, msgid ledger, E2EE/group projections and the outbox reset" <|
            \_ ->
                let
                    dirty =
                        { blank
                            | vaultSeenIds = VaultSeenIds.remember [ "bob:1" ] VaultSeenIds.empty
                            , vaultPersistSig = Dict.singleton "bob" "sig"
                            , translations = Dict.singleton "m1" { lang = "en", source = "decrypted secret", status = TranslationDone, text = "x", copy = TranslationCopyIdle }
                            , seenMsgids = Dict.singleton "bob" (SeenMessageIds.remember "m1" SeenMessageIds.empty)
                            , notifyOnOpen = Set.singleton 3
                            , peerKeyChanges = Set.singleton "bob"
                            , groupInstalledEpochs = Dict.singleton "#c" 4
                            , outbox = [ { id = "o1", target = "bob", text = "queued", queuedAt = 1 } ]
                            , outboxUncertain = [ "o2" ]
                        }

                    q =
                        quarantineOwnerChange dirty
                in
                Expect.all
                    [ \_ -> Expect.equal False (VaultSeenIds.member "bob:1" q.vaultSeenIds)
                    , \_ -> Expect.equal True (Dict.isEmpty q.vaultPersistSig)
                    , \_ -> Expect.equal True (Dict.isEmpty q.translations)
                    , \_ -> Expect.equal True (Dict.isEmpty q.seenMsgids)
                    , \_ -> Expect.equal True (Set.isEmpty q.notifyOnOpen)
                    , \_ -> Expect.equal True (Set.isEmpty q.peerKeyChanges)
                    , \_ -> Expect.equal True (Dict.isEmpty q.groupInstalledEpochs)
                    , \_ -> Expect.equal 0 (List.length q.outbox)
                    , \_ -> Expect.equal 0 (List.length q.outboxUncertain)
                    ]
                    ()
        ]


roomWithRow : Model
roomWithRow =
    feedAll { blank | ourNick = "me", nowMs = 1000 } [ ":me!u@h JOIN #c", "@msgid=r1 :bob!u@h PRIVMSG #c :hello" ]


rowR1 : Model -> Maybe ChatMessage
rowR1 model =
    List.head (List.filter (\m -> m.msgid == Just "r1") (rowsAt "#c" model))


editGuards : Test
editGuards =
    describe "elm-state-7: EDIT honours authorship and retraction"
        [ test "an EDIT from a different nick leaves the row untouched" <|
            \_ ->
                Expect.equal (Just "hello") (Maybe.map .body (rowR1 (feedAll roomWithRow [ ":mallory!u@h EDIT #c r1 :forged" ])))
        , test "an EDIT after a REDACT leaves the row redacted and its body unchanged" <|
            \_ ->
                let
                    redacted =
                        feedAll roomWithRow [ ":bob!u@h REDACT #c r1 :gone" ]

                    edited =
                        feedAll redacted [ ":bob!u@h EDIT #c r1 :back from the dead" ]
                in
                Expect.equal (Maybe.map (\m -> ( m.body, m.redacted )) (rowR1 redacted)) (Maybe.map (\m -> ( m.body, m.redacted )) (rowR1 edited))
        , test "an author EDIT applies and records the previous body" <|
            \_ ->
                let
                    edited =
                        feedAll roomWithRow [ ":BOB!u@h EDIT #c r1 :hello again" ]
                in
                Expect.all
                    [ \_ -> Expect.equal (Just "hello again") (Maybe.map .body (rowR1 edited))
                    , \_ -> Expect.equal [ "hello" ] (List.map .body (revisionsFor edited.editHistory "r1"))
                    ]
                    ()
        ]


reactionCaps : Test
reactionCaps =
    describe "elm-state-3: peer reactions are bounded"
        [ test "a 3 KB TAGMSG react token is ignored" <|
            \_ ->
                let
                    m =
                        feedAll roomWithRow [ "@+draft/react=" ++ String.repeat 3000 "x" ++ ";+draft/reply=r1 :eve!u@h TAGMSG #c" ]
                in
                Expect.equal (Just []) (Maybe.map .reactions (rowR1 m))
        , test "a REACT with an oversized token is ignored, a short one lands" <|
            \_ ->
                let
                    big =
                        feedAll roomWithRow [ ":eve!u@h REACT #c :r1 " ++ String.repeat 65 "y" ]

                    small =
                        feedAll roomWithRow [ ":eve!u@h REACT #c :r1 ok" ]
                in
                Expect.all
                    [ \_ -> Expect.equal (Just []) (Maybe.map .reactions (rowR1 big))
                    , \_ -> Expect.equal (Just [ "ok" ]) (Maybe.map (.reactions >> List.map .emoji) (rowR1 small))
                    ]
                    ()
        , test "the 33rd distinct emoji on one row is ignored" <|
            \_ ->
                let
                    reactions =
                        List.foldl (\i acc -> addMessageReactor acc ("e" ++ String.fromInt i) "eve") [] (List.range 1 33)
                in
                Expect.all
                    [ \_ -> Expect.equal 32 (List.length reactions)
                    , \_ -> Expect.equal False (List.any (\r -> r.emoji == "e33") reactions)
                    ]
                    ()
        , test "the 257th reactor in one bucket is ignored" <|
            \_ ->
                let
                    reactions =
                        List.foldl (\i acc -> addMessageReactor acc "ok" ("n" ++ String.fromInt i)) [] (List.range 1 257)
                in
                Expect.equal [ 256 ] (List.map (.users >> List.length) reactions)
        ]


vaultRow : String -> Maybe String -> String -> Int -> VaultRow
vaultRow id wire body at =
    { id = id, wireMessageId = wire, target = "#c", from = "carol", body = body, at = at, rowType = "msg", deleted = False, redacted = False, replyTo = Nothing }


aroundReceived : List VaultRow -> Msg
aroundReceived rows =
    VaultRowsAroundScopedReceived
        { target = "#c"
        , at = 150
        , rows = rows
        , status = "ok"
        , ownerRef = Nothing
        , accountGeneration = Nothing
        , connectionGeneration = Nothing
        , retentionScope = { kind = "live", policyRevision = Just "p1", lastSyncMs = Just 1000.0 }
        }


vaultMergeIds : Test
vaultMergeIds =
    describe "elm-state-2: vault merges keep row identity"
        [ test "an owned live row keeps its id and stays editable after an around-window merge" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":me!u@h JOIN #c", "@msgid=o1 :me!u@h PRIVMSG #c :mine", "@msgid=b1 :bob!u@h PRIVMSG #c :theirs" ]

                    owned =
                        List.filter (\m -> m.msgid == Just "o1") (rowsAt "#c" joined)
                            |> List.map .id

                    ownedModel =
                        { joined | ownedRowIds = Set.fromList owned }

                    merged =
                        Tuple.first (update (aroundReceived [ vaultRow "#c:500" (Just "v1") "old one" 100, vaultRow "#c:501" (Just "v2") "old two" 110 ]) ownedModel)

                    liveIds m =
                        List.filter (\r -> r.msgid == Just "o1" || r.msgid == Just "b1") (rowsAt "#c" m) |> List.map .id
                in
                Expect.all
                    [ \_ -> Expect.equal (liveIds ownedModel) (liveIds merged)
                    , \_ -> Expect.equal True (canEditRow merged "#c" "o1")
                    ]
                    ()
        , test "merged vault rows keep their msgid and their stored vault ids" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me", nowMs = 1000 } [ ":me!u@h JOIN #c", "@msgid=b1 :bob!u@h PRIVMSG #c :live" ]

                    merged =
                        Tuple.first (update (aroundReceived [ vaultRow "#c:500" (Just "v1") "old one" 100, vaultRow "#c:501" (Just "v2") "old two" 110 ]) joined)

                    vaultIdsOf m =
                        List.filter (\r -> r.from == "carol") (rowsAt "#c" m)
                            |> List.map (\r -> ( "#c:" ++ String.fromInt r.id, Maybe.withDefault "" r.msgid ))
                            |> List.sort

                    ( _, flushOut ) =
                        flushVaultBuffer merged "#c"

                    flushedIds =
                        List.concatMap
                            (\o ->
                                case o of
                                    VaultPersist p ->
                                        List.map .id (List.filter (\r -> r.from == "carol") p.rows)

                                    _ ->
                                        []
                            )
                            flushOut
                in
                Expect.all
                    [ \_ -> Expect.equal [ ( "#c:500", "v1" ), ( "#c:501", "v2" ) ] (vaultIdsOf merged)
                    , \_ -> Expect.equal [ "#c:500", "#c:501" ] (List.sort flushedIds)
                    , \_ -> Expect.atLeast 502 merged.messageSeq
                    ]
                    ()
        , test "an initial vault load uses the stored seqs as row ids" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me", nowMs = 1000 } [ ":me!u@h JOIN #c" ]

                    emptied =
                        { joined | channels = Dict.map (\_ c -> { c | messages = [] }) joined.channels }

                    loaded =
                        Tuple.first
                            (update
                                (VaultRowsScopedReceived
                                    { target = "#c"
                                    , rows = [ vaultRow "#c:40" Nothing "a" 100, vaultRow "#c:41" Nothing "b" 110 ]
                                    , status = "ok"
                                    , ownerRef = Nothing
                                    , accountGeneration = Nothing
                                    , connectionGeneration = Nothing
                                    , retentionScope = { kind = "live", policyRevision = Just "p1", lastSyncMs = Just 1000.0 }
                                    }
                                )
                                emptied
                            )
                in
                Expect.equal [ 41, 40 ] (List.map .id (rowsAt "#c" loaded))
        ]


unsolicitedHistory : Test
unsolicitedHistory =
    describe "elm-state-4 / elm-state-9: plain CHATHISTORY batches stay inside their target"
        [ test "an unsolicited batch for #a cannot open other rooms or overflow the DM cap" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me", nowMs = 1000 } [ ":s 001 me :welcome", ":me!u@h JOIN #a" ]

                    rooms =
                        List.map (\i -> "@batch=x :eve!u@h PRIVMSG #r" ++ String.fromInt i ++ " :spam") (List.range 1 5)

                    dms =
                        List.map (\i -> "@batch=x :n" ++ String.fromInt i ++ "!u@h PRIVMSG me :spam") (List.range 1 300)

                    closed =
                        feedAll joined ([ "BATCH +x chathistory #a", "@batch=x :bob!u@h PRIVMSG #a :real" ] ++ rooms ++ dms ++ [ "BATCH -x" ])

                    keys =
                        Dict.keys closed.channels
                in
                Expect.all
                    [ \_ -> Expect.equal [] (List.filter (String.startsWith "#r") keys)
                    , \_ -> Expect.atMost maxLiveDmConversations (dmConversationCount closed)
                    , \_ -> Expect.equal [ "#a" ] keys
                    , \_ -> Expect.equal [ "real" ] (List.map .body (List.filter (\m -> m.msgType == "msg") (rowsAt "#a" closed)))
                    ]
                    ()
        , test "an unsolicited batch for an unjoined room conjures nothing" <|
            \_ ->
                let
                    closed =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", "BATCH +x chathistory #ghost", "@batch=x :eve!u@h PRIVMSG #ghost :boo", "BATCH -x" ]
                in
                Expect.equal False (Dict.member "#ghost" closed.channels)
        , test "a batch keeps only the first 400 children in order" <|
            \_ ->
                let
                    joined =
                        feedAll { blank | ourNick = "me", nowMs = 1000 } [ ":s 001 me :welcome", ":me!u@h JOIN #a" ]

                    children =
                        List.map (\i -> "@batch=x;time=2026-10-04T12:00:" ++ String.padLeft 2 '0' (String.fromInt (modBy 60 i)) ++ "." ++ String.padLeft 3 '0' (String.fromInt i) ++ "Z :bob!u@h PRIVMSG #a :m" ++ String.fromInt i) (List.range 1 401)

                    opened =
                        feedAll joined ("BATCH +x chathistory #a" :: children)

                    raws =
                        -- raws are buffered newest-first; reverse to wire order.
                        Maybe.map .raws (Dict.get "x" opened.historyBatches) |> Maybe.withDefault [] |> List.reverse
                in
                Expect.all
                    [ \_ -> Expect.equal 400 (List.length raws)
                    , \_ -> Expect.equal (Just [ "#a", "m1" ]) (Maybe.map .params (List.head raws))
                    , \_ -> Expect.equal (Just [ "#a", "m400" ]) (Maybe.map .params (List.head (List.reverse raws)))
                    ]
                    ()
        ]


seenMsgidLedger : Test
seenMsgidLedger =
    describe "elm-state-8: the rewind-dedup ledger only files admitted rows"
        [ test "our own PART drops the room's ledger key" <|
            \_ ->
                let
                    joined =
                        feedAll rfc [ ":me!u@h JOIN #[a]", "@msgid=p1 :bob!u@h PRIVMSG #[a] :x" ]

                    parted =
                        feedAll joined [ ":me!u@h PART #[a]" ]
                in
                Expect.all
                    [ \_ -> Expect.equal True (Dict.member "#{a}" joined.seenMsgids)
                    , \_ -> Expect.equal False (Dict.member "#{a}" parted.seenMsgids)
                    ]
                    ()
        , test "600 tagged PRIVMSGs to unjoined rooms file nothing" <|
            \_ ->
                let
                    lines =
                        List.map (\i -> "@msgid=m" ++ String.fromInt i ++ " :eve!u@h PRIVMSG #t" ++ String.fromInt i ++ " :x") (List.range 1 600)

                    m =
                        feedAll { blank | ourNick = "me", nowMs = 1000 } (":s 001 me :welcome" :: lines)
                in
                Expect.equal 0 (Dict.size m.seenMsgids)
        , test "a refused row is not on file: its replay after JOIN is stored" <|
            \_ ->
                let
                    m =
                        feedAll { blank | ourNick = "me", nowMs = 1000 }
                            [ ":s 001 me :welcome", "@msgid=z1 :bob!u@h PRIVMSG #late :early", ":me!u@h JOIN #late", "@msgid=z1 :bob!u@h PRIVMSG #late :early" ]
                in
                Expect.equal [ "early" ] (List.map .body (List.filter (\r -> r.msgid == Just "z1") (rowsAt "#late" m)))
        , test "an oversized msgid is not filed" <|
            \_ ->
                let
                    m =
                        feedAll roomWithRow [ "@msgid=" ++ String.repeat 600 "q" ++ " :bob!u@h PRIVMSG #c :long id" ]
                in
                Expect.equal False (List.any (\ids -> List.any (\id -> String.length id > 512) (SeenMessageIds.toList ids)) (Dict.values m.seenMsgids))
        ]


joinRosterCap : Test
joinRosterCap =
    describe "elm-state-11: stranger JOINs respect maxLiveChannelUsers"
        [ test "one more distinct JOIN past the cap leaves the roster size unchanged" <|
            \_ ->
                let
                    full =
                        { roomWithRow
                            | channels =
                                Dict.map
                                    (\_ c -> { c | members = Dict.fromList (List.map (\i -> ( "u" ++ String.fromInt i, { nick = "u" ++ String.fromInt i, modes = Set.empty, away = False } )) (List.range 1 maxLiveChannelUsers)) })
                                    roomWithRow.channels
                        }

                    joined =
                        feedAll full [ ":newcomer!u@h JOIN #c" ]

                    size m =
                        Maybe.map (.members >> Dict.size) (Dict.get "#c" m.channels)
                in
                Expect.all
                    [ \_ -> Expect.equal (Just maxLiveChannelUsers) (size joined)
                    , \_ -> Expect.equal (Just False) (Maybe.map (.members >> Dict.member "newcomer") (Dict.get "#c" joined.channels))
                    ]
                    ()
        ]


ctcpReplies : List Outbound -> List String
ctcpReplies outs =
    List.filterMap
        (\o ->
            case o of
                SendLine line ->
                    if String.startsWith "NOTICE" line && String.contains "\u{0001}" line then
                        Just line

                    else
                        Nothing

                CtcpTimeReply _ ->
                    Just "TIME"

                _ ->
                    Nothing
        )
        outs


feedOuts : Model -> List String -> ( Model, List Outbound )
feedOuts model lines =
    List.foldl
        (\line ( acc, outs ) ->
            let
                ( next, out ) =
                    feed acc line
            in
            ( next, outs ++ out )
        )
        ( model, [] )
        lines


ctcpBudget : Test
ctcpBudget =
    describe "ports-4: CTCP replies are budgeted"
        [ test "10 PINGs from one sender yield one reply" <|
            \_ ->
                let
                    ( _, outs ) =
                        feedOuts { blank | ourNick = "me", nowMs = 1000 } (List.repeat 10 ":eve!u@h PRIVMSG me :\u{0001}PING 1\u{0001}")
                in
                Expect.equal 1 (List.length (ctcpReplies outs))
        , test "10 senders in a burst yield three replies" <|
            \_ ->
                let
                    ( _, outs ) =
                        feedOuts { blank | ourNick = "me", nowMs = 1000 }
                            (List.map (\i -> ":bot" ++ String.fromInt i ++ "!u@h PRIVMSG me :\u{0001}VERSION\u{0001}") (List.range 1 10))
                in
                Expect.equal 3 (List.length (ctcpReplies outs))
        , test "a channel-targeted CTCP gets no reply" <|
            \_ ->
                let
                    ( _, outs ) =
                        feedOuts roomWithRow [ ":eve!u@h PRIVMSG #c :\u{0001}VERSION\u{0001}" ]
                in
                Expect.equal [] (ctcpReplies outs)
        , test "the budget refills after the window" <|
            \_ ->
                let
                    ( first, _ ) =
                        feed { blank | ourNick = "me", nowMs = 1000 } ":eve!u@h PRIVMSG me :\u{0001}PING 1\u{0001}"

                    ( _, later ) =
                        feed { first | nowMs = 12000 } ":eve!u@h PRIVMSG me :\u{0001}PING 2\u{0001}"
                in
                Expect.equal 1 (List.length (ctcpReplies later))
        , test "a CTCP replayed while merging history gets no reply" <|
            \_ ->
                let
                    query =
                        ":eve!u@h PRIVMSG me :\u{0001}VERSION\u{0001}"

                    ( _, live ) =
                        feed { blank | ourNick = "me", nowMs = 1000 } query

                    ( _, replayed ) =
                        feed { blank | ourNick = "me", nowMs = 1000, historyMerging = True } query
                in
                Expect.all
                    [ \_ -> Expect.equal 1 (List.length (ctcpReplies live))
                    , \_ -> Expect.equal [] (ctcpReplies replayed)
                    ]
                    ()
        , test "a long PING argument is echoed truncated" <|
            \_ ->
                let
                    ( _, outs ) =
                        feed { blank | ourNick = "me", nowMs = 1000 } (":eve!u@h PRIVMSG me :\u{0001}PING " ++ String.repeat 300 "a" ++ "\u{0001}")
                in
                Expect.equal [ True ] (List.map (\l -> String.length l < 120) (ctcpReplies outs))
        ]


retention : Test
retention =
    describe "elm-state-10: retainMessages trims only past the bound"
        [ test "under the bound the list is returned as is; over it, exactly keep" <|
            \_ ->
                Expect.all
                    [ \_ -> Expect.equal [ 1, 2, 3 ] (retainMessages 5 [ 1, 2, 3 ])
                    , \_ -> Expect.equal [ 1, 2, 3 ] (retainMessages 3 [ 1, 2, 3 ])
                    , \_ -> Expect.equal [ 1, 2 ] (retainMessages 2 [ 1, 2, 3 ])
                    , \_ -> Expect.equal [] (retainMessages 0 [ 1 ])
                    ]
                    ()
        , test "a busy room still stops at its retention" <|
            \_ ->
                let
                    lines =
                        List.map (\i -> ":bob!u@h PRIVMSG #c :m" ++ String.fromInt i) (List.range 1 (keepMessages + 20))

                    m =
                        feedAll roomWithRow lines
                in
                Expect.atMost (messageRetentionFor m "#c") (List.length (rowsAt "#c" m))
        ]


previewSets : Test
previewSets =
    describe "render-11: preview/media URL sets are bounded"
        [ test "1000 failed media URLs keep the set at the cap" <|
            \_ ->
                let
                    m =
                        List.foldl (\i acc -> Tuple.first (update (PreviewMediaFailed ("https://x.test/" ++ String.fromInt i)) acc)) blank (List.range 1 1000)

                    allowed =
                        List.foldl (\i acc -> Tuple.first (update (PreviewImageAllow ("k" ++ String.fromInt i)) acc)) blank (List.range 1 1000)
                in
                Expect.all
                    [ \_ -> Expect.equal maxPreviewSetEntries (Set.size m.previewMediaFailed)
                    , \_ -> Expect.equal True (Set.member "https://x.test/1000" m.previewMediaFailed)
                    , \_ -> Expect.equal maxPreviewSetEntries (Set.size allowed.previewImagesAllowed)
                    ]
                    ()
        ]


plaintextFill : Test
plaintextFill =
    describe "elm-state-6: a DM open touches only its own row (behaviour kept)"
        [ test "the opened row fills and other conversations are unchanged" <|
            \_ ->
                let
                    m =
                        feedAll roomWithRow [ "@msgid=e1 :bob!u@h PRIVMSG me :ONYXDM1 xyz" ]

                    rowId =
                        List.concatMap .messages (Dict.values m.channels)
                            |> List.filter (\r -> r.msgid == Just "e1")
                            |> List.map .id
                            |> List.head
                            |> Maybe.withDefault -1

                    ( opened, _ ) =
                        update (DmOpenResult { peer = "bob", messageId = rowId, envelope = "ONYXDM1 xyz", plaintext = "hi" }) m
                in
                Expect.all
                    [ \_ -> Expect.equal (Dict.get "#c" m.channels) (Dict.get "#c" opened.channels)
                    , \_ -> Expect.equal [ Just "hi" ] (List.concatMap .messages (Dict.values opened.channels) |> List.filter (\r -> r.msgid == Just "e1") |> List.map .plaintext)
                    ]
                    ()
        , test "an unarmed open records no notification" <|
            \_ ->
                let
                    m =
                        feedAll roomWithRow [ "@msgid=e1 :bob!u@h PRIVMSG me :ONYXDM1 xyz" ]
                in
                Expect.equal m (notifyDmPlaintext { m | notifyOnOpen = Set.empty } 999 "ONYXDM1 xyz" "hi" |> (\x -> { x | notifyOnOpen = m.notifyOnOpen }))
        ]


mediaEvent : List String -> Wire.IrcMessage
mediaEvent ps =
    { tags = Dict.empty, prefix = Nothing, nick = Nothing, host = Nothing, command = "EVENT", params = ps, raw = "" }


mediaPerChannel : Test
mediaPerChannel =
    describe "elm-parsers-7: call flags are per channel; captions need a joined channel"
        [ test "a LEAVE in #a keeps the nick muted in #b" <|
            \_ ->
                let
                    known =
                        Set.fromList [ "#a", "#b" ]

                    step ps st =
                        Media.foldMediaLine st known "#&" (mediaEvent ps)

                    state =
                        Media.blankMediaState
                            |> step [ "MEDIA", "#a", "JOIN", "dave" ]
                            |> step [ "MEDIA", "#b", "JOIN", "dave" ]
                            |> step [ "MEDIA", "#b", "MUTE", "dave" ]
                            |> step [ "MEDIA", "#a", "HAND", "dave", "up" ]
                            |> step [ "MEDIA", "#a", "LEAVE", "dave" ]
                in
                Expect.all
                    [ \_ -> Expect.equal True (Media.mutedIn state "#b" "dave")
                    , \_ -> Expect.equal False (Media.mutedIn state "#a" "dave")
                    , \_ -> Expect.equal False (Media.handRaisedIn state "#a" "dave")
                    ]
                    ()
        , test "a MUTE in #a does not mark the peer muted in #b" <|
            \_ ->
                let
                    known =
                        Set.fromList [ "#a", "#b" ]

                    step ps st =
                        Media.foldMediaLine st known "#&" (mediaEvent ps)

                    state =
                        Media.blankMediaState
                            |> step [ "MEDIA", "#a", "JOIN", "dave" ]
                            |> step [ "MEDIA", "#b", "JOIN", "dave" ]
                            |> step [ "MEDIA", "#a", "MUTE", "dave" ]
                in
                Expect.equal ( True, False ) ( Media.mutedIn state "#a" "dave", Media.mutedIn state "#b" "dave" )
        , test "a CAPTION for an unjoined channel allocates no transcript" <|
            \_ ->
                let
                    state =
                        Media.foldMediaLine Media.blankMediaState (Set.fromList [ "#a" ]) "#&" (mediaEvent [ "MEDIA", "#ghost", "CAPTION", "dave", "hello" ])
                in
                Expect.equal True (Dict.isEmpty state.transcripts)
        ]
