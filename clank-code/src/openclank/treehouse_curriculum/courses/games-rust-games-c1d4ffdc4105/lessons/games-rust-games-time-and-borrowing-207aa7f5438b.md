# Changing player movement and resetting state

Borrowing lets a function use a value without taking ownership of it. Moving a player requires permission to change its position. Drawing the player only needs to read it. List what each system reads and changes.

- Rust calls access for reading a shared borrow. Changing a value requires mutable access with limits on who else can use the same value. Bevy also checks which data each system says it needs to read or change.
- Two queries that both change positions can select the same player even when the variables have different names. Use filters that select separate groups of entities, or make the changes in one query.
- Multiplying speed by elapsed time keeps the travel distance consistent. With a slow frame rate, the character can still jump from one side of a narrow target to the other between checks. A fixed update interval or a check along the whole movement path can help catch that case.
- Reset must restore both position and `won`; resetting only appearance leaves stale game state.

**Self-check:** Set speed to 90 and repeat the same path. Explain what happens if restarting restores the player’s position but leaves `won=true`. Describe a test that would catch this mistake.
