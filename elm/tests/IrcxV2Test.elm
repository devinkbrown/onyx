module IrcxV2Test exposing (suite)

import Expect
import IrcxV2
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "ircx v2 builders"
        [ describe "directory"
            [ test "caps builds exact line" <|
                \_ -> IrcxV2.ircxDirectoryCommand IrcxV2.Caps |> Expect.equal "IRCX CAPS"
            , test "room includes channel" <|
                \_ -> IrcxV2.ircxDirectoryCommand (IrcxV2.Room "#root") |> Expect.equal "IRCX ROOM #root"
            , test "catalog has 11 entries" <|
                \_ -> IrcxV2.ircxV2Catalog |> List.length |> Expect.equal 11
            ]
        , describe "modex / prop / event"
            [ test "prop builtins are six read-only keys" <|
                \_ -> IrcxV2.propBuiltinKeys |> List.length |> Expect.equal 6
            , test "modex catalog" <|
                \_ -> IrcxV2.modexCommand "" "CATALOG" |> Expect.equal "MODEX CATALOG"
            , test "event catalog" <|
                \_ -> IrcxV2.eventCatalogCommand |> Expect.equal "EVENT CATALOG"
            ]
        , describe "privacy / policy / mesh"
            [ test "privacy CURRENT" <|
                \_ -> IrcxV2.privacyPreviewCommand IrcxV2.Current |> Expect.equal "PRIVACY CURRENT"
            , test "policy simulate uppercases verb" <|
                \_ -> IrcxV2.policySimulateCommand "#root" "alice" "speak" "hi" |> Expect.equal "POLICY SIMULATE #root alice SPEAK hi"
            , test "mesh rehearse uppercases" <|
                \_ -> IrcxV2.meshRehearseCommand "topology" |> Expect.equal "MESH REHEARSE TOPOLOGY"
            ]
        , describe "swarm advisor catalog"
            [ test "adver subcommands covers every 0.12 family" <|
                \_ -> IrcxV2.adverStSubcommands |> List.length |> Expect.atLeast 12
            ]
        ]
