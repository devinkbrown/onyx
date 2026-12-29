module View.Connection exposing (customServerWarning, dialog)

{-| Connection and identity controls. Passwords stay in the input's DOM.
The submit event carries only the account name; the ports runtime reads and
clears the password field before issuing IDENTIFY.
-}

import App exposing (ConnectionState(..), Model, Msg(..), ReclaimPhase(..))
import Dict
import Html exposing (Attribute, Html, button, dd, div, dl, dt, form, h2, input, label, p, span, text)
import Html.Attributes exposing (attribute, class, disabled, for, id, maxlength, name, placeholder, type_, value)
import Nodes exposing (EndpointIdentity(..))
import Html.Events exposing (onClick, onInput, onSubmit)
import Upload


dialog : Model -> Html Msg
dialog model =
    if not model.connectionDialogOpen then
        text ""

    else
        div [ class "onyx-connect-veil" ]
            [ div
                [ class "onyx-connect-veil-bg"
                , attribute "aria-hidden" "true"
                , onClick ConnectionDialogClose
                ]
                []
            , div
                [ class "onyx-connect-dialog"
                , attribute "role" "dialog"
                , attribute "aria-modal" "true"
                , attribute "aria-labelledby" "connection-title"
                , attribute "data-testid" "connection-dialog"
                ]
                [ div [ class "onyx-connect-head" ]
                    [ div []
                        [ p [ class "onyx-connect-kicker" ] [ text "Onyx" ]
                        , h2 [ id "connection-title" ] [ text "Your connection" ]
                        ]
                    , button
                        [ type_ "button"
                        , attribute "aria-label" "Close connection dialog"
                        , onClick ConnectionDialogClose
                        ]
                        [ text "Close" ]
                    ]
                , status model
                , case model.accountName of
                    Just account ->
                        if Maybe.map .phase model.sessionReclaim == Just Restoring then
                            div [ class "onyx-connect-account", attribute "role" "status" ]
                                [ p [] [ text ("Restoring your session as " ++ account ++ ".") ] ]

                        else
                            div [ class "onyx-connect-account" ]
                                [ p [] [ text ("Signed in as " ++ account ++ ".") ]
                                , div [ class "onyx-connect-account-actions" ]
                                    [ button [ type_ "button", onClick ConnectionAccountSettings ] [ text "Account settings" ]
                                    , button [ type_ "button", onClick SessionLogoutRequested ] [ text "Sign out" ]
                                    ]
                                , nameForm model
                                ]

                    Nothing ->
                        div []
                            [ div [ class "onyx-connect-modes", attribute "role" "group", attribute "aria-label" "Identity options" ]
                                [ modeButton model False "Chat name"
                                , modeButton model True "Sign in"
                                ]
                            , if model.connectionSignIn then
                                signInForm model

                              else
                                nameForm model
                            ]
                , case model.connectionNickNotice of
                    Just notice -> p [ class "onyx-connect-success", attribute "role" "status" ] [ text notice ]
                    Nothing -> text ""
                , error model
                , p [ class "onyx-connect-footnote" ]
                    [ text "Your recent history stays on this device. Changing your chat name does not create an account." ]
                ]
            ]


modeButton : Model -> Bool -> String -> Html Msg
modeButton model signIn label_ =
    button
        [ type_ "button"
        , attribute "aria-pressed" (if model.connectionSignIn == signIn then "true" else "false")
        , onClick (ConnectionModeChanged signIn)
        ]
        [ text label_ ]


status : Model -> Html Msg
status model =
    let
        ( title, detail ) =
            case model.connection of
                Live ->
                    ( "Connected", "You can join rooms and send messages." )

                Registering ->
                    ( "Connecting…", "Onyx is establishing your connection." )

                Offline ->
                    ( "Offline"
                    , if model.reconnectIn > 0 then
                        "Trying again in " ++ String.fromInt model.reconnectIn ++ (if model.reconnectIn == 1 then " second." else " seconds.")

                      else
                        "Your history and drafts are still here. Reconnect to continue."
                    )
    in
    div [ class "onyx-connect-status", attribute "role" "status" ]
        [ span [ class "onyx-connect-status-title" ] [ text title ]
        , p [] [ text detail ]
        , dl [ class "onyx-connect-facts" ]
            (List.concatMap
                (\( label, fact ) -> [ dt [] [ text label ], dd [] [ text fact ] ])
                (( "Chat name", model.ourNick ) :: connectionFacts model)
            )
        , if model.connection == Offline then
            button [ type_ "button", onClick ReconnectNow ] [ text "Reconnect now" ]

          else
            text ""
        ]


connectionFacts : Model -> List ( String, String )
connectionFacts model =
    let
        reported =
            if model.connection == Live then
                Dict.get "NETWORK" model.isupport.tokens
                    |> Maybe.andThen identity
                    |> Maybe.map (Upload.stripBidiControls >> String.trim)
                    |> Maybe.andThen
                        (\value ->
                            if String.isEmpty value then
                                Nothing

                            else
                                Just ( "Reported network", value )
                        )

            else
                Nothing
    in
    case model.connectionEndpoint of
        OnyxEndpoint authority ->
            [ ( "Server", authority )
            , case reported of
                Just ( _, "Onyx" ) ->
                    ( "Network", "Onyx" )

                _ ->
                    Maybe.withDefault ( "Network", "Onyx" ) reported
            ]

        CustomEndpoint authority ->
            ( "Server", Maybe.withDefault "Custom server" authority )
                :: (Maybe.map List.singleton reported |> Maybe.withDefault [])

        EndpointUnknown ->
            Maybe.map List.singleton reported |> Maybe.withDefault []


