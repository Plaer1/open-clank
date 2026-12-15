# Checking which surfaces appear in a pixel

To draw a triangle, the renderer checks which sample locations it covers and whether anything closer already covers them. A depth value records distance for this comparison. Fine patterns can be hard to represent with only a few samples.

- Rasterization maps primitives to candidate fragments/samples. Clipping and face culling can remove geometry before it contributes; depth tests resolve visibility between opaque surfaces.
- Texture coordinates select image data. Nearest and linear sampling answer different questions; mipmaps provide lower-resolution levels for smaller screen footprints.
- Repeating a tiny pattern at a distance can shimmer because the image cannot resolve its variation. More source texture detail alone does not fix undersampling.
- The near and far distance settings affect how finely the renderer can distinguish depths. A painted marking drawn on a second surface exactly level with the first may flicker as the depth comparison picks different winners. Check the surfaces’ positions as well as their textures.

**Self-check:** A distant checkerboard shimmers. Elsewhere, a decal placed exactly on a wall flickers. For each problem, give a likely cause and the first thing you would check.
