# Gribble pairing protocol v1

## Same-computer desktop browser

Install Gribble and its companion `gribble-mcp` on the Host computer. Place the helper in `~/.local/bin` or set `OPEN_CLANK_GRIBBLE_MCP` to the absolute executable path before starting Open Clank. Use the same OS account.

1. In Gribble open **Local browser control** and allow local connection requests.
2. Sign in as an administrator through the direct localhost Open Clank UI. In a saved chat choose **Choose a device → Gribble · MCP**.
3. Approve the session in Gribble when the first action arrives. Check the selected profile first. **Pause** suspends control. **Abort and revoke access** ends it. Disconnect in the chat before switching.
4. If the helper times out after ten idle minutes, reconnect. Check the page before retrying an interrupted action.

The Host launches a private MCP client over stdio. The helper advertises the browser methods below. HTTPS phone grants and third-party controllers cannot select the local helper. Legacy desktop pairings should be revoked.

## Android transport

Revision 1.1 allows https://openclank.dev and its valid HTTPS subdomains, including https://ada.openclank.dev. Pin the exact selected origin throughout enrollment, session and delivery. Reject trailing dots, nondefault ports, credentials and redirects. A sibling host requires independent pairing. Use the selected canonical origin on line three of the proof. Native clients use HTTPS POST /api/devices/v1/{operation} with application/json, no redirects, cookies, Origin, query or ambient authentication. Web account actions use a separate authenticated same-origin UI. UTF-8 object, no duplicate keys or floats. Max body 128 KiB. Times are Unix milliseconds. IDs are opaque ASCII URL-safe tokens.

## Open Clank Companion

[Pair a phone and manage access](android-companion.md)

1. Sign in to the intended HTTPS instance on openclank.dev or one of its subdomains. Open **Settings → Devices → Pair a device**.
2. In Companion tap **Scan pairing code**. Review the site and tap **Review connection**. Manual site and code entry also works.
3. Check the site, account and six-digit number. Confirm on both screens within two minutes.
4. Turn on the phone actions you want. Keep Companion open and unlocked or start **Allow while locked**. In a saved chat, open **+ → Choose a device → Use device**. After changing permissions, refresh and reselect the phone.
5. To disconnect, tap **Disconnect and revoke** or revoke in Settings. **Forget on this phone** only clears local access.

Companion follows Android light or dark mode before pairing. After pairing it checks the account appearance at connection and about once a minute while open. The signed `/api/devices/v1/appearance` request accepts only the companion binding and session. It returns a preset, color roles and basic effect settings. Background patterns are static mobile interpretations.

The QR contains three newline-separated fields, `openclank-pair-v1`, the exact site origin and a single-use code. The signed-in account owns the request. The phone signs with its own Android Keystore key. No account password or login cookie travels in the QR.

The host still requires the browser tools account privilege. Platform `android-companion` has no browser grant. Each action needs local permission. Battery level and charging state use `phone.status`. `timer.open` asks Clock to show a timer of 1 to 86400 seconds. Check Clock for the actual timer. Settings panels and Termux open on the phone. Return to Companion to receive further requests.

Use **Share phone storage** or **Share via Android folder picker** to allow browsing and downloads. Creating files needs a separate switch. Find the folder in **Files → Locations → Phone files**. File content stays outside the chat tools.

Enable **Manage Companion alarms** after allowing notifications and exact alarms. These alarms belong to Companion, separate from Clock. Existing alarms remain on the phone after disconnect. Use **My alarms** to check or remove them. **Open Linux Terminal** launches the Android VM app. **Read disk, memory and uptime** returns Android reports only, without root.

### Allow while locked

In Companion, tap **Allow while locked** to keep your current grants available for alarms, battery, diagnostics and transfers in a folder you shared. Android can delay delivery during deep sleep. Opening apps, Clock timers, screen capture and root checks require an unlocked phone. Use **Stop background access** or the notification’s **Stop** action. Restart access after a reboot, app update or process shutdown.

### Companion screen

