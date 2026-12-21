module View.OperDesk exposing (view)

{-| Operator & Event Spine desk. Surfaces Onyx Server's network-wide
EVENT categories, OBSERVE masks, broadcast, mesh topology (LINKS, MAP,
NETSTAT, ROUTE, NETHEALTH), REHASH, PRIVS, and +z GAG without requiring
memorized slash commands.
-}

import Html exposing (Html, button, div, h3, p, section, text)
import Html.Attributes exposing (attribute, class, type_)
import Html.Events exposing (onClick)
import Spine


view :
    { isOper : Bool
    , subscriptions : List String
    , onCommand : String -> msg
    }
    -> Html msg
view props =
    if not props.isOper then
        text ""

    else
        section [ class "onyx-oper-desk", attribute "aria-label" "Operator and Event Spine desk" ]
            [ h3 [] [ text "Operator & Event Spine" ]
            , p [ class "onyx-empty-small" ] [ text "Subscribe to network-wide Event Spine categories or inspect mesh health." ]
            , div [ class "onyx-oper-grid" ]
                (List.map
                    (\category ->
                        let
                            subscribed =
                                List.any (\entry -> String.contains category (String.toUpper entry)) props.subscriptions
                        in
                        button
                            [ type_ "button"
                            , attribute "aria-pressed" (if subscribed then "true" else "false")
                            , onClick (props.onCommand ("/events " ++ (if subscribed then "del " else "add ") ++ category))
                            ]
                            [ text category ]
                    )
                    Spine.operEventCategories
                )
            , div [ class "onyx-mode-row" ]
                [ button [ type_ "button", onClick (props.onCommand "/events list") ] [ text "List events" ]
                , button [ type_ "button", onClick (props.onCommand "/observe list") ] [ text "Observe list" ]
                , button [ type_ "button", onClick (props.onCommand "/observe ") ] [ text "Watch mask…" ]
                , button [ type_ "button", onClick (props.onCommand "/broadcast ") ] [ text "Broadcast…" ]
                , button [ type_ "button", onClick (props.onCommand "/links") ] [ text "LINKS" ]
                , button [ type_ "button", onClick (props.onCommand "/map") ] [ text "MAP" ]
                , button [ type_ "button", onClick (props.onCommand "/netstat") ] [ text "NETSTAT" ]
                , button [ type_ "button", onClick (props.onCommand "/nethealth") ] [ text "NETHEALTH" ]
                , button [ type_ "button", onClick (props.onCommand "/route") ] [ text "ROUTE" ]
                , button [ type_ "button", onClick (props.onCommand "/privs") ] [ text "PRIVS" ]
                , button [ type_ "button", onClick (props.onCommand "/rehash") ] [ text "REHASH" ]
                , button [ type_ "button", onClick (props.onCommand "/gag ") ] [ text "Gag user (+z)…" ]
                ]
            ]
