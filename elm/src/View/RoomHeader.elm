module View.RoomHeader exposing (conversationShown, roomHeader)

{-| v3/room-header — the conversation header.

One row above the transcript: the room glyph and name, a summary line
(member count and the one-line topic) that opens the room details, a
facepile on wide screens, and the conversation tools (Members, Search,
Pins, Media) that used to crowd the top bar.

The details panel holds what used to sit loose above the transcript:
the full topic (editable by room operators), Follow, the named-topic
tools, and the history tools (catch up, fill gaps) with their
explanations. It is always in the DOM (`hidden` while closed), so the
tools keep one home and one set of names.

On phones the top bar already names the page, so the header drops the
name and keeps the summary and the tools on one row.

-}

import App exposing (Model, Msg(..))
import Avatar
import Community
import Dict
import FirstHour
import Html exposing (Html, a, button, div, form, h2, header, input, label, li, ol, p, section, span, text)
import Html.Attributes exposing (attribute, class, classList, disabled, for, hidden, href, id, name, required, type_, value)
import Html.Events exposing (custom, onClick, onInput, onSubmit, preventDefaultOn)
import HistoryPolicy
import Ircx
import Json.Decode as Decode
import Media
import RoomPolicy
import RoomEvent
import Nav
import Set
import View.Thread


{-| A conversation is on screen (not Home, not the calls hub). On
phones the collection page can still cover it; CSS handles that. -}
conversationShown : Model -> Bool
conversationShown model =
    not model.callsOpen && Nav.isCollection model.navSection && model.activeChannel /= Nothing


roomHeader : Model -> Html Msg
roomHeader model =
    case model.activeChannel |> Maybe.andThen (\name -> Dict.get (App.ircCaseKey model name) model.channels) of
        Nothing ->
            text ""

        Just channel ->
            if not (conversationShown model) then
                text ""

            else
                let
                    isRoom =
                        App.isChannelName model channel.name

                    memberCount =
                        Dict.size channel.members

                    countLabel =
                        String.fromInt memberCount
                            ++ (if memberCount == 1 then
                                    " member"

                                else
                                    " members"
                               )

                    topicLine =
                        if not isRoom then
                            "Direct message"

                        else if String.isEmpty (String.trim channel.topic) then
                            "No topic yet"

                        else
                            channel.topic
                in
                header
                    [ class "onyx-room-head"
                    , classList [ ( "onyx-room-head--open", model.roomDetailsOpen ) ]
                    , attribute "aria-label" ("About " ++ channel.name)
                    ]
                    [ div [ class "onyx-room-bar" ]
                        [ div [ class "onyx-room-id" ]
                            [ if isRoom then
                                span [ class "onyx-room-glyph", attribute "aria-hidden" "true" ] [ text "#" ]

                              else
                                span [ class "onyx-room-avatar", attribute "aria-hidden" "true" ]
                                    [ Avatar.view { name = channel.name, owner = False, size = Avatar.Sm, extraClass = "", hidden = True } ]
                            , div [ class "onyx-room-titles" ]
                                [ h2 [ class "onyx-room-name" ] [ text (roomTitle channel.name) ]
                                , button
                                    [ type_ "button"
                                    , class "onyx-room-summary"
                                    , id "room-details-toggle"
                                    , attribute "aria-expanded" (boolString model.roomDetailsOpen)
                                    , attribute "title" "Room details"
                                    , onClick RoomDetailsToggle
                                    ]
                                    ((if isRoom then
                                        [ span [ class "onyx-room-count" ] [ text countLabel ]
                                        , span [ class "onyx-room-sep", attribute "aria-hidden" "true" ] [ text "·" ]
                                        ]

                                      else
                                        []
                                     )
                                        ++ [ span
                                                [ classList
                                                    [ ( "onyx-room-topic", True )
                                                    , ( "onyx-room-topic--empty", isRoom && String.isEmpty (String.trim channel.topic) )
                                                    ]
                                                ]
                                                [ text topicLine ]
                                           , span [ class "sr-only" ] [ text " — room details" ]
                                           , span [ class "onyx-room-chevron", attribute "aria-hidden" "true" ] [ text "▾" ]
                                           ]
                                    )
                                ]
                            ]
                        , tools model isRoom
                        ]
                    , details model channel isRoom
                    , if isRoom && FirstHour.coachTip model.firstHourSeen model.firstHourHandoff FirstHour.Room /= Nothing then
                        welcome model channel True

                      else
                        text ""
                    ]


