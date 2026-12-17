# SuperFlex

Made for the Bloodmoon TERA server by ballzyxx. Toolbox updates this mod from https://github.com/ballzyxx/superflex.

The server decides what hits you from where it thinks you are. While SuperFlex is on, every message that tells the server where you stand goes out higher than you really are (350 by default), so attacks pass under you. Your own screen stays normal.

## Window

**Ctrl+Shift+I** (or `/8 flex ui`) opens a window like Speedster's: on/off, the height (slider, number, quick buttons 150 / 250 / 350 / 500 / 1000), the game hotkey, the buff icon, and the window key. Changes save at once.

## Game hotkey

Set any key in the window or with `/8 flex hotkey F6` (mouse 4 = `XButton1`, mouse 5 = `XButton2`). It runs through AutoHotkey v2, like Speedster's hotkey, and works only while the TERA window is in front; the key still reaches the game.

- **toggle**: each press switches SuperFlex on or off.
- **hold**: SuperFlex is on only while you hold the key.

## Buff icon

While SuperFlex is on (or while you hold the hotkey in hold mode) a buff icon shows in your own buff bar, like Speedster's: **Feather Fall** (`99070034`, a feather) by default. Only you see it; it is a picture in your game, the server is never told. It comes back by itself after every loading screen. `/8 flex ind` turns it on or off, `/8 flex ind 4620` shows another buff's icon instead (any buff id), and the window has the same switch.

## Commands

Toolbox (/8) | What it does
--- | ---
**flex** | Turns SuperFlex on or off.
**flex on** / **flex off** | Turns it on / off.
**flex h `number`** | Sets the height (1 to 2000, default 350).
**flex s** | Shows whether it is on, the height, what the server has you at, the keys and the buff icon.
**flex ui** | Opens the window.
**flex hotkey `key`** / **flex hotkey off** | Sets the game hotkey / turns it off. Without a key: starts it again.
**flex hotkeymode toggle** / **hold** | How the hotkey works.
**flex uihotkey `keys`** / **flex uihotkey off** | Sets the window key (default `Control+Shift+I`).
**flex instant** | Turns instant height on or off (on by default).
**flex stand** | Turns "stay up while running" on or off (on by default).
**flex ind** | Turns the buff icon on or off.
**flex ind `id`** | Shows that buff's icon instead (default `99070034`, Feather Fall).

`superflex` works in place of `flex` too.

## How it works

- It adds the height to 13 messages your game sends with your position: moving, flying, the end of climbing, the 6 kinds of skill start, the 2 position updates during skills and dashes, using an item, and knock-backs.
- Where you aim a ground skill is not raised, so your own area attacks still land.
- It works on the connection itself: the height is added after every other mod has seen the message, so other mods (Ping-Remover, Memeslash, Speedster, Teleport, ...) keep working with your real height, and positions they send are raised too.
- When the server repeats your raised position back (skill steps, dashes, revive), the height is taken off again before your game or any mod sees it. Server moves to a new spot (pulls, teleports, a new zone) are left alone.
- **Instant height** (on by default): switching on or off, pressing or letting go of the hold key, or changing the height tells the server at once, whatever you are doing: standing or running, in the middle of a skill (at the spot the skill has carried you to), knocked down or staggered. While SuperFlex is on and the server moves you itself (a pull, knockback, stun, teleport, revive, new zone), your raised spot is sent again straight away. It waits a moment only while a skill you just pressed has not started and while you are in the air; nothing is sent while dead, flying a mount, climbing or feared. `/8 flex instant` (or the window) turns it off: then the server is told at once only when you stand still, otherwise with your next move or skill.
- Knockdown positions are lowered for your game too, so you never see yourself thrown up high.
- **Stay up while running** (on by default): the server keeps your raised height only while you stand. While you run or walk it works out where you are by walking along its own ground map from where you started, so outdoors you were back on the ground for hits. So while SuperFlex is on, every run or walk message is followed straight away by a "standing here" message at the same raised spot: the run still goes first (it cancels a skill as before), then the server has you standing, up high. `/8 flex stand` (or the window) turns it off. Not while swimming or on a shuttle.

## Things to know

- Other people see you higher up and jumping around (with "stay up while running" also moving in small jumps), and they cannot hit you in PvP either.
- The server still moves you along its ground while a skill carries you or a knockback slides you; you are on the ground for hits during that.
- Not everything goes by height: room-wide mechanics and debuffs put on the whole party can still get you.
- Invincible Mode (HSDN) does the same thing and also uses Ctrl+Shift+I for its window. With both raising you, you go up by both heights; SuperFlex warns you at login if Invincible Mode is switched on. If another mod already has the window key, SuperFlex does not take it and says so; `/8 flex ui` always works.
- The server's speed check sees each switch on or off as one jump of that height.
