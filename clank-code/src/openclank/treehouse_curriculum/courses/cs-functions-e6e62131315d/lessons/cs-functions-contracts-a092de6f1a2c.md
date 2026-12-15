# Specify a function

A function contract tells callers which inputs they can supply and what results to expect. For a lookup in [8, 4], finding 4 at position 1 uses counting from zero. Missing values need a specified result too.

For `first_index(items, x)`, promise the position of the first match and return `None` when there is no match. The list keeps its original contents. A caller can therefore use both the result and the original list afterward.

A precondition describes what a caller must supply. A postcondition describes what must hold after a successful call. Write tests for those promises, including effects on the input and any specified errors.

**Try:** Specify first_index for empty input, duplicates, and absence; give one test for each.
