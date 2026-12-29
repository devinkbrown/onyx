module Wire exposing
    ( EncodeError(..)
    , IrcMessage
    , SaslMechanism(..)
    , SessionCredential
    , StandardReply
    , StandardReplyKind(..)
    , checkedUtf8ByteLength
    , escapeTagValue
    , encodeIrcLine
    , encodeIrcLineWithTrailing
    , encodeTaggedLine
    , formatIrcLine
    , formatTaggedLine
    , isValidSessionCredential
    , maxServerTimeBytes
    , maxServerTimeMs
    , maxClientSaslMechanisms
    , maxIrcCommandLength
    , maxIrcMessageParams
    , maxIrcPrefixLength
    , maxIrcv3MessageTags
    , maxIrcv3TagKeyLength
    , maxIrcv3TagValueLength
    , maxSessionCredentialLength
    , maxStandardReplyParams
    , maxStandardReplyTokenLength
    , maxWireFrameLines
    , normalizeCase
    , parseChanLimit
    , parseIrcMessage
    , parseNamesPrefix
    , parsePrefix
    , parseSaslMechanisms
    , parseServerTime
    , parseSessionMeshTokenNotice
    , parseSessionTokenNotice
    , parseStandardReply
    , saslMechanismName
    , selectSaslMechanism
    , splitWireFrame
    , unescapeTagValue
    , validateClientLine
    , validateClientOutboundLine
    , validateSemanticMessage
    )

{-| IRC wire framing, parsing, and formatting. Inbound bounds match the
transport's text-frame ceiling and keep larger server records separate from
the daemon's client-line limits. Checked outbound builders use the live
daemon's client parser contract; legacy formatters remain for unmigrated
callers.
-}

import Char
import Dict exposing (Dict)
import Regex exposing (Regex)
import Set exposing (Set)


maxIrcv3MessageTags : Int
maxIrcv3MessageTags =
    256


maxIrcv3TagKeyLength : Int
maxIrcv3TagKeyLength =
    256


maxIrcv3TagValueLength : Int
maxIrcv3TagValueLength =
    64 * 1024


maxIrcv3TagBlockLength : Int
maxIrcv3TagBlockLength =
    128 * 1024


maxWireFrameLines : Int
maxWireFrameLines =
    512


maxInboundLineBytes : Int
maxInboundLineBytes =
    512 * 1024


maxIrcPrefixLength : Int
maxIrcPrefixLength =
    512


maxIrcCommandLength : Int
maxIrcCommandLength =
    64


maxIrcMessageParams : Int
maxIrcMessageParams =
    512


maxStandardReplyParams : Int
maxStandardReplyParams =
    32


maxStandardReplyTokenLength : Int
maxStandardReplyTokenLength =
    4 * 1024


maxSessionCredentialLength : Int
maxSessionCredentialLength =
    4 * 1024


type alias IrcMessage =
    { tags : Dict String String
    , prefix : Maybe String
    , nick : Maybe String
    , host : Maybe String
    , command : String
    , params : List String
    , raw : String
    }


type StandardReplyKind
    = Event
    | Fail
    | Warn
    | Note


type alias StandardReply =
    { kind : StandardReplyKind
    , command : String
    , code : String
    , context : List String
    , description : String
    }


type alias SessionCredential =
    { token : String
    , expiresAt : Maybe Int
    }


{-| Split result of `parsePrefixPart`: raw prefix, derived nick/host,
and the unconsumed remainder of the line.
-}
type alias PrefixPart =
    { prefix : Maybe String
    , nick : Maybe String
    , host : Maybe String
    , afterPrefix : String
    }


type SaslMechanism
    = ScramSha512
    | ScramSha256
    | Plain
    | External
    | SessionToken


type EncodeError
    = InvalidCommand
    | InvalidParameter
    | InvalidTags
    | TooManyParameters
    | LineTooLong
    | InvalidFraming



-- helpers


charAt : Int -> String -> Maybe Char
charAt pos line =
    String.slice pos (pos + 1) line
        |> String.uncons
        |> Maybe.map Tuple.first


{-| Control bytes illegal on the wire: C0, space-and-below, DEL. -}
isWireBad : Char -> Bool
isWireBad c =
    let
        code =
            Char.toCode c
    in
    code <= 0x20 || code == 0x7F


regex : String -> Regex
regex pattern =
    Regex.fromString pattern
        |> Maybe.withDefault Regex.never


{-| Case-insensitive variant (the oracle's `/i` flag — JS has no
inline `(?i)`, so this needs its own constructor). -}
ciRegex : String -> Regex
ciRegex pattern =
    Regex.fromStringWith { caseInsensitive = True, multiline = False } pattern
        |> Maybe.withDefault Regex.never


commandChars : Regex
commandChars =
    regex "^[A-Za-z0-9]+$"


stripLineEnd : String -> String
stripLineEnd raw =
    if String.endsWith "\n" raw then
        let
            noNl =
                String.dropRight 1 raw
        in
        if String.endsWith "\r" noNl then
            String.dropRight 1 noNl

        else
            noNl

    else
        raw


nul : Char
nul =
    Char.fromCode 0


{-| Split a received WebSocket text frame into complete IRC lines.

Pure: no state, no remainder across calls. Splits on LF, strips one
trailing CR, drops empty segments, caps at `maxWireFrameLines`.
-}
splitWireFrame : String -> List String
splitWireFrame frame =
    let
        lines =
            frame
                |> String.split "\n"
                |> List.map
                    (\seg ->
                        if String.endsWith "\r" seg then
                            String.dropRight 1 seg

                        else
                            seg
                    )
                |> List.filter (not << String.isEmpty)
    in
    if List.length lines > maxWireFrameLines then
        []

    else
        lines


