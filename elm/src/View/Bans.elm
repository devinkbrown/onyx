module View.Bans exposing (moderationPanel)

import App exposing (BanAddForm, BanEntry, BanListView(..), ConnectionState(..), Model, Msg(..), UnbanReview, banListViewFor)
import Dict
import Html exposing (Html, button, code, div, h2, h3, input, label, li, option, p, section, select, span, text, ul)
import Html.Attributes exposing (attribute, checked, class, disabled, for, id, placeholder, type_, value)
import Html.Events exposing (onCheck, onClick, onInput)
import Moderation exposing (PanelSection(..))
import Modes
import Prefs
import Set
import View.AccessDesk
import View.RoomModes


moderationPanel : Model -> Html Msg
moderationPanel model =
    case model.moderationPanel of
        Just panel ->
            if App.canOpenModerationPanel model panel.room then
                moderationDialog model panel.room panel.section

            else
                text ""

        Nothing ->
            text ""


moderationDialog : Model -> String -> PanelSection -> Html Msg
moderationDialog model room active =
    let
        live =
            model.connection == Live

        tab panelSection name =
            button
                [ type_ "button"
                , attribute "aria-pressed" (if active == panelSection then "true" else "false")
                , onClick (ModerationPanelSection panelSection)
                ]
                [ text name ]

        content =
            case active of
                Blocks ->
                    activeBlocks model room live
                        :: (reviewDialog model room
                                ++ [ div [ class "onyx-moderation-forms" ]
                                        (addForm model room live ++ deskBanForm model room live)
                                   ]
                           )

                People ->
                    [ div [ class "onyx-moderation-forms" ]
                        (deskMemberForm model room live ++ deskInviteForm model room live)
                    ]

                Access ->
                    deskToggles model room live ++ [ View.AccessDesk.view model room ]

                Activity ->
                    deskActivity model room ++ [ protocolDisclosure model room ]
    in
    div [ class "onyx-moderation-layer" ]
        [ div [ class "onyx-moderation-backdrop", attribute "aria-hidden" "true", onClick ModerationPanelClose ] []
        , section
            [ id "room-moderation"
            , class "onyx-moderation-panel"
            , attribute "role" "dialog"
            , attribute "aria-modal" "true"
            , attribute "aria-labelledby" "room-moderation-title"
            ]
            [ div [ class "onyx-moderation-header" ]
                [ div []
                    [ p [ class "onyx-moderation-room" ] [ text room ]
                    , h2 [ id "room-moderation-title" ] [ text "Room moderation" ]
                    ]
                , button
                    [ type_ "button"
                    , class "onyx-moderation-close"
                    , attribute "aria-label" "Close moderation"
                    , onClick ModerationPanelClose
                    ]
                    [ span [ class "onyx-icon", attribute "data-icon" "close", attribute "aria-hidden" "true" ] [] ]
                ]
            , div [ class "onyx-moderation-nav", attribute "role" "group", attribute "aria-label" "Moderation sections" ]
                [ tab Blocks "Blocks", tab People "People", tab Access "Access", tab Activity "Activity" ]
            , div [ class "onyx-moderation-content" ]
                ((if live then
                    []

                  else
                    [ p [ class "onyx-moderation-offline", attribute "role" "status" ]
                        [ text "Reconnect to send room changes." ]
                    ]
                 )
                    ++ content
                )
            ]
        ]


activeBlocks : Model -> String -> Bool -> Html Msg
activeBlocks model room live =
    let
        view =
            banListViewFor model room
    in
    section [ class "onyx-moderation-card", attribute "data-testid" "ban-list-panel" ]
        ([ div [ class "onyx-moderation-card-head" ]
            [ h3 [] [ text "Active blocks" ]
            , button
                [ type_ "button"
                , attribute "data-testid" "ban-list-refresh"
                , disabled (not live)
                , onClick (BanListRequested room)
                ]
                [ text "Refresh list" ]
            ]
         ]
            ++ statusLine view
            ++ entryList model room view
        )


