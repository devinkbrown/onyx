module HistoryPolicyTest exposing (suite)

{-| Vectors for the server's `history-policy` channel property.
-}

import Expect
import HistoryPolicy exposing (..)
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "HistoryPolicy"
        [ test "parses known policies case-insensitively" <|
            \_ ->
                Expect.all
                    [ \_ -> Expect.equal Public (parseHistoryPolicy (Just "public"))
                    , \_ -> Expect.equal Members (parseHistoryPolicy (Just "members"))
                    , \_ -> Expect.equal Opers (parseHistoryPolicy (Just "Opers"))
                    ]
                    ()
        , test "only an absent value uses the normal visibility default" <|
            \_ ->
                Expect.all
                    [ \_ -> Expect.equal Members (parseHistoryPolicy (Just "everyone"))
                    , \_ -> Expect.equal Members (parseHistoryPolicy (Just ""))
                    , \_ -> Expect.equal Members (parseHistoryPolicy (Just "  OPERS "))
                    , \_ -> Expect.equal Public (parseHistoryPolicy Nothing)
                    ]
                    ()
        , test "exact-membership check is case-sensitive with no trim" <|
            \_ ->
                Expect.all
                    [ \_ -> Expect.equal True (isHistoryPolicy "public")
                    , \_ -> Expect.equal True (isHistoryPolicy "members")
                    , \_ -> Expect.equal True (isHistoryPolicy "opers")
                    , \_ -> Expect.equal False (isHistoryPolicy "Public")
                    , \_ -> Expect.equal False (isHistoryPolicy " members")
                    , \_ -> Expect.equal False (isHistoryPolicy "")
                    ]
                    ()
        , test "prop key is the wire-stable IRCX name" <|
            \_ -> Expect.equal "history-policy" historyPolicyProp
        ]
