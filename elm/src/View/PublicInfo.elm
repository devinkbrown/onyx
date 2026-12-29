module View.PublicInfo exposing (PublicInfoPage(..), content, mainLabel, pageForPath, pageForRoute, pageTitle, route, view)

{-| Supporting public-information pages, mirroring
`src/routes/PublicInfo.tsx`: Accessibility, Glossary, Integrations,
and Agent safety share one data table and one layout, reached through
the allowlisted trailing-slash paths (slashless aliases resolve the
same way). An unallowlisted path is a routing error in the oracle
(`resolvePublicInfoPage` throws); here it is `Nothing` and the caller
renders the route terminus instead — fail-closed, no invented page.
-}

import App exposing (Model, Msg)
import Html exposing (Html, article, div, h1, h2, p, section, span, text)
import Html.Attributes exposing (attribute, class, id)
import Route exposing (Route)
import View.PublicFrame exposing (frame)


{-| The four supporting pages. -}
type PublicInfoPage
    = Accessibility
    | Glossary
    | Integrations
    | Agents


{-| Page content: title, lede, statement — mirroring `content`. -}
content : PublicInfoPage -> { title : String, lede : String, statement : String }
content page =
    case page of
        Accessibility ->
            { title = "Accessibility"
            , lede = "Access is a product requirement."
            , statement = "Keyboard navigation, focus recovery, motion controls, contrast variants, and live-status announcements are tested in the client. Report a gap in #accessibility."
            }

        Glossary ->
            { title = "Glossary"
            , lede = "Words should make the network easier to use."
            , statement = "Onyx is the network and client. Onyx Server is the engine. Cadence is the media system. Mooring is the secured peer channel."
            }

        Integrations ->
            { title = "Integrations"
            , lede = "Useful actions, constrained by design."
            , statement = "Onyx renders reviewed Block-Kit-lite content and uses capability-scoped action manifests. It never executes a message as a command."
            }

        Agents ->
            { title = "Agent safety"
            , lede = "Automation has a boundary."
            , statement = "Agent-visible actions are reviewed, capability-scoped, and labelled with their source. Local data stays local unless you explicitly choose otherwise."
            }


{-| Path segment key, mirroring the `PUBLIC_INFO_PATHS` keys. -}
pageKey : PublicInfoPage -> String
pageKey page =
    case page of
        Accessibility ->
            "accessibility"

        Glossary ->
            "glossary"

        Integrations ->
            "integrations"

        Agents ->
            "agents"


{-| Resolve a supporting page from an allowlisted path, mirroring
`publicInfoPageForPath` (trailing-slash and slashless forms both
resolve; anything else is `Nothing`). -}
pageForPath : String -> Maybe PublicInfoPage
pageForPath path =
    case path of
        "/accessibility/" ->
            Just Accessibility

        "/accessibility" ->
            Just Accessibility

        "/glossary/" ->
            Just Glossary

        "/glossary" ->
            Just Glossary

        "/integrations/" ->
            Just Integrations

        "/integrations" ->
            Just Integrations

        "/agents/" ->
            Just Agents

        "/agents" ->
            Just Agents

        _ ->
            Nothing


{-| Accessible `main` landmark name, mirroring `mainLabels`. -}
mainLabel : PublicInfoPage -> String
mainLabel page =
    case page of
        Accessibility ->
            "Onyx accessibility"

        Glossary ->
            "Onyx glossary"

        Integrations ->
            "Onyx integrations"

        Agents ->
            "Onyx agent safety"


{-| Document title, mirroring the `setPageMeta` call (`Onyx — <title>`). -}
pageTitle : PublicInfoPage -> String
pageTitle page =
    "Onyx — " ++ (content page).title


{-| The supporting-page body. -}
view : PublicInfoPage -> Html Msg
view page =
    let
        item =
            content page

        key =
            pageKey page
    in
    article [ class "site-article", attribute "aria-labelledby" ("public-info-" ++ key ++ "-heading") ]
        [ p [ class "site-note" ] [ text "Public contract" ]
        , h1 [ id ("public-info-" ++ key ++ "-heading"), class "site-display-sm" ] [ text item.title ]
        , p [ class "site-lede" ] [ text item.lede ]
        , section [ class "site-section", attribute "aria-labelledby" ("public-info-" ++ key ++ "-statement") ]
            [ h2 [ id ("public-info-" ++ key ++ "-statement"), class "site-h2" ] [ text "The statement" ]
            , p [] [ text item.statement ]
            ]
        , extraSections page
        ]


