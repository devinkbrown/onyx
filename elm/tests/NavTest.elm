module NavTest exposing (suite)

{-| Vectors for the v3/shell-nav slice, ported from v3 `NavTest.elm`
(mirroring `shellNavigationModel.test.ts` and
`PrimaryNavigation.test.tsx`) and adapted to today's shell: the mobile
collection page is `clientRoomsOpen`, Home keeps the active
conversation (it is a location, not a deselect), and the You dialog
gathers the old identity-chip doors.
-}

import App exposing (..)
import Dict
import Expect
import Html
import Html.Attributes as Attr
import Ids
import Json.Decode as Decode
import Json.Encode as Encode
import Nav
import RuntimeDomain
import Set
import Test exposing (Test, describe, test)
import Test.Html.Event as Event
import Test.Html.Query as Query
import Test.Html.Selector as Selector
import View


feed : Model -> String -> Model
feed model line =
    Tuple.first (update (WsLineReceived line) model)


step : Msg -> Model -> Model
step msg model =
    Tuple.first (update msg model)


joined : Model
joined =
    { blank | caps = [] }
        |> (\m -> feed m ":me!u@h JOIN #c")
        |> (\m -> feed m ":me!u@h JOIN #d")
        |> (\m -> feed m ":bob!u@h PRIVMSG me :psst")


inRoom : Model
inRoom =
    step (ChannelSelect "#c") joined


render : Model -> Query.Single Msg
render model =
    View.view model
        |> .body
        |> Html.div []
        |> Query.fromHtml


find : Nav.Id -> List Nav.Item -> Maybe Nav.Item
find id =
    List.filter (\item -> item.id == id) >> List.head


suite : Test
suite =
    describe "v3/shell-nav"
        [ modelSuite
        , foldSuite
        , filterSuite
        , viewSuite
        ]


modelSuite : Test
modelSuite =
    describe "Nav.items"
        [ test "keeps the canonical Home, Rooms, Messages, Calls, You ordering" <|
            \_ ->
                Expect.equal [ "Home", "Rooms", "Messages", "Calls", "You" ]
                    (List.map .label (Nav.items { variant = Nav.Desktop, current = Nav.Home, collectionOpen = False, youOpen = False }))
        , test "You is never the current location and always announces its dialog" <|
            \_ ->
                Expect.equal (Just ( False, Just "dialog", Just True ))
                    (Nav.items { variant = Nav.Desktop, current = Nav.You, collectionOpen = False, youOpen = True }
                        |> find Nav.You
                        |> Maybe.map (\i -> ( i.current, i.hasPopup, i.expanded ))
                    )
        , test "only the mobile collections carry an expanded page state" <|
            \_ ->
                let
                    state variant =
                        Nav.items { variant = variant, current = Nav.Rooms, collectionOpen = True, youOpen = False }
                            |> List.map .expanded
                in
                Expect.equal
                    ( state Nav.Desktop, state Nav.Mobile )
                    ( [ Nothing, Nothing, Nothing, Nothing, Just False ], [ Nothing, Just True, Just False, Nothing, Just False ] )
        , test "does not infer call state: Calls is current only when stored" <|
            \_ ->
                Expect.equal (Just True)
                    (Nav.items { variant = Nav.Mobile, current = Nav.Calls, collectionOpen = False, youOpen = False }
                        |> find Nav.Calls
                        |> Maybe.map .current
                    )
        , test "conversations live in rooms or messages by name" <|
            \_ ->
                Expect.equal
                    [ Nav.sectionFor (String.startsWith "#") "#c", Nav.sectionFor (String.startsWith "#") "bob" ]
                    [ Nav.Rooms, Nav.Messages ]
        ]