unescapeTagValue : String -> String
unescapeTagValue val =
    Regex.replace
        (regex "\\\\([\\s\\S]?)")
        (\m ->
            case m.submatches of
                (Just c) :: _ ->
                    case c of
                        ":" ->
                            ";"

                        "s" ->
                            " "

                        "\\" ->
                            "\\"

                        "r" ->
                            "\r"

                        "n" ->
                            "\n"

                        "" ->
                            ""

                        other ->
                            other

                _ ->
                    ""
        )
        val


escapeTagValue : String -> String
escapeTagValue val =
    val
        |> String.replace "\\" "\\\\"
        |> String.replace ";" "\\:"
        |> String.replace " " "\\s"
        |> String.replace "\r" "\\r"
        |> String.replace "\n" "\\n"


stripWireControl : String -> String
stripWireControl field =
    String.filter (\c -> c /= '\r' && c /= '\n' && c /= nul) field


{-| Parse a single IRC line. Grammar:
`['@' tags SP] [':' prefix SP] command [SP params] [SP ':' trailing]`
-}
parseIrcMessage : String -> IrcMessage
parseIrcMessage raw =
    let
        line =
            raw |> stripLineEnd

        emptyMessage =
            { tags = Dict.empty
            , prefix = Nothing
            , nick = Nothing
            , host = Nothing
            , command = ""
            , params = []
            , raw = line
            }
    in
    -- One pass: each bound is checked on the part it governs as the line is
    -- split, instead of a separate validation walk that re-splits the line.
    if not (withinUtf8ByteLimit raw maxInboundLineBytes) then
        emptyMessage

    else if String.any (\c -> c == nul || c == '\r' || c == '\n') line then
        emptyMessage

    else if not (validTagBounds line) then
        emptyMessage

    else
        let
            ( tags, afterTags ) =
                parseTags line
        in
        if not (withinUtf8ByteLimit (rawPrefixOf afterTags) maxIrcPrefixLength) then
            emptyMessage

        else if String.any (\c -> c == ',' || isWireBad c) (rawPrefixOf afterTags) then
            emptyMessage

        else
            let
                { prefix, nick, host, afterPrefix } =
                    parsePrefixPart afterTags

                ( command, afterCommand ) =
                    parseCommand afterPrefix
            in
            case parseParams afterCommand of
                Nothing ->
                    emptyMessage

                Just params ->
                    { tags = tags
                    , prefix = prefix
                    , nick = nick
                    , host = host
                    , command = command
                    , params = params
                    , raw = line
                    }


{-| The raw `:prefix` token (without the colon) of a tag-stripped line, or
"" when the line has no prefix.
-}
rawPrefixOf : String -> String
rawPrefixOf withoutTags =
    case String.uncons withoutTags of
        Just ( ':', rest ) ->
            case indexOf " " rest of
                Just space ->
                    String.left space rest

                Nothing ->
                    rest

        _ ->
            ""


withinUtf8ByteLimit : String -> Int -> Bool
withinUtf8ByteLimit value limit =
    String.length value
        <= limit
        && (let
                count =
                    utf8ByteLengthOrNegative value
            in
            count >= 0 && count <= limit
           )


checkedUtf8ByteLength : String -> Maybe Int
checkedUtf8ByteLength value =
    let
        count =
            utf8ByteLengthOrNegative value
    in
    if count < 0 then
        Nothing

    else
        Just count


{-| UTF-8 byte length as a strict fold over an Int; -1 when the string holds
a lone surrogate (not encodable). No per-character allocation.
-}
utf8ByteLengthOrNegative : String -> Int
utf8ByteLengthOrNegative value =
    String.foldl
        (\char acc ->
            if acc < 0 then
                acc

            else
                let
                    bytes =
                        utf8CodePointByteLength char
                in
                if bytes < 0 then
                    -1

                else
                    acc + bytes
        )
        0
        value


utf8CodePointByteLength : Char -> Int
utf8CodePointByteLength char =
    let
        code =
            Char.toCode char
    in
    if code < 0 then
        -1

    else if code < 0x80 then
        1

    else if code < 0x0800 then
        2

    else if code < 0x2400 then
        -- Below the smallest value a mis-paired surrogate can decode to
        -- (0x10000 - 0xDC00), so this is always a single BMP unit.
        3

    else
        -- Elm's String.foldl glues a high surrogate to whatever unit
        -- follows it, so check the unit count (lone surrogates) and that
        -- the second unit is a real low surrogate (mis-paired ones).
        -- TextEncoder would emit U+FFFD for either.
        let
            units =
                String.length (String.fromChar char)

            secondIsLow =
                case String.uncons (String.dropLeft 1 (String.fromChar char)) of
                    Just ( lo, "" ) ->
                        Char.toCode lo >= 0xDC00 && Char.toCode lo <= 0xDFFF

                    _ ->
                        False
        in
        if units == 1 then
            if code >= 0xD800 && code <= 0xDFFF then
                -1

            else if code < 0x00010000 then
                3

            else
                -1

        else if units == 2 && secondIsLow && code >= 0x00010000 && code <= 0x0010FFFF then
            4

        else
            -1


validTagBounds : String -> Bool
validTagBounds line =
    case String.uncons line of
        Just ( '@', _ ) ->
            let
                rest = String.dropLeft 1 line

                tagBlock =
                    case indexOf " " rest of
                        Just space -> String.left space rest
                        Nothing -> rest

                tags = String.split ";" tagBlock

                tagWithinBounds tag =
                    let
                        ( key, value ) =
                            case splitOnce "=" tag of
                                Just pair -> pair
                                Nothing -> ( tag, "" )
                    in
                    withinUtf8ByteLimit key maxIrcv3TagKeyLength
                        && withinUtf8ByteLimit value maxIrcv3TagValueLength
            in
            withinUtf8ByteLimit tagBlock maxIrcv3TagBlockLength
                && List.length tags <= maxIrcv3MessageTags
                && List.all tagWithinBounds tags

        _ ->
            True


