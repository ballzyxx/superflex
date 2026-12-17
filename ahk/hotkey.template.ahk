; SuperFlex hotkey watcher. SuperFlex fills in the key, the game window and the Toolbox process id when it starts it.
; Needs AutoHotkey v2. It prints "down" / "up" for SuperFlex and does nothing else; the key still reaches the game.
#Requires AutoHotkey v2.0
#SingleInstance Force
#NoTrayIcon
Persistent

stdout := FileOpen("*", "w `n")

; Only while this game window is in front, so the key does nothing in other programs.
#HotIf WinActive("{{WINDOW}}")
{{BINDINGS}}
#HotIf

; Quit when the Toolbox is gone.
SetTimer CheckParent, 1000
CheckParent() {
    if !ProcessExist({{TOOLBOX_PID}})
        ExitApp
}
