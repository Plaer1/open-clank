# Comparing game saves and observed movement

Look at two saves where just one known game value changed. A changed byte gives you a place to investigate. A third save helps you check whether that byte really follows the value or happened to change alongside it.

- These are synthetic teaching fixtures, not recorded executions. Save pairs for trace-toy-v1:

| Pair | Known state | Hex bytes |
|---|---|---|
| A | 5 coins, room 2 | 54 52 01 05 00 02 09 AA |
| B | 261 coins, room 2 | 54 52 01 05 01 02 09 AB |
| C | 5 coins, room 3 | 54 52 01 05 00 03 09 AC |

- Both reports list the text speed=5. In report A the program reads speed 2 from its settings and moves from 0 to 2 in one second. Report B uses the same program, starting position, and time step. Only the setting changes, to 8, and the final position is 8. Compare H1 (the program uses the setting) with H2 (it ignores the setting and always moves 2).
- The archive includes a flattened marker.png image, saved information about an object's placement, and a reference to a missing animation. Extraction can recover files that are present. Reconstructing their original relationships needs more evidence.

**Self-check:** Which bytes might store coins and which might store the room? Describe a test that could distinguish competing explanations. Compare the two explanations for movement with the build reports. List what the archive contains and what you would have to guess to recreate the original source.
