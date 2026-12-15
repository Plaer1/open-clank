# Giving a character a goal and a route

A non-player character needs both a goal and a way to get there. A guard may decide to chase the player, find a route through the rooms, and still need to steer around a moving crate.

- A state machine changes modes by explicit conditions: Patrol → Chase when a target is seen; Chase → Search when sight is lost.
- A behavior tree checks conditions to choose among actions. A utility system scores actions and compares their scores. A goal-oriented planner looks for a sequence of actions that reaches a chosen condition. Each approach can use rules written by the designer.
- Perception updates what an NPC knows. Navigation finds a route; steering follows it while avoiding local obstacles. These are different failure points.
- Some character systems store observations and goals in shared data called a blackboard. If a guard loses sight of the player, keep the last position the guard actually saw until it has new information.

**Self-check:** Make a table with three modes for a non-player character. Say what makes it enter and leave each mode. If it picks a reachable goal but keeps bumping into a moving crate, which part of its movement would you investigate?
