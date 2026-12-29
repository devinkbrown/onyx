module View.PublicFrame exposing
    ( NavItem
    , footer
    , footerLinks
    , frame
    , masthead
    , moreNav
    , normalisePath
    , primaryNav
    , skipLink
    , trustLinks
    )

{-| Shared navigation for the public site. The phone menu closes on
navigation or Escape. Full navigation is also available in the footer.
-}

import App exposing (Model, Msg(..))
import Community
import Html exposing (Html, a, button, div, header, img, li, main_, nav, p, span, text, ul)
import Html.Attributes exposing (alt, attribute, class, classList, height, href, id, src, tabindex, target, width)
import Html.Events exposing (onClick)


{-| One navigation entry. -}
type alias NavItem =
    { label : String
    , href : String
    }


{-| Primary navigation from the manifest: `primary` placement ordered
by `navigationOrder` (About 0, Download 1). Hrefs are the canonical
trailing-slash destinations. -}
primaryNav : List NavItem
primaryNav =
    [ { label = "Community", href = "/community/" }
    , { label = "About", href = "/about/" }
    , { label = "Download", href = "/download/" }
    ]


{-| Secondary destinations, shown under the primary pair in the phone
menu only (the footer carries them on wider screens). -}
moreNav : List NavItem
moreNav =
    [ { label = "Guides", href = "/guides/" }
    , { label = "Stats", href = "/stats/" }
    , { label = "Public room", href = Community.inviteHref Community.mainRoom }
    , { label = "Status", href = "/status/" }
    , { label = "Roadmap", href = "/roadmap/" }
    , { label = "Privacy", href = "/privacy/" }
    , { label = "House rules", href = "/guidelines/" }
    , { label = "Contact", href = "/contact/" }
    ]


{-| Footer product column: every public reading page is reachable from
any other in two taps. -}
footerLinks : List NavItem
footerLinks =
    [ { label = "Community", href = "/community/" }
    , { label = "Stats", href = "/stats/" }
    , { label = "About", href = "/about/" }
    , { label = "Download", href = "/download/" }
    , { label = "Guides", href = "/guides/" }
    , { label = "Public room", href = Community.inviteHref Community.mainRoom }
    , { label = "Status", href = "/status/" }
    , { label = "Roadmap", href = "/roadmap/" }
    , { label = "Technical reference", href = "/reference/" }
    ]


{-| Footer trust column. -}
trustLinks : List NavItem
trustLinks =
    [ { label = "House rules", href = "/guidelines/" }
    , { label = "Privacy", href = "/privacy/" }
    , { label = "Accessibility", href = "/accessibility/" }
    , { label = "Glossary", href = "/glossary/" }
    , { label = "Integrations", href = "/integrations/" }
    , { label = "Agents", href = "/agents/" }
    , { label = "OnyxOS", href = "/onyxos/" }
    , { label = "Contact", href = "/contact/" }
    ]


{-| Manifest slashless match key: drop any query/fragment, strip one
trailing slash unless root. -}
normalisePath : String -> String
normalisePath value =
    let
        noQuery =
            case String.split "?" value of
                first :: _ ->
                    first

                [] ->
                    value

        noFragment =
            case String.split "#" noQuery of
                first :: _ ->
                    first

                [] ->
                    noQuery
    in
    if String.length noFragment > 1 && String.endsWith "/" noFragment then
        String.dropRight 1 noFragment

    else if String.isEmpty noFragment then
        "/"

    else
        noFragment


currentAttrs : String -> NavItem -> List (Html.Attribute msg)
currentAttrs currentPath item =
    if normalisePath item.href == normalisePath currentPath then
        [ attribute "aria-current" "page" ]

    else
        []


navLink : String -> NavItem -> Html msg
navLink currentPath item =
    a (href item.href :: currentAttrs currentPath item) [ text item.label ]


brand : String -> Html msg
brand currentPath =
    a
        ([ class "site-brand", href "/", attribute "aria-label" "Onyx home" ]
            ++ (if normalisePath currentPath == "/" then
                    [ attribute "aria-current" "page" ]

                else
                    []
               )
        )
        [ img [ class "site-brand-mark", src "/brand/mark.png", width 28, height 28, alt "" ] []
        , span [ class "site-brand-name" ] [ text "Onyx" ]
        ]


