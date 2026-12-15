# Bound an agent loop

Suppose three notes give different dates for a meeting. A fixed workflow could read all three in order every time. An agent can read one note and use what it finds to decide which note to check next. Give it a limit and a way to report that the dates still disagree.

- A useful loop has an objective, allowed actions, stopping conditions and checks. Repeated actions are not automatically progress.

Toy loop: inspect three notes, extract conflicting dates, compare sources, stop with a supported date or an explicit unresolved conflict. Do not keep searching merely to avoid saying uncertain.
