# Sign-in for a self-hosted Open Clank

Set up the first Open Clank account on a private connection. Keep its password and any configured authenticator available. For remote use through Cloudflare, start with Cloudflare Access and Open Clank’s local sign-in. Add native Google sign-in if people want another way to sign into accounts they already have.

| Setup | What people do |
|---|---|
| Neither | Sign in to Open Clank with their local account and any required two-factor code. |
| Cloudflare Access | Pass Cloudflare’s access policy, then sign in to Open Clank locally. |
| Native Google sign-in | Sign in to Open Clank with the linked Google account or use local sign-in. |
| Both | Pass Cloudflare’s access policy, then choose linked Google or local sign-in in Open Clank. |

Cloudflare controls who can reach the service. Open Clank accounts still own workspaces, permissions and sessions. Native Google sign-in links to an existing Open Clank account. Your model-provider and mailbox connections each have their own sign-in.

## Put Cloudflare Access in front

1. Keep Open Clank on loopback when `cloudflared` runs on the same host. This example uses `http://127.0.0.1:7777`. Keep the app port private and use `SECURE_COOKIES=true` for the HTTPS entrypoint.
2. In Cloudflare Zero Trust, open **Access controls → Applications**. Add a **Self-hosted** application for the whole hostname, such as `clank.example.com`. Add an **Allow** policy for the people who need access. Choose the available identity provider for that app. Create the policy before publishing the Tunnel route. [Cloudflare self-hosted application guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/).
3. In **Networking → Tunnels**, create or select a tunnel and enroll `cloudflared` on the host. Under **Routes**, add a **Published application** for the same hostname and set the service URL to your private Open Clank listener. Keep the Tunnel credential private. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/).
4. Edit the Access application and copy its **Application Audience (AUD) Tag** from **Additional settings**. Set both values in the Open Clank server environment and restart. The issuer is the Cloudflare team domain. [Cloudflare JWT validation and AUD tag](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

```dotenv
OPEN_CLANK_CLOUDFLARE_ACCESS_ISSUER=https://your-team.cloudflareaccess.com
OPEN_CLANK_CLOUDFLARE_ACCESS_AUDIENCE=your_access_application_aud_tag
```

Open Clank checks Cloudflare’s signed application assertion. Both values are required. A partial or malformed pair prevents startup. The check covers browser and API requests, including sign-in, callbacks and health checks. Use the Access hostname for normal browser visits. A LAN or localhost browser without an assertion receives HTTP 403. Existing authenticated local system requests retain their own narrow exceptions. For an integration, the Access assertion opens the edge gate and the Open Clank API credential still authorizes the request.

In a private browser window, confirm the hostname shows the Cloudflare gate, then Open Clank sign-in. Check that a disallowed Cloudflare account is stopped, a fresh Open Clank session is required after Access, and a direct request to the origin health endpoint without an assertion receives HTTP 403.

### Use Google at the Cloudflare gate

If you choose Google as the Access identity provider, create a Google **Web application** OAuth client for Cloudflare. Register `https://your-team.cloudflareaccess.com/cdn-cgi/access/callback` as its authorized redirect URI. Add the client ID and secret under **Zero Trust → Integrations → Identity providers → Google**. Select Google for the Access application and test with an account allowed by its policy. Keep these credentials in Cloudflare. [Cloudflare’s Google identity provider setup](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/).

## Add native Google sign-in

1. Use the final private or proxied HTTPS URL for Open Clank. In Google Auth Platform, complete **Branding** and choose the intended **Audience**. Create a separate OAuth client under **Clients → Create client → Web application**. When Google prompts for test users, add the accounts you will use to qualify sign-in. [Google app audience](https://support.google.com/cloud/answer/15549945?hl=en) · [Google OAuth clients](https://support.google.com/cloud/answer/15549257?hl=en).
2. Register your exact Open Clank callback as an **Authorized redirect URI**. Match the scheme, hostname, path and trailing slash shown below. Keep the client secret in the Open Clank server environment. [Google redirect URI rules](https://developers.google.com/identity/protocols/oauth2/web-server#redirect-uri-validation).
3. Set all three values and restart Open Clank. Set `SECURE_COOKIES=true` for the HTTPS entrypoint.

```dotenv
OPEN_CLANK_GOOGLE_OIDC_CLIENT_ID=your_open_clank_web_client_id
OPEN_CLANK_GOOGLE_OIDC_CLIENT_SECRET=your_open_clank_web_client_secret
OPEN_CLANK_GOOGLE_OIDC_REDIRECT_URI=https://clank.example.com/api/auth/google/callback
```

4. On the configured HTTPS origin, sign in with your existing Open Clank account. Open **Settings → Account** and find **Google sign-in** below **Two-Factor Authentication**. Confirm your Open Clank password and enter an authenticator code or an unused Open Clank backup code if you use two-factor authentication, then link your Google account.
5. Sign out of Open Clank and try **Sign in with Google** on the same origin. Confirm it opens the same account and accepts an authenticator code or an unused Open Clank backup code when two-factor authentication is enabled. Try the local password too.

When using both systems, keep the Open Clank Google callback inside the Access application. Start the test from the public HTTPS origin with a valid Cloudflare session. Use the Open Clank OAuth client for the app callback and the Cloudflare OAuth client for the Cloudflare callback.

## Recover access

- If Google sign-in fails, use your Open Clank password and your existing second factor. If you lost your authenticator, use an unused backup code saved when you set up two-factor authentication. Each backup code works once. If the Google button is missing, check that all three settings are present, secure cookies are enabled, HTTPS is recognized by Open Clank, and the browser is on the configured origin. For `redirect_uri_mismatch`, compare the configured callback with Google’s registered URI and restart after correcting the server setting. To turn off native Google sign-in, remove all three Google variables and restart. To unlink an account, open **Google sign-in** in Account and confirm your password and second factor if enabled.
- If Cloudflare blocks the hostname before Open Clank loads, check the Tunnel route, the Access application hostname and the Allow policy. If Open Clank refuses the forwarded assertion, check the team issuer and the app’s AUD tag. Recreating the Access application changes its AUD tag.
- If you must remove the edge check to recover, first keep the origin private and remove or pause public ingress. Remove both Cloudflare variables, restart Open Clank, and use the local password and any two-factor code through a private connection. Restore the Access policy and assertion settings before reopening public ingress.
