# Setting up Java and Fabric for a Minecraft mod

A mod adds something to an existing game. This project uses Fabric to load the mod into Minecraft Java Edition. Gradle builds the files. The Java installation that runs Gradle and the one that runs this game have different version requirements.

- Java Edition 1.21.11 and Fabric form this independent mod route. Bedrock uses a different add-on workflow.
- Use a fresh owned folder and disposable world. Extract [Fabric example commit e92cc90](https://github.com/FabricMC/fabric-example-mod/tree/e92cc90e7fc8e130c042ea1cdc7c7bb748194d81). Keep its wrapper files and LICENSE. Remove only that fresh template’s example Java/client classes, mixin JSONs and assets/modid; the next unit supplies all replacement source/resources.
- Use **JDK 25** to start Gradle and its background build process (the daemon), because the Loom 1.18.4 build plugin needs that version. Use **JDK 21** to compile for Java release 21. The development game, data generator, and packaged game also run on **Java 21**. The compiler’s release setting affects the mod being built. Gradle still needs Java 25 to run the plugin.
- The specific dependency names and versions below were checked in source. Record your operating system and the vendor and patch version of the JDKs you install. Compare the wrapper distribution checksum with Gradle's official metadata. Check on your machine that the dependencies resolve, graphics start, and the game process uses the expected Java installation.
- In the new example project, replace the three files below. Keep its Gradle wrapper at version 9.7.1.

`settings.gradle`
```groovy
pluginManagement {
    repositories {
        maven { url = 'https://maven.fabricmc.net/' }
        mavenCentral()
        gradlePluginPortal()
    }
}
rootProject.name = 'target_square'
```

`gradle.properties`
```properties
org.gradle.jvmargs=-Xmx1G
org.gradle.parallel=true
org.gradle.configuration-cache=true
minecraft_version=1.21.11
loader_version=0.19.5
loom_version=1.18.4
version=1.0.0
group=org.example.targetsquare
fabric_api_version=0.141.6+1.21.11
```

`build.gradle`
```groovy
plugins { id 'net.fabricmc.fabric-loom-remap' version "${loom_version}" }
loom {
    splitEnvironmentSourceSets()
    mods { "target_square" { sourceSet sourceSets.main; sourceSet sourceSets.client } }
}
dependencies {
    minecraft "com.mojang:minecraft:${project.minecraft_version}"
    mappings loom.officialMojangMappings()
    modImplementation "net.fabricmc:fabric-loader:${project.loader_version}"
    modImplementation "net.fabricmc.fabric-api:fabric-api:${project.fabric_api_version}"
}
processResources {
    inputs.property "version", project.version
    filesMatching("fabric.mod.json") { expand "version": project.version }
}
java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
    withSourcesJar()
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
}
tasks.withType(JavaCompile).configureEach { options.release = 21 }
def gameJava21 = javaToolchains.launcherFor { languageVersion = JavaLanguageVersion.of(21) }
tasks.withType(JavaExec).configureEach { javaLauncher.set(gameJava21) }
jar { from("LICENSE") { rename { "LICENSE_target_square" } } }
```

- Select installed JDK 25 for the shell's JAVA_HOME and an owned disposable GRADLE_USER_HOME. On macOS/Linux use `./gradlew`; PowerShell uses `.\gradlew.bat` with `$env:JAVA_HOME`/`$env:GRADLE_USER_HOME` set to the selected paths. Do not change global startup files.
- After adding the next lesson's files, pass these arguments to the wrapper in order: `--no-daemon --version`, `--no-daemon -q javaToolchains`, `--no-daemon build`, `--no-daemon dependencies --configuration runtimeClasspath`, then `--no-daemon runClient`. Check for Java 25 in the build process and Java 21 in the compiler and running game. The `--info` option can show the command that launches the game. Use `javap` from JDK 21 to check that a compiled class shows major version 65. Remove private paths or secrets from any results you share.
- An editor can select one Java installation for Gradle and another for the game. Check the wrapper commands first so you know which setup you are comparing with the editor.

**Self-check:** Create the example workspace. Show which Java installation launches Gradle and runs its daemon (25), which compiler and release build the mod (21), and which Java version actually starts the game (21). Include versions and command results. If a step failed, identify the first failure.
