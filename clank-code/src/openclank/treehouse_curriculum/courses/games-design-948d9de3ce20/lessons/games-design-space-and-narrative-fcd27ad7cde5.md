# Mapping rooms and story choices

A map can describe choices before anyone draws the scenery. Use circles for rooms and lines for passages. A story flag remembers a fact, such as whether the player has met the guard, so the same doorway can lead to a different conversation.

- Use plain boxes to lay out the room before adding detail. Mark the entrance, exit, a recognizable landmark, an optional route, and what the player can see from each spot.
- Metrics connect rules to space: at 2 tiles per turn, a 6-tile corridor costs 3 turns if movement is unobstructed.
- A narrative branch is also state: `has_key` can change dialogue and open a door. Store the choice that matters; do not infer it from which line is currently visible.
- Spatial gates, story gates and onboarding cues should communicate their conditions.

**Self-check:** Draw or list five locations and the passages between them. Name one story fact the game remembers. Give a route to the exit and the condition that opens an optional branch.
