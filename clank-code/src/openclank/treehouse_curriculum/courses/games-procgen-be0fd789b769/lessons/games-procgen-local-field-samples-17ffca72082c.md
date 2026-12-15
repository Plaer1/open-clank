# Calculating map values from endpoints and slopes

Optional practice.

Here x is a position along a short line, from 0 at its left end to 1 at its right end. One method blends the values stored at the ends. The other starts from a slope at each end and blends what those slopes predict at x.

The left and right endpoint values are v0=0 and v1=1. To find the value in between, give the left value weight (1−x) and the right value weight x. This gives V(x)=(1−x)v0+xv1.

Now use the endpoint slopes g0=+1 and g1=−1. Their contributions at x are d0=x and d1=1−x. Blend them with the same weights: G(x)=(1−x)d0+x·d1. This exercise uses a straight-line blend to keep the arithmetic small. Production Perlin noise uses a different blend.

On a separate 3×3 map, reserve the entire middle column (x=1) for a road. Make a placement mask: write 0 wherever placement is forbidden and 1 elsewhere. Count positions from the upper left.

**Self-check:** Calculate V and G at x=0, 1/4, 1/2, and 1. Write the three rows of the placement mask. Explain why permission to place an object does not tell you whether the player can walk there.
