# Checking a box model after import

A mesh is the surface made from connected points. A texture is a picture applied to that surface. Imagine wrapping patterned paper around a box. A misplaced seam can spoil the pattern even when the box has the right dimensions.

- UVs map surface points to texture coordinates; seams and distortion are choices to inspect. Normals and tangents affect shading independently of the silhouette.
- Baking transfers a chosen property into a target representation, such as high-detail normal information onto a lower-detail mesh's UV map.
- Use a deliberately simple test asset: an asymmetric box with one marked face, a known size, one material and a short rotation animation. Asymmetry exposes flipped axes and orientation mistakes.
- An import check compares scale, orientation, UVs, material interpretation and animation. It does not rely on matching one flattering screenshot.

**Self-check:** Write a test for importing the box. Give its expected dimensions and describe how you would check orientation, texture placement, materials, and animation. Explain one shape problem that a normal map cannot fix.
