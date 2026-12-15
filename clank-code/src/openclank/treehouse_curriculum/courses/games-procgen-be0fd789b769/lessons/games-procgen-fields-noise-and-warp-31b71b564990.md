# Generating height and placement maps

A field assigns a value to each place on a map. Imagine looking up the height under each tree. Another field can store whether trees are allowed there, so you can clear the road without flattening the land.

- A scalar field can store height, density or a mask; a vector field stores a direction. A signed distance field encodes signed distance to a boundary under its chosen convention.
- Value noise blends nearby stored values. Gradient noise blends contributions from nearby slopes. Simplex methods arrange their sample points differently. Cellular or Worley noise uses distances to scattered points. A Voronoi region contains all the places whose nearest point is the same one.
- Combine broad hills with smaller details using `h(x)=n(x)+0.5n(2x)`. The second sample varies twice as fast but has half the weight. The factor that changes frequency between layers is called lacunarity. The factor that changes amplitude is called gain. Other methods shape the values into ridges or shift the lookup positions to bend the pattern (domain warping).
- Once the terrain looks plausible, place the player on it and check which paths they can actually travel.

**Self-check:** Use n(x)=0.2 and n(2x)=−0.4 to calculate h. Describe how a separate placement map could keep trees off the road while leaving the terrain generator unchanged.
