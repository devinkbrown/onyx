module View.Invite exposing (route, view)

{-| Invite landing page with a destination, display-name form, and
optional invite context inside the public frame.

Fold ownership: the query card, join/sign-in hrefs, and name
validation live in `App` (`inviteCard`, `inviteJoinHref`,
`inviteSignInHref`); the copy round-trip is the `ClipboardCopy`
outbound with a single-flight guard. Document metadata beyond the
title (description/meta dance) stays ports-side.

The PWA update-coordinator hold while typing stays ports-side.
-}

import App exposing (InviteCopy(..), Model, Msg(..), inviteCard, inviteSignInHref)
import Community
import Html exposing (Html, a, button, div, form, h1, input, label, p, section, text)
import Html.Attributes exposing (attribute, class, disabled, href, id, maxlength, placeholder, type_, value)
import Html.Events exposing (onClick, onInput, preventDefaultOn)
import Invite
import Json.Decode as Decode
import View.PublicFrame exposing (frame)


copyButtonLabel : InviteCopy -> String
copyButtonLabel copy =
    case copy of
        CopyBusy ->
            "Copying link…"

        CopyCopied ->
            "Copied link"

        _ ->
            "Copy link"


copyStatusText : InviteCopy -> String
copyStatusText copy =
    case copy of
        CopyCopied ->
            "Invite link copied to clipboard."

        CopyFailed ->
            "Couldn’t copy the invite link."

        _ ->
            ""


inviteDetails : Invite.InviteCard -> Html Msg
inviteDetails card =
    case card.channel of
        Nothing ->
            text ""

        Just _ ->
            div [ class "invite-details" ]
                (List.filterMap identity
                    [ Maybe.map (\name -> p [] [ text ("Inviter named in this link: " ++ name) ]) card.inviter
                    , Just (p [] [ text "Room access rules still apply."])
                    ]
                )


joinForm : Model -> String -> Html Msg
joinForm model actionLabel =
    let
        busy =
            model.inviteCopy == CopyBusy

        errorAttributes =
            case model.inviteNameError of
                Just _ ->
                    [ attribute "aria-invalid" "true"
                    , attribute "aria-describedby" "invite-name-error"
                    ]

                Nothing ->
                    []
    in
    div [ class "invite-form-panel" ]
        [ form [ class "invite-join", preventDefaultOn "submit" (Decode.succeed ( InviteJoinSubmit, True )) ]
            [ div [ class "form-field" ]
                ([ label [ attribute "for" "invite-display-name" ] [ text "Display name" ]
                 , input
                    ([ id "invite-display-name"
                    , type_ "text"
                    , placeholder "your-name"
                    , attribute "autocomplete" "username"
                    , maxlength 64
                    , value model.inviteName
                    , onInput InviteNameInput
                    ]
                        ++ errorAttributes
                    )
                    []
                 ]
                    ++ (case model.inviteNameError of
                            Just err ->
                                [ p [ id "invite-name-error", class "form-field-error", attribute "role" "alert" ] [ text err ] ]

                            Nothing ->
                                []
                       )
                )
            , div [ class "invite-actions" ]
                [ button [ type_ "submit", class "r-btn primary", attribute "data-testid" "invite-join" ] [ text actionLabel ]
                , button
                    [ type_ "button"
                    , class "r-btn ghost"
                    , disabled busy
                    , attribute "aria-busy" (if busy then "true" else "false")
                    , onClick InviteCopyRequest
                    ]
                    [ text (copyButtonLabel model.inviteCopy) ]
                ]
            ]
        , p [ class "invite-alt" ]
            [ text "Already have an account? "
            , a [ href (inviteSignInHref model) ] [ text "Sign in" ]
            ]
        , p [ class "invite-alt" ]
            [ a [ href "/about/" ] [ text "How Onyx works" ] ]
        , p
            [ class "invite-copy-status"
            , attribute "role" (if model.inviteCopy == CopyFailed then "alert" else "status")
            , attribute "aria-live" (if model.inviteCopy == CopyFailed then "assertive" else "polite")
            , attribute "aria-atomic" "true"
            ]
            [ text (copyStatusText model.inviteCopy) ]
        ]


{-| The invite body. -}
view : Model -> Html Msg
view model =
    let
        card =
            inviteCard model
    in
    div [ class "ui-root r invite-page" ]
        [ div [ class "r-ground", attribute "aria-hidden" "true" ] []
        , div [ class "r-flecks", attribute "aria-hidden" "true" ] []
        , div [ class "r-veins", attribute "aria-hidden" "true" ] []
        , div [ class "r-grain", attribute "aria-hidden" "true" ] []
        , section [ class "invite-door", attribute "aria-labelledby" "invite-heading" ]
            [ h1 [ id "invite-heading" ] [ text ("Join " ++ Maybe.withDefault card.network card.channel) ]
            , p [ class "invite-lede" ]
                [ text
                    (if Maybe.map String.toLower card.channel == Just Community.mainRoom then
                        Community.mainRoomDescription

                     else
                        Invite.inviteWelcome card
                    )
                ]
            , Maybe.withDefault (text "") (Maybe.map (\topic -> p [] [ text ("Topic from this invite: " ++ topic) ]) card.topic)
            , joinForm model (if card.channel == Nothing then "Open Onyx" else "Join")
            , inviteDetails card
            ]
        ]


{-| The invite route inside the public frame. -}
route : Model -> List (Html Msg)
route model =
    [ frame model "/invite/" "Onyx invite" Nothing [ view model ] ]
