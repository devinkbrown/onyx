module IrcxV2 exposing
    ( CommandLine
    , IrcxDirectorySubcommand(..)
    , ModexPresetName(..)
    , PresetName(..)
    , PrivacyPreviewKind(..)
    , DiagBundleKind(..)
    , adverStSubcommands
    , diagBundleKind
    , ircxDirectoryCommand
    , ircxSubcommandLabel
    , ircxV2Catalog
    , meshAutopilotCommand
    , meshRehearseCommand
    , modexCommand
    , policySimulateCommand
    , presetCommand
    , privacyCommand
    , privacyPreviewCommand
    , propBuiltinKeys
    , propCommand
    , sessionInspectCommand
    , helpSearchCommand
    , configCommand
    , diagCommand
    , eventCatalogCommand
    , eventPresetCommand
    , mediaAdvisorCommand
    , mediaSfuPlannerCommand
    , accessAdvisorCommand
    )

{-| IRCX v2 + server 0.12.0 governance/advisors — client builders.

Pure command builders for the new server surfaces, using the same
fail-closed truncation the existing `Ircx` builders use. Every builder
returns the exact IRC line the client may send verbatim; parsing of the
numeric replies is handled by the generic numeric folds in `App`.

All builders are pure and cross-platform: no ports, no `Debug`.
-}


type alias CommandLine =
    String


{-| IRCX directory/inspector/advisor subcommands (0.12.0). -}
type IrcxDirectorySubcommand
    = Caps
    | Limits
    | Stats
    | Directory
    | Room String
    | DataPolicy
    | Tags
    | Inspect String
    | Clones
    | Auditorium String
    | Blueprint String


{-| Human label for a directory subcommand — used verbatim in tests. -}
ircxSubcommandLabel : IrcxDirectorySubcommand -> String
ircxSubcommandLabel c =
    case c of
        Caps -> "CAPS"
        Limits -> "LIMITS"
        Stats -> "STATS"
        Directory -> "DIRECTORY"
        Room ch -> "ROOM " ++ ch
        DataPolicy -> "DATA-POLICY"
        Tags -> "TAGS"
        Inspect ch -> "INSPECT " ++ ch
        Clones -> "CLONES"
        Auditorium ch -> "AUDITORIUM " ++ ch
        Blueprint ch -> "BLUEPRINT " ++ ch


{-| Full catalog of v2 builders the client can send. -}
ircxV2Catalog : List String
ircxV2Catalog =
    [ "IRCX CAPS", "IRCX LIMITS", "IRCX STATS", "IRCX DIRECTORY", "IRCX ROOM", "IRCX DATA-POLICY", "IRCX TAGS", "IRCX INSPECT", "IRCX CLONES", "IRCX AUDITORIUM", "IRCX BLUEPRINT" ]


sanitizeToken : String -> String
sanitizeToken raw =
    raw
        |> String.filter (\c -> Char.toCode c >= 0x20 && Char.toCode c /= 0x7F)
        |> String.trim


sanitizeChannel : String -> String
sanitizeChannel raw =
    let
        clean =
            sanitizeToken raw
                |> String.filter (\c -> c /= ' ' && c /= ',')
    in
    if String.startsWith "#" clean || String.startsWith "&" clean then
        clean

    else
        ""


{-| Build `IRCX <SUB>`. Channel args are validated to `#`/`&` prefix. -}
ircxDirectoryCommand : IrcxDirectorySubcommand -> CommandLine
ircxDirectoryCommand sub =
    case sub of
        Caps -> "IRCX CAPS"
        Limits -> "IRCX LIMITS"
        Stats -> "IRCX STATS"
        Directory -> "IRCX DIRECTORY"
        Room ch ->
            String.trim ("IRCX ROOM " ++ sanitizeChannel ch)
        DataPolicy -> "IRCX DATA-POLICY"
        Tags -> "IRCX TAGS"
        Inspect ch ->
            String.trim ("IRCX INSPECT " ++ sanitizeChannel ch)
        Clones -> "IRCX CLONES"
        Auditorium ch ->
            String.trim ("IRCX AUDITORIUM " ++ sanitizeChannel ch)
        Blueprint ch ->
            String.trim ("IRCX BLUEPRINT " ++ sanitizeChannel ch)


