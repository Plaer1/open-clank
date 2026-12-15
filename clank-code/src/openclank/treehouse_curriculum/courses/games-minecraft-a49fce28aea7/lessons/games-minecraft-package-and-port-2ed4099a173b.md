# Testing a packaged Minecraft mod

The development game can see files in your workspace. A player's game receives a packaged file called a JAR. Try the JAR in a separate profile to find out whether it contains everything it used in development.

- Run `./gradlew build`; identify the intended mod JAR in `build/libs` rather than assuming every JAR is installable. Check its manifest, resources and dependency declarations.
- Test that JAR in a separate matching Fabric client profile with the declared Fabric API. A development launch can hide packaging mistakes.
- Before removal, back up the disposable world and quit. Remove only the authored mod JAR; reopen that disposable copy and record unknown-item/recipe behavior or load failure. Quit, restore the JAR and original backup, then recheck. Restoring a JAR after saving a stripped world may not recover lost contents.
- Before moving to another game version, check the programming interfaces, name mappings, loader and API versions, resource formats, and differences between client and server. Repeat the relevant tests with the new version.
- Distribute your mod and its permitted dependencies, not the base game. Recheck current game and distribution terms before publishing.

**Self-check:** In a disposable profile, install the mod and try the item and recipe. Remove it and record what happens. List the compatible versions, the files in the package, and where they came from.
