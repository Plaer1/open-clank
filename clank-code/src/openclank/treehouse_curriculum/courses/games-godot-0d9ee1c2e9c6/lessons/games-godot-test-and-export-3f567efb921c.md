# Exporting and running a Godot game

An export is a copy made to run outside the editor. Running it separately checks whether the game starts with the right scene and includes the files it needs on the player's machine.

- Install matching 4.7.2 templates through Editor→Manage Export Templates. In Project→Export, add a preset for your supported desktop platform and export to a disposable folder outside the editable source. A PCK/ZIP resource pack alone is not a playable build.
- Close the editor and launch that exported executable. Check input, win, timeout and restart after each outcome. Press R twice: score returns to zero, position to (80,180), and timer to 20 seconds without duplicate handling.
- Record exact version, renderer, OS, reproduction steps and any error. A successful editor run does not prove export works; unavailable templates or a build that cannot run leave this practical task pending.
- Keep the editable project. A binary alone cannot explain your rule change.

**Self-check:** Export the game and launch the exported program. List the platform, exact versions, and steps you used. Describe a check that would catch a missing resource or a game that starts in the wrong scene.
