module RoomPolicy exposing (AiFlag(..), Change(..), Deletion, Pending, PendingDeletion, aiFlags, aiSummary, canonicalKey, deleteProperties, deletionFromParams, flagEnabled, flagLabel, historyLabel, historyOptions, property)

import Dict exposing (Dict)
import HistoryPolicy exposing (HistoryPolicy(..))
import RoomEvent


type AiFlag
    = NoAi
    | LocalOnly
    | AllowServer


type Change
    = HistoryAccess HistoryPolicy
    | AiConsent AiFlag Bool


type alias Pending =
    { room : String
    , key : String
    , value : String
    , deadline : Float
    }


type Deletion
    = DeleteKey String
    | ClearTrackedKeys


type alias PendingDeletion =
    { room : String
    , deletion : Deletion
    , deadline : Float
    }


{-| IRCX accepts both the short form with an empty trailing value and the
explicit SET form without a value. CLEAR removes all stored properties.
-}
deletionFromParams : List String -> Maybe ( String, Deletion )
deletionFromParams params =
    let
        delete room key =
            trackedDeletionKey key |> Maybe.map (\name -> ( room, DeleteKey name ))
    in
    case params of
        [ room, verb ] ->
            if String.toUpper verb == "CLEAR" then
                Just ( room, ClearTrackedKeys )

            else
                Nothing

        [ room, verb, key ] ->
            if String.toUpper verb == "SET" then
                delete room key

            else if String.isEmpty key then
                delete room verb

            else
                Nothing

        [ room, verb, key, "" ] ->
            if String.toUpper verb == "SET" then
                delete room key

            else
                Nothing

        _ ->
            Nothing


deleteProperties : Deletion -> Dict String String -> Dict String String
deleteProperties deletion props =
    case deletion of
        DeleteKey key ->
            Dict.remove key props

        ClearTrackedKeys ->
            Dict.filter (\key _ -> trackedDeletionKey key == Nothing) props


trackedDeletionKey : String -> Maybe String
trackedDeletionKey key =
    if String.toLower key == RoomEvent.propertyKey then
        Just RoomEvent.propertyKey

    else
        canonicalKey key


historyOptions : List HistoryPolicy
historyOptions =
    [ Public, Members, Opers ]


historyLabel : HistoryPolicy -> String
historyLabel policy =
    case policy of
        Public ->
            "Normal room visibility"

        Members ->
            "Room members and network operators"

        Opers ->
            "Network operators only"


aiFlags : List AiFlag
aiFlags =
    [ NoAi, LocalOnly, AllowServer ]


flagKey : AiFlag -> String
flagKey flag =
    case flag of
        NoAi ->
            "no-ai"

        LocalOnly ->
            "local-only"

        AllowServer ->
            "server-ai-ok"


flagLabel : AiFlag -> String
flagLabel flag =
    case flag of
        NoAi ->
            "Disallow AI processing"

        LocalOnly ->
            "Allow only on-device AI"

        AllowServer ->
            "Allow server-side AI on eligible plaintext"


canonicalKey : String -> Maybe String
canonicalKey name =
    let
        lower = String.toLower name
    in
    if lower == HistoryPolicy.historyPolicyProp || List.member lower (List.map flagKey aiFlags) then
        Just lower

    else
        Nothing


flagEnabled : Dict String String -> AiFlag -> Bool
flagEnabled props flag =
    Dict.get (flagKey flag) props == Just "1"


aiSummary : Dict String String -> String
aiSummary props =
    if flagEnabled props NoAi then
        "AI processing is disallowed."

    else if flagEnabled props LocalOnly then
        "Only on-device AI is permitted."

    else if flagEnabled props AllowServer then
        "Server-side AI is permitted for eligible plaintext."

    else
        "Server-side AI is off by default."


property : Change -> ( String, String )
property change =
    case change of
        HistoryAccess policy ->
            ( HistoryPolicy.historyPolicyProp
            , case policy of
                Public ->
                    "public"

                Members ->
                    "members"

                Opers ->
                    "opers"
            )

        AiConsent flag enabled ->
            ( flagKey flag
            , if enabled then
                "1"

              else
                "0"
            )
