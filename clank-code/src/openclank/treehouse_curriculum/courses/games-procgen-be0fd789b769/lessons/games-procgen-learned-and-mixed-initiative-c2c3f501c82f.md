# Testing generated scenery in the game

A generated staircase can look climbable while having steps too high for the character. Inspect the dimensions, walk the actual player character up it, and decide which visual features to keep.

- Learned generators infer patterns from examples; rule-based generators encode explicit procedures. Hybrid tools can propose with a model and validate with rules.
- N-gram/Markov methods model local transitions; VAE, GAN, diffusion and transformer families offer different generation mechanisms. Their canonical explanations live in AI.
- A generator can suggest a room, item description, quest or motion. Test affordances: can the player climb it, equip it, finish it or interrupt it?
- In a mixed-initiative tool the person and generator both take part. The creator sets limits, reviews suggestions, and revises them. Keep examples of rejected results so the review shows where the tool struggled.
- Check distribution across player abilities and content categories; a model's repeated pattern can create inaccessible or unfair outcomes.

**Self-check:** A generated picture shows stairs with uneven step heights. Describe one measurement, one test using the player character, and one decision an artist or designer should make. You can answer from the example without generating an image.