foldSuite : Test
foldSuite =
    describe "NavSelect fold"
        [ test "a fresh model sits on Home with nothing open" <|
            \_ ->
                Expect.equal ( blank.navSection, blank.clientRoomsOpen, blank.youOpen ) ( Nav.Home, False, False )
        , test "selecting a room moves to Rooms; a DM to Messages" <|
            \_ ->
                Expect.equal ( inRoom.navSection, (step (ChannelSelect "bob") inRoom).navSection ) ( Nav.Rooms, Nav.Messages )
        , test "re-selecting the active room from Home returns to Rooms" <|
            \_ ->
                Expect.equal Nav.Rooms (inRoom |> step (NavSelect Nav.Home) |> step (ChannelSelect "#c") |> .navSection)
        , test "Home keeps the conversation and closes calls, panels and search" <|
            \_ ->
                let
                    ( home, out ) =
                        update (NavSelect Nav.Home) { inRoom | searchOpen = True, callsOpen = True, clientMembersOpen = True, youOpen = True }
                in
                Expect.equal
                    ( ( home.navSection, home.activeChannel, out )
                    , ( home.callsOpen, home.clientMembersOpen, home.searchOpen || home.youOpen )
                    )
                    ( ( Nav.Home, Just "#c", [] ), ( False, False, False ) )
        , test "Rooms / Messages open the collection page and close calls" <|
            \_ ->
                let
                    rooms =
                        step (NavSelect Nav.Rooms) { inRoom | callsOpen = True }

                    again =
                        step (NavSelect Nav.Rooms) rooms

                    messages =
                        step (NavSelect Nav.Messages) rooms
                in
                Expect.equal
                    [ ( rooms.navSection, rooms.clientRoomsOpen, rooms.callsOpen )
                    , ( again.navSection, again.clientRoomsOpen, again.callsOpen )
                    , ( messages.navSection, messages.clientRoomsOpen, messages.callsOpen )
                    ]
                    [ ( Nav.Rooms, True, False ), ( Nav.Rooms, True, False ), ( Nav.Messages, True, False ) ]
        , test "picking a conversation pushes it over the collection page" <|
            \_ ->
                let
                    picked =
                        inRoom |> step (NavSelect Nav.Messages) |> step (ChannelSelect "bob")
                in
                Expect.equal ( picked.clientRoomsOpen, picked.navSection ) ( False, Nav.Messages )
        , test "back pops to the collection and moves focus to it" <|
            \_ ->
                let
                    ( back, out ) =
                        update NavBack inRoom
                in
                Expect.equal ( back.clientRoomsOpen, back.navSection, out ) ( True, Nav.Rooms, [ FocusElement "client-rooms" ] )
        , test "Calls toggles the hub and claims the location, then returns to the conversation" <|
            \_ ->
                let
                    opened =
                        step (NavSelect Nav.Calls) inRoom

                    closed =
                        step (NavSelect Nav.Calls) opened
                in
                Expect.equal
                    [ ( opened.callsOpen, opened.navSection ), ( closed.callsOpen, closed.navSection ) ]
                    [ ( True, Nav.Calls ), ( False, Nav.Rooms ) ]
        , test "the legacy calls toggle keeps the location in sync" <|
            \_ ->
                let
                    opened =
                        step ToggleCalls blank
                in
                Expect.equal [ opened.navSection, (step ToggleCalls opened).navSection ] [ Nav.Calls, Nav.Home ]
        , test "You toggles its dialog without becoming the location" <|
            \_ ->
                let
                    opened =
                        step (NavSelect Nav.You) inRoom
                in
                Expect.equal ( opened.youOpen, opened.navSection, (step YouClose opened).youOpen ) ( True, Nav.Rooms, False )
        , test "a You door closes the dialog before opening the next one" <|
            \_ ->
                let
                    next =
                        step (YouThen ConnectionDialogOpen) { inRoom | youOpen = True }
                in
                Expect.equal ( next.youOpen, next.connectionDialogOpen ) ( False, True )
        , test "Keep this name opens the claim sheet even after the chip was dismissed" <|
            \_ ->
                let
                    next =
                        step YouKeepName { inRoom | youOpen = True, guestClaimDismissed = True }
                in
                Expect.equal ( next.youOpen, next.guestClaimOpen ) ( False, True )
        , test "Escape no longer folds the phone collection page away" <|
            \_ ->
                Expect.equal True (step NavMenuEscape { inRoom | clientRoomsOpen = True }).clientRoomsOpen
        ]


