# Using earlier pictures to draw a frame

Optional practice.

Some renderers use earlier pictures to help draw the next one. Imagine a character stepping aside to reveal a sign. The old picture has no text for the part that was hidden, so reusing it there can leave a smear.

- Antialiasing estimates pixel coverage to reduce jagged sampling; upscaling reconstructs a higher-resolution image from fewer rendered samples. Denoising estimates a less noisy image from noisy measurements.
- Temporal methods reuse previous samples with motion/depth checks. Generated frames estimate intermediate images; they do not add authoritative simulation or input steps.
- Case: at t0 a moving foreground square covers pixel P. At t1 it moves right and exposes P's background. Old P contains the square, not the newly exposed surface.
- Visible buffer contains a wall and the near side of a character. A reflective surface would need an object behind the camera that is absent from that buffer.

**Self-check:** For each of the five techniques, list what goes in and what comes out. Describe what happens when a newly visible surface was hidden or outside the previous frame. Does displaying 120 frames establish that the game processed 120 authoritative input and simulation steps? Explain.
