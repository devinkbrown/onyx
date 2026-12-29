module View.QuickSwitch exposing (Item, view)

{-| Quick Switcher (`Cmd/Ctrl+K`) modal for instant navigation across
rooms, DMs, settings, and common actions. Pure view; supports
ArrowUp/ArrowDown/Enter/Escape keyboard selection and backdrop dismiss.
-}

import Html exposing (Html, button, div, h2, input, li, p, span, text, ul)
import Html.Attributes exposing (attribute, class, classList, id, placeholder, type_, value)
import Html.Events exposing (on, onClick, onInput)
import Json.Decode as Decode


type alias Item msg =
    { label : String
    , kind : String
    , onPick : msg
    }


view :
    { query : String
    , activeIndex : Int
    , items : List (Item msg)
    , onQuery : String -> msg
    , onMove : Int -> msg
    , onClose : msg
    }
    -> Html msg
view props =
    let
        needle =
            String.toLower (String.trim props.query)

        visible =
            (if String.isEmpty needle then
                props.items

             else
                List.filter (\item -> String.contains needle (String.toLower item.label) || String.contains needle (String.toLower item.kind)) props.items
            )
                |> List.take 20

        count =
            List.length visible

        clamped =
            if count == 0 then
                0

            else
                modBy count props.activeIndex

        activeItem =
            List.drop clamped visible |> List.head

        keyDecoder =
            Decode.field "key" Decode.string
                |> Decode.andThen
                    (\key ->
                        case key of
                            "ArrowDown" ->
                                Decode.succeed ( props.onMove 1, True )

                            "ArrowUp" ->
                                Decode.succeed ( props.onMove -1, True )

                            "Escape" ->
                                Decode.succeed ( props.onClose, True )

                            "Enter" ->
                                case activeItem of
                                    Just item ->
                                        Decode.succeed ( item.onPick, True )

                                    Nothing ->
                                        Decode.fail "no active item"

                            _ ->
                                Decode.fail "ignored"
                    )
                |> Decode.map (\pair -> { message = Tuple.first pair, stopPropagation = Tuple.second pair, preventDefault = Tuple.second pair })
    in
    div [ class "onyx-quickswitch-veil", attribute "role" "presentation" ]
        [ div [ class "onyx-quickswitch-backdrop", attribute "aria-hidden" "true", onClick props.onClose ] []
        , div
            [ class "onyx-quickswitch-panel"
            , attribute "role" "dialog"
            , attribute "aria-modal" "true"
            , attribute "aria-label" "Quick switcher"
            ]
            [ div [ class "onyx-mode-row" ]
                [ h2 [ class "onyx-thread-title" ] [ text "Quick switcher" ]
                , button
                    [ type_ "button"
                    , attribute "aria-label" "Close quick switcher"
                    , attribute "data-dialog-close" "true"
                    , onClick props.onClose
                    ]
                    [ text "Close" ]
                ]
            , input
                [ type_ "search"
                , id "onyx-quickswitch-input"
                , class "onyx-quickswitch-input"
                , placeholder "Jump to a room, person, or action…"
                , value props.query
                , onInput props.onQuery
                , Html.Events.custom "keydown" keyDecoder
                , attribute "autocomplete" "off"
                , attribute "role" "combobox"
                , attribute "aria-expanded" "true"
                , attribute "aria-controls" "onyx-quickswitch-list"
                , attribute "aria-autocomplete" "list"
                , attribute "aria-activedescendant"
                    (if count == 0 then
                        ""

                     else
                        "onyx-quickswitch-opt-" ++ String.fromInt clamped
                    )
                ]
                []
            , if List.isEmpty visible then
                p [ class "onyx-empty-small", attribute "role" "status" ] [ text "No matching rooms or actions." ]

              else
                ul [ id "onyx-quickswitch-list", class "onyx-quickswitch-list", attribute "role" "listbox", attribute "aria-label" "Quick switch results" ]
                    (List.indexedMap
                        (\idx item ->
                            li
                                [ id ("onyx-quickswitch-opt-" ++ String.fromInt idx)
                                , class "onyx-quickswitch-item"
                                , attribute "role" "option"
                                , attribute "aria-selected"
                                    (if idx == clamped then
                                        "true"

                                     else
                                        "false"
                                    )
                                ]
                                [ button
                                    [ type_ "button"
                                    , classList [ ( "is-active", idx == clamped ) ]
                                    , onClick item.onPick
                                    ]
                                    [ span [ class "onyx-quickswitch-label" ] [ text item.label ]
                                    , span [ class "onyx-quickswitch-kind" ] [ text item.kind ]
                                    ]
                                ]
                        )
                        visible
                    )
            , div [ class "onyx-quickswitch-foot", attribute "aria-hidden" "true" ]
                [ span [] [ text (String.fromInt count ++ (if count == 1 then " result" else " results")) ]
                , span [ class "onyx-quickswitch-keys" ] [ text "↑↓ Navigate · ↵ Open · Esc Close" ]
                ]
            ]
        ]
