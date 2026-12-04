module HomeCatchUp exposing (latestIncoming, unreadConversations)


{-| A local read can cover buffered incoming chat, including when a
late message was appended out of timestamp order. A local send or system
row cannot establish how far the incoming history has been loaded.
-}
latestIncoming :
    (String -> String)
    -> String
    -> List { row | from : String, at : Int, msgType : String, pending : Bool }
    -> Maybe { row | from : String, at : Int, msgType : String, pending : Bool }
latestIncoming caseKey ownNick =
    let
        ownKey =
            caseKey ownNick
    in
    List.foldl
        (\row latest ->
            if (row.msgType == "msg" || row.msgType == "notice") && not row.pending && caseKey row.from /= ownKey then
                if Maybe.map (\current -> row.at > current.at) latest /= Just False then
                    Just row

                else
                    latest

            else
                latest
        )
        Nothing


{-| Keep the Home list and the bulk action on the same set of unread
conversations. The server's own notices can have a bucket under our nick.
-}
unreadConversations :
    (String -> String)
    -> String
    -> List { conversation | name : String, unread : Int, highlights : Int }
    -> List { conversation | name : String, unread : Int, highlights : Int }
unreadConversations caseKey ownNick =
    let
        ownKey =
            caseKey ownNick
    in
    List.filter (\conversation ->
        caseKey conversation.name /= ownKey
            && (conversation.unread > 0 || conversation.highlights > 0)
    )
