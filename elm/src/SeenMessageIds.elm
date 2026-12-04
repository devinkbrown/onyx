module SeenMessageIds exposing (SeenMessageIds, empty, member, remember, toList)

{-| The recent delivery IDs of one IRC target, bounded to the same window as
history replay. Membership checks and first deliveries avoid scanning history.
-}

import Array exposing (Array)
import Set exposing (Set)


type SeenMessageIds
    = SeenMessageIds { slots : Array String, oldest : Int, ids : Set String }


capacity : Int
capacity =
    400


empty : SeenMessageIds
empty =
    SeenMessageIds { slots = Array.empty, oldest = 0, ids = Set.empty }


member : String -> SeenMessageIds -> Bool
member id (SeenMessageIds seen) =
    Set.member id seen.ids


{-| Remember a delivery as the newest ID. A duplicate that has already passed
replay checks, such as a confirmed labelled echo, can refresh its position.
-}
remember : String -> SeenMessageIds -> SeenMessageIds
remember id seen =
    if member id seen then
        toList seen
            |> List.filter ((/=) id)
            |> List.reverse
            |> List.foldl append empty
            |> append id

    else
        append id seen


append : String -> SeenMessageIds -> SeenMessageIds
append id (SeenMessageIds seen) =
    if Array.length seen.slots < capacity then
        SeenMessageIds
            { seen | slots = Array.push id seen.slots, ids = Set.insert id seen.ids }

    else
        case Array.get seen.oldest seen.slots of
            Just evicted ->
                SeenMessageIds
                    { slots = Array.set seen.oldest id seen.slots
                    , oldest = modBy capacity (seen.oldest + 1)
                    , ids = seen.ids |> Set.remove evicted |> Set.insert id
                    }

            Nothing ->
                SeenMessageIds seen


{-| Most recent first. -}
toList : SeenMessageIds -> List String
toList (SeenMessageIds seen) =
    let
        slots =
            Array.toList seen.slots
    in
    List.reverse (List.drop seen.oldest slots ++ List.take seen.oldest slots)
