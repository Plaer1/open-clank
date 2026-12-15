# Packaging and removing a mod

A release record helps another player install the right file and undo the change later. Record what belonged to the base game before installing the mod so you can check the same behavior after removal.

- Give the mod a name and version. Record compatible game and loader versions, required dependencies, the files you made and where they came from, installation and removal steps, and known conflicts.
- Try the original game, install your mod, exercise the change, then remove it and repeat the original test. If the mod changed the save format, restoring the old behavior may also require a migration or a backed-up save.
- A checksum detects changed bytes; it does not by itself prove authorship or safe behavior. Keep the exact source and build recipe when preserving an old version.
- Workshop, Nexus Mods and mod.io are distribution ecosystems with their own rules. A supported upload route is not permission to bundle somebody else's base game or assets.
- Multiplayer participation adds server policy and shared-state concerns; test in your own isolated environment.

**Self-check:** Write a release record for the example speed mod. Include a conflicting change, a test for removing the mod, and a note about the source and version to keep for future use. List the files you would put in the package.
