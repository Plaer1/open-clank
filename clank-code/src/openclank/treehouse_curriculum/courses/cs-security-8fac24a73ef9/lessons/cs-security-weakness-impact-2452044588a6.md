# Weakness, vulnerability, consequence

A weakness is a design or implementation problem. An impact is a consequence, such as loss of access to a file. One recorded symptom can suggest a weakness while leaving its wider consequences unknown.

- A weakness is a failure pattern; a vulnerability is a concrete exploitable instance under relevant conditions. Impact describes what can happen.
- Untrusted data becoming query/command syntax is injection; a data/control boundary failed.
- A crash demonstrates a failure. It does not alone establish arbitrary code execution or the reachable attack path.

**Fictional incident card — parser-crash-v1**

A tester reviewed TinyCounts-native 0.1, a parser that reads numeric fields. The record covers an isolated test harness using fabricated data. A harness is the small program used to exercise the component.

1. The tester checked the written contract. An empty numeric field should produce a handled validation error.
2. The tester reviewed two recorded attempts. Both ended with a fatal indexing error and produced no parsed result.

The record contains no source diagnosis or evidence of data access or effects outside the harness. A reviewer could inspect whether the parser validates a field before using its position.

**Try:** From the supplied fictional incident, report one supplied observation, one suspected weakness and one unproven impact. Do not claim you reproduced it.