parseTags : String -> ( Dict String String, String )
parseTags line =
    case String.uncons line of
        Just ( '@', _ ) ->
            let
                rest =
                    String.dropLeft 1 line

                spaceIdx =
                    indexOf " " rest

                tagStr =
                    case spaceIdx of
                        Just i ->
                            String.slice 0 i rest

                        Nothing ->
                            rest

                after =
                    case spaceIdx of
                        Just i ->
                            String.dropLeft (i + 1) rest

                        Nothing ->
                            ""
            in
            if not (withinUtf8ByteLimit tagStr maxIrcv3TagBlockLength) then
                ( Dict.empty, after )

            else
                ( tagStr
                    |> String.split ";"
                    |> List.take maxIrcv3MessageTags
                    |> List.filter (not << String.isEmpty)
                    |> List.foldl
                        (\tag acc ->
                            let
                                ( key, value ) =
                                    case splitOnce "=" tag of
                                        Just ( k, v ) ->
                                            ( k, v )

                                        Nothing ->
                                            ( tag, "" )
                            in
                            if not (withinUtf8ByteLimit key maxIrcv3TagKeyLength) then
                                acc

                            else if not (withinUtf8ByteLimit value maxIrcv3TagValueLength) then
                                acc

                            else if String.any isWireBad key then
                                acc

                            else
                                Dict.insert key (unescapeTagValue value) acc
                        )
                        Dict.empty
                , after
                )

        _ ->
            ( Dict.empty, line )


parsePrefixPart : String -> PrefixPart
parsePrefixPart line =
    case String.uncons line of
        Just ( ':', _ ) ->
            let
                rest =
                    String.dropLeft 1 line

                spaceIdx =
                    indexOf " " rest

                rawPrefix =
                    case spaceIdx of
                        Just i ->
                            String.slice 0 i rest

                        Nothing ->
                            rest

                after =
                    case spaceIdx of
                        Just i ->
                            String.dropLeft (i + 1) rest

                        Nothing ->
                            ""
            in
            if not (withinUtf8ByteLimit rawPrefix maxIrcPrefixLength) then
                { prefix = Nothing, nick = Nothing, host = Nothing, afterPrefix = after }

            else if String.any (\c -> c == ',' || isWireBad c) rawPrefix then
                { prefix = Nothing, nick = Nothing, host = Nothing, afterPrefix = after }

            else
                { prefix = Just rawPrefix
                , nick = nickOfPrefix rawPrefix
                , host = hostOfPrefix rawPrefix
                , afterPrefix = after
                }

        _ ->
            { prefix = Nothing, nick = Nothing, host = Nothing, afterPrefix = line }


nickOfPrefix : String -> Maybe String
nickOfPrefix prefix =
    case indexOf "!" prefix of
        Just bang ->
            Just (String.slice 0 bang prefix)

        Nothing ->
            case indexOf "@" prefix of
                Just at ->
                    Just (String.slice 0 at prefix)

                Nothing ->
                    if String.contains "." prefix then
                        Nothing

                    else
                        Just prefix


hostOfPrefix : String -> Maybe String
hostOfPrefix prefix =
    case indexOf "!" prefix of
        Just bang ->
            case indexOfFrom "@" (bang + 1) prefix of
                Just at ->
                    Just (String.dropLeft (at + 1) prefix)

                Nothing ->
                    Nothing

        Nothing ->
            case indexOf "@" prefix of
                Just at ->
                    Just (String.dropLeft (at + 1) prefix)

                Nothing ->
                    if String.contains "." prefix then
                        Just prefix

                    else
                        Nothing


parseCommand : String -> ( String, String )
parseCommand line =
    let
        ( rawCommand, after ) =
            case indexOf " " line of
                Just i ->
                    ( String.slice 0 i line, String.dropLeft (i + 1) line )

                Nothing ->
                    ( line, "" )
    in
    if
        String.length rawCommand
            <= maxIrcCommandLength
            && Regex.contains commandChars rawCommand
            && not (String.isEmpty rawCommand)
    then
        ( String.toUpper rawCommand, after )

    else
        ( "", after )


{-| Split the parameter section once (native split) and walk the pieces.
Only ASCII SPACE separates parameters: empty pieces are runs of spaces, and
any other leading whitespace (NBSP, U+3000, TAB) stays part of the param,
exactly as the server reads it. `Nothing` when the line carries more than
`maxIrcMessageParams` params, so the whole line refuses.
-}
parseParams : String -> Maybe (List String)
parseParams line =
    collectParams (String.split " " line) 0 []


collectParams : List String -> Int -> List String -> Maybe (List String)
collectParams pieces count acc =
    case pieces of
        [] ->
            Just (List.reverse acc)

        "" :: rest ->
            collectParams rest count acc

        piece :: rest ->
            if count >= maxIrcMessageParams then
                Nothing

            else if String.startsWith ":" piece then
                Just (List.reverse (String.join " " (String.dropLeft 1 piece :: rest) :: acc))

            else
                collectParams rest (count + 1) (piece :: acc)


{-| First index (UTF-16 units, like `String.slice`) of `needle`, using the
native split rather than a per-position slice loop.
-}
indexOf : String -> String -> Maybe Int
indexOf needle haystack =
    if String.isEmpty needle then
        Just 0

    else
        case String.split needle haystack of
            first :: _ :: _ ->
                Just (String.length first)

            _ ->
                Nothing


indexOfFrom : String -> Int -> String -> Maybe Int
indexOfFrom needle from haystack =
    indexOf needle (String.dropLeft from haystack)
        |> Maybe.map (\i -> i + from)


splitOnce : String -> String -> Maybe ( String, String )
splitOnce needle haystack =
    case indexOf needle haystack of
        Just i ->
            Just
                ( String.slice 0 i haystack
                , String.dropLeft (i + String.length needle) haystack
                )

        Nothing ->
            Nothing