Start **Share screen** on the unlocked phone and approve Android capture. Open **Settings → Devices → View screen** on the paired account. Live viewing runs at up to one frame per second for ten minutes. Stop from the phone notification. A last frame may remain for five seconds if disconnected.

Sign in to the paired site in the phone browser first. Tap **Buddy → Explain this** with **Buddy screenshot** enabled in Android Accessibility, or share a system screenshot to **Explain this**. Drag a box, move or resize it, then tap **Explain area**. Only the crop is sent. This does not start live sharing.

For text, select **Explain this** from the text selection or Share menu. Review up to 2,000 characters and tap **Explain text**. This skips screenshot capture and OCR. Both routes open a one-use link valid for 90 seconds. A new login cannot redeem it. Review the text in your browser before starting a Buddy chat.

The host reads text locally with Tesseract on Linux, Vision on macOS or Windows OCR. Keep capture and browser requests on the same server process. Screenshots stay out of the model request. Protected windows may appear blank.

## Pair Gribble on Android

1. Sign in on the intended site. Open **Settings → Devices → Pair a device**. In Gribble, open **Open Clank devices** and enter the site and code within two minutes.
2. Check the site, account and matching challenge. Approve on both sides. Browser control starts enabled and can act on signed-in pages. Change access on the paired device. Android alarms start disabled.
3. In a saved chat open **Choose a device**. Select **Use device** or **Choose a tab**. Use Chat for observation or Agent for actions. Keep the browser open for page actions. Android page inspection, clicking and typing require a compatible WebView with isolated scripting. Native Hub tabs are unavailable on Android. Re-select after permission changes.
4. To disconnect permanently, revoke the device in Settings or locally. Pair again to reconnect. Revocation cannot undo completed actions.

See [connected apps](gribble-controllers.md) for separately approved native clients.

## Request proof

Headers X-Gribble-Key (base64url SPKI DER public key), X-Gribble-Time (decimal), X-Gribble-Nonce (16 random bytes base64url), X-Gribble-Signature (base64url ASN.1 DER ECDSA P-256 SHA256). No padding. Sign these lines joined by LF without final newline, replacing placeholders. Hash exact body bytes. Verify clock within 60 s and consume nonce atomically per key for at least 121 s.

    gribble-v1
    POST
    https://openclank.dev
    /api/devices/v1/{operation}
    {time}
    {nonce}
    {lowercase SHA256 hex of body}

## Lifecycle

Web user requests a 120 s one-time code. Native claim {code,label,platform} where platform is android returns {binding,challenge,account,expires}. Display account and challenge on both ends. Native confirm {binding,challenge} after local approval and authenticated account approval in either order. Both bind the claimed key. Browser access starts on, alarms off. hello {binding,policy,browser,alarms,capabilities} returns {session,expires} or HTTP 409 while pending. policy starts at 1, increases on each local grant change. capabilities is a string array of supported methods. Repeat hello to update grants or rotate a 15 minute proof-bound session. Reject stale revisions and conflicting grants. Revoke locally via revoke {binding,session} or through authenticated account UI. Fresh pairing after revocation.

Other native bodies contain binding and session plus operation fields. events {cursor} with initial integer 0 long polls up to 25 s for {cursor}, then pull {} returns {requests:[command],cancelled:[id]} with at most one command. Pull immediately on reconnect. Foreground only on Android, optional opaque push hint. result {id,state,result?,error?} returns {ok:true}. State running, succeeded, failed, cancelled or unknown_outcome. error {code,message,retryable}. On reconnect reconcile via status {id} returning {id,state}. Record before effect, dedupe by binding and immutable id. Return saved result on redelivery or unknown_outcome when uncertain. No automatic repeat of uncertain effects. Recheck expiry, target, grant and policy before executing or delivering results.

## Command schema

Command {v:1,binding,id,deadline,policy,method,params}. Deadline at most 120 s. All parameters required unless marked ?. Handles are opaque strings. Numbers are integers. Never retarget to current focus. Stale document or element returns stale_target. Other codes include denied, unsupported, needs_foreground, expired, id_conflict, failed and unknown_outcome. Exclude privileged, private and local file contexts. Restrict URLs including redirects to HTTP(S). Page content is untrusted. No raw script, cookies or paths.

