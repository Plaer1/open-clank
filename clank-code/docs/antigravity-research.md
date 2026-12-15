# Google Antigravity research

Antigravity handles web research in its official runtime. Your main chat remains in Open Clank. Connecting requires a Linux Open Clank host, a Google account eligible for Antigravity, and the official `agy` executable on the service user's PATH. Each Open Clank account signs in separately.

1. Install [Antigravity CLI](https://antigravity.google/docs/getting-started) on the host.
2. Open a terminal as the OS user who runs Open Clank. Use the installation's Python, application directory (`clank-code/` in a checkout) and data-directory settings. For an installation using `OPEN_CLANK_DATA_DIR`, set it to the same directory as the server.
3. Run `python -m services.search.antigravity_profile connect USERNAME`, replacing `USERNAME` with your Open Clank username. Choose Google OAuth in the CLI. On the host desktop, press Enter at the browser prompt to use the system default, or type the executable name, such as `brave`. Open Clank passes the complete sign-in link to that browser. Follow the Google prompts, then return to the CLI. If the browser shows a code, enter it only in that terminal. If the browser does not open Google sign-in, quit the CLI and retry with `connect USERNAME --browser brave` or another installed browser. The flag applies to that invocation. An existing `BROWSER` executable preference also skips the prompt. Over SSH, open the entire link printed by the CLI and enter the authorization code there. Exit Antigravity when sign-in finishes. The command checks access to the model catalog before enabling research.
4. Select Google Antigravity for the searches you want in Open Clank's search settings.

To disable research for the account, run `python -m services.search.antigravity_profile disconnect USERNAME`. This retains the private CLI profile. To sign out of Google locally as well, open the profile with the connect command, use `/logout` inside Antigravity, then run disconnect.

The Linux profile is private to the account under the install's data directory. The bridge uses a separate home and disables access to the desktop Secret Service. It passes no existing Google account credentials to the CLI. Windows Credential Manager and Apple Keychain require a separate isolation mechanism before this login path can be enabled on those hosts.

[Google sign-in and remote terminal instructions](https://antigravity.google/docs/install?tab=cli) · [Google's supported subagent use](https://antigravity.google/docs/faq#can-i-use-third-party-software-such-as-claude-code-openclaw-or-opencode-with-my-antigravity-account)
