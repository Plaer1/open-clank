# Connect a native app to a paired browser

In **Settings → Devices**, expand **Connected apps** on the chosen browser and select **Pair an app**. Enter the code in the app within two minutes. Refresh the panel. Compare the account, browser, matching code and SHA-256 fingerprint of the app key. Treat the app name as self-reported. Approve in the app, in Open Clank and locally on the paired Gribble device. All three approvals must arrive before expiry.

The app can control the browser, including signed-in pages, while browser access is enabled. Alarm commands and permission changes are outside its role. **Revoke access** under that app invalidates its session and cancels outstanding requests. An action already taken may still have effects.

## Native app protocol

Use a separate P-256 signing key and the [Gribble request proof](gribble-protocol.md). Sign the exact pairing origin and each full path under `/api/devices/v1/controller/`. Keep the key in protected device storage. Send signed JSON POST requests. Treat a different origin as a different pairing. Keep codes, sessions and page data out of logs.

1. `claim` takes `{code,label}` and returns `{controller,challenge,expires,account,device,binding,fingerprint}`. Display the challenge and local key fingerprint to the user. The label must contain 1–80 printable characters.
2. After approval in the app, send `confirm` with `{controller,challenge}`. Wait for account and Gribble approval.
3. `hello` takes `{controller}`. HTTP 409 means approval is pending. Success returns `{session,expires,binding,policy,capabilities}`. Each hello replaces the previous session. Renew before its 15-minute expiry.
4. `send` takes `{controller,session,id,policy,method,params}`. Use an advertised tabs, page or downloads method and the current policy number. Assign a fresh opaque ID of 1–128 ASCII letters, digits, underscores or hyphens. Persist it before sending.
5. `status` and `cancel` take `{controller,session,id}`. All three command operations return the Gribble response envelope with the original ID. Check status after a lost reply. A repeated ID with the same policy, method and parameters returns the recorded state within the deduplication window. Never repeat an uncertain action with a fresh ID. The relay retains results for two minutes and deduplication records for 24 hours.
6. `revoke` takes `{controller,session}` and returns `{ok:true}`. Pair again to reconnect.

## Paired browser approval

The browser uses its device key and current device session. Fetch `pending` with `{binding,session}` on demand. The response contains `controllers`, an array of `{controller,label,fingerprint,challenge,expires}`. Display details in native UI. On a local decision send `approve` with `{binding,session,controller,challenge,allow}`. The boolean decision applies to that pending request once. Denial invalidates the invitation. Success returns `{ok:true}`.
