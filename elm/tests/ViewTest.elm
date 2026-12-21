module ViewTest exposing (suite)

{-| Smoke tests for the revamped views: empty states, thread/roster
rendering, grouped roster sections, connection-aware composer, and the
rail select event. Rendering only — all fold semantics stay in
`AppTest`.
-}

import App exposing (..)
import Dict
import Set
import Download
import Expect
import Stats
import Html
import Nav
import Nodes
import Html.Attributes as Attr
import Ids
import Isupport
import Json.Encode as Encode
import Media
import Moderation
import Prefs
import RoomMedia exposing (RoomMediaFilter(..))
import Route
import RuntimeDomain
import Test exposing (Test, describe, test)
import Status
import Test.Html.Event as Event
import Time
import Test.Html.Query as Query
import Test.Html.Selector as Selector
import View.RoomHeader
import Url
import View
import View.About exposing (accessibilityTopics)
import View.PublicFrame exposing (normalisePath)
import View.Onyxos exposing (onyxosStages, stageById)
import View.PublicInfo
import View.Trust exposing (houseRules, trustPageForPath)


feed : Model -> String -> Model
feed model line =
    Tuple.first (update (WsLineReceived line) model)


feedServerNotice : Model -> String -> Model
feedServerNotice model line =
    let
        registered =
            feed model (":irc.example 001 " ++ model.ourNick ++ " :welcome")
    in
    feed registered line


feedMultiline : Model -> String -> String -> List String -> Model
feedMultiline model ref target parts =
    let
        opened =
            feed model ("BATCH +" ++ ref ++ " draft/multiline " ++ target)

        withParts =
            List.foldl
                (\part current -> feed current ("@batch=" ++ ref ++ " :alice!u@h PRIVMSG " ++ target ++ " :" ++ part))
                opened
                parts
    in
    feed withParts ("BATCH -" ++ ref)


{-| Allow one URL for the newest #c row (per-instance consent keys ride
the row identity, so tests resolve the key off the rendered row). -}
allowNewestRowUrl : Model -> String -> Model
allowNewestRowUrl model url =
    case Dict.get "#c" model.channels |> Maybe.andThen (.messages >> List.head) of
        Just row ->
            Tuple.first (update (PreviewImageAllow (previewConsentKey row url)) model)

        Nothing ->
            model


newestRowKey : Model -> String -> String
newestRowKey model url =
    case Dict.get "#c" model.channels |> Maybe.andThen (.messages >> List.head) of
        Just row ->
            previewConsentKey row url

        Nothing ->
            url


roomCallTests : Test
roomCallTests =
    describe "room header call button"
        [ test "a signed-in, connected member can start the room's voice call" <|
            \_ ->
                View.RoomHeader.roomHeader { joinedChannelModel | accountName = Just "kai", connection = App.Live }
                    |> Query.fromHtml
                    |> Query.find [ Selector.attribute (Attr.attribute "data-onyx-media-capture" "voice") ]
                    |> Expect.all
                        [ Query.has [ Selector.attribute (Attr.attribute "data-onyx-media-conversation" "#c") ]
                        , Query.hasNot [ Selector.disabled True ]
                        ]
        , test "guests are sent to Sign in (calls are end-to-end encrypted)" <|
            \_ ->
                View.RoomHeader.roomHeader { channelModel | accountName = Nothing, connection = App.Live }
                    |> Query.fromHtml
                    |> Query.find [ Selector.class "onyx-call-toggle" ]
                    |> Expect.all
                        [ Query.hasNot [ Selector.disabled True ]
                        , Query.hasNot [ Selector.attribute (Attr.attribute "data-onyx-media-capture" "voice") ]
                        , Event.simulate Event.click >> Event.expect App.ConnectionSignInOpen
                        ]
        , test "the call button waits until we are in the room" <|
            \_ ->
                View.RoomHeader.roomHeader { channelModel | accountName = Just "kai", connection = App.Live }
                    |> Query.fromHtml
                    |> Query.find [ Selector.attribute (Attr.attribute "data-onyx-media-capture" "voice") ]
                    |> Expect.all
                        [ Query.has [ Selector.disabled True ]
                        , Query.has [ Selector.attribute (Attr.attribute "title" "Join the room to start or join its call") ]
                        ]
        , test "the call button matches the active call case-insensitively" <|
            \_ ->
                let
                    m =
                        { joinedChannelModel | accountName = Just "kai", connection = App.Live }

                    calls =
                        m.calls
                in
                View.RoomHeader.roomHeader { m | calls = { calls | lifecycle = Media.InCall, channel = Just "#C" } }
                    |> Query.fromHtml
                    |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Leave call") ]
        , test "the call button waits for a connection" <|
            \_ ->
                View.RoomHeader.roomHeader { channelModel | accountName = Just "kai", connection = App.Offline }
                    |> Query.fromHtml
                    |> Query.find [ Selector.attribute (Attr.attribute "data-onyx-media-capture" "voice") ]
                    |> Expect.all
                        [ Query.has [ Selector.disabled True ]
                        , Query.has [ Selector.attribute (Attr.attribute "title" "Calls need a connection") ]
                        ]
        ]