{-| Format a raw IRC line. Appends CR LF. Every field is stripped of
CR/LF/NUL first so one call always emits EXACTLY ONE wire line.
-}
formatIrcLine : String -> List String -> String
formatIrcLine command params =
    let
        cmd =
            stripWireControl command

        clean =
            List.map stripWireControl params

        middle =
            case List.reverse clean of
                [] ->
                    []

                last :: rest ->
                    let
                        trailing =
                            if last == "" || String.contains " " last || String.startsWith ":" last then
                                ":" ++ last

                            else
                                last
                    in
                    List.reverse rest ++ [ trailing ]
    in
    String.join " " (cmd :: middle) ++ "\r\n"


{-| Format a client-tagged IRC line. Tag values are IRCv3-escaped;
an empty tag dict yields `formatIrcLine`.
-}
formatTaggedLine : Dict String String -> String -> List String -> String
formatTaggedLine tags command params =
    let
        line =
            formatIrcLine command params

        tagStr =
            tags
                |> Dict.toList
                |> List.map
                    (\( key, value ) ->
                        if String.isEmpty value then
                            stripWireControl key

                        else
                            stripWireControl key ++ "=" ++ escapeTagValue value
                    )
                |> String.join ";"
    in
    if String.isEmpty tagStr then
        line

    else
        "@" ++ tagStr ++ " " ++ line


{-| Checked counterpart for new or migrated send paths. Unlike the legacy
formatter this rejects unsafe field contents before flattening them into a
wire string.
-}
encodeIrcLine : String -> List String -> Result EncodeError String
encodeIrcLine command params =
    if not (validClientCommand command) then
        Err InvalidCommand

    else if List.length params > 15 then
        Err TooManyParameters

    else if not (validClientParams params) then
        Err InvalidParameter

    else
        validateClientLine (formatIrcLine command params)


{-| Checked builder for protocol commands whose final parameter is defined by
the server as trailing text even when it contains no spaces (for example EDIT).
-}
encodeIrcLineWithTrailing : String -> List String -> String -> Result EncodeError String
encodeIrcLineWithTrailing command middle trailing =
    if not (validClientCommand command) then
        Err InvalidCommand

    else if List.length middle + 1 > 15 then
        Err TooManyParameters

    else if not (List.all validMiddleParam middle) || not (validTrailingParam trailing) then
        Err InvalidParameter

    else
        (String.join " " (command :: middle) ++ " :" ++ trailing ++ "\r\n")
            |> validateClientLine


encodeTaggedLine : Dict String String -> String -> List String -> Result EncodeError String
encodeTaggedLine tags command params =
    if not (validClientTags tags) then
        Err InvalidTags

    else
        encodeIrcLine command params
            |> Result.map
                (\line ->
                    let
                        rendered =
                            tags
                                |> Dict.toList
                                |> List.map
                                    (\( key, value ) ->
                                        if String.isEmpty value then
                                            key

                                        else
                                            key ++ "=" ++ escapeTagValue value
                                    )
                                |> String.join ";"
                    in
                    if String.isEmpty rendered then
                        line

                    else
                        "@" ++ rendered ++ " " ++ line
                )
            |> Result.andThen validateClientLine


{-| Validate message text submitted to the semantic delivery journal. This
allows LF for encrypted or server-planned multiline messages, but rejects
framing controls, malformed UTF-16, and text beyond the journal's existing
64 KiB bound. The journal remains responsible for planning the eventual wire
representation and its negotiated limits.
-}
validateSemanticMessage : String -> Result EncodeError ()
validateSemanticMessage text =
    case checkedUtf8ByteLength text of
        Nothing ->
            Err InvalidParameter

        Just byteLength ->
            if byteLength > 65536 then
                Err LineTooLong

            else if String.contains (String.fromChar nul) text || String.contains "\r" text then
                Err InvalidFraming

            else
                Ok ()


validClientCommand : String -> Bool
validClientCommand command =
    not (String.isEmpty command)
        && String.length command <= maxIrcCommandLength
        && Regex.contains commandChars command


validClientParams : List String -> Bool
validClientParams params =
    case List.reverse params of
        [] ->
            True

        trailing :: middleReversed ->
            validTrailingParam trailing
                && List.all validMiddleParam middleReversed


validMiddleParam : String -> Bool
validMiddleParam value =
    not (String.isEmpty value)
        && not (hasLineBreakOrNul value)
        && not (String.contains " " value)
        && not (String.startsWith ":" value)
        && not (String.any (\c -> Char.toCode c <= 0x20 || Char.toCode c == 0x7F) value)


validTrailingParam : String -> Bool
validTrailingParam value =
    not (hasLineBreakOrNul value)


hasLineBreakOrNul : String -> Bool
hasLineBreakOrNul value =
    String.any (\c -> c == '\r' || c == '\n' || c == nul) value


validClientTags : Dict String String -> Bool
validClientTags tags =
    let
        validKey key =
            let
                body =
                    if String.startsWith "+" key then
                        String.dropLeft 1 key

                    else
                        key
            in
            not (String.isEmpty body)
                && withinUtf8ByteLimit key 96
                && String.all isClientTagKeyChar body

        validPair ( key, value ) =
            validKey key && not (String.contains (String.fromChar nul) value)

        rendered =
            tags
                |> Dict.toList
                |> List.map
                    (\( key, value ) ->
                        if String.isEmpty value then key else key ++ "=" ++ escapeTagValue value
                    )
                |> String.join ";"
    in
    Dict.size tags <= 32
        && List.all validPair (Dict.toList tags)
        && withinUtf8ByteLimit rendered 4094


isClientTagKeyChar : Char -> Bool
isClientTagKeyChar char =
    (char >= 'a' && char <= 'z')
        || (char >= 'A' && char <= 'Z')
        || (char >= '0' && char <= '9')
        || List.member char [ '-', '.', '/' ]


