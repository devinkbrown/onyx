module Community exposing (inviteHref, mainRoom, mainRoomDescription)

import Url


mainRoom : String
mainRoom =
    "#root"


mainRoomDescription : String
mainRoomDescription =
    "Start in #root, the main room. Say hello, ask a question, or find another conversation to join."


inviteHref : String -> String
inviteHref room =
    "/invite/?join=" ++ Url.percentEncode room
