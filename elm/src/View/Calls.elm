module View.Calls exposing (callStage, callsHub, mediaControlPanel, recordingStatus)

{-| Opening Calls never starts or accepts a call. The runtime supplies the
live state. Only an explicit gesture can start capture.
-}

import App exposing (Msg(..))
import Avatar
import Dict
import Html exposing (Html, button, div, h2, h3, input, label, li, p, section, span, strong, text, ul)
import Html.Attributes exposing (attribute, checked, class, classList, disabled, id, step, tabindex, type_, value)
import Html.Events exposing (onCheck, onClick, onInput)
import Media exposing (CallHub, HubPresentation(..), MediaState, TranscriptEntry)
import Set
import Nav
import RuntimeDomain
import View.CallSetup
import View.CaptionControls
import View.MediaDiagnostics
import View.MediaInterop


recordingStatus : Maybe RuntimeDomain.MediaControlView -> Bool -> Html Msg
recordingStatus maybeSnapshot ownerCurrent =
    case ( ownerCurrent, maybeSnapshot ) of
        ( True, Just snapshot ) ->
            case snapshot.call of
                Just call ->
                    if snapshot.recording.actual == "inactive" && snapshot.recording.desiredAction == Nothing then
                        text ""

                    else if snapshot.recording.actual == "idle" && snapshot.recording.desiredAction == Nothing then
                        text ""

                    else if snapshot.recording.actual == "unknown" && snapshot.recording.desiredAction == Nothing then
                        text ""

                    else
                        div [ class "onyx-recording-status", attribute "role" "status", attribute "aria-live" "polite", attribute "data-testid" "live-recording-status" ]
                            [ strong [] [ text ("Recording " ++ snapshot.recording.actual) ]
                            , span [] [ text (call.conversationId ++ " · Your consent " ++ snapshot.recording.ownConsent) ]
                            ]

                Nothing ->
                    text ""

        _ ->
            text ""


