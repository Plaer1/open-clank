# Scope and factual reporting

A factual report says what the evidence supports and where it came from. In a fictional service incident, record the supplied observation separately from anything someone would still need to verify.

- Specify the owned target, permitted actions, data, limits, and stop condition before an experiment.
- Record minimal reproduction, actual result, expected result, affected version, and conservative impact. Keep secrets and unrelated data out.
- Use the responsible party's stated reporting process when appropriate; this exercise drafts a report and sends nothing.

**Fictional incident card — parser-crash-v1**

A tester reviewed TinyCounts-native 0.1, a parser that reads numeric fields. The record covers an isolated test harness using fabricated data. A harness is the small program used to exercise the component.

1. The tester checked the written contract. An empty numeric field should produce a handled validation error.
2. The tester reviewed two recorded attempts. Both ended with a fatal indexing error and produced no parsed result.

The record contains no source diagnosis or evidence of data access or effects outside the harness. A reviewer could inspect whether the parser validates a field before using its position.

**Try:** Draft a report from this fictional incident: scope/version, the two review steps, expected versus supplied result, unknown impact and a proposed next check. Attribute the evidence to the card; do not claim your own run.