- tabs.list {} → {tabs:[Tab]}. Tab {tab,title,url,document,capabilities}. capabilities is a method array. tabs.create {url}, tabs.activate {tab}, page.navigate {tab,url} → Tab. tabs.close {tab} → {ok:true}.
- page.inspect {tab,document,cursor?} → {tab,document,url,title,text,nodes:[{element,role,name}],cursor?}. Max 256 nodes, 64 KiB result. No secret values.
- page.click {tab,document,element}, page.type {tab,document,element,text}, page.scroll {tab,document,x,y} → {ok:true}. Scroll deltas in CSS pixels.
- downloads.start {tab,document,url}, downloads.status and downloads.cancel {download} → {download,state}. State pending, running, completed, cancelled or failed. Native prompts and destination only.
- alarms.list {} → {alarms:[Alarm]}. alarms.get {alarm}, alarms.create {label,time,days}, alarms.update {alarm,revision,label,time,days}, alarms.enable and alarms.disable {alarm,revision} → Alarm. alarms.delete {alarm,revision} → {ok:true}. Alarm {alarm,revision,label,time,days,enabled,scheduled}. Local HH:mm, ISO weekdays 1–7 array, empty for next occurrence, create enabled. Follow local time zone, skip nonexistent wall times, first occurrence on overlap. Only owned alarms.

Compatible Android clients use the same enrollment. An independent native controller needs a separate account-approved proof-bound controller role. Device credentials never authorize controller operations. See [connected apps](gribble-controllers.md) for device-local approval and controller requests.

## Optional Android alarm wake

Without wake, bring Gribble to the foreground before a command expires. Previously scheduled alarms run locally. Browser work stays in the foreground.

On the server, set `OPENCLANK_UNIFIEDPUSH_ORIGIN` to the exact public HTTPS origin of a compatible distributor, for example `https://push.example.net`. Omit paths and trailing slashes. Restart Open Clank. Providers requiring VAPID are unsupported. Unsetting this variable clears subscriptions on restart.

After local alarm approval and hello, sign a POST to `/api/devices/v1/wake` with binding, session, endpoint, p256dh (65-byte uncompressed P-256 public key) and auth (16 bytes). Encode both binary fields as unpadded base64url. Keep endpoint and secret private. Renew after policy changes, capability loss or subscription rotation. To disable, send binding, session and an empty endpoint only. Success returns `{"ok":true}`.

The distributor can see delivery timing. The encrypted hint contains only `wake`. On receipt, renew the session if needed, retaining capabilities. Sign a pull with `alarmsOnly:true` to retrieve pending and cancelled alarm work only. Wake is best effort. Check command status before retrying.

## Phone folders and panels

Keep Gribble or Companion in the foreground. Authorize a folder on the phone, then open **Files → Locations → Phone files** or **Settings → Devices → Phone files** on the paired site. Open folders, download a file or upload a new one. Creation needs a separate grant. Existing files cannot be overwritten. Transfers are limited to 64 MiB.

Gribble advertises granted methods while browser control is enabled. Companion advertises its phone actions independently. File data stays out of agent prompts. Native third-party controllers get no phone methods.

- `files.list` takes a folder handle (initially `root`) and optional cursor. It returns up to 64 entries with id, name, folder flag and byte size (−1 if unknown), plus an optional next cursor.
- `files.read` takes file and byte offset. It returns standard Base64 data and eof. `files.write` takes folder, name, offset, data and final. It returns file and next offset. Chunks contain at most 24,576 bytes.
- `settings.open` opens wifi, bluetooth, display, sound, battery, apps or accessibility. The user makes any changes.
- `terminal.open` brings Termux to the foreground. Start or reattach a session there with `tmux new -As clank` if installed. No arbitrary command execution, root access or network ADB listener is granted.