addForm : Model -> String -> Bool -> List (Html Msg)
addForm model channel live =
    let
        form =
            model.banAdd
    in
    [ section [ class "onyx-moderation-card", attribute "data-testid" "ban-add-form" ]
        ([ div [ class "onyx-moderation-card-head" ]
            [ h3 [] [ text "Add a timed block" ] ]
         , label [ class "onyx-steward-label", for "ban-add-mask" ] [ text "Mask" ]
         , input
            [ id "ban-add-mask"
            , class "onyx-steward-field"
            , attribute "data-testid" "ban-add-mask"
            , placeholder "nick!user@host"
            , attribute "autocomplete" "off"
            , value form.mask
            , disabled form.useExtBan
            , onInput BanAddMask
            ]
            []
         , label [ class "onyx-steward-label", for "ban-add-minutes" ] [ text "Minutes" ]
         , input
            [ id "ban-add-minutes"
            , class "onyx-steward-field"
            , attribute "data-testid" "ban-add-minutes"
            , attribute "inputmode" "numeric"
            , value form.minutes
            , onInput BanAddMinutes
            ]
            []
         , label [ class "chb-check" ]
            [ input
                [ type_ "checkbox"
                , checked form.useExtBan
                , attribute "data-testid" "ban-add-ext-toggle"
                , onCheck BanAddUseExtBan
                ]
                []
            , span [] [ text "Use an extended mask" ]
            ]
         ]
            ++ extBuilder form
            ++ [ if String.isEmpty form.error then
                    text ""

                 else
                    p [ class "moderation-cockpit__hint", attribute "role" "alert", attribute "data-testid" "ban-add-error" ]
                        [ text form.error ]
               , div [ class "onyx-steward-actions" ]
                    [ button
                        [ class "onyx-steward-btn onyx-steward-btn-primary"
                        , attribute "data-testid" "ban-add-submit"
                        , disabled (not live)
                        , onClick (BanAddSubmit channel)
                        ]
                        [ text "Add block" ]
                    ]
               ]
        )
    ]


extBuilder : BanAddForm -> List (Html Msg)
extBuilder form =
    if not form.useExtBan then
        []

    else
        [ label [ class "onyx-steward-label", for "ban-add-ext-type" ] [ text "Type" ]
        , select
            [ id "ban-add-ext-type"
            , class "onyx-steward-field"
            , attribute "data-testid" "ban-add-ext-type"
            , value form.extType
            , onInput BanAddExtType
            ]
            (List.map
                (\t -> option [ value (String.fromChar t) ] [ text (Modes.extBanTypeLabel t) ])
                (String.toList Modes.extBanTypes)
            )
        , label [ class "onyx-steward-label", for "ban-add-ext-pattern" ] [ text "Pattern" ]
        , input
            [ id "ban-add-ext-pattern"
            , class "onyx-steward-field"
            , attribute "data-testid" "ban-add-ext-pattern"
            , placeholder "alice"
            , value form.extPattern
            , onInput BanAddExtPattern
            ]
            []
        , label [ class "chb-check" ]
            [ input
                [ type_ "checkbox"
                , checked form.extNegated
                , attribute "data-testid" "ban-add-ext-negate"
                , onCheck BanAddExtNegated
                ]
                []
            , span [] [ text "Negate ($~…)" ]
            ]
        , p [ class "moderation-cockpit__hint", attribute "data-testid" "ban-add-preview" ]
            [ text
                (case extPreview form of
                    Just mask ->
                        "Will add: " ++ mask

                    Nothing ->
                        "Does not validate — check the type and pattern."
                )
            ]
        ]


extPreview : BanAddForm -> Maybe String
extPreview form =
    let
        banType =
            case String.uncons form.extType of
                Just ( t, _ ) ->
                    t

                Nothing ->
                    'a'
    in
    Modes.buildExtBan form.extNegated banType (String.trim form.extPattern)


statusLine : BanListView -> List (Html Msg)
statusLine view =
    let
        line message =
            [ p [ class "moderation-cockpit__hint", attribute "role" "status", attribute "data-testid" "ban-list-status" ]
                [ text message ]
            ]
    in
    case view of
        BanViewLoading entries ->
            if List.isEmpty entries then
                line "Loading the block list…"

            else
                line "Refreshing the block list…"

        BanViewEmpty _ ->
            line "No active blocks in this room."

        BanViewError message _ ->
            line message

        BanViewUnavailable message _ ->
            line message

        BanViewIdle _ ->
            line "Refresh to load the server block list."

        BanViewPopulated _ _ ->
            []


