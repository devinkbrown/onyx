module ServerCommandsTest exposing (suite)

import Expect
import ServerCommands exposing (..)
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "ServerCommands"
        [ describe "channel ops"
            [ test "renameChannel validates channels and optional reason" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "RENAME #old #new Moved\r\n") (renameChannel "#old" "#new" (Just "Moved"))
                        , \_ -> Expect.equal (Just "RENAME #old #new :Moved room\r\n") (renameChannel "#old" "#new" (Just "Moved room"))
                        , \_ -> Expect.equal (Just "RENAME #old #new\r\n") (renameChannel "#old" "#new" Nothing)
                        , \_ -> Expect.equal Nothing (renameChannel "#same" "#same" Nothing)
                        , \_ -> Expect.equal Nothing (renameChannel "notchan" "#new" Nothing)
                        , \_ -> Expect.equal Nothing (renameChannel "#old" "#new" (Just "bad\r\nline"))
                        ]
                        ()
            , test "knockChannel builds KNOCK fail-closed" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "KNOCK #vip :let me in\r\n") (knockChannel "#vip" (Just "let me in"))
                        , \_ -> Expect.equal (Just "KNOCK #vip\r\n") (knockChannel "#vip" Nothing)
                        , \_ -> Expect.equal Nothing (knockChannel "vip" Nothing)
                        ]
                        ()
            , test "clearChannelUsers and tempMode build safe wire lines" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "CLEAR #room USERS Cleanup\r\n") (clearChannelUsers "#room" (Just "Cleanup"))
                        , \_ -> Expect.equal (Just "CLEAR #room USERS :Weekly cleanup\r\n") (clearChannelUsers "#room" (Just "Weekly cleanup"))
                        , \_ -> Expect.equal (Just "TEMPMODE SWEEP #room\r\n") (tempMode "sweep" "#room" "" [])
                        , \_ -> Expect.equal (Just "TEMPMODE ADD #room +m 300\r\n") (tempMode "add" "#room" "+m" [ "300" ])
                        , \_ -> Expect.equal Nothing (tempMode "bogus" "#room" "+m" [])
                        ]
                        ()
            , test "channelServiceCmd validates subcommand" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "CHANNEL INFO #room\r\n") (channelServiceCmd "info" "#room" [])
                        , \_ -> Expect.equal (Just "CHANNEL REGISTER #room\r\n") (channelServiceCmd "REGISTER" "#room" [])
                        , \_ -> Expect.equal Nothing (channelServiceCmd "UNKNOWN" "#room" [])
                        ]
                        ()
            ]
        , describe "account and oper ops"
            [ test "accountSetOption allowlists keys" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "ACCOUNTSET alice secret secure on\r\n") (accountSetOption "alice" "secret" "secure" "on")
                        , \_ -> Expect.equal Nothing (accountSetOption "alice" "secret" "admin" "on")
                        ]
                        ()
            , test "recover/release/seen/vhost/gag/mesh builders" <|
                \_ ->
                    Expect.all
                        [ \_ -> Expect.equal (Just "RECOVER alice\r\n") (recoverNickCmd "alice")
                        , \_ -> Expect.equal (Just "RELEASE alice\r\n") (releaseNickCmd "alice")
                        , \_ -> Expect.equal (Just "SEEN alice\r\n") (seenAccountCmd "alice")
                        , \_ -> Expect.equal (Just "VHOST REQUEST dev.onyx\r\n") (vhostRequestCmd "dev.onyx")
                        , \_ -> Expect.equal (Just "MODE troll +z\r\n") (gagUserCmd True "troll")
                        , \_ -> Expect.equal (Just "MODE troll -z\r\n") (gagUserCmd False "troll")
                        , \_ -> Expect.equal "LINKS\r\n" linksCmd
                        , \_ -> Expect.equal "MAP\r\n" mapCmd
                        , \_ -> Expect.equal "NETSTAT\r\n" netstatCmd
                        , \_ -> Expect.equal (Just "ROUTE node2\r\n") (routeCmd (Just "node2"))
                        , \_ -> Expect.equal "NETHEALTH\r\n" nethealthCmd
                        ]
                        ()
            ]
        , describe "numeric parsers"
            [ test "parseListModeRow handles invex/except/quiet" <|
                \_ ->
                    Expect.equal
                        (Just { mode = 'Z', channel = "#room", mask = "*!*@bad.host", setBy = Just "op", setAt = Just 1700000000 })
                        (parseListModeRow 'Z' [ "me", "#room", "*!*@bad.host", "op", "1700000000" ])
            , test "parseLinkRow and parseMapRow" <|
                \_ ->
                    Expect.all
                        [ \_ ->
                            Expect.equal
                                (Just { server = "node2.onyx", hub = "node1.onyx", info = "1 Mesh node" })
                                (parseLinkRow [ "me", "node2.onyx", "node1.onyx", "1", "Mesh", "node" ])
                        , \_ ->
                            Expect.equal
                                (Just { line = "eshmaki.me (12)" })
                                (parseMapRow [ "me", "eshmaki.me (12)" ])
                        ]
                        ()
            ]
        ]