menuIcon : Html msg
menuIcon =
    span [ class "site-menu-icon", attribute "aria-hidden" "true" ] [ span [] [], span [] [] ]


masthead : Model -> String -> Html Msg
masthead model currentPath =
    let
        open =
            model.navMenuOpen

        primaryLinks =
            div [ class "site-nav-primary" ] (List.map (navLink currentPath) primaryNav)

        moreLinks =
            [ p [ class "site-nav-more-title" ] [ text "More from Onyx" ]
            , div [ class "site-nav-more" ] (List.map (navLink currentPath) moreNav)
            ]
    in
    header [ class "site-mast" ]
        [ div [ class "site-mast-inner" ]
            [ brand currentPath
            , nav
                [ id "public-primary-navigation"
                , class "site-nav"
                , classList [ ( "is-open", open ) ]
                , attribute "aria-label" "Primary navigation"
                ]
                (primaryLinks :: moreLinks)
            , div [ class "site-mast-actions" ]
                [ if currentPath == "/" && model.connectGate /= Nothing && model.accountName == Nothing then
                    -- The app reads the requested entry mode at startup.
                    a [ class "site-mast-open", href "/app/?signin=1", target "_self" ] [ text "Sign in" ]

                  else
                    a [ class "site-mast-open", href "/app/" ] [ text "Open Onyx" ]

                , button
                    [ class "site-menu-toggle"
                    , attribute "type" "button"
                    , attribute "aria-expanded"
                        (if open then
                            "true"

                         else
                            "false"
                        )
                    , attribute "aria-controls" "public-primary-navigation"
                    , id "public-menu-toggle"
                    , attribute "aria-label" "Navigation menu"
                    , onClick ToggleNavMenu
                    ]
                    [ menuIcon, span [ class "site-menu-label" ] [ text "Menu" ] ]
                ]
            ]
        ]


{-| The footer: identity with a quiet Open Onyx, then the product and
trust columns. `exploreTitle` heads the product column. -}
footer : String -> String -> Html msg
footer currentPath exploreTitle =
    let
        column title links =
            div [ class "site-foot-col" ]
                [ p [ class "site-foot-title" ] [ text title ]
                , ul [ class "site-foot-links" ]
                    (List.map (\link -> li [] [ navLink currentPath link ]) links)
                ]
    in
    Html.footer [ class "site-foot" ]
        [ div [ class "site-foot-inner" ]
            [ div [ class "site-foot-identity" ]
                [ a [ class "site-brand", href "/" ]
                    [ img [ class "site-brand-mark", src "/brand/mark.png", width 28, height 28, alt "" ] []
                    , span [ class "site-brand-name" ] [ text "Onyx" ]
                    ]
                , p [] [ text "IRCv3 / IRCX client for Onyx Server. Runs in your browser." ]
                , a [ class "site-foot-open", href "/app/" ] [ text "Open Onyx" ]
                , p [ class "site-foot-legal" ]
                    [ text "Free and open source under AGPL-3.0. "
                    , a [ href "https://github.com/devinkbrown/onyx" ] [ text "Source on GitHub" ]
                    ]
                ]
            , nav [ class "site-foot-nav", attribute "aria-label" "Footer navigation" ]
                [ column exploreTitle footerLinks
                , column "Trust and help" trustLinks
                ]
            ]
        ]


{-| Let the browser focus the same-page landmark during fragment navigation.
The explicit target bypasses Elm's link interception and its deferred focus.
-}
skipLink : String -> Html Msg
skipLink mainId =
    a [ class "site-skip", href ("#" ++ mainId), target "_self" ] [ text "Skip to content" ]


{-| Shared document framing for public routes: skip link, masthead,
optional context line, labelled main, route announcer, footer. -}
frame : Model -> String -> String -> Maybe (Html Msg) -> List (Html Msg) -> Html Msg
frame model currentPath mainLabel context children =
    div [ class "site-frame" ]
        [ skipLink "site-main"
        , masthead model currentPath
        , case context of
            Just current ->
                div [ class "site-context" ] [ div [ class "site-context-inner" ] [ current ] ]

            Nothing ->
                text ""
        , main_ [ id "site-main", class "site-body", tabindex -1, attribute "aria-label" mainLabel ] children

        , footer currentPath "Explore Onyx"
        ]
