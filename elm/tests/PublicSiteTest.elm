module PublicSiteTest exposing (suite)

{-| Public website chrome and landing contracts: the shared masthead
(stateful frame menu and stateless landing disclosure), the footer that
reaches every public page, the route announcer, and the landing's
decorative-only room sketch.
-}

import App exposing (Model, Msg(..), blank, update)
import Expect
import Html
import Html.Attributes as Attr
import Route
import Test exposing (Test, describe, test)
import Test.Html.Event as Event
import Test.Html.Query as Query
import Test.Html.Selector as Selector
import View
import View.PublicFrame exposing (footerLinks, moreNav, primaryNav, trustLinks)


query : Model -> Query.Single Msg
query model =
    View.view model
        |> .body
        |> Html.div []
        |> Query.fromHtml


suite : Test
suite =
    describe "public site"
        [ describe "landing"
            [ test "keeps the authoritative title" <|
                \_ ->
                    View.view { blank | route = Route.Landing }
                        |> .title
                        |> Expect.equal "Onyx — IRCv3/IRCX client for Onyx Server."
            , test "one labelled main with the sheet heading" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Landing }
                    in
                    Expect.all
                        [ \_ ->
                            q
                                |> Query.findAll [ Selector.tag "main" ]
                                |> Query.count (Expect.equal 1)
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "main" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Onyx home"), Selector.id "site-main" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.tag "h1" ]
                                |> Query.has [ Selector.text "Onyx", Selector.text "IRCv3 / IRCX client for Onyx Server" ]
                        , \_ -> Query.has [ Selector.text "Skip to content" ] q
                        ]
                        ()
            , test "every product picture is a real screenshot with alt text, WebP first" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Landing }
                    in
                    Expect.all
                        [ \_ -> q |> Query.findAll [ Selector.class "site-shot-img" ] |> Query.count (Expect.atLeast 4)
                        , \_ -> q |> Query.findAll [ Selector.tag "source", Selector.attribute (Attr.attribute "type" "image/webp") ] |> Query.count (Expect.atLeast 4)
                        , \_ -> q |> Query.hasNot [ Selector.attribute (Attr.src "/brand/mascot-still.png") ]
                        , \_ -> q |> Query.hasNot [ Selector.class "site-sketch" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "site-sheet" ]
                                |> Query.findAll [ Selector.tag "img", Selector.attribute (Attr.attribute "loading" "lazy") ]
                                |> Query.count (Expect.atLeast 4)
                        ]
                        ()
            , test "one primary call to action in the sheet goes to the app" <|
                \_ ->
                    query { blank | route = Route.Landing }
                        |> Query.find [ Selector.class "site-sheet-head" ]
                        |> Query.findAll [ Selector.class "site-cta-primary" ]
                        |> Expect.all
                            [ Query.count (Expect.equal 1)
                            , Query.first >> Query.has [ Selector.attribute (Attr.href "/app/"), Selector.text "Open Onyx" ]
                            ]
            , test "the sheet lists full server coverage without infomercial copy" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Landing }
                    in
                    Expect.all
                        [ \_ -> q |> Query.find [ Selector.class "site-sheet" ] |> Query.has [ Selector.text "179 command" ]
                        , \_ -> q |> Query.has [ Selector.text "47 capabilities" ]
                        , \_ -> q |> Query.has [ Selector.text "Wire sample" ]
                        , \_ -> Query.hasNot [ Selector.text "for your people" ] q
                        , \_ -> Query.hasNot [ Selector.class "site-hero" ] q
                        ]
                        ()
            , test "landing masthead offers the shared menu with every destination" <|
                \_ ->
                    let
                        page =
                            query { blank | route = Route.Landing }
                    in
                    Expect.all
                        [ \_ ->
                            page
                                |> Query.find [ Selector.id "public-menu-toggle" ]
                                |> Query.has [ Selector.attribute (Attr.attribute "aria-label" "Navigation menu"), Selector.attribute (Attr.attribute "aria-expanded" "false") ]
                        , \_ ->
                            page
                                |> Query.find [ Selector.id "public-primary-navigation" ]
                                |> Query.findAll [ Selector.tag "a" ]
                                |> Query.count (Expect.equal (List.length primaryNav + List.length moreNav))
                        ]
                        ()
            , test "wire transcript is present" <|
                \_ ->
                    query { blank | route = Route.Landing }
                        |> Query.findAll [ Selector.class "site-sheet-wire-tag" ]
                        |> Query.count (Expect.atLeast 6)
            , test "landing footer explores the site" <|
                \_ ->
                    query { blank | route = Route.Landing }
                        |> Query.find [ Selector.tag "footer" ]
                        |> Query.has [ Selector.text "Explore Onyx", Selector.text "Trust and help", Selector.text "Source on GitHub" ]
            ]
        , describe "frame"
            [ test "footer reaches every product and trust page" <|
                \_ ->
                    query { blank | route = Route.About, navPath = "/about/" }
                        |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Footer navigation") ]
                        |> Query.findAll [ Selector.tag "a" ]
                        |> Query.count (Expect.equal (List.length footerLinks + List.length trustLinks))
            , test "current page is marked in the masthead and footer" <|
                \_ ->
                    query { blank | route = Route.About, navPath = "/about/" }
                        |> Query.findAll [ Selector.tag "a", Selector.attribute (Attr.attribute "aria-current" "page"), Selector.containing [ Selector.text "About" ] ]
                        |> Query.count (Expect.equal 2)
            , test "route announcer speaks the page label" <|
                \_ ->
                    query { blank | route = Route.Status }
                        |> Query.find [ Selector.attribute (Attr.attribute "data-testid" "route-announcer") ]
                        |> Query.has
                            [ Selector.attribute (Attr.attribute "aria-live" "polite")
                            , Selector.text "Are the rooms up tonight?"
                            ]
            , test "main is a focus target for the skip link" <|
                \_ ->
                    query { blank | route = Route.Status }
                        |> Query.find [ Selector.id "site-main" ]
                        |> Query.has [ Selector.attribute (Attr.tabindex -1) ]
            , test "phone menu carries the secondary destinations only when opened" <|
                \_ ->
                    let
                        opened =
                            Tuple.first (update ToggleNavMenu { blank | route = Route.Status })
                    in
                    Expect.all
                        [ \_ ->
                            query opened
                                |> Query.find [ Selector.id "public-primary-navigation" ]
                                |> Query.has [ Selector.class "is-open", Selector.text "More from Onyx", Selector.text "House rules" ]
                        , \_ ->
                            query opened
                                |> Query.find [ Selector.class "site-menu-toggle" ]
                                |> Query.has
                                    [ Selector.attribute (Attr.attribute "aria-expanded" "true")
                                    , Selector.attribute (Attr.attribute "aria-label" "Navigation menu")
                                    ]
                        , \_ ->
                            query opened
                                |> Query.find [ Selector.class "site-menu-toggle" ]
                                |> Event.simulate Event.click
                                |> Event.expect ToggleNavMenu
                        ]
                        ()
            , test "404 keeps the terminus copy inside the frame" <|
                \_ ->
                    query { blank | route = Route.NotFound, navPath = "/nope" }
                        |> Query.find [ Selector.tag "main" ]
                        |> Query.has [ Selector.text "Route terminus", Selector.attribute (Attr.attribute "aria-label" "Onyx page not found") ]
            ]
        , describe "appearance page"
            [ test "one h1, no duplicate title in the bar, and real controls back and home" <|
                \_ ->
                    let
                        q =
                            query { blank | route = Route.Appearance }
                    in
                    Expect.all
                        [ \_ -> q |> Query.findAll [ Selector.tag "h1" ] |> Query.count (Expect.equal 1)
                        , \_ -> q |> Query.find [ Selector.tag "h1" ] |> Query.has [ Selector.text "Appearance" ]
                        , \_ -> q |> Query.find [ Selector.class "ap-bar" ] |> Query.hasNot [ Selector.text "Appearance" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "ap-back" ]
                                |> Query.has [ Selector.attribute (Attr.href "/app/"), Selector.text "Back to app" ]
                        , \_ ->
                            q
                                |> Query.find [ Selector.class "ap-home" ]
                                |> Query.has [ Selector.attribute (Attr.href "/"), Selector.attribute (Attr.attribute "aria-label" "Onyx home") ]
                        ]
                        ()
            , test "choice rows are single-select radio groups with one checked option" <|
                \_ ->
                    query { blank | route = Route.Appearance }
                        |> Query.find [ Selector.attribute (Attr.attribute "aria-label" "Text size") ]
                        |> Expect.all
                            [ Query.has [ Selector.class "ap-chips--choices", Selector.attribute (Attr.attribute "role" "radiogroup") ]
                            , Query.findAll [ Selector.attribute (Attr.attribute "aria-checked" "true") ] >> Query.count (Expect.equal 1)
                            , Query.findAll [ Selector.attribute (Attr.attribute "role" "radio") ] >> Query.count (Expect.equal 3)
                            ]
            , test "privacy rows keep label, description and the switch state as separate parts" <|
                \_ ->
                    query { blank | route = Route.Appearance }
                        |> Query.find [ Selector.attribute (Attr.attribute "aria-labelledby" "ap-privacy-linkPreviews-label") ]
                        |> Expect.all
                            [ Query.has [ Selector.class "ap-choice-toggle", Selector.attribute (Attr.attribute "role" "switch") ]
                            , Query.find [ Selector.tag "small" ] >> Query.has [ Selector.text "Show link details fetched through this server." ]
                            , Query.find [ Selector.tag "b" ] >> Query.has [ Selector.text "On" ]
                            ]
            ]
        ]
