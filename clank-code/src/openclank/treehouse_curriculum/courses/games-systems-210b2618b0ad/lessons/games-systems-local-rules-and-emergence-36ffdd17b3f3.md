# Updating neighboring cells on a line and a ring

Draw five boxes in a row. A 1 marks a lit cell and a 0 marks an unlit cell. Copy the row before updating it so every box sees the same old neighbors. Joining the ends into a ring changes who counts as a neighbor.

Number the boxes 0 through 4 and begin with 10000. For each box, inspect its two old neighbors. Write 1 in the new row if either neighbor was 1. Otherwise write 0.

On a ring, the last and first boxes are neighbors. On a line, count a missing neighbor as 0. For a third experiment, use the ring but set box 2 to 0 after every complete update.

**Self-check:** Draw the next two rows for the ring, then for the line. Repeat for the ring that resets cell 2. Why would updating cells one at a time in the same row, or changing what happens at the ends, change the rule?
