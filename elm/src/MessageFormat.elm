module MessageFormat exposing
    ( Block(..)
    , Inline(..)
    , parse
    , parseInline
    , stripControls
    )

{-| Bounded, text-node-only message formatter.

Parses plain IRC message text into a small AST for rendering strictly via
Elm text nodes and safe `<a href>` elements (never `innerHTML`):

  - strips mIRC color/control sequences (keeping `\n` and `\t`)
  - fenced code blocks (`` ```lang\n...\n``` ``)
  - quote lines (`> ...`)
  - inline `` `code` ``, `**bold**`, `*italic*`, `~~strike~~`
  - clickable `http://` / `https://` links (validated via `Upload.sanitizeAttachmentUrl`)
  - clickable `@nick` mentions and `#room` / `&room` references

Parsing is single-pass and capped (`maxInputChars`, `maxBlocks`,
`maxInlinesPerBlock`) so pathological wire text degrades cleanly to plain text.
-}

import Char
import Upload


type Block
    = Paragraph (List Inline)
    | Quote (List Inline)
    | CodeBlock { lang : Maybe String, code : String }


type Inline
    = Plain String
    | Bold String
    | Italic String
    | Strike String
    | Code String
    | Link { url : String, label : String }
    | Mention String
    | RoomRef String


maxInputChars : Int
maxInputChars =
    4096


maxBlocks : Int
maxBlocks =
    48


maxInlinesPerBlock : Int
maxInlinesPerBlock =
    96


{-| Remove C0/DEL control characters (keeping `\n` and `\t`) and mIRC
`\u{0003}NN(,NN)?` color sequences. -}
stripControls : String -> String
stripControls input =
    let
        go chars acc =
            case chars of
                [] ->
                    String.fromList (List.reverse acc)

                '\u{0003}' :: rest ->
                    go (dropMircColor rest) acc

                '\u{000F}' :: rest ->
                    go rest acc

                '\u{0002}' :: rest ->
                    go rest acc

                '\u{001D}' :: rest ->
                    go rest acc

                '\u{001F}' :: rest ->
                    go rest acc

                '\u{001E}' :: rest ->
                    go rest acc

                '\u{0011}' :: rest ->
                    go rest acc

                '\u{0016}' :: rest ->
                    go rest acc

                '\r' :: '\n' :: rest ->
                    go ('\n' :: rest) acc

                '\r' :: rest ->
                    go ('\n' :: rest) acc

                c :: rest ->
                    let
                        code =
                            Char.toCode c
                    in
                    if c == '\n' || c == '\t' || (code >= 0x20 && code /= 0x7F) then
                        go rest (c :: acc)

                    else
                        go rest acc
    in
    go (String.toList input) []


dropMircColor : List Char -> List Char
dropMircColor chars =
    let
        dropDigits n list =
            if n <= 0 then
                list

            else
                case list of
                    d :: rest ->
                        if Char.isDigit d then
                            dropDigits (n - 1) rest

                        else
                            list

                    [] ->
                        []

        afterFg =
            dropDigits 2 chars
    in
    if List.length afterFg == List.length chars then
        chars

    else
        case afterFg of
            ',' :: rest ->
                let
                    afterBg =
                        dropDigits 2 rest
                in
                if List.length afterBg == List.length rest then
                    afterFg

                else
                    afterBg

            _ ->
                afterFg


{-| Parse a message string into bounded block nodes. -}
parse : String -> List Block
parse raw =
    let
        cleaned =
            stripControls raw
    in
    if String.isEmpty cleaned then
        []

    else if String.length cleaned > maxInputChars then
        [ Paragraph [ Plain cleaned ] ]

    else
        parseLines (String.split "\n" cleaned) [] 0


parseLines : List String -> List Block -> Int -> List Block
parseLines lines acc count =
    case lines of
        [] ->
            List.reverse acc

        _ ->
            if count >= maxBlocks then
                List.reverse (Paragraph [ Plain (String.join "\n" lines) ] :: acc)

            else
                case lines of
                    [] ->
                        List.reverse acc

                    line :: rest ->
                        case parseFenceOpen line of
                            Just lang ->
                                case takeUntilFence rest [] of
                                    Just ( codeLines, remaining ) ->
                                        let
                                            block =
                                                CodeBlock
                                                    { lang =
                                                        if String.isEmpty lang then
                                                            Nothing

                                                        else
                                                            Just lang
                                                    , code = String.join "\n" codeLines
                                                    }
                                        in
                                        parseLines remaining (block :: acc) (count + 1)

                                    Nothing ->
                                        parseLines rest (Paragraph (parseInline line) :: acc) (count + 1)

                            Nothing ->
                                if String.startsWith "> " line || line == ">" then
                                    let
                                        quoted =
                                            if line == ">" then
                                                ""

                                            else
                                                String.dropLeft 2 line
                                    in
                                    parseLines rest (Quote (parseInline quoted) :: acc) (count + 1)

                                else
                                    parseLines rest (Paragraph (parseInline line) :: acc) (count + 1)


