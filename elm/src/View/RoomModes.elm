module View.RoomModes exposing (view)

{-| Compact, full-coverage Onyx Server room-mode & IRCX controls.
Dispatches typed mode/command intents through existing App messages so
users never have to memorize `/mode`, `/modex`, `/tempmode`, `/rename`,
or list-mode queries.
-}

import Html exposing (Html, button, div, h3, label, p, section, span, text)
import Html.Attributes exposing (attribute, class, type_)
import Html.Events exposing (onClick)
import Set exposing (Set)


type alias ModeDef =
    { flag : Char
    , label : String
    , hint : String
    }


coreModes : List ModeDef
coreModes =
    [ { flag = 'm', label = "Moderated (+m)", hint = "Only voiced/ops may speak" }
    , { flag = 'i', label = "Invite-only (+i)", hint = "Require invite to join" }
    , { flag = 't', label = "Topic ops-only (+t)", hint = "Only ops may edit topic" }
    , { flag = 'n', label = "No external (+n)", hint = "Block outside messages" }
    , { flag = 's', label = "Secret (+s)", hint = "Hide from room directory" }
    , { flag = 'C', label = "No CTCP (+C)", hint = "Block CTCP queries" }
    , { flag = 'T', label = "No notice (+T)", hint = "Drop non-op notices" }
    , { flag = 'N', label = "No nick (+N)", hint = "Lock nicks while joined" }
    , { flag = 'M', label = "Reg-moderated (+M)", hint = "Registered accounts speak" }
    , { flag = 'S', label = "TLS-only (+S)", hint = "Require encrypted TLS" }
    , { flag = 'g', label = "Free invite (+g)", hint = "Any member may invite" }
    ]


privacyModes : List ModeDef
privacyModes =
    [ { flag = 'c', label = "Privacy cloak (+c)", hint = "Mask host details" }
    , { flag = 'B', label = "No bots (+B)", hint = "Block bot accounts" }
    , { flag = 'K', label = "Knock-closed (+K)", hint = "Disable KNOCK" }
    ]


view :
    { channel : String
    , activeFlags : Set Char
    , privacyCapActive : Bool
    , onToggleFlag : Char -> Bool -> msg
    , onQueryList : String -> msg
    , onCompose : String -> msg
    }
    -> Html msg
view props =
    let
        renderToggle def =
            let
                on =
                    Set.member def.flag props.activeFlags
            in
            button
                [ type_ "button"
                , class "onyx-mode-toggle"
                , attribute "aria-pressed" (if on then "true" else "false")
                , attribute "title" def.hint
                , onClick (props.onToggleFlag def.flag (not on))
                ]
                [ text def.label ]

        modes =
            if props.privacyCapActive then
                coreModes ++ privacyModes

            else
                coreModes
    in
    section [ class "onyx-room-modes", attribute "aria-label" ("Room modes for " ++ props.channel) ]
        [ h3 [] [ text "Room modes" ]
        , div [ class "onyx-mode-grid" ] (List.map renderToggle modes)
        , h3 [] [ text "Access & list modes" ]
        , div [ class "onyx-mode-row" ]
            [ button [ type_ "button", onClick (props.onQueryList "+b") ] [ text "Bans (+b)" ]
            , button [ type_ "button", onClick (props.onQueryList "+e") ] [ text "Exceptions (+e)" ]
            , button [ type_ "button", onClick (props.onQueryList "+I") ] [ text "Invites (+I)" ]
            , button [ type_ "button", onClick (props.onQueryList "+Z") ] [ text "Quiets (+Z)" ]
            ]
        , h3 [] [ text "IRCX & room tools" ]
        , div [ class "onyx-mode-row" ]
            [ button [ type_ "button", onClick (props.onCompose ("/modex " ++ props.channel)) ] [ text "Named modes (MODEX)" ]
            , button [ type_ "button", onClick (props.onCompose ("/mode " ++ props.channel ++ " +k ")) ] [ text "Set key (+k)" ]
            , button [ type_ "button", onClick (props.onCompose ("/mode " ++ props.channel ++ " +l ")) ] [ text "Set limit (+l)" ]
            , button [ type_ "button", onClick (props.onCompose ("/tempmode ADD " ++ props.channel ++ " +m 300")) ] [ text "Timed mode" ]
            , button [ type_ "button", onClick (props.onCompose ("/rename #")) ] [ text "Rename room" ]
            ]
        , p [ class "onyx-empty-small" ] [ text "Mode edits honor the server's advertised per-line MODES limit." ]
        ]
