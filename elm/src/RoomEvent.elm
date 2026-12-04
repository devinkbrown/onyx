module RoomEvent exposing (Upcoming, calendarHref, propertyKey, upcoming)

import Invite
import Url


{-| The server-persisted IRCX property for a room event. -}
propertyKey : String
propertyKey =
    "ocean.event"


type alias Upcoming =
    { startsAt : Int
    , title : String
    }


upcoming : Float -> (String -> String) -> String -> Maybe Upcoming
upcoming now clean raw =
    case String.split "|" raw of
        seconds :: titleParts ->
            String.toInt seconds
                |> Maybe.andThen
                    (\timestamp ->
                        let
                            millis =
                                timestamp * 1000

                            title =
                                clean (String.join "|" titleParts)
                        in
                        if toFloat millis >= now && toFloat millis <= now + 366 * 24 * 60 * 60 * 1000 && not (String.isEmpty title) then
                            Just { startsAt = millis, title = title }

                        else
                            Nothing
                    )

        _ ->
            Nothing


calendarHref : { room : String, title : String, utc : String, invite : String } -> String
calendarHref input =
    let
        stamp =
            input.utc
                |> String.left 19
                |> String.replace "-" ""
                |> String.replace ":" ""
                |> (\value -> value ++ "Z")

        escape value =
            value
                |> String.replace "\\" "\\\\"
                |> String.replace ";" "\\;"
                |> String.replace "," "\\,"
                |> String.replace "\u{000D}" ""
                |> String.replace "\u{000A}" "\\n"

        content =
            [ "BEGIN:VCALENDAR"
                , "VERSION:2.0"
                , "PRODID:-//Onyx//Room event//EN"
                , "BEGIN:VEVENT"
                , "UID:" ++ stamp ++ "-" ++ Url.percentEncode input.room ++ "@onyx"
                , "DTSTAMP:" ++ stamp
                , "DTSTART:" ++ stamp
                , "SUMMARY:" ++ escape input.title
                , "DESCRIPTION:Open " ++ escape input.room ++ " in Onyx"
                , "URL:" ++ String.replace "\u{000D}" "" (String.replace "\u{000A}" "" input.invite)
                , "END:VEVENT"
                , "END:VCALENDAR"
                , ""
                ]
                |> List.concatMap foldLine
                |> String.join "\u{000D}\u{000A}"
    in
    "data:text/calendar;charset=utf-8," ++ Url.percentEncode content


foldLine : String -> List String
foldLine value =
    let
        step char ( current, byteCount, lines ) =
            let
                part =
                    String.fromChar char

                size =
                    Invite.utf8ByteLength part
            in
            if byteCount + size > 75 then
                ( " " ++ part, 1 + size, current :: lines )

            else
                ( current ++ part, byteCount + size, lines )

        ( pending, _, completed ) =
            List.foldl step ( "", 0, [] ) (String.toList value)
    in
    List.reverse (pending :: completed)