welcome : Model -> App.Channel -> Bool -> Html Msg
welcome model channel dismissible =
    let
        description =
            if not (String.isEmpty (String.trim channel.topic)) then
                channel.topic

            else if String.toLower channel.name == Community.mainRoom then
                Community.mainRoomDescription

            else
                "Introduce yourself when you’re ready. Your message will be visible to people in this room."

        pinned =
            App.channelPins model channel.name
    in
    div [ class "onyx-room-welcome", attribute "data-testid" "room-welcome" ]
        [ h3Label ("Welcome to " ++ channel.name)
        , p [] [ text description ]
        , div [ class "onyx-room-welcome-actions" ]
            [ if List.isEmpty pinned then
                text ""

              else
                button [ type_ "button", onClick PinnedMessagesOpen ] [ text "Read pinned messages" ]
            , if dismissible then
                button [ type_ "button", onClick FirstHourDismiss ] [ text "Dismiss welcome" ]

              else
                text ""
            ]
        ]


{-| Long names stay whole in the DOM; CSS ellipsizes them. -}
roomTitle : String -> String
roomTitle name =
    name


tools : Model -> Bool -> Html Msg
tools model isRoom =
    div
        [ class "onyx-room-tools onyx-topbar-tools"
        , attribute "role" "group"
        , attribute "aria-label" "Conversation tools"
        , attribute "data-more-open" (boolString model.roomToolsOpen)
        , if model.roomToolsOpen then
            custom "keydown" (Decode.map (\m -> { message = m, stopPropagation = True, preventDefault = True }) (keyDecoder "Escape" RoomToolsToggle))

          else
            class ""
        ]
        [ if isRoom then
            let
                encryptedRoom =
                    case model.activeChannel of
                        Just ch ->
                            Dict.get (Ircx.channelPropertyKey ch) model.props.channelProps
                                |> Maybe.andThen (Dict.get "encryption-policy")
                                |> Maybe.map ((==) "required")
                                |> Maybe.withDefault False

                        Nothing ->
                            False
            in
            span [ class "onyx-room-status-pills" ]
                [ if encryptedRoom then
                    span [ class "onyx-room-e2ee-pill", attribute "title" "End-to-end encrypted room", attribute "aria-label" "End-to-end encrypted room" ]
                        [ span [ class "onyx-icon", attribute "data-icon" "lock", attribute "aria-hidden" "true" ] []
                        , text "Encrypted"
                        ]

                  else
                    text ""
                , callButton model
                ]

          else
            let
                encryptedDm =
                    case model.activeChannel of
                        Just target ->
                            App.vaultPrivacyFor model target == App.DmPrivacyEncrypted

                        Nothing ->
                            False
            in
            if encryptedDm then
                span [ class "onyx-room-status-pills" ]
                    [ span [ class "onyx-room-e2ee-pill", attribute "title" "End-to-end encrypted direct message", attribute "aria-label" "End-to-end encrypted direct message" ]
                        [ span [ class "onyx-icon", attribute "data-icon" "lock", attribute "aria-hidden" "true" ] []
                        , text "Encrypted"
                        ]
                    , callButton model
                    ]

            else
                span [ class "onyx-room-status-pills" ] [ callButton model ]
        , button
            [ type_ "button"
            , id "onyx-message-search-trigger"
            , class "onyx-search-toggle onyx-convo-tool"
            , classList [ ( "onyx-search-toggle-open", model.searchOpen ) ]
            , attribute "aria-pressed" (boolString model.searchOpen)
            , attribute "aria-label" "Search"
            , attribute "title" "Search messages"
            , onClick SearchOpen
            ]
            [ icon "search", span [ class "onyx-tool-label" ] [ text "Search" ] ]
        , if isRoom then
            button
                [ class "onyx-client-panel-toggle onyx-convo-tool"
                , type_ "button"
                , id "room-members-toggle"
                , attribute "aria-controls" "client-members"
                , attribute "aria-expanded" (boolString model.clientMembersOpen)
                , attribute "aria-label" "Members"
                , attribute "title" "Members"
                , onClick ToggleClientMembers
                ]
                [ icon "members", span [ class "onyx-tool-label" ] [ text "Members" ] ]

          else
            text ""
        , -- Phones fold the less-used tools behind one button; wider
          -- screens show them inline (this button is hidden there).
          button
            [ type_ "button"
            , class "onyx-room-more-toggle onyx-convo-tool"
            , id "room-tools-more"
            , attribute "aria-expanded" (boolString model.roomToolsOpen)
            , attribute "aria-controls" "room-tools-more-list"
            , attribute "aria-label" "More conversation tools"
            , onClick RoomToolsToggle
            ]
            [ icon "more" ]
        , div [ class "onyx-room-more", id "room-tools-more-list" ]
            [ case ( isRoom, model.activeChannel ) of
                ( True, Just ch ) ->
                    let
                        isStarred =
                            Set.member (String.toLower ch) model.starredChannels || Set.member ch model.starredChannels
                    in
                    button
                        [ type_ "button"
                        , class "onyx-room-star onyx-convo-tool"
                        , attribute "data-testid" "room-star-toggle"
                        , attribute "aria-pressed" (boolString isStarred)
                        , attribute "aria-label" (if isStarred then "Remove room from favorites" else "Star room as favorite")
                        , attribute "title" (if isStarred then "Unstar room" else "Star room")
                        , onClick (App.RoomStarToggle ch)
                        ]
                        [ span [ class "onyx-icon", attribute "data-icon" "star", attribute "aria-hidden" "true" ] []
                        , span [ class "onyx-tool-label" ] [ text (if isStarred then "Unstar" else "Star") ]
                        ]

                _ ->
                    text ""
            , pinsToggle model
            , mediaToggle model
            ]
        ]