filterSuite : Test
filterSuite =
    describe "collection filter"
        [ test "All / Unread / @Mentions / Favorites" <|
            \_ ->
                let
                    quiet =
                        { name = "#quiet", unread = 0, highlights = 0 }

                    busy =
                        { name = "#Busy", unread = 3, highlights = 0 }

                    pinged =
                        { name = "#pinged", unread = 1, highlights = 1 }

                    starred =
                        Set.fromList [ "#busy" ]

                    pass f =
                        List.filter (Nav.passesFilter f starred) [ quiet, busy, pinged ] |> List.map .name
                in
                Expect.equal
                    [ pass Nav.FilterAll, pass Nav.FilterUnread, pass Nav.FilterMentions, pass Nav.FilterFavorites ]
                    [ [ "#quiet", "#Busy", "#pinged" ], [ "#Busy", "#pinged" ], [ "#pinged" ], [ "#Busy" ] ]
        , test "the filter row is single-select with aria-pressed" <|
            \_ ->
                render (step (RailFilterSet Nav.FilterUnread) inRoom)
                    |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Filter conversations") ]
                    |> Query.findAll [ Selector.attribute (Attr.attribute "aria-pressed" "true") ]
                    |> Query.count (Expect.equal 1)
        , test "an empty filter says so politely" <|
            \_ ->
                render (step (RailFilterSet Nav.FilterMentions) inRoom)
                    |> Query.find [ Selector.class "onyx-rail-filter-empty" ]
                    |> Query.has [ Selector.attribute (Attr.attribute "role" "status"), Selector.text "No mentions waiting for you." ]
        , test "filter buttons dispatch" <|
            \_ ->
                render inRoom
                    |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "rail-filter-favorites") ]
                    |> Event.simulate Event.click
                    |> Event.expect (RailFilterSet Nav.FilterFavorites)
        ]