{-| Final defense for already encoded client lines, including lines assembled
with tags or multiline helpers. Requires exactly one CRLF terminator and the
live daemon's client-side byte, tag and parameter limits.
-}
validateClientLine : String -> Result EncodeError String
validateClientLine line =
    if not (String.endsWith "\r\n" line) then
        Err InvalidFraming

    else
        let
            body =
                String.dropRight 2 line

            ( rawTags, afterTags ) =
                case String.uncons body of
                    Just ( '@', _ ) ->
                        case indexOf " " body of
                            Just space ->
                                ( Just (String.slice 1 space body), String.dropLeft (space + 1) body )

                            Nothing ->
                                ( Just (String.dropLeft 1 body), "" )

                    _ ->
                        ( Nothing, body )

            parsed =
                parseIrcMessage body

            tagsValid =
                case rawTags of
                    Nothing ->
                        True

                    Just raw ->
                        validEncodedTagBlock raw

            lineShapeValid =
                validClientCommand parsed.command
                    && List.length parsed.params <= 15
                    && validClientParams parsed.params
                    && not (hasLineBreakOrNul body)
                    && parsed.raw == body
                    && (rawTags == Nothing || afterTags /= "")
        in
        if String.length body > 8191 || not (withinUtf8ByteLimit body 8191) then
            Err LineTooLong

        else if not tagsValid then
            Err InvalidTags

        else if not lineShapeValid then
            Err InvalidParameter

        else
            Ok line


{-| Boundary validator for already assembled outbound API lines. Older
internal producers may omit the final CRLF; accept that form only when the
input has no CR or LF anywhere, validate a framed copy, and return the
original string unchanged. Checked encoders continue to require framing.
-}
validateClientOutboundLine : String -> Result EncodeError String
validateClientOutboundLine line =
    if String.endsWith "\r\n" line then
        validateClientLine line

    else if String.contains "\r" line || String.contains "\n" line then
        Err InvalidFraming

    else
        validateClientLine (line ++ "\r\n") |> Result.map (always line)


validEncodedTagBlock : String -> Bool
validEncodedTagBlock raw =
    let
        validTag tag =
            let
                ( key, value ) =
                    case splitOnce "=" tag of
                        Just pair -> pair
                        Nothing -> ( tag, "" )

                keyBody =
                    if String.startsWith "+" key then String.dropLeft 1 key else key
            in
            not (String.isEmpty keyBody)
                && withinUtf8ByteLimit key 96
                && String.all isClientTagKeyChar keyBody
                && not (hasLineBreakOrNul value)
                && not (String.contains " " value)

        tags = String.split ";" raw
    in
    withinUtf8ByteLimit raw 4094
        && List.length tags <= 32
        && List.all (not << String.isEmpty) tags
        && List.all validTag tags


{-| Parse NAMES list prefix characters into mode letters + bare nick. -}
parseNamesPrefix : String -> Dict Char Char -> { nick : String, modes : Set Char }
parseNamesPrefix prefixStr prefixMap =
    let
        go chars modes =
            case chars of
                c :: rest ->
                    case Dict.get c prefixMap of
                        Just mode ->
                            go rest (Set.insert mode modes)

                        Nothing ->
                            ( String.fromList (c :: rest), modes )

                [] ->
                    ( "", modes )

        ( full, foundModes ) =
            go (String.toList prefixStr) Set.empty

        nick =
            case String.split "!" full of
                n :: _ ->
                    n

                [] ->
                    ""
    in
    { nick = nick, modes = foundModes }


{-| Parse 005 ISUPPORT PREFIX `(qaohv)~&@%+`. Mismatched maps are
rejected whole so callers keep their last known-good map. `modeOrder`
preserves the server's declaration rank (highest first) — a `Dict`
cannot, and role resolution must follow wire order, not key order.
-}
parsePrefix : String -> { modeToPrefix : Dict Char Char, prefixToMode : Dict Char Char, modeOrder : List Char }
parsePrefix value =
    case Regex.find (regex "^\\(([^)]+)\\)(.+)$") value of
        m :: _ ->
            case m.submatches of
                [ Just modes, Just prefixes ] ->
                    let
                        modeList =
                            String.toList modes

                        prefixList =
                            String.toList prefixes

                        punct code =
                            (code >= 0x21 && code <= 0x2F)
                                || (code >= 0x3A && code <= 0x40)
                                || (code >= 0x5B && code <= 0x60)
                                || (code >= 0x7B && code <= 0x7E)
                    in
                    if List.length modeList /= List.length prefixList then
                        emptyPrefixMaps

                    else if List.length modeList > 32 then
                        emptyPrefixMaps

                    else if not (List.all (\c -> Char.isAlpha c) modeList) then
                        emptyPrefixMaps

                    else if not (List.all (\c -> punct (Char.toCode c)) prefixList) then
                        emptyPrefixMaps

                    else if Set.size (Set.fromList modeList) /= List.length modeList then
                        emptyPrefixMaps

                    else if Set.size (Set.fromList prefixList) /= List.length prefixList then
                        emptyPrefixMaps

                    else
                        List.map2 Tuple.pair modeList prefixList
                            |> List.foldl
                                (\( mo, pre ) acc ->
                                    { modeToPrefix = Dict.insert mo pre acc.modeToPrefix
                                    , prefixToMode = Dict.insert pre mo acc.prefixToMode
                                    , modeOrder = acc.modeOrder ++ [ mo ]
                                    }
                                )
                                emptyPrefixMaps

                _ ->
                    emptyPrefixMaps

        [] ->
            emptyPrefixMaps


emptyPrefixMaps : { modeToPrefix : Dict Char Char, prefixToMode : Dict Char Char, modeOrder : List Char }
emptyPrefixMaps =
    { modeToPrefix = Dict.empty, prefixToMode = Dict.empty, modeOrder = [] }


{-| CHANLIMIT type characters: printable ASCII except `,` and `:`. -}
isChanLimitChar : Char -> Bool
isChanLimitChar c =
    let
        code =
            Char.toCode c
    in
    (code >= 0x21 && code <= 0x2B)
        || (code >= 0x2D && code <= 0x39)
        || (code >= 0x3B && code <= 0x7E)


