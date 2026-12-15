# Defining what a game mod can change

A mod changes part of a game. The game may offer a settings file, a folder of artwork, or a way to add new behavior. A contract says which inputs it accepts and how it handles a value outside the allowed range.

- A configuration file sets values such as movement speed. A data mod changes stored records. An asset override replaces a resource such as a texture. A plugin adds behavior through the game's programming interface. A package can contain any of these, including code that runs.
- Look up the rules for mods in this specific game: supported versions, names, file structure, dependencies, loading order, and what may be distributed. Two games made with the same engine can set different rules.
- A Godot game can be designed to load PCK or ZIP packs. Other games may provide an editor, asset bundles, or scripts. A released game may contain resources already processed for play and lack the original editable files.
- Runtime hooks, injection and binary patching operate at a different boundary and can be version-fragile. Their general theory is in Programming; this exercise uses an owned toy data contract.

**Self-check:** Write rules for a mod record that contains only `id`, `displayName`, and `speed`. Speed must be between 1 and 5. Give one record your rules accept and two they reject, with the reason for each rejection.
