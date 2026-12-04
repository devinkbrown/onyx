module HistoryPolicy exposing
    ( HistoryPolicy(..)
    , historyPolicyProp
    , isHistoryPolicy
    , parseHistoryPolicy
    )

{-| IRCX `history-policy` channel property helpers.

Server values: `public` (normal history visibility), `members` (room
members and network operators), `opers` (network operators only).

Absent settings use `Public`. Unrecognized stored values use `Members`.
-}


historyPolicyProp : String
historyPolicyProp =
    "history-policy"


type HistoryPolicy
    = Public
    | Members
    | Opers


parseHistoryPolicy : Maybe String -> HistoryPolicy
parseHistoryPolicy raw =
    case Maybe.map String.toLower raw of
        Nothing ->
            Public

        Just "public" ->
            Public

        Just "opers" ->
            Opers

        _ ->
            Members


{-| Exact-membership check on untrusted strings (case-sensitive, no
trim — mirroring the oracle). Well-typed `HistoryPolicy` values are
valid by construction.
-}
isHistoryPolicy : String -> Bool
isHistoryPolicy value =
    value == "public" || value == "members" || value == "opers"