{-| Start or join this room's voice call, or leave it while you're in it.
The join button carries the `data-onyx-media-capture` hook: ports.js asks for
the microphone inside this click (browsers require a user gesture) and the
runtime then joins the call. Calls need a signed-in account and a live
connection. -}
callButton : Model -> Html Msg
callButton model =
    let
        room =
            Maybe.withDefault "" model.activeChannel

        inThisCall =
            model.calls.lifecycle /= Media.Idle
                && Maybe.map (App.ircCaseKey model) model.calls.channel == Just (App.ircCaseKey model room)

        inOtherCall =
            model.calls.lifecycle /= Media.Idle && not inThisCall

        signedIn =
            model.accountName /= Nothing

        live =
            model.connection == App.Live

        joined =
            not (App.isChannelName model room) || App.selfInRoom model room
    in
    if inThisCall then
        button
            [ type_ "button"
            , class "onyx-call-toggle onyx-call-toggle--leave onyx-convo-tool"
            , attribute "aria-label" "Leave call"
            , attribute "title" "Leave call"
            , onClick CallLeave
            ]
            [ icon "call-end", span [ class "onyx-tool-label" ] [ text "Leave call" ] ]

    else if not signedIn then
        -- Calls are end-to-end encrypted, and the encryption keys belong
        -- to an account, so a guest is taken to Sign in instead.
        button
            [ type_ "button"
            , class "onyx-call-toggle onyx-convo-tool"
            , attribute "aria-label" "Sign in to join voice calls"
            , attribute "title" "Calls are end-to-end encrypted. Sign in to join."
            , onClick ConnectionSignInOpen
            ]
            [ icon "call", span [ class "onyx-tool-label" ] [ text "Call" ] ]

    else
        button
            [ type_ "button"
            , class "onyx-call-toggle onyx-convo-tool"
            , attribute "data-onyx-media-capture" "voice"
            , attribute "data-onyx-media-conversation" room
            , attribute "aria-label" ("Voice call in " ++ room)
            , attribute "title"
                (if not live then
                    "Calls need a connection"

                 else if not joined then
                    "Join the room to start or join its call"

                 else if inOtherCall then
                    "Leave your current call first"

                 else
                    "Start or join the voice call"
                )
            , disabled (not live || String.isEmpty room || not joined || inOtherCall)
            ]
            [ icon "call", span [ class "onyx-tool-label" ] [ text "Call" ] ]


{-| Pinned-messages toggle (channel-gated, labelled with the live pin
count). -}
pinsToggle : Model -> Html Msg
pinsToggle model =
    let
        count =
            case model.activeChannel of
                Nothing ->
                    0

                Just channel ->
                    List.length (App.channelPins model channel)

        -- The accessible name starts with the visible "Pins" so voice
        -- control ("click Pins") matches (WCAG 2.5.3 label in name).
        label =
            if count > 0 then
                "Pins, " ++ String.fromInt count ++ " pinned message" ++ (if count == 1 then "" else "s")

            else
                "Pins"
    in
    button
        [ type_ "button"
        , class "onyx-pins-toggle onyx-convo-tool"
        , classList [ ( "onyx-pins-toggle-open", model.showPinnedMessages ) ]
        , attribute "aria-pressed" (boolString model.showPinnedMessages)
        , attribute "aria-label" label
        , attribute "title" label
        , attribute "data-testid" "ribbon-pins"
        , disabled (model.activeChannel == Nothing)
        , onClick PinnedMessagesOpen
        ]
        ([ icon "pin", span [ class "onyx-tool-label" ] [ text "Pins" ] ]
            ++ (if count > 0 then
                    [ span [ class "onyx-tool-count", attribute "aria-hidden" "true" ] [ text (String.fromInt count) ] ]

                else
                    []
               )
        )