{-| Parse 005 CHANLIMIT. Rejects the whole value on ambiguity. -}
parseChanLimit : String -> Dict Char Int
parseChanLimit value =
    let
        maxValueLength =
            1024

        maxGroups =
            32

        maxTypesPerGroup =
            16

        maxLimit =
            1000000
    in
    if String.isEmpty value || String.length value > maxValueLength then
        Dict.empty

    else
        let
            parts =
                String.split "," value
        in
        if List.length parts > maxGroups then
            Dict.empty

        else
            parseChanGroups parts Dict.empty Set.empty


parseChanGroups : List String -> Dict Char Int -> Set Char -> Dict Char Int
parseChanGroups parts out seen =
    case parts of
        [] ->
            out

        part :: rest ->
            case splitOnce ":" part of
                Just ( types, rawLimit ) ->
                    if
                        String.isEmpty types
                            || String.contains ":" rawLimit
                            || String.length types > 16
                            || not (String.all isChanLimitChar types)
                            || not (Regex.contains (regex "^(?:0|[1-9][0-9]*)$") rawLimit)
                    then
                        Dict.empty

                    else
                        case String.toInt rawLimit of
                            Just limit ->
                                if limit > 1000000 then
                                    Dict.empty

                                else
                                    let
                                        chars =
                                            String.toList types
                                    in
                                    if List.any (\c -> Set.member c seen) chars then
                                        Dict.empty

                                    else
                                        parseChanGroups rest
                                            (List.foldl (\c acc -> Dict.insert c limit acc) out chars)
                                            (Set.union seen (Set.fromList chars))

                            Nothing ->
                                Dict.empty

                Nothing ->
                    Dict.empty


{-| RFC 1459 case-mapping fold. -}
normalizeCase : String -> String -> String
normalizeCase value casemapping =
    let
        mapping =
            case String.toLower casemapping of
                "ascii" ->
                    "ascii"

                "strict-rfc1459" ->
                    "strict-rfc1459"

                _ ->
                    "rfc1459"

        foldAscii char =
            let
                code =
                    Char.toCode char

                lowerAscii =
                    if code >= 65 && code <= 90 then
                        Char.fromCode (code + 32)

                    else
                        char
            in
            case ( mapping, lowerAscii ) of
                ( "ascii", _ ) ->
                    lowerAscii

                ( "strict-rfc1459", '[' ) ->
                    '{'

                ( "strict-rfc1459", ']' ) ->
                    '}'

                ( "strict-rfc1459", '\\' ) ->
                    '|'

                ( "rfc1459", '[' ) ->
                    '{'

                ( "rfc1459", ']' ) ->
                    '}'

                ( "rfc1459", '\\' ) ->
                    '|'

                ( "rfc1459", '^' ) ->
                    '~'

                _ ->
                    lowerAscii
    in
    String.fromList (List.map foldAscii (String.toList value))


{-| Prefer SCRAM-SHA-512, then SCRAM-SHA-256, then PLAIN, then EXTERNAL —
each only when the client actually holds the credential it needs.
-}
selectSaslMechanism : List String -> Bool -> Bool -> Maybe SaslMechanism
selectSaslMechanism offered hasPassword hasClientCert =
    let
        mechs =
            offered |> List.map String.toUpper |> Set.fromList
    in
    if Set.member "SCRAM-SHA-512" mechs && hasPassword then
        Just ScramSha512

    else if Set.member "SCRAM-SHA-256" mechs && hasPassword then
        Just ScramSha256

    else if Set.member "PLAIN" mechs && hasPassword then
        Just Plain

    else if Set.member "EXTERNAL" mechs && hasClientCert then
        Just External

    else
        Nothing


{-| Wire name of a SASL mechanism, for `AUTHENTICATE <mech>` selects. -}
saslMechanismName : SaslMechanism -> String
saslMechanismName mech =
    case mech of
        ScramSha512 ->
            "SCRAM-SHA-512"

        ScramSha256 ->
            "SCRAM-SHA-256"

        Plain ->
            "PLAIN"

        External ->
            "EXTERNAL"

        SessionToken ->
            "SESSION-TOKEN"


{-| Oracle `MAX_CLIENT_SASL_MECHANISMS`: at most 16 advertised mechanisms. -}
maxClientSaslMechanisms : Int
maxClientSaslMechanisms =
    16


maxClientSaslMechanismLength : Int
maxClientSaslMechanismLength =
    64


{-| Parse the `sasl` capability value (`PLAIN,SCRAM-SHA-256,…`) into
usable mechanism names, mirroring `parseSaslMechanisms`: comma-split,
bounded, `[A-Za-z0-9_-]` only, deduplicated. -}
parseSaslMechanisms : String -> List String
parseSaslMechanisms value =
    List.foldl
        (\raw acc ->
            if List.length acc >= maxClientSaslMechanisms then
                acc

            else if String.isEmpty raw || String.length raw > maxClientSaslMechanismLength then
                acc

            else if not (String.all (\c -> Char.isAlphaNum c || c == '_' || c == '-') raw) then
                acc

            else if List.member raw acc then
                acc

            else
                acc ++ [ raw ]
        )
        []
        (String.split "," value)


{-| Parse source-supported FAIL / WARN / NOTE standard replies. Fail-closed on bounds. -}
parseStandardReply : IrcMessage -> Maybe StandardReply
parseStandardReply msg =
    if msg.command /= "FAIL" && msg.command /= "WARN" && msg.command /= "NOTE" then
        Nothing

    else if List.isEmpty msg.params || List.length msg.params > maxStandardReplyParams then
        Nothing

    else
        let
            command =
                List.head msg.params |> Maybe.withDefault ""

            code =
                msg.params |> List.drop 1 |> List.head |> Maybe.withDefault ""

            codeLimit = maxStandardReplyTokenLength
        in
        if
            String.isEmpty command
                || not (withinUtf8ByteLimit command maxStandardReplyTokenLength)
                || not (withinUtf8ByteLimit code codeLimit)
        then
            Nothing

        else
            let
                description =
                    if List.length msg.params > 2 then
                        msg.params |> List.reverse |> List.head |> Maybe.withDefault ""

                    else
                        ""

                context =
                    msg.params
                        |> List.drop 2
                        |> List.reverse
                        |> List.drop 1
                        |> List.reverse
            in
            if not (withinUtf8ByteLimit description maxStandardReplyTokenLength) then
                Nothing

            else if List.any (\v -> not (withinUtf8ByteLimit v maxStandardReplyTokenLength)) context then
                Nothing

            else
                Just
                    { kind =
                        if msg.command == "FAIL" then
                            Fail

                        else if msg.command == "WARN" then
                            Warn

                        else
                            Note
                    , command = String.toUpper command
                    , code = String.toUpper code
                    , context = context
                    , description = description
                    }