{-| MODEX presets (0.12.0). -}
type ModexPresetName
    = OpenCommunity
    | AuditoriumStage
    | ModeratedDesk
    | PrivateVault
    | Lockdown


modexPresetName : ModexPresetName -> String
modexPresetName p =
    case p of
        OpenCommunity -> "open-community"
        AuditoriumStage -> "auditorium-stage"
        ModeratedDesk -> "moderated-desk"
        PrivateVault -> "private-vault"
        Lockdown -> "lockdown"


{-| `MODEX CATALOG` / `MODEX <#chan> EXPLAIN` / `MODEX [#chan] PRESET <LIST|PREVIEW|APPLY> [name]` -}
modexCommand : String -> String -> CommandLine
modexCommand target sub =
    -- target empty for CATALOG, "#chan" otherwise; sub is "CATALOG" / "EXPLAIN" / "PRESET LIST" etc.
    String.trim (if String.isEmpty target then "MODEX " ++ sub else "MODEX " ++ target ++ " " ++ sub)


{-| 6 read-only built-in channel properties (PROP). -}
propBuiltinKeys : List String
propBuiltinKeys =
    [ "ACCESSCOUNT", "ACCESSLEVEL", "SECURITY", "MODES", "CLONEFAMILY", "WHISPERPOLICY" ]


type PropTemplateName a
    = CustomTemplate a


propTemplateName : String -> String
propTemplateName s = s


{-| `PROP <#chan|*> SCHEMA [key]` / `AUDIT` / `TEMPLATE …` / `DIFF <#other>` -}
propCommand : String -> String -> CommandLine
propCommand target sub =
    String.trim ("PROP " ++ target ++ " " ++ sub)


{-| `EVENT CATALOG` / `EVENT PRESET …` / `EVENT SUMMARY` -}
eventCatalogCommand : CommandLine
eventCatalogCommand = "EVENT CATALOG"


eventPresetCommand : String -> CommandLine
eventPresetCommand sub = String.trim ("EVENT PRESET " ++ sub)


{-| `PRESET` — `public/private/announce/stage/members` -}
type PresetName
    = Public
    | Private
    | Announce
    | Stage
    | Members


presetName : PresetName -> String
presetName p =
    case p of
        Public -> "public"
        Private -> "private"
        Announce -> "announce"
        Stage -> "stage"
        Members -> "members"


presetCommand : String -> CommandLine
presetCommand sub = String.trim ("PRESET " ++ sub)


{-| PRIVACY preview kinds -}
type PrivacyPreviewKind
    = Current
    | OffDefault
    | Persona String
    | Login String
    | Host String


privacyPreviewKindLabel : PrivacyPreviewKind -> String
privacyPreviewKindLabel k =
    case k of
        Current -> "CURRENT"
        OffDefault -> "OFF"
        Persona p -> "PERSONA " ++ p
        Login l -> "LOGIN " ++ l
        Host h -> "HOST " ++ h


privacyPreviewCommand : PrivacyPreviewKind -> CommandLine
privacyPreviewCommand k =
    "PRIVACY " ++ privacyPreviewKindLabel k


privacyCommand : String -> CommandLine
privacyCommand sub = String.trim ("PRIVACY " ++ sub)


{-| `POLICY SIMULATE <channel> <nick|mask> <verb> [text]` (oper-only dry-run) -}
policySimulateCommand : String -> String -> String -> String -> CommandLine
policySimulateCommand channel target verb text =
    let
        base = "POLICY SIMULATE " ++ channel ++ " " ++ target ++ " " ++ String.toUpper verb
    in
    if String.isEmpty (String.trim text) then
        base
    else
        base ++ " " ++ text


