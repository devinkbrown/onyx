module View.Thread exposing (ephemeralPolicyNotice, facepileRow, messageMenuLayer, reactionPickerLayer, retentionScopeNotice, thread, topicTools, unreadJump)

{-| Message thread: welcome / empty / live states for the active
channel, newest last.
-}

import App exposing (Model, Msg(..))
import Avatar
import Dict
import Emoji
import Facepile
import Topic
import Html exposing (Html, a, article, audio, button, div, h2, h3, img, input, label, li, p, section, small, span, strong, text, time, video)
import Html.Keyed as Keyed
import Html.Lazy as Lazy
import Html.Attributes exposing (attribute, class, classList, controls, datetime, disabled, for, href, id, placeholder, preload, rel, src, style, tabindex, target, type_, value)
import Html.Events exposing (on, onClick, onInput, onSubmit)
import Ircx
import MessageFormat
import MessageWindow
import Nav
import Json.Decode as Decode
import Set exposing (Set)
import Prefs
import Time
import Translate
import Upload
import Url


{- Keep keyed children scoped to their conversation, and give the divider and
   message siblings distinct slots for each `ChatMessage.id`. -}
threadChildKey : String -> String -> Int -> String
threadChildKey target slot messageId =
    String.fromInt (String.length target)
        ++ ":"
        ++ target
        ++ ":"
        ++ slot
        ++ ":"
        ++ String.fromInt messageId


unreadJump : Model -> Html Msg
unreadJump model =
    let
        activeUnread =
            model.activeChannel
                |> Maybe.andThen
                    (\target ->
                        let
                            key =
                                App.ircCaseKey model target
                        in
                        Dict.get key model.channels
                            |> Maybe.map (\channel -> not (List.isEmpty channel.messages) && Dict.member key model.viewUnreadDividerId)
                    )
    in
    if activeUnread == Just True then
        div [ class "onyx-unread-jump-wrap" ]
            [ button
                [ type_ "button"
                , class "onyx-unread-jump"
                , attribute "data-testid" "unread-jump"
                , attribute "aria-label" "Jump to new messages"
                , onClick App.ThreadJumpUnread
                ]
                [ span [ class "onyx-icon", attribute "data-icon" "up", attribute "aria-hidden" "true" ] []
                , text "New messages"
                ]
            ]

    else
        text ""


thread : Model -> Html Msg
thread model =
    section [ class "onyx-thread-pane", attribute "aria-label" "Conversation", attribute "data-conversation" (Maybe.withDefault "" model.activeChannel |> String.toLower), attribute "data-loaded-message-count" (String.fromInt (loadedMessageCount model)) ]
        [ case model.activeChannel of
            Nothing ->
                div [ class "onyx-empty" ]
                    [ h2 [] [ text (if model.navSection == Nav.Messages then "Choose a direct message" else "Choose a room") ] ]

            Just name ->
                case Dict.get (App.ircCaseKey model name) model.channels of
                    Nothing ->
                        div [ class "onyx-empty" ] [ p [] [ text "Choose a conversation." ] ]

                    Just channel ->
                        if List.isEmpty channel.messages then
                            emptyConversation model channel

                        else
                            let
                                conversationKey =
                                    String.toLower channel.name

                                newestFirst =
                                    App.threadNewestVisibleRows model channel

                                win =
                                    App.threadWindowForNewestRows model newestFirst

                                { rows, predecessor } =
                                    MessageWindow.sliceNewest win newestFirst

                                dividerId =
                                    Dict.get (App.ircCaseKey model channel.name) model.viewUnreadDividerId

                                replies =
                                    if List.any (\msg -> msg.replyTo /= Nothing) channel.messages then
                                        replyCounts channel.messages

                                    else
                                        Dict.empty

                                dayLabels =
                                    dayDividerLabels model predecessor rows

                                searchId =
                                    App.searchActiveId model

                                ( topicFilters, topicForum ) =
                                    topicNavigation model channel
                            in
                            div [ class "onyx-transcript" ]
                                [ skipToComposer
                                , topicFilters
                                , topicForum
                                , if List.isEmpty newestFirst then
                                    p [ class "onyx-filter-empty", attribute "role" "status" ]
                                        [ text "No messages match this view. Show all topics or expand hidden senders to continue." ]
                                  else
                                    text ""
                                , if win.hiddenBefore > 0 || (not (App.isHistoryExhausted model channel.name) && List.any (\cap -> cap == "chathistory" || cap == "draft/chathistory") model.caps) then
                                    div [ class "onyx-earlier" ]
                                        [ button
                                            [ class "onyx-earlier-button"
                                            , onClick App.ThreadShowEarlier
                                            , disabled (Set.member (App.ircCaseKey model channel.name) model.historyLoading || (win.hiddenBefore == 0 && model.connection /= App.Live))
                                            , attribute "aria-label"
                                                (if win.hiddenBefore > 0 then "Show earlier messages (" ++ String.fromInt win.hiddenBefore ++ " not shown)" else "Load older messages from the network")
                                            ]
                                            [ text
                                                (if Set.member (App.ircCaseKey model channel.name) model.historyLoading then "Loading history…" else if win.hiddenBefore > 0 then "Show earlier messages " else if model.connection /= App.Live then "Reconnect to load older messages" else "Load older messages")
                                            , if win.hiddenBefore > 0 then span [ class "onyx-earlier-count" ] [ text (String.fromInt win.hiddenBefore) ] else text ""
                                            ]
                                        ]

                                  else if App.isHistoryExhausted model channel.name then
                                    div [ class "onyx-intro", attribute "data-testid" "channel-intro" ]
                                        [ p [ class "onyx-intro-text" ] [ text "No earlier messages to show." ]
                                        ]

                                  else
                                    text ""
                                , Keyed.ul [ class "onyx-thread", attribute "aria-label" ("Messages in " ++ channel.name), Html.Events.preventDefaultOn "contextmenu" (rowMenuDecoder channel.name) ]
                                    (List.concatMap
                                        (\( ( prev, m ), label ) ->
                                            dividersAbove conversationKey dividerId label m
                                                ++ [ ( threadChildKey conversationKey "message" m.id
                                                     , messageRow model channel.name searchId prev replies m
                                                     )
                                                   ]
                                        )
                                        (List.map2 Tuple.pair
                                            (List.map2 Tuple.pair (Nothing :: List.map Just rows) rows)
                                            dayLabels
                                        )
                                    )
                                , -- Always mounted (an empty polite status), so the
                                  -- first "is typing" is announced instead of being
                                  -- inserted together with its live region.
                                  div [ class "onyx-typing", attribute "role" "status", attribute "aria-live" "polite", attribute "data-testid" "typing-status" ]
                                    (case App.typingLine model channel.name of
                                        Nothing ->
                                            []

                                        Just line ->
                                            [ text line ]
                                    )
                                , if win.hiddenAfter > 0 then
                                    div [ class "onyx-latest" ]
                                        [ button
                                            [ class "onyx-latest-button"
                                            , onClick App.ThreadShowLatest
                                            , attribute "aria-label" "Back to latest messages"
                                            ]
                                            [ text "Back to latest" ]
                                        ]

                                  else
                                    text ""
                                ]
        , incomingAnnouncer model
        , mediaLightboxDialog model
        , threadPanelDialog model
        ]


{-| Keyboard skip link above the transcript: every row carries its own
tab stops (sender, actions), so one hop jumps past them to the message
field. A button, not an `a href="#…"`, so the application's link
interception never turns it into a navigation. -}
skipToComposer : Html Msg
skipToComposer =
    button
        [ type_ "button"
        , class "onyx-skip-composer"
        , attribute "data-testid" "skip-to-composer"
        , onClick App.ThreadSkipToComposer
        ]
        [ text "Skip to message composer" ]