{-| Fail-closed predicate for SESSION TOKEN / MTOKEN bearers. -}
isValidSessionCredential : Maybe String -> Bool
isValidSessionCredential token =
    case token of
        Just t ->
            not (String.isEmpty t)
                && withinUtf8ByteLimit t maxSessionCredentialLength
                && not (String.any isWireBad t)

        Nothing ->
            False


maxSessionExpiresDigits : Int
maxSessionExpiresDigits =
    16


parseSessionCredentialAttrs : String -> Maybe (Dict String Int)
parseSessionCredentialAttrs rest =
    let
        trimmed =
            String.trim rest
    in
    if String.isEmpty trimmed then
        Just Dict.empty

    else
        parseAttrAtoms (String.words trimmed) Dict.empty


parseAttrAtoms : List String -> Dict String Int -> Maybe (Dict String Int)
parseAttrAtoms atoms acc =
    case atoms of
        [] ->
            Just acc

        atom :: rest ->
            case splitOnce "=" atom of
                Just ( key, value ) ->
                    if String.isEmpty key || String.isEmpty value then
                        Nothing

                    else if String.toLower key == "expires" then
                        if Dict.member "expiresAt" acc then
                            Nothing

                        else if not (Regex.contains (regex "^(?:0|[1-9][0-9]*)$") value) then
                            Nothing

                        else if String.length value > maxSessionExpiresDigits then
                            Nothing

                        else
                            case String.toInt value of
                                Just n ->
                                    if n < 0 then
                                        Nothing

                                    else
                                        parseAttrAtoms rest (Dict.insert "expiresAt" n acc)

                                Nothing ->
                                    Nothing

                    else
                        parseAttrAtoms rest acc

                Nothing ->
                    Nothing


parseSessionCredential : IrcMessage -> String -> Maybe SessionCredential
parseSessionCredential msg kind =
    if msg.command /= "NOTICE" then
        Nothing

    else
        let
            body =
                msg.params |> List.reverse |> List.head |> Maybe.withDefault "" |> String.trim
        in
        if not (withinUtf8ByteLimit body (maxSessionCredentialLength + 512)) then
            Nothing

        else
            case Regex.find (ciRegex "^SESSION\\s+(TOKEN|MTOKEN)\\s+(\\S+)((?:\\s+\\S+)*)$") body of
                m :: _ ->
                    case m.submatches of
                        [ Just which, Just token, maybeAttrs ] ->
                            if String.toUpper which /= kind || not (isValidSessionCredential (Just token)) then
                                Nothing

                            else
                                case parseSessionCredentialAttrs (Maybe.withDefault "" maybeAttrs) of
                                    Just attrMap -> Just { token = token, expiresAt = Dict.get "expiresAt" attrMap }
                                    Nothing -> Nothing

                        _ -> Nothing

                [] -> Nothing


parseSessionTokenNotice : IrcMessage -> Maybe SessionCredential
parseSessionTokenNotice msg =
    parseSessionCredential msg "TOKEN"


parseSessionMeshTokenNotice : IrcMessage -> Maybe SessionCredential
parseSessionMeshTokenNotice msg =
    parseSessionCredential msg "MTOKEN"


{-| Byte bound for the IRCv3 `time` message tag — mirrors the oracle's
`rawServerTime.length <= 64` gate in `store.ts`. -}
maxServerTimeBytes : Int
maxServerTimeBytes =
    64


{-| Exact-double ceiling for epoch-millisecond stamps: parsed timestamps
past 2^53-1 are fail-closed, never wrapped (same discipline as the
vault/Media epoch-ms gates). -}
maxServerTimeMs : Int
maxServerTimeMs =
    9007199254740991


{-| Strict IRCv3 `time`-tag → epoch milliseconds. Accepts only the
canonical `YYYY-MM-DDTHH:MM:SS[.frac]Z|±HH:MM` family (`Z`, `±HH:MM`,
`±HHMM`, `±HH`); everything else — empty, overlong, bad ranges,
non-digits, leap seconds — is `Nothing` so the fold stamps receipt time
instead. Deliberately stricter than `new Date`: the oracle yields
`Invalid Date` (NaN) for bounded-but-unparseable tags, which would poison
ordering; Elm falls back to fold time. -}
parseServerTime : String -> Maybe Int
parseServerTime raw =
    if String.isEmpty raw || String.length raw > maxServerTimeBytes then
        Nothing

    else
        case String.split "T" raw of
            [ datePart, timePart ] ->
                Maybe.map2 combineServerTime (parseServerDate datePart) (parseServerClock timePart)
                    |> Maybe.andThen clampServerTimeMs

            _ ->
                Nothing


parseServerDate : String -> Maybe { year : Int, month : Int, day : Int }
parseServerDate part =
    case String.split "-" part of
        [ yearPart, monthPart, dayPart ] ->
            if String.length yearPart == 4 && String.length monthPart == 2 && String.length dayPart == 2 then
                Maybe.map3 (\year month day -> { year = year, month = month, day = day })
                    (parseDigits yearPart)
                    (parseDigits monthPart)
                    (parseDigits dayPart)
                    |> Maybe.andThen validServerDate

            else
                Nothing

        _ ->
            Nothing


