# Light, color, and surface roughness

A material tells the renderer how a surface reacts to light. A rough stone spreads a highlight over a wider area than a polished stone. Changing how light falls across the surface can suggest small bumps even if its outline stays square.

- A material describes how a surface responds to light. Metallic/roughness models separate base color, roughness and metallic behavior; a normal map changes the shading normal, not the mesh silhouette.
- Direct light reaches the surface from the light source. Indirect light has already interacted with another surface. A shadow depends on whether something blocks the light. Dark paint stays dark even when the light moves.
- A color texture stores the appearance of a surface. A roughness texture stores numbers that control the spread of highlights, and a normal texture stores directions. Applying a curve intended for colors would change those numbers or directions.
- Calculate lighting using values proportional to light intensity, then encode the result for display. Gamut is the range of colors the display can show. A high-dynamic-range (HDR) image can also contain brightness values beyond the display's range. Tone mapping chooses how to fit them.

**Self-check:** A rock has detailed bumps in its normal map, a square outline, and too much shine. What would you inspect for each problem? Explain why a roughness texture needs different handling from an image of the rock’s color.
