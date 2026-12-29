module View.Rail exposing (rail)

{-| Rooms are alphabetical, direct messages newest first. The selected
tab decides which groups and filters the sidebar offers.
-}

import App exposing (Channel, Model, Msg(..))
import Avatar
import Dict
import Html exposing (Html, button, div, h2, h3, li, p, section, span, text, ul)
import Html.Attributes exposing (attribute, class, classList, id, tabindex, type_)
import Html.Events exposing (onClick)
import Html.Keyed as Keyed
import Modes
import Nav


rail : Model -> Html Msg
rail model =
    let
        ( collection, title ) =
            if Nav.isCollection model.navSection then
                ( Nav.idKey model.navSection, Nav.label model.navSection )

            else
                ( "all", "Conversations" )

        showRooms =
            model.navSection /= Nav.Messages

        showDirect =
            model.navSection /= Nav.Rooms

        filtering =
            model.railFilter /= Nav.FilterAll

        visible channel =
            if App.isChannelName model channel.name then showRooms else showDirect

        selected =
            App.conversations model
                |> List.filter visible
                |> List.filter (Nav.passesFilter model.railFilter model.starredChannels)

        ( roomList, direct ) =
            List.partition (\c -> App.isChannelName model c.name) selected

        ( favorites, rooms ) =
            roomList
                |> List.sortWith (\a b -> Modes.compareNicks a.name b.name)
                |> List.partition (Nav.passesFilter Nav.FilterFavorites model.starredChannels)

        ( starredDirect, plainDirect ) =
            List.partition (Nav.passesFilter Nav.FilterFavorites model.starredChannels) direct

        directMessages =
            List.sortBy (negate << Nav.activityAt) plainDirect

        allFavorites =
            favorites ++ List.sortBy (negate << Nav.activityAt) starredDirect

        shownTotal =
            List.length selected

        group showHeading headingId label items empty =
            if List.isEmpty items && (filtering || String.isEmpty empty) then
                text ""

            else
                conversationGroup model showHeading headingId label items empty
    in
    section
        [ class "onyx-rail"
        , id "client-rooms"
        , tabindex -1
        , attribute "aria-label" title
        , attribute "data-collection" collection
        ]
        [ div [ class "onyx-rail-heading" ]
            [ h2 [ id "rail-title" ] [ text title ]
            , span [ class "onyx-rail-total", attribute "aria-label" (countLabel shownTotal "conversation") ]
                [ text (String.fromInt shownTotal) ]
            ]
        , filterRow model
        , if model.navSection == Nav.Rooms then
            div [ class "onyx-rail-actions" ]
                [ button [ onClick App.BrowserOpen, class "onyx-rail-browse", type_ "button" ] [ text "Browse rooms" ]
                , button [ onClick App.CreateRoomOpen, class "onyx-rail-browse", type_ "button" ] [ text "Start a room" ]
                ]

          else if model.navSection == Nav.Messages then
            div [ class "onyx-rail-actions" ]
                [ button [ onClick App.QuickSwitchToggle, class "onyx-rail-browse", type_ "button" ] [ text "New message" ] ]

          else
            text ""
        , if filtering && List.isEmpty selected then
            p [ class "onyx-rail-empty onyx-rail-filter-empty", attribute "role" "status" ]
                [ text (filterEmptyCopy model.railFilter) ]

          else
            text ""
        , group True "rail-favorites-heading" "Favorites" allFavorites ""
        , group (showDirect || not (List.isEmpty allFavorites)) "rail-rooms-heading" "Rooms" rooms
            (if showRooms && List.isEmpty allFavorites then emptyRooms model else "")
        , group showRooms "rail-direct-heading" "Direct messages" directMessages
            (if showDirect then "Your direct conversations will appear here." else "")
        ]


{-| Single-select filter row: a group of toggle buttons, exactly one
pressed. -}
filterRow : Model -> Html Msg
filterRow model =
    div [ class "onyx-rail-filters", attribute "role" "group", attribute "aria-label" "Filter conversations" ]
        (List.map
            (\filter ->
                button
                    [ type_ "button"
                    , classList [ ( "onyx-rail-filter", True ), ( "onyx-rail-filter--on", model.railFilter == filter ) ]
                    , attribute "aria-pressed"
                        (if model.railFilter == filter then
                            "true"

                         else
                            "false"
                        )
                    , attribute "data-testid" ("rail-filter-" ++ Nav.filterKey filter)
                    , onClick (RailFilterSet filter)
                    ]
                    [ text (Nav.filterLabel filter) ]
            )
            (Nav.filtersFor model.navSection)
        )


filterEmptyCopy : Nav.Filter -> String
filterEmptyCopy filter =
    case filter of
        Nav.FilterUnread ->
            "Nothing unread. You are all caught up."

        Nav.FilterMentions ->
            "No mentions waiting for you."

        Nav.FilterFavorites ->
            "No favorites yet. Use /star in a room to keep it here."

        Nav.FilterAll ->
            ""


