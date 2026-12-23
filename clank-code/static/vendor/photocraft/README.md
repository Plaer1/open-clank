# Orb image editor

Open Clank ships a modified [PhotoCraft 0.24.6](https://github.com/storytold/photocraft/tree/3257bf2425cc88e1d3b1ff7e94d0494555072a91) with its pinned [catalogs](https://github.com/storytold/craft-i18n/tree/e56d26244bbac099bfd42e23fb12f78a4be418a7). Keep LICENSE-MIT, LICENSE-APACHE, NOTICE and ATTRIBUTION.md with the distribution.

The [source patch](../../../scripts/orb-image-editor.patch) adapts the WebAssembly editor's theme, menus, loading UI and document lifecycle. The host supplies Open Clank colors and fonts. Each Orb iframe uses `boot.js` for its file picker, download capture, unsaved state, last-document close and local guide. The editor and fonts ship locally.

## Rebuild

Use Git checkouts containing the revisions above. The build uses Python 3, Git, tar, patch, Rust 1.100.0 with the `wasm32-unknown-unknown` target, wasm-bindgen CLI 0.2.130 and Binaryen 125. Run from `clank-code/` with both checkouts outside the distribution.

```sh
python3 scripts/build-orb-image-editor.py /path/to/photocraft /path/to/craft-i18n
```

The script extracts clean source trees in temporary storage, applies the patch and builds with the upstream lockfile and HEIF support. It replaces the loader, bindings, compressed parts and manifest here. Review any change to the shared eframe snippet before updating it.

SHA-256 of the concatenated gzip parts in `app/parts.txt` order for this build is `5af22986641d8b7e220a58bb049a090e818b67005fc5177231e0b8284c7db383`.