mediaControlPanel : Maybe RuntimeDomain.MediaControlView -> Bool -> Maybe String -> List TranscriptEntry -> String -> Bool -> Int -> Maybe { gesture : String, state : String, reason : Maybe String, conversationId : String, callRef : String } -> Bool -> Html Msg
mediaControlPanel maybeSnapshot ownerCurrent activeChannel transcripts captionLanguage browserServiceConsent volumePercent gestureResult authoringPending =
    let
        currentSnapshot =
            if ownerCurrent then maybeSnapshot else Nothing

        exactCall snapshot =
            snapshot.call

        callPanel snapshot call =
            let
                devices = snapshot.devices
                liveCall = True
                recordStartAllowed = snapshot.recording.rosterState == "complete" && snapshot.recording.allConsented == Just True && snapshot.recording.policyRevision /= Nothing
                recordPending = snapshot.recording.requestState == "pending" || snapshot.recording.consentRequest == "pending"
                captions = snapshot.caption
            in
            div [ class "onyx-media-call-controls", attribute "data-testid" "media-call-controls" ]
                [ h2 [] [ text "Current call controls" ]
                , p [ attribute "role" "status", attribute "aria-live" "polite" ]
                    [ text
                        ("Observed call in " ++ call.conversationId ++ ". "
                            ++ (if snapshot.muted then "Microphone muted. " else "Microphone unmuted. ")
                            ++ (if snapshot.deafened then "Audio deafened. " else "Audio not deafened. ")
                            ++ Maybe.withDefault "" snapshot.reason
                        )
                    ]
                , h3 [] [ text "Microphone" ]
                , p [] [ text ("Input preference: " ++ devices.inputState ++ Maybe.withDefault "" (Maybe.map ((++) ": ") devices.inputReason)) ]
                , ul []
                    (List.map
                        (\device ->
                            li []
                                [ button
                                    [ type_ "button"
                                    , disabled (authoringPending || not liveCall || device.ref == Maybe.withDefault "" devices.selectedInputRef)
                                    , attribute "data-onyx-media-capture" "input-switch"
                                    , attribute "data-onyx-media-conversation" call.conversationId
                                    , attribute "data-onyx-media-call-ref" call.callRef
                                    , attribute "data-onyx-media-device-ref" device.ref
                                    ]
                                    [ text ((if device.ref == Maybe.withDefault "" devices.selectedInputRef then "Selected: " else "Use: ") ++ device.label) ]
                                ]
                        )
                        devices.inputs
                    )
                , button [ type_ "button", disabled authoringPending, onClick (RuntimeDomainActionRequested RuntimeDomain.MediaDevicesRefresh) ] [ text "Refresh devices" ]
                , h3 [] [ text "Speaker" ]
                , p [ attribute "role" "status" ] [ text ("Output selection: " ++ devices.outputState ++ Maybe.withDefault "" (Maybe.map ((++) ": ") devices.outputReason)) ]
                , ul []
                    (List.map
                        (\device -> li [] [ button [ type_ "button", disabled (authoringPending || devices.selectedOutputRef == Just device.ref), attribute "data-onyx-media-gesture" "output-select", attribute "data-onyx-media-conversation" call.conversationId, attribute "data-onyx-media-call-ref" call.callRef, attribute "data-onyx-media-device-ref" device.ref, attribute "data-onyx-media-volume-percent" (String.fromInt devices.requestedVolumePercent) ] [ text ((if devices.appliedOutputRef == Just device.ref then "Active: " else "Choose: ") ++ device.label) ] ])
                        devices.outputs
                    )
                , label []
                    [ text ("Output volume " ++ String.fromInt volumePercent ++ "%")
                    , input [ type_ "range", Html.Attributes.min "0", Html.Attributes.max "100", step "1", value (String.fromInt volumePercent), disabled authoringPending, onInput MediaOutputVolumeChanged ] []
                    ]
                , p [] [ text ("Applied volume: " ++ Maybe.withDefault "unavailable" (Maybe.map String.fromInt devices.appliedVolumePercent)) ]
                , button [ type_ "button", disabled authoringPending, attribute "data-onyx-media-gesture" "output-select", attribute "data-onyx-media-conversation" call.conversationId, attribute "data-onyx-media-call-ref" call.callRef, attribute "data-onyx-media-device-ref" (Maybe.withDefault "" devices.selectedOutputRef), attribute "data-onyx-media-volume-percent" (String.fromInt volumePercent) ] [ text "Apply speaker settings" ]
                , h3 [] [ text "Server recording" ]
                , p [ attribute "role" "status", attribute "aria-live" "polite" ]
                    [ text
                        ("Your consent: " ++ snapshot.recording.ownConsent
                            ++ "; roster: " ++ snapshot.recording.rosterState
                            ++ "; all participants consented: " ++ Maybe.withDefault "unknown" (Maybe.map (\yes -> if yes then "yes" else "no") snapshot.recording.allConsented)
                            ++ "; recording: " ++ snapshot.recording.actual
                            ++ Maybe.withDefault "" (Maybe.map ((++) ". ") snapshot.recording.reason)
                        )
                    ]
                , button [ type_ "button", disabled (authoringPending || recordPending || not liveCall), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaConsent { conversationId = call.conversationId, callRef = call.callRef, consent = "granted", policyRevision = snapshot.recording.policyRevision })) ] [ text "Consent to recording" ]
                , button [ type_ "button", disabled (not liveCall), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaConsent { conversationId = call.conversationId, callRef = call.callRef, consent = "denied", policyRevision = snapshot.recording.policyRevision })) ] [ text "Decline recording" ]
                , button [ type_ "button", disabled (authoringPending || recordPending || not liveCall), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaRosterRefresh call.conversationId call.callRef)) ] [ text "Refresh recording consent roster" ]
                , button [ type_ "button", disabled (authoringPending || recordPending || not liveCall || not recordStartAllowed), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaRecord { conversationId = call.conversationId, callRef = call.callRef, action = "start", consentRevision = snapshot.recording.policyRevision })) ] [ text "Start server packet recording" ]
                , button [ type_ "button", disabled (not liveCall || (snapshot.recording.actual /= "active" && snapshot.recording.desiredAction /= Just "start" && not (List.member snapshot.recording.requestState [ "pending", "unknown" ]) && not (List.member snapshot.recording.consentRequest [ "pending", "unknown" ]))), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaRecord { conversationId = call.conversationId, callRef = call.callRef, action = "stop", consentRevision = snapshot.recording.policyRevision })) ] [ text "Stop server recording" ]
                , p [ attribute "role" "status" ] [ text ("Recording request: " ++ Maybe.withDefault "none" snapshot.recording.desiredAction ++ "; outcome: " ++ snapshot.recording.requestState ++ ".") ]
                , p [ attribute "role" "note" ] [ text "Recording stores a server packet journal. It does not promise a playable movie, export, or decryption." ]
                , h3 [] [ text "Live captions" ]
                , p [ attribute "role" "note" ] [ text "Caption text is server-visible and may be retained. Browser speech-service mode can send microphone audio to that service and needs separate consent." ]
                , label [] [ text "Language", input [ value captionLanguage, onInput MediaCaptionLanguageChanged, attribute "maxlength" "64" ] [] ]
                , button [ type_ "button", disabled (authoringPending || not liveCall || String.isEmpty captionLanguage), attribute "data-onyx-media-gesture" "caption-prepare", attribute "data-onyx-media-conversation" call.conversationId, attribute "data-onyx-media-call-ref" call.callRef, attribute "data-onyx-media-language" captionLanguage ] [ text "Prepare local language" ]
                , label [] [ input [ type_ "checkbox", checked browserServiceConsent, attribute "aria-label" "Allow browser speech service to receive microphone audio", onCheck MediaBrowserAudioConsentChanged ] [], text "Allow browser speech service to receive microphone audio" ]
                , button [ type_ "button", disabled (authoringPending || not liveCall || String.isEmpty captionLanguage || not browserServiceConsent), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaCaptionStart call.conversationId call.callRef captionLanguage "browser-service" True)) ] [ text "Start browser-service captions" ]
                , button [ type_ "button", disabled (authoringPending || not liveCall || String.isEmpty captionLanguage), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaCaptionStart call.conversationId call.callRef captionLanguage "local" False)) ] [ text "Start local captions" ]
                , button [ type_ "button", disabled (authoringPending || not liveCall || Maybe.map .callRef captions /= Just call.callRef), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaCaptionStop call.conversationId call.callRef)) ] [ text "Stop captions" ]
                , button [ type_ "button", disabled (authoringPending || not liveCall), attribute "data-onyx-media-gesture" "audio-recover", attribute "data-onyx-media-conversation" call.conversationId, attribute "data-onyx-media-call-ref" call.callRef ] [ text "Resume available audio contexts" ]
                ]
    in
    div [ class "onyx-media-controls", attribute "aria-label" "Media device and call controls" ]
        [ button [ type_ "button", disabled authoringPending, onClick (RuntimeDomainActionRequested RuntimeDomain.MediaInspect) ] [ text "Refresh media status" ]
        , case gestureResult of
            Just status -> p [ attribute "role" "status", attribute "aria-live" "polite" ] [ text (status.gesture ++ ": " ++ status.state ++ Maybe.withDefault "" (Maybe.map ((++) ". ") status.reason)) ]
            Nothing -> text ""
        , case currentSnapshot of
            Nothing -> p [ attribute "role" "status" ] [ text "Live media device and call state is unavailable." ]
            Just snapshot ->
                div []
                    [ case snapshot.soundcheck of
                        Just result -> p [ attribute "role" "status", attribute "aria-live" "polite" ] [ text ("Microphone check: " ++ result.state ++ "; RMS " ++ Maybe.withDefault "unavailable" (Maybe.map String.fromFloat result.rms) ++ "; sampled frames " ++ String.fromInt result.sampledFrames ++ ".") ]
                        Nothing -> p [ attribute "role" "status" ] [ text "No microphone input check is reported." ]
                    , button [ type_ "button", disabled authoringPending, attribute "data-onyx-media-capture" "soundcheck", attribute "data-onyx-media-conversation" "soundcheck" ] [ text "Check microphone input" ]
                    , case exactCall snapshot of
                        Just call -> callPanel snapshot call
                        Nothing ->
                            div []
                                [ p [ attribute "role" "status" ] [ text "No current call for the selected conversation is reported." ]
                                , devicePreferences snapshot volumePercent authoringPending
                                ]
                    , View.CaptionControls.snapshotView snapshot.caption
                    , transcriptView activeChannel transcripts
                    , Html.details [ class "onyx-call-diagnostics" ]
                        [ Html.summary [] [ text "Call diagnostics" ]
                        , View.CallSetup.snapshotView currentSnapshot
                        , View.MediaDiagnostics.snapshotView (Just snapshot.telemetry)
                        , View.MediaInterop.snapshotView snapshot.webRtc
                        , experimentSnapshot snapshot
                        , case snapshot.experimentRef of
                            Just experimentRef -> button [ type_ "button", disabled authoringPending, onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaWebRtcStop experimentRef)) ] [ text "Stop local loopback experiment" ]
                            Nothing -> text ""
                        , case activeChannel of
                            Just room -> button [ type_ "button", disabled authoringPending, attribute "data-onyx-media-capture" "webrtc-voice", attribute "data-onyx-media-conversation" room ] [ text "Run same-browser audio loopback" ]
                            Nothing -> text ""
                        , case activeChannel of
                            Just room -> button [ type_ "button", disabled authoringPending, attribute "data-onyx-media-capture" "webrtc-video", attribute "data-onyx-media-conversation" room ] [ text "Run same-browser video loopback" ]
                            Nothing -> text ""
                        ]
                    ]
        ]