{-| Conversation-media toggle (labelled for the active conversation). -}
mediaToggle : Model -> Html Msg
mediaToggle model =
    let
        label =
            case model.activeChannel of
                Nothing ->
                    "Media: pictures, files, and links"

                Just channel ->
                    "Media: pictures, files, and links for " ++ channel
    in
    button
        [ type_ "button"
        , class "onyx-media-toggle onyx-convo-tool"
        , classList [ ( "onyx-media-toggle-open", model.mediaIndexOpen ) ]
        , attribute "aria-pressed" (boolString model.mediaIndexOpen)
        , attribute "aria-label" label
        , attribute "title" "Pictures, files, and links"
        , attribute "data-testid" "ribbon-room-media"
        , disabled (model.activeChannel == Nothing)
        , onClick MediaIndexOpen
        ]
        [ icon "media", span [ class "onyx-tool-label" ] [ text "Media" ] ]


details : Model -> App.Channel -> Bool -> Html Msg
details model channel isRoom =
    let
        key =
            Ircx.channelPropertyKey channel.name

        hasHistory =
            List.any (\cap -> cap == "chathistory" || cap == "draft/chathistory") model.caps

        hasEphemeralPolicy =
            Dict.get key model.props.channelProps
                |> Maybe.andThen (Dict.get "EPHEMERAL")
                |> (/=) Nothing

        busy =
            Set.member (App.ircCaseKey model channel.name) model.historyLoading

        offline =
            model.connection /= App.Live
    in
    section
        [ class "onyx-room-details"
        , id "room-details"
        , attribute "aria-label" ("Room details for " ++ channel.name)
        , hidden (not model.roomDetailsOpen)
        , custom "keydown" (Decode.map (\m -> { message = m, stopPropagation = True, preventDefault = True }) escapeDecoder)
        ]
        [ if isRoom then
            div []
                [ topicBlock model channel
                , if model.roomDetailsOpen then
                    roomHosting model channel

                  else
                    text ""
                , if model.roomDetailsOpen && (String.toLower channel.name == Community.mainRoom || not (List.isEmpty (App.channelPins model channel.name))) then
                    welcome model channel False

                  else
                    text ""
                ]

          else
            text ""
        , if model.roomDetailsOpen && isRoom && not (Dict.isEmpty channel.members) then
            div [ class "onyx-room-section onyx-room-people" ]
                [ h3Label "People here"
                , View.Thread.facepileRow channel
                ]

          else
            text ""
        , if model.roomDetailsOpen && model.prefs.topicTools then
            div [ class "onyx-room-section" ]
                [ h3Label "Conversations"
                , p [ class "onyx-room-hint" ] [ text "Follow the room or a named topic, or start a topic people can reply under." ]
                , View.Thread.topicTools model channel
                ]

          else
            text ""
        , div [ class "onyx-room-section" ]
            [ h3Label "History"
            , -- Without server history the catch-up controls and the generic
              -- "older messages may not be available" line can never help;
              -- the hint below is the only line shown (a room's own
              -- EPHEMERAL policy still shows).
              if hasHistory || hasEphemeralPolicy then
                View.Thread.ephemeralPolicyNotice model channel.name

              else
                text ""
            , if hasHistory then
                View.Thread.retentionScopeNotice model channel.name

              else
                text ""
            , if hasHistory then
                div [ class "history-catch-up", attribute "role" "group", attribute "aria-label" "History catch-up" ]
                    [ button [ type_ "button", onClick ThreadCatchUp, disabled (offline || busy) ] [ text "Check for newer messages" ]
                    , button [ type_ "button", onClick ThreadFillGaps, disabled (offline || busy || List.length channel.messages < 2) ] [ text "Fill gaps in history" ]
                    ]

              else
                text ""
            , p [ class "onyx-room-hint" ]
                [ text
                    (if not hasHistory then
                        "This server does not offer message history."

                     else
                        "Catch up fetches anything newer than the latest message here. Filling gaps re-requests the span between the oldest and newest loaded messages — server paging can leave gaps when messages share a timestamp."
                    )
                ]
            ]
        , if isRoom && model.isupport.ircx && App.selfInRoom model channel.name then
            policyBlock model channel.name

          else
            text ""
        , div [ class "onyx-room-details-foot" ]
            [ button [ type_ "button", class "onyx-room-details-close", onClick RoomDetailsClose ] [ text "Done" ] ]
        ]