extraSections : PublicInfoPage -> Html Msg
extraSections page =
    case page of
        Accessibility ->
            section [ class "site-section", attribute "aria-labelledby" "a11y-details-heading" ]
                [ h2 [ id "a11y-details-heading", class "site-h2" ] [ text "WCAG 2.1 AA commitments" ]
                , Html.ul [ class "site-sheet-list" ]
                    [ Html.li [] [ text "Full keyboard operability across navigation, rooms, quick switcher (Ctrl/Cmd+K), dialogs, and media tabs, with Escape close and focus return." ]
                    , Html.li [] [ text "WCAG AA contrast tokens across dark and light looks, plus an explicit High contrast toggle and prefers-contrast support." ]
                    , Html.li [] [ text "Motion controls honoring prefers-reduced-motion as well as explicit Reduce motion and Use less data switches." ]
                    , Html.li [] [ text "Live-region announcements for route changes, inbox unread counts, connection recovery, typing indicators, and message delivery." ]
                    , Html.li [] [ text "44px minimum touch targets on mobile layouts and zero horizontal overflow across 320px–1920px viewports." ]
                    ]
                ]

        Glossary ->
            section [ class "site-section", attribute "aria-labelledby" "glossary-terms-heading" ]
                [ h2 [ id "glossary-terms-heading", class "site-h2" ] [ text "Core terms" ]
                , Html.dl [ class "site-status-facts" ]
                    [ Html.dt [] [ text "Onyx" ], Html.dd [] [ text "The Elm 0.19.1 web client, progressive web app, and public IRC network." ]
                    , Html.dt [] [ text "Onyx Server" ], Html.dd [] [ text "The pure-Zig IRCv3/IRCX daemon powering the network with TLS 1.3 and WSS." ]
                    , Html.dt [] [ text "Cadence" ], Html.dd [] [ text "End-to-end encrypted voice, video, and screen-share media transport." ]
                    , Html.dt [] [ text "Mooring" ], Html.dd [] [ text "Post-quantum encrypted server-to-server mesh links and group key channels." ]
                    , Html.dt [] [ text "Event Spine" ], Html.dd [] [ text "Typed, bounded server event and observability stream replacing legacy wallops/snotes." ]
                    , Html.dt [] [ text "Helix" ], Html.dd [] [ text "Restart preservation layer carrying custody and presence across daemon upgrades." ]
                    , Html.dt [] [ text "Local Vault" ], Html.dd [] [ text "Owner-scoped encrypted IndexedDB storage keeping history and search on this device." ]
                    ]
                ]

        Integrations ->
            section [ class "site-section", attribute "aria-labelledby" "integrations-details-heading" ]
                [ h2 [ id "integrations-details-heading", class "site-h2" ] [ text "Safety boundaries" ]
                , Html.ul [ class "site-sheet-list" ]
                    [ Html.li [] [ text "Outbound webhooks and bot grants are explicitly scoped to a room, verb, and TTL." ]
                    , Html.li [] [ text "Untrusted wire text and link-preview payloads render as text nodes only — never raw HTML." ]
                    , Html.li [] [ text "External preview images stay behind an explicit per-host consent click unless same-origin." ]
                    ]
                ]

        Agents ->
            section [ class "site-section", attribute "aria-labelledby" "agents-details-heading" ]
                [ h2 [ id "agents-details-heading", class "site-h2" ] [ text "Automation contract" ]
                , Html.ul [ class "site-sheet-list" ]
                    [ Html.li [] [ text "Bot accounts are visibly identified via WHOIS numeric 335 and carry scoped BOTGRANT permissions." ]
                    , Html.li [] [ text "Automated actions never bypass E2EE trust verification, room moderation, or rate limits." ]
                    , Html.li [] [ text "Credentials, signing keys, and local message history remain strictly in browser-private storage." ]
                    ]
                ]


contextLine : PublicInfoPage -> Html Msg
contextLine page =
    p [ class "site-context-line" ]
        [ text ("Public contract — " ++ (content page).title) ]


{-| The supporting-page route inside the public frame. -}
route : Model -> PublicInfoPage -> List (Html Msg)
route model page =
    [ frame model ("/" ++ pageKey page ++ "/") (mainLabel page) (Just (contextLine page)) [ view page ] ]


{-| Dispatch helper: route → supporting page, if any. -}
pageForRoute : Route -> Maybe PublicInfoPage
pageForRoute route_ =
    case route_ of
        Route.Accessibility ->
            Just Accessibility

        Route.Glossary ->
            Just Glossary

        Route.Integrations ->
            Just Integrations

        Route.Agents ->
            Just Agents

        _ ->
            Nothing