devicePreferences : RuntimeDomain.MediaControlView -> Int -> Bool -> Html Msg
devicePreferences snapshot volumePercent authoringPending =
    div [ class "onyx-media-device-preferences" ]
        [ h2 [] [ text "Device preferences" ]
        , h3 [] [ text "Microphone" ]
        , ul []
            (List.map
                (\device -> li [] [ button [ type_ "button", disabled (authoringPending || snapshot.devices.selectedInputRef == Just device.ref), onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaInput { deviceRef = Just device.ref, conversationId = Nothing, callRef = Nothing, captureRef = Nothing })) ] [ text ((if snapshot.devices.selectedInputRef == Just device.ref then "Selected: " else "Use: ") ++ device.label) ] ])
                snapshot.devices.inputs
            )
        , case snapshot.call of
            Just call ->
                button
                    [ type_ "button"
                    , disabled authoringPending
                    , attribute "data-onyx-media-capture" "input-switch"
                    , attribute "data-onyx-media-conversation" call.conversationId
                    , attribute "data-onyx-media-call-ref" call.callRef
                    , attribute "data-onyx-media-device-ref" ""
                    ]
                    [ text "Use system microphone" ]

            Nothing ->
                button [ type_ "button", disabled authoringPending, onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaInput { deviceRef = Nothing, conversationId = Nothing, callRef = Nothing, captureRef = Nothing })) ] [ text "Use system microphone" ]
        , h3 [] [ text "Speaker" ]
        , ul []
            (List.map
                (\device -> li [] [ button [ type_ "button", disabled (authoringPending || snapshot.devices.selectedOutputRef == Just device.ref), attribute "data-onyx-media-gesture" "output-select", attribute "data-onyx-media-conversation" (Maybe.withDefault "" (Maybe.map .conversationId snapshot.call)), attribute "data-onyx-media-call-ref" (Maybe.withDefault "" (Maybe.map .callRef snapshot.call)), attribute "data-onyx-media-device-ref" device.ref, attribute "data-onyx-media-volume-percent" (String.fromInt volumePercent) ] [ text ((if snapshot.devices.selectedOutputRef == Just device.ref then "Selected: " else "Use: ") ++ device.label) ] ])
                snapshot.devices.outputs
            )
        , button [ type_ "button", disabled authoringPending, attribute "data-onyx-media-gesture" "output-select", attribute "data-onyx-media-conversation" (Maybe.withDefault "" (Maybe.map .conversationId snapshot.call)), attribute "data-onyx-media-call-ref" (Maybe.withDefault "" (Maybe.map .callRef snapshot.call)), attribute "data-onyx-media-device-ref" "", attribute "data-onyx-media-volume-percent" (String.fromInt volumePercent) ] [ text "Use system speaker" ]
        ]