parseFenceOpen : String -> Maybe String
parseFenceOpen line =
    let
        trimmed =
            String.trimRight line
    in
    if String.startsWith "```" trimmed then
        let
            info =
                String.trim (String.dropLeft 3 trimmed)
        in
        if String.contains "`" info || String.length info > 24 then
            Nothing

        else
            Just info

    else
        Nothing


takeUntilFence : List String -> List String -> Maybe ( List String, List String )
takeUntilFence lines acc =
    case lines of
        [] ->
            Nothing

        line :: rest ->
            if String.trim line == "```" then
                Just ( List.reverse acc, rest )

            else
                takeUntilFence rest (line :: acc)


{-| Parse a single line into bounded inline tokens. -}
parseInline : String -> List Inline
parseInline raw =
    let
        cleaned =
            stripControls raw
    in
    if String.isEmpty cleaned then
        []

    else if String.length cleaned > maxInputChars then
        [ Plain cleaned ]

    else
        scanInline True (String.toList cleaned) [] [] 0
            |> List.reverse


pushPlain : List Char -> List Inline -> ( List Inline, Int )
pushPlain plainRev acc =
    case plainRev of
        [] ->
            ( acc, 0 )

        _ ->
            ( Plain (String.fromList (List.reverse plainRev)) :: acc, 1 )


scanInline : Bool -> List Char -> List Char -> List Inline -> Int -> List Inline
scanInline atBoundary chars plainRev acc count =
    case chars of
        [] ->
            let
                ( flushed, _ ) =
                    pushPlain plainRev acc
            in
            flushed

        _ ->
            if count >= maxInlinesPerBlock then
                let
                    restText =
                        String.fromList (List.reverse plainRev ++ chars)
                in
                Plain restText :: acc

            else
                case matchToken atBoundary chars of
                    Just ( token, rest ) ->
                        let
                            ( withPlain, added ) =
                                pushPlain plainRev acc

                            nextBoundary =
                                case token of
                                    Plain s ->
                                        endsAtBoundary s

                                    _ ->
                                        False
                        in
                        scanInline nextBoundary rest [] (token :: withPlain) (count + added + 1)

                    Nothing ->
                        case chars of
                            [] ->
                                acc

                            c :: rest ->
                                scanInline (isBoundaryChar c) rest (c :: plainRev) acc count


isBoundaryChar : Char -> Bool
isBoundaryChar c =
    c == ' ' || c == '\t' || c == '\n' || c == '(' || c == '[' || c == '{' || c == '<' || c == '"' || c == '\''


endsAtBoundary : String -> Bool
endsAtBoundary s =
    case List.reverse (String.toList s) of
        [] ->
            True

        c :: _ ->
            isBoundaryChar c


matchToken : Bool -> List Char -> Maybe ( Inline, List Char )
matchToken atBoundary chars =
    case chars of
        '`' :: rest ->
            matchDelimited '`' 1 rest
                |> Maybe.map (\( inner, remaining ) -> ( Code inner, remaining ))

        '*' :: '*' :: rest ->
            matchDelimited '*' 2 rest
                |> Maybe.andThen
                    (\( inner, remaining ) ->
                        if String.isEmpty (String.trim inner) then
                            Nothing

                        else
                            Just ( Bold inner, remaining )
                    )

        '~' :: '~' :: rest ->
            matchDelimited '~' 2 rest
                |> Maybe.andThen
                    (\( inner, remaining ) ->
                        if String.isEmpty (String.trim inner) then
                            Nothing

                        else
                            Just ( Strike inner, remaining )
                    )

        '*' :: rest ->
            if atBoundary then
                matchDelimited '*' 1 rest
                    |> Maybe.andThen
                        (\( inner, remaining ) ->
                            if String.isEmpty (String.trim inner) || String.startsWith " " inner || String.endsWith " " inner then
                                Nothing

                            else
                                Just ( Italic inner, remaining )
                        )

            else
                Nothing

        '@' :: rest ->
            if atBoundary then
                matchMention rest

            else
                Nothing

        '#' :: rest ->
            if atBoundary then
                matchRoom '#' rest

            else
                Nothing

        '&' :: rest ->
            if atBoundary then
                matchRoom '&' rest

            else
                Nothing

        c1 :: c2 :: c3 :: c4 :: _ ->
            if atBoundary && Char.toLower c1 == 'h' && Char.toLower c2 == 't' && Char.toLower c3 == 't' && Char.toLower c4 == 'p' then
                matchUrl chars

            else
                Nothing

        _ ->
            Nothing