{-| `ACCESS <#chan> <CHECK|…>` advisor subcommands -}
accessAdvisorCommand : String -> String -> CommandLine
accessAdvisorCommand channel verb = String.trim ("ACCESS " ++ channel ++ " " ++ String.toUpper verb)


{-| `CONFIG <PREVIEW|AUDIT>` -}
configCommand : String -> CommandLine
configCommand sub = String.trim ("CONFIG " ++ String.toUpper sub)


{-| `DIAG <BUNDLE|LATENCY|MEMORY|SECURITY|HELIX> [arg]` -}
type DiagBundleKind
    = Bundle String
    | Latency
    | Memory
    | Security
    | Helix


diagBundleKind : DiagBundleKind -> String
diagBundleKind k =
    case k of
        Bundle arg -> "BUNDLE " ++ arg
        Latency -> "LATENCY"
        Memory -> "MEMORY"
        Security -> "SECURITY"
        Helix -> "HELIX"


diagCommand : DiagBundleKind -> CommandLine
diagCommand k = "DIAG " ++ diagBundleKind k


{-| `SESSION <HEALTH|INSPECT> [target]` -}
sessionInspectCommand : String -> CommandLine
sessionInspectCommand sub = String.trim ("SESSION " ++ String.toUpper sub)


{-| `HELP SEARCH <query>` -}
helpSearchCommand : String -> CommandLine
helpSearchCommand q = String.trim ("HELP SEARCH " ++ q)


{-| Media advisors: SOUNDCHECK/HEALTH/LAYOUT/CONTENT and SFU CODECS/PRIORITY/RECOVERY/STAGE/METRICS.
Only the subcommand token is uppercased; channel and `key=value` args
keep their case. -}
mediaAdvisorCommand : String -> CommandLine
mediaAdvisorCommand sub =
    String.trim
        ("MEDIA "
            ++ (case String.words (String.trim sub) of
                    first :: rest ->
                        String.join " " (String.toUpper first :: rest)

                    [] ->
                        ""
               )
        )


mediaSfuPlannerCommand : String -> CommandLine
mediaSfuPlannerCommand =
    mediaAdvisorCommand


{-| `MESH REHEARSE <TOPOLOGY|LOSS|DRAIN|BUDGETS>` -}
meshRehearseCommand : String -> CommandLine
meshRehearseCommand topology = String.trim ("MESH REHEARSE " ++ String.toUpper topology)


meshAutopilotCommand : String -> CommandLine
meshAutopilotCommand sub = String.trim ("MESH " ++ String.toUpper sub)


{-| Named ordering of advisor command families — used by the spec sheet. -}
adverStSubcommands : List String
adverStSubcommands =
    [ "IRCX CAPS/LIMITS/STATS/DIRECTORY/ROOM/DATA-POLICY/TAGS/INSPECT/CLONES/AUDITORIUM/BLUEPRINT"
    , "MODEX CATALOG/EXPLAIN/PRESET"
    , "ACCESS CHECK/RULECHECK/AUDIT/TEMPLATE/EXPORT/EXPLAIN/PREVIEW + SACCESS AUDIT"
    , "PROP SCHEMA/AUDIT/TEMPLATE/DIFF"
    , "EVENT CATALOG/PRESET/SUMMARY"
    , "PRESET LIST/INSPECT/CREATE/APPLY"
    , "PRIVACY CURRENT/OFF/PERSONA/LOGIN/HOST + AUDIT"
    , "POLICY SIMULATE"
    , "CONFIG PREVIEW/AUDIT"
    , "DIAG BUNDLE/LATENCY/MEMORY/SECURITY/HELIX"
    , "SESSION HEALTH/INSPECT"
    , "HELP SEARCH"
    , "MEDIA SOUNDCHECK/HEALTH/LAYOUT/CONTENT + SFU"
    , "MESH REHEARSE + AUTOPILOT/MATRIX/REPAIR-PLAN"
    ]