experimentSnapshot : RuntimeDomain.MediaControlView -> Html Msg
experimentSnapshot snapshot =
    case snapshot.experiment of
        Just experiment ->
            div [ class "onyx-media-experiment" ]
                [ h3 [] [ text "Local loopback negotiation" ]
                , p [] [ text ("Phase: " ++ experiment.phase ++ "; audio codec: " ++ Maybe.withDefault "unavailable" experiment.audioCodec ++ "; video codec: " ++ Maybe.withDefault "unavailable" experiment.videoCodec ++ "; ICE: " ++ experiment.iceState ++ "; DTLS: " ++ experiment.dtlsState ++ "; transport: " ++ experiment.transportClass ++ ".") ]
                ]

        Nothing ->
            text ""


transcriptView : Maybe String -> List TranscriptEntry -> Html Msg
transcriptView maybeRoom entries =
    case maybeRoom of
        Just room ->
            div [ class "onyx-media-transcript" ]
                [ h3 [] [ text ("Current room caption transcript: " ++ room) ]
                , ul []
                    (List.take Media.maxTranscriptEntries entries
                        |> List.map (\entry -> li [] [ text (Maybe.withDefault "" entry.time ++ " " ++ entry.nick ++ ": " ++ entry.text) ])
                    )
                ]

        Nothing ->
            text ""