{-| How recent an incoming row must be to be announced: older rows are
history (backfill, a fresh join's replay), never news. -}
announceWindowMs : Float
announceWindowMs =
    120000


{-| Longest announcement (sender plus body) the live region reads. -}
announceMaxChars : Int
announceMaxChars =
    160


{-| The newest message from someone else in the active conversation,
as the polite announcement text ("nick: body"), or "" when there is
nothing to announce: own echoes, pending rows, system events,
withdrawn or ignored rows, and anything older than the announce
window stay silent. Derived from the model, so a re-render with the
same newest row leaves the text (and the screen reader) alone, and
history prepends never change it. Edited rows stay silent so an edit
to the newest row is not read out as a new message; nothing is
announced until the clock has ticked once. -}
incomingAnnouncement : Model -> String
incomingAnnouncement model =
    case model.activeChannel |> Maybe.andThen (\name -> Dict.get (App.ircCaseKey model name) model.channels) of
        Nothing ->
            ""

        Just channel ->
            case List.head (App.threadNewestVisibleRows model channel) of
                Nothing ->
                    ""

                Just m ->
                    let
                        sender =
                            String.toLower (String.trim m.from)

                        recent =
                            -- No clock yet (before the first Tick) means a
                            -- restored conversation is replaying: stay silent.
                            model.nowMs > 0 && toFloat m.at >= model.nowMs - announceWindowMs

                        silent =
                            isSystemRow m
                                || sender == String.toLower model.ourNick
                                || String.isEmpty sender
                                || m.pending
                                || m.outboxId /= Nothing
                                || m.deleted
                                || m.redacted
                                || m.edited
                                || Set.member sender model.ignoredUsers
                                || Set.member sender model.collapsedNicks
                                || not recent
                    in
                    if silent then
                        ""

                    else
                        let
                            full =
                                m.from ++ ": " ++ String.trim (App.displayBody m)
                        in
                        if String.length full > announceMaxChars then
                            String.left (announceMaxChars - 1) full ++ "…"

                        else
                            full


{-| Visually hidden polite status for incoming messages. Keyed by the
conversation so switching rooms mounts a fresh region (whose initial
text is not read) instead of announcing the other room's last row. -}
incomingAnnouncer : Model -> Html Msg
incomingAnnouncer model =
    Keyed.node "div"
        [ class "onyx-announcer-host" ]
        [ ( "announce:" ++ String.toLower (Maybe.withDefault "" model.activeChannel)
          , div
                [ class "sr-only onyx-incoming-announcer"
                , attribute "role" "status"
                , attribute "aria-live" "polite"
                , attribute "aria-atomic" "true"
                , attribute "data-testid" "incoming-announcer"
                ]
                (case incomingAnnouncement model of
                    "" ->
                        []

                    line ->
                        [ text line ]
                )
          )
        ]


{-| A conversation with nothing in it yet: who it is with, and what to
do next. -}
emptyConversation : Model -> App.Channel -> Html Msg
emptyConversation model channel =
    let
        isRoom =
            App.isChannelName model channel.name
    in
    div [ class "onyx-empty onyx-empty-conversation" ]
        [ p []
            [ text
                (if isRoom then
                    "This is the start of " ++ channel.name ++ ". No messages yet. Say hello."

                 else
                    "This is the start of your conversation with " ++ channel.name ++ ". No messages yet. Say hello."
                )
            ]
        , if model.connection /= App.Live then
            p [ class "onyx-empty-small" ] [ text "You are offline. Messages you write now are queued on this device." ]

          else
            text ""
        ]


introGlyph : Model -> String -> String
introGlyph model name =
    if App.isChannelName model name then
        "#"

    else
        String.toUpper (String.left 1 name)


ephemeralPolicyNotice : Model -> String -> Html Msg
ephemeralPolicyNotice model conversationId =
    if not (App.isChannelName model conversationId) then
        text ""

    else
        let
            value =
                Dict.get (Ircx.channelPropertyKey conversationId) model.props.channelProps
                    |> Maybe.andThen (Dict.get "EPHEMERAL")
        in
        case value of
            Nothing ->
                div [ class "onyx-history-policy", attribute "role" "note" ]
                    [ small [] [ text "Older messages may not be available from the server." ] ]

            Just seconds ->
                div [ class "onyx-history-policy", attribute "role" "note" ]
                    [ small []
                        [ text
                            (if seconds == "0" then
                                "This room does not keep history on the server. Messages stay only on the devices that received them."

                             else
                                "This room keeps server history for " ++ seconds ++ " seconds. Messages people already received stay on their devices."
                            )
                        ]
                    ]


retentionScopeNotice : Model -> String -> Html Msg
retentionScopeNotice model conversationId =
    case Dict.get (App.ircCaseKey model conversationId) model.retentionReadScopes of
        Just scope ->
            case ( scope.kind, scope.lastSyncMs ) of
                ( "cached", Just lastSyncMs ) ->
                    div [ class "onyx-history-policy", attribute "role" "status" ]
                        [ small []
                            [ text
                                ("Cached history · last synchronized "
                                    ++ App.formatRowClock model.zone model.prefs.clock (round lastSyncMs)
                                )
                            ]
                        ]

                ( "unknown", _ ) ->
                    div [ class "onyx-history-policy", attribute "role" "note" ]
                        [ small [] [ text "Some older messages saved on this device are not shown." ] ]

                _ ->
                    text ""

        Nothing ->
            text ""


loadedMessageCount : Model -> Int
loadedMessageCount model =
    model.activeChannel
        |> Maybe.andThen (\name -> Dict.get (App.ircCaseKey model name) model.channels)
        |> Maybe.map (.messages >> List.length)
        |> Maybe.withDefault 0


{-| Replies affordance for messages with children (mirroring
`ThreadIndicator`: offered wherever the row keeps its actions —
full and continuation rows alike, never system rows).
-}
replyCounts : List App.ChatMessage -> Dict.Dict String Int
replyCounts =
    List.foldl
        (\message counts ->
            case message.replyTo of
                Just ref ->
                    if String.isEmpty ref.id then
                        counts

                    else
                        Dict.update ref.id (\current -> Just (Maybe.withDefault 0 current + 1)) counts

                Nothing ->
                    counts
        )
        Dict.empty


threadIndicator : String -> Dict.Dict String Int -> App.ChatMessage -> Html Msg
threadIndicator target replies m =
    let
        count =
            m.msgid
                |> Maybe.andThen (\msgid -> Dict.get msgid replies)
                |> Maybe.withDefault 0

        label =
            String.fromInt count ++ (if count == 1 then " reply" else " replies")
    in
    if count > 0 then
        button
            [ type_ "button"
            , class "onyx-thread-indicator"
            , attribute "aria-label" ("Open thread for message " ++ String.fromInt m.id ++ ", " ++ label)
            , onClick (App.ThreadOpen { channel = target, parentId = m.id })
            ]
            [ span [ attribute "aria-hidden" "true" ] [ text "⌥" ]
            , text label
            ]

    else
        text ""


{-| Replies side panel (mirroring the thread `Sheet` +
`ThreadPanel`: the parent article, the replies log, a Reply arm
for intact parents with a server msgid, and the missing-parent
state; Escape and the backdrop light-dismiss like the other
sheets).
-}
threadPanelDialog : Model -> Html Msg
threadPanelDialog model =
    case model.threadPanel of
        Nothing ->
            text ""

        Just panel ->
            case Dict.get (App.ircCaseKey model panel.channel) model.channels of
                Nothing ->
                    text ""

                Just channel ->
                    let
                        parent =
                            List.filter (\m -> m.id == panel.parentId) channel.messages
                                |> List.head

                        parentMsgid =
                            case parent of
                                Just p ->
                                    p.msgid

                                Nothing ->
                                    Nothing

                        replies =
                            case parentMsgid of
                                Just mid ->
                                    List.filter
                                        (\m ->
                                            case m.replyTo of
                                                Just ref ->
                                                    ref.id == mid

                                                Nothing ->
                                                    False
                                        )
                                        channel.messages
                                        |> List.reverse

                                Nothing ->
                                    []
                    in
                    div [ class "onyx-thread-pop" ]
                        [ div
                            [ class "onyx-thread-backdrop"
                            , onClick App.ThreadClose
                            ]
                            []
                        , div
                            [ class "onyx-thread-sheet"
                            , attribute "role" "dialog"
                            , attribute "aria-modal" "true"
                            , attribute "aria-label" "Thread"
                            , on "keydown" threadEscapeDecoder
                            ]
                            [ div [ class "onyx-thread-head" ]
                                [ h2 [ class "onyx-thread-title" ] [ text "Thread" ]
                                , p [ class "onyx-thread-desc" ] [ text "Replies to this message" ]
                                , button
                                    [ attribute "type" "button"
                                    , class "onyx-thread-close"
                                    , attribute "aria-label" "Close thread"
                                    , onClick App.ThreadClose
                                    ]
                                    [ text "Close" ]
                                ]
                            , case parent of
                                Nothing ->
                                    p [ class "onyx-thread-state onyx-thread-state--missing", attribute "role" "status" ]
                                        [ text "Parent message is not loaded in this transcript." ]

                                Just par ->
                                    div
                                        [ class "onyx-thread-msg"
                                        , attribute "aria-label" ("Thread parent: " ++ App.messageAccessibleLabelFor model par)
                                        ]
                                        [ div [ class "onyx-thread-msg-meta" ]
                                            [ span [ class "onyx-thread-msg-from" ] [ text par.from ]
                                            , time [ datetime (App.millisToIso (toFloat par.at)), attribute "aria-hidden" "true" ]
                                                [ text (App.formatRowClock model.zone model.prefs.clock par.at) ]
                                            , deliveryStatusNote model par
                                            ]
                                        , p [ class "onyx-thread-msg-text" ] [ text (App.displayBody par) ]
                                        , if model.prefs.topicTools && App.isChannelName model channel.name && not (String.isEmpty par.topic) && not (par.deleted || par.redacted) then
                                            let
                                                followed =
                                                    App.topicFollowedFor model channel.name par.topic
                                            in
                                            button
                                                [ type_ "button"
                                                , class "onyx-thread-reply"
                                                , attribute "aria-pressed" (boolToString followed)
                                                , onClick (App.FollowTopicToggle { channel = channel.name, topic = Just par.topic })
                                                ]
                                                [ text (if followed then "Following discussion" else "Follow discussion") ]

                                          else
                                            text ""
                                        , case par.msgid of
                                            Just _ ->
                                                if par.deleted || par.redacted then
                                                    text ""

                                                else
                                                    button
                                                        [ type_ "button"
                                                        , class "onyx-thread-reply"
                                                        , onClick (App.ThreadReplyParent { channel = panel.channel, parentId = panel.parentId })
                                                        ]
                                                        [ text "Reply" ]

                                            Nothing ->
                                                text ""
                                        ]
                            , div [ attribute "role" "log", attribute "aria-label" ("Thread replies to message " ++ String.fromInt panel.parentId) ]
                                [ if List.isEmpty replies then
                                    p [ class "onyx-thread-state", attribute "role" "status" ]
                                        [ text "No replies loaded yet." ]

                                  else
                                    div []
                                        (List.map
                                            (\msg ->
                                                div
                                                    [ class "onyx-thread-msg"
                                                    , attribute "aria-label" ("Thread reply: " ++ App.messageAccessibleLabelFor model msg)
                                                    ]
                                                    [ div [ class "onyx-thread-msg-meta" ]
                                                        [ span [ class "onyx-thread-msg-from" ] [ text msg.from ]
                                                        , time [ datetime (App.millisToIso (toFloat msg.at)), attribute "aria-hidden" "true" ]
                                                            [ text (App.formatRowClock model.zone model.prefs.clock msg.at) ]
                                                        , deliveryStatusNote model msg
                                                        ]
                                                    , p [ class "onyx-thread-msg-text" ] [ text (App.displayBody msg) ]
                                                    ]
                                            )
                                            replies
                                        )
                                ]
                            ]
                        ]


deliveryStatusNote : Model -> App.ChatMessage -> Html Msg
deliveryStatusNote model message =
    if App.isDeliveryUnknown model message then
        span [ class "onyx-pending-note" ] [ text "Delivery outcome unknown" ]

    else if message.pending || message.outboxId /= Nothing then
        span [ class "onyx-pending-note" ] [ text "queued" ]

    else
        text ""


{-| Escape dismisses the thread panel (same IME-yielding shape
as the card decoder). -}
threadEscapeDecoder : Decode.Decoder Msg
threadEscapeDecoder =
    Decode.field "isComposing" Decode.bool
        |> Decode.andThen
            (\composing ->
                if composing then
                    Decode.fail "ime"

                else
                    Decode.field "key" Decode.string
                        |> Decode.andThen
                            (\key ->
                                if key == "Escape" then
                                    Decode.succeed App.ThreadClose

                                else
                                    Decode.fail "not-escape"
                            )
            )


{-| Overlapping avatar stack for the conversation head
(mirroring the ribbon `Facepile`: prioritized faces open the
member card; the popover chrome stays a narrowing).
-}
facepileRow : App.Channel -> Html Msg
facepileRow channel =
    Lazy.lazy2 renderFacepile channel.name channel.members


renderFacepile : String -> Dict.Dict String App.Member -> Html Msg
renderFacepile room members =
    let
        pile =
            Facepile.buildFacepile
                (List.map
                    (\m -> { nick = m.nick, modes = m.modes, away = m.away, lastActiveAt = Nothing })
                    (Dict.values members)
                )
                Nothing
    in
    if pile.total == 0 then
        text ""

    else
        div
            [ class "onyx-facepile"
            , attribute "role" "group"
            , attribute "aria-label" (Facepile.groupLabel pile.total)
            ]
            (List.map (facepileFace room) pile.entries
                ++ (if pile.overflow > 0 then
                        [ span
                            [ class "onyx-facepile-overflow"
                            , attribute "title" (String.fromInt pile.overflow ++ " more")
                            , attribute "aria-label" (String.fromInt pile.overflow ++ " more people in this room")
                            ]
                            [ span [ attribute "aria-hidden" "true" ] [ text ("+" ++ String.fromInt pile.overflow) ] ]
                        ]

                    else
                        []
                   )
            )


{-| Named-conversation filter chips (mirroring
`TopicFilterBar`: an `All` reset plus one chip per available
topic with per-topic unread badges, active states off the
selected label, selection through the validated
`ChannelTopicSelect`; shown only with the topic tools
preference and at least one labelled row).
-}
topicNavigation : Model -> App.Channel -> ( Html Msg, Html Msg )
topicNavigation model channel =
    if not model.prefs.topicTools then
        ( text "", text "" )

    else
        case Topic.summarizeTopics (chronologicalTopicRows channel) of
            [] ->
                ( text "", text "" )

            summaries ->
                let
                    counts =
                        topicUnreadFor model channel
                in
                ( topicFilterBar model channel (List.map .topic summaries) counts
                , forumCards model channel summaries counts
                )


topicFilterBar : Model -> App.Channel -> List String -> Dict.Dict String Int -> Html Msg
topicFilterBar model channel topics counts =
    let
        active =
            App.activeChannelTopic model channel.name
    in
    div [ class "topic-filter-bar", attribute "role" "group", attribute "aria-label" "Topic filters" ]
        (button
            [ type_ "button"
            , classList [ ( "topic-chip", True ), ( "topic-chip--all", True ), ( "is-active", active == Nothing ) ]
            , attribute "aria-pressed" (boolToString (active == Nothing))
            , onClick (App.ChannelTopicSelect { channel = channel.name, topic = Nothing })
            ]
            [ text "All" ]
            :: List.map (topicChip channel.name active counts) topics
        )


{-| Topic tools row (mirroring the `shell-topic-filter` block:
a validated new-topic submit, a pressed-state Forum switch, a
pin switch, and the follow toggle; only the filter bar and the
Forum/pin switches wait for at least one topic — like the
oracle, the create form and the follow toggle render as soon as
the preference is on).
-}
topicTools : Model -> App.Channel -> Html Msg
topicTools model channel =
    if not model.prefs.topicTools then
        text ""

    else
        let
            summaries =
                Topic.summarizeTopics (chronologicalTopicRows channel)

            forumOpen =
                Maybe.withDefault False (Dict.get (App.ircCaseKey model channel.name) model.forumView)

            pinned =
                App.forumPinnedFor model channel.name

            active =
                App.activeChannelTopic model channel.name

            following =
                App.followActiveFor model channel.name

            canStart =
                App.isValidTopicLabel (String.trim model.topicDraft)

            followLabel =
                if following then
                    case active of
                        Just label ->
                            "Following " ++ label

                        Nothing ->
                            "Following room"

                else
                    case active of
                        Just label ->
                            "Follow " ++ label

                        Nothing ->
                            "Follow room"
        in
        div [ class "onyx-topic-tools" ]
            [ Html.form [ class "shell-topic-create", onSubmit (App.TopicCreateSubmit channel.name) ]
                [ label [ class "sr-only", for "shell-topic-create-input" ] [ text "New topic" ]
                , input
                    [ id "shell-topic-create-input"
                    , class "shell-topic-create-input"
                    , value model.topicDraft
                    , placeholder "new topic"
                    , attribute "maxlength" "50"
                    , attribute "autocomplete" "off"
                    , attribute "aria-label" "New topic"
                    , onInput App.TopicDraftInput
                    ]
                    []
                , button
                    [ type_ "submit"
                    , class "shell-topic-action"
                    , disabled (not canStart)
                    ]
                    [ text "Start topic" ]
                ]
            , div [ class "shell-topic-actions" ]
                ((if List.isEmpty summaries then
                    []

                  else
                    [ button
                        [ type_ "button"
                        , classList [ ( "shell-topic-action", True ), ( "is-active", forumOpen ) ]
                        , attribute "aria-pressed" (boolToString forumOpen)
                        , onClick (App.ForumToggle channel.name)
                        ]
                        [ text "Forum" ]
                    , button
                        [ type_ "button"
                        , classList [ ( "shell-topic-action", True ), ( "is-active", pinned ) ]
                        , attribute "aria-pressed" (boolToString pinned)
                        , onClick (App.ForumChannelToggle channel.name)
                        ]
                        [ text
                            (if pinned then
                                "Forum pinned"

                             else
                                "Pin forum"
                            )
                        ]
                    ]
                 )
                    ++ [ button
                            [ type_ "button"
                            , classList [ ( "shell-topic-follow", True ), ( "is-active", following ) ]
                            , attribute "aria-pressed" (boolToString following)
                            , onClick (App.FollowTopicToggle { channel = channel.name, topic = active })
                            ]
                            [ text followLabel ]
                       ]
                )
            ]


{-| Forum cards for every labelled conversation (mirroring the
`shell-topic-forum` section: one card per summary with count,
per-topic unread, latest stamp, and preview, opening through
the validated forum select plus a per-card follow switch).
-}
forumCards : Model -> App.Channel -> List Topic.TopicSummary -> Dict.Dict String Int -> Html Msg
forumCards model channel summaries counts =
    if Dict.get (App.ircCaseKey model channel.name) model.forumView == Just True then
        section [ class "shell-topic-forum", attribute "aria-labelledby" "shell-topic-forum-title" ]
            (h3 [ id "shell-topic-forum-title", class "sr-only" ] [ text "Topic forum" ]
                :: List.map (forumCard model channel counts) summaries
            )

    else
        text ""


forumCard : Model -> App.Channel -> Dict.Dict String Int -> Topic.TopicSummary -> Html Msg
forumCard model channel counts summary =
    let
        latest =
            latestTopicMessage channel summary.topic

        unread =
            Maybe.withDefault 0 (Dict.get (String.toLower summary.topic) counts)

        countLabel =
            String.fromInt summary.count
                ++ (if summary.count == 1 then
                        " message"

                    else
                        " messages"
                   )

        openLabel =
            "Open topic "
                ++ summary.topic
                ++ ", "
                ++ countLabel
                ++ (if unread > 0 then
                        ", " ++ String.fromInt unread ++ " unread on this device"

                    else
                        ""
                   )

        cardFollowed =
            App.topicFollowedFor model channel.name summary.topic
    in
    article [ class "shell-topic-card" ]
        [ button
            [ type_ "button"
            , class "shell-topic-card-main"
            , onClick (App.ForumOpenTopic { channel = channel.name, topic = summary.topic })
            , attribute "aria-label" openLabel
            ]
            [ span [ class "shell-topic-card-title" ] [ text ("#" ++ summary.topic) ]
            , span [ class "shell-topic-card-meta" ]
                ([ span [] [ text countLabel ] ]
                    ++ (if unread > 0 then
                            [ span [ class "shell-topic-card-unread" ]
                                [ text (String.fromInt unread ++ " unread") ]
                            ]

                        else
                            []
                       )
                    ++ [ time
                            [ datetime (App.millisToIso (toFloat summary.lastAt))
                            , attribute "title" (App.millisToIso (toFloat summary.lastAt))
                            ]
                            [ text ("latest " ++ shortDayLabel model summary.lastAt) ]
                       ]
                )
            , case latest of
                Nothing ->
                    text ""

                Just message ->
                    span [ class "shell-topic-card-preview" ]
                        [ span [ class "shell-topic-card-author" ] [ text message.from ]
                        , span [] [ text (clippedTopicPreview (App.displayBody message)) ]
                        ]
            ]
        , button
            [ type_ "button"
            , classList [ ( "shell-topic-card-follow", True ), ( "is-active", cardFollowed ) ]
            , attribute "aria-pressed" (boolToString cardFollowed)
            , attribute "aria-label"
                ((if cardFollowed then
                    "Unfollow"

                  else
                    "Follow"
                 )
                    ++ " topic "
                    ++ summary.topic
                )
            , onClick (App.FollowTopicToggle { channel = channel.name, topic = Just summary.topic })
            ]
            [ text
                (if cardFollowed then
                    "Following"

                 else
                    "Follow"
                )
            ]
        ]


{-| Latest non-system row carrying a topic label
(case-insensitive, mirroring `latestTopicMessage`).
-}
latestTopicMessage : App.Channel -> String -> Maybe App.ChatMessage
latestTopicMessage channel topic =
    let
        key =
            String.toLower topic
    in
    List.filter (\m -> not (isSystemRow m) && (topicLabelOf m |> Maybe.map String.toLower) == Just key) channel.messages
        |> List.sortBy .at
        |> List.reverse
        |> List.head


{-| Chronological topic rows for summaries (buffer order is
newest-first; the oracle reads oldest-first for first-casing
parity).
-}
chronologicalTopicRows : App.Channel -> List { topic : Maybe String, at : Int }
chronologicalTopicRows channel =
    -- Unlabelled rows cannot contribute to topic summaries. Prepend while
    -- traversing newest-first storage to retain first-casing parity.
    List.foldl
        (\message rows ->
            if message.topic == "" then
                rows

            else
                { topic = Just message.topic, at = message.at } :: rows
        )
        []
        channel.messages


{-| 110-char card preview clip (mirroring `clipped`). -}
clippedTopicPreview : String -> String
clippedTopicPreview preview =
    if String.length preview > 110 then
        String.left 110 preview ++ "..."

    else
        preview


{-| Short latest stamp (`Jan 16`, mirroring the card
`toLocaleDateString` month-short/day-numeric shape in fixed
English).
-}
shortDayLabel : Model -> Int -> String
shortDayLabel model at =
    monthShort (Time.toMonth model.zone (Time.millisToPosix at))
        ++ " "
        ++ String.fromInt (Time.toDay model.zone (Time.millisToPosix at))


monthShort : Time.Month -> String
monthShort month =
    case month of
        Time.Jan ->
            "Jan"

        Time.Feb ->
            "Feb"

        Time.Mar ->
            "Mar"

        Time.Apr ->
            "Apr"

        Time.May ->
            "May"

        Time.Jun ->
            "Jun"

        Time.Jul ->
            "Jul"

        Time.Aug ->
            "Aug"

        Time.Sep ->
            "Sep"

        Time.Oct ->
            "Oct"

        Time.Nov ->
            "Nov"

        Time.Dec ->
            "Dec"


topicChip : String -> Maybe String -> Dict.Dict String Int -> String -> Html Msg
topicChip channel active counts label =
    let
        isActive =
            case active of
                Just selected ->
                    String.toLower selected == String.toLower label

                Nothing ->
                    False

        unread =
            Maybe.withDefault 0 (Dict.get (String.toLower label) counts)

        accessibleLabel =
            if unread > 0 then
                label ++ ", " ++ String.fromInt unread ++ " unread"

            else
                label
    in
    button
        [ type_ "button"
        , classList [ ( "topic-chip", True ), ( "is-active", isActive ) ]
        , attribute "aria-pressed" (boolToString isActive)
        , attribute "aria-label" accessibleLabel
        , attribute "title" label
        , onClick (App.ChannelTopicSelect { channel = channel, topic = Just label })
        ]
        ([ span [ class "topic-chip__hash", attribute "aria-hidden" "true" ] [ text "#" ]
         , span [ class "topic-chip__label" ] [ text label ]
         ]
            ++ (if unread > 0 then
                    [ span [ class "topic-chip__unread", attribute "aria-label" (String.fromInt unread ++ " unread") ]
                        [ text (String.fromInt unread) ]
                    ]

                else
                    []
               )
        )


{-| Per-topic unread counts for one room (mirroring
`topicUnreadCounts`: the divider else the first-unread cursor
bounds the newest-first buffer under the room notify level).
-}
topicUnreadFor : Model -> App.Channel -> Dict.Dict String Int
topicUnreadFor model channel =
    let
        key =
            App.ircCaseKey model channel.name

        boundary =
            case Dict.get key model.viewUnreadDividerId of
                Just divider ->
                    Just divider

                Nothing ->
                    Dict.get key model.firstUnreadId

        level =
            App.notifyLevel model channel.name
    in
    if boundary == Nothing || level == "none" then
        Dict.empty

    else
        Topic.projectTopicUnread { ours = model.ourNick, notifyLevel = level }
            (List.map
                (\m ->
                    { id = m.id
                    , topic = m.topic
                    , from = m.from
                    , highlight = m.highlight
                    , system = isSystemRow m
                    }
                )
                channel.messages
            )
            boundary


{-| Topic label of a row (`Nothing` for untagged rows, mirroring
the `TopicMessage` null shape).
-}
topicLabelOf : App.ChatMessage -> Maybe String
topicLabelOf m =
    if m.topic == "" then
        Nothing

    else
        Just m.topic


boolToString : Bool -> String
boolToString value =
    if value then
        "true"

    else
        "false"


facepileFace : String -> Facepile.Entry -> Html Msg
facepileFace channel entry =
    button
        [ type_ "button"
        , class "onyx-facepile-face"
        , attribute "aria-label" ("Open profile for " ++ entry.nick ++ ", " ++ (if entry.away then "away" else "here"))
        , attribute "title"
            (if entry.away then
                entry.nick ++ " — away"

             else
                entry.nick
            )
        , onClick (App.UserProfileOpened { nick = entry.nick, channel = channel })
        ]
        [ Avatar.view
            { name = entry.nick
            , owner = entry.owner
            , size = Avatar.Sm
            , extraClass =
                if entry.away then
                    "onyx-facepile-away"

                else
                    ""
            , hidden = True
            }
        ]


{-| Day and unread dividers above one row, as keyed list items (every
child of the transcript list is an `li`; the separator role and the
existing divider classes sit on the inner element). Rows with no
divider contribute nothing. -}
dividersAbove : String -> Maybe Int -> Maybe String -> App.ChatMessage -> List ( String, Html Msg )
dividersAbove conversationKey dividerId dayLabel m =
    (case dayLabel of
        Nothing ->
            []

        Just label ->
            [ ( threadChildKey conversationKey "day" m.id
              , li [ class "onyx-divider-item onyx-divider-item--day" ]
                    [ div
                        [ class "onyx-day-divider"
                        , attribute "role" "separator"
                        , attribute "aria-label" label
                        ]
                        [ span [ class "onyx-day-divider-label" ] [ text label ] ]
                    ]
              )
            ]
    )
        ++ (case dividerId of
                Just boundary ->
                    if m.id == boundary then
                        [ ( threadChildKey conversationKey "divider" m.id
                          , li [ class "onyx-divider-item onyx-divider-item--unread" ]
                                [ div
                                    [ class "onyx-unread-divider"
                                    , attribute "role" "separator"
                                    , attribute "aria-label" "New messages"
                                    , attribute "tabindex" "-1"
                                    ]
                                    [ span [ class "onyx-unread-divider-label" ] [ text "New messages" ] ]
                                ]
                          )
                        ]

                    else
                        []

                Nothing ->
                    []
           )


{-| Calendar day in the message clock zone (mirroring the
`toDateString` day buckets the oracle boundaries compare).
-}
dayKeyFor : Time.Zone -> Int -> ( Int, Int, Int )
dayKeyFor zone at =
    let
        posix =
            Time.millisToPosix at
    in
    ( Time.toYear zone posix, monthNumber (Time.toMonth zone posix), Time.toDay zone posix )


monthNumber : Time.Month -> Int
monthNumber month =
    case month of
        Time.Jan ->
            1

        Time.Feb ->
            2

        Time.Mar ->
            3

        Time.Apr ->
            4

        Time.May ->
            5

        Time.Jun ->
            6

        Time.Jul ->
            7

        Time.Aug ->
            8

        Time.Sep ->
            9

        Time.Oct ->
            10

        Time.Nov ->
            11

        Time.Dec ->
            12


monthName : Time.Month -> String
monthName month =
    case month of
        Time.Jan ->
            "January"

        Time.Feb ->
            "February"

        Time.Mar ->
            "March"

        Time.Apr ->
            "April"

        Time.May ->
            "May"

        Time.Jun ->
            "June"

        Time.Jul ->
            "July"

        Time.Aug ->
            "August"

        Time.Sep ->
            "September"

        Time.Oct ->
            "October"

        Time.Nov ->
            "November"

        Time.Dec ->
            "December"


weekdayName : Time.Weekday -> String
weekdayName day =
    case day of
        Time.Mon ->
            "Monday"

        Time.Tue ->
            "Tuesday"

        Time.Wed ->
            "Wednesday"

        Time.Thu ->
            "Thursday"

        Time.Fri ->
            "Friday"

        Time.Sat ->
            "Saturday"

        Time.Sun ->
            "Sunday"


{-| Human day label (mirroring `dayLabel`: Today / Yesterday /
otherwise the long weekday + month + day; the oracle
locale-renders that last shape, Elm renders fixed English —
the same documented narrowing as the 12-hour clock).
-}
dayLabelFor : Model -> Int -> String
dayLabelFor model at =
    let
        zone =
            model.zone

        posix =
            Time.millisToPosix at
    in
    -- Calendar-day comparison against today and yesterday (the
    -- oracle compares local days; `model.zone` is that zone).
    if dayKeyFor zone at == dayKeyFor zone (round model.nowMs) then
        "Today"

    else if dayKeyFor zone at == dayKeyFor zone (round model.nowMs - 86400000) then
        "Yesterday"

    else
        weekdayName (Time.toWeekday zone posix)
            ++ ", "
            ++ monthName (Time.toMonth zone posix)
            ++ " "
            ++ String.fromInt (Time.toDay zone posix)


{-| Use the preceding loaded row for the window's leading day boundary. -}
dayDividerLabels : Model -> Maybe App.ChatMessage -> List App.ChatMessage -> List (Maybe String)
dayDividerLabels model predecessor rows =
    let
        minuteAt at =
            floor (toFloat at / 60000)

        step m ( previous, labels ) =
            let
                minute =
                    minuteAt m.at
            in
            -- Elm Time resolves zone offsets at minute granularity, so rows
            -- from the same UTC minute share a local calendar day.
            if Maybe.map Tuple.first previous == Just minute then
                ( previous, Nothing :: labels )

            else
                let
                    day =
                        dayKeyFor model.zone m.at

                    label =
                        if Maybe.map Tuple.second previous == Just day then
                            Nothing

                        else
                            Just (dayLabelFor model m.at)
                in
                ( Just ( minute, day ), label :: labels )
    in
    rows
        |> List.foldl step ( Maybe.map (\m -> ( minuteAt m.at, dayKeyFor model.zone m.at )) predecessor, [] )
        |> Tuple.second
        |> List.reverse


{-| System event rows render without an identity avatar
(mirroring `isSystemMsg`: join/part/quit/kick/mode/topic/nick/
system/error carry no author face; the dedicated system-row
branch itself stays pending).
-}
isSystemRow : App.ChatMessage -> Bool
isSystemRow m =
    List.member m.msgType [ "join", "part", "quit", "kick", "mode", "topic", "nick", "system", "error" ]


{-| Continuation grouping (mirroring `sameAuthorGroup`: the
previous visible row from the same author, neither row systemic,
within five minutes — continuation rows keep only the
timestamp, body, and row actions).
-}
isContinuation : App.ChatMessage -> App.ChatMessage -> Bool
isContinuation prev m =
    prev.from == m.from && not (isSystemRow prev) && not (isSystemRow m) && abs (m.at - prev.at) < 5 * 60 * 1000


messageRow : Model -> String -> Maybe Int -> Maybe App.ChatMessage -> Dict.Dict String Int -> App.ChatMessage -> Html Msg
messageRow model target searchId prev replies m =
    let
        continuation =
            Maybe.withDefault False (Maybe.map (\previous -> isContinuation previous m) prev)

        fromSelf =
            App.ircCaseKey model m.from == App.ircCaseKey model model.ourNick

        menuOffer =
            menuMsgid model target m

        menuOpen =
            case ( model.messageMenu, menuOffer ) of
                ( Just open, Just msgid ) ->
                    open.msgid == msgid && String.toLower open.target == String.toLower target

                _ ->
                    False

        searchCurrent =
            searchId == Just m.id

        deliveryUnknown =
            App.isDeliveryUnknown model m

        hasThread =
            Maybe.withDefault False (Maybe.map (\msgid -> Dict.member msgid replies) m.msgid)

        hasTranslation =
            Maybe.withDefault False (Maybe.map (\msgid -> Dict.member msgid model.translations) m.msgid)

        display =
            App.displayBody m
    in
    if m.pending || m.outboxId /= Nothing || m.edited || deliveryUnknown || searchCurrent
        || menuOpen || hasThread || hasTranslation || not (List.isEmpty m.reactions)
        || String.contains "[file" display || String.contains "://" display then
        let
            uncertainDelivery =
                deliveryUnknown || Maybe.withDefault False (Maybe.map (\outboxId -> List.member outboxId model.outboxUncertain) m.outboxId)
        in
        Lazy.lazy renderMessageRow
            { target = target
            , zone = model.zone
            , clock = model.prefs.clock
            , row = m
            , continuation = continuation
            , fromSelf = fromSelf
            , menuOffer = menuOffer
            , menuOpen = menuOpen
            , searchCurrent = searchCurrent
            , deliveryUnknown = deliveryUnknown
            , uncertainDelivery = uncertainDelivery
            , body = messageBody model target m display
            , notes = messageNotes model m deliveryUnknown uncertainDelivery
            , boosts = boostBar model target m
            , translation = inlineTranslation model target m
            , thread = threadIndicator target replies m
            }

    else
        Lazy.lazy7 settledMessageRow target model.zone model.prefs.clock continuation fromSelf (menuOffer /= Nothing) m


settledMessageRow : String -> Time.Zone -> Prefs.Clock -> Bool -> Bool -> Bool -> App.ChatMessage -> Html Msg
settledMessageRow target zone clock continuation fromSelf offerMenu m =
    let
        presented =
            Upload.extractAttachmentPresentation (App.displayBody m)
    in
    renderMessageRow
        { target = target
        , zone = zone
        , clock = clock
        , row = m
        , continuation = continuation
        , fromSelf = fromSelf
        , menuOffer = if offerMenu then m.msgid else Nothing
        , menuOpen = False
        , searchCurrent = False
        , deliveryUnknown = False
        , uncertainDelivery = False
        , body = messageCaption target m presented.caption
        , notes = text ""
        , boosts = text ""
        , translation = text ""
        , thread = text ""
        }


type alias RowView =
    { target : String
    , zone : Time.Zone
    , clock : Prefs.Clock
    , row : App.ChatMessage
    , continuation : Bool
    , fromSelf : Bool
    , menuOffer : Maybe String
    , menuOpen : Bool
    , searchCurrent : Bool
    , deliveryUnknown : Bool
    , uncertainDelivery : Bool
    , body : List (Html Msg)
    , notes : Html Msg
    , boosts : Html Msg
    , translation : Html Msg
    , thread : Html Msg
    }


renderMessageRow : RowView -> Html Msg
renderMessageRow view =
    let
        m =
            view.row

        target =
            view.target

        clockText =
            if m.at <= 0 then
                ""

            else
                App.formatRowClock view.zone view.clock m.at

        clockLabel =
            if m.at <= 0 then
                ""

            else
                ", " ++ clockText

        messageLabel =
            if view.deliveryUnknown then
                "Delivery outcome unknown. " ++ App.messageAccessibleLabel { m | pending = False }

            else
                App.messageAccessibleLabel m

        withdrawn =
            m.deleted || m.redacted
    in
    if isSystemRow m then
        li
            [ classList [ ( "onyx-system", True ), ( "onyx-message-search-current", view.searchCurrent ) ]
            , attribute "data-event" m.msgType
            , attribute "data-message-id" (String.fromInt m.id)
            , attribute "role" "article"
            , attribute "tabindex" "-1"
            , attribute "aria-label" (m.body ++ clockLabel)
            ]
            [ text m.body ]

    else
        li
            [ classList
                [ ( "onyx-message", True )
                , ( "onyx-continuation", view.continuation )
                , ( "onyx-whisper", m.whisper )
                , ( "onyx-locked", App.messageLocked m )
                , ( "onyx-pending", m.outboxId /= Nothing || m.pending )
                , ( "onyx-uncertain", view.uncertainDelivery )
                , ( "onyx-message-search-current", view.searchCurrent )
                , ( "onyx-mention", m.highlight && not withdrawn )
                , ( "onyx-withdrawn", withdrawn )
                ]
            , attribute "data-message-id" (String.fromInt m.id)
            , attribute "role" "article"
            , tabindex -1
            , attribute "aria-label" (messageLabel ++ clockLabel)
            , -- Long-press (touch) or right-click opens the same menu the
              -- ⋯ trigger does: the list owns one delegated handler
              -- (`rowMenuDecoder`) that reads this marker.
              case view.menuOffer of
                Just msgid ->
                    attribute "data-menu-msgid" msgid

                Nothing ->
                    class ""
            ]
            [ -- A flat row (no wrapper elements; the grid in convo.css
              -- places the avatar or the continuation time in the
              -- gutter): a transcript can hold a thousand of these.
              if view.continuation then
                -- Continuations show their time in the gutter on
                -- hover/focus only.
                rowTime "onyx-ts onyx-gutter-ts" m.at clockText

              else
                div
                    [ class "onyx-row-avatar"
                    , attribute "aria-hidden" "true"
                    , attribute "style" ("--nick-tint: " ++ Avatar.nickTint m.from)
                    ]
                    [ Avatar.view
                        { name = m.from
                        , owner = view.fromSelf
                        , size = Avatar.Sm
                        , extraClass = ""
                        , hidden = True
                        }
                    ]
            , -- Floated to the row's top-right (before the text, so the
              -- text flows beside it); shown on hover/focus.
              messageMenuButton target view.menuOffer view.menuOpen m
            , if view.continuation then
                text ""

              else
                div [ class "onyx-row-head" ]
                    [ button
                        [ type_ "button"
                        , class "onyx-sender"
                        , attribute "style" ("--nick-tint: " ++ Avatar.nickTint m.from ++ "; --nick-h: " ++ String.fromInt (Avatar.nickHue m.from))
                        , attribute "aria-label" ("Open profile for " ++ m.from)
                        , onClick (App.UserProfileOpened { nick = m.from, channel = target })
                        ]
                        [ text m.from ]
                    , case m.audience of
                        Nothing ->
                            text ""

                        Just _ ->
                            span
                                [ class "onyx-audience"
                                , attribute "title" (App.audienceTitle m.audience)
                                ]
                                [ text (App.audienceLabel m.audience) ]
                    , rowTime "onyx-ts" m.at clockText
                    ]
            , span [ class "onyx-body" ] view.body
            , view.notes
            , view.boosts
            , view.translation
            , view.thread
            ]


inlineTranslation : Model -> String -> App.ChatMessage -> Html Msg
inlineTranslation model target m =
    case m.msgid |> Maybe.andThen (\id -> Dict.get id model.translations |> Maybe.map (\entry -> ( id, entry ))) of
        Nothing ->
            text ""

        Just ( msgid, entry ) ->
            div
                [ class "onyx-inline-translation"
                , attribute "role" "status"
                , attribute "aria-live" "polite"
                , attribute "aria-label" ("On-device translation for message from " ++ m.from)
                ]
                [ div [ class "onyx-inline-translation-head" ]
                    [ span [] [ text (Translate.languageLabel entry.lang) ] ]
                , p [ class "onyx-inline-translation-text" ]
                    [ text
                        (case entry.status of
                            App.TranslationPending ->
                                "Translating on this device…"

                            App.TranslationDone ->
                                entry.text

                            App.TranslationBusy ->
                                "On-device translation is busy. Retry in a moment."

                            App.TranslationFailed ->
                                "On-device translation failed. Retry when the local model is ready."
                        )
                    ]
                , div [ class "onyx-inline-translation-actions" ]
                    (List.filterMap identity
                        [ if entry.status == App.TranslationBusy || entry.status == App.TranslationFailed then
                            Just
                                (button
                                    [ type_ "button"
                                    , onClick (App.MessageTranslate { target = target, msgid = msgid })
                                    ]
                                    [ text "Retry" ]
                                )

                          else
                            Nothing
                        , if entry.status == App.TranslationDone then
                            Just
                                (button
                                    [ type_ "button"
                                    , disabled (entry.copy == App.TranslationCopyPending)
                                    , onClick (App.MessageTranslationCopy { msgid = msgid })
                                    ]
                                    [ text "Copy translation" ]
                                )

                          else
                            Nothing
                        , if entry.status /= App.TranslationPending then
                            Just
                                (button
                                    [ type_ "button"
                                    , onClick (App.MessageTranslationDismiss { msgid = msgid })
                                    ]
                                    [ text "Dismiss" ]
                                )

                          else
                            Nothing
                        ]
                    )
                ]


messageNotes : Model -> App.ChatMessage -> Bool -> Bool -> Html Msg
messageNotes model m deliveryUnknown uncertainDelivery =
    let
        withdrawn =
            m.deleted || m.redacted
    in
    if deliveryUnknown || m.outboxId /= Nothing || m.pending || (m.edited && not withdrawn) then
        span [ class "onyx-row-notes" ]
            [ if deliveryUnknown then
                span [ class "onyx-pending-note" ] [ text " · Delivery outcome unknown" ]

              else if m.outboxId == Nothing && not m.pending then
                text ""

              else if uncertainDelivery then
                span [ class "onyx-pending-note" ] [ text " · delivery uncertain" ]

              else
                span [ class "onyx-pending-note" ] [ text " · queued" ]
            , if m.edited && not withdrawn then
                span [ class "onyx-edited", attribute "title" (editTitle model m) ] [ text " · edited" ]

              else
                text ""
            ]

    else
        text ""


rowTime : String -> Int -> String -> Html Msg
rowTime classes at clockText =
    if at <= 0 then
        text ""

    else
        time [ class classes, datetime (App.millisToIso (toFloat at)), attribute "aria-hidden" "true" ]
            [ text clockText ]


{-| Per-message actions entry (mirrors the message menu trigger:
offered only for rows with a server msgid, and only when at least
one menu action applies; the Elm shell uses text buttons where the
oracle uses icon buttons, with the same accessible names). -}
messageMenuButton : String -> Maybe String -> Bool -> App.ChatMessage -> Html Msg
messageMenuButton target offered isOpen m =
    case offered of
        Nothing ->
            text ""

        Just msgid ->
            button
                [ type_ "button"
                , class "onyx-msg-menu-trigger"
                , id (App.menuTriggerId msgid)
                , attribute "aria-haspopup" "menu"
                , attribute "aria-label" ("Message actions for message from " ++ m.from)
                , attribute "aria-expanded"
                    (if isOpen then
                        "true"

                     else
                        "false"
                    )
                , on "click"
                    (Decode.map2
                        (\x y -> App.MessageMenuOpenAt { target = target, msgid = msgid, x = x, y = y })
                        (Decode.oneOf [ Decode.field "clientX" Decode.float, Decode.succeed 0 ])
                        (Decode.oneOf [ Decode.field "clientY" Decode.float, Decode.succeed 0 ])
                    )
                ]
                [ span [ class "onyx-icon", attribute "data-icon" "more", attribute "aria-hidden" "true" ] [] ]


{-| One delegated long-press/right-click handler for the whole list
(a per-row handler would re-patch a listener on every row each
render): the nearest ancestor row's `data-menu-msgid` names the menu
to open. Links and media keep the browser's own menu. -}
rowMenuDecoder : String -> Decode.Decoder ( Msg, Bool )
rowMenuDecoder target =
    let
        marker path =
            Decode.at (path ++ [ "dataset", "menuMsgid" ]) Decode.string

        ancestors =
            List.map (\depth -> [ "target" ] ++ List.repeat depth "parentElement") (List.range 0 7)
    in
    Decode.at [ "target", "tagName" ] Decode.string
        |> Decode.andThen
            (\tag ->
                if List.member tag [ "A", "IMG", "VIDEO", "AUDIO", "INPUT", "TEXTAREA" ] then
                    Decode.fail "native menu"

                else
                    Decode.oneOf (List.map marker ancestors)
                        |> Decode.map (\msgid -> ( App.MessageMenuOpen { target = target, msgid = msgid }, True ))
            )


{-| The msgid whose action menu this row offers, if any (the same gate
as `messageMenuButton`). -}
menuMsgid : Model -> String -> App.ChatMessage -> Maybe String
menuMsgid model target m =
    case m.msgid of
        Nothing ->
            Nothing

        Just msgid ->
            if App.isChannelName model target || menuHasActions model target (App.capabilities (menuInput model target m)) then
                Just msgid

            else
                Nothing


{-| Capability input for one thread row (server caps gate edit and
delete like the oracle `canEditMessages` / `canRedactMessages`). -}
menuInput : Model -> String -> App.ChatMessage -> App.CapabilityInput
menuInput model target m =
    { msg = m
    , selfNick = model.ourNick
    , editingEnabled = List.member "draft/message-editing" model.caps || List.member "message-editing" model.caps
    , deleteSupported = List.member "draft/message-redaction" model.caps || List.member "message-redaction" model.caps
    , channelTarget = App.isChannelName model target
    }


{-| Whether any menu item applies, including on-device translate. -}
menuHasActions : Model -> String -> App.Capabilities -> Bool
menuHasActions model target caps =
    caps.canReply
        || caps.canReact
        || caps.canCopy
        || caps.canQuote
        || caps.canCopyMoment
        || caps.canSearchText
        || caps.canStartTopic
        || caps.canEdit
        || menuCanPin model target
        || caps.canIgnore
        || caps.canCollapse
        || caps.canDelete


{-| Pin affordance (mirroring the oracle `canPin`: channel target
plus op). -}
menuCanPin : Model -> String -> Bool
menuCanPin model target =
    App.isChannelName model target && App.isChannelOp model target


{-| The open message menu as a layer above the shell (never inside the
scrolling transcript, whose rows use `content-visibility`): a popover
near the pointer on wide screens, a bottom sheet on phones. Primary
actions first; everything else behind "More". -}
messageMenuLayer : Model -> Html Msg
messageMenuLayer model =
    case model.messageMenu of
        Nothing ->
            text ""

        Just open ->
            case App.reactionRow model open.target open.msgid of
                Nothing ->
                    text ""

                Just m ->
                    messageMenuPanel model open.target m


{-| Six one-tap reactions at the top of the message menu. -}
quickReactions : List String
quickReactions =
    [ "👍", "❤️", "😂", "🎉", "😮", "😢" ]


messageMenuPanel : Model -> String -> App.ChatMessage -> Html Msg
messageMenuPanel model target m =
    case ( m.msgid, model.messageMenu ) of
        ( Just msgid, Just open ) ->
            if not (String.toLower open.target == String.toLower target && open.msgid == msgid) then
                text ""

            else
                let
                    caps =
                        App.capabilities (menuInput model target m)

                    actionTarget =
                        "message from " ++ m.from

                    anchored =
                        open.x > 0 || open.y > 0

                    quick =
                        if caps.canReact then
                            [ div [ class "onyx-msg-menu-quick", attribute "role" "group", attribute "aria-label" "Quick reactions" ]
                                (List.map
                                    (\emoji ->
                                        button
                                            [ type_ "button"
                                            , class "onyx-msg-menu-emoji"
                                            , attribute "role" "menuitem"
                                            , attribute "aria-label" ("React to " ++ actionTarget ++ " with " ++ emoji)
                                            , onClick (App.MessageMenuReact { target = target, msgid = msgid, emoji = emoji })
                                            ]
                                            [ text emoji ]
                                    )
                                    quickReactions
                                )
                            ]

                        else
                            []

                    primary =
                        List.filterMap identity
                            [ if caps.canReply then
                                Just (menuItem ("Reply to " ++ m.from) "Reply" (App.ReplyArm { target = target, msgid = msgid }))

                              else
                                Nothing
                            , if caps.canReact then
                                Just (menuItem ("Choose reaction for " ++ actionTarget) "Add reaction" (App.ReactionPickerOpen { target = target, msgid = msgid }))

                              else
                                Nothing
                            , if caps.canCopy then
                                Just (menuItem ("Copy text from " ++ actionTarget) "Copy text" (App.MessageMenuCopy { target = target, msgid = msgid }))

                              else
                                Nothing
                            , if menuCanPin model target then
                                let
                                    pinned =
                                        List.member msgid (App.channelPins model target)
                                in
                                Just
                                    (menuItem
                                        ((if pinned then
                                            "Unpin "

                                          else
                                            "Pin "
                                         )
                                            ++ actionTarget
                                        )
                                        (if pinned then
                                            "Unpin"

                                         else
                                            "Pin"
                                        )
                                        (App.MessagePinToggle { target = target, msgid = msgid })
                                    )

                              else
                                Nothing
                            , if caps.canEdit then
                                Just (menuItem ("Edit " ++ actionTarget) "Edit" (App.EditArm { target = target, msgid = msgid }))

                              else
                                Nothing
                            , if caps.canDelete then
                                Just (menuItemDanger ("Delete " ++ actionTarget) "Delete" App.MessageMenuDeleteAsk)

                              else
                                Nothing
                            ]

                    more =
                        List.filterMap identity
                            [ if caps.canQuote then
                                Just (menuItem ("Quote " ++ actionTarget ++ " in composer") "Quote" (App.MessageQuote { target = target, from = m.from, body = App.displayBody m }))

                              else
                                Nothing
                            , if caps.canCopyMoment then
                                Just (menuItem ("Copy link to " ++ actionTarget) "Copy link to message" (App.MessageCopyMoment { target = target, at = m.at }))

                              else
                                Nothing
                            , if caps.canSearchText then
                                Maybe.map
                                    (\query -> menuItem ("Search text from " ++ actionTarget) "Search this text" (App.MessageSearchText { text = query }))
                                    (App.loadedActionText m)

                              else
                                Nothing
                            , if App.loadedActionText m /= Nothing && model.translationAvailable then
                                Just
                                    (case Dict.get msgid model.translations of
                                        Just entry ->
                                            if entry.status == App.TranslationPending then
                                                button
                                                    [ type_ "button"
                                                    , class "onyx-msg-menu-item"
                                                    , attribute "role" "menuitem"
                                                    , attribute "aria-label" ("Translate " ++ actionTarget ++ " on this device")
                                                    , disabled True
                                                    ]
                                                    [ text "Translating…" ]

                                            else
                                                menuItem ("Translate " ++ actionTarget ++ " on this device") "Translate" (App.MessageTranslate { target = target, msgid = msgid })

                                        Nothing ->
                                            menuItem ("Translate " ++ actionTarget ++ " on this device") "Translate" (App.MessageTranslate { target = target, msgid = msgid })
                                    )

                              else
                                Nothing
                            , if caps.canStartTopic then
                                Just (menuItem ("Start topic from " ++ actionTarget) "Start a topic here" (App.MessageStartTopic { target = target, msgid = msgid }))

                              else
                                Nothing
                            , if App.isChannelName model target then
                                Just
                                    (a
                                        [ class "onyx-msg-menu-item"
                                        , attribute "role" "menuitem"
                                        , href (App.statsRoomHref target)
                                        , attribute "aria-label" ("Room stats for " ++ target)
                                        , onClick App.MessageMenuClose
                                        ]
                                        [ text "Room stats" ]
                                    )

                              else
                                Nothing
                            , if caps.canIgnore then
                                let
                                    nick =
                                        String.trim m.from

                                    ignored =
                                        Set.member (String.toLower nick) model.ignoredUsers
                                in
                                Just
                                    (menuItem
                                        ((if ignored then
                                            "Stop ignoring "

                                          else
                                            "Ignore "
                                         )
                                            ++ m.from
                                            ++ " on this device"
                                        )
                                        ((if ignored then
                                            "Stop ignoring "

                                          else
                                            "Ignore "
                                         )
                                            ++ m.from
                                        )
                                        (if ignored then
                                            App.UnignoreUser nick

                                         else
                                            App.IgnoreUser nick
                                        )
                                    )

                              else
                                Nothing
                            , if caps.canCollapse then
                                let
                                    nick =
                                        String.trim m.from

                                    collapsed =
                                        Set.member (String.toLower nick) model.collapsedNicks
                                in
                                Just
                                    (menuItem
                                        (if collapsed then
                                            "Show messages from " ++ m.from

                                         else
                                            "Hide messages from " ++ m.from ++ " in this feed"
                                        )
                                        ((if collapsed then
                                            "Show "

                                          else
                                            "Hide "
                                         )
                                            ++ m.from
                                        )
                                        (App.MessageCollapseToggle { nick = nick })
                                    )

                              else
                                Nothing
                            ]

                    body =
                        if open.confirmDelete then
                            [ deleteConfirm actionTarget target msgid ]

                        else if open.more then
                            more
                                ++ [ menuItem "Back to main actions" "‹ Back" (App.MessageMenuMore False) ]

                        else
                            quick
                                ++ primary
                                ++ (if List.isEmpty more then
                                        []

                                    else
                                        [ menuItem "More actions" "More…" (App.MessageMenuMore True) ]
                                   )
                in
                div
                    [ class "onyx-msg-menu-pop"
                    , classList [ ( "onyx-msg-menu-pop--anchored", anchored ) ]
                    , attribute "style" ("--menu-x: " ++ String.fromFloat open.x ++ "px; --menu-y: " ++ String.fromFloat open.y ++ "px")
                    ]
                    [ div
                        [ class "onyx-msg-menu-backdrop"
                        , onClick App.MessageMenuDismiss
                        ]
                        []
                    , div
                        [ class "onyx-msg-menu"
                        , id "onyx-msg-menu"
                        , tabindex -1
                        , attribute "role" "menu"
                        , attribute "aria-label" ("Actions for " ++ actionTarget)
                        , on "keydown" (menuEscapeDecoder model)
                        ]
                        (body ++ translationBlocks model open m msgid actionTarget)
                    ]

        _ ->
            text ""



{-| Translation section and unavailable note (mirroring the
oracle menu translation panel copy verbatim: pending/done/busy
and failed states, retry/copy/dismiss actions, and the copy
status line). -}
translationBlocks : Model -> { open | confirmDelete : Bool, target : String } -> App.ChatMessage -> String -> String -> List (Html Msg)
translationBlocks model open m msgid actionTarget =
    let
        note =
            if open.confirmDelete then
                []

            else if App.loadedActionText m == Nothing || model.translationAvailable then
                []

            else
                [ p [ class "onyx-msg-menu-translation-note", attribute "role" "note" ]
                    [ text "On-device translation is unavailable in this browser." ]
                ]
    in
    case Dict.get msgid model.translations of
        Nothing ->
            note

        Just entry ->
            if open.confirmDelete then
                []

            else
                section
                    [ class "onyx-msg-menu-translation"
                    , attribute "aria-label" ("On-device translation for " ++ actionTarget)
                    ]
                    [ div [ class "onyx-msg-menu-translation-head" ]
                        [ span [] [ text (Translate.languageLabel entry.lang) ] ]
                    , p
                        [ class "onyx-msg-menu-translation-text"
                        , attribute "role" "status"
                        , attribute "aria-live" "polite"
                        , attribute "aria-atomic" "true"
                        ]
                        [ text
                            (case entry.status of
                                App.TranslationPending ->
                                    "Translating on this device…"

                                App.TranslationDone ->
                                    entry.text

                                App.TranslationBusy ->
                                    "On-device translation is busy. Retry in a moment."

                                App.TranslationFailed ->
                                    "On-device translation failed. Retry when the local model is ready."
                            )
                        ]
                    , div [ class "onyx-msg-menu-translation-actions" ]
                        (List.filterMap identity
                            [ if entry.status == App.TranslationBusy || entry.status == App.TranslationFailed then
                                Just
                                    (button
                                        [ type_ "button"
                                        , class "onyx-msg-menu-translation-action"
                                        , attribute "aria-label" ("Retry translating " ++ actionTarget ++ " on this device")
                                        , onClick (App.MessageTranslate { target = open.target, msgid = msgid })
                                        ]
                                        [ text "Retry" ]
                                    )

                              else
                                Nothing
                            , if entry.status == App.TranslationDone then
                                Just
                                    (button
                                        [ type_ "button"
                                        , class "onyx-msg-menu-translation-action"
                                        , attribute "aria-label" ("Copy translated text for " ++ actionTarget)
                                        , Html.Attributes.disabled (entry.copy == App.TranslationCopyPending)
                                        , onClick (App.MessageTranslationCopy { msgid = msgid })
                                        ]
                                        [ text "Copy translation" ]
                                    )

                              else
                                Nothing
                            , if entry.status /= App.TranslationPending then
                                Just
                                    (button
                                        [ type_ "button"
                                        , class "onyx-msg-menu-translation-action"
                                        , attribute "aria-label" ("Dismiss translation for " ++ actionTarget)
                                        , onClick (App.MessageTranslationDismiss { msgid = msgid })
                                        ]
                                        [ text "Dismiss" ]
                                    )

                              else
                                Nothing
                            ]
                        )
                    , case entry.copy of
                        App.TranslationCopyIdle ->
                            text ""

                        App.TranslationCopyPending ->
                            p [ class "onyx-msg-menu-translation-copy-status", attribute "role" "status", attribute "aria-live" "polite", attribute "aria-atomic" "true" ]
                                [ text "Copying translation…" ]

                        App.TranslationCopied ->
                            p [ class "onyx-msg-menu-translation-copy-status", attribute "role" "status", attribute "aria-live" "polite", attribute "aria-atomic" "true" ]
                                [ text "Translation copied." ]

                        App.TranslationCopyFailed ->
                            p [ class "onyx-msg-menu-translation-copy-status", attribute "role" "status", attribute "aria-live" "polite", attribute "aria-atomic" "true" ]
                                [ text "Could not copy translation. Clipboard access is unavailable." ]
                    ]
                    :: note


{-| One menu item (text button with the oracle accessible name). -}
menuItem : String -> String -> Msg -> Html Msg
menuItem label visible msg =
    button
        [ type_ "button"
        , class "onyx-msg-menu-item"
        , attribute "role" "menuitem"
        , attribute "aria-label" label
        , onClick msg
        ]
        [ text visible ]


menuItemDanger : String -> String -> Msg -> Html Msg
menuItemDanger label visible msg =
    button
        [ type_ "button"
        , class "onyx-msg-menu-item onyx-msg-menu-item--danger"
        , attribute "role" "menuitem"
        , attribute "aria-label" label
        , onClick msg
        ]
        [ text visible ]


{-| The inline delete confirmation. -}
deleteConfirm : String -> String -> String -> Html Msg
deleteConfirm actionTarget target msgid =
    div
        [ class "onyx-msg-menu-delete-confirm"
        , attribute "role" "group"
        , attribute "aria-label" ("Confirm deleting " ++ actionTarget)
        ]
        [ p [ class "onyx-msg-menu-delete-confirm-title" ] [ text "Delete this message?" ]
        , p [ class "onyx-msg-menu-delete-confirm-copy" ]
            [ text "It is removed from the room’s history for everyone. People may already have copies." ]
        , div [ class "onyx-msg-menu-delete-confirm-actions" ]
            [ button
                [ type_ "button"
                , class "onyx-msg-menu-delete-confirm-cancel"
                , attribute "aria-label" ("Keep " ++ actionTarget)
                , onClick App.MessageMenuClose
                ]
                [ text "Keep message" ]
            , button
                [ type_ "button"
                , class "onyx-msg-menu-delete-confirm-delete"
                , attribute "aria-label" ("Confirm deleting " ++ actionTarget)
                , onClick (App.MessageDeleteRequested target msgid)
                ]
                [ text "Delete" ]
            ]
        ]


{-| The emoji picker as a modal layer (bottom sheet on phones). -}
reactionPickerLayer : Model -> Html Msg
reactionPickerLayer model =
    case model.reactionPicker of
        Nothing ->
            text ""

        Just open ->
            case App.reactionRow model open.target open.msgid of
                Nothing ->
                    text ""

                Just m ->
                    reactionPickerPanel model open.target m


reactionPickerPanel : Model -> String -> App.ChatMessage -> Html Msg
reactionPickerPanel model target m =
    case ( m.msgid, model.reactionPicker ) of
        ( Just msgid, Just open ) ->
            if not (String.toLower open.target == String.toLower target && open.msgid == msgid) then
                text ""

            else
                let
                    actionTarget =
                        "message from " ++ m.from

                    results =
                        Emoji.searchEmojis open.query 48
                in
                div [ class "onyx-react-pop" ]
                    [ div
                        [ class "onyx-react-backdrop"
                        , onClick App.ReactionPickerClose
                        ]
                        []
                    , div
                        [ class "onyx-react-picker"
                        , attribute "role" "dialog"
                        , attribute "aria-modal" "true"
                        , attribute "aria-label" ("Choose reaction for " ++ actionTarget)
                        , on "keydown" (pickerEscapeDecoder model)
                        ]
                        [ div [ class "onyx-react-head" ]
                            [ h3 [ class "onyx-react-title" ] [ text "Add a reaction" ]
                            , button
                                [ type_ "button"
                                , class "onyx-react-close"
                                , attribute "aria-label" "Close reaction picker"
                                , onClick App.ReactionPickerClose
                                ]
                                [ text "×" ]
                            ]
                        , input
                            [ type_ "search"
                            , class "onyx-react-search"
                            , placeholder "Search emoji"
                            , attribute "aria-label" "Search emoji"
                            , attribute "autocomplete" "off"
                            , value open.query
                            , onInput App.ReactionPickerSearch
                            ]
                            []
                        , div
                            [ class "onyx-react-grid"
                            , attribute "role" "listbox"
                            , attribute "aria-label" "Emoji results"
                            ]
                            (List.map (reactionChoice actionTarget) results
                                ++ (if List.isEmpty results then
                                        [ p [ class "onyx-react-empty" ] [ text "No matches" ] ]

                                    else
                                        []
                                   )
                            )
                        ]
                    ]

        _ ->
            text ""


{-| One reaction grid choice (the unicode glyph as its visible
label, like the oracle trigger buttons). -}
reactionChoice : String -> Emoji.EmojiEntry -> Html Msg
reactionChoice actionTarget entry =
    button
        [ type_ "button"
        , class "onyx-react-choice"
        , attribute "role" "option"
        , attribute "aria-label" ("React to " ++ actionTarget ++ " with " ++ entry.shortcode)
        , attribute "title" entry.shortcode
        , onClick (App.ReactionPickerChoose entry.emoji)
        ]
        [ text entry.emoji ]


{-| Escape dismisses the open menu (mirroring the oracle menu
keydown; IME-claimed events yield to the IME). -}
menuEscapeDecoder : Model -> Decode.Decoder Msg
menuEscapeDecoder _ =
    Decode.field "isComposing" Decode.bool
        |> Decode.andThen
            (\composing ->
                if composing then
                    Decode.fail "ime"

                else
                    Decode.field "key" Decode.string
                        |> Decode.andThen
                            (\key ->
                                if key == "Escape" then
                                    Decode.succeed App.MessageMenuDismiss

                                else
                                    Decode.fail "not-escape"
                            )
            )


{-| Escape dismisses the open reaction picker (same IME-yielding
shape as the menu decoder). -}
pickerEscapeDecoder : Model -> Decode.Decoder Msg
pickerEscapeDecoder _ =
    Decode.field "isComposing" Decode.bool
        |> Decode.andThen
            (\composing ->
                if composing then
                    Decode.fail "ime"

                else
                    Decode.field "key" Decode.string
                        |> Decode.andThen
                            (\key ->
                                if key == "Escape" then
                                    Decode.succeed App.ReactionPickerClose

                                else
                                    Decode.fail "not-escape"
                            )
            )


editTitle : Model -> App.ChatMessage -> String
editTitle model m =
    case m.msgid of
        Nothing ->
            "Edited"

        Just msgid ->
            case App.revisionsFor model.editHistory msgid of
                [] ->
                    "Edited"

                revs ->
                    "Edited (" ++ String.fromInt (List.length revs) ++ " revisions)"


boostBar : Model -> String -> App.ChatMessage -> Html Msg
boostBar model target m =
    let
        groups =
            App.aggregateBoostGroups m.reactions model.ourNick

        summary =
            App.summarizeBoosts groups model.prefs.reactionDensity
    in
    if summary.hidden || (List.isEmpty summary.chips && summary.overflow <= 0) then
        text ""

    else
        div [ class "boost-bar", attribute "role" "group", attribute "aria-label" "Boosts" ]
            (List.map (boostChip model target m groups) summary.chips
                ++ (if summary.overflow > 0 then
                        [ span [ class "boost-pill boost-pill--more", attribute "aria-label" (String.fromInt summary.overflow ++ " more reaction types") ]
                            [ text ("+" ++ String.fromInt summary.overflow) ]
                        ]

                    else
                        []
                   )
            )


boostChip : Model -> String -> App.ChatMessage -> List App.BoostGroup -> { emoji : String, count : Int, mine : Bool, label : String } -> Html Msg
boostChip model target m groups chip =
    let
        group =
            List.filter (\g -> g.emoji == chip.emoji) groups |> List.head

        title =
            Maybe.withDefault chip.label (Maybe.map App.boostTitle group)

        kids =
            [ span [ class "boost-emoji", attribute "aria-hidden" "true" ] [ text chip.emoji ]
            , span [ class "boost-count" ] [ text (String.fromInt chip.count) ]
            ]
    in
    case ( model.prefs.reactionDensity, m.msgid, group ) of
        ( Prefs.ReactionCountsOnly, _, _ ) ->
            span [ class "boost-pill boost-pill--summary", attribute "aria-label" (String.fromInt chip.count ++ " total boosts") ] kids

        ( _, Just msgid, Just _ ) ->
            button
                [ class "boost-pill"
                , classList [ ( "you", chip.mine ) ]
                , attribute "aria-pressed" (if chip.mine then "true" else "false")
                , attribute "aria-label" (boostChipLabel chip.emoji chip.count)
                , attribute "title" title
                , onClick (App.ReactionSend target msgid chip.emoji)
                ]
                kids

        _ ->
            span [ class "boost-pill", attribute "title" title ] kids


{-| Stable boost chip name ("👍, 3 boosts"); whether it is yours rides
on `aria-pressed`, never in the name. -}
boostChipLabel : String -> Int -> String
boostChipLabel emoji count =
    emoji
        ++ ", "
        ++ String.fromInt count
        ++ (if count == 1 then
                " boost"

            else
                " boosts"
           )


{-| Row body: the caption as text plus one block per `[file]`
receipt (attached images/videos unfurl inline when the sink gate
passes, everything else renders a `FileChip` link with
`target=_blank`, so no `javascript:` href can reach the DOM),
plus one inline-media unfurl per direct image/video/audio URL,
plus the first-link OG preview card when fetched. -}
messageBody : Model -> String -> App.ChatMessage -> String -> List (Html Msg)
messageBody model target m display =
    let
        presented =
            Upload.extractAttachmentPresentation display
    in
    messageCaption target m presented.caption
        ++ List.map (attachmentCard model m) presented.attachments
        ++ mediaUnfurls model m presented
        ++ [ previewCard model m display ]


messageCaption : String -> App.ChatMessage -> String -> List (Html Msg)
messageCaption target m caption =
    let
        rendered =
            renderFormattedCaption target caption
    in
    case m.replyTo of
        Just ref ->
            replyContext target ref :: rendered

        Nothing ->
            rendered


renderFormattedCaption : String -> String -> List (Html Msg)
renderFormattedCaption convTarget caption =
    case MessageFormat.parse caption of
        [] ->
            [ text "" ]

        [ MessageFormat.Paragraph [ MessageFormat.Plain s ] ] ->
            [ text s ]

        blocks ->
            blocks
                |> List.map (renderFormatBlock convTarget)
                |> List.intersperse (Html.br [] [])


renderFormatBlock : String -> MessageFormat.Block -> Html Msg
renderFormatBlock convTarget block =
    case block of
        MessageFormat.Paragraph inlines ->
            span [] (List.map (renderFormatInline convTarget) inlines)

        MessageFormat.Quote inlines ->
            span [ class "onyx-inline-quote" ] (List.map (renderFormatInline convTarget) inlines)

        MessageFormat.CodeBlock { lang, code } ->
            div [ class "onyx-code-block" ]
                [ div [ class "onyx-code-head" ]
                    [ span [ class "onyx-code-lang" ] [ text (Maybe.withDefault "code" lang) ]
                    , button
                        [ type_ "button"
                        , class "onyx-code-copy"
                        , attribute "aria-label" "Copy code block"
                        , onClick (App.MessageCodeCopy code)
                        ]
                        [ text "Copy" ]
                    ]
                , Html.pre [] [ Html.code [] [ text code ] ]
                ]


renderFormatInline : String -> MessageFormat.Inline -> Html Msg
renderFormatInline convTarget inline =
    case inline of
        MessageFormat.Plain s ->
            text s

        MessageFormat.Bold s ->
            strong [] [ text s ]

        MessageFormat.Italic s ->
            Html.em [] [ text s ]

        MessageFormat.Strike s ->
            Html.s [] [ text s ]

        MessageFormat.Code s ->
            Html.code [ class "onyx-inline-code" ] [ text s ]

        MessageFormat.Link { url, label } ->
            a
                [ href url
                , target "_blank"
                , rel "noopener noreferrer"
                , class "onyx-inline-link"
                ]
                [ text label ]

        MessageFormat.Mention nick ->
            button
                [ type_ "button"
                , class "onyx-inline-mention"
                , attribute "aria-label" ("Open profile for " ++ nick)
                , onClick (App.UserProfileOpened { nick = nick, channel = convTarget })
                ]
                [ text ("@" ++ nick) ]

        MessageFormat.RoomRef room ->
            button
                [ type_ "button"
                , class "onyx-inline-room"
                , attribute "aria-label" ("Open room " ++ room)
                , onClick (App.ChannelSelect room)
                ]
                [ text room ]


{-| Reply context line (mirrors the oracle `shell-msg-reply` block:
sender plus the sanitized preview clipped to 80 chars). -}
replyContext : String -> App.ReplyRef -> Html Msg
replyContext target ref =
    if String.isEmpty (String.trim ref.from) then
        -- The parent is not in this buffer (gone, or never loaded):
        -- say so instead of rendering a blank quote.
        div [ class "shell-msg-reply shell-msg-reply--missing", attribute "aria-label" "Reply to an unavailable message" ]
            [ span [] [ text "Original message unavailable" ] ]

    else if String.isEmpty (String.trim ref.id) then
        div [ class "shell-msg-reply", attribute "aria-label" ("Replying to " ++ ref.from) ]
            [ span [ class "shell-msg-reply-from" ] [ text ref.from ]
            , span [] [ text (clippedReplyPreview ref.text) ]
            ]

    else
        button
            [ type_ "button"
            , class "shell-msg-reply shell-msg-reply--jump"
            , attribute "aria-label" ("Replying to " ++ ref.from)
            , attribute "title" ("Jump to message from " ++ ref.from)
            , onClick (App.ReplyJump { target = target, msgid = ref.id })
            ]
            [ span [ class "shell-msg-reply-from" ] [ text ref.from ]
            , span [] [ text (clippedReplyPreview ref.text) ]
            ]


clippedReplyPreview : String -> String
clippedReplyPreview text =
    let
        safe =
            App.sanitizePersistedReplyPreviewText text
    in
    if String.length safe > 80 then
        String.left 80 safe ++ "…"

    else
        safe


{-| Inline-media unfurl (mirrors `MediaUnfurl`): every direct
image/video/audio URL in the body renders an inline player gated by
the same sink policy as OG cards — auto-load for same-origin or
`previewableHosts` URLs, one explicit consent click otherwise, and a
link fallback once the element reports an error. Kind detection
reuses `classifyAttachmentKind` (extension allowlist); `KindFile`
stays fail-closed with no unfurl. -}
mediaUnfurls : Model -> App.ChatMessage -> Upload.AttachmentPresentation -> List (Html Msg)
mediaUnfurls model row presented =
    let
        privacy =
            App.liveUnfurlPrivacy model

        attached =
            Set.fromList (List.map .url presented.attachments)
    in
    if not privacy.linkPreviews then
        []

    else
        List.filterMap (mediaUnfurl model row privacy attached) (Upload.extractHttpUrls presented.caption)


mediaUnfurl : Model -> App.ChatMessage -> Upload.UnfurlPrefs -> Set.Set String -> String -> Maybe (Html Msg)
mediaUnfurl model row privacy attached href =
    if Set.member href attached then
        Nothing

    else
        case Upload.classifyAttachmentKind href Nothing of
            Upload.KindFile ->
                Nothing

            kind ->
                if Upload.isFirstPartyUploadUrl model.origin href || Upload.isPreviewableUrl href privacy then
                    Just (mediaElement model row kind (mediaNameFromUrl href) href)

                else
                    Nothing


{-| Shared `MediaUnfurl` element (mirrors the oracle `MediaUnfurl`:
credential-free same-origin or public http(s) hosts may load;
cross-origin stays behind consent; errors swap to the fallback
link; images open the lightbox dialog, whose focus trap and
return-focus live ports-side). -}
mediaElement : Model -> App.ChatMessage -> Upload.AttachmentKind -> Maybe String -> String -> Html Msg
mediaElement model row kind name href =
    div [ class "shell-msg-media" ]
        [ if Set.member href model.previewMediaFailed then
            mediaFallback kind href

          else if Upload.isFirstPartyUploadUrl model.origin href || Set.member (App.previewConsentKey row href) model.previewImagesAllowed then
            mediaPlayer kind name href

          else
            mediaConsent row kind href
        ]


mediaKindWord : Upload.AttachmentKind -> String
mediaKindWord kind =
    case kind of
        Upload.KindImage ->
            "image"

        Upload.KindVideo ->
            "video"

        Upload.KindAudio ->
            "audio"

        Upload.KindFile ->
            "file"


{-| A display name for a media URL: its last path segment, decoded and
bounded (attribute text only, never markup). -}
mediaNameFromUrl : String -> Maybe String
mediaNameFromUrl href =
    let
        path =
            href
                |> String.split "#"
                |> List.head
                |> Maybe.withDefault ""
                |> String.split "?"
                |> List.head
                |> Maybe.withDefault ""

        afterHost =
            case String.indexes "://" path of
                i :: _ ->
                    String.dropLeft (i + 3) path
                        |> String.split "/"
                        |> List.drop 1

                [] ->
                    String.split "/" path
    in
    afterHost
        |> List.filter (\seg -> not (String.isEmpty seg))
        |> List.reverse
        |> List.head
        |> Maybe.map (\seg -> Maybe.withDefault seg (Url.percentDecode seg))
        |> Maybe.andThen boundedMediaName


attachmentMediaName : Upload.ParsedAttachment -> Maybe String
attachmentMediaName attachment =
    case Maybe.andThen boundedMediaName attachment.name of
        Just name ->
            Just name

        Nothing ->
            mediaNameFromUrl attachment.url


boundedMediaName : String -> Maybe String
boundedMediaName raw =
    let
        clean =
            String.trim (Upload.stripBidiControls raw)
    in
    if String.isEmpty clean then
        Nothing

    else if String.length clean > 80 then
        Just (String.left 79 clean ++ "…")

    else
        Just clean


mediaPlayer : Upload.AttachmentKind -> Maybe String -> String -> Html Msg
mediaPlayer kind name href =
    let
        failed =
            Decode.succeed (App.PreviewMediaFailed href)

        named word =
            case name of
                Just n ->
                    word ++ " " ++ n

                Nothing ->
                    word
    in
    case kind of
        Upload.KindImage ->
            button
                [ type_ "button"
                , class "shell-msg-media-open"
                , attribute "aria-label" (named "Open image")
                , onClick (App.MediaLightboxOpen href)
                ]
                [ img
                    [ src href
                    , -- The button's name carries the file name; the image
                      -- itself stays decorative so it is not read twice.
                      attribute "alt" ""
                    , attribute "loading" "lazy"
                    , attribute "decoding" "async"
                    , attribute "referrerpolicy" "no-referrer"
                    , class "shell-msg-media-img"
                    , on "error" failed
                    ]
                    []
                ]

        Upload.KindVideo ->
            video
                [ src href
                , controls True
                , preload "none"
                , class "shell-msg-media-video"
                , attribute "playsinline" ""
                , attribute "aria-label" (named "Attached video")
                , attribute "loading" "lazy"
                , on "error" failed
                ]
                []

        Upload.KindAudio ->
            audio
                [ src href
                , controls True
                , preload "none"
                , class "shell-msg-media-audio"
                , attribute "aria-label" (named "Attached audio")
                , attribute "loading" "lazy"
                , on "error" failed
                ]
                []

        Upload.KindFile ->
            text ""


mediaConsent : App.ChatMessage -> Upload.AttachmentKind -> String -> Html Msg
mediaConsent row kind href =
    let
        word =
            mediaKindWord kind

        host =
            Upload.parseAbsoluteUrl href
                |> Maybe.map .host
                |> Maybe.withDefault href
    in
    button
        [ type_ "button"
        , class "shell-msg-media-consent"
        , onClick (App.PreviewImageAllow (App.previewConsentKey row href))
        , attribute "aria-label" ("Load external " ++ word ++ " from " ++ host)
        ]
        [ span [] [ text ("Load external " ++ word) ]
        , small [] [ text host ]
        ]


mediaFallback : Upload.AttachmentKind -> String -> Html Msg
mediaFallback kind url =
    let
        word =
            case kind of
                Upload.KindImage ->
                    "Image"

                Upload.KindVideo ->
                    "Video"

                Upload.KindAudio ->
                    "Audio"

                Upload.KindFile ->
                    "File"
    in
    a
        [ href url
        , target "_blank"
        , rel "noopener noreferrer"
        , class "shell-msg-link shell-msg-media-fallback"
        ]
        [ text (word ++ " preview unavailable — open attachment") ]


{-| Image lightbox dialog (mirrors `MessageImageLightbox`: modal
dialog with backdrop-click and Save/Close actions; Escape closes it
via the top-level subscription; the ports bridge mirrors
`createDialogFocus` (background isolation, scroll lock, Tab trap,
focus-in on open, return-focus on close). -}
mediaLightboxDialog : Model -> Html Msg
mediaLightboxDialog model =
    case model.mediaLightbox of
        Nothing ->
            text ""

        Just url ->
            div [ class "shell-msg-lightbox", attribute "role" "presentation" ]
                [ div
                    [ class "shell-msg-lightbox-backdrop"
                    , attribute "aria-hidden" "true"
                    , onClick App.MediaLightboxClose
                    ]
                    []
                , div
                    [ class "shell-msg-lightbox-dialog"
                    , attribute "role" "dialog"
                    , attribute "aria-modal" "true"
                    , attribute "aria-label" (Maybe.withDefault "Image" (Maybe.map (\n -> "Image: " ++ n) (mediaNameFromUrl url)))
                    , tabindex -1
                    ]
                    [ img
                        [ src url
                        , attribute "alt" (Maybe.withDefault "" (mediaNameFromUrl url))
                        , class "shell-msg-lightbox-img"
                        , attribute "referrerpolicy" "no-referrer"
                        ]
                        []
                    , div [ class "shell-msg-lightbox-actions" ]
                        [ button
                            [ type_ "button"
                            , class "shell-msg-lightbox-save"
                            , onClick (App.MediaSave url)
                            ]
                            [ text "Save" ]
                        , button
                            [ type_ "button"
                            , class "shell-msg-lightbox-close"
                            , attribute "aria-label" "Close"
                            , onClick App.MediaLightboxClose
                            ]
                            [ text "×" ]
                        ]
                    ]
                ]


{-| First-link OG card (mirrors `LinkPreviewCard`: preference-gated,
canonical URL re-validated at the sink, cross-origin thumbnails
behind an explicit consent click; same-origin thumbnails load
directly). -}
previewCard : Model -> App.ChatMessage -> String -> Html Msg
previewCard model row body =
    let
        privacy =
            App.liveUnfurlPrivacy model
    in
    if not privacy.linkPreviews then
        text ""

    else
        case previewUrlFor privacy body of
            Nothing ->
                text ""

            Just url ->
                case Dict.get url model.linkPreviews of
                    Just (Just card) ->
                        if previewSafe model card then
                            linkPreviewCard model row url card

                        else
                            text ""

                    _ ->
                        text ""


{-| First plain web link, media-kind hrefs left for media unfurls
(mirrors the oracle `previewUrl` memo). -}
previewUrlFor : Upload.UnfurlPrefs -> String -> Maybe String
previewUrlFor privacy body =
    Upload.pickPreviewUrl
        (List.filter
            (\href -> Upload.classifyAttachmentKind href Nothing == Upload.KindFile)
            (Upload.extractHttpUrls body)
        )
        privacy


{-| Sink gate (mirrors `isAutoLoadableHttpUrl`): the endpoint-derived
canonical URL must be credential-free same-origin or public http(s). -}
previewSafe : Model -> Upload.LinkPreview -> Bool
previewSafe model card =
    Upload.isSameOriginHttpUrl model.origin card.url
        || Upload.isPreviewableUrl card.url (App.liveUnfurlPrivacy model)


linkPreviewCard : Model -> App.ChatMessage -> String -> Upload.LinkPreview -> Html Msg
linkPreviewCard model row fetchedUrl card =
    let
        privacy =
            App.liveUnfurlPrivacy model

        -- The thumbnail obeys the live privacy settings (https-only,
        -- blocked hosts), not just the SSRF floor: an image that fails
        -- them gets neither an <img> nor a consent button.
        imageAllowed =
            not (String.isEmpty card.image)
                && (Upload.isFirstPartyUploadUrl model.origin card.image
                        || Upload.isPreviewableUrl card.image privacy
                   )

        thumbnail =
            if not imageAllowed then
                Nothing

            else if
                Upload.isFirstPartyUploadUrl model.origin card.image
                    || Set.member (App.previewConsentKey row card.image) model.previewImagesAllowed
            then
                Just card.image

            else
                Nothing

        consentNeeded =
            imageAllowed && thumbnail == Nothing

        -- The card opens the URL that was actually in the message (and
        -- fetched), never the page-supplied canonical, and always shows
        -- that destination's real host next to the page-supplied name.
        destination =
            fetchedUrl

        destinationHost =
            previewHost destination

        siteLabel =
            if String.isEmpty card.site then
                destinationHost

            else if String.toLower (String.trim card.site) == destinationHost then
                card.site

            else
                card.site ++ " · " ++ destinationHost
    in
    span [ class "shell-msg-preview" ]
        [ a
            [ href destination
            , class "shell-msg-preview-link"
            , target "_blank"
            , rel "noopener noreferrer"
            , attribute "title" destination
            , attribute "aria-label" ("Link preview: " ++ (if String.isEmpty card.title then destination else card.title) ++ " (" ++ destinationHost ++ ")")
            ]
            [ span [ class "shell-msg-preview-body" ]
                ([ if String.isEmpty siteLabel then
                    text ""

                   else
                    span [ class "shell-msg-preview-site" ] [ text siteLabel ]
                 , if String.isEmpty card.title then
                    text ""

                   else
                    span [ class "shell-msg-preview-title" ] [ text card.title ]
                 , if String.isEmpty card.description then
                    text ""

                   else
                    span [ class "shell-msg-preview-desc" ] [ text card.description ]
                 ]
                )
            ]
        , case thumbnail of
            Just image ->
                img
                    [ src image
                    , class "shell-msg-preview-thumb"
                    , attribute "alt" ""
                    , attribute "width" "72"
                    , attribute "height" "72"
                    , attribute "loading" "lazy"
                    , attribute "decoding" "async"
                    , attribute "referrerpolicy" "no-referrer"
                    ]
                    []

            Nothing ->
                if consentNeeded then
                    button
                        [ attribute "type" "button"
                        , class "shell-msg-preview-consent"
                        , attribute "aria-label" ("Load external preview image from " ++ previewHost card.image)
                        , onClick (PreviewImageAllow (App.previewConsentKey row card.image))
                        ]
                        [ text ("Load image from " ++ previewHost card.image) ]

                else
                    text ""
        ]


previewHost : String -> String
previewHost url =
    case Upload.parseAbsoluteUrl url of
        Just parsed ->
            -- parseAbsoluteUrl does not restrict host characters; an RLO
            -- inside the host would reverse the label itself.
            Upload.stripBidiControls parsed.host

        Nothing ->
            "external host"


{-| Attached `[file]` receipt block (mirrors `AttachmentBlock`):
attached images/videos unfurl through the shared media element when
the sink gate passes — first-party uploads are chat media, and
cross-origin ones additionally honor the link-preview preference
(whose consent click lives in the unfurl itself). Everything else
renders a `FileChip` link. -}
attachmentCard : Model -> App.ChatMessage -> Upload.ParsedAttachment -> Html Msg
attachmentCard model row attachment =
    let
        mediaKind =
            case attachment.kind of
                Upload.KindImage ->
                    Just Upload.KindImage

                Upload.KindVideo ->
                    Just Upload.KindVideo

                _ ->
                    Nothing
    in
    case mediaKind of
        Just kind ->
            if attachmentCanUnfurl model attachment.url then
                mediaElement model row kind (attachmentMediaName attachment) attachment.url

            else
                fileChip model attachment

        Nothing ->
            fileChip model attachment


attachmentCanUnfurl : Model -> String -> Bool
attachmentCanUnfurl model url =
    let
        privacy =
            App.liveUnfurlPrivacy model
    in
    (Upload.isFirstPartyUploadUrl model.origin url || Upload.isPreviewableUrl url privacy)
        && (Upload.isFirstPartyUploadUrl model.origin url || privacy.linkPreviews)


{-| Download chip (mirrors `FileChip`): name plus an optional size,
linked with `target=_blank`. The name is sender-chosen, so a chip that
does not point at this origin also shows the real destination host and
carries the full URL as its title. -}
fileChip : Model -> Upload.ParsedAttachment -> Html Msg
fileChip model attachment =
    let
        external =
            not (Upload.isSameOriginHttpUrl model.origin attachment.url)
    in
    a
        ([ href attachment.url
         , target "_blank"
         , rel "noopener noreferrer"
         , class "shell-msg-file"
         ]
            ++ (if external then
                    [ attribute "title" attachment.url ]

                else
                    []
               )
        )
        [ span [ class "shell-msg-file-name" ]
            [ text (Maybe.withDefault "File" (Maybe.map Upload.stripBidiControls attachment.name)) ]
        , case attachment.sizeLabel of
            Just size ->
                span [ class "shell-msg-file-size" ] [ text size ]

            Nothing ->
                text ""
        , if external then
            span [ class "shell-msg-file-size shell-msg-file-host" ] [ text (previewHost attachment.url) ]

          else
            text ""
        ]
