The next person needs to know what failed, where to find the failing input and what to try next. Here is one handoff.

Goal: CSV import without network access. Parser A failed on a comma inside a quoted field; do not retry it without a relevant change. Exact input is in quoted.csv. Next: inspect parser B against that fixture. Retrieve the fixture before claiming a pass.
