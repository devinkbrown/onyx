module PolishRegressionTest exposing (suite)

import App exposing (..)
import Expect
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "Polish and bug-hunt regressions"
        [ test "QuickSwitchMove allows negative index so ArrowUp from 0 wraps via modBy" <|
            \_ ->
                let
                    opened =
                        Tuple.first (update QuickSwitchToggle blank)

                    ( moved, _ ) =
                        update (QuickSwitchMove -1) opened
                in
                Expect.equal -1 moved.quickSwitchIndex
        , test "ComposerEmojiPick routes through ComposerInput and respects retainedDraftLocked" <|
            \_ ->
                let
                    ( picked, _ ) =
                        update (ComposerEmojiPick "🔥") { blank | composer = "hi ", composerEmojiOpen = True }

                    lockedModel =
                        { blank
                            | composer = "locked"
                            , composerEmojiOpen = True
                            , retiredDraftOwner =
                                Just
                                    { networkId = "net-1"
                                    , accountId = Nothing
                                    , ownerRef = "old-owner"
                                    , connectionGeneration = 1
                                    }
                        }

                    ( blocked, _ ) =
                        update (ComposerEmojiPick "🔥") lockedModel
                in
                Expect.all
                    [ \_ -> Expect.equal "hi 🔥" picked.composer
                    , \_ -> Expect.equal False picked.composerEmojiOpen
                    , \_ -> Expect.equal "locked" blocked.composer
                    , \_ -> Expect.equal False blocked.composerEmojiOpen
                    ]
                    ()
        , test "NOTE FILEHOST TICKET is never logged into Elm service notices" <|
            \_ ->
                let
                    secretTicket =
                        "supersecret-bearer-ticket-123456"

                    ( after, _ ) =
                        update (WsLineReceived (":irc.example NOTE FILEHOST TICKET attachment https://files.eshmaki.me/upload 120 10485760 :" ++ secretTicket)) blank

                    leaked =
                        List.any (\line -> String.contains secretTicket line) after.serverNotices
                in
                Expect.equal False leaked
        ]