roomHosting : Model -> App.Channel -> Html Msg
roomHosting model channel =
    let
        canHost =
            App.isChannelOp model channel.name

        canPublish =
            canHost && model.connection == App.Live && model.isupport.ircx

        event =
            Dict.get (Ircx.channelPropertyKey channel.name) model.props.channelProps
                |> Maybe.andThen (Dict.get RoomEvent.propertyKey)
                |> Maybe.andThen (RoomEvent.upcoming model.nowMs App.sanitizeEventTitle)

        inputValue field =
            Decode.at [ "target", "elements", field, "value" ] Decode.string

        submit =
            Decode.map2
                (\utc title -> ( RoomEventPublish { utc = utc, title = title }, True ))
                (inputValue "event-time")
                (inputValue "event-title")
    in
    section [ class "onyx-room-section onyx-room-hosting", attribute "aria-label" "Room hosting" ]
        [ h3Label "Invite people"
        , a [ href (Community.inviteHref channel.name) ] [ text ("Open invite for " ++ channel.name) ]
        , if canHost then
            Html.details [ class "onyx-room-host-checklist" ]
                [ Html.summary [] [ text "Room setup checklist" ]
                , ol []
                    [ li []
                        [ button [ type_ "button", onClick RoomTopicEditStart ]
                            [ text (if String.isEmpty (String.trim channel.topic) then "Set the room’s purpose" else "Review the room’s purpose") ]
                        ]
                    , li []
                        [ button [ type_ "button", onClick ThreadSkipToComposer ] [ text "Write a welcome and house rules" ]
                        , p [ class "onyx-room-hint" ] [ text "Name the hosts who can help and pin the welcome from its message menu." ]
                        ]
                    , li [] [ a [ href (Community.inviteHref channel.name) ] [ text "Open the shareable invite" ] ]
                    ]
                ]

          else
            text ""
        , case event of
            Just upcoming ->
                let
                    start =
                        App.millisToIso (toFloat upcoming.startsAt)

                    url =
                        model.origin ++ Community.inviteHref channel.name
                in
                div []
                    [ h3Label "Upcoming room event"
                    , p [] [ text upcoming.title ]
                    , Html.time [ Html.Attributes.datetime start ] [ text (String.left 16 start |> String.replace "T" " " |> (\time -> time ++ " UTC")) ]
                    , p [] [ text ("Starts at " ++ App.formatRowClock model.zone model.prefs.clock upcoming.startsAt ++ " in your time zone.") ]
                    , a
                        [ href (RoomEvent.calendarHref { room = channel.name, title = upcoming.title, utc = start, invite = url })
                        , Html.Attributes.download "onyx-room-event.ics"
                        ]
                        [ text "Add to your calendar" ]
                    ]

            Nothing ->
                text ""
        , if canPublish then
            Html.details []
                [ Html.summary [] [ text "Plan a room event" ]
                , form [ class "onyx-room-event-form", preventDefaultOn "submit" submit ]
                    [ label [] [ text "Event name", input [ name "event-title", type_ "text", required True, Html.Attributes.maxlength App.maxEventTitleChars ] [] ]
                    , label [] [ text "Start time (UTC, YYYY-MM-DD HH:MM)", input [ name "event-time", type_ "datetime-local", required True ] [] ]
                    , button [ type_ "submit" ] [ text "Publish event" ]
                    , if event /= Nothing then
                        button [ type_ "button", onClick RoomEventCancel ] [ text "Cancel event" ]

                      else
                        text ""
                    ]
                ]

          else
            text ""
        ]


