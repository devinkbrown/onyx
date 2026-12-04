module SeenMessageIdsTest exposing (suite)

import Expect
import SeenMessageIds
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "recent IRC delivery IDs"
        [ test "keeps the last 400 IDs across multiple wraps" <|
            \_ ->
                let
                    seen =
                        List.range 1 1001
                            |> List.map String.fromInt
                            |> List.foldl SeenMessageIds.remember SeenMessageIds.empty
                in
                Expect.all
                    [ \_ -> Expect.equal (List.range 602 1001 |> List.reverse |> List.map String.fromInt) (SeenMessageIds.toList seen)
                    , \_ -> Expect.equal False (SeenMessageIds.member "601" seen)
                    , \_ -> Expect.equal True (SeenMessageIds.member "602" seen)
                    ]
                    ()
        , test "refreshes a known delivery without using a second slot" <|
            \_ ->
                let
                    deliveries =
                        (List.range 1 450 |> List.map String.fromInt) ++ [ "51", "451", "300", "452" ]

                    expected =
                        List.foldl (\id ids -> List.take 400 (id :: List.filter ((/=) id) ids)) [] deliveries

                    seen =
                        List.foldl SeenMessageIds.remember SeenMessageIds.empty deliveries
                in
                Expect.all
                    [ \_ -> Expect.equal expected (SeenMessageIds.toList seen)
                    , \_ -> Expect.equal True (SeenMessageIds.member "51" seen)
                    , \_ -> Expect.equal False (SeenMessageIds.member "52" seen)
                    ]
                    ()
        ]