entryList : Model -> String -> BanListView -> List (Html Msg)
entryList model channel view =
    let
        entries =
            case view of
                BanViewLoading rows ->
                    rows

                BanViewPopulated rows _ ->
                    rows

                BanViewError _ rows ->
                    rows

                BanViewUnavailable _ rows ->
                    rows

                _ ->
                    []
    in
    if List.isEmpty entries then
        []

    else
        [ ul [ class "moderation-desk__ban-list", attribute "aria-label" ("Active blocks in " ++ channel) ]
            (List.map (banRow model channel) entries)
        ]


banRow : Model -> String -> BanEntry -> Html Msg
banRow model channel entry =
    li [ class "moderation-desk__ban-row", attribute "data-testid" "ban-list-row" ]
        [ div []
            ([ code [ class "moderation-desk__ban-mask" ] [ text entry.mask ] ]
                ++ (case entry.setBy of
                        Nothing ->
                            []

                        Just setter ->
                            [ p [ class "moderation-cockpit__hint" ] [ text ("Set by " ++ setter) ] ]
                   )
            )
        , button
            [ disabled (model.connection /= Live)
            , attribute "aria-label" ("Review lifting the block on " ++ entry.mask)
            , onClick (UnbanReviewRequested { channel = channel, mask = entry.mask })
            ]
            [ text "Review lift" ]
        ]


reviewDialog : Model -> String -> List (Html Msg)
reviewDialog model channel =
    case model.pendingUnban of
        Nothing ->
            []

        Just review ->
            if not (isReviewFor review channel) then
                []

            else
                [ div [ class "onyx-moderation-card onyx-moderation-review-inline", attribute "role" "group", attribute "aria-label" ("Review lifting the block on " ++ review.mask) ]
                    [ p [] [ text ("Lift the block on " ++ review.mask ++ " in " ++ review.channel ++ "?") ]
                    , div [ class "onyx-moderation-actions" ]
                        [ button [ type_ "button", onClick UnbanReviewConfirmed ] [ text "Lift block" ]
                        , button [ type_ "button", onClick UnbanReviewCancelled ] [ text "Keep block" ]
                        ]
                    ]
                ]


isReviewFor : UnbanReview -> String -> Bool
isReviewFor review channel =
    String.toLower review.channel == String.toLower channel


deskToggles : Model -> String -> Bool -> List (Html Msg)
deskToggles model channel live =
    let
        flags =
            case Dict.get (App.ircCaseKey model channel) model.channels of
                Nothing ->
                    []

                Just room ->
                    (Modes.parseChannelModeString room.modes).flags

        toggle letter label help =
            let
                on =
                    List.member letter flags
            in
            button
                [ type_ "button"
                , class "moderation-cockpit__mode"
                , attribute "data-testid" ("desk-mode-" ++ String.fromChar letter)
                , attribute "aria-pressed" (if on then "true" else "false")
                , disabled (not live)
                , attribute "title" help
                , onClick (ModerationDeskToggleMode channel (String.fromChar letter))
                ]
                [ span [] [ text label ]
                , Html.small [] [ text (if on then "On" else "Off") ]
                ]
    in
    [ section [ class "onyx-moderation-card" ]
        [ h3 [] [ text "Room safeguards" ]
        , div [ class "moderation-cockpit__modes" ]
            [ toggle 'm' "Moderated" "Only voiced members and moderators can speak."
            , toggle 'i' "Invite-only" "New people need an invitation to join."
            , toggle 't' "Protected topic" "Only moderators can change the topic."
            ]
        ]
    ]


deskInviteForm : Model -> String -> Bool -> List (Html Msg)
deskInviteForm model channel live =
    let
        invite =
            model.moderationDesk.invite
    in
    [ section [ class "onyx-moderation-card", attribute "data-testid" "desk-invite-form" ]
        [ h3 [] [ text "Invite someone" ]
        , label [ class "onyx-steward-label", for "desk-invite-nick" ] [ text "Nickname" ]
        , input
            [ id "desk-invite-nick"
            , class "onyx-steward-field"
            , attribute "data-testid" "desk-invite-nick"
            , placeholder "Nickname"
            , attribute "autocomplete" "off"
            , value invite
            , onInput ModerationDeskInvite
            ]
            []
        , button
            [ type_ "button"
            , attribute "data-testid" "desk-invite-submit"
            , disabled (String.trim invite == "" || not live)
            , onClick (ModerationDeskSubmitInvite channel)
            ]
            [ text "Send invite" ]
        ]
    ]