policyBlock : Model -> String -> Html Msg
policyBlock model room =
    let
        key =
            Ircx.channelPropertyKey room

        props =
            Dict.get key model.props.channelProps |> Maybe.withDefault Dict.empty

        history =
            HistoryPolicy.parseHistoryPolicy (Dict.get HistoryPolicy.historyPolicyProp props)

        canEdit =
            App.canEditRoomPolicy model room

        pressed change active caption =
            button
                [ type_ "button"
                , attribute "aria-pressed" (boolString active)
                , disabled (not canEdit)
                , onClick (RoomPolicyChanged room change)
                ]
                [ text caption ]
    in
    div [ class "onyx-room-section" ]
        ([ h3Label "Room policies" ]
            ++ (if App.roomPolicyReady model room then
                    [ p [ class "onyx-room-hint" ] [ text ("Server history access — " ++ RoomPolicy.historyLabel history ++ ".") ]
                    , if App.isChannelOp model room then
                        div [ class "history-catch-up", attribute "role" "group", attribute "aria-label" "Server history access" ]
                            (List.map
                                (\choice -> pressed (RoomPolicy.HistoryAccess choice) (choice == history) (RoomPolicy.historyLabel choice))
                                RoomPolicy.historyOptions
                            )

                      else
                        text ""
                    , p [ class "onyx-room-hint" ] [ text (RoomPolicy.aiSummary props) ]
                    , if App.isChannelOp model room then
                        div [ class "history-catch-up", attribute "role" "group", attribute "aria-label" "Room AI consent flags" ]
                            (List.map
                                (\flag ->
                                    let
                                        enabled =
                                            RoomPolicy.flagEnabled props flag
                                    in
                                    pressed (RoomPolicy.AiConsent flag (not enabled)) enabled (RoomPolicy.flagLabel flag)
                                )
                                RoomPolicy.aiFlags
                            )

                      else
                        text ""
                    , if model.roomPolicyWrite /= Nothing then
                        p [ class "onyx-room-hint", attribute "role" "status" ] [ text "Waiting for the server to confirm the policy change." ]

                      else
                        text ""
                    ]

                else
                    [ p [ class "onyx-room-hint" ] [ text "Room policies are unavailable until the server reports them." ] ]
               )
        )


topicBlock : Model -> App.Channel -> Html Msg
topicBlock model channel =
    let
        canEdit =
            App.isChannelOp model channel.name

        topic =
            String.trim channel.topic
    in
    div [ class "onyx-room-section onyx-room-topic-block" ]
        [ h3Label "Topic"
        , case model.roomTopicDraft of
            Just draft ->
                form [ class "onyx-room-topic-form", onSubmit RoomTopicEditSubmit ]
                    [ label [ class "sr-only", for "room-topic-input" ] [ text ("Topic for " ++ channel.name) ]
                    , input
                        [ id "room-topic-input"
                        , class "onyx-room-topic-input"
                        , value draft
                        , attribute "maxlength" (String.fromInt App.maxRoomTopicChars)
                        , attribute "autocomplete" "off"
                        , onInput RoomTopicEditInput
                        ]
                        []
                    , div [ class "onyx-room-topic-actions" ]
                        [ button [ type_ "submit", class "onyx-room-primary", disabled (model.connection /= App.Live) ] [ text "Save topic" ]
                        , button [ type_ "button", onClick RoomTopicEditCancel ] [ text "Cancel" ]
                        ]
                    ]

            Nothing ->
                div [ class "onyx-room-topic-view" ]
                    [ p
                        [ classList [ ( "onyx-room-topic-full", True ), ( "onyx-room-topic--empty", String.isEmpty topic ) ] ]
                        [ text
                            (if String.isEmpty topic then
                                "No topic set."

                             else
                                topic
                            )
                        ]
                    , if canEdit then
                        button [ type_ "button", id "room-topic-edit", class "onyx-room-topic-edit", onClick RoomTopicEditStart ]
                            [ text
                                (if String.isEmpty topic then
                                    "Set topic"

                                 else
                                    "Edit topic"
                                )
                            ]

                      else
                        text ""
                    ]
        ]


h3Label : String -> Html Msg
h3Label title =
    Html.h3 [ class "onyx-room-section-title" ] [ text title ]


icon : String -> Html Msg
icon name =
    span [ class "onyx-icon", attribute "data-icon" name, attribute "aria-hidden" "true" ] []


boolString : Bool -> String
boolString on =
    if on then
        "true"

    else
        "false"


keyDecoder : String -> Msg -> Decode.Decoder Msg
keyDecoder wanted msg =
    Decode.field "key" Decode.string
        |> Decode.andThen
            (\key ->
                if key == wanted then
                    Decode.succeed msg

                else
                    Decode.fail "other key"
            )


escapeDecoder : Decode.Decoder Msg
escapeDecoder =
    Decode.field "key" Decode.string
        |> Decode.andThen
            (\key ->
                if key == "Escape" then
                    Decode.succeed RoomDetailsClose

                else
                    Decode.fail "not escape"
            )
