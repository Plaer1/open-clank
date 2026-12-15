# Identify whose credential is used

A single chat may involve several accounts. Before signing out or revoking access, trace the selected model to the connection that supplies its credential. That tells you which account controls future requests.

**Practice example**

learner-a is logged into Open Clank. Cedar uses learner-a's provider credential. A local server uses the configured local endpoint; this fictional endpoint is explicitly owned and administered by learner-a. That ownership is a supplied fact, not inferred from the Open Clank login. Shared route S7 uses teacher-b's source credential. Open Clank logout leaves Cedar's provider credential active. Revoking Cedar's credential leaves the Open Clank application session active.

Choose the control for the relationship you intend to end. Shared use does not transfer the owner's credential to the recipient or grant access to their files.
