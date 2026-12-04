module View.AccessDesk exposing (view)

import AccessDesk
import App exposing (Model, Msg(..))
import Html exposing (Html, button, code, div, h4, input, label, li, option, p, section, select, text, ul)
import Html.Attributes exposing (attribute, class, disabled, for, id, selected, type_, value)
import Html.Events exposing (onClick, onInput)
import Ircx


view : Model -> String -> Html Msg
view model room =
    if App.accessDeskAvailable model room then
        let
            key =
                Ircx.channelPropertyKey room

            desk =
                if model.accessDesk.room == key then
                    model.accessDesk

                else
                    AccessDesk.blank

            action =
                AccessDeskAction room

            levels =
                App.accessDeskLevels model room

            waiting =
                desk.pending /= Nothing

            entries =
                Ircx.sortAccessEntries desk.entries

            notice =
                if waiting then
                    if desk.loaded then
                        "Waiting for the server to confirm the change."

                    else
                        "Loading access rules."

                else
                    desk.feedback
        in
        section [ class "onyx-room-access", attribute "aria-label" "Room access rules" ]
            [ div [ class "onyx-room-access-head" ]
                [ h4 [] [ text "Access rules" ]
                , button [ type_ "button", id "room-access-refresh", class "onyx-steward-btn", disabled waiting, onClick (action AccessDesk.Refresh) ]
                    [ text
                        (if desk.loaded then
                            "Refresh access rules"

                         else
                            "Load access rules"
                        )
                    ]
                ]
            , if notice == "" then
                text ""

              else
                p [ attribute "role" "status", class "onyx-room-access-note" ] [ text notice ]
            , if desk.loaded then
                div [ class "onyx-room-access-body" ]
                    [ ruleList action levels waiting entries
                    , removal action desk
                    , addForm action levels desk
                    ]

              else
                text ""
            ]

    else
        text ""


ruleList : (AccessDesk.Action -> Msg) -> List Ircx.AccessLevel -> Bool -> List Ircx.AccessEntry -> Html Msg
ruleList action levels waiting entries =
    if List.isEmpty entries then
        p [ class "onyx-room-access-note" ] [ text "No access rules." ]

    else
        ul [ class "onyx-room-access-list", attribute "aria-label" "Current access rules" ]
            (List.map
                (\entry ->
                    li [ class "onyx-room-access-row" ]
                        [ div [ class "onyx-room-access-rule" ]
                            [ code [] [ text entry.mask ]
                            , p [ class "onyx-room-access-note" ]
                                [ text (Ircx.accessLevelLabel entry.level ++ " · " ++ Ircx.formatAccessDuration entry.duration)
                                ]
                            ]
                        , if List.member entry.level levels then
                            button
                                [ type_ "button"
                                , class "onyx-steward-btn"
                                , disabled waiting
                                , attribute "aria-label" ("Review removal of " ++ Ircx.accessLevelLabel entry.level ++ " rule for " ++ entry.mask)
                                , onClick (action (AccessDesk.ReviewRemove entry))
                                ]
                                [ text "Remove" ]

                          else
                            text ""
                        ]
                )
                entries
            )


removal : (AccessDesk.Action -> Msg) -> AccessDesk.State -> Html Msg
removal action desk =
    case desk.remove of
        Just entry ->
            div [ class "onyx-room-access-review", attribute "role" "group", attribute "aria-label" "Review access rule removal" ]
                [ p [] [ text ("Remove " ++ Ircx.accessLevelLabel entry.level ++ " rule for "), code [] [ text entry.mask ], text "?" ]
                , div [ class "onyx-steward-actions" ]
                    [ button [ type_ "button", id "room-access-cancel", class "onyx-steward-btn", onClick (action AccessDesk.CancelRemove) ] [ text "Cancel" ]
                    , button [ type_ "button", class "onyx-steward-btn", onClick (action AccessDesk.ConfirmRemove) ] [ text "Remove rule" ]
                    ]
                ]

        Nothing ->
            text ""


addForm : (AccessDesk.Action -> Msg) -> List Ircx.AccessLevel -> AccessDesk.State -> Html Msg
addForm action levels desk =
    let
        waiting =
            desk.pending /= Nothing
    in
    div [ class "onyx-room-access-form" ]
        [ label [ class "onyx-steward-label", for "room-access-level" ] [ text "Access level" ]
        , select [ id "room-access-level", class "onyx-steward-field", disabled waiting, onInput (AccessDesk.Level >> action) ]
            (List.map
                (\level ->
                    option [ value (Ircx.accessLevelName level), selected (level == desk.level) ] [ text (Ircx.accessLevelLabel level) ]
                )
                levels
            )
        , label [ class "onyx-steward-label", for "room-access-mask" ] [ text "Nickname or host mask" ]
        , input
            [ id "room-access-mask", class "onyx-steward-field", value desk.mask, disabled waiting, onInput (AccessDesk.Mask >> action), attribute "autocomplete" "off" ]
            []
        , label [ class "onyx-steward-label", for "room-access-duration" ] [ text "Duration in seconds (optional)" ]
        , input
            [ id "room-access-duration", class "onyx-steward-field", value desk.seconds, disabled waiting, onInput (AccessDesk.Duration >> action), attribute "inputmode" "numeric" ]
            []
        , button [ type_ "button", class "onyx-steward-btn onyx-steward-btn-primary", disabled waiting, onClick (action AccessDesk.Add) ] [ text "Add access rule" ]
        ]
