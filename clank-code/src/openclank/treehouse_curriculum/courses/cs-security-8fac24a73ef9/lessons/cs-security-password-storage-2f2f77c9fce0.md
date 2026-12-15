# Make offline guessing expensive

When a service checks a password, it can recompute a stored verifier from the attempted password and a per-account salt. A salt is an additional value stored with the verifier. Different salts make the same password produce different verifier inputs.

A service can store the salt and a password-derived value and verify a login by recomputing that value. It can do this without retaining a readable or recoverable password. Unique salts keep an attacker from doing the same precomputation once for every account. A pepper, when used, is a separate secret.

A memory-hard password hash needs substantial memory for each guess. This increases the cost of guessing after stored values are exposed. A commonly chosen password can still be guessed early.

**Try:** Two accounts use the same weak password. Explain what unique salts change and what they do not change.
