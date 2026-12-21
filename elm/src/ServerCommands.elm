module ServerCommands exposing
    ( ListModeEntry
    , LinkEntry
    , MapEntry
    , accountSetOption
    , clearChannelUsers
    , channelServiceCmd
    , gagUserCmd
    , knockChannel
    , linksCmd
    , mapCmd
    , nethealthCmd
    , netstatCmd
    , parseLinkRow
    , parseListModeRow
    , parseMapRow
    , recoverNickCmd
    , releaseNickCmd
    , renameChannel
    , routeCmd
    , saslInfoCmd
    , seenAccountCmd
    , tempMode
    , vhostRequestCmd
    )

{-| Fail-closed builders and numeric parsers for Onyx Server commands
not previously wired into the Elm shell:

  - Channel ops: `RENAME`, `KNOCK`, `CLEAR <#chan> USERS`, `TEMPMODE`,
    `CHANNEL <subcommand>` (`CS`).
  - Account & query ops: `ACCOUNTSET <flags|secure|enforce>`, `SASLINFO`,
    `RECOVER`, `RELEASE`, `SEEN`, `VHOST REQUEST`.
  - Oper & mesh introspection: `LINKS`, `MAP`, `NETSTAT`, `ROUTE`,
    `NETHEALTH`, `+z` GAG / `-z` UNGAG.
  - Numeric parsers: `+I` invex (`346`), `+e` exceptlist (`348`),
    `+Z` quiet (`728`), `LINKS` (`364`), `MAP` (`015`).

Every builder rejects empty tokens, control bytes (CR/LF/NUL/ESC), and
overlong inputs, returning `Nothing` rather than emitting an unsafe line.
-}

import Wire


isSafeToken : Int -> String -> Bool
isSafeToken maxLen value =
    let
        len =
            String.length value
    in
    len > 0
        && len <= maxLen
        && not (String.any (\c -> Char.toCode c <= 0x20 || Char.toCode c == 0x7F) value)


isSafeChannel : String -> Bool
isSafeChannel raw =
    isSafeToken 64 raw && (String.startsWith "#" raw || String.startsWith "&" raw)


isSafeText : Int -> String -> Bool
isSafeText maxLen value =
    String.length value <= maxLen
        && not (String.any (\c -> Char.toCode c < 0x20 || Char.toCode c == 0x7F) value)


renameChannel : String -> String -> Maybe String -> Maybe String
renameChannel oldName newName reason =
    if isSafeChannel oldName && isSafeChannel newName && oldName /= newName then
        case reason of
            Just text ->
                if isSafeText 307 text && not (String.isEmpty (String.trim text)) then
                    Just (Wire.formatIrcLine "RENAME" [ oldName, newName, text ])

                else
                    Nothing

            Nothing ->
                Just (Wire.formatIrcLine "RENAME" [ oldName, newName ])

    else
        Nothing


knockChannel : String -> Maybe String -> Maybe String
knockChannel channel reason =
    if isSafeChannel channel then
        case reason of
            Just text ->
                if isSafeText 256 text && not (String.isEmpty (String.trim text)) then
                    Just (Wire.formatIrcLine "KNOCK" [ channel, text ])

                else
                    Nothing

            Nothing ->
                Just (Wire.formatIrcLine "KNOCK" [ channel ])

    else
        Nothing


clearChannelUsers : String -> Maybe String -> Maybe String
clearChannelUsers channel reason =
    if isSafeChannel channel then
        case reason of
            Just text ->
                if isSafeText 307 text && not (String.isEmpty (String.trim text)) then
                    Just (Wire.formatIrcLine "CLEAR" [ channel, "USERS", text ])

                else
                    Nothing

            Nothing ->
                Just (Wire.formatIrcLine "CLEAR" [ channel, "USERS" ])

    else
        Nothing


tempMode : String -> String -> String -> List String -> Maybe String
tempMode action channel spec args =
    let
        act =
            String.toUpper (String.trim action)
    in
    if List.member act [ "ADD", "CANCEL", "SWEEP" ] && isSafeChannel channel then
        if act == "SWEEP" then
            Just (Wire.formatIrcLine "TEMPMODE" [ act, channel ])

        else if isSafeToken 32 spec && List.all (isSafeToken 128) args then
            Just (Wire.formatIrcLine "TEMPMODE" ([ act, channel, spec ] ++ args))

        else
            Nothing

    else
        Nothing