viewSuite : Test
viewSuite =
    describe "rendered navigation"
        [ test "both variants render with their landmarks" <|
            \_ ->
                Expect.all
                    [ \q -> Query.has [ Selector.tag "nav", Selector.attribute (Attr.attribute "aria-label" "Primary") ] q
                    , \q -> Query.has [ Selector.tag "nav", Selector.attribute (Attr.attribute "aria-label" "Mobile navigation") ] q
                    ]
                    (render inRoom)
        , test "the current location carries aria-current=page in both variants" <|
            \_ ->
                render inRoom
                    |> Query.findAll [ Selector.attribute (Attr.attribute "aria-current" "page") ]
                    |> Query.each (Query.has [ Selector.attribute (Attr.attribute "data-section" "rooms") ])
        , test "unread totals are spelled out for screen readers" <|
            \_ ->
                render (feed inRoom ":carol!u@h PRIVMSG #d :hi me")
                    |> Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "nav-rooms") ]
                    |> Query.first
                    |> Query.has [ Selector.text ", 1 conversation with unread" ]
        , test "Rooms shows only rooms; Messages only direct conversations; Home both" <|
            \_ ->
                let
                    rail model =
                        render model |> Query.find [ Selector.id "client-rooms" ]
                in
                Expect.all
                    [ \_ -> rail inRoom |> Query.hasNot [ Selector.text "Direct messages" ]
                    , \_ -> rail { inRoom | navSection = Nav.Messages } |> Query.hasNot [ Selector.text "Browse rooms" ]
                    , \_ -> rail { inRoom | navSection = Nav.Messages } |> Query.has [ Selector.text "bob" ]
                    , \_ -> rail { inRoom | navSection = Nav.Home } |> Query.has [ Selector.text "Direct messages", Selector.text "#d" ]
                    ]
                    ()
        , test "switching collections clears room filters and keeps the latest DM visible" <|
            \_ ->
                let
                    messages =
                        feed inRoom ":bob!u@h PRIVMSG me :newest note"
                            |> step (RailFilterSet Nav.FilterFavorites)
                            |> step (NavSelect Nav.Messages)

                    rail =
                        render messages |> Query.find [ Selector.id "client-rooms" ]
                in
                Expect.all
                    [ \_ -> Expect.equal Nav.FilterAll messages.railFilter
                    , \_ -> rail |> Query.hasNot [ Selector.text "Favorites" ]
                    , \_ -> rail |> Query.has [ Selector.text "newest note" ]
                    ]
                    ()
        , test "catching up preserves each conversation once, without a popup or self DM" <|
            \_ ->
                let
                    caught =
                        feed joined ":irc.example NOTICE me :server status"
                            |> step HomeMarkAllCaughtUp

                    rows =
                        render caught |> Query.findAll [ Selector.class "onyx-home-row" ]
                in
                Expect.all
                    [ \_ -> rows |> Query.count (Expect.equal 3)
                    , \_ -> Expect.equal joined.toasts caught.toasts
                    ]
                    ()
        , test "Home shows the Home pane, not the conversation" <|
            \_ ->
                let
                    q =
                        render (step (NavSelect Nav.Home) inRoom)
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.attribute (Attr.attribute "data-testid" "home") ] q
                    , \_ -> Query.hasNot [ Selector.class "onyx-composer" ] q
                    ]
                    ()
        , test "Home lists what needs you and opens it" <|
            \_ ->
                render (step (NavSelect Nav.Home) inRoom)
                    |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "bob, Direct message, 1 unread") ]
                    |> Event.simulate Event.click
                    |> Event.expect (HomeOpenUnread "bob")
        , test "Home continues the last conversation and shows unread rooms separately" <|
            \_ ->
                let
                    view =
                        step (NavSelect Nav.Home) inRoom
                            |> (\model -> feed model ":alice!u@h PRIVMSG #d :news from the room")
                            |> render
                in
                Expect.all
                    [ \_ -> Query.has [ Selector.text "Continue reading", Selector.text "Unread rooms" ] view
                    , \_ -> view |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "#c, Room") ] |> Event.simulate Event.click |> Event.expect (ChannelSelect "#c")
                    , \_ -> view |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "#d, Room, 1 unread") ] |> Event.simulate Event.click |> Event.expect (HomeOpenUnread "#d")
                    ]
                    ()
        , test "a restored room waits for a click and a retired owner's reply cannot reopen it" <|
            \_ ->
                let
                    owner =
                        { ownerRef = "homeResumeOwnerAccount000001", networkId = "network", accountId = Just "alice", accountGeneration = 1, connectionGeneration = 1 }

                    ( signedIn, outgoing ) =
                        update (RuntimeOwnerStateReceived owner) { blank | connection = Live, serverPrefix = Just "irc.example" }
                in
                case List.filter ((/=) SessionTokenIssueRequested) outgoing of
                    [ RuntimeDomainCommand command ] ->
                        Encode.object
                            [ ( "schemaVersion", Encode.int 1 )
                            , ( "requestId", Encode.string (Ids.requestIdToRuntime command.requestId) )
                            , ( "ownerRef", Encode.string owner.ownerRef )
                            , ( "accountGeneration", Encode.int owner.accountGeneration )
                            , ( "connectionGeneration", Encode.int owner.connectionGeneration )
                            , ( "domain", Encode.string "anchor" )
                            , ( "action", Encode.string "recent" )
                            , ( "status", Encode.string "accepted" )
                            , ( "completionScope", Encode.string "local" )
                            , ( "reason", Encode.null )
                            , ( "view", Encode.object [ ( "kind", Encode.string "anchor" ), ( "conversationId", Encode.string "#restored" ) ] )
                            ]
                            |> Decode.decodeValue RuntimeDomain.decodeResult
                            |> (\decoded ->
                                    case decoded of
                                        Ok result ->
                                            let
                                                delivery =
                                                    RuntimeDomainResultReceived result

                                                ( ready, effects ) =
                                                    update delivery signedIn

                                                replacement =
                                                    { owner | ownerRef = "homeResumeOwnerAccount000002", accountId = Just "bob", accountGeneration = 2 }

                                                replaced =
                                                    step (RuntimeOwnerStateReceived replacement) ready
                                            in
                                            Expect.all
                                                [ \_ -> Expect.equal RuntimeDomain.AnchorRecent command.action
                                                , \_ -> Expect.equal [] effects
                                                , \_ -> Expect.equal (Just "#restored") ready.homeResumeTarget
                                                , \_ -> Expect.equal [ SendLine "JOIN #restored\r\n" ] (update HomeResumeOpen ready |> Tuple.second)
                                                , \_ -> Expect.equal Nothing (step delivery replaced |> .homeResumeTarget)
                                                ]
                                                ()

                                        Err error ->
                                            Expect.fail (Decode.errorToString error)
                               )

                    _ ->
                        Expect.fail "Expected a single account-scoped resume read"
        , test "Home opens a restored direct message through the Messages collection" <|
            \_ ->
                let
                    owner =
                        { ownerRef = "homeResumeOwnerAccount000001", networkId = "network", accountId = Just "alice", accountGeneration = 1, connectionGeneration = 1 }

                    home =
                        { blank | connection = Live, runtimeOwnerStamp = Just owner, homeResumeTarget = Just "peer" }

                    ( opened, effects ) =
                        update HomeResumeOpen home
                in
                Expect.all
                    [ \_ ->
                        render home
                            |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "peer, Direct message") ]
                            |> Event.simulate Event.click
                            |> Event.expect HomeResumeOpen
                    , \_ -> Expect.equal ( Just "peer", Nav.Messages ) ( opened.activeChannel, opened.navSection )
                    , \_ -> Expect.equal False (List.any (\effect -> effect == SendLine "JOIN peer\r\n") effects)
                    ]
                    ()
        , test "Home catches up conversations while keeping the invite and selected room" <|
            \_ ->
                let
                    seed =
                        step (NavSelect Nav.Home) inRoom

                    before =
                        { seed | caps = [ "draft/read-marker" ] }
                            |> (\model -> feed model ":alice!u@h PRIVMSG #d :hi me")
                            |> (\model -> feed model ":alice!u@h INVITE me #d")

                    ( after, effects ) =
                        update HomeMarkAllCaughtUp before

                    inviteRead note =
                        note.kind == NotifInvite && Set.member note.id after.readNotificationIds

                    markLine effect =
                        case effect of
                            SendLine line ->
                                if String.startsWith "MARKREAD " line then
                                    Just (String.split " " line |> List.drop 1 |> List.head)

                                else
                                    Nothing

                            _ ->
                                Nothing
                in
                Expect.all
                    [ \_ -> Expect.equal (Just "#c") after.activeChannel
                    , \_ -> Expect.equal Nav.Home after.navSection
                    , \_ -> Expect.equal (Just 0) (Dict.get "#d" after.channels |> Maybe.map .unread)
                    , \_ -> Expect.equal Nothing (Dict.get "#d" after.firstUnreadId)
                    , \_ -> Expect.equal 1 (List.length (List.filter (\note -> note.kind == NotifInvite) after.notifications))
                    , \_ -> Expect.equal False (List.any inviteRead after.notifications)
                    , \_ -> Expect.equal [ Just "#d", Just "bob" ] (List.filterMap markLine effects)
                    , \_ -> Expect.equal [] (update HomeMarkAllCaughtUp after |> Tuple.second)
                    , \_ -> Expect.equal [] (update HomeMarkAllCaughtUp { before | navSection = Nav.Rooms } |> Tuple.second)
                    ]
                    ()
        , test "Home catch-up leaves subsequently replayed messages beyond the loaded boundary unread" <|
            \_ ->
                let
                    home =
                        step (NavSelect Nav.Home) inRoom

                    before =
                        { home | caps = [ "draft/read-marker" ], nowMs = 10000 }
                            |> (\model -> feed model "@time=1970-01-01T00:00:02.000Z;msgid=seen :alice!u@h PRIVMSG #d :loaded before catch-up")
                            |> (\model -> feed model "@time=1970-01-01T00:00:09.000Z;msgid=own :me!u@h PRIVMSG #d :my own message")
                            |> (\model -> feed model "@time=1970-01-01T00:00:01.000Z;msgid=older :alice!u@h PRIVMSG #d :received out of order")

                    ( caughtUp, effects ) =
                        update HomeMarkAllCaughtUp before

                    replayed =
                        caughtUp
                            |> (\model -> feed model ":irc.example BATCH +h chathistory #d")
                            |> (\model -> feed model "@batch=h;time=1970-01-01T00:00:05.000Z;msgid=late :alice!u@h PRIVMSG #d :arrived after catch-up")
                            |> (\model -> feed model ":irc.example BATCH -h")
                in
                Expect.all
                    [ \_ -> Expect.equal (Just "1970-01-01T00:00:02.000Z") (Dict.get "#d" caughtUp.viewedReadMarkers)
                    , \_ -> Expect.equal True (List.member (SendLine "MARKREAD #d timestamp=1970-01-01T00:00:02.000Z\r\n") effects)
                    , \_ -> Expect.equal (Just 0) (Dict.get "#d" caughtUp.channels |> Maybe.map .unread)
                    , \_ -> Expect.equal (Just 1) (Dict.get "#d" replayed.channels |> Maybe.map .unread)
                    ]
                    ()
        , test "a pushed conversation offers a labelled back control" <|
            \_ ->
                render inRoom
                    |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "room-back") ]
                    |> Expect.all
                        [ Query.has [ Selector.attribute (Attr.attribute "aria-label" "Back to Rooms") ]
                        , Event.simulate Event.click >> Event.expect NavBack
                        ]
        , test "Home has no back control and no conversation tools" <|
            \_ ->
                let
                    q =
                        render (step (NavSelect Nav.Home) inRoom)
                in
                Expect.all
                    [ \_ -> Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "room-back") ] q |> Query.count (Expect.equal 0)
                    , \_ -> Query.findAll [ Selector.attribute (Attr.attribute "data-testid" "ribbon-pins") ] q |> Query.count (Expect.equal 0)
                    ]
                    ()
        , test "the You dialog is a labelled modal with doors" <|
            \_ ->
                render (step (NavSelect Nav.You) inRoom)
                    |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-dialog") ]
                    |> Expect.all
                        [ Query.has [ Selector.attribute (Attr.attribute "role" "dialog"), Selector.attribute (Attr.attribute "aria-labelledby" "you-title") ]
                        , Query.find [ Selector.attribute (Attr.attribute "aria-label" "Close You") ] >> Event.simulate Event.click >> Event.expect YouClose
                        , Query.find [ Selector.attribute (Attr.attribute "data-testid" "you-connection") ] >> Event.simulate Event.click >> Event.expect (YouThen ConnectionDialogOpen)
                        ]
        , test "a signed-in You offers account settings" <|
            \_ ->
                render { inRoom | youOpen = True, accountName = Just "alice" }
                    |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "account-open") ]
                    |> Event.simulate Event.click
                    |> Event.expect (YouThen (SetAccountOpen True))
        , test "the channel map is untouched by navigation" <|
            \_ -> Expect.equal (Dict.keys inRoom.channels) (Dict.keys (step (NavSelect Nav.Home) inRoom).channels)
        ]
