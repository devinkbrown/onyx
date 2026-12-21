module View.QuickSwitch exposing (Item, view)

{-| Quick Switcher (`Cmd/Ctrl+K`) modal for instant navigation across
rooms, DMs, settings, and common actions. Pure view; filtering stays
trivial and fast.
-}

import Html exposing (Html, button, div, h2, input, li, span, text, ul)
import Html.Attributes exposing (attribute, class, placeholder, type_, value)
import Html.Events exposing (onClick, onInput)


type alias Item msg =
    { label : String
    , kind : String
    , onPick : msg
    }


view :
    { query : String
    , items : List (Item msg)
    , onQuery : String -> msg
    , onClose : msg
    }
    -> Html msg
view props =
    let
        needle =
            String.toLower (String.trim props.query)

        visible =
            if String.isEmpty needle then
                props.items

            else
                List.filter (\item -> String.contains needle (String.toLower item.label) || String.contains needle (String.toLower item.kind)) props.items
    in
    div [ class "onyx-quickswitch-veil", attribute "role" "presentation" ]
        [ div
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
                , class "onyx-quickswitch-input"
                , placeholder "Jump to a room, person, or action…"
                , value props.query
                , onInput props.onQuery
                , attribute "autocomplete" "off"
                ]
                []
            , ul [ class "onyx-quickswitch-list", attribute "aria-label" "Quick switch results" ]
                (List.take 20 visible
                    |> List.map
                        (\item ->
                            li [ class "onyx-quickswitch-item" ]
                                [ button [ type_ "button", onClick item.onPick ]
                                    [ span [] [ text item.label ]
                                    , span [ class "onyx-quickswitch-kind" ] [ text item.kind ]
                                    ]
                                ]
                        )
                )
            ]
        ]
