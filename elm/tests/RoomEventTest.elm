module RoomEventTest exposing (suite)

import App
import Expect
import Invite
import RoomEvent
import Test exposing (Test, describe, test)
import Url


suite : Test
suite =
    describe "room events"
        [ test "the public room record must have a timely start and a title" <|
            \_ ->
                let
                    read =
                        RoomEvent.upcoming 1767225600000 App.sanitizeEventTitle
                in
                Expect.equal
                    [ Just { startsAt = 1767229200000, title = "Welcome | introductions" }, Nothing, Nothing, Nothing ]
                    (List.map read [ "1767229200|Welcome | introductions", "1767225599|Past", "1997229200|Far future", "1767229200| " ])
        , test "the calendar export escapes title punctuation and folds UTF-8 without splitting a character" <|
            \_ ->
                let
                    uri =
                        RoomEvent.calendarHref
                            { room = "#root"
                            , title = "Hello, #root; " ++ String.repeat 40 "🌱"
                            , utc = "2026-01-01T01:00:00.000Z"
                            , invite = "https://eshmaki.me/invite/?join=%23root"
                            }

                    content =
                        Url.percentDecode (String.dropLeft (String.length "data:text/calendar;charset=utf-8,") uri)
                            |> Maybe.withDefault ""

                    unfolded =
                        String.replace "\u{000D}\u{000A} " "" content
                in
                Expect.all
                    [ \_ -> Expect.equal True (String.contains "DTSTART:20260101T010000Z" content)
                    , \_ -> Expect.equal True (String.contains ("SUMMARY:Hello\\, #root\\; " ++ String.repeat 40 "🌱") unfolded)
                    , \_ -> Expect.equal True (List.all (Invite.utf8ByteLength >> (>=) 75) (String.split "\u{000D}\u{000A}" content))
                    ]
                    ()
        ]