presentationOf : CallHub -> HubPresentation
presentationOf hub =
    Media.classifyHubPresentation hub.lifecycle hub.startedAt


presentationWord : HubPresentation -> String
presentationWord presentation =
    case presentation of
        HubRingingIn ->
            "ringing_in"

        HubRingingOut ->
            "ringing_out"

        HubProvisional ->
            "provisional"

        HubEstablished ->
            "established"

        HubIdle ->
            "idle"


hubTitle : HubPresentation -> String
hubTitle presentation =
    case presentation of
        HubRingingIn ->
            "Incoming call"

        HubRingingOut ->
            "Calling…"

        HubProvisional ->
            "Connecting…"

        HubEstablished ->
            "In call"

        HubIdle ->
            "Start a call"


callStage : MediaState -> CallHub -> Maybe String -> Maybe String -> Bool -> Html Msg
callStage mediaState hub activeChannel liveCallRef authoringPending =
    let
        presentation =
            presentationOf hub

        room =
            Media.hubRoomLabel hub
                |> (\found ->
                        case found of
                            Just r ->
                                Just r

                            Nothing ->
                                activeChannel
                   )

        roomKey =
            room |> Maybe.map String.toLower |> Maybe.withDefault ""

        participants =
            if String.isEmpty roomKey then
                []

            else
                Dict.get roomKey mediaState.participants |> Maybe.withDefault []

        speakingSet =
            Dict.get roomKey mediaState.speaking |> Maybe.withDefault Set.empty

        mutedSet =
            Dict.get roomKey mediaState.muted |> Maybe.withDefault Set.empty

        handsSet =
            Dict.get roomKey mediaState.hands |> Maybe.withDefault Set.empty
    in
    if presentation /= HubEstablished && presentation /= HubProvisional then
        text ""

    else
        section [ class "onyx-call-stage", attribute "aria-label" "Call video stage and participants" ]
            [ div [ class "onyx-call-video-surface" ]
                [ div [ class "onyx-call-remote-stage", id "onyx-call-remote-stage" ]
                    [ Html.node "video"
                        [ id "onyx-call-remote-video"
                        , class "onyx-call-video-el"
                        , attribute "autoplay" ""
                        , attribute "playsinline" ""
                        , attribute "aria-label" "Remote video and screen share"
                        ]
                        []
                    , span [ class "onyx-call-stage-hint" ] [ text "Remote video and screen shares appear here" ]
                    ]
                , div [ class "onyx-call-local-video", id "onyx-call-local-video" ]
                    [ Html.node "video"
                        [ id "onyx-call-local-video-el"
                        , class "onyx-call-video-el"
                        , attribute "autoplay" ""
                        , attribute "muted" ""
                        , attribute "playsinline" ""
                        , attribute "aria-label" "Local camera preview"
                        ]
                        []
                    , span [ class "onyx-call-stage-hint" ] [ text "Local camera preview" ]
                    ]
                ]
            , if List.isEmpty participants then
                p [ class "onyx-empty-small", attribute "role" "status" ] [ text "Waiting for call participants…" ]

              else
                ul [ class "onyx-call-tile-grid", attribute "aria-label" "Call participants" ]
                    (List.map
                        (\nick ->
                            let
                                isSpeaking =
                                    Set.member nick speakingSet

                                isMuted =
                                    Set.member nick mutedSet

                                hasHand =
                                    Set.member nick handsSet
                            in
                            li
                                [ classList
                                    [ ( "onyx-call-tile", True )
                                    , ( "onyx-call-tile--speaking", isSpeaking )
                                    ]
                                ]
                                [ Avatar.view { name = nick, owner = False, size = Avatar.Md, extraClass = "", hidden = True }
                                , div [ class "onyx-call-tile-meta" ]
                                    [ strong [] [ text nick ]
                                    , if isMuted then
                                        span [ attribute "title" "Muted", attribute "aria-label" "Muted" ] [ text "Muted" ]

                                      else
                                        text ""
                                    , if hasHand then
                                        span [ attribute "title" "Hand raised", attribute "aria-label" "Hand raised" ]
                                            [ span [ class "onyx-icon", attribute "data-icon" "hand", attribute "aria-hidden" "true" ] [] ]

                                      else
                                        text ""
                                    ]
                                ]
                        )
                        participants
                    )
            , case ( room, liveCallRef ) of
                ( Just where_, Just _ ) ->
                    div [ class "onyx-call-react-bar", attribute "aria-label" "Call reactions" ]
                        [ button [ type_ "button", disabled authoringPending, onClick (ExecuteSlashCommand { target = Just where_, command = "/hand up" }) ] [ text "Raise hand" ]
                        , button [ type_ "button", disabled authoringPending, onClick (ExecuteSlashCommand { target = Just where_, command = "/hand down" }) ] [ text "Lower hand" ]
                        , button [ type_ "button", disabled authoringPending, onClick (ExecuteSlashCommand { target = Just where_, command = "/transcript" }) ] [ text "Load transcript" ]
                        ]

                _ ->
                    text ""
            ]