deskBanForm : Model -> String -> Bool -> List (Html Msg)
deskBanForm model channel live =
    let
        desk =
            model.moderationDesk
    in
    [ section [ class "onyx-moderation-card", attribute "data-testid" "desk-ban-form" ]
        [ div [ class "onyx-moderation-card-head" ]
            [ h3 [] [ text "Block a mask" ] ]
        , label [ class "onyx-steward-label", for "desk-ban-mask" ] [ text "Block an address in this room" ]
        , input
            [ id "desk-ban-mask"
            , class "onyx-steward-field"
            , attribute "data-testid" "desk-ban-mask"
            , placeholder "name!*@*"
            , attribute "autocomplete" "off"
            , value desk.mask
            , onInput ModerationDeskMask
            ]
            []
        , button
            [ attribute "data-testid" "desk-ban-submit"
            , disabled (String.trim desk.mask == "" || not live)
            , onClick (ModerationDeskSubmitBan channel)
            ]
            [ text "Review block" ]
        , p [ class "moderation-cockpit__hint" ]
            [ text "Server-side, persistent until lifted. Review the target and reason before sending." ]
        ]
    ]


deskMemberForm : Model -> String -> Bool -> List (Html Msg)
deskMemberForm model channel live =
    let
        desk =
            model.moderationDesk

        kinds =
            Moderation.kindsForMode (Prefs.experienceModeToString model.prefs.experienceMode)

        candidates =
            deskCandidates model channel

        showReason =
            desk.action == "kick" || desk.action == "ban"
    in
    [ section [ class "onyx-moderation-card", attribute "data-testid" "desk-member-form" ]
        ([ h3 [] [ text "Room member action" ]
         , label [ class "onyx-steward-label", for "desk-member-select" ] [ text "Member" ]
         , select
            [ id "desk-member-select"
            , class "onyx-steward-field"
            , attribute "data-testid" "desk-member-select"
            , onInput ModerationDeskMember
            , value desk.member
            ]
            (option [ value "" ] [ text "Choose a member" ]
                :: List.map (\nick -> option [ value nick ] [ text nick ]) candidates
            )
         , label [ class "onyx-steward-label", for "desk-action-select" ] [ text "Member action" ]
         , select
            [ id "desk-action-select"
            , class "onyx-steward-field"
            , attribute "data-testid" "desk-action-select"
            , attribute "aria-label" "Member action"
            , onInput ModerationDeskAction
            , value desk.action
            ]
            (List.map
                (\kind -> option [ value (Moderation.kindToString kind) ] [ text (Moderation.kindLabel kind) ])
                kinds
            )
         ]
            ++ (if showReason then
                    [ label [ class "onyx-steward-label", for "desk-member-reason" ]
                        [ text "Reason "
                        , span [ class "moderation-desk__optional" ] [ text "optional" ]
                        ]
                    , input
                        [ id "desk-member-reason"
                        , class "onyx-steward-field"
                        , attribute "data-testid" "desk-member-reason"
                        , type_ "text"
                        , attribute "autocomplete" "off"
                        , value desk.reason
                        , onInput ModerationDeskReason
                        ]
                        []
                    ]

                else
                    []
               )
            ++ [ button
                    [ attribute "data-testid" "desk-member-submit"
                    , disabled (String.trim desk.member == "" || not live)
                    , onClick (ModerationDeskSubmitMember channel)
                    ]
                    [ text "Review action" ]
               ]
        )
    ]


