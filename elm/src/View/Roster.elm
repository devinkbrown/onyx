module View.Roster exposing (roster)

{-| Member roster grouped by resolved role — network operators,
founders, owners, admins, ops, half-ops, voice, then plain members —
each with a count. Role resolution follows the learned ISUPPORT
PREFIX declaration order first (mirroring `memberGroups.ts`), so an
exotic server letter ranks instead of dropping.
-}

import App exposing (Member, Model, Msg(..))
import Avatar
import Dict
import Html exposing (Html, button, div, h2, li, section, h3, span, text, ul)
import Html.Attributes exposing (attribute, class, classList, id, title, type_)
import Html.Events exposing (onClick)
import Html.Lazy as Lazy
import Modes
import View.Stewardship exposing (roomCareButton)


roster : Model -> Html Msg
roster model =
    let
        channel =
            model.activeChannel
                |> Maybe.andThen (\name -> Dict.get (App.ircCaseKey model name) model.channels)

        count =
            Maybe.map (.members >> Dict.size >> String.fromInt) channel
    in
    section [ class "onyx-roster", id "client-members", attribute "aria-labelledby" "room-members-title" ]
        [ div [ class "onyx-roster-head" ]
            [ h2 [ id "room-members-title" ] [ text "Members" ]
            , case count of
                Just total ->
                    span [ class "onyx-roster-count", attribute "aria-label" (total ++ " people in this room") ] [ text total ]

                Nothing ->
                    text ""
            , button
                [ type_ "button", class "onyx-roster-close", attribute "aria-label" "Close members", onClick CloseClientMembers ]
                [ span [ class "onyx-icon", attribute "data-icon" "close", attribute "aria-hidden" "true" ] [] ]
            ]
        , case channel of
            Nothing ->
                div [ class "onyx-roster-empty" ] [ text "The member list is unavailable." ]

            Just room ->
                div [ class "onyx-roster-body" ]
                    [ if Dict.isEmpty room.members then
                        div [ class "onyx-roster-empty" ] [ text "No members listed yet." ]

                      else
                        Lazy.lazy3 rosterGroups room.members model.isupport.prefixOrder model.isupport.modeToPrefix
                    ]
        , case channel of
            Nothing ->
                text ""

            Just room ->
                div [ class "onyx-roster-footer" ]
                    [ roomCareButton model room.name
                    , if App.canOpenModerationPanel model room.name then
                        button
                            [ type_ "button"
                            , id "room-moderation-open"
                            , class "onyx-roster-moderation"
                            , attribute "aria-haspopup" "dialog"
                            , onClick (ModerationPanelOpen room.name)
                            ]
                            [ text "Moderation" ]

                      else
                        text ""
                    ]
        ]


rosterGroups : Dict.Dict String Member -> List Char -> Dict.Dict Char Char -> Html Msg
rosterGroups channelMembers prefixOrder modeToPrefix =
    let
        withRoles =
            List.map
                (\m -> ( Modes.resolveRole m.modes prefixOrder modeToPrefix, m ))
                (Dict.values channelMembers)

        group key =
            withRoles
                |> List.filter (\( role, _ ) -> role.key == key)
                |> List.sortWith (\( _, a ) ( _, b ) -> Modes.compareNicks a.nick b.nick)
    in
    div []
        (Modes.roleSequence
            |> List.concatMap
                (\key ->
                    case group key of
                        [] ->
                            []

                        members ->
                            [ div [ class "onyx-roster-group" ]
                                [ h3 []
                                    [ span [] [ text (Modes.groupLabelFor key) ]
                                    , span [ class "onyx-roster-group-count" ] [ text (String.fromInt (List.length members)) ]
                                    ]
                                , ul [] (List.map (\( role, m ) -> rosterRow role m) members)
                                ]
                            ]
                )
        )


rosterRow : Modes.ResolvedRole -> Member -> Html Msg
rosterRow role member =
    li
        [ classList
            [ ( "onyx-member", True )
            , ( "onyx-away", member.away )
            ]
        ]
        [ button
            [ attribute "type" "button"
            , class "onyx-member-row"
            , attribute "aria-label" ("View network profile for " ++ member.nick ++ (if member.away then ", away" else ""))
            , onClick (App.WhoisRequest member.nick)
            ]
            [ Avatar.view
                { name = member.nick
                , owner = role.key == "owner" || role.key == "founder"
                , size = Avatar.Sm
                , extraClass = ""
                , hidden = True
                }
            , span [ class "onyx-member-nick", title member.nick ] [ text member.nick ]
            , span [ class "onyx-member-presence-dot", classList [ ( "is-away", member.away ) ], attribute "aria-hidden" "true" ] []
            ]
        ]
