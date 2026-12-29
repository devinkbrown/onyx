module MessageFormatTest exposing (suite)

import Expect
import MessageFormat exposing (Block(..), Inline(..))
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "MessageFormat"
        [ test "strips mIRC color and control bytes while keeping newlines and tabs" <|
            \_ ->
                Expect.equal
                    "hello\tworld\nplain"
                    (MessageFormat.stripControls "\u{0002}\u{0003}04,12hello\u{000F}\tworld\r\nplain\u{0007}\u{007F}")
        , test "parses plain text as single paragraph" <|
            \_ ->
                Expect.equal
                    [ Paragraph [ Plain "just a message" ] ]
                    (MessageFormat.parse "just a message")
        , test "parses inline bold, italic, strike, and code" <|
            \_ ->
                Expect.equal
                    [ Bold "bold"
                    , Plain " "
                    , Italic "it"
                    , Plain " "
                    , Strike "gone"
                    , Plain " "
                    , Code "*raw*"
                    ]
                    (MessageFormat.parseInline "**bold** *it* ~~gone~~ `*raw*`")
        , test "does not parse italic across spaces at boundaries or mid-word" <|
            \_ ->
                Expect.equal
                    [ Plain "2 * 3 * 4 and a*b*c" ]
                    (MessageFormat.parseInline "2 * 3 * 4 and a*b*c")
        , test "parses http and https links case-insensitively and trims trailing punctuation" <|
            \_ ->
                Expect.all
                    [ \_ ->
                        Expect.equal
                            [ Plain "See "
                            , Link { url = "https://example.com/a(b)", label = "https://example.com/a(b)" }
                            , Plain ".)"
                            ]
                            (MessageFormat.parseInline "See https://example.com/a(b).)")
                    , \_ ->
                        Expect.equal
                            [ Link { url = "https://example.com/Path", label = "HTTPS://example.com/Path" }
                            , Plain " and "
                            , Link { url = "http://example.com/doc", label = "HTTP://example.com/doc" }
                            ]
                            (MessageFormat.parseInline "HTTPS://example.com/Path and HTTP://example.com/doc")
                    ]
                    ()
        , test "rejects non-http URLs and does not link userinfo URLs" <|
            \_ ->
                Expect.equal
                    [ Plain "javascript:alert(1) https://user:pass@example.com/" ]
                    (MessageFormat.parseInline "javascript:alert(1) https://user:pass@example.com/")
        , test "parses @nick mentions and #/& room refs only at word boundaries" <|
            \_ ->
                Expect.equal
                    [ Mention "alice"
                    , Plain " check "
                    , RoomRef "#onyx"
                    , Plain " and "
                    , RoomRef "&local"
                    , Plain ". Email a@b.com"
                    ]
                    (MessageFormat.parseInline "@alice check #onyx and &local. Email a@b.com")
        , test "parses fenced code blocks and quote lines" <|
            \_ ->
                Expect.equal
                    [ Quote [ Plain "quoted ", Bold "text" ]
                    , CodeBlock { lang = Just "elm", code = "x = 1\ny = 2" }
                    , Paragraph [ Plain "after" ]
                    ]
                    (MessageFormat.parse "> quoted **text**\n```elm\nx = 1\ny = 2\n```\nafter")
        , test "unclosed fence degrades to paragraph" <|
            \_ ->
                Expect.equal
                    [ Paragraph [ Plain "```elm" ]
                    , Paragraph [ Plain "let x = 1" ]
                    ]
                    (MessageFormat.parse "```elm\nlet x = 1")
        , test "handles empty input cleanly" <|
            \_ ->
                Expect.equal [] (MessageFormat.parse "")
        ]