{-| `showHeading` is False when the group is the only one in a single-type
collection: the panel title already names it, so the list borrows that
title as its accessible name instead of repeating it visibly. -}
conversationGroup : Model -> Bool -> String -> String -> List Channel -> String -> Html Msg
conversationGroup model showHeading headingId label conversations emptyLabel =
    div [ class "onyx-rail-group" ]
        [ if showHeading then
            h3 [ id headingId ]
                [ text label
                , span [ class "onyx-rail-group-count", attribute "aria-hidden" "true" ]
                    [ text (String.fromInt (List.length conversations)) ]
                ]

          else
            text ""
        , if List.isEmpty conversations then
            p [ class "onyx-rail-empty" ] [ text emptyLabel ]

          else
            Keyed.ul
                [ attribute "aria-labelledby"
                    (if showHeading then
                        headingId

                     else
                        "rail-title"
                    )
                ]
                (List.map (\ch -> ( String.toLower ch.name, railItem model ch )) conversations)
        ]


emptyRooms : Model -> String
emptyRooms model =
    case model.connection of
        App.Registering ->
            "Connecting to Onyx. Your rooms will appear here."

        App.Offline ->
            "Reconnect to join a room. You can still read your recent chats."

        App.Live ->
            "Find a room to join, or start one of your own."


railItem : Model -> Channel -> Html Msg
railItem model channel =
    let
        active =
            Maybe.map (App.ircCaseKey model) model.activeChannel == Just (App.ircCaseKey model channel.name)

        memoCount =
            if room then
                Nothing

            else
                Maybe.map .count (App.offlineMemoFor model channel.name)

        room =
            App.isChannelName model channel.name

        memberLabel =
            if room then
                ", " ++ countLabel (Dict.size channel.members) "member"

            else
                ""

        away =
            not room && Dict.member (String.toLower channel.name) model.dmAway

        awayLabel =
            if away then
                ", away"

            else
                ""

        badgeCount =
            if channel.highlights > 0 then channel.highlights else channel.unread

        unreadLabel =
            if channel.unread > 0 then
                ", " ++ countLabel channel.unread "unread message"

            else
                ""

        mentionLabel =
            if channel.highlights > 0 then
                ", " ++ countLabel channel.highlights "mention"

            else
                ""

        memoLabel =
            case memoCount of
                Just count ->
                    if count > 0 then
                        ", " ++ countLabel count "offline memo"

                    else
                        ""

                Nothing ->
                    ""
    in
    li []
        [ button
            [ onClick (ChannelSelect channel.name)
            , type_ "button"
            , classList
                [ ( "onyx-rail-conversation", True )
                , ( "onyx-rail-active", active )
                , ( "onyx-rail-has-unread", Nav.isUnread channel )
                ]
            , attribute "aria-current" (if active then "true" else "false")
            , attribute "aria-label" (channel.name ++ awayLabel ++ memberLabel ++ unreadLabel ++ mentionLabel ++ memoLabel)
            , attribute "title" channel.name
            ]
            [ if room then
                text ""

              else
                span [ class "onyx-rail-avatar", attribute "aria-hidden" "true" ]
                    [ Avatar.view { name = channel.name, owner = False, size = Avatar.Sm, extraClass = "", hidden = True } ]
            , span [ class "onyx-rail-row-main" ]
                [ span [ class "onyx-rail-name" ] [ text channel.name ]
                , case ( room, lastLine channel ) of
                    ( False, Just preview ) ->
                        span [ class "onyx-rail-preview", attribute "aria-hidden" "true" ] [ text preview ]

                    _ ->
                        text ""
                ]
            , if away then
                span [ class "onyx-rail-away", attribute "data-testid" "dm-away" ] [ text "away" ]

              else
                text ""
            , if not room && Nav.activityAt channel > 0 then
                span [ class "onyx-rail-time", attribute "aria-hidden" "true" ] [ text (App.formatRowClock model.zone model.prefs.clock (Nav.activityAt channel)) ]

              else
                text ""
            , if badgeCount > 0 then
                span
                    [ classList
                        [ ( "onyx-rail-unread", True )
                        , ( "onyx-rail-mention", channel.highlights > 0 )
                        ]
                    , attribute "aria-hidden" "true"
                    ]
                    [ text ((if channel.highlights > 0 then "@" else "") ++ (if badgeCount > 99 then "99+" else String.fromInt badgeCount)) ]

              else
                text ""
            , case memoCount of
                Just n ->
                    if n > 0 then
                        span [ class "onyx-rail-offline", attribute "aria-hidden" "true" ] [ text (offlineStamp n) ]

                    else
                        text ""

                Nothing ->
                    text ""
            ]
        ]


{-| A preview and its clock refer to the same message. -}
lastLine : Channel -> Maybe String
lastLine channel =
    channel.messages
        |> List.filter (\m -> m.msgType /= "system" && m.msgType /= "mode" && m.msgType /= "event")
        |> List.head
        |> Maybe.map (\m -> String.left 80 (String.replace "\n" " " (App.displayBody m)))
        |> Maybe.andThen (\body -> if String.isEmpty (String.trim body) then Nothing else Just body)


countLabel : Int -> String -> String
countLabel count label =
    String.fromInt count ++ " " ++ label ++ (if count == 1 then "" else "s")


{-| Calm pending-memo stamp for a DM row (`1 offline` / `N offline`). -}
offlineStamp : Int -> String
offlineStamp count =
    String.fromInt count ++ " offline"