{-| Recent server-echoed room activity (mirroring the cockpit
log: only echoed changes appear, newest first, capped at twelve).
-}
deskActivity : Model -> String -> List (Html Msg)
deskActivity model channel =
    let
        key =
            String.toLower (String.trim channel)

        entries =
            model.moderationLog
                |> List.filter (\entry -> String.toLower entry.channel == key)
                |> List.take 12
    in
    [ section [ class "onyx-moderation-card", attribute "aria-label" "Recent room activity" ]
        ([ h3 [] [ text "Server activity" ]
         , case deskLastUpdate model channel of
            Just stamp ->
                p [ class "moderation-cockpit__hint" ] [ text ("Last room update " ++ stamp) ]

            Nothing ->
                text ""
         ]
            ++ (if List.isEmpty entries then
                    [ p [ class "moderation-cockpit__hint" ]
                        [ text "No recent moderation activity in this room." ]
                    ]

                else
                    [ ul [ class "moderation-desk__log-list" ]
                        (List.map
                            (\entry -> li [] [ text (entry.by ++ " " ++ String.toLower entry.action ++ " " ++ entry.target) ])
                            entries
                        )
                    ]
               )
        )
    ]


{-| Read-only open-wire mode state (mirroring the cockpit
protocol disclosure).
-}
protocolDisclosure : Model -> String -> Html Msg
protocolDisclosure model channel =
    let
        raw =
            case Dict.get (App.ircCaseKey model channel) model.channels of
                Nothing ->
                    ""

                Just room ->
                    room.modes
    in
    Html.details [ class "onyx-moderation-card moderation-cockpit__protocol" ]
        [ Html.summary [ attribute "tabindex" "0" ] [ text "Technical details" ]
        , View.RoomModes.view
            { channel = channel
            , activeFlags =
                raw
                    |> String.words
                    |> List.head
                    |> Maybe.withDefault ""
                    |> String.toList
                    |> List.filter (\c -> c /= '+')
                    |> Set.fromList
            , privacyCapActive = List.member "onyx/privacy" model.caps
            , onToggleFlag = \flag enable -> App.ExecuteSlashCommand { target = Just channel, command = "/mode " ++ channel ++ (if enable then " +" else " -") ++ String.fromChar flag }
            , onQueryList = \mode -> App.ExecuteSlashCommand { target = Just channel, command = "/mode " ++ channel ++ " " ++ mode }
            , onCompose = \cmd -> if String.endsWith " " cmd || cmd == "/rename #" then App.ComposerInput cmd else App.ExecuteSlashCommand { target = Just channel, command = cmd }
            }
        , p [] [ text "This is a read-only view of the room’s last known mode state. Changes above wait for a server reply before the interface updates." ]
        , Html.code []
            [ text
                ("MODE "
                    ++ channel
                    ++ " "
                    ++ (if String.trim raw == "" then
                            "(no modes set)"

                        else
                            raw
                       )
                )
            ]
        ]


{-| Last room-update stamp (mirroring `selectLastRoomUpdateAt`:
the ban-list fetch stamp versus the newest log entry, whichever
is later).
-}
deskLastUpdate : Model -> String -> Maybe String
deskLastUpdate model channel =
    let
        key =
            String.toLower (String.trim channel)

        fromList =
            case Dict.get key model.banListMeta of
                Just meta ->
                    meta.updatedAt

                Nothing ->
                    Nothing

        fromLog =
            List.foldl
                (\entry best ->
                    if String.toLower entry.channel == key then
                        case best of
                            Nothing ->
                                Just entry.at

                            Just top ->
                                Just (max top entry.at)

                    else
                        best
                )
                Nothing
                model.moderationLog

        latest =
            case ( fromList, fromLog ) of
                ( Just a, Just b ) ->
                    Just (max a b)

                ( Just a, Nothing ) ->
                    Just a

                ( Nothing, Just b ) ->
                    Just b

                ( Nothing, Nothing ) ->
                    Nothing
    in
    Maybe.map (App.formatRowClock model.zone model.prefs.clock) latest


{-| Desk member candidates (mirroring the cockpit `candidates`:
everyone present except ourselves, capped at twelve; Elm sorts
alphabetically where the oracle keeps join order).
-}
deskCandidates : Model -> String -> List String
deskCandidates model channel =
    case Dict.get (App.ircCaseKey model channel) model.channels of
        Nothing ->
            []

        Just room ->
            room.members
                |> Dict.values
                |> List.map .nick
                |> List.filter (\nick -> String.trim nick /= "" && String.toLower nick /= String.toLower model.ourNick)
                |> List.sort
