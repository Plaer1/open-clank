# Rules for generating paths and rooms

A generator builds game content by following instructions. Splitting a rectangle creates room-sized areas. Moving a digger one square at a time produces connected footprints. The instructions you choose determine what comes naturally.

- Binary space partitioning divides a region and can connect rooms across splits. A digger agent grows paths by local actions; a cellular automaton updates a grid from neighborhood rules.
- A grammar rewrites symbols. With A→AB and B→A, simultaneous steps from A give AB then ABA. Interpret symbols as rooms, branches, notes or actions after defining their meaning.
- An L-system grows a pattern by repeatedly replacing symbols with new strings. A graph grammar can replace parts of a network, changing which rooms connect. Set a maximum size or number of replacements so growth stops.
- Content may be terrain, plants, items, quests, music or motion. Each needs its own validity test.

**Self-check:** Apply the replacement rule once more to ABA. Then choose one way to build a dungeon: split rooms, move a digger, or update neighboring cells. Name one feature your method tends to control and one you would still need to check.
