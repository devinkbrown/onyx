module View.Community exposing (route)

import App exposing (Model, Msg(..))
import Community
import Html exposing (Html, a, article, div, h1, h2, h3, input, label, li, p, section, span, text, ul)
import Html.Attributes exposing (attribute, class, href, id, type_, value)
import Html.Events exposing (onInput)
import Invite
import Stats
import View.PublicFrame exposing (frame)


route : Model -> List (Html Msg)
route model =
    [ frame model "/community/" "Onyx community" Nothing [ directory model ] ]


directory : Model -> Html Msg
directory model =
    let
        feed =
            App.statsFeedState model

        query =
            String.toLower (String.trim model.statsRoomQuery)

        otherRooms =
            model.statsIndex
                |> Maybe.map .channels
                |> Maybe.withDefault []
                |> List.filter
                    (\room ->
                        String.startsWith "#" room.channel
                            && String.toLower room.channel /= Community.mainRoom
                            && Invite.roomName room.channel == Just room.channel
                    )

        matches room =
            String.contains query (String.toLower (room.channel ++ " " ++ room.topic))
    in
    article [ class "community-directory" ]
        [ h1 [ class "site-display-sm" ] [ text "Explore Onyx rooms" ]
        , p [ class "site-lede" ] [ text "Pick a room by what people talk about. You can join from your browser." ]
        , section [ class "community-featured", attribute "aria-labelledby" "main-room-heading" ]
            [ div []
                [ p [ class "community-kicker" ] [ text "Main room" ]
                , h2 [ id "main-room-heading" ] [ text Community.mainRoom ]
                , p [] [ text Community.mainRoomDescription ]
                ]
            , a [ class "site-cta-primary", href (Community.inviteHref Community.mainRoom) ] [ text ("Join " ++ Community.mainRoom) ]
            ]
        , section [ attribute "aria-labelledby" "public-rooms-heading" ]
            [ h2 [ id "public-rooms-heading" ] [ text "More public rooms" ]
            , p [ class "community-feed", attribute "role" "status" ] [ text (directoryStatus feed) ]
            , if List.isEmpty otherRooms then
                text ""

              else
                div []
                    [ label [ class "community-search" ]
                        [ span [] [ text "Search public rooms" ]
                        , input [ type_ "search", value model.statsRoomQuery, onInput StatsQueryInput ] []
                        ]
                    , case List.filter matches otherRooms |> List.sortBy (.channel >> String.toLower) of
                        [] ->
                            p [] [ text "No rooms match that search." ]

                        rooms ->
                            ul [ class "community-cards" ] (List.map roomCard rooms)
                    ]
            ]
        ]


directoryStatus : Stats.FeedState -> String
directoryStatus feed =
    case feed of
        Stats.FeedCurrent ->
            "Rooms listed by the latest public directory."

        Stats.FeedPartial ->
            "The public directory returned part of the room list."

        Stats.FeedStale ->
            "This room list is from an older public directory update."

        Stats.FeedLoading ->
            "Loading the public room directory…"

        _ ->
            "The current public directory is unavailable. You can still open #root."


roomCard : Stats.StatsChannel -> Html Msg
roomCard room =
    let
        metaParts =
            List.filter (not << String.isEmpty)
                [ if room.present > 0 then
                    String.fromInt room.present ++ (if room.present == 1 then " person here" else " people here")

                  else
                    ""
                , if room.messages > 0 then
                    String.fromInt room.messages ++ " messages"

                  else
                    ""
                ]
    in
    li [ class "community-card" ]
        [ h3 [] [ text room.channel ]
        , if List.isEmpty metaParts then
            text ""

          else
            p [ class "community-card-meta" ] [ text (String.join " · " metaParts) ]
        , if String.isEmpty room.topic then
            text ""

          else
            p [] [ text room.topic ]
        , a [ class "site-cta-secondary", href (Community.inviteHref room.channel) ] [ text ("Join " ++ room.channel) ]
        ]
