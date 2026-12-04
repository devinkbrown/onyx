module PrivateReport exposing (Observation, Request, View, summary)


type alias View =
    { flow : String
    , status : String
    , recipient : Maybe String
    , receipt : Maybe String
    }


type alias Observation =
    { flow : String
    , status : String
    , recipient : Maybe String
    , receipt : Maybe String
    , ownerRef : String
    , accountGeneration : Int
    , connectionGeneration : Int
    }


type alias Request =
    { action : String
    , flow : String
    , ownerRef : String
    , accountGeneration : Int
    , connectionGeneration : Int
    , target : String
    , reason : String
    }


summary : View -> String
summary view =
    case view.status of
        "loading" ->
            "Checking the private reporting service…"

        "ready" ->
            "Your report goes to " ++ Maybe.withDefault "the configured reviewers" view.recipient ++ ". It includes your account name, the reason, and the note you enter. Chat messages are not attached."

        "sending" ->
            "Waiting for the server receipt…"

        "stored" ->
            "Report received. Receipt: " ++ Maybe.withDefault "" view.receipt

        "invalid" ->
            "Use a single line with no more than 240 bytes for the optional note."

        "rejected" ->
            "The server declined the report."

        "unknown" ->
            "The server has not confirmed whether it saved the report. To retry in this tab, reopen the report and enter the same reason and note."

        "retry-mismatch" ->
            "Onyx is still waiting for a receipt for this report. Enter the same note to retry without creating another report."

        _ ->
            "Private reporting is unavailable on this connection."
