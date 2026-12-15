# Mode is a request, not permission

Agent mode lets the assistant request tools to work on a task. Before relying on a file change, check whether the tool was available, the action was permitted and the file actually changed.

- Agent mode can request actions through available tools. It cannot grant itself filesystem, account or tool permissions.
- Read the result and scope of each action; a confident final sentence is not a write receipt.

**Practice example**

C9 is in Agent mode. The request is `Save Review.md in R`. Resource R is read-only; writable resource P is separate. The write result is `denied`; the assistant says `Done`.

Keep the work as a draft, choose an authorized destination, and inspect a successful save/readback if performing it later.
