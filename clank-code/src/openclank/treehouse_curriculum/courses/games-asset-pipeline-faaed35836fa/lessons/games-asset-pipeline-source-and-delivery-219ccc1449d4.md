# Keeping editable and exported artwork

Keep the file you edit and the file the game loads. For a walking sprite, the editable file might keep each pose on its own layer. A single strip of finished frames shows the walk but can lose those individual layers.

- Raster work stores pixels; vector work stores shapes and paths. Choose based on the edit you need: repainting texture versus changing a scalable contour.
- Keep a layered source document separately from its flattened game texture. Sprite sheets also need frame size, order, pivot and timing metadata.
- To use a model in a game, keep track of how its faces connect, where images fit on them (UVs), which way the surface faces (normals), and which material each face uses. A rig adds controls for posing the model. The game may get the resulting movement without those controls.
- A procedural graph is a recipe; a baked texture or mesh is one output. Retain the recipe, parameters and tool version when reproducibility matters.

**Self-check:** For a four-frame sprite and a prop with movable joints, name an editable file and a format the game can load. What information might the game file lose? Describe one edit that would be hard to make from that file alone.
