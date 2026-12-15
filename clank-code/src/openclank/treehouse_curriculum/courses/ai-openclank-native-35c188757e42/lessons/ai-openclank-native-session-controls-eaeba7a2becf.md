# Recover a native session without overwriting newer work

Before restoring a session, check the owner, current revision and whether work is still running. A conversation and a file can each have their own newer changes, so identify exactly what a restore would affect.

- Native session state, conversation revisions and filesystem versions are different scopes. Inspect owner, current revision and busy state before a session operation.

**Practice example**

native session N's inspected revision is 7; current revision is 9 and busy. Disk file D has a newer saved version than the session's remembered snapshot. A stale control request against revision 7 is rejected.

Reload N's current state before choosing a permitted session action. A session fork or rewind is not a filesystem restore and does not justify replacing newer D.
