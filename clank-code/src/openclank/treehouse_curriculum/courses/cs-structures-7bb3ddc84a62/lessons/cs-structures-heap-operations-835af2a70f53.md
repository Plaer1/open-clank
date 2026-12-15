# Change a heap and trace its tree

A min-heap is a tree where each parent is at most as large as either child. If the last position receives a value smaller than its parent, swap those two values. Repeat until the new value fits.

- A zero-based binary heap stores root at index 0. The children of i are at 2i+1 and 2i+2 when present, parent is floor((i−1)/2) for i>0.
- A min-heap has parent≤child. Insert by appending then swapping with a larger parent. Remove-min by saving root, moving last item to root, then swapping with its smaller child until order holds; choose left on an equal-child tie.
- Start `[1,4,2,8,5]`. Preorder visits root, left subtree, right subtree.

**Try:** Insert 0, showing each swap. Then remove-min from that resulting heap, showing comparisons/swaps and removed value. Give the final array, its preorder and every parent-order check. Explain why neither heap array nor preorder must be sorted, and how a BST's left/right rule differs.
