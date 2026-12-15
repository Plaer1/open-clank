# Measuring positions from different origins

A point's numbers depend on where you measure from. A handle may be one unit from a door's corner even while the whole door moves across the room. Local coordinates use the object's origin. World coordinates use the scene's origin.

- A mesh describes a surface with points (vertices) and shapes built from them, often triangles. The connections between the points are its topology. A normal points away from the surface. A tangent runs along it and helps interpret details with a direction, such as small ridges.
- A local point becomes world-space through an object transform, then view-space through the camera, then clip/screen coordinates through projection and viewport mapping.
- Example in one dimension: local x=2 plus object translation 5 gives world x=7. A camera at world x=3 sees relative x=4 before projection.
- Perspective changes apparent size with depth; orthographic projection preserves parallelism and equal projected size for equal objects at different depths under the same orientation.

**Self-check:** A point starts at (1,2) in its object's coordinates. Move the object by (3,0), then find where the point appears relative to a camera at (1,1). Ignore rotation. Explain why a light direction measured in world space and a position measured in screen pixels cannot simply be added.
