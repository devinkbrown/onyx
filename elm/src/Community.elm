module Community exposing (inviteHref, mainRoom, mainRoomDescription)

import Url


mainRoom : String
mainRoom =
    "#root"


mainRoomDescription : String
mainRoomDescription =
    "Say hello or ask a question in Onyx’s main room. No account needed."


inviteHref : String -> String
inviteHref room =
    "/invite/?join=" ++ Url.percentEncode room