errorDetail : Model -> Maybe String
errorDetail model =
    case model.connectionDialogError of
        Just local ->
            Just local

        Nothing ->
            case model.accountActionError of
                Just server ->
                    if server.command == "IDENTIFY" then
                        Just (if String.isEmpty server.description then "Sign-in failed. Check your account details." else server.description)

                    else
                        Nothing

                Nothing ->
                    Nothing


errorAttrs : Model -> List (Attribute Msg)
errorAttrs model =
    case errorDetail model of
        Just _ ->
            invalidAttrs

        Nothing ->
            []


{-| The chat-name field is tied only to the dialog's own error, never to
an IDENTIFY sign-in failure from the other mode. -}
nickErrorAttrs : Model -> List (Attribute Msg)
nickErrorAttrs model =
    case model.connectionDialogError of
        Just _ ->
            invalidAttrs

        Nothing ->
            []


invalidAttrs : List (Attribute Msg)
invalidAttrs =
    [ attribute "aria-invalid" "true", attribute "aria-describedby" "connection-error" ]


nameForm : Model -> Html Msg
nameForm model =
    form [ class "onyx-connect-form", onSubmit ConnectionNickSubmit ]
        [ label [ for "connection-nick" ] [ text "Choose a chat name" ]
        , input
            ([ id "connection-nick"
             , type_ "text"
             , value model.connectionNickDraft
             , maxlength App.maxNickAliasLength
             , attribute "autocomplete" "nickname"
             , attribute "spellcheck" "false"
             , onInput ConnectionNickInput
             ]
                ++ nickErrorAttrs model
            )
            []
        , p [ class "onyx-connect-hint" ] [ text "People see this name in rooms. The network confirms it before it changes." ]
        , button
            [ type_ "submit"
            , class "onyx-connect-primary"
            , disabled (model.connection /= Live || model.connectionNickPending /= Nothing || String.trim model.connectionNickDraft == model.ourNick)
            ]
            [ text (if model.connectionNickPending /= Nothing then "Waiting for confirmation…" else "Use this name") ]
        , if model.connectionNickPending /= Nothing then
            div [ class "onyx-connect-recovery" ]
                [ p [] [ text "Your current name stays active until the network confirms. If this attempt stalls, disconnect and retry." ]
                , button [ type_ "button", onClick ConnectionCancelSignIn ] [ text "Disconnect to retry" ]
                ]
          else
            text ""
        , if App.guestClaimVisible model then
            button [ type_ "button", onClick ConnectionKeepName ] [ text "Keep this name with an account" ]

          else
            text ""
        ]


signInForm : Model -> Html Msg
signInForm model =
    form
        [ class "onyx-connect-form"
        , attribute "aria-label" "Account sign-in"
        , attribute "data-private-auth-form" "identify"
        , onSubmit ConnectionSignInSubmit
        ]
        [ label [ for "connection-account" ] [ text "Account name" ]
        , input
            ([ id "connection-account"
             , type_ "text"
             , value model.connectionAccountDraft
             , attribute "autocomplete" "username"
             , maxlength 64
             , onInput ConnectionAccountInput
             ]
                ++ errorAttrs model
            )
            []
        , customServerWarning model
        , label [ for "connection-password" ] [ text "Password" ]
        , input
            ([ id "connection-password"
             , name "connection-password"
             , type_ "password"
             , attribute "autocomplete" "current-password"
             , attribute "required" ""
             , placeholder "Your account password"
             ]
                ++ errorAttrs model
            )
            []
        , p [ class "onyx-connect-hint" ] [ text "Use an account you already have on this network." ]
        , if model.identifyReplyAccount /= Nothing then
            div [ class "onyx-connect-recovery" ]
                [ p [] [ text "Still waiting? Disconnect to clear this attempt, then reconnect and sign in again." ]
                , button [ type_ "button", onClick ConnectionCancelSignIn ] [ text "Disconnect to retry" ]
                ]

          else
            text ""
        , button
            [ type_ "submit"
            , class "onyx-connect-primary"
            , disabled (model.connection /= Live || model.identifyReplyAccount /= Nothing)
            ]
            [ text (if model.identifyReplyAccount /= Nothing then "Signing in…" else "Sign in") ]
        ]


error : Model -> Html Msg
error model =
    case errorDetail model of
        Just message ->
            p [ class "onyx-connect-error", attribute "role" "alert", id "connection-error" ] [ text message ]

        Nothing ->
            text ""


customServerWarning : Model -> Html Msg
customServerWarning model =
    case model.connectionEndpoint of
        CustomEndpoint authority ->
            p [ class "onyx-custom-server-warning", attribute "role" "note", attribute "data-testid" "custom-server-warning" ]
                [ text ("Custom server" ++ Maybe.withDefault "" (Maybe.map (\host -> " at " ++ host) authority) ++ ". Use only the password for that server.") ]

        _ ->
            text ""