matchDelimited : Char -> Int -> List Char -> Maybe ( String, List Char )
matchDelimited delim width chars =
    let
        go remaining acc =
            case ( width, remaining ) of
                ( 1, c :: rest ) ->
                    if c == delim then
                        if List.isEmpty acc then
                            Nothing

                        else
                            Just ( String.fromList (List.reverse acc), rest )

                    else
                        go rest (c :: acc)

                ( 2, c1 :: c2 :: rest ) ->
                    if c1 == delim && c2 == delim then
                        if List.isEmpty acc then
                            Nothing

                        else
                            Just ( String.fromList (List.reverse acc), rest )

                    else
                        go (c2 :: rest) (c1 :: acc)

                ( _, [] ) ->
                    Nothing

                ( _, _ :: [] ) ->
                    Nothing

                _ ->
                    Nothing
    in
    go chars []


matchUrl : List Char -> Maybe ( Inline, List Char )
matchUrl chars =
    let
        prefix =
            String.toLower (String.fromList (List.take 8 chars))
    in
    if not (String.startsWith "https://" prefix || String.startsWith "http://" prefix) then
        Nothing

    else
        let
            ( urlChars, rest ) =
                takeWhile (\c -> not (isWhitespace c) && c /= '<' && c /= '>') chars

            ( trimmedUrl, trailing ) =
                trimUrlPunctuation urlChars

            candidate =
                String.fromList trimmedUrl
        in
        case Upload.sanitizeAttachmentUrl candidate of
            Just safe ->
                Just ( Link { url = safe, label = candidate }, trailing ++ rest )

            Nothing ->
                Nothing


trimUrlPunctuation : List Char -> ( List Char, List Char )
trimUrlPunctuation chars =
    let
        openParens =
            List.length (List.filter (\c -> c == '(') chars)

        closeParens =
            List.length (List.filter (\c -> c == ')') chars)

        peel rev trailing extraClose =
            case rev of
                [] ->
                    ( [], trailing )

                c :: rest ->
                    if c == '.' || c == ',' || c == ';' || c == ':' || c == '!' || c == '?' || c == '"' || c == '\'' || c == ']' || c == '}' then
                        peel rest (c :: trailing) extraClose

                    else if c == ')' && extraClose > 0 then
                        peel rest (c :: trailing) (extraClose - 1)

                    else
                        ( List.reverse rev, trailing )
    in
    peel (List.reverse chars) [] (max 0 (closeParens - openParens))


matchMention : List Char -> Maybe ( Inline, List Char )
matchMention chars =
    case chars of
        first :: _ ->
            if isNickStart first then
                let
                    ( nickChars, rest ) =
                        takeWhile isNickChar chars

                    nick =
                        String.fromList nickChars
                in
                if String.length nick >= 1 && String.length nick <= 32 then
                    Just ( Mention nick, rest )

                else
                    Nothing

            else
                Nothing

        [] ->
            Nothing


matchRoom : Char -> List Char -> Maybe ( Inline, List Char )
matchRoom sigil chars =
    let
        ( rawRoom, rest ) =
            takeWhile (\c -> not (isWhitespace c) && c /= ',' && c /= '<' && c /= '>') chars

        ( roomChars, trailing ) =
            trimRoomPunctuation rawRoom
    in
    if List.length roomChars >= 1 && List.length roomChars <= 49 then
        Just ( RoomRef (String.fromChar sigil ++ String.fromList roomChars), trailing ++ rest )

    else
        Nothing


trimRoomPunctuation : List Char -> ( List Char, List Char )
trimRoomPunctuation chars =
    let
        peel rev trailing =
            case rev of
                [] ->
                    ( [], trailing )

                c :: rest ->
                    if c == '.' || c == ',' || c == ';' || c == ':' || c == '!' || c == '?' || c == ')' || c == ']' || c == '}' || c == '"' || c == '\'' then
                        peel rest (c :: trailing)

                    else
                        ( List.reverse rev, trailing )
    in
    peel (List.reverse chars) []


takeWhile : (Char -> Bool) -> List Char -> ( List Char, List Char )
takeWhile pred chars =
    let
        go remaining acc =
            case remaining of
                [] ->
                    ( List.reverse acc, [] )

                c :: rest ->
                    if pred c then
                        go rest (c :: acc)

                    else
                        ( List.reverse acc, remaining )
    in
    go chars []


isWhitespace : Char -> Bool
isWhitespace c =
    c == ' ' || c == '\t' || c == '\n' || c == '\r'


isNickStart : Char -> Bool
isNickStart c =
    Char.isAlpha c || c == '_' || c == '[' || c == ']' || c == '\\' || c == '^' || c == '{' || c == '}' || c == '|'


isNickChar : Char -> Bool
isNickChar c =
    Char.isAlphaNum c || c == '_' || c == '-' || c == '[' || c == ']' || c == '\\' || c == '^' || c == '{' || c == '}' || c == '|'
