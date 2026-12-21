module View.Home exposing (home)

{-| Resume the last conversation and catch up on what arrived since. -}

import App exposing (Channel, Model, Msg(..))
import Dict
import FirstHour
import Ircx
import Html exposing (Html, button, div, h2, h3, li, p, section, span, text, ul)
import Html.Attributes exposing (attribute, class, disabled, id, tabindex, type_)
import Html.Events exposing (onClick)
import Nav
import RoomEvent


home : Model -> Html Msg
home model =
    let
        ( unread, read ) =
            List.partition Nav.isUnread (App.conversations model)

        ( needsYou, otherRooms ) =
            List.partition (\c -> c.highlights > 0 || not (App.isChannelName model c.name)) unread

        key =
            App.ircCaseKey model

        target =
            case model.activeChannel of
                Just name ->
                    Just name

                Nothing ->
                    model.homeResumeTarget

        targetKey =
            Maybe.map key target

        ( current, otherRead ) =
            List.partition (\c -> Just (key c.name) == targetKey) read

        -- Offer a stored target until it arrives in the live list. Once
        -- loaded, it belongs to either the unread list or the read list.
        resume =
            case ( current, model.activeChannel, model.homeResumeTarget ) of
                ( [], Nothing, Just name ) ->
                    if key name /= key model.ourNick && not (Dict.member (key name) model.channels) then
                        [ storedResumeRow model name ]

                    else
                        []

                _ ->
                    List.map (conversationRow model) current

        recent =
            otherRead |> List.sortBy (negate << Nav.activityAt) |> List.take 8

        nick =
            String.trim model.ourNick
    in
    section [ class "onyx-home", attribute "aria-labelledby" "home-title", attribute "data-testid" "home" ]
        [ div [ class "onyx-home-inner" ]
            [ h2 [ id "home-title", tabindex -1 ]
                [ text
                    (if String.isEmpty nick || App.isGuestNick nick || (model.accountName == Nothing && Dict.isEmpty model.channels) then
                        "Welcome to Onyx"

                     else
                        "Welcome, " ++ nick
                    )
                ]
            , coach model
            , rowGroup "home-resume" "Continue reading" resume
            , conversationGroup model "home-needs-you" "Needs you"
                (List.sortBy (\c -> ( negate c.highlights, negate c.unread, String.toLower c.name )) needsYou)
            , conversationGroup model "home-unread-rooms" "Unread rooms"
                (List.sortBy (negate << Nav.activityAt) otherRooms)
            , if List.isEmpty unread then
                text ""

              else
                div [ class "onyx-empty-actions onyx-home-actions onyx-home-catch-up" ]
                    [ button [ type_ "button", onClick HomeMarkAllCaughtUp ] [ text "Mark all caught up" ] ]
            , conversationGroup model "home-recent" "Recent conversations" recent
            , upcomingEvents model
            , div [ class "onyx-empty-actions onyx-home-actions" ]
                [ if model.connection == App.Offline then
                    button [ type_ "button", onClick ConnectionDialogOpen ] [ text "Connect" ]

                  else
                    text ""
                , button [ type_ "button", onClick BrowserOpen ] [ text "Browse rooms" ]
                , button [ type_ "button", onClick CreateRoomOpen ] [ text "Start a room" ]
                , button [ type_ "button", onClick FirstHourInvite ] [ text "Invite a friend" ]
                ]
            ]
        ]


upcomingEvents : Model -> Html Msg
upcomingEvents model =
    model.channels
        |> Dict.values
        |> List.filterMap
            (\channel ->
                Dict.get (Ircx.channelPropertyKey channel.name) model.props.channelProps
                    |> Maybe.andThen (Dict.get RoomEvent.propertyKey)
                    |> Maybe.andThen (RoomEvent.upcoming model.nowMs App.sanitizeEventTitle)
                    |> Maybe.map (\event -> ( channel.name, event ))
            )
        |> List.sortBy (Tuple.second >> .startsAt)
        |> List.take 4
        |> List.map
            (\( room, event ) ->
                li []
                    [ targetButton model
                        room
                        (event.title ++ " · " ++ (App.millisToIso (toFloat event.startsAt) |> String.left 16 |> String.replace "T" " ") ++ " UTC")
                        False
                        (ChannelSelect room)
                    ]
            )
        |> rowGroup "home-upcoming-events" "Upcoming room events"


conversationGroup : Model -> String -> String -> List Channel -> Html Msg
conversationGroup model headingId title channels =
    rowGroup headingId title (List.map (conversationRow model) channels)


rowGroup : String -> String -> List (Html Msg) -> Html Msg
rowGroup headingId title rows =
    case rows of
        [] ->
            text ""

        _ ->
            section [ class "onyx-home-group", attribute "aria-labelledby" headingId ]
                [ h3 [ id headingId ] [ text title ]
                , ul [ attribute "aria-labelledby" headingId ] rows
                ]


conversationRow : Model -> Channel -> Html Msg
conversationRow model channel =
    let
        isRoom =
            App.isChannelName model channel.name

        detail =
            if isRoom && channel.highlights > 0 then
                String.fromInt channel.highlights ++ (if channel.highlights == 1 then " mention" else " mentions")

            else if channel.unread > 0 then
                String.fromInt channel.unread ++ " unread"

            else
                ""

    in
    li []
        [ targetButton model channel.name detail False
            (if Nav.isUnread channel then
                HomeOpenUnread channel.name

             else
                ChannelSelect channel.name
            )
        ]


storedResumeRow : Model -> String -> Html Msg
storedResumeRow model name =
    let
        needsJoin =
            App.isChannelName model name

        attempted =
            needsJoin && model.browserAttemptedJoin == Just (String.toLower name)

        pending =
            attempted && model.browserJoinPhase == App.BrowserJoinPending

        offline =
            needsJoin && model.connection /= App.Live

        detail =
            if offline then
                "Connect to open"

            else if pending then
                "Joining…"

            else
                ""

        feedback =
            if attempted && model.browserJoinPhase == App.BrowserJoinRejected then
                model.channelJoinPrompt
                    |> Maybe.map .error
                    |> Maybe.withDefault "The server refused the join."

            else if attempted && model.browserJoinPhase == App.BrowserJoinUncertain then
                "The server did not confirm the join. Try again."

            else
                detail
    in
    li []
        [ targetButton model name detail (offline || pending) HomeResumeOpen
        , if String.isEmpty feedback || feedback == detail then
            text ""

          else
            p [ attribute "role" "status" ] [ text feedback ]
        ]


targetButton : Model -> String -> String -> Bool -> Msg -> Html Msg
targetButton model name detail unavailable action =
    let
        kind =
            if App.isChannelName model name then
                "Room"

            else
                "Direct message"
    in
    button
        [ type_ "button"
        , class "onyx-home-row"
        , attribute "aria-label" (String.join ", " (List.filter (not << String.isEmpty) [ name, kind, detail ]))
        , disabled unavailable
        , onClick action
        ]
        [ span [ class "onyx-home-row-name" ] [ text name ]
        , if String.isEmpty detail then
            text ""

          else
            span [ class "onyx-home-row-detail", attribute "aria-hidden" "true" ] [ text detail ]
        ]


coach : Model -> Html Msg
coach model =
    case FirstHour.coachTip model.firstHourSeen model.firstHourHandoff FirstHour.Home of
        Nothing ->
            text ""

        Just tip ->
            div [ class "onyx-first-hour", attribute "data-testid" "first-hour-home" ]
                [ span [] [ text tip.text ]
                , button [ type_ "button", onClick FirstHourDismiss ] [ text "Dismiss" ]
                ]
