# Checking a model’s appearance, collision shape, and cost

A statue can have three different shapes in a game. The player sees a detailed surface, the renderer draws triangles, and movement may use a simple invisible box. Check each against the job it needs to do.

- Texture resolution, triangle count, skin influences, material changes and animation sampling all affect different costs. Measure the constrained resource before reducing everything.
- A distant statue can use a simpler model. This technique is called level of detail. Instancing lets several statues share one set of shapes. A texture atlas puts several pictures in one image so the renderer can switch textures less often. Leave room around each picture so filtering does not pick up a neighbor’s colors.
- Photogrammetry reconstructs from photographs; neural radiance fields and Gaussian splats represent appearance differently from an ordinary editable mesh. A convincing view does not automatically supply collision, UVs, a rig or a portable game asset.
- Keep generation/capture upstream when possible; inspect output for scale, holes, lighting baked into textures, geometry cost and intended interactions.

**Self-check:** A scanned statue looks right but stops the player before they reach a doorway. Describe how you would check its visible shape, the invisible shape that blocks movement, and its cost to draw.
