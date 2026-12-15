# Comparing maps made by a generator

To compare generated maps, decide what a usable map must do first. Discard a map with an unreachable exit if reaching the exit is required. Then compare the surviving maps on length or the number of choices along the way.

- A constructive generator lays out one map directly. A search-based generator makes possible maps and scores them. A constraint solver looks for an arrangement that satisfies stated rules. A generator can use all three approaches in different stages.
- Separate validity from quality. A disconnected map is invalid under a reachability rule even if a visual score is high.
- Compare several seeds for quality, diversity and controllability. Expressive range describes what kinds of outputs occur, including gaps and concentrations.
- A quality-diversity search keeps several useful but different maps. To measure novelty, choose what counts as a difference, such as a change in the branch count or the route through the rooms.
- A map made while the game is running has to fit the player's time and memory limits. Keep a usable fallback. Maps made ahead of time can take longer to produce and can be reviewed by a person.

**Self-check:** Map A has a reachable exit, an 8-step route, and 1 branch. B has an unreachable exit, a reported length of 2, and 5 branches. C has a reachable exit, a 12-step route, and 4 branches. Which map would you use for a short route? Which for more choices along the way? Name something the measurements leave out.