validServerDate : { year : Int, month : Int, day : Int } -> Maybe { year : Int, month : Int, day : Int }
validServerDate date =
    if date.year >= 1970 && date.year <= 9999 && date.month >= 1 && date.month <= 12 && date.day >= 1 && date.day <= daysInServerMonth date.year date.month then
        Just date

    else
        Nothing


daysInServerMonth : Int -> Int -> Int
daysInServerMonth year month =
    if month == 2 then
        if modBy 400 year == 0 || (modBy 4 year == 0 && modBy 100 year /= 0) then
            29

        else
            28

    else if month == 4 || month == 6 || month == 9 || month == 11 then
        30

    else
        31


parseServerClock : String -> Maybe { seconds : Int, millis : Int, offsetMinutes : Int }
parseServerClock part =
    case splitServerOffset part of
        Just ( clockPart, offsetMinutes ) ->
            case String.split "." clockPart of
                [ hmsPart ] ->
                    Maybe.map2 (\seconds _ -> { seconds = seconds, millis = 0, offsetMinutes = offsetMinutes })
                        (parseHms hmsPart)
                        (Just ())

                [ hmsPart, fracPart ] ->
                    Maybe.map2 (\seconds millis -> { seconds = seconds, millis = millis, offsetMinutes = offsetMinutes })
                        (parseHms hmsPart)
                        (parseFracMillis fracPart)

                _ ->
                    Nothing

        Nothing ->
            Nothing


parseHms : String -> Maybe Int
parseHms part =
    case String.split ":" part of
        [ hourPart, minPart, secPart ] ->
            if String.length hourPart == 2 && String.length minPart == 2 && String.length secPart == 2 then
                Maybe.map3
                    (\hour minute second ->
                        if hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59 then
                            Just (hour * 3600 + minute * 60 + second)

                        else
                            Nothing
                    )
                    (parseDigits hourPart)
                    (parseDigits minPart)
                    (parseDigits secPart)
                    |> Maybe.andThen identity

            else
                Nothing

        _ ->
            Nothing


{-| Fractional seconds → whole milliseconds (first three digits,
right-padded; extra precision truncates — it cannot survive the ms
stamp anyway). -}
parseFracMillis : String -> Maybe Int
parseFracMillis part =
    if allDigits part then
        Just (millisOfDigits part)

    else
        Nothing


allDigits : String -> Bool
allDigits value =
    case String.toList value of
        [] ->
            False

        chars ->
            List.all Char.isDigit chars


millisOfDigits : String -> Int
millisOfDigits part =
    let
        padded =
            String.left 3 (part ++ "000")
    in
    Maybe.withDefault 0 (parseDigits padded)


splitServerOffset : String -> Maybe ( String, Int )
splitServerOffset part =
    if String.endsWith "Z" part || String.endsWith "z" part then
        Just ( String.dropRight 1 part, 0 )

    else
        let
            len =
                String.length part
        in
        if len > 3 then
            let
                tail3 =
                    String.right 3 part

                tail5 =
                    String.right 5 part

                tail6 =
                    String.right 6 part
            in
            case parseOffsetTail tail6 of
                Just offset ->
                    Just ( String.dropRight 6 part, offset )

                Nothing ->
                    case parseOffsetTail tail5 of
                        Just offset ->
                            Just ( String.dropRight 5 part, offset )

                        Nothing ->
                            case parseOffsetTailShort tail3 of
                                Just offset ->
                                    Just ( String.dropRight 3 part, offset )

                                Nothing ->
                                    Nothing

        else
            Nothing


parseOffsetTail : String -> Maybe Int
parseOffsetTail tail =
    case String.toList tail of
        sign :: a :: b :: ':' :: c :: d :: [] ->
            if (sign == '+' || sign == '-') && Char.isDigit a && Char.isDigit b && Char.isDigit c && Char.isDigit d then
                combineOffset sign [ a, b ] [ c, d ]

            else
                Nothing

        sign :: a :: b :: c :: d :: [] ->
            if (sign == '+' || sign == '-') && Char.isDigit a && Char.isDigit b && Char.isDigit c && Char.isDigit d then
                combineOffset sign [ a, b ] [ c, d ]

            else
                Nothing

        _ ->
            Nothing


parseOffsetTailShort : String -> Maybe Int
parseOffsetTailShort tail =
    case String.toList tail of
        sign :: a :: b :: [] ->
            if (sign == '+' || sign == '-') && Char.isDigit a && Char.isDigit b then
                combineOffset sign [ a, b ] [ '0', '0' ]

            else
                Nothing

        _ ->
            Nothing


combineOffset : Char -> List Char -> List Char -> Maybe Int
combineOffset sign hourChars minChars =
    case ( parseDigits (String.fromList hourChars), parseDigits (String.fromList minChars) ) of
        ( Just hour, Just minute ) ->
            if hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 then
                let
                    total =
                        hour * 60 + minute
                in
                if sign == '-' then
                    Just -total

                else
                    Just total

            else
                Nothing

        _ ->
            Nothing


parseDigits : String -> Maybe Int
parseDigits part =
    if allDigits part then
        List.foldl (\c acc -> acc * 10 + (Char.toCode c - Char.toCode '0')) 0 (String.toList part)
            |> Just

    else
        Nothing


combineServerTime : { year : Int, month : Int, day : Int } -> { seconds : Int, millis : Int, offsetMinutes : Int } -> Int
combineServerTime date clock =
    let
        y =
            if date.month <= 2 then
                date.year - 1

            else
                date.year

        era =
            y // 400

        yoe =
            y - era * 400

        mp =
            modBy 12 (date.month + 9)

        doy =
            (153 * mp + 2) // 5 + (date.day - 1)

        doe =
            yoe * 365 + yoe // 4 - yoe // 100 + doy

        days =
            era * 146097 + doe - 719468
    in
    (days * 86400 + clock.seconds) * 1000 + clock.millis - clock.offsetMinutes * 60000


clampServerTimeMs : Int -> Maybe Int
clampServerTimeMs ms =
    if ms >= 0 && ms <= maxServerTimeMs then
        Just ms

    else
        Nothing