{-| `channelModel` plus a late NAMES line listing us, so we count as a
member of #c (the base fixture's NAMES reply leaves our own nick out). -}
joinedChannelModel : Model
joinedChannelModel =
    feed channelModel ":s 353 me = #c :me"


channelModel : Model
channelModel =
    { blank | caps = [ "chathistory" ] }
        |> (\m -> feed m ":me!u@h JOIN #c")
        |> (\m -> feed m ":alice!u@h JOIN #c")
        |> (\m -> feed m ":s 353 me = #c :@alice +bob carol")
        |> (\m -> feed m ":alice!u@h PRIVMSG #c :hello world")
        |> (\m -> Tuple.first (update (ChannelSelect "#c") m))


{-| Render the conversation surfaces. Since v3/shell-nav the shell opens
on Home, which hides the thread, composer and members rail; these
vectors cover those surfaces, so a fixture still parked on Home renders
the Rooms location instead (real folds reach it through `ChannelSelect`
or `NavSelect`). `queryRaw` renders the model as it is.
-}
query : Model -> Query.Single Msg
query model =
    queryRaw
        (if model.navSection == Nav.Home then
            { model | navSection = Nav.Rooms }

         else
            model
        )


queryRaw : Model -> Query.Single Msg
queryRaw model =
    View.view model
        |> .body
        |> Html.div []
        |> Query.fromHtml


banMeta : BanListStatus -> BanListMeta
banMeta status =
    { status = status, updatedAt = Nothing, error = Nothing, generation = 1, epoch = 0 }


banChannelWith : Set.Set Char -> Channel
banChannelWith modes =
    { name = "#c"
    , topic = ""
    , members = Dict.singleton "me" { nick = "me", modes = modes, away = False }
    , modes = ""
    , messages = []
    , lastSeen = Nothing
    , unread = 0
    , highlights = 0
    , createdAt = Nothing
    }


banOpModel : Model
banOpModel =
    { blank
        | connection = Live
        , activeChannel = Just "#c"
        , navSection = Nav.Rooms
        , moderationPanel = Just { room = "#c", section = Moderation.Blocks }
        , channels = Dict.singleton "#c" (banChannelWith (Set.singleton 'o'))
        , banList =
            Dict.singleton "#c"
                { order = 0
                , entries = [ { mask = "*!*@bad.example", setBy = Just "alice", setAt = Nothing } ]
                }
        , banListMeta = Dict.singleton "#c" (banMeta BanReady)
    }


banVoiceModel : Model
banVoiceModel =
    { banOpModel | channels = Dict.singleton "#c" (banChannelWith (Set.singleton 'v')) }


stewardChannel : Channel
stewardChannel =
    { name = "#harbor"
    , topic = ""
    , members =
        Dict.fromList
            [ ( "alice", { nick = "alice", modes = Set.fromList [ 'Q', 'q' ], away = False } )
            , ( "bob", { nick = "bob", modes = Set.singleton 'o', away = False } )
            , ( "drew", { nick = "drew", modes = Set.empty, away = False } )
            ]
    , modes = ""
    , messages = []
    , lastSeen = Nothing
    , unread = 0
    , highlights = 0
    , createdAt = Nothing
    }


stewardModel : Model
stewardModel =
    { blank
        | connection = Live
        , ourNick = "alice"
        , activeChannel = Just "#harbor"
        , channels = Dict.singleton "#harbor" stewardChannel
        , stewardRoom = Just "#harbor"
    }


inboxModel : Model
inboxModel =
    { blank
        | showNotificationCenter = True
        , notifications =
            [ { id = "notif-0", kind = NotifMention, text = "hey you", from = Just "alice", channel = Just "#c", topic = Nothing, atMs = 1000, msgid = Nothing, count = 1, key = "m0" }
            , { id = "notif-1", kind = NotifError, text = "Nickname in use: taken", from = Nothing, channel = Nothing, topic = Nothing, atMs = 2000, msgid = Nothing, count = 1, key = "e1" }
            ]
        , readNotificationIds = Set.singleton "notif-1"
    }


bigModel : Model
bigModel =
    let
        messages =
            List.map
                (\i ->
                    { id = i
                    , from = "u"
                    , body = "row-" ++ String.fromInt i
                    , whisper = False
                    , audience = Nothing
                    , highlight = False
                    , outboxId = Nothing
                    , pending = False
                    , plaintext = Nothing
                    , at = i
                    , msgid = Nothing
                    , reactions = []
                    , edited = False
                    , deleted = False
                    , redacted = False
                    , topic = ""
                    , msgType = "msg"
                    , replyTo = Nothing
                    }
                )
                (List.reverse (List.range 1 150))

        channel =
            { name = "#c"
            , topic = ""
            , members = Dict.empty
            , modes = ""
            , messages = messages
            , lastSeen = Nothing
            , unread = 0
            , highlights = 0
            , createdAt = Nothing
            }
    in
    { blank | activeChannel = Just "#c", channels = Dict.fromList [ ( "#c", channel ) ] }


suite : Test
suite =
    describe "View"
        [ roomCallTests
        , test "Advanced offers credential issuance after a fresh sign-in and prevents duplicate requests" <|
            \_ ->
                let
                    guest =
                        { blank | connection = Live, advancedOpen = True }

                    signedIn =
                        { guest | accountName = Just "alice" }

                    ( pending, out ) =
                        update SessionNewAttachmentRequested signedIn

                    attachmentButton =
                        [ Selector.tag "button", Selector.containing [ Selector.text "Create a new attachment" ] ]

                    buttonIn model =
                        queryRaw model
                            |> Query.find [ Selector.id "advanced-panel" ]
                            |> Query.find attachmentButton
                in
                Expect.all
                    [ \_ -> queryRaw guest |> Query.find [ Selector.id "advanced-panel" ] |> Query.hasNot attachmentButton
                    , \_ -> buttonIn signedIn |> Query.hasNot [ Selector.disabled True ]
                    , \_ -> buttonIn signedIn |> Event.simulate Event.click |> Event.expect SessionNewAttachmentRequested
                    , \_ -> Expect.equal [ SessionTokenIssueRequested ] out
                    , \_ -> buttonIn pending |> Query.has [ Selector.disabled True ]
                    , \_ -> Expect.equal [] (Tuple.second (update SessionNewAttachmentRequested pending))
                    ]
                    ()
        , test "sending from history returns to the live window despite old unread anchors" <|
            \_ ->
                let
                    reading = { bigModel | composer = "new own message", threadPageStart = Just 0, historyLanding = Just "old", searchOpen = True, viewUnreadDividerId = Dict.singleton "#c" 1 }
                    sent = Tuple.first (update ComposerSend reading)
                in
                Expect.all
                    [ \_ -> Expect.equal ( Nothing, Nothing, False ) ( sent.threadPageStart, sent.historyLanding, sent.searchOpen )
                    , \_ -> Expect.equal True sent.ignoreUnreadAnchor
                    , \_ -> query sent |> Query.has [ Selector.text "new own message" ]
                    ] ()
        , test "pin landing overrides an active search in another window" <|
            \_ ->
                let
                    searching = { bigModel | searchOpen = True, searchQuery = "row-149", channels = Dict.map (\_ channel -> { channel | messages = List.map (\row -> { row | msgid = Just ("m" ++ String.fromInt row.id) }) channel.messages }) bigModel.channels }
                    landed = Tuple.first (update (PinnedMessageJump { channel = "#c", messageId = "m1" }) searching)
                in
                Expect.all
                    [ \_ -> Expect.equal False landed.searchOpen
                    , \_ -> query landed |> Query.has [ Selector.text "row-1" ]
                    ] ()
        , test "scroll reports from another conversation cannot change reading state" <|
            \_ ->
                let
                    stale = Tuple.first (update (ThreadFollowChanged { target = "#old", following = False }) channelModel)
                    reading = Tuple.first (update (ThreadFollowChanged { target = "#c", following = False }) stale)
                    latest = Tuple.first (update ThreadShowLatest { reading | historyLanding = Just "old", searchOpen = True })
                in
                Expect.equal ( True, False, ( True, Nothing, False ) )
                    ( stale.threadFollowing, reading.threadFollowing, ( latest.threadFollowing, latest.historyLanding, latest.searchOpen ) )
        , test "filtered buffers share window offsets with the visible transcript" <|
            \_ ->
                let
                    filtered =
                        { bigModel
                            | channels = Dict.map (\_ channel -> { channel | messages = List.map (\row -> { row | topic = if row.id <= 3 then "small" else "other" }) channel.messages }) bigModel.channels
                            , activeChannelTopics = Dict.singleton "#c" "small"
                        }
                in
                query filtered |> Query.findAll [ Selector.class "onyx-message" ] |> Query.count (Expect.equal 3)
        , test "collapsing senders cannot leave offsets past the visible buffer" <|
            \_ ->
                let
                    filtered =
                        { bigModel
                            | channels = Dict.map (\_ channel -> { channel | messages = List.map (\row -> { row | from = if row.id <= 3 then "visible" else "hidden" }) channel.messages }) bigModel.channels
                            , collapsedNicks = Set.singleton "hidden"
                        }
                in
                query filtered |> Query.findAll [ Selector.class "onyx-message" ] |> Query.count (Expect.equal 3)
        , test "offline older-history requests produce no wire commands" <|
            \_ ->
                Expect.equal [] (Tuple.second (requestRewindHistory { channelModel | connection = Offline } "#c"))
        , test "chat-name submission waits for the server and ignores duplicates" <|
            \_ ->
                let
                    ( waiting, sent ) = update ConnectionNickSubmit { blank | connectionNickDraft = "newname" }
                    ( duplicate, duplicateSent ) = update ConnectionNickSubmit waiting
                    confirmed = feed waiting ":me!u@h NICK :newname"
                in
                Expect.all
                    [ \_ -> Expect.equal [ SendLine "NICK newname\r\n" ] sent
                    , \_ -> Expect.equal [] duplicateSent
                    , \_ -> Expect.equal "me" duplicate.ourNick
                    , \_ -> Expect.equal ( "newname", Nothing, Just "Your chat name is now newname." ) ( confirmed.ourNick, confirmed.connectionNickPending, confirmed.connectionNickNotice )
                    ] ()
        , test "rejected chat-name change preserves current identity without alias rotation" <|
            \_ ->
                let
                    waiting = Tuple.first (update ConnectionNickSubmit { blank | connectionNickDraft = "taken", nickAliases = [ "fallback" ] })
                    ( rejected, sent ) = update (WsLineReceived ":server 433 me taken :Nickname in use") waiting
                in
                Expect.equal ( ( "me", Nothing, Just "That chat name is already in use. Try another name." ), [] )
                    ( ( rejected.ourNick, rejected.connectionNickPending, rejected.connectionDialogError ), sent )
        , test "Home rail groups rooms and direct messages with selected semantics" <|
            \_ ->
                let
                    joined = feed channelModel ":bob!u@h PRIVMSG me :hello privately"
                    q = queryRaw { joined | navSection = Nav.Home }
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.text "Direct messages" ] q
                    , \_ -> Query.find [ Selector.attribute (Attr.attribute "aria-labelledby" "rail-direct-heading") ] q |> Query.has [ Selector.text "bob" ]
                    , \_ -> Query.find [ Selector.attribute (Attr.attribute "aria-labelledby" "rail-direct-heading") ] q |> Query.hasNot [ Selector.class "onyx-rail-count" ]
                    , \_ -> Query.find [ Selector.class "onyx-rail-active" ] q |> Query.has [ Selector.attribute (Attr.attribute "aria-current" "true") ]
                    ] ()
        , test "connection opener exposes a modal with the current name" <|
            \_ ->
                query (Tuple.first (update ConnectionDialogOpen blank))
                    |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "connection-dialog") ]
                    |> Query.has [ Selector.text "Your connection", Selector.text blank.ourNick ]
        , test "connection facts separate the custom server address from its advertised network" <|
            \_ ->
                let
                    opened =
                        Tuple.first (update ConnectionDialogOpen blank)

                    connected =
                        feedServerNotice
                            { opened | connectionEndpoint = Nodes.endpointIdentity (Just "wss://chat.example/ws") }
                            ":irc.example 005 me NETWORK=Neighborhood :are supported by this server"

                    facts model =
                        query model |> Query.find [ Selector.class "onyx-connect-facts" ]
                in
                Expect.all
                    [ \_ -> facts connected |> Query.has [ Selector.text "Server", Selector.text "chat.example", Selector.text "Reported network", Selector.text "Neighborhood" ]
                    , \_ -> facts { connected | connection = Offline } |> Query.hasNot [ Selector.text "Neighborhood" ]
                    , \_ -> facts { connected | connection = Offline } |> Query.hasNot [ Selector.text "Onyx" ]
                    , \_ -> facts { connected | connection = Offline, connectionEndpoint = Nodes.endpointIdentity (Just "wss://eshmaki.me:8080") } |> Query.has [ Selector.text "Onyx" ]
                    ]
                    ()
        , test "the guest call button opens the dialog on Sign in" <|
            \_ ->
                let
                    ( opened, _ ) =
                        update ConnectionSignInOpen blank
                in
                Expect.all
                    [ \m -> Expect.equal True m.connectionDialogOpen
                    , \m -> Expect.equal True m.connectionSignIn
                    ]
                    opened
        , test "Connect is on the home screen and in the top bar" <|
            \_ ->
                let
                    html =
                        queryRaw { blank | connection = Offline }
                in
                Expect.all
                    [ \_ ->
                        html
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "connection-open") ]
                            |> Query.has [ Selector.text "Offline" ]
                    , \_ ->
                        html
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "connection-open") ]
                            |> Event.simulate Event.click
                            |> Event.expect ConnectionDialogOpen
                    , \_ ->
                        html
                            |> Query.find [ Selector.class "onyx-empty-actions" ]
                            |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Connect" ] ]
                            |> Event.simulate Event.click
                            |> Event.expect ConnectionDialogOpen
                    ]
                    ()
        , test "offline identity changes emit no wire commands" <|
            \_ ->
                let
                    draft = { blank | connection = Offline, connectionNickDraft = "freshname", connectionAccountDraft = "account" }
                in
                Expect.equal ( [], [] )
                    ( Tuple.second (update ConnectionNickSubmit draft)
                    , Tuple.second (update ConnectionSignInSubmit draft)
                    )
        , test "connection close dismisses the password form" <|
            \_ ->
                query (Tuple.first (update ConnectionDialogClose { blank | connectionDialogOpen = True, connectionSignIn = True }))
                    |> Query.findAll [ Selector.id "connection-password" ]
                    |> Query.count (Expect.equal 0)
        , test "pending sign-in recovery disconnects without resending credentials" <|
            \_ ->
                Expect.equal [ WsDisconnect ]
                    (Tuple.second (update ConnectionCancelSignIn { blank | identifyReplyAccount = Just "account" }))
        , test "pending sign-in offers reconnect recovery" <|
            \_ ->
                query { blank | connectionDialogOpen = True, connectionSignIn = True, identifyReplyAccount = Just "account" }
                    |> Query.has [ Selector.text "Disconnect to retry" ]
        , test "Rooms navigation opens the collection" <|
            \_ ->
                queryRaw blank
                    |> Query.findAll [ Selector.tag "button", Selector.attribute (Attr.attribute "data-testid" "nav-rooms") ]
                    |> Query.first
                    |> Event.simulate Event.click
                    |> Event.expect (NavSelect Nav.Rooms)
        , test "mobile panels switch exclusively and Escape closes them" <|
            \_ ->
                let
                    rooms =
                        Tuple.first (update ToggleClientRooms blank)

                    members =
                        Tuple.first (update ToggleClientMembers rooms)

                    closed =
                        Tuple.first (update NavMenuEscape members)
                in
                Expect.equal
                    [ ( True, False ), ( False, True ), ( False, False ) ]
                    (List.map (\m -> ( m.clientRoomsOpen, m.clientMembersOpen )) [ rooms, members, closed ])
        , test "room selection returns the mobile panel to the conversation" <|
            \_ ->
                let
                    opened =
                        Tuple.first (update ToggleClientRooms channelModel)

                    selected =
                        Tuple.first (update (ChannelSelect "#c") opened)
                in
                Expect.equal ( False, Just "#c" ) ( selected.clientRoomsOpen, selected.activeChannel )
        , test "open mobile members panel carries matching accessibility state" <|
            \_ ->
                let
                    opened =
                        Tuple.first (update ToggleClientMembers channelModel)

                    q =
                        query opened
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-main-members-open" ] q
                    , \_ ->
                        Query.find [ Selector.tag "button", Selector.attribute (Attr.attribute "aria-controls" "client-members") ] q
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-expanded" "true") ]
                    ]
                    ()
        , test "empty Home welcomes a guest and empty tabs name the right conversation type" <|
            \_ ->
                let
                    pane section =
                        queryRaw { blank | navSection = section }
                            |> Query.find [ Selector.class "onyx-thread-pane" ]
                in
                Expect.all
                    [ \_ -> queryRaw blank |> Query.has [ Selector.text "Welcome to Onyx" ]
                    , \_ -> pane Nav.Rooms |> Query.has [ Selector.text "Choose a room" ]
                    , \_ -> pane Nav.Messages |> Query.has [ Selector.text "Choose a direct message" ]
                    , \_ -> pane Nav.Messages |> Query.hasNot [ Selector.text "Browse rooms" ]
                    ]
                    ()
        , test "offline model keeps the composer enabled with queue guidance" <|
            \_ ->
                let
                    q =
                        query { blank | connection = Offline, activeChannel = Just "#c" }
                in
                Expect.all
                    [ \_ ->
                        Query.find [ Selector.tag "textarea", Selector.attribute (Attr.placeholder "Offline — sends when you reconnect") ] q
                            |> Query.has
                                [ Selector.attribute (Attr.placeholder "Offline — sends when you reconnect")
                                , Selector.disabled False
                                ]
                    , \_ ->
                        Query.find [ Selector.class "onyx-composer", Selector.tag "button", Selector.attribute (Attr.type_ "submit") ] q
                            |> Query.has [ Selector.disabled False ]
                    ]
                    ()
        , test "composer error renders as an alert" <|
            \_ ->
                query { blank | activeChannel = Just "#c", composerError = Just "Unblock them on this device to send a message." }
                    |> Query.find [ Selector.class "onyx-composer-error" ]
                    |> Query.has [ Selector.text "Unblock them on this device to send a message." ]
        , test "no composer or roster renders without a channel" <|
            \_ ->
                let
                    q =
                        query blank
                in
                Expect.all
                    [ \_ -> Query.findAll [ Selector.id "onyx-composer-input" ] q |> Query.count (Expect.equal 0)
                    , \_ -> Query.findAll [ Selector.id "client-members" ] q |> Query.count (Expect.equal 0)
                    , \_ -> Query.has [ Selector.class "onyx-main-no-convo" ] q
                    ]
                    ()
        , test "thread renders folded message bodies" <|
            \_ ->
                query channelModel
                    |> Query.has [ Selector.text "hello world" ]
        , test "link preview card renders with consent-gated thumbnail" <|
            \_ ->
                let
                    withLink =
                        feed channelModel ":alice!u@h PRIVMSG #c :read https://example.test/story today"

                    card =
                        { url = "https://example.test/story"
                        , title = "Story"
                        , description = "A description"
                        , image = "https://cdn.example.test/i.png"
                        , site = "Example"
                        }

                    cached =
                        { withLink
                            | origin = "https://app.example.test"
                            , linkPreviews =
                                Dict.fromList [ ( "https://example.test/story", Just card ) ]
                        }

                    allowed =
                        allowNewestRowUrl cached "https://cdn.example.test/i.png"
                in
                Expect.all
                    [ \_ ->
                        query cached
                            |> Query.find [ Selector.class "shell-msg-preview" ]
                            |> Query.has [ Selector.text "Story", Selector.text "Example" ]
                    , \_ ->
                        query cached
                            |> Query.has [ Selector.text "Load image" ]
                    , \_ ->
                        query allowed
                            |> Query.find [ Selector.class "shell-msg-preview-thumb" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "src" "https://cdn.example.test/i.png") ]
                    , \_ ->
                        query { cached | linkPreviews = Dict.fromList [ ( "https://example.test/story", Nothing ) ] }
                            |> Query.hasNot [ Selector.class "shell-msg-preview" ]
                    ]
                    ()
        , test "inline media unfurl auto-loads first-party upload images" <|
            \_ ->
                let
                    withMedia =
                        feed channelModel ":alice!u@h PRIVMSG #c :see https://app.example.test/uploads/a.png today"

                    sameOrigin =
                        { withMedia | origin = "https://app.example.test" }
                in
                query sameOrigin
                    |> Query.find [ Selector.class "shell-msg-media-open" ]
                    |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Open image a.png") ]
        , test "inline media unfurl defers cross-origin video behind consent" <|
            \_ ->
                let
                    withMedia =
                        feed channelModel ":alice!u@h PRIVMSG #c :watch https://cdn.example.test/v.mp4 now"

                    remote =
                        { withMedia | origin = "https://app.example.test" }

                    allowed =
                        allowNewestRowUrl remote "https://cdn.example.test/v.mp4"
                in
                Expect.all
                    [ \_ ->
                        query remote
                            |> Query.find [ Selector.class "shell-msg-media-consent" ]
                            |> Query.has [ Selector.text "Load external video", Selector.text "cdn.example.test" ]
                    , \_ ->
                        query remote
                            |> Query.find [ Selector.class "shell-msg-media-consent" ]
                            |> Event.simulate Event.click
                            |> Event.expect (PreviewImageAllow (newestRowKey remote "https://cdn.example.test/v.mp4"))
                    , \_ ->
                        query allowed
                            |> Query.find [ Selector.tag "video" ]
                            |> Query.has
                                [ Selector.attribute (Attr.attribute "src" "https://cdn.example.test/v.mp4")
                                , Selector.attribute (Attr.attribute "preload" "none")
                                ]
                    , \_ ->
                        query allowed
                            |> Query.hasNot [ Selector.class "shell-msg-media-consent" ]
                    ]
                    ()
        , test "consent is per unfurl instance, not per URL" <|
            \_ ->
                let
                    both =
                        feed channelModel ":alice!u@h PRIVMSG #c :one https://cdn.example.test/v.mp4 x"
                            |> (\m -> feed m ":bob!u@h PRIVMSG #c :two https://cdn.example.test/v.mp4 y")

                    remote =
                        { both | origin = "https://app.example.test" }

                    allowed =
                        allowNewestRowUrl remote "https://cdn.example.test/v.mp4"
                in
                Expect.all
                    [ \_ ->
                        query remote
                            |> Query.findAll [ Selector.class "shell-msg-media-consent" ]
                            |> Query.count (Expect.equal 2)
                    , \_ ->
                        query allowed
                            |> Query.findAll [ Selector.class "shell-msg-media-consent" ]
                            |> Query.count (Expect.equal 1)
                    , \_ ->
                        query allowed
                            |> Query.findAll [ Selector.tag "video" ]
                            |> Query.count (Expect.equal 1)
                    ]
                    ()
        , test "inline media unfurl renders deferred audio without preload" <|
            \_ ->
                let
                    withMedia =
                        feed channelModel ":alice!u@h PRIVMSG #c :hear https://cdn.example.test/a.mp3 ok"

                    allowed =
                        allowNewestRowUrl { withMedia | origin = "https://app.example.test" } "https://cdn.example.test/a.mp3"
                in
                query allowed
                    |> Query.find [ Selector.tag "audio" ]
                    |> Query.has
                        [ Selector.attribute (Attr.attribute "src" "https://cdn.example.test/a.mp3")
                        , Selector.attribute (Attr.attribute "preload" "none")
                        ]
        , test "inline media unfurl stays fail-closed on prefs, hosts, and kinds" <|
            \_ ->
                let
                    withMedia =
                        feed channelModel ":alice!u@h PRIVMSG #c :see https://cdn.example.test/a.png and https://example.test/story"

                    remote =
                        { withMedia | origin = "https://app.example.test" }

                    prefsOff =
                        let
                            p =
                                remote.prefs
                        in
                        { remote | prefs = { p | linkPreviews = False } }

                    blocked =
                        let
                            p =
                                remote.prefs
                        in
                        { remote | prefs = { p | blockedHosts = [ "cdn.example.test" ] } }

                    plainHttp =
                        feed channelModel ":alice!u@h PRIVMSG #c :see http://cdn.example.test/a.png"
                            |> (\m -> { m | origin = "https://app.example.test" })

                    pageOnly =
                        feed channelModel ":alice!u@h PRIVMSG #c :read https://example.test/story today"
                            |> (\m -> { m | origin = "https://app.example.test" })
                in
                Expect.all
                    [ \_ -> query prefsOff |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ -> query blocked |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ -> query plainHttp |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ -> query pageOnly |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    ]
                    ()
        , test "inline media unfurl falls back to a link after an element error" <|
            \_ ->
                let
                    withMedia =
                        feed channelModel ":alice!u@h PRIVMSG #c :see https://app.example.test/uploads/a.png today"

                    failed =
                        Tuple.first
                            (update (PreviewMediaFailed "https://app.example.test/uploads/a.png")
                                { withMedia | origin = "https://app.example.test" }
                            )
                in
                Expect.all
                    [ \_ ->
                        Expect.equal True
                            (Set.member "https://app.example.test/uploads/a.png" failed.previewMediaFailed)
                    , \_ ->
                        query failed
                            |> Query.find [ Selector.class "shell-msg-media-fallback" ]
                            |> Query.has [ Selector.text "Image preview unavailable — open attachment" ]
                    , \_ ->
                        query failed
                            |> Query.hasNot [ Selector.tag "img" ]
                    ]
                    ()
        , test "pins drawer lists newest-first with jump and op unpin" <|
            \_ ->
                let
                    -- Operator status only counts inside a room we are in
                    -- (audit 2026-11-05), so the roster carries us too.
                    withPins =
                        feed (feed channelModel ":s 353 me = #c :me") ":s 818 me #c PINS :m1,m2"

                    withMsg =
                        feed withPins "@msgid=m2 :alice!u@h PRIVMSG #c :hello"

                    open =
                        { withMsg | showPinnedMessages = True, isOper = True }
                in
                Expect.all
                    [ \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "pinned-messages") ]
                            |> Query.has [ Selector.text "hello" ]
                    , \_ ->
                        query open
                            |> Query.has [ Selector.text "Pinned message — load it from history to jump there." ]
                    , \_ ->
                        query open
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Unpin message m1") ]
                    , \_ ->
                        query { open | isOper = False }
                            |> Query.hasNot [ Selector.text "Unpin message" ]
                    , \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ribbon-pins") ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Pins, 2 pinned messages") ]
                    ]
                    ()
        , test "pins drawer empty and feedback states" <|
            \_ ->
                let
                    open =
                        { channelModel | showPinnedMessages = True }

                    failed =
                        { open | pinsLoadFeedback = "Pinned message could not be loaded from history. Try again." }
                in
                Expect.all
                    [ \_ ->
                        query open
                            |> Query.has [ Selector.text "Ops can pin important messages here." ]
                    , \_ ->
                        query failed
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "pins-load-feedback") ]
                            |> Query.has [ Selector.text "Pinned message could not be loaded from history. Try again." ]
                    , \_ ->
                        query channelModel
                            |> Query.hasNot [ Selector.attribute (Attr.attribute "data-testid" "pinned-messages") ]
                    ]
                    ()
        , test "pins drawer shows server provenance badge" <|
            \_ ->
                let
                    open =
                        { channelModel | showPinnedMessages = True }
                in
                Expect.all
                    [ \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "pins-context") ]
                            |> Query.has
                                [ Selector.class "provenance-badge"
                                , Selector.text "This server"
                                , Selector.attribute (Attr.attribute "data-scope" "server")
                                , Selector.attribute (Attr.attribute "aria-label" "Pinned messages provenance: This server. Computed by the connected Onyx/Onyx Server server from server-side history.")
                                ]
                    , \_ ->
                        query { open | activeChannel = Nothing }
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "pinned-messages") ]
                            |> Query.hasNot [ Selector.class "provenance-badge" ]
                    ]
                    ()
        , test "media panel lists links with tabs and badge" <|
            \_ ->
                let
                    withLink =
                        feed channelModel "@msgid=m9 :alice!u@h PRIVMSG #c :read https://example.test/story today"

                    open =
                        { withLink | mediaIndexOpen = True, mediaIndexTarget = "#c", mediaIndexVaultState = MediaVaultReady }
                in
                Expect.all
                    [ \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "room-media-index") ]
                            |> Query.has [ Selector.text "Pictures, files, and links" ]
                    , \_ ->
                        query open
                            |> Query.has
                                [ Selector.class "provenance-badge"
                                , Selector.text "This device"
                                , Selector.attribute (Attr.attribute "aria-label" "Conversation media index provenance: This device. Computed locally in this browser from loaded or saved Onyx data.")
                                ]
                    , \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "role" "tablist") ]
                            |> Query.has [ Selector.text "Pictures", Selector.text "Files", Selector.text "Links" ]
                    , \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-media-filter" "links") ]
                            |> Query.has [ Selector.text "example.test" ]
                    , \_ ->
                        query open
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Jump to link example.test") ]
                    , \_ ->
                        query open
                            |> Query.find [ Selector.attribute (Attr.attribute "data-media-filter" "pictures") ]
                            |> Query.has [ Selector.text "No pictures from this conversation are on this device." ]
                    , \_ ->
                        query channelModel
                            |> Query.hasNot [ Selector.attribute (Attr.attribute "data-testid" "room-media-index") ]
                    ]
                    ()
        , test "media panel loading and error states" <|
            \_ ->
                let
                    loading =
                        { channelModel | mediaIndexOpen = True, mediaIndexTarget = "#c", mediaIndexVaultState = MediaVaultLoading }

                    failed =
                        { loading | mediaIndexVaultState = MediaVaultFailed }

                    vaultRow =
                        { id = "#c:7"
                        , wireMessageId = Nothing
                        , target = "#c"
                        , from = "alice"
                        , body = "https://vault.example/old"
                        , at = 10
                        , rowType = "msg"
                        , deleted = False
                        , redacted = False
                        , replyTo = Nothing
                        }

                    partial =
                        { failed | mediaIndexVault = [ vaultRow ] }
                in
                Expect.all
                    [ \_ ->
                        query loading
                            |> Query.has [ Selector.text "Loading media from this device…" ]
                    , \_ ->
                        query failed
                            |> Query.has [ Selector.text "Device history is unavailable. Showing media from the live conversation and any history recovered." ]
                    , \_ ->
                        query failed
                            |> Query.find [ Selector.class "room-media-index-retry" ]
                            |> Event.simulate Event.click
                            |> Event.expect MediaIndexRetry
                    , \_ ->
                        query partial
                            |> Query.has [ Selector.text "Device history is incomplete. Showing live media and the history recovered so far; more history may exist." ]
                    ]
                    ()
        , test "media picture consent gates cross-origin images" <|
            \_ ->
                let
                    withPics =
                        feed
                            (feed channelModel "@msgid=p1 :alice!u@h PRIVMSG #c :[file: a.png] 4 KB https://app.example.test/uploads/a.png")
                            "@msgid=p2 :alice!u@h PRIVMSG #c :[file: b.png] 4 KB https://cdn.example/b.png"

                    base =
                        { withPics
                            | origin = "https://app.example.test"
                            , mediaIndexOpen = True
                            , mediaIndexTarget = "#c"
                            , mediaIndexVaultState = MediaVaultReady
                        }

                    allowed =
                        { base | mediaPictureAllowed = Set.fromList [ "https://cdn.example/b.png" ] }
                in
                Expect.all
                    [ \_ ->
                        query base
                            |> Query.find
                                [ Selector.attribute (Attr.attribute "data-media-filter" "pictures")
                                , Selector.containing [ Selector.attribute (Attr.attribute "src" "https://app.example.test/uploads/a.png") ]
                                ]
                            |> Query.has [ Selector.text "a.png" ]
                    , \_ ->
                        query base
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Load external picture from cdn.example") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MediaPictureAllow { href = "https://cdn.example/b.png" })
                    , \_ ->
                        query allowed
                            |> Query.hasNot [ Selector.text "Load picture" ]
                    , \_ ->
                        query allowed
                            |> Query.find
                                [ Selector.attribute (Attr.attribute "data-media-filter" "pictures")
                                , Selector.containing [ Selector.attribute (Attr.attribute "src" "https://cdn.example/b.png") ]
                                ]
                            |> Query.has [ Selector.text "b.png" ]
                    ]
                    ()
        , test "media file rows and tabs fold" <|
            \_ ->
                let
                    withFile =
                        feed channelModel "@msgid=f1 :alice!u@h PRIVMSG #c :[file: notes.pdf] 12 KB https://cdn.example/notes.pdf"

                    open =
                        { withFile | mediaIndexOpen = True, mediaIndexTarget = "#c", mediaIndexVaultState = MediaVaultReady }
                in
                Expect.all
                    [ \_ ->
                        query open
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Jump to file notes.pdf") ]
                    , \_ ->
                        query open
                            |> Query.findAll [ Selector.attribute (Attr.attribute "role" "tab") ]
                            |> Query.count (Expect.equal 3)
                    , \_ ->
                        query open
                            |> Query.find
                                [ Selector.class "room-media-index-filter"
                                , Selector.containing [ Selector.text "Files" ]
                                ]
                            |> Event.simulate Event.click
                            |> Event.expect (MediaIndexFilter { filter = Files })
                    ]
                    ()
        , test "media toggle opens the panel" <|
            \_ ->
                Expect.all
                    [ \_ ->
                        query channelModel
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ribbon-room-media") ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Media: pictures, files, and links for #c") ]
                    , \_ ->
                        query channelModel
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ribbon-room-media") ]
                            |> Event.simulate Event.click
                            |> Event.expect MediaIndexOpen
                    ]
                    ()
        , test "first-party upload preview thumbnails load without consent" <|
            \_ ->
                let
                    withLink =
                        feed channelModel ":alice!u@h PRIVMSG #c :read https://example.test/story today"

                    card =
                        { url = "https://example.test/story"
                        , title = "Story"
                        , description = ""
                        , image = "https://app.example.test/uploads/i.png"
                        , site = ""
                        }

                    cached =
                        { withLink
                            | origin = "https://app.example.test"
                            , linkPreviews =
                                Dict.fromList [ ( "https://example.test/story", Just card ) ]
                        }
                in
                Expect.all
                    [ \_ ->
                        query cached
                            |> Query.find [ Selector.class "shell-msg-preview-thumb" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "src" "https://app.example.test/uploads/i.png") ]
                    , \_ ->
                        query cached
                            |> Query.hasNot [ Selector.text "Load image" ]
                    ]
                    ()
        , test "same-origin paths outside the upload store never auto-load" <|
            \_ ->
                let
                    origin m =
                        { m | origin = "https://app.example.test" }

                    beaconReceipt =
                        feed channelModel "@msgid=b1 :alice!u@h PRIVMSG #c :[file: a.png] 4 KB https://app.example.test/linkpreview?url=https%3A%2F%2Fattacker.example%2Fb"
                            |> origin

                    relativeReceipt =
                        feed channelModel "@msgid=b2 :alice!u@h PRIVMSG #c :[file] /linkpreview?url=x&x=.png"
                            |> origin

                    traversal =
                        feed channelModel "@msgid=b3 :alice!u@h PRIVMSG #c :[file: a.png] 4 KB https://app.example.test/uploads/%2e%2e/linkpreview.png"
                            |> origin

                    inline =
                        feed channelModel ":alice!u@h PRIVMSG #c :see https://app.example.test/api/beacon.png now"
                            |> origin
                in
                Expect.all
                    [ \_ -> query beaconReceipt |> Query.hasNot [ Selector.tag "img" ]
                    , \_ -> query beaconReceipt |> Query.has [ Selector.class "shell-msg-file" ]
                    , \_ -> query relativeReceipt |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ -> query traversal |> Query.hasNot [ Selector.class "shell-msg-media-open" ]
                    , \_ -> query inline |> Query.hasNot [ Selector.class "shell-msg-media-open" ]
                    , \_ -> query inline |> Query.has [ Selector.class "shell-msg-media-consent" ]
                    ]
                    ()
        , test "preview card opens the fetched URL and names its real host" <|
            \_ ->
                let
                    withLink =
                        feed channelModel ":alice!u@h PRIVMSG #c :read https://paste.example.test/x today"

                    card =
                        { url = "https://phish.example.net/login"
                        , title = "Sign in"
                        , description = ""
                        , image = ""
                        , site = "GitHub"
                        }

                    cached =
                        { withLink
                            | origin = "https://app.example.test"
                            , linkPreviews = Dict.fromList [ ( "https://paste.example.test/x", Just card ) ]
                        }
                in
                Expect.all
                    [ \_ ->
                        query cached
                            |> Query.find [ Selector.class "shell-msg-preview-link" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "href" "https://paste.example.test/x") ]
                    , \_ ->
                        query cached
                            |> Query.find [ Selector.class "shell-msg-preview-site" ]
                            |> Query.has [ Selector.text "GitHub · paste.example.test" ]
                    , \_ ->
                        query cached
                            |> Query.findAll [ Selector.attribute (Attr.attribute "href" "https://phish.example.net/login") ]
                            |> Query.count (Expect.equal 0)
                    ]
                    ()
        , test "preview thumbnails obey blocked hosts and https-only, with no consent button" <|
            \_ ->
                let
                    withLink =
                        feed channelModel ":alice!u@h PRIVMSG #c :read https://example.test/story today"

                    card image =
                        { url = "https://example.test/story"
                        , title = "Story"
                        , description = ""
                        , image = image
                        , site = ""
                        }

                    cached image =
                        { withLink
                            | origin = "https://app.example.test"
                            , linkPreviews = Dict.fromList [ ( "https://example.test/story", Just (card image) ) ]
                        }

                    blocked =
                        let
                            m =
                                cached "https://tracker.example.test/i.png"

                            p =
                                m.prefs
                        in
                        { m | prefs = { p | blockedHosts = [ "tracker.example.test" ] } }
                            |> (\x -> allowNewestRowUrl x "https://tracker.example.test/i.png")

                    plain =
                        let
                            m =
                                cached "http://cdn.example.test/i.png"

                            p =
                                m.prefs
                        in
                        { m | prefs = { p | httpsOnly = True } }
                            |> (\x -> allowNewestRowUrl x "http://cdn.example.test/i.png")

                    allowedHost =
                        cached "https://cdn.example.test/i.png"
                in
                Expect.all
                    [ \_ -> query blocked |> Query.hasNot [ Selector.class "shell-msg-preview-consent" ]
                    , \_ -> query blocked |> Query.hasNot [ Selector.class "shell-msg-preview-thumb" ]
                    , \_ -> query plain |> Query.hasNot [ Selector.class "shell-msg-preview-consent" ]
                    , \_ -> query plain |> Query.hasNot [ Selector.class "shell-msg-preview-thumb" ]
                    , \_ ->
                        query allowedHost
                            |> Query.find [ Selector.class "shell-msg-preview-consent" ]
                            |> Query.has [ Selector.text "Load image from cdn.example.test" ]
                    ]
                    ()
        , test "external file chips show the destination host and full URL" <|
            \_ ->
                let
                    external =
                        feed channelModel "@msgid=f1 :alice!u@h PRIVMSG #c :[file: quarterly-report.pdf] 1.2 MB https://evil.example/payload.exe"
                            |> (\m -> { m | origin = "https://app.example.test" })

                    firstParty =
                        feed channelModel "@msgid=f2 :alice!u@h PRIVMSG #c :[file: notes.pdf] 1.2 MB https://app.example.test/uploads/notes.pdf"
                            |> (\m -> { m | origin = "https://app.example.test" })

                    spoofed =
                        feed channelModel "@msgid=f3 :alice!u@h PRIVMSG #c :[file: invoice\u{202E}fdp.exe] 12 KB https://app.example.test/uploads/x.exe"
                            |> (\m -> { m | origin = "https://app.example.test" })
                in
                Expect.all
                    [ \_ ->
                        query external
                            |> Query.find [ Selector.class "shell-msg-file" ]
                            |> Query.has
                                [ Selector.attribute (Attr.attribute "title" "https://evil.example/payload.exe")
                                , Selector.text "evil.example"
                                , Selector.text "quarterly-report.pdf"
                                ]
                    , \_ ->
                        query firstParty
                            |> Query.find [ Selector.class "shell-msg-file" ]
                            |> Query.findAll [ Selector.class "shell-msg-file-host" ]
                            |> Query.count (Expect.equal 0)
                    , \_ ->
                        query spoofed
                            |> Query.find [ Selector.class "shell-msg-file-name" ]
                            |> Query.has [ Selector.text "invoicefdp.exe" ]
                    ]
                    ()
        , test "composer attach button and staged rows render" <|
            \_ ->
                let
                    staged =
                        { channelModel
                            | attachments =
                                [ { id = 0, key = "att-0", position = 0, name = "a.png", size = 10, mime = "image/png", status = StagedUploading, progress = Just 42 }
                                ]
                        }
                in
                Expect.all
                    [ \_ ->
                        query staged
                            |> Query.find [ Selector.class "onyx-attach-open" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Attach files") ]
                    , \_ ->
                        query staged
                            |> Query.has [ Selector.text "Uploading 42%" ]
                    , \_ ->
                        query staged
                            |> Query.find [ Selector.class "shell-attachment-progress" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "value" "42") ]
                    , \_ ->
                        query
                            { channelModel
                                | attachments =
                                    [ { id = 0, key = "att-0", position = 0, name = "a.png", size = 10, mime = "image/png", status = StagedUploading, progress = Nothing }
                                    ]
                            }
                            |> Query.has [ Selector.text "Uploading…" ]
                    ]
                    ()
        , test "topic picker offers registry conversations" <|
            \_ ->
                let
                    topical =
                        { channelModel | topicHistory = Dict.fromList [ ( "#c", [ "Sprint" ] ) ] }

                    ( selected, _ ) =
                        update (ChannelTopicSelect { channel = "#c", topic = Just "Sprint" }) topical
                in
                Expect.all
                    [ \_ ->
                        query topical
                            |> Query.has [ Selector.text "Sprint" ]
                    , \_ ->
                        query selected
                            |> Query.has [ Selector.text "Conversation: Sprint " ]
                    ]
                    ()
        , test "thread renders attachment file chips with links" <|
            \_ ->
                let
                    withFile =
                        feedMultiline channelModel "file-image" "#c"
                            [ "see this"
                            , "[file: a.png] 2.0 KB https://cdn.example.test/a.png"
                            ]

                    prefsOff =
                        let
                            p =
                                withFile.prefs
                        in
                        { withFile | prefs = { p | linkPreviews = False } }
                in
                Expect.all
                    [ \_ ->
                        -- Default prefs keep the link-preview switch on, so a
                        -- public cross-origin receipt defers to media consent.
                        query withFile
                            |> Query.find [ Selector.class "shell-msg-media-consent" ]
                            |> Query.has [ Selector.text "Load external image" ]
                    , \_ ->
                        query prefsOff
                            |> Query.find [ Selector.class "shell-msg-file" ]
                            |> Query.has
                                [ Selector.text "a.png"
                                , Selector.text "2.0 KB"
                                , Selector.attribute (Attr.attribute "target" "_blank")
                                ]
                    , \_ ->
                        query prefsOff
                            |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    ]
                    ()
        , test "attached first-party upload image unfurls once and opens the lightbox" <|
            \_ ->
                let
                    withFile =
                        feedMultiline channelModel "same-origin-image" "#c"
                            [ "see this"
                            , "[file: a.png] 2.0 KB https://app.example.test/uploads/a.png"
                            ]

                    sameOrigin =
                        { withFile | origin = "https://app.example.test" }

                    opened =
                        Tuple.first (update (MediaLightboxOpen "https://app.example.test/uploads/a.png") sameOrigin)

                    closed =
                        Tuple.first (update MediaLightboxClose opened)

                    ( _, saveOut ) =
                        update (MediaSave "https://app.example.test/uploads/a.png") opened
                in
                Expect.all
                    [ \_ ->
                        -- A unique find proves the receipt URL unfurls exactly
                        -- once (no bare-URL double render).
                        query sameOrigin
                            |> Query.find
                                [ Selector.tag "img"
                                , Selector.attribute (Attr.attribute "src" "https://app.example.test/uploads/a.png")
                                ]
                            |> Query.has [ Selector.attribute (Attr.attribute "alt" "") ]
                    , \_ ->
                        query sameOrigin
                            |> Query.find [ Selector.class "shell-msg-media-open" ]
                            |> Event.simulate Event.click
                            |> Event.expect (MediaLightboxOpen "https://app.example.test/uploads/a.png")
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "shell-msg-lightbox-dialog" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Image: a.png") ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "shell-msg-lightbox-save" ]
                            |> Event.simulate Event.click
                            |> Event.expect (MediaSave "https://app.example.test/uploads/a.png")
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "shell-msg-lightbox-close" ]
                            |> Event.simulate Event.click
                            |> Event.expect MediaLightboxClose
                    , \_ ->
                        query closed
                            |> Query.hasNot [ Selector.class "shell-msg-lightbox" ]
                    , \_ ->
                        case saveOut of
                            [ MediaSaveDownload req ] ->
                                Expect.all
                                    [ \_ -> Expect.equal "https://app.example.test/uploads/a.png" req.href
                                    , \_ -> Expect.equal "a.png" req.name
                                    ]
                                    ()

                            _ ->
                                Expect.fail "MediaSave emits one MediaSaveDownload outbound"
                    ]
                    ()
        , test "attached video honors the link-preview preference" <|
            \_ ->
                let
                    withFile =
                        feedMultiline channelModel "remote-video" "#c"
                            [ "watch this"
                            , "[file: v.mp4] 1.0 MB https://cdn.example.test/v.mp4"
                            ]

                    remote =
                        { withFile | origin = "https://app.example.test" }

                    prefsOff =
                        let
                            p =
                                remote.prefs
                        in
                        { remote | prefs = { p | linkPreviews = False } }

                    allowed =
                        allowNewestRowUrl remote "https://cdn.example.test/v.mp4"
                in
                Expect.all
                    [ \_ ->
                        query remote
                            |> Query.find [ Selector.class "shell-msg-media-consent" ]
                            |> Query.has [ Selector.text "Load external video" ]
                    , \_ ->
                        query prefsOff
                            |> Query.find [ Selector.class "shell-msg-file" ]
                            |> Query.has [ Selector.text "v.mp4" ]
                    , \_ ->
                        query prefsOff
                            |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ ->
                        query allowed
                            |> Query.find [ Selector.tag "video" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Attached video v.mp4") ]
                    ]
                    ()
        , test "attached audio never unfurls inline" <|
            \_ ->
                let
                    withFile =
                        feedMultiline channelModel "same-origin-audio" "#c"
                            [ "hear this"
                            , "[file: a.mp3] 1.0 MB https://app.example.test/a.mp3"
                            ]

                    sameOrigin =
                        { withFile | origin = "https://app.example.test" }
                in
                Expect.all
                    [ \_ ->
                        query sameOrigin
                            |> Query.find [ Selector.class "shell-msg-file" ]
                            |> Query.has [ Selector.text "a.mp3" ]
                    , \_ ->
                        query sameOrigin
                            |> Query.hasNot [ Selector.class "shell-msg-media" ]
                    , \_ ->
                        query sameOrigin
                            |> Query.hasNot [ Selector.tag "audio" ]
                    ]
                    ()
        , test "thread marks queued placeholders pending" <|
            \_ ->
                let
                    ( queued, _ ) =
                        update (OutboxQueued { id = "ob-9", target = "#c", text = "later", queuedAt = 5, revision = Nothing }) channelModel

                    q =
                        query queued
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-pending" ] q
                    , \_ -> Query.has [ Selector.text "· queued" ] q
                    ]
                    ()
        , test "thread shows the UTC clock for stamped rows" <|
            \_ ->
                let
                    stamped =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@time=2026-10-04T12:34:00Z :alice!u@h PRIVMSG #c :stamped")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    q =
                        query stamped
                in
                Expect.all
                    [ \_ ->
                        Query.find [ Selector.tag "time" ] q
                            |> Query.has
                                [ Selector.text "12:34"
                                , Selector.attribute (Attr.datetime "2026-10-04T12:34:00.000Z")
                                ]
                    ]
                    ()
        , test "thread honors the 12-hour clock preference" <|
            \_ ->
                let
                    stamped =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@time=2026-10-04T14:05:00Z :alice!u@h PRIVMSG #c :stamped")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                            |> (\m -> Tuple.first (update (AppearanceSetPref { key = "clock", value = "12h" }) m))
                in
                query stamped
                    |> Query.find [ Selector.tag "time" ]
                    |> Query.has [ Selector.text "2:05 PM" ]
        , test "composer shows the armed reply with cancel" <|
            \_ ->
                let
                    armed =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello there")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                            |> (\m -> Tuple.first (update (ReplyArm { target = "#c", msgid = "m1" }) m))

                    other =
                        { armed | activeChannel = Just "#d" }

                    withdrawn =
                        feed armed ":alice!u@h REDACT #c m1 :spam"
                in
                Expect.all
                    [ \_ ->
                        query armed
                            |> Query.find [ Selector.class "shell-composer-context" ]
                            |> Query.has [ Selector.text "Replying to", Selector.text "alice", Selector.text "hello there" ]
                    , \_ ->
                        query armed
                            |> Query.find [ Selector.class "shell-composer-context-close" ]
                            |> Event.simulate Event.click
                            |> Event.expect ReplyCancel
                    , \_ ->
                        query other
                            |> Query.hasNot [ Selector.class "shell-composer-context" ]
                    , \_ ->
                        query withdrawn
                            |> Query.find [ Selector.class "shell-composer-context-text" ]
                            |> Query.has [ Selector.text "[message deleted]" ]
                    ]
                    ()
        , test "composer shows the armed edit with a save CTA" <|
            \_ ->
                let
                    armed =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m9 :me!u@h PRIVMSG #c :mine here")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                            |> (\m -> Tuple.first (update (EditArm { target = "#c", msgid = "m9" }) m))

                    other =
                        { armed | activeChannel = Just "#d" }

                    emptied =
                        { armed | composer = "" }
                in
                Expect.all
                    [ \_ ->
                        query armed
                            |> Query.find [ Selector.class "shell-composer-context--edit" ]
                            |> Query.has [ Selector.text "Editing", Selector.text "mine here" ]
                    , \_ ->
                        query armed
                            |> Query.find [ Selector.class "shell-composer-context-close" ]
                            |> Event.simulate Event.click
                            |> Event.expect EditCancel
                    , \_ ->
                        query armed
                            |> Query.find [ Selector.tag "textarea", Selector.attribute (Attr.placeholder "Edit message") ]
                            |> Query.has [ Selector.attribute (Attr.placeholder "Edit message") ]
                    , \_ ->
                        query armed
                            |> Query.find [ Selector.class "onyx-composer", Selector.tag "button", Selector.attribute (Attr.type_ "submit") ]
                            |> Query.has
                                [ Selector.text "Save"
                                , Selector.attribute (Attr.attribute "aria-label" "Save edit")
                                , Selector.disabled False
                                ]
                    , \_ ->
                        query emptied
                            |> Query.find [ Selector.class "onyx-composer", Selector.tag "button", Selector.attribute (Attr.type_ "submit") ]
                            |> Query.has [ Selector.disabled True ]
                    , \_ ->
                        query other
                            |> Query.hasNot [ Selector.class "shell-composer-context--edit" ]
                    ]
                    ()
        , test "composer Escape cancels the edit, then the reply" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    base =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m9 :me!u@h PRIVMSG #c :mine here")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello there")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    edited =
                        Tuple.first (update (EditArm { target = "#c", msgid = "m9" }) base)

                    replied =
                        Tuple.first (update (ReplyArm { target = "#c", msgid = "m1" }) base)

                    -- Both arms at once is unreachable through update
                    -- (they clear each other), so the decoder priority
                    -- is pinned by direct construction.
                    both =
                        { replied | editingMessage = Just { target = "#c", msgid = "m9", draft = "" }, composer = "mine here" }
                in
                Expect.all
                    [ \_ ->
                        query edited
                            |> Query.find [ Selector.tag "textarea", Selector.attribute (Attr.placeholder "Edit message") ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect EditCancel
                    , \_ ->
                        query replied
                            |> Query.find [ Selector.tag "textarea", Selector.attribute (Attr.placeholder "Message") ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect ReplyCancel
                    , \_ ->
                        query both
                            |> Query.find [ Selector.tag "textarea", Selector.attribute (Attr.placeholder "Edit message") ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect EditCancel
                    ]
                    ()
        , test "thread rows offer a capability-gated message menu" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    base =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello there")
                            |> (\m -> feed m "@msgid=m9 :me!u@h PRIVMSG #c :mine here")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    opened =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m1" }) base)

                    owned =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m9" }) { base | caps = [ "draft/message-editing", "draft/message-redaction" ] })

                    ownedCanonical =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m9" }) { base | caps = [ "message-editing", "message-redaction" ] })

                    asked =
                        Tuple.first (update MessageMenuDeleteAsk owned)
                in
                Expect.all
                    [ \_ ->
                        query base
                            |> Query.find
                                [ Selector.class "onyx-msg-menu-trigger"
                                , Selector.attribute (Attr.attribute "aria-label" "Message actions for message from alice")
                                ]
                            |> Query.find [ Selector.class "onyx-icon", Selector.attribute (Attr.attribute "data-icon" "more") ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-hidden" "true") ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Actions for message from alice") ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has
                                [ Selector.text "Reply"
                                , Selector.text "Copy text"
                                , Selector.text "More…"
                                ]
                    , \_ ->
                        query (Tuple.first (update (MessageMenuMore True) opened))
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has
                                [ Selector.text "Quote"
                                , Selector.text "Copy link to message"
                                , Selector.text "Search this text"
                                , Selector.text "Start a topic here"
                                , Selector.text "Ignore alice"
                                , Selector.text "Hide alice"
                                ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.hasNot [ Selector.text "Edit", Selector.text "Delete" ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Reply to alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (ReplyArm { target = "#c", msgid = "m1" })
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect MessageMenuDismiss
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu-backdrop" ]
                            |> Event.simulate Event.click
                            |> Event.expect MessageMenuDismiss
                    , \_ ->
                        query (Tuple.first (update (MessageMenuMore True) opened))
                            |> Query.find
                                [ Selector.tag "a"
                                , Selector.attribute (Attr.attribute "aria-label" "Room stats for #c")
                                ]
                            |> Query.has
                                [ Selector.text "Room stats"
                                , Selector.attribute (Attr.href "/stats/?room=%23c")
                                ]
                    , \_ ->
                        query owned
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has [ Selector.text "Edit", Selector.text "Delete" ]
                    , \_ ->
                        query ownedCanonical
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has [ Selector.text "Edit", Selector.text "Delete" ]
                    , \_ ->
                        query owned
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Delete message from me") ]
                            |> Event.simulate Event.click
                            |> Event.expect MessageMenuDeleteAsk
                    , \_ ->
                        query asked
                            |> Query.find [ Selector.class "onyx-msg-menu-delete-confirm" ]
                            |> Query.has [ Selector.text "Delete this message?", Selector.text "Keep message" ]
                    , \_ ->
                        query asked
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Keep message from me") ]
                            |> Event.simulate Event.click
                            |> Event.expect MessageMenuClose
                    , \_ ->
                        query asked
                            |> Query.find
                                [ Selector.tag "button"
                                , Selector.attribute (Attr.attribute "aria-label" "Confirm deleting message from me")
                                ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageDeleteRequested "#c" "m9")
                    , \_ ->
                        query (Tuple.first (update (MessageMenuMore True) opened))
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Ignore alice on this device") ]
                            |> Event.simulate Event.click
                            |> Event.expect (IgnoreUser "alice")
                    , \_ ->
                        query (Tuple.first (update (MessageMenuMore True) opened))
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Hide messages from alice in this feed") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageCollapseToggle { nick = "alice" })
                    , \_ ->
                        Tuple.first (update (MessageCollapseToggle { nick = "alice" }) base)
                            |> query
                            |> Query.hasNot [ Selector.text "hello there" ]
                    ]
                    ()
                , test "reaction picker panel searches and chooses" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    base =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello there")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    opened =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m1" }) base)

                    picked =
                        Tuple.first (update (ReactionPickerOpen { target = "#c", msgid = "m1" }) base)

                    searched =
                        Tuple.first (update (ReactionPickerSearch "heart") picked)
                in
                Expect.all
                    [ \_ ->
                        query opened
                            |> Query.find [ Selector.class "onyx-msg-menu" ]
                            |> Query.has [ Selector.text "Add reaction" ]
                    , \_ ->
                        query opened
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Choose reaction for message from alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (ReactionPickerOpen { target = "#c", msgid = "m1" })
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.class "onyx-react-picker" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Choose reaction for message from alice") ]
                    , \_ ->
                        query picked
                            |> Query.find
                                [ Selector.tag "input"
                                , Selector.attribute (Attr.attribute "aria-label" "Search emoji")
                                ]
                            |> Query.has [ Selector.attribute (Attr.placeholder "Search emoji") ]
                    , \_ ->
                        query picked
                            |> Query.find
                                [ Selector.tag "input"
                                , Selector.attribute (Attr.attribute "aria-label" "Search emoji")
                                ]
                            |> Event.simulate (Event.input "rocket")
                            |> Event.expect (ReactionPickerSearch "rocket")
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.class "onyx-react-grid" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Emoji results") ]
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "React to message from alice with rocket") ]
                            |> Event.simulate Event.click
                            |> Event.expect (ReactionPickerChoose "🚀")
                    , \_ ->
                        query searched
                            |> Query.find [ Selector.class "onyx-react-grid" ]
                            |> Query.has [ Selector.text "💙" ]
                    , \_ ->
                        query searched
                            |> Query.find [ Selector.class "onyx-react-grid" ]
                            |> Query.hasNot [ Selector.text "😀" ]
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.class "onyx-react-picker" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect ReactionPickerClose
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.class "onyx-react-backdrop" ]
                            |> Event.simulate Event.click
                            |> Event.expect ReactionPickerClose
                    , \_ ->
                        query picked
                            |> Query.hasNot [ Selector.class "onyx-msg-menu" ]
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.class "onyx-react-grid" ]
                            |> Query.hasNot [ Selector.text "no matches" ]
                    , \_ ->
                        let
                            missed =
                                Tuple.first (update (ReactionPickerSearch "missing_key") picked)
                        in
                        query missed
                            |> Query.find [ Selector.class "onyx-react-grid" ]
                            |> Query.has [ Selector.text "No matches" ]
                    , \_ ->
                        query picked
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "React to message from alice with rocket") ]
                            |> Query.has [ Selector.attribute (Attr.attribute "role" "option") ]
                    ]
                    ()
                , test "whois sheet renders the folded network identity" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    rosterBase =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    loading =
                        Tuple.first (update (WhoisRequest "alice") blank)

                    full =
                        loading
                            |> (\m -> feed m ":s 330 me alice alice-account :logged in as")
                            |> (\m -> feed m ":s 311 me alice auser ahost * :Alice Example")
                            |> (\m -> feed m ":s 312 me alice irc.example :Example edge")
                            |> (\m -> feed m ":s 313 me alice :is a Network Administrator")
                            |> (\m -> feed m ":s 317 me alice 125 1700000000 :seconds idle")
                            |> (\m -> feed m ":s 319 me alice :#root #other")
                            |> (\m -> feed m ":s 301 me alice :Writing tests")
                            |> (\m -> feed m ":s 671 me alice :is using a secure connection (TLS_AES_128_GCM_SHA256)")
                            |> (\m -> feed m ":s 276 me alice :has client certificate fingerprint SHA256:abc")
                            |> (\m -> feed m ":s 335 me alice :is a bot")
                            |> (\m -> feed m ":s 320 me alice :Uses a secure connection")

                    settled =
                        Tuple.first (update (WhoisRequest "quiet") blank)
                            |> (\m -> feed m ":s 318 me quiet :End of WHOIS")

                    offline =
                        Tuple.first (update (WhoisRequest "off") { blank | connection = Offline })

                    departed =
                        Tuple.first (update (WhoisRequest "ghost") blank)
                            |> (\m -> feed m ":server 401 me ghost :No such nick")

                    timedOut =
                        Tuple.first (update (WhoisTimeoutElapsed { nick = "alice", gen = 1 }) loading)
                in
                Expect.all
                    [ \_ ->
                        query rosterBase
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "View network profile for alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (WhoisRequest "alice")
                    , \_ ->
                        query loading
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Profile: alice") ]
                    , \_ ->
                        query loading
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.find [ Selector.attribute (Attr.attribute "role" "status") ]
                            |> Query.has [ Selector.text "Asking the network" ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.has
                                [ Selector.text "~alice-account"
                                , Selector.text "auser@ahost"
                                , Selector.text "Alice Example"
                                , Selector.text "Network Administrator"
                                , Selector.text "Bot account"
                                , Selector.text "Writing tests"
                                , Selector.text "2 minutes"
                                , Selector.text "TLS_AES_128_GCM_SHA256"
                                , Selector.text "SHA256:abc"
                                , Selector.text "Uses a secure connection"
                                ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Rooms shared with alice") ]
                            |> Query.has [ Selector.tag "ul" ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Room ledger for #root") ]
                            |> Query.has [ Selector.attribute (Attr.href "/stats/?room=%23root") ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Network notes for alice") ]
                            |> Query.has [ Selector.tag "ul" ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.find [ Selector.tag "time" ]
                            |> Query.has [ Selector.attribute (Attr.attribute "datetime" (App.millisToIso 1700000000000)) ]
                    , \_ ->
                        query full
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Close member profile") ]
                            |> Event.simulate Event.click
                            |> Event.expect WhoisClose
                    , \_ ->
                        query full
                            |> Query.find [ Selector.class "onyx-profile-backdrop" ]
                            |> Event.simulate Event.click
                            |> Event.expect WhoisClose
                    , \_ ->
                        query full
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect WhoisClose
                    , \_ ->
                        query settled
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.has [ Selector.text "The network returned no additional profile details." ]
                    , \_ ->
                        query offline
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.find [ Selector.attribute (Attr.attribute "role" "alert") ]
                            |> Query.has [ Selector.text "Reconnect to request profile details." ]
                    , \_ ->
                        query departed
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.find [ Selector.attribute (Attr.attribute "role" "alert") ]
                            |> Query.has [ Selector.text "No profile was found for ghost." ]
                    , \_ ->
                        query timedOut
                            |> Query.find [ Selector.class "onyx-profile-sheet" ]
                            |> Query.find [ Selector.attribute (Attr.attribute "role" "alert") ]
                            |> Query.has [ Selector.text "did not answer in time" ]
                    ]
                    ()
                , test "member card renders identity, actions, and details" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    rosterBase =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    carded =
                        Tuple.first (update (UserProfileOpened { nick = "alice", channel = "#c" }) rosterBase)

                    enriched =
                        Tuple.first (update (WhoisRequest "alice") carded)
                            |> (\m -> feed m ":s 330 me alice alice-account :logged in as")
                            |> (\m -> feed m ":s 311 me alice auser ahost * :Alice Example")
                            |> (\m -> feed m ":s 313 me alice :is a Network Administrator")

                    blocked =
                        Tuple.first (update (IgnoreUser "alice") carded)

                    selfed =
                        Tuple.first (update (UserProfileOpened { nick = "me", channel = "#c" }) { rosterBase | ourNick = "me" })
                in
                Expect.all
                    [ \_ ->
                        query rosterBase
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "View network profile for alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (WhoisRequest "alice")
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.has
                                [ Selector.attribute (Attr.attribute "role" "dialog")
                                , Selector.text "alice"
                                , Selector.text "Guest"
                                , Selector.text "Member"
                                ]
                    , \_ ->
                        query enriched
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.has
                                [ Selector.text "Account alice-account"
                                , Selector.text "Member in #c"
                                , Selector.text "Network Administrator on this network"
                                , Selector.text "auser@ahost"
                                ]
                    , \_ ->
                        query enriched
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Room ledger for #c") ]
                            |> Query.has [ Selector.attribute (Attr.href "/stats/?room=%23c") ]
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Mention alice in the composer") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MemberMention { nick = "alice", channel = "#c" })
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Send DM to alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MemberMessage "alice")
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Block alice on this device") ]
                            |> Event.simulate Event.click
                            |> Event.expect (SafetyOpenBlock { nick = "alice", guest = True })
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Draft a public note in #root about alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (SafetyOpenReport { nick = "alice", guest = True })
                    , \_ ->
                        query blocked
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Unblock alice on this device") ]
                            |> Event.simulate Event.click
                            |> Event.expect (UnignoreUser "alice")
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Copy name alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MemberCopyNick "alice")
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "View profile of alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MemberCardWhois "alice")
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Close profile for alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect UserProfileClosed
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect UserProfileClosed
                    , \_ ->
                        query selfed
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.hasNot [ Selector.text "Mention", Selector.text "Guest" ]
                    ]
                    ()
                , test "member card prefers a local display name" <|
            \_ ->
                let
                    rosterBase =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    carded =
                        Tuple.first (update (UserProfileOpened { nick = "alice", channel = "#c" }) rosterBase)

                    overridden =
                        { carded | displayNameOverrides = Dict.fromList [ ( "alice", "  Ally  " ) ] }
                in
                Expect.all
                    [ \_ ->
                        query overridden
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.has [ Selector.text "Ally" ]
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.hasNot [ Selector.text "Ally" ]
                    ]
                    ()
        , test "member moderation controls stage a review and confirm" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    prefs =
                        blank.prefs

                    opped =
                        { blank | ourNick = "me", prefs = { prefs | experienceMode = Prefs.ExperienceAdvanced } }
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m ":op!u@h MODE #c +o me")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    carded =
                        Tuple.first (update (UserProfileOpened { nick = "alice", channel = "#c" }) opped)

                    reviewing =
                        Tuple.first (update (ModerationPropose { kind = Moderation.Kick, channel = "#c", target = Just "alice", mask = Nothing, reason = Nothing }) carded)

                    offlineReview =
                        { reviewing | connection = Offline }

                    standardCard =
                        Tuple.first
                            (update (UserProfileOpened { nick = "alice", channel = "#c" })
                                { opped | prefs = { prefs | experienceMode = Prefs.ExperienceStandard } }
                            )
                in
                Expect.all
                    [ \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Moderate alice") ]
                            |> Query.has [ Selector.text "Kick", Selector.text "Ban" ]
                    , \_ ->
                        query carded
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Kick alice from #c") ]
                            |> Event.simulate Event.click
                            |> Event.expect (ModerationPropose { kind = Moderation.Kick, channel = "#c", target = Just "alice", mask = Nothing, reason = Nothing })
                    , \_ ->
                        query reviewing
                            |> Query.find [ Selector.class "onyx-moderation-review" ]
                            |> Query.has
                                [ Selector.attribute (Attr.attribute "aria-label" "Remove from room")
                                , Selector.text "Remove alice from #c. They can rejoin unless they are also blocked."
                                , Selector.text "This sends a kick. It is not undone automatically."
                                , Selector.text "Room moderator"
                                ]
                    , \_ ->
                        query reviewing
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Cancel room action") ]
                            |> Event.simulate Event.click
                            |> Event.expect ModerationCancel
                    , \_ ->
                        query reviewing
                            |> Query.find [ Selector.class "onyx-moderation-review" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect ModerationCancel
                    , \_ ->
                        query reviewing
                            |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Remove from room" ] ]
                            |> Event.simulate Event.click
                            |> Event.expect ModerationConfirm
                    , \_ ->
                        query offlineReview
                            |> Query.find [ Selector.class "onyx-moderation-review" ]
                            |> Query.has [ Selector.text "Reconnect to send this change." ]
                    , \_ ->
                        query standardCard
                            |> Query.find [ Selector.class "onyx-member-card" ]
                            |> Query.hasNot [ Selector.text "Kick" ]
                    ]
                    ()
        , test "person safety sheet confirms blocks and drafts reports" <|
            \_ ->
                let
                    key name composing =
                        Event.custom "keydown"
                            (Encode.object
                                [ ( "key", Encode.string name )
                                , ( "isComposing", Encode.bool composing )
                                ]
                            )

                    base =
                        { blank | ourNick = "me" }

                    blocking =
                        Tuple.first (update (SafetyOpenBlock { nick = "bob", guest = False }) base)

                    reporting =
                        Tuple.first (update (SafetyOpenReport { nick = "eve", guest = True }) base)

                    noted =
                        Tuple.first (update (SafetyNote "posted links in #lounge") reporting)
                            |> (\m -> Tuple.first (update (SafetyReason "spam") m))
                in
                Expect.all
                    [ \_ ->
                        query blocking
                            |> Query.find [ Selector.class "person-safety__panel" ]
                            |> Query.has
                                [ Selector.text "Block bob?"
                                , Selector.text "You will not see bob on this device. They are not told."
                                ]
                    , \_ ->
                        query blocking
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "person-block-confirm") ]
                            |> Event.simulate Event.click
                            |> Event.expect SafetyConfirmBlock
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.class "person-safety__panel" ]
                            |> Query.has
                                [ Selector.text "Report eve"
                                , Selector.text "#root, the main public room"
                                , Selector.text "Leave out private details and evidence."
                                , Selector.text "Guest"
                                ]
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "What happened") ]
                            |> Query.has [ Selector.text "Harassment", Selector.text "Spam" ]
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.tag "input", Selector.attribute (Attr.value "spam") ]
                            |> Event.simulate (Event.check True)
                            |> Event.expect (SafetyReason "spam")
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "person-report-note") ]
                            |> Event.simulate (Event.input "posted links")
                            |> Event.expect (SafetyNote "posted links")
                    , \_ ->
                        query noted
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "person-report-note") ]
                            |> Query.has [ Selector.attribute (Attr.value "posted links in #lounge") ]
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "person-report-submit") ]
                            |> Event.simulate Event.click
                            |> Event.expect SafetySubmitReport
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "person-safety-cancel") ]
                            |> Event.simulate Event.click
                            |> Event.expect SafetyClose
                    , \_ ->
                        query reporting
                            |> Query.find [ Selector.class "person-safety__panel" ]
                            |> Event.simulate (key "Escape" False)
                            |> Event.expect SafetyClose
                    ]
                    ()
        , test "menu translation item, section, and unavailable note" <|
            \_ ->
                let
                    base =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hola mundo")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    avail =
                        { base | translationAvailable = True }

                    opened =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m1" }) avail)
                            |> (\m -> Tuple.first (update (MessageMenuMore True) m))

                    pending =
                        Tuple.first (update (MessageTranslate { target = "#c", msgid = "m1" }) opened)

                    done =
                        Tuple.first
                            (update (TranslationResult { msgid = "m1", lang = "en", source = "hola mundo", ok = True, text = "hello world" }) pending)

                    failed =
                        Tuple.first
                            (update (TranslationResult { msgid = "m1", lang = "en", source = "hola mundo", ok = False, text = "" }) pending)

                    unavail =
                        Tuple.first (update (MessageMenuOpen { target = "#c", msgid = "m1" }) base)
                in
                Expect.all
                    [ \_ ->
                        query opened
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Translate message from alice on this device") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageTranslate { target = "#c", msgid = "m1" })
                    , \_ ->
                        query pending
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Translate message from alice on this device") ]
                            |> Query.has [ Selector.disabled True ]
                    , \_ ->
                        query done
                            |> Query.find [ Selector.class "onyx-msg-menu-translation" ]
                            |> Query.has [ Selector.text "hello world", Selector.text "Copy translation", Selector.text "Dismiss" ]
                    , \_ ->
                        query done
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Copy translated text for message from alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageTranslationCopy { msgid = "m1" })
                    , \_ ->
                        query done
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Dismiss translation for message from alice") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageTranslationDismiss { msgid = "m1" })
                    , \_ ->
                        query failed
                            |> Query.find [ Selector.class "onyx-msg-menu-translation" ]
                            |> Query.has [ Selector.text "On-device translation failed. Retry when the local model is ready.", Selector.text "Retry" ]
                    , \_ ->
                        query failed
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Retry translating message from alice on this device") ]
                            |> Event.simulate Event.click
                            |> Event.expect (MessageTranslate { target = "#c", msgid = "m1" })
                    , \_ ->
                        query unavail
                            |> Query.has
                                [ Selector.text "On-device translation is unavailable in this browser."
                                ]
                    , \_ ->
                        query unavail
                            |> Query.hasNot [ Selector.text "Translate on this device" ]
                    ]
                    ()
        , test "thread renders inbound reply context" <|
            \_ ->
                let
                    convo =
                        blank
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello there")
                            |> (\m -> feed m "@+draft/reply=m1 :bob!u@h PRIVMSG #c :agreed")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                in
                query convo
                    |> Query.find [ Selector.class "shell-msg-reply" ]
                    |> Query.has
                        [ Selector.text "alice"
                        , Selector.text "hello there"
                        , Selector.attribute (Attr.attribute "aria-label" "Replying to alice")
                        ]
        , test "thread hides the clock for unstamped rows" <|
            \_ ->
                query channelModel
                    |> Query.hasNot [ Selector.tag "time" ]
        , test "thread renders boost chips with you state and toggle" <|
            \_ ->
                let
                    reacted =
                        { blank | ourNick = "me" }
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello world")
                            |> (\m -> feed m "@+draft/react=👍;+draft/reply=m1 :bob!u@h TAGMSG #c")
                            |> (\m -> feed m "@+draft/react=👍;+draft/reply=m1 :me!u@h TAGMSG #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    q =
                        query reacted
                in
                Expect.all
                    [ \_ ->
                        Query.find [ Selector.class "boost-bar" ] q
                            |> Query.has [ Selector.text "👍", Selector.text "2" ]
                    , \_ ->
                        Query.find [ Selector.class "boost-pill", Selector.class "you" ] q
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                    , \_ ->
                        Query.find [ Selector.class "boost-pill" ] q
                            |> Event.simulate Event.click
                            |> Event.expect (ReactionSend "#c" "m1" "👍")
                    ]
                    ()
        , test "thread marks edited and withdrawn rows" <|
            \_ ->
                let
                    edited =
                        { blank | ourNick = "me" }
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m "@msgid=m1 :alice!u@h PRIVMSG #c :hello world")
                            |> (\m -> feed m ":alice!u@h EDIT #c m1 :hello edited")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    withdrawn =
                        feed edited ":alice!u@h REDACT #c m1"
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-edited", Selector.text "· edited" ] (query edited)
                    , \_ -> Query.has [ Selector.class "onyx-withdrawn" ] (query withdrawn)
                    , \_ -> Query.has [ Selector.text "[message deleted]" ] (query withdrawn)
                    ]
                    ()
        , test "thread flags mentions and shows the typing line" <|
            \_ ->
                let
                    mentioned =
                        { blank | ourNick = "me" }
                            |> (\m -> feed m ":me!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> feed m ":alice!u@h PRIVMSG #c :hi me")
                            |> (\m -> feed m "@+typing=active :bob!u@h TAGMSG #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                    q =
                        query mentioned
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-mention" ] q
                    , \_ -> Query.has [ Selector.class "onyx-typing", Selector.text "bob is typing…" ] q
                    ]
                    ()
        , test "thread windows long buffers to the trailing slice" <|
            \_ ->
                let
                    q =
                        query bigModel

                    rows =
                        Query.findAll [ Selector.class "onyx-message" ] q
                in
                Expect.all
                    [ \_ -> Query.count (Expect.equal 120) rows
                    , \_ ->
                        Query.find [ Selector.class "onyx-earlier-count" ] q
                            |> Query.has [ Selector.text "30" ]
                    , \_ -> Query.has [ Selector.class "onyx-earlier-button" ] q
                    , \_ -> Query.hasNot [ Selector.class "onyx-latest-button" ] q
                    ]
                    ()
        , test "thread pages back and jumps to latest" <|
            \_ ->
                let
                    paged =
                        { bigModel | threadPageStart = Just 10 }
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-latest-button" ] (query paged)
                    , \_ -> Query.has [ Selector.class "onyx-earlier-button" ] (query paged)
                    , \_ -> Query.has [ Selector.class "onyx-earlier-button" ] (query channelModel)
                    , \_ -> Query.hasNot [ Selector.class "onyx-latest-button" ] (query channelModel)
                    ]
                    ()
        , test "paged day labels compare the first visible row with its predecessor" <|
            \_ ->
                let
                    sunday =
                        1705233600000

                    monday =
                        1705320000000

                    dayPage =
                        { bigModel
                            | zone = Time.utc
                            , nowMs = monday
                            , threadPageStart = Just 10
                            , channels =
                                Dict.map
                                    (\_ channel ->
                                        { channel
                                            | messages =
                                                List.map
                                                    (\row ->
                                                        { row
                                                            | at =
                                                                if row.id < 10 then
                                                                    sunday

                                                                else
                                                                    monday
                                                        }
                                                    )
                                                    channel.messages
                                        }
                                    )
                                    bigModel.channels
                        }

                    q =
                        query dayPage
                in
                Expect.all
                    [ \_ ->
                        Query.findAll [ Selector.class "onyx-day-divider" ] q
                            |> Query.count (Expect.equal 0)
                    , \_ ->
                        Query.findAll [ Selector.class "onyx-message" ] q
                            |> Query.count (Expect.equal 120)
                    , \_ -> Query.has [ Selector.text "row-11" ] q
                    ]
                    ()
        , test "thread renders the unread divider above its boundary row" <|
            \_ ->
                let
                    -- The boundary message arrived while #c was in
                    -- the background, so opening it captured the
                    -- divider; a message read live captures none.
                    caughtUp =
                        blank
                            |> (\m -> feed m ":alice!u@h JOIN #c")
                            |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                            |> (\m -> feed m ":alice!u@h PRIVMSG #c :hello")
                in
                Expect.all
                    [ \_ ->
                        query channelModel
                            |> Query.has
                                [ Selector.class "onyx-unread-divider"
                                , Selector.attribute (Attr.attribute "aria-label" "New messages")
                                , Selector.text "New messages"
                                ]
                    , \_ ->
                        query caughtUp
                            |> Query.hasNot [ Selector.class "onyx-unread-divider" ]
                    ]
                    ()
        , test "thread shows the beginning intro once history exhausts" <|
            \_ ->
                let
                    exhausted =
                        markHistoryExhausted channelModel "#c"
                in
                Expect.all
                    [ \_ ->
                        query exhausted
                            |> Query.has [ Selector.text "No earlier messages to show." ]
                    , \_ ->
                        query channelModel
                            |> Query.hasNot [ Selector.text "No earlier messages to show." ]
                    ]
                    ()
        , test "rail lists the joined channel" <|
            \_ ->
                query channelModel
                    |> Query.has [ Selector.class "onyx-rail", Selector.text "#c" ]
        , test "roster groups ops, voice, and members with counts" <|
            \_ ->
                let
                    q =
                        query channelModel
                in
                Expect.all
                    [ \_ -> Query.find [ Selector.tag "h3", Selector.containing [ Selector.text "Moderators" ] ] q |> Query.has [ Selector.text "1" ]
                    , \_ -> Query.find [ Selector.tag "h3", Selector.containing [ Selector.text "Voiced" ] ] q |> Query.has [ Selector.text "1" ]
                    , \_ -> Query.find [ Selector.tag "h3", Selector.containing [ Selector.text "Members" ] ] q |> Query.has [ Selector.text "1" ]
                    ]
                    ()
        , test "roster marks away members and resolves learned ranks" <|
            \_ ->
                let
                    away =
                        feed channelModel ":bob!u@h AWAY :lunch"

                    q =
                        query away
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-away" ] q
                    , \_ ->
                        Query.find [ Selector.class "onyx-roster-group", Selector.containing [ Selector.text "Moderators" ] ] q
                            |> Query.has [ Selector.text "alice" ]
                    ]
                    ()
        , test "You dialog names the nick without a badge" <|
            \_ ->
                let
                    q =
                        query (Tuple.first (update (NavSelect Nav.You) channelModel))
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-dialog") ]
                in
                Expect.all
                    [ \_ -> Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-nick") ] q |> Query.has [ Selector.text "me" ]
                    , \_ -> Query.hasNot [ Selector.class "onyx-ident-badge" ] q
                    , \_ -> Query.has [ Selector.attribute (Attr.attribute "role" "dialog"), Selector.attribute (Attr.attribute "aria-modal" "true") ] q
                    ]
                    ()
        , test "You dialog flags an enforced guest rename" <|
            \_ ->
                let
                    q =
                        query (Tuple.first (update (NavSelect Nav.You) (feed channelModel ":me!u@h NICK Guest123")))
                            |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-dialog") ]
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.text "Guest123", Selector.text "alias" ] q
                    , \_ -> Query.has [ Selector.text "Guest name — sign in or keep a name to protect it." ] q
                    ]
                    ()
        , test "You dialog offers reclaim while parked on an alias" <|
            \_ ->
                let
                    parked =
                        { channelModel | currentNickIsAlias = True, accountName = Just "alice", youOpen = True }

                    q =
                        query parked

                    shut =
                        query { channelModel | youOpen = True }
                in
                Expect.all
                    [ \_ ->
                        Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-reclaim") ] q
                            |> Event.simulate Event.click
                            |> Event.expect (YouThen ReclaimOpen)
                    , \_ -> Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-nick") ] q |> Query.has [ Selector.text "alias" ]
                    , \_ -> Query.hasNot [ Selector.class "onyx-reclaim" ] q
                    , \_ -> Query.hasNot [ Selector.attribute (Attr.attribute "data-testid" "you-reclaim") ] shut
                    , \_ -> Query.has [ Selector.text "Sign in or change name" ] shut
                    ]
                    ()
        , test "reclaim dialog gates submit on the password" <|
            \_ ->
                let
                    parked =
                        { channelModel | currentNickIsAlias = True, accountName = Just "alice" }

                    gated =
                        query { parked | reclaimOpen = True }

                    typed =
                        query { parked | reclaimOpen = True, reclaimPassword = "s3cret" }

                    submit =
                        Query.find [ Selector.class "onyx-reclaim-submit" ]
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-reclaim" ] gated
                    , \_ -> Query.has [ Selector.text "take this name back" ] gated
                    , \_ ->
                        submit gated
                            |> Query.has [ Selector.disabled True ]
                    , \_ ->
                        submit typed
                            |> Query.has [ Selector.disabled False ]
                    , \_ -> Query.has [ Selector.text "Cancel" ] typed
                    ]
                    ()
        , test "composer offers the audience toggle on advertised channels" <|
            \_ ->
                let
                    statusSupport =
                        Isupport.applyIsupportToken channelModel.isupport "STATUSMSG" "!.@+"

                    offered =
                        query { channelModel | isupport = statusSupport }

                    aimed =
                        query { channelModel | isupport = statusSupport, composerAudience = Just '@' }

                    plain =
                        query channelModel
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-audience-toggle" ] offered
                    , \_ ->
                        Query.find [ Selector.class "onyx-audience-toggle" ] offered
                            |> Query.has [ Selector.text "Everyone" ]
                    , \_ ->
                        Query.find [ Selector.class "onyx-audience-toggle" ] aimed
                            |> Query.has
                                [ Selector.text "Moderators"
                                , Selector.class "onyx-audience-toggle-set"
                                ]
                    , \_ -> Query.hasNot [ Selector.class "onyx-audience-toggle" ] plain
                    ]
                    ()
        , test "status rows carry the audience badge" <|
            \_ ->
                let
                    statusSupport =
                        Isupport.applyIsupportToken channelModel.isupport "STATUSMSG" "!.@+"

                    q =
                        query
                            ({ channelModel | isupport = statusSupport }
                                |> (\m -> feed m ":bob!u@h PRIVMSG #c :hey")
                                |> (\m -> feed m ":alice!u@h PRIVMSG @#c :ops hello")
                            )

                    badge =
                        Query.find [ Selector.class "onyx-audience" ] q
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.class "onyx-audience" ] q
                    , \_ ->
                        badge
                            |> Query.has
                                [ Selector.text "Moderators"
                                , Selector.attribute
                                    (Attr.title "Only visible to moderators")
                                ]
                    ]
                    ()
        , test "clicking a rail channel selects it" <|
            \_ ->
                let
                    twoChannel =
                        feed channelModel ":me!u@h JOIN #b"
                in
                query twoChannel
                    |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "#b" ] ]
                    |> Event.simulate Event.click
                    |> Event.expect (ChannelSelect "#b")
        , test "rail stamps pending offline memos on DM rows" <|
            \_ ->
                let
                    one =
                        feedServerNotice channelModel ":irc.example NOTICE me :MEMO from bob :hello"

                    two =
                        feed one ":irc.example NOTICE me :MEMO from bob :again"
                in
                Expect.all
                    [ \_ ->
                        query { one | navSection = Nav.Messages }
                            |> Query.find [ Selector.class "onyx-rail-offline" ]
                            |> Query.has [ Selector.text "1 offline" ]
                    , \_ ->
                        query { two | navSection = Nav.Messages }
                            |> Query.find [ Selector.class "onyx-rail-offline" ]
                            |> Query.has [ Selector.text "2 offline" ]
                    ]
                    ()
        , test "channel rows never carry the offline stamp" <|
            \_ ->
                let
                    memoed =
                        feedServerNotice channelModel ":irc.example NOTICE me :MEMO from bob :hello"

                    opened =
                        Tuple.first (update (ChannelSelect "bob") memoed)
                in
                Expect.all
                    [ \_ ->
                        query channelModel
                            |> Query.hasNot [ Selector.class "onyx-rail-offline" ]
                    , \_ ->
                        query opened
                            |> Query.hasNot [ Selector.class "onyx-rail-offline" ]
                    ]
                    ()
        , test "rail badges background unread with mention styling" <|
            \_ ->
                let
                    unread =
                        channelModel
                            |> (\m -> feed m ":me!u@h JOIN #b")
                            |> (\m -> feed m ":bob!u@h JOIN #b")
                            |> (\m -> feed m ":bob!u@h PRIVMSG #b :me, look")

                    q =
                        query unread
                in
                Expect.all
                    [ \_ ->
                        q
                            |> Query.find [ Selector.class "onyx-rail-unread" ]
                            |> Query.has [ Selector.class "onyx-rail-mention", Selector.text "1" ]
                    , \_ ->
                        query channelModel
                            |> Query.hasNot [ Selector.class "onyx-rail-unread" ]
                    ]
                    ()
        , describe "room care"
            [ test "management view shows ranks, helpers, and owner sections" <|
                \_ ->
                    let
                        q =
                            query stewardModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "Room care" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-ranks") ] q
                                |> Query.has [ Selector.text "Owner: alice · Helpers: bob" ]
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-helper-row") ] q
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "Hand the room to someone" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "Close this room" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "Delete this room" ]
                        ]
                        ()
            , test "take view offers accept or decline" <|
                \_ ->
                    let
                        offered =
                            { stewardModel
                                | ourNick = "drew"
                                , roomTransfers =
                                    Dict.singleton "#harbor"
                                        { channel = "#harbor", from = "alice", to = "drew", accepted = False }
                            }

                        q =
                            query offered
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "Take #harbor?" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.has [ Selector.text "alice wants you to take this room" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-accept") ] q
                                |> Query.has [ Selector.text "Accept" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-decline") ] q
                                |> Query.has [ Selector.text "Not now" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.hasNot [ Selector.text "Delete this room" ]
                        ]
                        ()
            , test "non-owners see no mutating sections" <|
                \_ ->
                    let
                        q =
                            query { stewardModel | ourNick = "drew" }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.hasNot [ Selector.attribute (Attr.attribute "data-testid" "steward-helper-input") ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] q
                                |> Query.hasNot [ Selector.text "Delete this room" ]
                        ]
                        ()
            , test "closed or missing rooms render nothing" <|
                \_ ->
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ] (query blank)
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-panel") ]
                                (query { stewardModel | stewardRoom = Just "#gone" })
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "roster gates the Room care entry on the 3-30 band" <|
                \_ ->
                    let
                        pair =
                            { stewardChannel | name = "#pair", members = Dict.fromList [ ( "alice", { nick = "alice", modes = Set.empty, away = False } ), ( "bob", { nick = "bob", modes = Set.empty, away = False } ) ] }

                        small =
                            { stewardModel | activeChannel = Just "#pair", channels = Dict.singleton "#pair" pair }
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-open") ] (query stewardModel)
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-open") ] (query small)
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            ]
        , describe "ban add form"
            [ test "raw form renders with minutes default" <|
                \_ ->
                    Expect.all
                        [ \_ ->
                            query banOpModel
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-add-form") ]
                                |> Query.has [ Selector.text "Add a timed block" ]
                        , \_ ->
                            query banOpModel
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-add-minutes") ]
                                |> Query.has [ Selector.attribute (Attr.attribute "value" "60") ]
                        ]
                        ()
            , test "extban builder previews the validated mask" <|
                \_ ->
                    let
                        base =
                            banOpModel.banAdd

                        ext =
                            { banOpModel
                                | banAdd =
                                    { base | useExtBan = True, extType = "a", extPattern = "alice" }
                            }

                        invalid =
                            { banOpModel
                                | banAdd =
                                    { base | useExtBan = True, extType = "a", extPattern = "" }
                            }
                    in
                    Expect.all
                        [ \_ ->
                            query ext
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-add-preview") ]
                                |> Query.has [ Selector.text "Will add: $a:alice" ]
                        , \_ ->
                            query invalid
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-add-preview") ]
                                |> Query.has [ Selector.text "Does not validate" ]
                        ]
                        ()
            ]
        , describe "ban desk"
            [ test "populated panel lists masks with review buttons" <|
                \_ ->
                    let
                        q =
                            query banOpModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-list-panel") ] q
                                |> Query.has [ Selector.text "Active blocks" ]
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "ban-list-row") ] q
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.has [ Selector.text "*!*@bad.example", Selector.text "Set by alice" ] q
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Review lift" ] ] q
                                |> Event.simulate Event.click
                                |> Event.expect (UnbanReviewRequested { channel = "#c", mask = "*!*@bad.example" })
                        ]
                        ()
            , test "loading and empty states use the oracle copy" <|
                \_ ->
                    let
                        loading =
                            query
                                { banOpModel
                                    | banList = Dict.empty
                                    , banListMeta = Dict.singleton "#c" (banMeta BanLoading)
                                }

                        refreshing =
                            query { banOpModel | banListMeta = Dict.singleton "#c" (banMeta BanLoading) }

                        empty =
                            query
                                { banOpModel
                                    | banList = Dict.singleton "#c" { order = 0, entries = [] }
                                    , banListMeta = Dict.singleton "#c" (banMeta BanReady)
                                }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "Loading the block list…" ] loading
                        , \_ -> Query.has [ Selector.text "Refreshing the block list…" ] refreshing
                        , \_ -> Query.has [ Selector.text "No active blocks in this room." ] empty
                        ]
                        ()
            , test "non-moderators see no panel" <|
                \_ ->
                    query banVoiceModel
                        |> Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "ban-list-panel") ]
                        |> Query.count (Expect.equal 0)
            , test "offline moderators get a disabled refresh" <|
                \_ ->
                    query { banOpModel | connection = Offline }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "ban-list-refresh") ]
                        |> Query.has [ Selector.disabled True ]
            , test "pending review renders a confirm dialog" <|
                \_ ->
                    let
                        q =
                            query
                                { banOpModel
                                    | pendingUnban = Just { channel = "#c", mask = "*!*@bad.example", account = Nothing, endpoint = Nothing }
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Lift the block on *!*@bad.example in #c?" ] q
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Lift block" ] ] q
                                |> Event.simulate Event.click
                                |> Event.expect UnbanReviewConfirmed
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Keep block" ] ] q
                                |> Event.simulate Event.click
                                |> Event.expect UnbanReviewCancelled
                        ]
                        ()
            ]
        , describe "moderation desk forms"
            [ test "People and Blocks have separate forms for moderators" <|
                \_ ->
                    let
                        prefs =
                            banOpModel.prefs

                        room =
                            banChannelWith (Set.singleton 'o')

                        desked =
                            { banOpModel
                                | ourNick = "me"
                                , prefs = { prefs | experienceMode = Prefs.ExperienceAdvanced }
                                , channels =
                                    Dict.singleton "#c"
                                        { room
                                            | members =
                                                Dict.fromList
                                                    [ ( "me", { nick = "me", modes = Set.singleton 'o', away = False } )
                                                    , ( "alice", { nick = "alice", modes = Set.empty, away = False } )
                                                    , ( "bob", { nick = "bob", modes = Set.empty, away = False } )
                                                    ]
                                        }
                            }

                        q =
                            query { desked | moderationPanel = Just { room = "#c", section = Moderation.People } }

                        blocks =
                            query desked
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-form") ] q
                                |> Query.has [ Selector.text "Room member action" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-select") ] q
                                |> Query.has [ Selector.text "alice", Selector.text "bob" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-action-select") ] q
                                |> Query.has [ Selector.text "Remove", Selector.text "Block" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-ban-form") ] blocks
                                |> Query.has [ Selector.text "Block a mask" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-submit") ] q
                                |> Query.has [ Selector.disabled True ]
                        ]
                        ()
            , test "desk inputs and submits stage review drafts" <|
                \_ ->
                    let
                        prefs =
                            banOpModel.prefs

                        room =
                            banChannelWith (Set.singleton 'o')

                        desked =
                            { banOpModel
                                | ourNick = "me"
                                , prefs = { prefs | experienceMode = Prefs.ExperienceAdvanced }
                                , channels =
                                    Dict.singleton "#c"
                                        { room | members = Dict.fromList [ ( "me", { nick = "me", modes = Set.singleton 'o', away = False } ), ( "alice", { nick = "alice", modes = Set.empty, away = False } ) ] }
                            }

                        q =
                            query { desked | moderationPanel = Just { room = "#c", section = Moderation.People } }

                        blocks =
                            query desked

                        reasoned =
                            query { desked | moderationPanel = Just { room = "#c", section = Moderation.People }, moderationDesk = { member = "alice", action = "op", reason = "", mask = "", invite = "" } }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-select") ] q
                                |> Event.simulate (Event.input "alice")
                                |> Event.expect (ModerationDeskMember "alice")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-reason") ] q
                                |> Event.simulate (Event.input "spam")
                                |> Event.expect (ModerationDeskReason "spam")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-ban-mask") ] blocks
                                |> Event.simulate (Event.input "*!*@bad.example")
                                |> Event.expect (ModerationDeskMask "*!*@bad.example")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-member-submit") ] q
                                |> Query.has [ Selector.disabled True ]
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "desk-member-reason") ] reasoned
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-ban-form") ] blocks
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Review block" ] ]
                                |> Query.has [ Selector.disabled True ]
                        ]
                        ()
            , test "non-moderators see no desk forms" <|
                \_ ->
                    query banVoiceModel
                        |> Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "desk-member-form") ]
                        |> Query.count (Expect.equal 0)
            , test "invite row sends gated invites" <|
                \_ ->
                    let
                        prefs =
                            banOpModel.prefs

                        room =
                            banChannelWith (Set.singleton 'o')

                        desked =
                            { banOpModel
                                | ourNick = "me"
                                , prefs = { prefs | experienceMode = Prefs.ExperienceAdvanced }
                                , channels =
                                    Dict.singleton "#c"
                                        { room | members = Dict.fromList [ ( "me", { nick = "me", modes = Set.singleton 'o', away = False } ), ( "alice", { nick = "alice", modes = Set.empty, away = False } ), ( "bob", { nick = "bob", modes = Set.empty, away = False } ) ] }
                            }

                        q =
                            query { desked | moderationPanel = Just { room = "#c", section = Moderation.People } }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-form") ] q
                                |> Query.has [ Selector.text "Invite someone" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-nick") ] q
                                |> Query.has [ Selector.attribute (Attr.attribute "placeholder" "Nickname") ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-nick") ] q
                                |> Event.simulate (Event.input "carol")
                                |> Event.expect (ModerationDeskInvite "carol")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-submit") ] q
                                |> Query.has [ Selector.disabled True ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-submit") ]
                                (query { desked | moderationPanel = Just { room = "#c", section = Moderation.People }, moderationDesk = { member = "", action = "kick", reason = "", mask = "", invite = "carol" } })
                                |> Event.simulate Event.click
                                |> Event.expect (ModerationDeskSubmitInvite "#c")
                        ]
                        ()
            , test "safeguard toggles reflect the live mode state" <|
                \_ ->
                    let
                        room =
                            banChannelWith (Set.singleton 'o')

                        desked =
                            { banOpModel
                                | ourNick = "me"
                                , channels = Dict.singleton "#c" { room | modes = "+mi" }
                                , moderationPanel = Just { room = "#c", section = Moderation.Access }
                            }

                        q =
                            query desked
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-mode-m") ] q
                                |> Query.has [ Selector.text "Moderated", Selector.text "On", Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-mode-t") ] q
                                |> Query.has [ Selector.text "Protected topic", Selector.text "Off", Selector.attribute (Attr.attribute "aria-pressed" "false") ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-mode-m") ] q
                                |> Event.simulate Event.click
                                |> Event.expect (ModerationDeskToggleMode "#c" "m")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "desk-mode-i") ]
                                (query { desked | connection = Offline })
                                |> Query.has [ Selector.disabled True ]
                        ]
                        ()
            , test "Activity shows only this room’s server log and known modes" <|
                \_ ->
                    let
                        logged =
                            { banOpModel
                                | ourNick = "me"
                                , moderationPanel = Just { room = "#c", section = Moderation.Activity }
                                , moderationLog =
                                    [ { at = 1000, action = "KICK", target = "bob", by = "alice", channel = "#c" }
                                    , { at = 2000, action = "BAN", target = "*!*@bad.example", by = "alice", channel = "#other" }
                                    ]
                            }

                        q =
                            query logged
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Room moderation" ] q
                        , \_ ->
                            Query.has [ Selector.text "Server activity", Selector.text "alice kick bob" ] q
                        , \_ ->
                            Query.hasNot [ Selector.text "alice ban *!*@bad.example" ] q
                        , \_ ->
                            Query.has [ Selector.text "Technical details", Selector.text "MODE #c (no modes set)" ] q
                        , \_ ->
                            query { banOpModel | moderationPanel = Just { room = "#c", section = Moderation.Activity } }
                                |> Query.has [ Selector.text "No recent moderation activity in this room." ]
                        , \_ ->
                            query { banOpModel | connection = Offline }
                                |> Query.has [ Selector.text "Reconnect to send room changes." ]
                        ]
                        ()
            , test "the roster exposes moderation entry only for authorized members" <|
                \_ ->
                    let
                        q =
                            query banVoiceModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.hasNot [ Selector.id "room-moderation-open" ] q
                        , \_ ->
                            query { banOpModel | moderationPanel = Nothing }
                                |> Query.find [ Selector.id "room-moderation-open" ]
                                |> Event.simulate Event.click
                                |> Event.expect (ModerationPanelOpen "#c")
                        , \_ ->
                            Query.hasNot [ Selector.id "room-moderation" ] (query { banOpModel | moderationPanel = Nothing })
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "desk-invite-form") ] q
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            ]
        , describe "identity avatars"
            [ test "member card renders the hashed avatar initials" <|
                \_ ->
                    let
                        carded =
                            Tuple.first
                                (update (UserProfileOpened { nick = "alice", channel = "#c" })
                                    { blank | channels = Dict.singleton "#c" (banChannelWith Set.empty) }
                                )
                    in
                    query carded
                        |> Query.find [ Selector.class "onyx-avatar" ]
                        |> Query.has
                            [ Selector.text "AL"
                            , Selector.attribute (Attr.attribute "aria-hidden" "true")
                            , Selector.class "onyx-avatar--md"
                            ]
            , test "network sheet renders the labelled avatar" <|
                \_ ->
                    query (Tuple.first (update (WhoisRequest "alice") blank))
                        |> Query.find [ Selector.class "onyx-avatar" ]
                        |> Query.has
                            [ Selector.text "AL"
                            , Selector.attribute (Attr.attribute "aria-label" "alice")
                            , Selector.class "onyx-avatar--md"
                            ]
            , test "message rows carry the tinted avatar and sender" <|
                \_ ->
                    let
                        messaged =
                            blank
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :hello world")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                    in
                    Expect.all
                        [ \_ ->
                            query messaged
                                |> Query.find [ Selector.class "onyx-row-avatar" ]
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "style" "--nick-tint: hsl(200 74% 74%)")
                                    , Selector.text "AL"
                                    ]
                        , \_ ->
                            query messaged
                                |> Query.find [ Selector.tag "button", Selector.class "onyx-sender", Selector.containing [ Selector.text "alice" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "style" "--nick-tint: hsl(200 74% 74%); --nick-h: 200") ]
                        ]
                        ()
            , test "consecutive same-author rows group into continuations" <|
                \_ ->
                    let
                        grouped =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :two")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        q =
                            query grouped
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.class "onyx-continuation" ] q
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.findAll [ Selector.class "onyx-row-avatar" ] q
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.find [ Selector.class "onyx-continuation" ] q
                                |> Query.has [ Selector.text "two" ]
                        , \_ ->
                            Query.find [ Selector.class "onyx-continuation" ] q
                                |> Query.hasNot [ Selector.class "onyx-sender" ]
                        ]
                        ()
            , test "grouping breaks on author change, five-minute gaps, and system rows" <|
                \_ ->
                    let
                        base =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":bob!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        authors =
                            base
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed m ":bob!u@h PRIVMSG #c :two")

                        gapped =
                            base
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed { m | nowMs = 1000000 + 5 * 60 * 1000 } ":alice!u@h PRIVMSG #c :two")

                        interrupted =
                            base
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed m ":carol!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :two")
                    in
                    Expect.all
                        [ \_ ->
                            query authors
                                |> Query.findAll [ Selector.class "onyx-continuation" ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query gapped
                                |> Query.findAll [ Selector.class "onyx-continuation" ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query gapped
                                |> Query.findAll [ Selector.class "onyx-row-avatar" ]
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            query interrupted
                                |> Query.findAll [ Selector.class "onyx-continuation" ]
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "system rows render as plain event text" <|
                \_ ->
                    let
                        withJoin =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":carol!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        q =
                            query withJoin
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.class "onyx-system", Selector.containing [ Selector.text "carol joined" ] ] q
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "data-event" "system")
                                    , Selector.attribute (Attr.attribute "role" "article")
                                    ]
                        , \_ ->
                            Query.find [ Selector.class "onyx-system", Selector.containing [ Selector.text "carol joined" ] ] q
                                |> Query.hasNot [ Selector.class "onyx-avatar" ]
                        , \_ ->
                            Query.find [ Selector.class "onyx-system", Selector.containing [ Selector.text "carol joined" ] ] q
                                |> Query.hasNot [ Selector.class "onyx-sender" ]
                        ]
                        ()
            , test "room details renders the facepile stack" <|
                \_ ->
                    let
                        stacked =
                            blank
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":bob!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                                |> (\m -> Tuple.first (update RoomDetailsToggle m))

                        q =
                            query stacked
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.class "onyx-facepile" ] q
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "3 people here") ]
                        , \_ ->
                            Query.findAll [ Selector.class "onyx-facepile-face" ] q
                                |> Query.count (Expect.equal 3)
                        , \_ ->
                            Query.find [ Selector.class "onyx-facepile" ] q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "AL" ]
                                    ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Open profile for alice, here") ]
                        , \_ ->
                            Query.find [ Selector.class "onyx-facepile" ] q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "AL" ]
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect (UserProfileOpened { nick = "alice", channel = "#c" })
                        ]
                        ()
            , test "facepile caps the stack with an overflow chip" <|
                \_ ->
                    let
                        crowded =
                            blank
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":bob!u@h JOIN #c")
                                |> (\m -> feed m ":carol!u@h JOIN #c")
                                |> (\m -> feed m ":dave!u@h JOIN #c")
                                |> (\m -> feed m ":erin!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                                |> (\m -> Tuple.first (update RoomDetailsToggle m))

                        q =
                            query crowded
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.class "onyx-facepile" ] q
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "6 people here") ]
                        , \_ ->
                            Query.findAll [ Selector.class "onyx-facepile-face" ] q
                                |> Query.count (Expect.equal 5)
                        , \_ ->
                            Query.find [ Selector.class "onyx-facepile-overflow" ] q
                                |> Query.has
                                    [ Selector.text "+1"
                                    , Selector.attribute (Attr.attribute "aria-label" "1 more people in this room")
                                    ]
                        ]
                        ()
            , test "day dividers label Today, Yesterday, and older days" <|
                \_ ->
                    let
                        days =
                            { blank | nowMs = 1705233600000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :old")
                                |> (\m -> feed { m | nowMs = 1705320000000 } ":alice!u@h PRIVMSG #c :mid")
                                |> (\m -> feed { m | nowMs = 1705406400000 } ":bob!u@h PRIVMSG #c :new")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        q =
                            query days
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.class "onyx-day-divider" ] q
                                |> Query.count (Expect.equal 3)
                        , \_ ->
                            Query.has
                                [ Selector.text "Sunday, January 14"
                                , Selector.text "Yesterday"
                                , Selector.text "Today"
                                ]
                                q
                        , \_ ->
                            Query.findAll [ Selector.class "onyx-continuation" ] q
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "day dividers group rows within a minute and still split at local midnight" <|
                \_ ->
                    let
                        midnight =
                            1705275000000

                        midnightRows =
                            { blank | nowMs = midnight - 20000, zone = Time.customZone 30 [] }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h PRIVMSG #c :before midnight")
                                |> (\m -> feed { m | nowMs = midnight - 1000 } ":alice!u@h PRIVMSG #c :same minute")
                                |> (\m -> feed { m | nowMs = midnight } ":alice!u@h PRIVMSG #c :at midnight")
                                |> (\m -> feed { m | nowMs = midnight + 60000 } ":alice!u@h PRIVMSG #c :next minute")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        dividers =
                            Query.findAll [ Selector.class "onyx-day-divider" ] (query midnightRows)
                    in
                    Expect.all
                        [ \_ -> Query.count (Expect.equal 2) dividers
                        , \_ -> Query.index 0 dividers |> Query.has [ Selector.text "Yesterday" ]
                        , \_ -> Query.index 1 dividers |> Query.has [ Selector.text "Today" ]
                        ]
                        ()
            , test "replies surface a thread indicator and panel" <|
                \_ ->
                    let
                        threaded =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m "@msgid=aaa :alice!u@h PRIVMSG #c :parent")
                                |> (\m -> feed m "@msgid=bbb;+draft/reply=aaa :bob!u@h PRIVMSG #c :child")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        parentId =
                            threaded.channels
                                |> Dict.get "#c"
                                |> Maybe.map (.messages >> List.filter (\m -> m.body == "parent") >> List.head >> Maybe.map .id)
                                |> Maybe.andThen identity
                                |> Maybe.withDefault -1

                        opened =
                            Tuple.first (update (ThreadOpen { channel = "#c", parentId = parentId }) threaded)

                        replied =
                            Tuple.first (update (ThreadReplyParent { channel = "#c", parentId = parentId }) opened)

                        closed =
                            Tuple.first (update ThreadClose opened)
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.class "onyx-thread-indicator" ] (query threaded)
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            query opened
                                |> Query.find [ Selector.attribute (Attr.attribute "role" "dialog"), Selector.containing [ Selector.text "Thread" ] ]
                                |> Query.has [ Selector.text "parent", Selector.text "child" ]
                        , \_ ->
                            query opened
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Reply" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (ThreadReplyParent { channel = "#c", parentId = parentId })
                        , \_ -> Expect.equal Nothing replied.threadPanel
                        , \_ ->
                            Expect.equal
                                (Just { target = "#c", msgid = "aaa", from = "alice", preview = "parent" })
                                replied.replyingTo
                        , \_ -> Expect.equal Nothing closed.threadPanel
                        , \_ ->
                            query closed
                                |> Query.findAll [ Selector.attribute (Attr.attribute "role" "dialog") ]
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "thread panel reports a missing parent" <|
                \_ ->
                    let
                        opened =
                            Tuple.first (update (ThreadOpen { channel = "#c", parentId = 999 }) channelModel)
                    in
                    query opened
                        |> Query.has [ Selector.text "Parent message is not loaded in this transcript." ]
            , test "topic filter bar lists, activates, and selects conversations" <|
                \_ ->
                    let
                        tagged =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m "@onyx/topic=Roadmap :alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed m "@onyx/topic=roadmap :bob!u@h PRIVMSG #c :two")
                                |> (\m -> feed m ":bob!u@h PRIVMSG #c :loose")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        selected =
                            Tuple.first
                                (update (App.ChannelTopicSelect { channel = "#c", topic = Just "roadmap" }) tagged)

                        cleared =
                            Tuple.first
                                (update (App.ChannelTopicSelect { channel = "#c", topic = Nothing }) selected)
                    in
                    Expect.all
                        [ \_ ->
                            query tagged
                                |> Query.find [ Selector.class "topic-filter-bar" ]
                                |> Query.has [ Selector.text "All", Selector.text "Roadmap" ]
                        , \_ ->
                            query tagged
                                |> Query.find [ Selector.class "topic-filter-bar" ]
                                |> Query.findAll [ Selector.class "topic-chip" ]
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            query tagged
                                |> Query.find [ Selector.class "topic-filter-bar" ]
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "All" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ ->
                            query tagged
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Roadmap" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.ChannelTopicSelect { channel = "#c", topic = Just "Roadmap" })
                        , \_ ->
                            query selected
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Roadmap" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ ->
                            query cleared
                                |> Query.find [ Selector.class "topic-filter-bar" ]
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "All" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ ->
                            query channelModel
                                |> Query.findAll [ Selector.class "topic-filter-bar" ]
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "topic tools create conversations and toggle the forum" <|
                \_ ->
                    let
                        closed =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> feed m "@onyx/topic=Roadmap :alice!u@h PRIVMSG #c :one")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))

                        tagged =
                            Tuple.first (update RoomDetailsToggle closed)

                        drafted =
                            Tuple.first (update (TopicDraftInput "  Sprint  ") tagged)

                        created =
                            Tuple.first (update (TopicCreateSubmit "#c") drafted)

                        badDraft =
                            Tuple.first (update (TopicDraftInput "  ") tagged)

                        refused =
                            Tuple.first (update (TopicCreateSubmit "#c") badDraft)

                        forumed =
                            Tuple.first (update (ForumToggle "#c") tagged)

                        cardOpened =
                            Tuple.first
                                (update (ForumOpenTopic { channel = "#c", topic = "roadmap" }) forumed)
                    in
                    Expect.all
                        [ \_ ->
                            query closed
                                |> Query.findAll [ Selector.class "shell-topic-create" ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query closed
                                |> Query.findAll [ Selector.class "onyx-facepile" ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query tagged
                                |> Query.findAll [ Selector.class "onyx-facepile" ]
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            query tagged
                                |> Query.find [ Selector.tag "form", Selector.containing [ Selector.text "Start topic" ] ]
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Start topic" ] ]
                                |> Query.has [ Selector.disabled True ]
                        , \_ ->
                            query drafted
                                |> Query.find [ Selector.tag "form", Selector.containing [ Selector.text "Start topic" ] ]
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Start topic" ] ]
                                |> Query.has [ Selector.disabled False ]
                        , \_ ->
                            Expect.equal "  Sprint  " drafted.topicDraft
                        , \_ -> Expect.equal (Just "Sprint") (App.activeChannelTopic created "#c")
                        , \_ -> Expect.equal "" created.topicDraft
                        , \_ -> Expect.equal "  " refused.topicDraft
                        , \_ -> Expect.equal Nothing (App.activeChannelTopic refused "#c")
                        , \_ ->
                            query forumed
                                |> Query.find [ Selector.class "shell-topic-forum" ]
                                |> Query.has [ Selector.text "#Roadmap", Selector.text "1 message", Selector.text "one" ]
                        , \_ ->
                            query forumed
                                |> Query.find [ Selector.class "shell-topic-card-main" ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.ForumOpenTopic { channel = "#c", topic = "Roadmap" })
                        , \_ -> Expect.equal (Just "Roadmap") (App.activeChannelTopic cardOpened "#c")
                        , \_ ->
                            query cardOpened
                                |> Query.findAll [ Selector.class "shell-topic-forum" ]
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "topic tools pin, follow, and unread badges" <|
                \_ ->
                    let
                        inactive =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m "@onyx/topic=Roadmap :alice!u@h PRIVMSG #c :one")
                                |> (\m -> feed m "@onyx/topic=Release :bob!u@h PRIVMSG #c :two")

                        watched =
                            Tuple.first (update (ChannelSelect "#c") inactive)
                                |> (\m -> Tuple.first (update RoomDetailsToggle m))

                        lived =
                            feed watched "@onyx/topic=Release :bob!u@h PRIVMSG #c :three"

                        forumed =
                            Tuple.first (update (ForumToggle "#c") lived)

                        pinned =
                            Tuple.first (update (ForumChannelToggle "#c") lived)

                        repinned =
                            Tuple.first (update (ChannelSelect "#c") pinned)

                        followed =
                            Tuple.first (update (FollowTopicToggle { channel = "#c", topic = Nothing }) lived)

                        cardFollowed =
                            Tuple.first (update (FollowTopicToggle { channel = "#c", topic = Just "Roadmap" }) forumed)

                        topicSelected =
                            Tuple.first
                                (update (ChannelTopicSelect { channel = "#c", topic = Just "Roadmap" }) lived)

                        bare =
                            { blank | nowMs = 1000000 }
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                                |> (\m -> Tuple.first (update RoomDetailsToggle m))
                    in
                    Expect.all
                        [ \_ ->
                            query bare
                                |> Query.find [ Selector.class "shell-topic-create" ]
                                |> Query.has [ Selector.text "Start topic" ]
                        , \_ ->
                            query bare
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Follow room" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.FollowTopicToggle { channel = "#c", topic = Nothing })
                        , \_ ->
                            query bare
                                |> Query.findAll [ Selector.class "topic-filter-bar" ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query bare
                                |> Query.findAll [ Selector.tag "button", Selector.containing [ Selector.text "Forum" ] ]
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            query lived
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.attribute (Attr.attribute "aria-label" "Release, 2 unread")
                                    ]
                                |> Query.has [ Selector.text "2" ]
                        , \_ ->
                            query lived
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.attribute (Attr.attribute "aria-label" "Roadmap, 1 unread")
                                    ]
                                |> Query.has [ Selector.text "1" ]
                        , \_ ->
                            query forumed
                                |> Query.findAll [ Selector.class "shell-topic-card-unread" ]
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            query forumed
                                |> Query.find
                                    [ Selector.class "shell-topic-card-main"
                                    , Selector.attribute
                                        (Attr.attribute "aria-label" "Open topic Release, 2 messages, 2 unread on this device")
                                    ]
                                |> Query.has
                                    [ Selector.attribute
                                        (Attr.attribute "aria-label" "Open topic Release, 2 messages, 2 unread on this device")
                                    ]
                        , \_ ->
                            query forumed
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.attribute (Attr.attribute "aria-label" "Follow topic Roadmap")
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.FollowTopicToggle { channel = "#c", topic = Just "Roadmap" })
                        , \_ ->
                            query cardFollowed
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.attribute (Attr.attribute "aria-label" "Unfollow topic Roadmap")
                                    ]
                                |> Query.has [ Selector.text "Following" ]
                        , \_ ->
                            query lived
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Pin forum" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.ForumChannelToggle "#c")
                        , \_ ->
                            query pinned
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Forum pinned" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ -> Expect.equal True (App.forumPinnedFor pinned "#c")
                        , \_ ->
                            query repinned
                                |> Query.find [ Selector.class "shell-topic-forum" ]
                                |> Query.has [ Selector.text "#Release" ]
                        , \_ ->
                            query followed
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Following room" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                        , \_ ->
                            query topicSelected
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Follow Roadmap" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (App.FollowTopicToggle { channel = "#c", topic = Just "Roadmap" })
                        ]
                        ()
            , test "no facepile without channel members" <|
                \_ ->
                    query blank
                        |> Query.findAll [ Selector.class "onyx-facepile" ]
                        |> Query.count (Expect.equal 0)
            , test "roster rows render small hidden avatars" <|
                \_ ->
                    let
                        rostered =
                            blank
                                |> (\m -> feed m ":me!u@h JOIN #c")
                                |> (\m -> feed m ":alice!u@h JOIN #c")
                                |> (\m -> Tuple.first (update (ChannelSelect "#c") m))
                    in
                    Expect.all
                        [ \_ ->
                            query rostered
                                |> Query.find [ Selector.class "onyx-roster" ]
                                |> Query.findAll [ Selector.class "onyx-avatar--sm" ]
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            query rostered
                                |> Query.find [ Selector.class "onyx-roster" ]
                                |> Query.findAll
                                    [ Selector.class "onyx-avatar"
                                    , Selector.attribute (Attr.attribute "aria-hidden" "true")
                                    ]
                                |> Query.count (Expect.equal 2)
                        ]
                        ()
            ]
        , describe "notification inbox"
            [ test "bell badges attention unread only" <|
                \_ ->
                    let
                        q =
                            query { inboxModel | showNotificationCenter = False }

                        allRead =
                            query
                                { inboxModel
                                    | showNotificationCenter = False
                                    , readNotificationIds = Set.fromList [ "notif-0", "notif-1" ]
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "inbox-bell") ] q
                                |> Query.has [ Selector.text "1" ]
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "inbox-panel") ] q
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "inbox-badge") ] allRead
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "open panel lists newest first with filters" <|
                \_ ->
                    let
                        q =
                            query inboxModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "inbox-row") ] q
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "inbox-row") ] q
                                |> Query.first
                                |> Query.has [ Selector.text "Nickname in use: taken", Selector.text "Error" ]
                        , \_ ->
                            Query.has [ Selector.text "All (2)", Selector.text "Needs you (1)", Selector.text "Other (1)" ] q
                        , \_ ->
                            Query.has [ Selector.text "alice in #c", Selector.text "@" ] q
                        ]
                        ()
            , test "row actions dispatch inbox messages" <|
                \_ ->
                    let
                        q =
                            query inboxModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "hey you" ] ] q
                                |> Event.simulate Event.click
                                |> Event.expect (NotificationActivated "notif-0")
                        , -- Deliberate (audit M9): an error row cannot open
                          -- anything, so it is not rendered as a button.
                          \_ ->
                            Query.findAll [ Selector.tag "button", Selector.class "notif-center__open", Selector.containing [ Selector.text "Nickname in use: taken" ] ] q
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            Query.findAll [ Selector.class "notif-center__dismiss" ] q
                                |> Query.first
                                |> Event.simulate Event.click
                                |> Event.expect (NotificationDismissed "notif-1")
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Mark all read" ] ] q
                                |> Event.simulate Event.click
                                |> Event.expect NotificationsMarkedRead
                        ]
                        ()
            , test "empty and filtered-empty copy" <|
                \_ ->
                    let
                        empty =
                            query { blank | showNotificationCenter = True }

                        filtered =
                            query { inboxModel | inboxFilter = InboxOther }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "Nothing yet — mentions and messages land here." ] empty
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "inbox-row") ] filtered
                                |> Query.count (Expect.equal 1)
                        ]
                        ()
            ]
        , describe "scheduled sheet and send-later"
            [ test "sheet stays hidden until opened, then shows the empty copy" <|
                \_ ->
                    let
                        closed =
                            query blank

                        opened =
                            query { blank | showScheduledMessages = True }
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.class "onyx-scheduled" ] closed
                                |> Query.count (Expect.equal 0)
                        , \_ -> Query.has [ Selector.text "No scheduled messages." ] opened
                        , \_ -> Query.has [ Selector.text "Use Send later in the composer to save a message through private local custody." ] opened
                        ]
                        ()
            , test "open sheet lists owned rows with live state and per-row cancel" <|
                \_ ->
                    let
                        owner =
                            Just { serverUrl = "wss://irc.example", identity = "kai" }

                        rows =
                            [ { id = "s1", channel = "#c", text = "later", sendAt = 5000000, owner = owner, claim = Nothing, generation = Nothing, clearEpoch = Nothing }
                            , { id = "s2", channel = "bob", text = "dm later", sendAt = 6000000, owner = owner, claim = Just { token = "claim-1", claimedAt = 9 }, generation = Nothing, clearEpoch = Nothing }
                            ]

                        model =
                            { blank
                                | endpoint = Just "wss://irc.example"
                                , ourNick = "kai"
                                , scheduledMessages = rows
                                , showScheduledMessages = True
                                , nowMs = 1000000
                            }

                        q =
                            query model

                        sheet =
                            Query.find [ Selector.class "onyx-scheduled" ] q
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.class "onyx-scheduled-item" ] sheet
                                |> Query.count (Expect.equal 2)
                        , \_ -> Query.has [ Selector.text "Room · #c", Selector.text "Direct message · bob" ] sheet
                        , \_ -> Query.has [ Selector.text "Saved; waiting for its time", Selector.text "Sending; delivery is uncertain" ] sheet
                        , \_ -> Query.has [ Selector.text "Room ledger", Selector.text "Cancel", Selector.text "Remove row" ] sheet
                        , \_ -> Query.has [ Selector.text "Sending was attempted. Removing this row cannot confirm or undo delivery." ] sheet
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Cancel" ] ] sheet
                                |> Event.simulate Event.click
                                |> Event.expect (CancelScheduledMessage { id = "s1" })
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Remove row" ] ] sheet
                                |> Event.simulate Event.click
                                |> Event.expect (CancelScheduledMessage { id = "s2" })
                        , \_ ->
                            Query.find [ Selector.class "onyx-scheduled-close" ] sheet
                                |> Event.simulate Event.click
                                |> Event.expect (SetShowScheduledMessages False)
                        ]
                        ()
            , test "runtime scheduled rows expose policy review and status-only reconcile controls" <|
                \_ ->
                    let
                        result =
                            case Ids.requestIdFromRuntime "AAAAAAAAAAAAAAAAAAAAAA" of
                                Just requestId ->
                                    case Ids.ownerRefFromRuntime "BBBBBBBBBBBBBBBBBBBBBB" of
                                        Just ownerRef ->
                                            case Ids.accountGenerationFromInt 1 of
                                                Just accountGeneration ->
                                                    case Ids.connectionGenerationFromInt 1 of
                                                        Just connectionGeneration ->
                                                            Just
                                                                { requestId = requestId
                                                                , ownerRef = ownerRef
                                                                , accountGeneration = accountGeneration
                                                                , connectionGeneration = connectionGeneration
                                                                , domain = "scheduled"
                                                                , action = "list"
                                                                , status = RuntimeDomain.Accepted
                                                                , completionScope = "local"
                                                                , reason = Nothing
                                                                , items = []
                                                                , draftTarget = Nothing
                                                                , draftText = Nothing
                                                                , draftRevision = Nothing
                                                                , selectedContinuationRef = Nothing
                                                                , anchorTarget = Nothing
                                                                , anchorAcceptedTimestamp = Nothing
                                                                , anchorViewedCandidate = Nothing
                                                                , scheduledMode = Just "durable"
                                                                , scheduledLegacyHeldCount = 0
                                                                , scheduledLegacyReviewUnavailable = False
                                                                , scheduledViewReady = True
                                                                , scheduledItems =
                                                                    [ { scheduleRef = "schedule-policy"
                                                                      , operationId = Nothing
                                                                      , conversationId = Just "#room"
                                                                      , dueAtMs = Just 1700000000000
                                                                      , messageKind = Just "action"
                                                                      , replyTo = Just "message-7"
                                                                      , audiencePrefix = Just '@'
                                                                      , revision = Just 3
                                                                      , mode = "durable"
                                                                      , state = "policy-review"
                                                                      }
                                                                    , { scheduleRef = "schedule-unknown"
                                                                      , operationId = Just "operation-unknown"
                                                                      , conversationId = Just "#room"
                                                                      , dueAtMs = Just 1700000000000
                                                                      , messageKind = Just "message"
                                                                      , replyTo = Nothing
                                                                      , audiencePrefix = Nothing
                                                                      , revision = Just 4
                                                                      , mode = "durable"
                                                                      , state = "delivery-unknown"
                                                                      }
                                                                    ]
                                                                , sessionRecovery = Nothing
                                                                , passkeyManagement = Nothing
                                                                , sessionInventory = Nothing
                                                                , sessionRevocation = Nothing
                                                                , accountCommunity = Nothing
                                                                , serviceIntegration = Nothing
                                                                , draftRecovery = Nothing
                                                                , mediaQuality = Nothing
                                                                , mediaControl = Nothing
                                                                }

                                                        Nothing ->
                                                            Nothing

                                                Nothing ->
                                                    Nothing

                                        Nothing ->
                                            Nothing

                                Nothing ->
                                    Nothing
                    in
                    case result of
                        Nothing ->
                            Expect.fail "Expected valid private-runtime identifiers for scheduled view fixture"

                        Just runtimeResult ->
                            let
                                sheet =
                                    query { blank | showScheduledMessages = True, runtimeDomainResult = Just runtimeResult }
                            in
                            Expect.all
                                [ \_ -> Query.has [ Selector.text "Review required before dispatch", Selector.text "Delivery outcome unknown" ] sheet
                                , \_ -> Query.has [ Selector.text "Review the saved message before dispatch. Policy changed after it was scheduled." ] sheet
                                , \_ -> Query.has [ Selector.text "Checking status will only reconcile its existing record; it will not send again." ] sheet
                                , \_ ->
                                    Query.find [ Selector.class "onyx-scheduled-edit" ] sheet
                                        |> Event.simulate Event.click
                                        |> Event.expect
                                            (EditRuntimeScheduledMessage
                                                { scheduleRef = "schedule-policy"
                                                , revision = 3
                                                , target = "#room"
                                                , dueAtMs = 1700000000000
                                                , messageKind = "action"
                                                , replyTo = Just "message-7"
                                                , audiencePrefix = Just '@'
                                                }
                                            )
                                , \_ ->
                                    Query.find [ Selector.class "onyx-scheduled-status" ] sheet
                                        |> Event.simulate Event.click
                                        |> Event.expect (CheckRuntimeScheduledMessageStatus { scheduleRef = "schedule-unknown", revision = 4 })
                                , \_ -> Query.hasNot [ Selector.text "Resend", Selector.text "Send again" ] sheet
                                ]
                                ()
            , test "scheduled pump observations repaint rows without clearing an interactive request" <|
                \_ ->
                    case Ids.requestIdFromRuntime "AAAAAAAAAAAAAAAAAAAAAA" of
                        Nothing ->
                            Expect.fail "Expected a valid pending runtime request ID"

                        Just pendingRequest ->
                            let
                                ownerRef =
                                    "BBBBBBBBBBBBBBBBBBBBBB"

                                item =
                                    { scheduleRef = "scheduled_observation_ref_0001"
                                    , operationId = Just "scheduled_observation_operation"
                                    , conversationId = Just "#fresh-room"
                                    , dueAtMs = Just 1900000000000
                                    , messageKind = Just "message"
                                    , replyTo = Nothing
                                    , audiencePrefix = Nothing
                                    , revision = Just 8
                                    , mode = "durable"
                                    , state = "scheduled"
                                    }

                                base =
                                    { blank
                                        | showScheduledMessages = True
                                        , runtimeOwnerStamp =
                                            Just
                                                { ownerRef = ownerRef
                                                , networkId = "network"
                                                , accountId = Nothing
                                                , accountGeneration = 2
                                                , connectionGeneration = 3
                                                }
                                        , runtimeDomainPending = Just pendingRequest
                                        , runtimeDomainPendingAction = Just RuntimeDomain.ScheduledList
                                    }

                                observation =
                                    { ownerRef = ownerRef
                                    , accountGeneration = 2
                                    , connectionGeneration = 3
                                    , domain = "scheduled"
                                    , sequence = 1
                                    , securityStatus = Nothing
                                    , sessionRecovery = Nothing
                                    , passkeyManagement = Nothing
                                    , sessionInventory = Nothing
                                    , sessionRevocation = Nothing
                                    , accountCommunity = Nothing
                                    , serviceIntegration = Nothing
                                    , draftRecovery = Nothing
                                    , mediaQuality = Nothing
                                    , mediaControl = Nothing
                                    , webAuthn = Nothing
                                    , scheduledView =
                                        Just
                                            { mode = "durable"
                                            , legacyHeldCount = 0
                                            , legacyReviewUnavailable = False
                                            , items = [ item ]
                                            }
                                    }
                            in
                            case ( Ids.ownerRefFromRuntime ownerRef, Ids.accountGenerationFromInt 2, Ids.connectionGenerationFromInt 3 ) of
                                ( Just typedOwnerRef, Just accountGeneration, Just connectionGeneration ) ->
                                    let
                                        staleResult =
                                            { requestId = pendingRequest
                                            , ownerRef = typedOwnerRef
                                            , accountGeneration = accountGeneration
                                            , connectionGeneration = connectionGeneration
                                            , domain = "scheduled"
                                            , action = "list"
                                            , status = RuntimeDomain.Accepted
                                            , completionScope = "local"
                                            , reason = Nothing
                                            , items = []
                                            , draftTarget = Nothing
                                            , draftText = Nothing
                                            , draftRevision = Nothing
                                            , selectedContinuationRef = Nothing
                                            , anchorTarget = Nothing
                                            , anchorAcceptedTimestamp = Nothing
                                            , anchorViewedCandidate = Nothing
                                            , scheduledMode = Just "durable"
                                            , scheduledLegacyHeldCount = 0
                                            , scheduledLegacyReviewUnavailable = False
                                            , scheduledViewReady = True
                                            , sessionRecovery = Nothing
                                            , passkeyManagement = Nothing
                                            , sessionInventory = Nothing
                                            , sessionRevocation = Nothing
                                            , accountCommunity = Nothing
                                            , serviceIntegration = Nothing
                                            , draftRecovery = Nothing
                                            , mediaQuality = Nothing
                                            , mediaControl = Nothing
                                            , scheduledItems =
                                                [ { scheduleRef = "stale_observation_ref_0001"
                                                  , operationId = Just "stale_observation_operation"
                                                  , conversationId = Just "#old-room"
                                                  , dueAtMs = Just 1800000000000
                                                  , messageKind = Just "message"
                                                  , replyTo = Nothing
                                                  , audiencePrefix = Nothing
                                                  , revision = Just 7
                                                  , mode = "durable"
                                                  , state = "policy-review"
                                                  }
                                                ]
                                            }

                                        ( updated, effects ) =
                                            update (RuntimeDomainObservationReceived observation) { base | runtimeDomainResult = Just staleResult }
                                    in
                                    Expect.all
                                        [ \_ -> query updated |> Query.has [ Selector.text "#fresh-room" ]
                                        , \_ -> query updated |> Query.hasNot [ Selector.text "#old-room" ]
                                        , \_ -> Expect.equal (Just pendingRequest) updated.runtimeDomainPending
                                        , \_ -> Expect.equal (Just RuntimeDomain.ScheduledList) updated.runtimeDomainPendingAction
                                        , \_ -> Expect.equal (Just staleResult) updated.runtimeDomainResult
                                        , \_ -> Expect.equal [] effects
                                        ]
                                        ()

                                _ ->
                                    Expect.fail "Expected valid scheduled observation owner generations"
            , test "composer send-later is absent without a target and opens the picker" <|
                \_ ->
                    let
                        noTarget =
                            query blank

                        ready =
                            query { blank | activeChannel = Just "#c", composer = "later" }

                        open =
                            query { blank | activeChannel = Just "#c", composer = "later", scheduleOpen = True, scheduleMinLocal = "2025-06-15T07:12" }

                        popover =
                            Query.find [ Selector.class "onyx-schedule-pop" ] open
                    in
                    Expect.all
                        [ \_ ->
                            -- No conversation open: no composer at all, so no Send later.
                            Query.findAll [ Selector.tag "button", Selector.containing [ Selector.text "Send later" ] ] noTarget
                                |> Query.count (Expect.equal 0)
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Send later" ] ] ready
                                |> Event.simulate Event.click
                                |> Event.expect ScheduleOpen
                        , \_ ->
                            Query.has
                                [ Selector.text "In 15 minutes"
                                , Selector.text "In 1 hour"
                                , Selector.text "In 3 hours"
                                , Selector.text "Tomorrow, 9:00"
                                , Selector.text "View 0 scheduled"
                                ]
                                popover
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "In 15 minutes" ] ] popover
                                |> Event.simulate Event.click
                                |> Event.expect (SchedulePresetClicked { id = "in-15m" })
                        , \_ ->
                            Query.find [ Selector.tag "input", Selector.attribute (Attr.type_ "datetime-local") ] popover
                                |> Event.simulate (Event.input "2030-01-01T10:00")
                                |> Event.expect (ScheduleWhenInput "2030-01-01T10:00")
                        , \_ ->
                            Query.find [ Selector.tag "button", Selector.containing [ Selector.text "View 0 scheduled" ] ] popover
                                |> Event.simulate Event.click
                                |> Event.expect ScheduleViewQueue
                        ]
                        ()
            ]
        , describe "toaster"
            [ test "danger row carries alert role and dismiss label" <|
                \_ ->
                    let
                        seeded =
                            addToast
                                { variant = ToastError
                                , title = "Send failed"
                                , description = Just "The wire dropped it."
                                , duration = Nothing
                                , groupKey = Nothing
                                , undo = Nothing
                                }
                                0
                                blank

                        q =
                            query seeded
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.class "onyx-toaster" ] q
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-live" "polite") ]
                        , \_ ->
                            Query.find [ Selector.class "onyx-toast--danger" ] q
                                |> Query.has [ Selector.text "Send failed", Selector.text "The wire dropped it." ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "aria-label" "Dismiss Send failed") ] q
                                |> Query.has [ Selector.text "×" ]
                        ]
                        ()
            , test "undo row offers an Undo control" <|
                \_ ->
                    let
                        seeded =
                            addToast
                                { variant = ToastUndo
                                , title = "Blocked kai"
                                , description = Nothing
                                , duration = Nothing
                                , groupKey = Nothing
                                , undo = Just (UndoUnignoreUser "kai")
                                }
                                0
                                blank
                    in
                    Query.find [ Selector.class "onyx-toast__undo" ] (query seeded)
                        |> Query.has [ Selector.text "Undo" ]
            , test "empty toasts render an empty live region" <|
                \_ ->
                    Query.findAll [ Selector.class "onyx-toast" ] (query blank)
                        |> Query.count (Expect.equal 0)
            ]
        , describe "guest claim"
            [ test "guest action names the account being created" <|
                \_ ->
                    let
                        q =
                            query { blank | ourNick = "kai", endpoint = Just "wss://irc.example" }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "guest-claim") ] q
                                |> Query.has [ Selector.text "kai" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "guest-claim-open") ] q
                                |> Query.has [ Selector.text "Create account for ", Selector.text "kai" ]
                        ]
                        ()
            , test "authed account hides the chip" <|
                \_ ->
                    Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "guest-claim") ]
                        (query { blank | ourNick = "kai", accountName = Just "kai" })
                        |> Query.count (Expect.equal 0)
            , test "open sheet shows the register form" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | ourNick = "kai"
                                    , endpoint = Just "wss://irc.example"
                                    , guestClaimOpen = True
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "guest-claim-sheet") ] q
                                |> Query.has [ Selector.text "You stay connected while it is set up." ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "guest-claim-form") ] q
                                |> Query.has [ Selector.text "Create account" ]
                        ]
                        ()
            , test "verifying sheet shows the code form" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | ourNick = "kai"
                                    , endpoint = Just "wss://irc.example"
                                    , guestClaimOpen = True
                                    , guestClaimPhase = ClaimVerifying
                                }
                    in
                    Query.find [ Selector.attribute (Attr.attribute "data-testid" "guest-claim-verify-form") ] q
                        |> Query.has [ Selector.text "Verify" ]
            ]
        , describe "room browser"
            [ test "browse sheet lists directory rows with actions" <|
                \_ ->
                    let
                        seeded =
                            { blank
                                | ourNick = "kai"
                                , endpoint = Just "wss://irc.example"
                                , browserOpen = True
                                , channelList =
                                    [ { name = "#hall", count = 9, topic = "general chat" }
                                    , { name = "#tiny", count = 1, topic = "" }
                                    ]
                            }

                        q =
                            query seeded
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "aria-label" "Browse rooms") ] q
                                |> Query.has [ Selector.text "Browse rooms" ]
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-room-card" "") ] q
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            Query.find [ Selector.class "chb-name" ] q
                                |> Query.has [ Selector.text "#hall" ]
                        , \_ ->
                            Query.find [ Selector.class "chb-ledger" ] q
                                |> Query.has [ Selector.attribute (Attr.attribute "href" "/stats/?room=%23hall") ]
                        , \_ ->
                            Query.find [ Selector.class "chb-join" ] q
                                |> Query.has [ Selector.text "Join" ]
                        ]
                        ()
            , test "a partial directory is announced after the refresh finishes" <|
                \_ ->
                    let
                        seeded =
                            { blank | browserOpen = True, channelListTruncated = True }

                        status state =
                            query state |> Query.find [ Selector.class "chb-status" ]
                    in
                    Expect.all
                        [ \_ -> status seeded |> Query.has [ Selector.text "The server returned part of the directory." ]
                        , \_ -> status { seeded | channelListLoading = True } |> Query.hasNot [ Selector.text "The server returned part of the directory." ]
                        ]
                        ()
            , test "browse search finds soft rooms; sort toggle flips" <|
                \_ ->
                    let
                        base =
                            { blank
                                | ourNick = "kai"
                                , endpoint = Just "wss://irc.example"
                                , browserOpen = True
                                , channelList =
                                    [ { name = "#hall", count = 9, topic = "general chat" }
                                    , { name = "#tiny", count = 1, topic = "" }
                                    ]
                            }

                        searched =
                            query { base | browserQuery = "tiny" }

                        sorted =
                            query { base | browserSort = SortName }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.class "chb-name" ] searched
                                |> Query.has [ Selector.text "#tiny" ]
                        , \_ ->
                            Query.find [ Selector.class "chb-count--started" ] searched
                                |> Query.has [ Selector.text "Just started" ]
                        , \_ ->
                            Query.findAll [ Selector.class "chb-sort-btn", Selector.attribute (Attr.attribute "aria-pressed" "true") ] sorted
                                |> Query.count (Expect.equal 1)
                        ]
                        ()
            ]
        , describe "room formation sheet"
            [ test "create mode renders the formation loop" <|
                \_ ->
                    let
                        q =
                            query { blank | browserOpen = True, browserMode = CreateMode, createName = "friends" }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "create-room-formation") ] q
                                |> Query.has [ Selector.text "Start a room" ]
                        , \_ ->
                            Query.findAll [ Selector.class "chb-skin" ] q
                                |> Query.count (Expect.equal 3)
                        , \_ ->
                            Query.find [ Selector.class "chb-invite-progress" ] q
                                |> Query.has [ Selector.text "0 of 3 people added." ]
                        , \_ ->
                            Query.find [ Selector.class "chb-submit" ] q
                                |> Query.has [ Selector.text "Create and enter room" ]
                        ]
                        ()
            , test "browse mode hides the formation loop" <|
                \_ ->
                    let
                        q =
                            query { blank | browserOpen = True, browserMode = BrowseMode }
                    in
                    Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "create-room-formation") ] q
                        |> Query.count (Expect.equal 0)
            ]
        , describe "calls hub"
            [ test "idle hub shows discovery copy with no join controls" <|
                \_ ->
                    let
                        q =
                            query { blank | callsOpen = True }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "Start a call" ] q
                        , \_ -> Query.has [ Selector.text "Choose a room" ] q
                        , \_ -> Query.find [ Selector.class "onyx-calls" ] q |> Query.findAll [ Selector.tag "button" ] |> Query.count (Expect.equal 1)
                        ]
                        ()
            , test "incoming ringing never claims established" <|
                \_ ->
                    let
                        calls =
                            { lifecycle = Media.RingingIn
                            , channel = Just "#room"
                            , withPeer = ""
                            , startedAt = Nothing
                            , outcome = Nothing
                            }

                        q =
                            query { blank | callsOpen = True, calls = calls }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "Incoming call" ] q
                        , \_ ->
                            Query.findAll [ Selector.text "In call" ] q
                                |> Query.count (Expect.equal 0)
                        , \_ -> Query.find [ Selector.class "onyx-calls" ] q |> Query.findAll [ Selector.tag "button" ] |> Query.count (Expect.equal 1)
                        ]
                        ()
            , test "established call offers return without starting anything" <|
                \_ ->
                    let
                        calls =
                            { lifecycle = Media.InCall
                            , channel = Just "#room"
                            , withPeer = ""
                            , startedAt = Just 1700000000000
                            , outcome = Just Media.CallEnded
                            }

                        q =
                            query { blank | callsOpen = True, calls = calls }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "In call" ] q
                        , \_ ->
                            query { blank | callsOpen = True, calls = calls }
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Back to chat" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect (CallsReturnToCall "#room")
                        , \_ ->
                            -- A live call wins over history: no outcome shown.
                            Query.findAll [ Selector.text "That call ended." ] q
                                |> Query.count (Expect.equal 0)
                        ]
                        ()
            , test "idle outcome is acknowledged, not vanished" <|
                \_ ->
                    let
                        calls =
                            { lifecycle = Media.Idle
                            , channel = Nothing
                            , withPeer = ""
                            , startedAt = Nothing
                            , outcome = Just Media.CallDropped
                            }
                    in
                    query { blank | callsOpen = True, calls = calls }
                        |> Query.has [ Selector.text "The connection dropped." ]
            , test "idle hub with an open room offers voice and video join" <|
                \_ ->
                    let
                        q =
                            query { blank | callsOpen = True, activeChannel = Just "#room" }
                    in
                    Expect.all
                        [ \_ ->
                            q
                                |> Query.find [ Selector.class "onyx-calls-join-voice" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "data-onyx-media-conversation" "#room") ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "onyx-calls-join-video" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "data-onyx-media-conversation" "#room") ]
                        ]
                        ()
            , test "live call offers mute and leave" <|
                \_ ->
                    let
                        calls =
                            { lifecycle = Media.InCall
                            , channel = Just "#room"
                            , withPeer = ""
                            , startedAt = Just 1700000000000
                            , outcome = Nothing
                            }

                        q =
                            query { blank | callsOpen = True, calls = calls }
                    in
                    Expect.all
                        [ \_ ->
                            q
                                |> Query.find [ Selector.class "onyx-calls-mute" ]
                                |> Event.simulate Event.click
                                |> Event.expect CallToggleMute
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "button", Selector.containing [ Selector.text "Leave call" ] ]
                                |> Event.simulate Event.click
                                |> Event.expect CallLeave
                        ]
                        ()
            , test "Calls navigation toggles the hub" <|
                \_ ->
                queryRaw blank
                    |> Query.findAll [ Selector.tag "button", Selector.attribute (Attr.attribute "data-testid" "nav-calls") ]
                    |> Query.first
                    |> Event.simulate Event.click
                    |> Event.expect (NavSelect Nav.Calls)
            ]
        , describe "landing"
            [ test "technical reference renders the protocol sheet and wire sample" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Reference }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "IRCv3 / IRCX client for Onyx Server" ] q
                        , \_ -> Query.has [ Selector.text "179 command spellings" ] q
                        , \_ -> Query.has [ Selector.text "47 capabilities" ] q
                        , \_ -> Query.has [ Selector.text "Wire sample" ] q
                        , \_ -> Query.has [ Selector.text "Explore Onyx" ] q
                        , \_ ->
                            Query.find [ Selector.class "site-sheet-head" ] q
                                |> Query.find [ Selector.tag "a", Selector.containing [ Selector.text "Open Onyx" ] ]
                                |> Query.has [ Selector.attribute (Attr.href "/app/") ]
                        ]
                        ()
            , test "landing has no infomercial hero" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Landing }
                    in
                    Expect.all
                        [ \_ -> Query.hasNot [ Selector.class "site-hero" ] q
                        , \_ -> Query.hasNot [ Selector.text "for your people" ] q
                        , \_ -> Query.hasNot [ Selector.attribute (Attr.attribute "role" "tablist") ] q
                        ]
                        ()
            , test "landing carries the public title" <|
                \_ ->
                    View.view { blank | route = Route.Landing }
                        |> .title
                        |> Expect.equal "Onyx — rooms for your community"
            ]
        , describe "public frame"
            [ test "unknown routes render the 404 terminus in the frame" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.NotFound, navPath = "/nope" }
                    in
                    Expect.all
                        [ \_ -> Query.has [ Selector.text "Route terminus" ] q
                        , \_ -> Query.has [ Selector.text "This route is not part of the public Onyx surface." ] q
                        , \_ -> Query.has [ Selector.text "Back to home" ] q
                        , \_ -> Query.has [ Selector.text "Skip to content" ] q
                        , \_ -> Query.has [ Selector.text "Open Onyx" ] q
                        , \_ -> Query.has [ Selector.text "Explore Onyx" ] q
                        ]
                        ()
            , test "app misses offer the app" <|
                \_ ->
                    query { blank | route = Route.NotFound, navPath = "/app/room" }
                        |> Query.find [ Selector.class "not-found-page__action" ]
                        |> Query.has [ Selector.text "Open Onyx", Selector.attribute (Attr.href "/app/") ]
            , test "terminus carries the route title" <|
                \_ ->
                    View.view { blank | route = Route.NotFound }
                        |> .title
                        |> Expect.equal "Route terminus — Onyx"
            , test "menu toggle dispatches and opens the nav" <|
                \_ ->
                    let
                        opened =
                            Tuple.first (update ToggleNavMenu { blank | route = Route.NotFound })
                    in
                    Expect.all
                        [ \_ ->
                            query { blank | route = Route.NotFound }
                                |> Query.find [ Selector.class "site-menu-toggle" ]
                                |> Event.simulate Event.click
                                |> Event.expect ToggleNavMenu
                        , \_ -> Expect.equal True opened.navMenuOpen
                        , \_ ->
                            query opened
                                |> Query.find [ Selector.id "public-primary-navigation" ]
                                |> Query.has [ Selector.class "is-open" ]
                        ]
                        ()
            , test "escape and navigation close the menu and record the path" <|
                \_ ->
                    let
                        opened =
                            Tuple.first (update ToggleNavMenu blank)

                        escaped =
                            Tuple.first (update NavMenuEscape opened)
                    in
                    Expect.all
                        [ \_ -> Expect.equal False escaped.navMenuOpen
                        , \_ ->
                            case Url.fromString "http://example.com/app/room" of
                                Just url ->
                                    let
                                        ( navigated, _ ) =
                                            update (UrlChanged url) opened
                                    in
                                    Expect.all
                                        [ \_ -> Expect.equal False navigated.navMenuOpen
                                        , \_ -> Expect.equal "/app/room" navigated.navPath
                                        ]
                                        ()

                                Nothing ->
                                    Expect.fail "bad test url"
                        ]
                        ()
            , test "normalisePath matches the manifest slashless keys" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal "/" (normalisePath "/")
                        , \_ -> Expect.equal "/about" (normalisePath "/about/")
                        , \_ -> Expect.equal "/about" (normalisePath "/about")
                        , \_ -> Expect.equal "/a" (normalisePath "/a?x=1#f")
                        , \_ -> Expect.equal "/" (normalisePath "")
                        ]
                        ()
            , test "priorityFromFragment mirrors roadmapPriorityFromHash" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal Nothing (priorityFromFragment Nothing)
                        , \_ -> Expect.equal (Just "now") (priorityFromFragment (Just "roadmap-now"))
                        , \_ -> Expect.equal (Just "next") (priorityFromFragment (Just "#roadmap-next"))
                        , \_ -> Expect.equal (Just "later") (priorityFromFragment (Just "roadmap-later"))
                        , \_ -> Expect.equal Nothing (priorityFromFragment (Just "roadmap-soon"))
                        , \_ -> Expect.equal Nothing (priorityFromFragment (Just ""))
                        , \_ -> Expect.equal Nothing (priorityFromFragment (Just "now"))
                        ]
                        ()
            , test "SelectRoadmapPriority keeps only known states" <|
                \_ ->
                    let
                        selected =
                            Tuple.first (update (SelectRoadmapPriority { state = "next" }) blank)

                        forged =
                            Tuple.first (update (SelectRoadmapPriority { state = "soon" }) selected)
                    in
                    Expect.all
                        [ \_ -> Expect.equal (Just "next") selected.roadmapPriority
                        , \_ -> Expect.equal (Just "next") forged.roadmapPriority
                        , \_ -> Expect.equal [] (Tuple.second (update (SelectRoadmapPriority { state = "next" }) blank))
                        ]
                        ()
            , test "navigation syncs the roadmap priority from the fragment" <|
                \_ ->
                    case ( Url.fromString "http://example.com/roadmap/#roadmap-later", Url.fromString "http://example.com/roadmap/" ) of
                        ( Just fragUrl, Just plainUrl ) ->
                            let
                                withFrag =
                                    Tuple.first (update (UrlChanged fragUrl) blank)

                                cleared =
                                    Tuple.first (update (UrlChanged plainUrl) withFrag)
                            in
                            Expect.all
                                [ \_ -> Expect.equal (Just "later") withFrag.roadmapPriority
                                , \_ -> Expect.equal Route.Roadmap withFrag.route
                                , \_ -> Expect.equal Nothing cleared.roadmapPriority
                                ]
                                ()

                        _ ->
                            Expect.fail "bad test url"
            , test "public info pages resolve the allowlist and render" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just View.PublicInfo.Accessibility) (View.PublicInfo.pageForPath "/accessibility/")
                        , \_ -> Expect.equal (Just View.PublicInfo.Glossary) (View.PublicInfo.pageForPath "/glossary")
                        , \_ -> Expect.equal (Just View.PublicInfo.Integrations) (View.PublicInfo.pageForPath "/integrations/")
                        , \_ -> Expect.equal (Just View.PublicInfo.Agents) (View.PublicInfo.pageForPath "/agents")
                        , \_ -> Expect.equal Nothing (View.PublicInfo.pageForPath "/about/")
                        , \_ -> Expect.equal Nothing (View.PublicInfo.pageForPath "/ACCESSIBILITY/")
                        , \_ -> Expect.equal "Onyx — Accessibility" (View.PublicInfo.pageTitle View.PublicInfo.Accessibility)
                        , \_ -> Expect.equal "Onyx — Glossary" (View.PublicInfo.pageTitle View.PublicInfo.Glossary)
                        , \_ -> Expect.equal "Onyx — Integrations" (View.PublicInfo.pageTitle View.PublicInfo.Integrations)
                        , \_ -> Expect.equal "Onyx — Agent safety" (View.PublicInfo.pageTitle View.PublicInfo.Agents)
                        , \_ ->
                            View.view { blank | route = Route.Glossary }
                                |> .title
                                |> Expect.equal "Onyx — Glossary"
                        , \_ ->
                            query { blank | route = Route.Agents }
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Agent safety" ]
                        , \_ ->
                            query { blank | route = Route.Accessibility }
                                |> Query.has [ Selector.text "Report a gap in #accessibility." ]
                        , \_ ->
                            query { blank | route = Route.Integrations }
                                |> Query.has [ Selector.text "It never executes a message as a command." ]
                        ]
                        ()
            , test "about route renders the story and the statement" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.About }
                    in
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.About }
                                |> .title
                                |> Expect.equal "About Onyx — rooms for your people"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Rooms for people you already like." ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "site-article-shot" ]
                                |> Query.has [ Selector.tag "img", Selector.attribute (Attr.src "/marketing/room-desktop-1x.jpg") ]
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.class "site-who-row" ]
                                |> Query.count (Expect.equal 3)
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Read the full accessibility statement" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "a11y-statement-title" ]
                                |> Query.has [ Selector.text "Accessibility statement" ]
                        , \_ ->
                            Expect.equal 5 (List.length accessibilityTopics)
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.class "a11y-topic" ]
                                |> Query.count (Expect.equal 5)
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "a11y-client-surfaces-title" ]
                                |> Query.has [ Selector.text "Current client audit" ]
                        ]
                        ()
            , test "invite query seeds the card and the suggested name" <|
                \_ ->
                    case Url.fromString "http://example.com/invite/?join=%23general&as=yuki" of
                        Just url ->
                            let
                                ( navigated, _ ) =
                                    update (UrlChanged url) blank
                            in
                            Expect.all
                                [ \_ -> Expect.equal Route.Invite navigated.route
                                , \_ -> Expect.equal "yuki" navigated.inviteName
                                , \_ -> Expect.equal (Just "#general") (inviteCard navigated).channel
                                , \_ -> Expect.equal (Just "yuki") (inviteCard navigated).guestName
                                , \_ -> Expect.equal CopyIdle navigated.inviteCopy
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "invite navigation keeps typed text without a suggestion" <|
                \_ ->
                    case Url.fromString "http://example.com/invite/?join=%23general" of
                        Just url ->
                            let
                                typed =
                                    Tuple.first (update (InviteNameInput " typed ") blank)

                                ( navigated, _ ) =
                                    update (UrlChanged url) typed
                            in
                            Expect.all
                                [ \_ -> Expect.equal " typed " navigated.inviteName
                                , \_ -> Expect.equal Nothing (inviteCard navigated).guestName
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "invalid invite submit focuses the name and editing clears its error" <|
                \_ ->
                    let
                        bad =
                            Tuple.first (update (InviteNameInput "bad nick") blank)

                        ( submitBad, outBad ) =
                            update InviteJoinSubmit bad

                        good =
                            Tuple.first (update (InviteNameInput "yuki") submitBad)

                        ( _, outGood ) =
                            update InviteJoinSubmit { good | origin = "https://onyx.example" }
                    in
                    Expect.all
                        [ \_ -> Expect.equal Nothing bad.inviteNameError
                        , \_ -> Expect.equal [ FocusElement "invite-display-name" ] outBad
                        , \_ -> Expect.equal True (submitBad.inviteNameError /= Nothing)
                        , \_ -> Expect.equal Nothing good.inviteNameError
                        , \_ ->
                            case outGood of
                                [ LoadUrl href ] ->
                                    Expect.equal True (String.startsWith "/app/?" href)

                                _ ->
                                    Expect.fail "expected a join navigation"
                        ]
                        ()
            , test "invite join link drops inviter and faces, sign-in appends" <|
                \_ ->
                    case Url.fromString "http://example.com/invite/?join=%23lounge&by=river&with=aria" of
                        Just url ->
                            let
                                navigated =
                                    Tuple.first (update (UrlChanged url) blank)

                                join =
                                    inviteJoinHref navigated
                            in
                            Expect.all
                                [ \_ -> Expect.equal False (String.contains "by=" join)
                                , \_ -> Expect.equal False (String.contains "with=" join)
                                , \_ -> Expect.equal True (String.contains "join=%23lounge" join)
                                , \_ -> Expect.equal (join ++ "&signin=1") (inviteSignInHref { navigated | inviteName = "" })
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "invite copy is single-flight with stale-result guard" <|
                \_ ->
                    case Url.fromString "http://example.com/invite/?join=%23general" of
                        Just url ->
                            let
                                navigated =
                                    Tuple.first (update (UrlChanged url) { blank | origin = "https://onyx.example" })

                                ( busy, outBusy ) =
                                    update InviteCopyRequest navigated

                                ( busyAgain, outBusyAgain ) =
                                    update InviteCopyRequest busy

                                ( copied, _ ) =
                                    update (ClipboardResult { tag = "invite", ok = True }) busy

                                ( failed, _ ) =
                                    update (ClipboardResult { tag = "invite", ok = False }) busy

                                ( stale, outStale ) =
                                    update (ClipboardResult { tag = "invite", ok = True }) navigated
                            in
                            Expect.all
                                [ \_ -> Expect.equal CopyBusy busy.inviteCopy
                                , \_ ->
                                    case outBusy of
                                        [ ClipboardCopy req ] ->
                                            Expect.equal "https://onyx.example/invite/?join=%23general" req.text

                                        _ ->
                                            Expect.fail "expected a clipboard copy"
                                , \_ -> Expect.equal [] outBusyAgain
                                , \_ -> Expect.equal CopyCopied copied.inviteCopy
                                , \_ -> Expect.equal CopyFailed failed.inviteCopy
                                , \_ ->
                                    query failed
                                        |> Query.find [ Selector.attribute (Attr.attribute "role" "alert"), Selector.class "invite-copy-status" ]
                                        |> Query.has [ Selector.text "Couldn’t copy the invite link." ]
                                , \_ -> Expect.equal CopyIdle stale.inviteCopy
                                , \_ -> Expect.equal [] outStale
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "invite route renders the door with live title" <|
                \_ ->
                    case Url.fromString "http://example.com/invite/?join=%23general&topic=release" of
                        Just url ->
                            let
                                model =
                                    Tuple.first (update (UrlChanged url) blank)

                                q =
                                    query { model | route = Route.Invite }
                            in
                            Expect.all
                                [ \_ ->
                                    View.view { model | route = Route.Invite }
                                        |> .title
                                        |> Expect.equal "Join #general on Onyx"
                                , \_ ->
                                    View.view { blank | route = Route.Invite }
                                        |> .title
                                        |> Expect.equal "Join Onyx"
                                , \_ ->
                                    q
                                        |> Query.find [ Selector.tag "h1" ]
                                        |> Query.has [ Selector.text "#general" ]
                                , \_ ->
                                    q
                                        |> Query.has [ Selector.text "Choose a display name to join the room." ]
                                , \_ ->
                                    q
                                        |> Query.has [ Selector.text "release" ]
                                , \_ ->
                                    q
                                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "invite-join") ]
                                        |> Query.has [ Selector.tag "button", Selector.attribute (Attr.type_ "submit"), Selector.text "Join" ]
                                , \_ ->
                                    query { blank | route = Route.Invite }
                                        |> Query.has [ Selector.text "This invite has no room." ]
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "trust pages resolve the allowlist and render" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just View.Trust.Privacy) (trustPageForPath "/privacy/")
                        , \_ -> Expect.equal (Just View.Trust.Privacy) (trustPageForPath "/privacy")
                        , \_ -> Expect.equal (Just View.Trust.Guidelines) (trustPageForPath "/guidelines/")
                        , \_ -> Expect.equal (Just View.Trust.Guidelines) (trustPageForPath "/guidelines")
                        , \_ -> Expect.equal (Just View.Trust.Contact) (trustPageForPath "/contact/")
                        , \_ -> Expect.equal (Just View.Trust.Contact) (trustPageForPath "/contact")
                        , \_ -> Expect.equal Nothing (trustPageForPath "/terms/")
                        , \_ -> Expect.equal Nothing (trustPageForPath "/PRIVACY/")
                        , \_ -> Expect.equal 12 (List.length houseRules)
                        , \_ ->
                            View.view { blank | route = Route.Privacy }
                                |> .title
                                |> Expect.equal "Onyx privacy — what stays here"
                        , \_ ->
                            View.view { blank | route = Route.Guidelines }
                                |> .title
                                |> Expect.equal "Onyx house rules"
                        , \_ ->
                            View.view { blank | route = Route.Contact }
                                |> .title
                                |> Expect.equal "Onyx contact"
                        , \_ ->
                            query { blank | route = Route.Guidelines }
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "House rules" ]
                        , \_ ->
                            query { blank | route = Route.Guidelines }
                                |> Query.find [ Selector.class "site-ruled" ]
                                |> Query.findAll [ Selector.tag "li" ]
                                |> Query.count (Expect.equal 12)
                        , \_ ->
                            query { blank | route = Route.Guidelines }
                                |> Query.has [ Selector.text "Onyx is not 911." ]
                        , \_ ->
                            query { blank | route = Route.Privacy }
                                |> Query.has [ Selector.text "Rooms can be end-to-end encrypted between enrolled devices" ]
                        , \_ ->
                            query { blank | route = Route.Privacy }
                                |> Query.has [ Selector.text "about 400 recent messages" ]
                        , \_ ->
                            query { blank | route = Route.Contact }
                                |> Query.has [ Selector.text "There is no contact email checked into this repository, so this page does not publish one." ]
                        ]
                        ()
            , test "onyxos stage fold wraps and ignores unknown keys" <|
                \_ ->
                    let
                        select stage =
                            (Tuple.first (update (SelectOnyxosStage { stage = stage }) blank)).onyxosStage

                        step from key =
                            stepOnyxosStage from key
                    in
                    Expect.all
                        [ \_ -> Expect.equal "oracle" blank.onyxosStage
                        , \_ -> Expect.equal "gate" (select "gate")
                        , \_ -> Expect.equal "oracle" (select "bogus")
                        , \_ -> Expect.equal 4 (List.length onyxosStages)
                        , \_ -> Expect.equal "Let the operating system answer back." (stageById "boot").title
                        , \_ -> Expect.equal "implementation" (step "oracle" "ArrowRight")
                        , \_ -> Expect.equal "boot" (step "oracle" "ArrowLeft")
                        , \_ -> Expect.equal "oracle" (step "boot" "ArrowRight")
                        , \_ -> Expect.equal "gate" (step "boot" "ArrowUp")
                        , \_ -> Expect.equal "oracle" (step "gate" "Home")
                        , \_ -> Expect.equal "boot" (step "gate" "End")
                        , \_ -> Expect.equal "gate" (step "gate" "Enter")
                        , \_ -> Expect.equal "gate" (Tuple.first (update (OnyxosStageKey { key = "ArrowRight" }) { blank | onyxosStage = "implementation" })).onyxosStage
                        ]
                        ()
            , test "onyxos route renders the console with the active stage" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Onyxos, onyxosStage = "gate" }
                    in
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.Onyxos }
                                |> .title
                                |> Expect.equal "OnyxOS + Onyx — communication at home in the system"
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "onyxos-method-panel" ]
                                |> Query.has [ Selector.text "A green report is not a shipped binary." ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "onyxos-method-tab-gate" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-selected" "true") ]
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.tag "button", Selector.attribute (Attr.attribute "role" "tab") ]
                                |> Query.count (Expect.equal 4)
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "NTSTATUS" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "pnpm site:check" ]
                        ]
                        ()
            , test "guides plan fold toggles, persists, and shares" <|
                \_ ->
                    let
                        ( toggled, outToggle ) =
                            update (GuidesToggleStep { id = "join" }) blank

                        ( untoggled, _ ) =
                            update (GuidesToggleStep { id = "join" }) toggled

                        ( forged, outForged ) =
                            update (GuidesToggleStep { id = "bogus" }) blank

                        ( reset, outReset ) =
                            update GuidesResetPlan toggled

                        ( copying, outCopy ) =
                            update GuidesCopyPlan toggled

                        ( copied, _ ) =
                            update (ClipboardResult { tag = "guides-plan", ok = True }) copying

                        loaded =
                            Tuple.first
                                (update (GuidesProgressLoaded (Encode.list Encode.string [ "calls", "unknown", "join" ]))
                                    blank
                                )

                        loadedBad =
                            Tuple.first
                                (update (GuidesProgressLoaded (Encode.int 7))
                                    { blank | guidesCompleted = [ "join" ] }
                                )
                    in
                    Expect.all
                        [ \_ -> Expect.equal [ "join" ] toggled.guidesCompleted
                        , \_ -> Expect.equal ShareIdle toggled.guidesShare
                        , \_ ->
                            case outToggle of
                                [ GuidesProgressStore req ] ->
                                    Expect.equal [ "join" ] req.ids

                                _ ->
                                    Expect.fail "expected a progress store"
                        , \_ -> Expect.equal [] untoggled.guidesCompleted
                        , \_ -> Expect.equal [] forged.guidesCompleted
                        , \_ -> Expect.equal [] outForged
                        , \_ -> Expect.equal [] reset.guidesCompleted
                        , \_ ->
                            case outReset of
                                [ GuidesProgressStore req ] ->
                                    Expect.equal [] req.ids

                                _ ->
                                    Expect.fail "expected a progress reset store"
                        , \_ -> Expect.equal ShareCopying copying.guidesShare
                        , \_ ->
                            case outCopy of
                                [ ClipboardCopy req ] ->
                                    Expect.equal True (String.contains "1. Join a room — Done" req.text)

                                _ ->
                                    Expect.fail "expected a plan copy"
                        , \_ -> Expect.equal ShareCopied copied.guidesShare
                        , \_ -> Expect.equal [ "join", "calls" ] loaded.guidesCompleted
                        , \_ -> Expect.equal [ "join" ] loadedBad.guidesCompleted
                        ]
                        ()
            , test "guides routes render the plan with live progress" <|
                \_ ->
                    let
                        model =
                            { blank | route = Route.Guides, guidesCompleted = [ "join" ] }

                        q =
                            query model
                    in
                    Expect.all
                        [ \_ ->
                            View.view model
                                |> .title
                                |> Expect.equal "Onyx guides — join a room in the official app"
                        , \_ ->
                            View.view { blank | route = Route.Community }
                                |> .title
                                |> Expect.equal "Explore Onyx rooms"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Getting started" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "1 of 5" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Next: Invite a friend." ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "join" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "class" "guides-card guides-step guides-card--complete") ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Copy or download this small text plan." ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "a", Selector.containing [ Selector.text "Download text" ] ]
                                |> Query.has [ Selector.attribute (Attr.attribute "download" "onyx-first-room-plan.txt") ]
                        , \_ ->
                            query { blank | route = Route.Guides }
                                |> Query.has [ Selector.text "Go to: Join a room" ]
                        ]
                        ()
            , test "status navigation fetches the feed with path fallback" <|
                \_ ->
                    let
                        healthyBody =
                            Encode.encode 0
                                (Encode.object
                                    [ ( "generated_at", Encode.float 1784203200 )
                                    , ( "network", Encode.string "Onyx" )
                                    , ( "node", Encode.string "eshmaki.me" )
                                    , ( "uptime_seconds", Encode.int 60 )
                                    , ( "users_online", Encode.int 2 )
                                    , ( "mesh", Encode.object [ ( "quorum", Encode.bool True ), ( "partitioned", Encode.bool False ), ( "components", Encode.int 1 ) ] )
                                    , ( "peers", Encode.list identity [] )
                                    ]
                                )

                        clocked =
                            { blank | nowMs = 1784203200000 }

                        ( entered, outEnter ) =
                            case Url.fromString "http://example.com/status/" of
                                Just url ->
                                    update (UrlChanged url) clocked

                                Nothing ->
                                    ( clocked, [] )

                        ( answered, outAnswer ) =
                            update (HttpResult { key = "network-status", ok = True, status = 200, body = healthyBody }) entered

                        ( badBody, outBad ) =
                            update (HttpResult { key = "network-status", ok = True, status = 200, body = "nope" }) entered

                        ( failed, outFail ) =
                            update (HttpResult { key = "network-status", ok = False, status = 404, body = "" }) entered

                        ( exhausted, outExhausted ) =
                            update (HttpResult { key = "network-status", ok = False, status = 404, body = "" })
                                { entered | statusPathAttempt = 2 }

                        ( wrongKey, outWrong ) =
                            update (HttpResult { key = "other", ok = True, status = 200, body = healthyBody }) entered

                        ( refetched, outRefetch ) =
                            update StatusRefetch answered
                    in
                    Expect.all
                        [ \_ -> Expect.equal Route.Status entered.route
                        , \_ -> Expect.equal True entered.statusLoading
                        , \_ ->
                            case outEnter of
                                [ HttpFetch req ] ->
                                    Expect.all
                                        [ \_ -> Expect.equal "network-status" req.key
                                        , \_ -> Expect.equal "/stats/data/status.json" req.url
                                        ]
                                        ()

                                _ ->
                                    Expect.fail "expected the first feed fetch"
                        , \_ -> Expect.equal False answered.statusLoading
                        , \_ -> Expect.equal (Just 1784203200000) answered.statusFetchedAt
                        , \_ -> Expect.equal True (answered.networkStatus /= Nothing)
                        , \_ -> Expect.equal Status.Current (statusFeedState answered)
                        , \_ -> Expect.equal Status.Loading (statusFeedState entered)
                        , \_ ->
                            case outBad of
                                [ HttpFetch req ] ->
                                    Expect.equal "/stats/status.json" req.url

                                _ ->
                                    Expect.fail "expected the second feed path"
                        , \_ ->
                            case outFail of
                                [ HttpFetch req ] ->
                                    Expect.equal "/stats/status.json" req.url

                                _ ->
                                    Expect.fail "expected fallback on HTTP failure"
                        , \_ -> Expect.equal 1 badBody.statusPathAttempt
                        , \_ -> Expect.equal True badBody.statusLoading
                        , \_ -> Expect.equal False exhausted.statusLoading
                        , \_ -> Expect.equal [] outExhausted
                        , \_ -> Expect.equal Nothing exhausted.networkStatus
                        , \_ -> Expect.equal entered wrongKey
                        , \_ -> Expect.equal [] outWrong
                        , \_ -> Expect.equal True refetched.statusLoading
                        , \_ ->
                            case outRefetch of
                                [ HttpFetch req ] ->
                                    Expect.equal "/stats/data/status.json" req.url

                                _ ->
                                    Expect.fail "expected a refetch"
                        ]
                        ()
            , test "status tick polls every thirty seconds on the route" <|
                \_ ->
                    let
                        onRoute old =
                            { blank | route = Route.Status, nowMs = 1000000, statusFetchedAt = Just old }

                        baseRoute =
                            onRoute 1000000

                        loadingRoute =
                            { baseRoute | statusLoading = True }

                        ( polled, outPolled ) =
                            update (Tick (Time.millisToPosix 1031000)) (onRoute 1000000)

                        ( fresh, outFresh ) =
                            update (Tick (Time.millisToPosix 1029000)) (onRoute 1000000)

                        ( busy, outBusy ) =
                            update (Tick (Time.millisToPosix 2000000)) loadingRoute

                        ( away, outAway ) =
                            update (Tick (Time.millisToPosix 2000000)) { blank | nowMs = 1000000 }
                    in
                    Expect.all
                        [ \_ ->
                            case outPolled of
                                [ HttpFetch _ ] ->
                                    Expect.equal True polled.statusLoading

                                _ ->
                                    Expect.fail "expected a poll fetch"
                        , \_ -> Expect.equal [] outFresh
                        , \_ -> Expect.equal [] outBusy
                        , \_ -> Expect.equal [] outAway
                        ]
                        ()
            , test "status route renders one honest sentence" <|
                \_ ->
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.Status }
                                |> .title
                                |> Expect.equal "Onyx status — are the rooms up?"
                        , \_ ->
                            query { blank | route = Route.Status, statusLoading = True }
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Are the rooms up tonight?" ]
                        , \_ ->
                            query { blank | route = Route.Status, statusLoading = True }
                                |> Query.find [ Selector.id "status-observation" ]
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "data-feed-state" "loading")
                                    , Selector.text "Looking for a public report. No health claim yet."
                                    ]
                        , \_ ->
                            query { blank | route = Route.Status, statusLoading = True }
                                |> Query.find [ Selector.class "status-check__button" ]
                                |> Query.has [ Selector.text "Checking status…" ]
                        , \_ ->
                            query
                                { blank
                                    | route = Route.Status
                                    , nowMs = 1784203200000
                                    , networkStatus =
                                        Just
                                            { generatedAt = 1784203200
                                            , network = "Onyx"
                                            , node = "eshmaki.me"
                                            , uptimeSeconds = 60
                                            , usersOnline = 2
                                            , quorum = True
                                            , partitioned = False
                                            , components = 1
                                            , peers = []
                                            , peersComplete = True
                                            }
                                }
                                |> Query.find [ Selector.id "status-observation" ]
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "data-feed-state" "current")
                                    , Selector.text "The rooms are reachable tonight."
                                    ]
                        , \_ ->
                            query { blank | route = Route.Status }
                                |> Query.has [ Selector.text "Open the roadmap" ]
                        ]
                        ()
            , test "roadmap route renders the hero, legend, and cards" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Roadmap, roadmapPriority = Just "now" }
                    in
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.Roadmap }
                                |> .title
                                |> Expect.equal "Onyx roadmap — rooms, calls, catch-up"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Rooms, calls, catch-up, and a Home Screen." ]
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.class "roadmap-card" ]
                                |> Query.count (Expect.equal 3)
                        , \_ ->
                            q
                                |> Query.find [ Selector.id "roadmap-now" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "data-current" "true") ]
                        , \_ ->
                            q
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "aria-current" "location")
                                    , Selector.text "Now"
                                    ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "No dates on the wall" ]
                        ]
                        ()
            ]
        , describe "download fold and page" <|
            [ test "entering /download fetches the staged catalog" <|
                \_ ->
                    case Url.fromString "http://example.com/download/" of
                        Just url ->
                            let
                                ( navigated, out ) =
                                    update (UrlChanged url) blank
                            in
                            Expect.all
                                [ \_ -> Expect.equal Route.Download navigated.route
                                , \_ -> Expect.equal True navigated.downloadCatalogLoading
                                , \_ ->
                                    case out of
                                        [ HttpFetch req ] ->
                                            Expect.all
                                                [ \_ -> Expect.equal "download-catalog" req.key
                                                , \_ -> Expect.equal "/downloads/v0.1.3/catalog.json" req.url
                                                ]
                                                ()

                                        _ ->
                                            Expect.fail "expected one catalog fetch"
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "a ready catalog fires sidecar fetches for available lanes only" <|
                \_ ->
                    let
                        body =
                            "{\"lanes\":[{\"lane\":\"linux\",\"present\":true},{\"lane\":\"windows\",\"present\":true},{\"lane\":\"freebsd\",\"present\":false}]}"

                        ( ready, out ) =
                            update (HttpResult { key = "download-catalog", ok = True, status = 200, body = body }) blank

                        keys =
                            List.filterMap
                                (\o ->
                                    case o of
                                        HttpFetch req ->
                                            Just req.key

                                        _ ->
                                            Nothing
                                )
                                out
                    in
                    Expect.all
                        [ \_ -> Expect.equal False ready.downloadCatalogLoading
                        , \_ -> Expect.equal [ "windows", "linux" ] ready.downloadShaPending
                        , \_ -> Expect.equal [ "download-sha256-windows", "download-sha256-linux" ] keys
                        , \_ -> Expect.equal (Just Download.DlAvailable) (Just (downloadAvailabilityFor ready "linux"))
                        , \_ -> Expect.equal (Just Download.DlUnavailable) (Just (downloadAvailabilityFor ready "freebsd"))
                        ]
                        ()
            , test "sidecar results store the hash and clear pending; failures withhold" <|
                \_ ->
                    let
                        h =
                            String.repeat 32 "ab"

                        withPending =
                            { blank | downloadShaPending = [ "linux", "windows" ] }

                        ( hashed, _ ) =
                            update (HttpResult { key = "download-sha256-linux", ok = True, status = 200, body = h ++ "  linux.tar.gz\n" }) withPending

                        ( missing, _ ) =
                            update (HttpResult { key = "download-sha256-windows", ok = True, status = 200, body = "nope" }) hashed

                        ( failed, _ ) =
                            update (HttpResult { key = "download-sha256-linux", ok = False, status = 404, body = "" }) missing
                    in
                    Expect.all
                        [ \_ -> Expect.equal (Just h) (downloadShaFor hashed "linux")
                        , \_ -> Expect.equal [ "windows" ] hashed.downloadShaPending
                        , \_ -> Expect.equal Nothing (downloadShaFor missing "windows")
                        , \_ -> Expect.equal [] missing.downloadShaPending
                        , \_ -> Expect.equal (Just h) (downloadShaFor failed "linux")
                        ]
                        ()
            , test "a failed catalog withholds every control" <|
                \_ ->
                    let
                        ( errored, _ ) =
                            update (HttpResult { key = "download-catalog", ok = False, status = 500, body = "" }) blank
                    in
                    Expect.all
                        [ \_ -> Expect.equal False errored.downloadCatalogLoading
                        , \_ -> Expect.equal Download.DlUnknown (downloadAvailabilityFor errored "linux")
                        , \_ ->
                            query { blank | route = Route.Download }
                                |> Query.has [ Selector.text "Artifact availability could not be confirmed. Download controls are withheld until the catalog is available." ]
                        ]
                        ()
            , test "copy requests resolve per-key text with echoed tags; forged keys stay silent" <|
                \_ ->
                    let
                        h =
                            String.repeat 32 "cd"

                        ready =
                            { blank | downloadShas = Dict.singleton "linux" h }

                        ( install, outInstall ) =
                            update (DownloadCopyRequest { key = "install-linux" }) ready

                        ( hash, outHash ) =
                            update (DownloadCopyRequest { key = "hash-linux" }) ready

                        ( missing, outMissing ) =
                            update (DownloadCopyRequest { key = "hash-windows" }) ready

                        ( bogus, outBogus ) =
                            update (DownloadCopyRequest { key = "bogus" }) ready

                        ( copied, _ ) =
                            update (ClipboardResult { tag = "dl:hash-linux", ok = True }) { ready | nowMs = 1000000 }

                        ( failedCopy, _ ) =
                            update (ClipboardResult { tag = "dl:install-linux", ok = False }) ready

                        ( reverted, _ ) =
                            update (Tick (Time.millisToPosix 1001600)) copied

                        ( early, _ ) =
                            update (Tick (Time.millisToPosix 1001599)) copied
                    in
                    Expect.all
                        [ \_ ->
                            case outInstall of
                                [ ClipboardCopy req ] ->
                                    Expect.all
                                        [ \_ -> Expect.equal "dl:install-linux" req.tag
                                        , \_ -> Expect.equal True (String.contains "install.sh" req.text)
                                        ]
                                        ()

                                _ ->
                                    Expect.fail "expected an install-steps copy"
                        , \_ ->
                            case outHash of
                                [ ClipboardCopy req ] ->
                                    Expect.all
                                        [ \_ -> Expect.equal "dl:hash-linux" req.tag
                                        , \_ -> Expect.equal h req.text
                                        ]
                                        ()

                                _ ->
                                    Expect.fail "expected a hash copy"
                        , \_ -> Expect.equal [] outMissing
                        , \_ -> Expect.equal [] outBogus
                        , \_ -> Expect.equal (DlCopyCopied 1001600) (downloadCopyState copied "hash-linux")
                        , \_ -> Expect.equal DlCopyFailed (downloadCopyState failedCopy "install-linux")
                        , \_ -> Expect.equal DlCopyIdle (downloadCopyState reverted "hash-linux")
                        , \_ -> Expect.equal (DlCopyCopied 1001600) (downloadCopyState early "hash-linux")
                        , \_ -> Expect.equal install ready
                        ]
                        ()
            , test "stats fold seeds query, fetches index plus room, and gates detail" <|
                \_ ->
                    let
                        indexBody =
                            "{\"generated_at\":1784203200,\"network\":\"Onyx\",\"node\":\"n\",\"users_online\":4,\"network_days\":[],\"channels\":[{\"channel\":\"#b\",\"messages\":5,\"present\":0,\"last_active\":100,\"topic\":\"\",\"spark\":[]},{\"channel\":\"#a\",\"messages\":9,\"present\":1,\"last_active\":200,\"topic\":\"harbor\",\"spark\":[2]}]}"

                        detailBody =
                            "{\"channel\":\"#a\",\"generated_at\":100,\"first_seen\":50,\"last_active\":90,\"present\":1,\"last_speaker\":\"\",\"totals\":{\"messages\":9,\"words\":18,\"active_users\":2,\"joins\":3,\"parts\":1,\"quits\":0,\"kicks\":0,\"topic_changes\":0},\"hours\":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],\"days\":[],\"heatmap\":[[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],\"records\":{\"busiest_day\":{\"date\":\"2026-07-08\",\"messages\":9},\"peak_hour\":9}}"

                        otherBody =
                            String.replace "\"channel\":\"#a\"" "\"channel\":\"#b\"" detailBody

                        fetchKeys out =
                            List.filterMap
                                (\o ->
                                    case o of
                                        HttpFetch req ->
                                            Just req.key

                                        _ ->
                                            Nothing
                                )
                                out
                    in
                    case Url.fromString "http://example.com/stats/?room=%23a&compare=%23a,%23b&window=7" of
                        Just url ->
                            let
                                ( navigated, outNav ) =
                                    update (UrlChanged url) blank

                                ( indexed, outIndex ) =
                                    update (HttpResult { key = "stats-index", ok = True, status = 200, body = indexBody }) { navigated | nowMs = 1784203200000 }

                                ( detailed, _ ) =
                                    update (HttpResult { key = "stats-detail-a", ok = True, status = 200, body = detailBody }) indexed

                                ( mismatched, _ ) =
                                    update (HttpResult { key = "stats-detail-a", ok = True, status = 200, body = otherBody }) indexed

                                ( failed, _ ) =
                                    update (HttpResult { key = "stats-detail-a", ok = False, status = 404, body = "" }) indexed
                            in
                            Expect.all
                                [ \_ -> Expect.equal Route.Stats navigated.route
                                , \_ -> Expect.equal "#a" navigated.statsInspected
                                , \_ -> Expect.equal [ "#a", "#b" ] navigated.statsCompare
                                , \_ -> Expect.equal 7 navigated.statsWindow
                                , \_ -> Expect.equal [ "stats-index", "stats-detail-a" ] (fetchKeys outNav)
                                , \_ -> Expect.equal Stats.FeedCurrent (statsFeedState indexed)
                                , \_ -> Expect.equal [] outIndex
                                , \_ -> Expect.equal (Just "#a") (Maybe.map .channel (statsMatchingDetail detailed))
                                , \_ -> Expect.equal Nothing (statsMatchingDetail mismatched)
                                , \_ -> Expect.equal False mismatched.statsDetailLoading
                                , \_ -> Expect.equal Nothing (statsMatchingDetail failed)
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "stats nav without a room follows the busiest channel" <|
                \_ ->
                    case Url.fromString "http://example.com/stats/" of
                        Just url ->
                            let
                                indexBody =
                                    "{\"generated_at\":1784203200,\"network_days\":[],\"channels\":[{\"channel\":\"#b\",\"messages\":5},{\"channel\":\"#a\",\"messages\":9}]}"

                                ( navigated, outNav ) =
                                    update (UrlChanged url) blank

                                ( indexed, outIndex ) =
                                    update (HttpResult { key = "stats-index", ok = True, status = 200, body = indexBody }) navigated
                            in
                            Expect.all
                                [ \_ ->
                                    Expect.equal [ "stats-index" ]
                                        (List.filterMap
                                            (\o ->
                                                case o of
                                                    HttpFetch req ->
                                                        Just req.key

                                                    _ ->
                                                        Nothing
                                            )
                                            outNav
                                        )
                                , \_ -> Expect.equal "#a" (statsInspectedChannel indexed)
                                , \_ ->
                                    case outIndex of
                                        [ HttpFetch req ] ->
                                            Expect.equal "stats-detail-a" req.key

                                        _ ->
                                            Expect.fail "expected a busiest-room detail fetch"
                                ]
                                ()

                        Nothing ->
                            Expect.fail "bad test url"
            , test "stats inspect/compare/window/share drive URL, reveal, and copy" <|
                \_ ->
                    let
                        seeded =
                            { blank | origin = "https://onyx.example", statsInspected = "#a" }

                        ( inspected, outInspect ) =
                            update (StatsInspect { channel = "#b" }) seeded

                        ( toggled, outToggle ) =
                            update (StatsToggleCompare { channel = "#a" }) seeded

                        ( untoggled, _ ) =
                            update (StatsToggleCompare { channel = "#a" }) toggled

                        full =
                            { seeded | statsCompare = [ "#a", "#b" ] }

                        ( capped, outCapped ) =
                            update (StatsToggleCompare { channel = "#c" }) full

                        ( cleared, outClear ) =
                            update StatsClearCompare full

                        ( windowed, outWindow ) =
                            update (StatsWindowSelect { window = 7 }) seeded

                        ( copying, outCopy ) =
                            update StatsCopyCompare full

                        ( copied, _ ) =
                            update (ClipboardResult { tag = "stats-compare", ok = True }) copying

                        ( staleCopy, _ ) =
                            update (ClipboardResult { tag = "stats-compare", ok = True }) full

                        replaceUrls out =
                            List.filterMap
                                (\o ->
                                    case o of
                                        HistoryReplace req ->
                                            Just req.url

                                        _ ->
                                            Nothing
                                )
                                out
                    in
                    Expect.all
                        [ \_ -> Expect.equal "#b" inspected.statsInspected
                        , \_ ->
                            Expect.equal True
                                (List.any
                                    (\o ->
                                        case o of
                                            StatsRevealInspector ->
                                                True

                                            _ ->
                                                False
                                    )
                                    outInspect
                                )
                        , \_ -> Expect.equal [ "/stats/?room=%23b" ] (replaceUrls outInspect)
                        , \_ -> Expect.equal [ "#a" ] toggled.statsCompare
                        , \_ -> Expect.equal [ "/stats/?room=%23a&compare=%23a" ] (replaceUrls outToggle)
                        , \_ -> Expect.equal [] untoggled.statsCompare
                        , \_ -> Expect.equal [ "#a", "#b" ] capped.statsCompare
                        , \_ -> Expect.equal [] outCapped
                        , \_ -> Expect.equal [] cleared.statsCompare
                        , \_ -> Expect.equal [ "/stats/?room=%23a" ] (replaceUrls outClear)
                        , \_ -> Expect.equal 7 windowed.statsWindow
                        , \_ -> Expect.equal [ "/stats/?room=%23a&window=7" ] (replaceUrls outWindow)
                        , \_ ->
                            case outCopy of
                                [ ClipboardCopy req ] ->
                                    Expect.all
                                        [ \_ -> Expect.equal "stats-compare" req.tag
                                        , \_ -> Expect.equal "https://onyx.example/stats/?room=%23a&compare=%23a,%23b" req.text
                                        ]
                                        ()

                                _ ->
                                    Expect.fail "expected a comparison copy"
                        , \_ -> Expect.equal StatsShareCopied copied.statsShare
                        , \_ -> Expect.equal StatsShareIdle staleCopy.statsShare
                        , \_ -> Expect.equal [] (replaceUrls outCopy)
                        ]
                        ()
            , test "stats poll refetches stale exports and renders the route" <|
                \_ ->
                    let
                        indexBody =
                            "{\"generated_at\":1784203200,\"network_days\":[],\"channels\":[{\"channel\":\"#a\",\"messages\":9,\"present\":1,\"last_active\":1784203100,\"topic\":\"\",\"spark\":[]}]}"

                        onRoute oldMs nowMs =
                            { blank | route = Route.Stats, nowMs = nowMs, statsFetchedAt = Just oldMs, statsLoading = False, statsDetailRequested = "#a" }

                        ( polled, outPoll ) =
                            update (Tick (Time.millisToPosix 1784233200000)) (onRoute 1784203200000 1784233200000)

                        ( fresh, outFresh ) =
                            update (Tick (Time.millisToPosix 1784203210000)) (onRoute 1784203200000 1784203210000)

                        ( indexed, _ ) =
                            update (HttpResult { key = "stats-index", ok = True, status = 200, body = indexBody }) { blank | route = Route.Stats, nowMs = 1784203200000 }

                        q =
                            query { indexed | route = Route.Stats, nowMs = 1784203200000 }
                    in
                    Expect.all
                        [ \_ -> Expect.equal 2 (List.length outPoll)
                        , \_ -> Expect.equal [] outFresh
                        , \_ ->
                            View.view { blank | route = Route.Stats }
                                |> .title
                                |> Expect.equal "Onyx stats — live room activity"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "The rooms " ]
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.class "data-room-row" ]
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            q
                                |> Query.find [ Selector.id Stats.inspectorId ]
                                |> Query.has [ Selector.text "Loading #a insights…" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "public-room-comparison") ]
                                |> Query.has [ Selector.text "Put two rooms side by side." ]
                        , \_ ->
                            query { blank | route = Route.Stats }
                                |> Query.find [ Selector.id Stats.inspectorId ]
                                |> Query.has [ Selector.text "Choose a room" ]
                        ]
                        ()
            , test "download route renders lanes, macos, and the install kicker" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Download }

                        installQ =
                            case Url.fromString "http://example.com/install" of
                                Just url ->
                                    query (Tuple.first (update (UrlChanged url) blank))

                                Nothing ->
                                    q
                    in
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.Download }
                                |> .title
                                |> Expect.equal "Get Onyx on this device — browser first"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Get Onyx on this device" ]
                        , \_ ->
                            q
                                |> Query.findAll [ Selector.class "dl-artifact" ]
                                |> Query.count (Expect.equal 5)
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "dl-card-macos") ]
                                |> Query.has [ Selector.text "Coming soon" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "This device" ]
                        , \_ ->
                            installQ
                                |> Query.has [ Selector.text "Same page as Download" ]
                        ]
                        ()
            , test "appearance route renders looks, radios, switches, and the staged shelf" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Appearance }

                        staged =
                            Tuple.first (update (AppearanceStageBackground { id = "deep-current" }) blank)

                        qs =
                            query { staged | route = Route.Appearance }
                    in
                    Expect.all
                        [ \_ ->
                            View.view { blank | route = Route.Appearance }
                                |> .title
                                |> Expect.equal "Appearance — Onyx"
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Appearance" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Choose a look, text size, and motion. Changes apply on this device." ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Look") ]
                                |> Query.has [ Selector.text "Onyx · Dark" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Text size") ]
                                |> Query.has [ Selector.text "Medium" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Density") ]
                                |> Query.has [ Selector.text "Cozy" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Reduce motion" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Privacy" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "aria-labelledby" "ap-privacy-e2eeDms-label") ]
                            |> Query.has [ Selector.attribute (Attr.attribute "aria-checked" "true") ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Local language tools" ]
                        , \_ ->
                            query { blank | route = Route.Appearance, translationAvailable = True }
                                |> Query.find [ Selector.tag "select", Selector.containing [ Selector.text "English" ] ]
                                |> Query.has
                                    [ Selector.text "English"
                                    , Selector.text "Japanese"
                                    ]
                        , \_ ->
                            query { blank | route = Route.Appearance, translationAvailable = True }
                                |> Query.find [ Selector.tag "select", Selector.containing [ Selector.text "English" ] ]
                                |> Event.simulate (Event.custom "change" (Encode.object [ ( "target", Encode.object [ ( "value", Encode.string "ja" ) ] ) ]))
                            |> Event.expect (TranslationTargetSet { target = "ja" })
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "No browser local translator detected" ]
                        , \_ ->
                            q
                                |> Query.has [ Selector.text "Use less data" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "appearance-advanced") ]
                                |> Query.has [ Selector.text "Background" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "background-picker" ]
                                |> Query.find [ Selector.attribute (Attr.attribute "data-background-id" "deep-current") ]
                                |> Query.has [ Selector.text "Deep Current" ]
                        , \_ ->
                            qs
                                |> Query.has [ Selector.text "Preview only" ]
                        , \_ ->
                            qs
                                |> Query.find [ Selector.attribute (Attr.attribute "data-background-canvas" "true") ]
                                |> Query.has [ Selector.attribute (Attr.attribute "data-background-id" "deep-current") ]
                        ]
                        ()
            , test "appearance chips and background cards fire their folds" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Appearance }
                    in
                    Expect.all
                        [ \_ ->
                            q
                                |> Query.findAll
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "Tide" ]
                                    ]
                                |> Query.first
                                |> Event.simulate Event.click
                                |> Event.expect (AppearanceSetTheme { id = "tide" })
                        , \_ ->
                            q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "Large" ]
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect (AppearanceSetPref { key = "fontScale", value = "lg" })
                        , \_ ->
                            q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "12-hour" ]
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect (AppearanceSetPref { key = "clock", value = "12h" })
                        , \_ ->
                            q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "Reduce motion" ]
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect AppearanceToggleReduceMotion
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "background-picker" ]
                                |> Query.find [ Selector.attribute (Attr.attribute "data-background-id" "deep-current") ]
                                |> Event.simulate Event.click
                                |> Event.expect (AppearanceStageBackground { id = "deep-current" })
                        , \_ ->
                            q
                                |> Query.find
                                    [ Selector.tag "button"
                                    , Selector.containing [ Selector.text "Apply background" ]
                                    ]
                                |> Event.simulate Event.click
                                |> Event.expect AppearanceApplyBackground
                        ]
                        ()
            ]
        , describe "account panel"
            [ test "closed panel renders nothing" <|
                \_ ->
                    query blank
                        |> Query.hasNot [ Selector.attribute (Attr.attribute "data-testid" "account-panel") ]
            , test "connection diagnostics use the negotiated media transport and advertised Web Push key" <|
                \_ ->
                    let
                        support =
                            blank.isupport

                        connected =
                            { blank
                                | accountName = Just "kai"
                                , accountOpen = True
                                , connection = Live
                                , caps = [ "server-time" ]
                                , binaryMediaTransport = True
                                , isupport = { support | vapid = "advertised-key" }
                            }

                        capability model cap expectedStatus =
                            query model
                                |> Query.find [ Selector.attribute (Attr.attribute "data-cap-id" cap) ]
                                |> Query.has [ Selector.attribute (Attr.attribute "data-cap-status" expectedStatus) ]
                    in
                    Expect.all
                        [ \_ -> capability connected "onyx/media" "active"
                        , \_ -> capability connected "draft/webpush" "available"
                        , \_ -> capability { connected | webPushOn = True } "draft/webpush" "active"
                        , \_ -> capability { connected | binaryMediaTransport = False } "onyx/media" "missing"
                        ]
                        ()
            , test "open panel shows overview devices and session sections" <|
                \_ ->
                    let
                        q =
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-panel") ] q
                                |> Query.has [ Selector.text "Account settings" ]
                        , \_ ->
                            Query.has
                                [ Selector.text "Overview"
                                , Selector.text "Devices"
                                , Selector.text "Session"
                                , Selector.text "Capabilities"
                                ]
                                q
                        , \_ ->
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True, connection = Live, caps = [ "message-tags", "server-time" ], capAvailable = [ "message-tags", "server-time", "sasl" ] }
                                |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "capability-matrix-list") ]
                                |> Query.has
                                    [ Selector.text "Message tags"
                                    , Selector.text "active"
                                    ]
                        , \_ ->
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True, connection = Offline }
                                |> Query.has [ Selector.text "Connect to see what this browser connection supports." ]
                        , \_ ->
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True, retentionStatus = Just "Applying local history limit…" }
                                |> Query.find [ Selector.id "acct-history-title" ]
                                |> Query.has
                                    [ Selector.text "On-device history"
                                    , Selector.text "Messages per conversation"
                                    , Selector.text "Maximum local age"
                                    , Selector.text "1,000"
                                    , Selector.text "Any age"
                                    , Selector.text "Applying local history limit…"
                                    ]
                        , \_ ->
                            Query.has [ Selector.text "kai" ] q
                        ]
                        ()
            , test "guest open shows the sign-in prompt" <|
                \_ ->
                    query { blank | accountOpen = True }
                        |> Query.has [ Selector.text "Sign in to manage your account." ]
            , test "panel buttons send their messages" <|
                \_ ->
                    let
                        q =
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-sessions-refresh") ] q
                                |> Event.simulate Event.click
                                |> Event.expect SessionListRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-logout") ] q
                                |> Event.simulate Event.click
                                |> Event.expect SessionLogoutRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-close") ] q
                                |> Event.simulate Event.click
                                |> Event.expect (SetAccountOpen False)
                        ]
                        ()
            , test "security section offers enroll when unknown" <|
                \_ ->
                    let
                        q =
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Two-factor authentication", Selector.text "Checking status…" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-totp-enroll") ] q
                                |> Event.simulate Event.click
                                |> Event.expect TotpEnrollRequested
                        ]
                        ()
            , test "pending shows secret copy and confirm form" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , totp = { blankTotp | status = TotpPending, secret = Just "ABC", otpauth = Just "otpauth://x" }
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Enrollment pending — confirm with a code to activate." ] q
                        , \_ ->
                            Query.has [ Selector.text "ABC" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-totp-copy-secret") ] q
                                |> Event.simulate Event.click
                                |> Event.expect TotpSecretCopyRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-totp-copy-otpauth") ] q
                                |> Event.simulate Event.click
                                |> Event.expect TotpOtpauthCopyRequested
                        , \_ ->
                            Query.has [ Selector.attribute (Attr.attribute "data-testid" "account-totp-confirm") ] q
                        ]
                        ()
            , test "active offers disable and errors alert" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , totp = { blankTotp | status = TotpActive, error = Just "bad code" }
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Two-factor is active on this account." ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-totp-disable") ] q
                                |> Event.simulate Event.click
                                |> Event.expect TotpDisableArmed
                        , \_ ->
                            Query.has [ Selector.text "bad code" ] q
                        ]
                        ()
            , test "cert and transparency sections bind refresh and list notices" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , serviceLog = [ "Account: KEYTRANS root abc", "Account: CERTLIST 2 fingerprints" ]
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Certificates", Selector.text "Transparency" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-cert-bind") ] q
                                |> Event.simulate Event.click
                                |> Event.expect CertBindRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-keytrans-refresh") ] q
                                |> Event.simulate Event.click
                                |> Event.expect KeytransStatusRequested
                        , \_ ->
                            Query.has [ Selector.text "Account: CERTLIST 2 fingerprints", Selector.text "Account: KEYTRANS root abc" ] q
                        ]
                        ()
            , test "recovery section arms generate and dismisses fresh codes" <|
                \_ ->
                    let
                        armed =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , recoveryCodes = { blankRecoveryCodes | remaining = Just 3, freshCodes = [ "AAAA-1111" ] }
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Recovery codes", Selector.text "3 unused recovery codes remaining." ] armed
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "recovery-generate") ] armed
                                |> Event.simulate Event.click
                                |> Event.expect RecoveryCodesGenerateRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "recovery-refresh") ] armed
                                |> Event.simulate Event.click
                                |> Event.expect RecoveryCodesStatusRequested
                        , \_ ->
                            Query.has [ Selector.text "1. AAAA-1111" ] armed
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "recovery-dismiss-fresh") ] armed
                                |> Event.simulate Event.click
                                |> Event.expect RecoveryCodesDismissFresh
                        ]
                        ()
            , test "passkeys show manager rows with rename and remove" <|
                \_ ->
                    let
                        base =
                            blank.passkey

                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , passkeyBrowserSupported = Just True
                                    , passkeyManagementView = Just
                                        { requestId = "passkey_view_request_000001"
                                        , status = "ready"
                                        , operation = Just "list"
                                        , rows = [ { credentialRef = "passkey_ref_opaque_00000001", label = "laptop", signCount = "3", createdUnix = "1700000000" } ]
                                        , reason = Nothing
                                        }
                                    , passkey =
                                        { base
                                            | supported = Just True
                                        }
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Passkeys", Selector.text "laptop" ] q
                        , \_ ->
                            Query.hasNot [ Selector.text "passkey_ref_opaque_00000001" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "aria-label" "Rename laptop (added 2023-11-14)") ] q
                                |> Event.simulate Event.click
                                |> Event.expect (PasskeyRenameStarted { id = "passkey_ref_opaque_00000001", label = "laptop" })
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "aria-label" "Remove laptop (added 2023-11-14)") ] q
                                |> Event.simulate Event.click
                                |> Event.expect (PasskeyRemoveArmed "passkey_ref_opaque_00000001")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-passkey-refresh") ] q
                                |> Event.simulate Event.click
                                |> Event.expect PasskeyListRequested
                        ]
                        ()
            , test "passkeys browser-unsupported stays inert" <|
                \_ ->
                    query
                        { blank
                            | accountName = Just "kai"
                            , ourNick = "kai"
                            , accountOpen = True
                            , passkeyBrowserSupported = Just False
                        }
                        |> Query.has [ Selector.attribute (Attr.attribute "data-testid" "passkeys-browser-unsupported") ]
            , test "device keys section publishes lists and removes" <|
                \_ ->
                    let
                        q =
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True }

                        busy =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , e2eePublishBusy = True
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Device encryption keys" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-device-publish") ] q
                                |> Event.simulate Event.click
                                |> Event.expect E2eeKeyPublishRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-device-list") ] q
                                |> Event.simulate Event.click
                                |> Event.expect E2eeKeyListRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-device-remove-legacy") ] q
                                |> Event.simulate Event.click
                                |> Event.expect E2eeKeyDeleteLegacyRequested
                        , \_ ->
                            Query.has [ Selector.text "Publishing…" ] busy
                        ]
                        ()
            , test "personas section wears takes off and claims" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , personas = [ { name = "star", host = "night.example", source = "grant" } ]
                                    , personaOffers = [ { template = "poets.society/*", label = "poets" } ]
                                    , personaClaimHost = "poets.society/you"
                                }

                        empty =
                            query { blank | accountName = Just "kai", ourNick = "kai", accountOpen = True }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Personas" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-persona-wear-star") ] q
                                |> Event.simulate Event.click
                                |> Event.expect (VhostUseRequested "star")
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-persona-off") ] q
                                |> Event.simulate Event.click
                                |> Event.expect VhostOffRequested
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-persona-claim-form") ] q
                                |> Event.simulate Event.submit
                                |> Event.expect VhostClaimRequested
                        , \_ ->
                            Query.has [ Selector.text "No personas yet — claim one below, or ask staff for a grant." ] empty
                        ]
                        ()
            , test "email password and data sections send their messages" <|
                \_ ->
                    let
                        q =
                            query
                                { blank
                                    | accountName = Just "kai"
                                    , ourNick = "kai"
                                    , accountOpen = True
                                    , dropArmed = True
                                    , dropConfirm = "kai"
                                    , dropPassword = "pw"
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.has [ Selector.text "Email", Selector.text "Password", Selector.text "Delete account" ] q
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-download-store") ] q
                                |> Event.simulate Event.click
                                |> Event.expect DownloadAccountRecord
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-save-device-history") ] q
                                |> Event.simulate Event.click
                                |> Event.expect DownloadDeviceHistory
                        , \_ ->
                            Query.has [ Selector.attribute (Attr.attribute "data-testid" "account-drop-confirm") ] q
                        ]
                        ()
            ]
        , describe "push toggle"
            [ test "session section offers the opt-in toggle" <|
                \_ ->
                    let
                        q =
                            query { blank | accountOpen = True, accountName = Just "kai" }
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-push-toggle") ] q
                                |> Query.has [ Selector.text "Turn on push" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-push-toggle") ] q
                                |> Event.simulate Event.click
                                |> Event.expect WebPushToggle
                        ]
                        ()
            , test "opted-in toggle offers turn-off" <|
                \_ ->
                    query { blank | accountOpen = True, accountName = Just "kai", webPushOn = True }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-push-toggle") ]
                        |> Query.has [ Selector.text "Turn off push" ]
            , test "busy toggle is disabled" <|
                \_ ->
                    query { blank | accountOpen = True, accountName = Just "kai", webPushBusy = True }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-push-toggle") ]
                        |> Query.has [ Selector.disabled True ]
            , test "status line surfaces the latched error" <|
                \_ ->
                    query { blank | accountOpen = True, accountName = Just "kai", webPushError = Just "denied" }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-push-status") ]
                        |> Query.has [ Selector.text "denied" ]
            ]
        , describe "room webhooks"
            [ test "management view offers create, list, and delete" <|
                \_ ->
                    let
                        q =
                            query stewardModel
                    in
                    Expect.all
                        [ \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-name") ] q
                                |> Query.has [ Selector.attribute (Attr.value "ci") ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-create") ] q
                                |> Query.has [ Selector.text "Create webhook" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-list") ] q
                                |> Query.has [ Selector.text "List webhooks" ]
                        , \_ ->
                            Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-delete") ] q
                                |> Query.has [ Selector.text "Delete webhook", Selector.disabled True ]
                        ]
                        ()
            , test "create click sends the owner verb for the room" <|
                \_ ->
                    query stewardModel
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-create") ]
                        |> Event.simulate Event.click
                        |> Event.expect (WebhookCreate "#harbor")
            , test "recent webhook notices render newest first" <|
                \_ ->
                    let
                        q =
                            query
                                { stewardModel
                                    | serviceLog =
                                        [ "Webhook: second"
                                        , "Account: other"
                                        , "Webhook: first"
                                        ]
                                }
                    in
                    Expect.all
                        [ \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-notice") ] q
                                |> Query.count (Expect.equal 2)
                        , \_ ->
                            Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-notice") ] q
                                |> Query.first
                                |> Query.has [ Selector.text "Webhook: second" ]
                        ]
                        ()
            , test "non-owners see the hosts-managed hint" <|
                \_ ->
                    query { stewardModel | ourNick = "drew" }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "steward-webhook-readonly") ]
                        |> Query.has [ Selector.text "Managed by room hosts." ]
            ]
        ]
