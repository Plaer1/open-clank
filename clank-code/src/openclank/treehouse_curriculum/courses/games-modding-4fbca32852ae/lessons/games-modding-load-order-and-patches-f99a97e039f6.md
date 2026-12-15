# Testing the order in which mods load

If two mods change the same setting, you need to know which value survives. Write down the initial value and apply each file in order. A patch can then say exactly what combined result it expects.

- When two mods replace the same value, check how this particular game resolves the conflict. Some games use whichever change loads last.
- For this example, the last file loaded sets the final value. Start with speed 2. Mod A sets it to 3 and mod B sets it to 5, so loading A then B gives 5. A separate patch loaded after both can set the speed to 4.
- A dependency says which other mod must be present. Load order says whose changes happen first. Ordering two conflicting changes may still give the wrong result. Report a cycle when A needs B first and B also needs A first.
- Check the item or operation each package changes. Two packages with different filenames can still overwrite the same item.

**Self-check:** Starting with the base speed, list the final speed after loading B then A. Repeat for A, B, then the patch. Say which mods the patch should declare as dependencies and what message would help if one were missing.
