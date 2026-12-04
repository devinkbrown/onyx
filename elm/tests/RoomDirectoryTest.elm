module RoomDirectoryTest exposing (suite)

import App exposing (Model, Msg(..), Outbound(..))
import Expect
import Test exposing (Test, describe, test)
import Time


wire : String -> Model -> ( Model, List Outbound )
wire line =
    App.update (WsLineReceived line)


receive : Model -> List String -> Model
receive =
    List.foldl (\line model -> wire line model |> Tuple.first)


registered : Model
registered =
    let
        initial =
            App.blank
    in
    receive { initial | ourNick = "desk", nowMs = 1000 }
        [ ":chat.example 001 desk :Welcome" ]


ircx : Model
ircx =
    receive registered [ ":chat.example 800 desk 1 0 PLAIN 512 :OID=visible" ]


start : String
start =
    ":chat.example 811 desk Channel Members CreatedMs TopicMs :Topic"


finish : String
finish =
    ":chat.example 817 desk :End of LISTX"


room : String -> String
room name =
    ":chat.example 812 desk " ++ name ++ " 12 1760000000000 0 :A room topic"


suite : Test
suite =
    describe "extended room directory"
        [ test "only a trusted IRCX confirmation changes the next directory request" <|
            \_ ->
                let
                    untrusted =
                        receive registered
                            [ ":spoof.example 800 desk 1 0 PLAIN 512 :OID=visible"
                            , ":chat.example 800 other 1 0 PLAIN 512 :OID=visible"
                            ]
                in
                Expect.equal
                    [ [ SendLine "LIST\r\n" ], [ SendLine "LISTX\r\n" ] ]
                    (List.map (App.refreshChannelList >> Tuple.second) [ untrusted, ircx ])
        , test "accepts an extended burst from this server and preserves a partial-directory status" <|
            \_ ->
                let
                    asked =
                        App.refreshChannelList ircx |> Tuple.first

                    incoming =
                        receive asked
                            [ room "#before-start"
                            , start
                            , ":spoof.example 812 desk #forged 3 0 0 :Wrong server"
                            , ":chat.example 812 other #other 3 0 0 :Wrong recipient"
                            , ":chat.example 812 desk #malformed 3 broken 0 :Bad timestamp"
                            , ":chat.example 322 desk #legacy 3 :Wrong protocol"
                            , room "#public"
                            , ":chat.example 813 desk #public :Optional metadata"
                            , ":chat.example 816 desk 1 :LISTX results truncated"
                            , ":chat.example 323 desk :End of LIST"
                            ]

                    done =
                        receive incoming [ finish, room "#late" ]
                in
                Expect.all
                    [ \_ -> Expect.equal True incoming.channelListLoading
                    , \_ -> Expect.equal False done.channelListLoading
                    , \_ -> Expect.equal [ { name = "#public", count = 12, topic = "A room topic" } ] done.channelListCommitted
                    , \_ -> Expect.equal done.channelListCommitted done.channelList
                    , \_ -> Expect.equal True done.channelListTruncated
                    ]
                    ()
        , test "trusted refusal falls back to LIST and leaves late LISTX rows out" <|
            \_ ->
                let
                    asked =
                        App.refreshChannelList ircx |> Tuple.first

                    ( fallback, effects ) =
                        wire ":chat.example 421 desk LISTX :Unknown command" asked

                    done =
                        receive fallback
                            [ start, room "#late", finish, ":chat.example 322 desk #classic 6 :From LIST", ":chat.example 323 desk :End of LIST" ]
                in
                Expect.all
                    [ \_ -> Expect.equal [ SendLine "LIST\r\n" ] effects
                    , \_ -> Expect.equal [ "#classic" ] (List.map .name done.channelList)
                    , \_ -> Expect.equal False done.channelListTruncated
                    , \_ -> Expect.equal [ SendLine "LIST\r\n" ] (App.refreshChannelList done |> Tuple.second)
                    ]
                    ()
        , test "after an extended timeout a tick starts a separate classic request with a fresh deadline" <|
            \_ ->
                let
                    asked =
                        App.refreshChannelList ircx |> Tuple.first

                    ( fallback, effects ) =
                        App.update (Tick (Time.millisToPosix 16000)) asked
                in
                Expect.all
                    [ \_ -> Expect.equal True (List.member (SendLine "LIST\r\n") effects)
                    , \_ -> Expect.equal 31000 fallback.channelListDueMs
                    , \_ -> Expect.equal True (receive fallback [ finish ]).channelListLoading
                    ]
                    ()
        , test "owner changes discard directory entries and drain the earlier request" <|
            \_ ->
                let
                    asked =
                        App.refreshChannelList ircx |> Tuple.first

                    listed =
                        receive asked [ start, room "#membership-only" ]

                    changed =
                        App.quarantineOwnerChange listed

                    drained =
                        receive changed [ room "#late", ":chat.example 323 desk :End of LIST", finish ]
                in
                Expect.all
                    [ \_ -> Expect.equal [] changed.channelList
                    , \_ -> Expect.equal [] (App.refreshChannelList changed |> Tuple.second)
                    , \_ -> Expect.equal [] drained.channelList
                    , \_ -> Expect.equal [ SendLine "LISTX\r\n" ] (App.refreshChannelList drained |> Tuple.second)
                    ]
                    ()
        ]
