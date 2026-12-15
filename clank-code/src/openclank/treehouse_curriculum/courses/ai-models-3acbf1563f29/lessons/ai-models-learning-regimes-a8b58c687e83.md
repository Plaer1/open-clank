# Identify where the learning signal comes from

A learning signal tells a training process how its prediction differed from a target or how an action scored. Find who or what supplied that signal in each of the examples below.

| Example | Where the signal comes from |
| --- | --- |
| Labeled examples 1 → A and 2 → B | A label supplies the expected answer. This is supervised learning. |
| Points [0, 1, 9, 10] with fixed centers 0 and 10 | Assign each point to its nearer center. The group comes from the distances. The exercise provides no class labels. |
| Action L has reward 0 and action R has reward 1 | The reward gives feedback about an action. |
| Sequence [a, b, c] | Use [a, b] as input and c as the expected next item. The sequence supplies its own target, a form of self-supervised learning. |
| An instruction says “answer in French” | The instruction changes what the model reads for this answer. No weight update is recorded. |
| A fine-tuning record says changed weights were saved as checkpoint Q2 | The saved weights are evidence of a training update. |

For the second grouping, move the point at 1 to 6 and calculate its distance to each center again. For the changed-answer example, remove the saved-weight record. Which conclusions can you still draw from seeing a different answer?
