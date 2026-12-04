module AccessDesk exposing (Action(..), Operation(..), Pending, State, blank, draftEntry, levels)

import Ircx exposing (AccessEntry, AccessLevel(..))


type Action
    = Refresh
    | Mask String
    | Level String
    | Duration String
    | Add
    | ReviewRemove AccessEntry
    | CancelRemove
    | ConfirmRemove


type Operation
    = WaitingForPong String String
    | Loading (Maybe (List AccessEntry))
    | Adding AccessEntry
    | Removing AccessEntry


type alias Pending =
    { operation : Operation
    , deadline : Float
    , label : Maybe String
    }


type alias State =
    { room : String
    , loaded : Bool
    , entries : List AccessEntry
    , pending : Maybe Pending
    , mask : String
    , level : AccessLevel
    , seconds : String
    , remove : Maybe AccessEntry
    , feedback : String
    }


blank : State
blank =
    { room = ""
    , loaded = False
    , entries = []
    , pending = Nothing
    , mask = ""
    , level = Deny
    , seconds = ""
    , remove = Nothing
    , feedback = ""
    }


levels : List AccessLevel
levels =
    [ Deny, Voice, Grant, Host, Owner, Founder ]


draftEntry : State -> Result String AccessEntry
draftEntry state =
    let
        duration =
            String.trim state.seconds
    in
    case Ircx.normalizeAccessMask (Just state.mask) of
        Nothing ->
            Err "Enter a nickname or a complete nick!user@host mask."

        Just mask ->
            if duration == "" then
                Ok { level = state.level, mask = mask, setBy = Nothing, duration = Nothing }

            else
                case String.toInt duration of
                    Just seconds ->
                        if seconds > 0 && seconds <= Ircx.maxAccessTimeoutSeconds then
                            Ok { level = state.level, mask = mask, setBy = Nothing, duration = Just seconds }

                        else
                            Err durationError

                    Nothing ->
                        Err durationError


durationError : String
durationError =
    "Enter a duration from 1 to " ++ String.fromInt Ircx.maxAccessTimeoutSeconds ++ " seconds, or leave it empty."
