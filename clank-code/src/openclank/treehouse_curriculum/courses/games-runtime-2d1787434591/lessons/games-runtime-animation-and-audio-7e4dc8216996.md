# Coordinating game actions, movement, and sound

When a character lands a hit, the game records the result. The animation and sound help the player notice it. Decide which part moves the character so the same step cannot accidentally move them twice.

- A character's skeleton defines its joints. Skinning lets the surface follow those joints. A clip records movement over time. Blending combines movements, such as easing from a walk into a run. Inverse kinematics works backward from a target, such as placing a hand on a handle, to find a suitable joint pose.
- Root motion moves through the animation; a controller can instead own movement. Decide who owns displacement before combining them.
- Trigger sound and animation from a single gameplay event. Route voice, effects and music through separate buses so one preference need not mute everything.
- The emitter is where a sound comes from. The listener represents where the player hears it. Attenuation makes the sound quieter with distance. Adaptive music changes with the game state. Provide captions and visible cues for essential information.

**Self-check:** Follow one hit from the game rule that records it to the animation and sound the player notices. Say which part moves the character and give a cue someone could notice with sound off. How would you avoid playing the hit sound twice when replaying a corrected game step?
