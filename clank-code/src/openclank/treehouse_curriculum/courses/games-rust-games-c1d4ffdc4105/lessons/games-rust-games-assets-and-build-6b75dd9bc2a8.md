# Building and checking a Bevy game

A build turns the source into a program you can run. Build from the saved dependency list, then try the resulting program from its expected folder. If it reads pictures from disk, their location matters too.

- Keep original artwork under `assets/` if you replace shapes. An asset handle identifies a load request; it is not proof that loading has completed.
- Run `cargo build --locked`, then run the built executable from the project directory and repeat movement, win and reset checks. This is local qualification; release packaging may need asset-path handling and platform work.
- Preserve exact source, Cargo.lock, toolchain and observed OS. Record a failed build honestly instead of changing the dependency version until it happens to compile.
- Add a pure overlap function test at exactly 20 and just above 20; this tests a meaningful boundary without relying on screenshots.

**Self-check:** Report what happened when you built and ran the game. Give the overlap test results at 20 and just above 20. Name one assumption the packaged game makes, such as the folder it expects you to launch it from.
