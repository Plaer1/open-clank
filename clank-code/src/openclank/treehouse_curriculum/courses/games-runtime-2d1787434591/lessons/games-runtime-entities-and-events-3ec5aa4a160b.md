# Remembering game state and handling events

A door's saved state might say “open.” An event says something happened, such as “the switch was pressed.” Loading the door later needs its current state, even if the press happened long ago.

- An entity is an identity in the game. Components describe aspects such as position or health; systems operate on selected aspects. A scene tree also expresses hierarchy and lifetime.
- State answers “what is true now?” An event answers “what happened?” Keep `door_open=true` as state; emit `door_opened` once for sound or animation.
- Choose a single owner for a state change. Two listeners each subtracting damage can apply one hit twice.
- Save lasting facts, such as whether the door is open, along with a file version. Recreate temporary effects when you load. Saving a memory address or the sound playing at that instant will not tell the game whether opening the door used a key.

**Self-check:** Sketch or list a door and a switch as entities and describe the components each needs. What facts should a saved game remember so loading it does not spend the key a second time?
