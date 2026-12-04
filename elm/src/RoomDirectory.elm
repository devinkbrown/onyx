module RoomDirectory exposing (Entry, Extension(..), ExtendedPhase(..), Reply(..), decodeExtendedReply)

{-| Onyx Server's extended room-directory reply. The caller checks the
server and recipient before applying a reply to an in-flight request.
-}


type alias Entry =
    { name : String
    , count : Int
    , topic : String
    }


type Extension
    = AwaitingIrcx
    | Available
    | Unavailable


type ExtendedPhase
    = AwaitingStart
    | Collecting { truncated : Bool }


type Reply
    = Started
    | Room Entry
    | Truncated
    | Finished


decodeExtendedReply : String -> List String -> Maybe Reply
decodeExtendedReply command params =
    case ( command, params ) of
        ( "811", [ _, "Channel", "Members", "CreatedMs", "TopicMs", "Topic" ] ) ->
            Just Started

        ( "812", [ _, name, count, created, topicAt, topic ] ) ->
            if unsigned created /= Nothing && unsigned topicAt /= Nothing then
                unsigned count
                    |> Maybe.map (\members -> Room { name = name, count = members, topic = topic })

            else
                Nothing

        ( "816", [ _, count, _ ] ) ->
            Maybe.map (always Truncated) (unsigned count)

        ( "817", [ _, _ ] ) ->
            Just Finished

        _ ->
            Nothing


unsigned : String -> Maybe Int
unsigned raw =
    if String.isEmpty raw || String.length raw > 16 || not (String.all (\char -> char >= '0' && char <= '9') raw) then
        Nothing

    else
        String.toInt raw
            |> Maybe.andThen
                (\number ->
                    if number <= 9007199254740991 then
                        Just number

                    else
                        Nothing
                )
