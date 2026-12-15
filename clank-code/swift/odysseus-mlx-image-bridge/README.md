# MLX image bridge

Build these optional Cookbook helpers on an Apple Silicon Mac with macOS 26 and Swift 6.3 or later. From this package directory, build both executables using the checked-in SwiftPM resolution.

```sh
swift build -c release --force-resolved-versions
```

The build produces `odysseus-mlx-inpaint` and `odysseus-mlx-colorize` in `.build/release/`. The Cookbook dependency recipes run the same build and install the requested helper and MLX Metal shaders in `~/.local/bin`.