callsHub : CallHub -> Maybe String -> Maybe String -> Bool -> Bool -> Maybe RuntimeDomain.MediaQualityView -> Bool -> Bool -> Html Msg
callsHub hub activeChannel liveCallRef selfMuted selfDeafened qualityView qualityOwnerCurrent authoringPending =
    let
        presentation =
            presentationOf hub

        label =
            Media.hubRoomLabel hub

        inCall =
            presentation == HubProvisional || presentation == HubEstablished

        idleOutcome =
            if presentation == HubIdle then
                hub.outcome

            else
                Nothing

        qualityControls =
            case ( hub.lifecycle, activeChannel, qualityView ) of
                ( Media.InCall, Just active, Just quality ) ->
                    if qualityOwnerCurrent && quality.conversationId == active then
                        Html.details [ class "onyx-calls-quality" ]
                            [ Html.summary [] [ text "Call quality" ]
                            , p [ attribute "role" "status", attribute "aria-live" "polite" ]
                                [ text
                                    ("Desired policy: " ++ quality.desiredPolicy
                                        ++ ". Observed network tier: " ++ Maybe.withDefault "unavailable" (Maybe.map String.fromInt quality.observedNetworkTier)
                                        ++ "; observed audio quality: " ++ (Maybe.map String.fromInt quality.observedAudioQuality |> Maybe.withDefault "unavailable")
                                        ++ "; video: " ++ quality.videoState ++ "."
                                    )
                                ]
                            , p [] [ text "Choosing Auto never starts or restores camera capture; use the explicit camera control for that." ]
                            , div [ class "onyx-calls-quality-policies" ]
                                (List.map
                                    (\( policy, policyLabel ) ->
                                        button
                                            [ type_ "button"
                                            , disabled authoringPending
                                            , attribute "aria-pressed" (if quality.desiredPolicy == policy then "true" else "false")
                                            , onClick (MediaQualityPolicySet policy)
                                            ]
                                            [ text policyLabel ]
                                    )
                                    [ ( "auto", "Auto" ), ( "balanced", "Balanced" ), ( "audio-priority", "Audio priority" ) ]
                                )
                            ]

                    else
                        text ""

                _ ->
                    text ""
    in
    section
        [ class "onyx-calls"
        , id "room-call-stage"
        , tabindex -1
        , attribute "data-call-presentation" (presentationWord presentation)
        , attribute "aria-label" "Calls"
        ]
        [ div [ attribute "role" "status", attribute "data-testid" "calls-hub-status" ]
            [ h2 [ class "onyx-calls-title" ]
                [ text (hubTitle presentation)
                , case label of
                    Just where_ ->
                        span [ class "onyx-calls-where" ] [ text (" " ++ where_) ]

                    Nothing ->
                        text ""
                ]
            ]
        , if presentation == HubRingingIn then
            div [ class "onyx-calls-controls onyx-call-dock" ]
                [ button
                    [ type_ "button"
                    , class "onyx-calls-primary"
                    , attribute "data-onyx-media-capture" "voice"
                    , attribute "data-onyx-media-conversation" (Maybe.withDefault (Maybe.withDefault "" activeChannel) label)
                    ]
                    [ text "Accept" ]
                , button
                    [ type_ "button"
                    , class "onyx-calls-leave"
                    , onClick CallLeave
                    ]
                    [ text "Decline" ]
                ]

          else if presentation == HubRingingOut then
            div [ class "onyx-calls-controls onyx-call-dock" ]
                [ button
                    [ type_ "button"
                    , class "onyx-calls-leave"
                    , onClick CallLeave
                    ]
                    [ text "Cancel" ]
                ]

          else if inCall then
            div [ class "onyx-calls-controls onyx-call-dock" ]
                [ button
                    [ type_ "button"
                    , class "onyx-calls-mute"
                    , attribute "aria-pressed" (if selfMuted then "true" else "false")
                    , disabled (presentation /= HubEstablished)
                    , onClick CallToggleMute
                    ]
                    [ text
                        (if selfMuted then
                            "Unmute"

                         else
                            "Mute"
                        )
                    ]
                , button
                    [ type_ "button"
                    , class "onyx-calls-deafen"
                    , attribute "aria-pressed" (if selfDeafened then "true" else "false")
                    , disabled (presentation /= HubEstablished)
                    , onClick CallToggleDeafen
                    ]
                    [ text
                        (if selfDeafened then
                            "Undeafen"

                         else
                            "Deafen"
                        )
                    ]
                , case label of
                    Just where_ ->
                        button
                            [ type_ "button"
                            , class "onyx-calls-camera"
                            , attribute "data-onyx-media-capture" "video"
                            , attribute "data-onyx-media-conversation" where_
                            , disabled (presentation /= HubEstablished)
                            ]
                            [ text "Camera" ]

                    Nothing ->
                        text ""
                , case label of
                    Just where_ ->
                        case liveCallRef of
                            Just callRef ->
                                button
                                    [ type_ "button"
                                    , class "onyx-calls-screen-share"
                                    , attribute "data-onyx-media-capture" "screen"
                                    , attribute "data-onyx-media-conversation" where_
                                    , attribute "data-onyx-media-call-ref" callRef
                                    ]
                                    [ text "Share screen" ]

                            Nothing ->
                                text ""

                    Nothing ->
                        text ""
                , case label of
                    Just where_ ->
                        case liveCallRef of
                            Just _ ->
                                button
                                    [ type_ "button"
                                    , class "onyx-calls-screen-stop"
                                    , disabled authoringPending
                                    , onClick (RuntimeDomainActionRequested (RuntimeDomain.MediaScreenStop where_))
                                    ]
                                    [ text "Stop sharing" ]

                            Nothing ->
                                text ""

                    Nothing ->
                        text ""
                , button
                    [ type_ "button"
                    , class "onyx-calls-leave"
                    , onClick CallLeave
                    ]
                    [ text "Leave call" ]
                ]

          else
            text ""
        , case idleOutcome of
            Just outcome ->
                let
                    copy =
                        Media.callOutcomeCopy outcome
                in
                p [ class "onyx-calls-outcome", attribute "data-testid" "calls-hub-outcome" ]
                    [ strong [] [ text copy.title ]
                    , span [] [ text copy.detail ]
                    ]

            Nothing ->
                text ""
        , case ( inCall, label ) of
            ( True, Just where_ ) ->
                button
                    [ class "onyx-calls-primary"
                    , onClick (CallsReturnToCall where_)
                    ]
                    [ text "Back to chat" ]

            _ ->
                button
                    [ class "onyx-calls-primary"
                    , onClick (NavSelect Nav.Rooms)
                    ]
                    [ text "Choose a room" ]
        , case ( presentation, activeChannel ) of
            ( HubIdle, Just where_ ) ->
                div [ class "onyx-calls-join" ]
                    [ button
                        [ class "onyx-calls-join-voice"
                        , attribute "data-onyx-media-capture" "voice"
                        , attribute "data-onyx-media-conversation" where_
                        ]
                        [ text ("Join call in " ++ where_) ]
                    , button
                        [ class "onyx-calls-join-video"
                        , attribute "data-onyx-media-capture" "video"
                        , attribute "data-onyx-media-conversation" where_
                        ]
                        [ text ("Join with video in " ++ where_) ]
                    , button
                        [ class "onyx-calls-camera-preview"
                        , attribute "data-onyx-media-capture" "camera-preview"
                        , attribute "data-onyx-media-conversation" where_
                        ]
                        [ text "Preview camera" ]
                    , button
                        [ class "onyx-calls-webrtc-check"
                        , attribute "data-onyx-media-capture" "webrtc-voice"
                        , attribute "data-onyx-media-conversation" where_
                        ]
                        [ text "Run local WebRTC compatibility check" ]
                    ]

            _ ->
                text ""
        , p [ class "onyx-calls-caption-disclosure" ]
            [ text "The server can read and record captions, even when your device generates them locally." ]
        , qualityControls
        ]