channelServiceCmd : String -> String -> List String -> Maybe String
channelServiceCmd sub channel rest =
    let
        verb =
            String.toUpper (String.trim sub)
    in
    if
        List.member verb [ "REGISTER", "DROP", "INFO", "ACCESS", "AKICK", "SET", "TRANSFER" ]
            && isSafeChannel channel
            && List.all (isSafeText 256) rest
    then
        Just (Wire.formatIrcLine "CHANNEL" ([ verb, channel ] ++ rest))

    else
        Nothing


accountSetOption : String -> String -> String -> String -> Maybe String
accountSetOption account password key value =
    let
        normalizedKey =
            String.toLower (String.trim key)
    in
    if
        List.member normalizedKey [ "email", "flags", "secure", "enforce" ]
            && isSafeToken 64 account
            && isSafeToken 128 password
            && isSafeToken 256 value
    then
        Just (Wire.formatIrcLine "ACCOUNTSET" [ account, password, normalizedKey, value ])

    else
        Nothing


saslInfoCmd : String
saslInfoCmd =
    Wire.formatIrcLine "SASLINFO" []


recoverNickCmd : String -> Maybe String
recoverNickCmd nick =
    if isSafeToken 64 nick then
        Just (Wire.formatIrcLine "RECOVER" [ nick ])

    else
        Nothing


releaseNickCmd : String -> Maybe String
releaseNickCmd nick =
    if isSafeToken 64 nick then
        Just (Wire.formatIrcLine "RELEASE" [ nick ])

    else
        Nothing


seenAccountCmd : String -> Maybe String
seenAccountCmd account =
    if isSafeToken 64 account then
        Just (Wire.formatIrcLine "SEEN" [ account ])

    else
        Nothing


vhostRequestCmd : String -> Maybe String
vhostRequestCmd host =
    if isSafeToken 128 host then
        Just (Wire.formatIrcLine "VHOST" [ "REQUEST", host ])

    else
        Nothing


linksCmd : String
linksCmd =
    Wire.formatIrcLine "LINKS" []


mapCmd : String
mapCmd =
    Wire.formatIrcLine "MAP" []


netstatCmd : String
netstatCmd =
    Wire.formatIrcLine "NETSTAT" []


routeCmd : Maybe String -> Maybe String
routeCmd target =
    case target of
        Just t ->
            if isSafeToken 128 t then
                Just (Wire.formatIrcLine "ROUTE" [ t ])

            else
                Nothing

        Nothing ->
            Just (Wire.formatIrcLine "ROUTE" [])


nethealthCmd : String
nethealthCmd =
    Wire.formatIrcLine "NETHEALTH" []


gagUserCmd : Bool -> String -> Maybe String
gagUserCmd enable nick =
    if isSafeToken 64 nick then
        Just (Wire.formatIrcLine "MODE" [ nick, if enable then "+z" else "-z" ])

    else
        Nothing


type alias ListModeEntry =
    { mode : Char
    , channel : String
    , mask : String
    , setBy : Maybe String
    , setAt : Maybe Int
    }


parseListModeRow : Char -> List String -> Maybe ListModeEntry
parseListModeRow mode params =
    case params of
        _ :: channel :: mask :: rest ->
            if isSafeChannel channel && isSafeToken 256 mask then
                let
                    setBy =
                        List.head rest

                    setAt =
                        List.head (List.drop 1 rest) |> Maybe.andThen String.toInt
                in
                Just { mode = mode, channel = channel, mask = mask, setBy = setBy, setAt = setAt }

            else
                Nothing

        _ ->
            Nothing


type alias LinkEntry =
    { server : String
    , hub : String
    , info : String
    }


parseLinkRow : List String -> Maybe LinkEntry
parseLinkRow params =
    case params of
        _ :: server :: hub :: trailing ->
            if isSafeToken 128 server && isSafeToken 128 hub then
                Just { server = server, hub = hub, info = String.left 256 (String.join " " trailing) }

            else
                Nothing

        _ ->
            Nothing


type alias MapEntry =
    { line : String }


parseMapRow : List String -> Maybe MapEntry
parseMapRow params =
    case params of
        _ :: rest ->
            let
                line =
                    String.left 256 (String.join " " rest)
            in
            if String.isEmpty (String.trim line) then
                Nothing

            else
                Just { line = line }

        _ ->
            Nothing
