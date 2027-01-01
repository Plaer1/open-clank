# Open Clank with Minimal

Use Minimal to run the Open Clank server in a separate Linux environment. Open it in your host browser. This recipe was checked with the Beta 4 x86_64 AppImage server payload, an AVX2-capable CPU, and the Linux user-namespace provider in Minimal 0.7.4.

## Prepare and start the server

Install `min` using [Minimal’s Linux instructions](https://github.com/gominimal/minimal#installation). The first activation needs internet access to download the packages pinned in the blueprint. Use a local filesystem that supports Minimal's user-namespace mounts for its state. A removable volume mounted with `nosuid,nodev` can fail to start the box.

From the Open Clank repository root, run the block below. Set `image` to your downloaded Beta 4.2.1 AppImage. Keep its provided `.sha256` file alongside it. The commands verify the AppImage, extract and verify the server payload, then activate the box with the blueprint, launcher and payload.

```sh
(
  set -eu
  umask 077
  image="/path/to/Open-Clank-Beta-4.2.1-linux-x86_64-no-emoji.AppImage"
  (cd "$(dirname "$image")" && sha256sum -c "$(basename "$image").sha256")
  chmod u+x "$image"
  stage="$HOME/open-clank-box"
  mkdir -m 700 "$stage"
  cp clank-code/integrations/minimal/minimal.toml clank-code/integrations/minimal/serve.sh "$stage/"
  cd "$stage"
  "$image" --appimage-extract 'payload*'
  mv squashfs-root/payload.tar.gz open-clank.tar.gz
  printf '%s  open-clank.tar.gz\n' "$(cat squashfs-root/payload.sha256)" > open-clank.tar.gz.sha256
  sha256sum -c open-clank.tar.gz.sha256
  rm squashfs-root/payload.sha256
  rmdir squashfs-root
  min session activate --name open-clank --network host_ip --no-loadouts --no-hooks .
  min session exec open-clank 'sh /workbench/serve.sh start'
)
```

Open the address printed by the launcher. It defaults to [127.0.0.1:7777](http://127.0.0.1:7777). If another instance uses that port, add a free port after `start`, such as `start 17777`. Use that same port for `status`, `stop` and subsequent starts. Create the first administrator and add a model in **Settings → Provider/Model Management**.

This instance has its own accounts and Journal. The box shares the host’s network so the browser can reach it. Programs in the box can also connect to services reachable from that network. Files browsing and direct PNG opening work in the browser. Automatic thumbnail generation requires a compatible Linux thumbnail provider, which the minimal server blueprint omits.

## Stop or resume

```sh
min session exec open-clank 'sh /workbench/serve.sh status'
min session exec open-clank 'sh /workbench/serve.sh stop'
```

Run `min session exec open-clank 'sh /workbench/serve.sh start'` to resume with the same data. The application data directory is `/workbench/profile` inside the box. The original staging directory holds the files you supplied at activation. Changes made inside the box stay in the box.

## Back up the box

Stop the server and export the profile into a new private directory on the host. The archive contains accounts, settings, keys, Memery and the default Copal vault. Back up any workspaces or vaults you added outside the profile separately.

```sh
(
  set -eu
  umask 077
  backup_dir=$(mktemp -d "$HOME/open-clank-backup.XXXXXX")
  cd "$backup_dir"
  trap 'rm -f profile.tar.gz.partial' EXIT
  min session exec open-clank 'sh /workbench/serve.sh stop'
  min session exec open-clank 'tar -C /workbench -czf - profile' > profile.tar.gz.partial
  tar -tzf profile.tar.gz.partial > /dev/null
  mv profile.tar.gz.partial profile.tar.gz
  printf 'Backup saved to %s/profile.tar.gz\n' "$backup_dir"
)
```

Keep the matching release tarball and its payload checksum alongside your backup. [Backup and restore](backup-restore.md) lists additional stores you may have configured.

## Restore into a fresh box

Set `backup` below to the full path printed after export. Keep port 7777 free and use a new session name. The block copies the original package and launcher into a separate staging directory and restores the profile inside the new box.

```sh
(
  set -eu
  umask 077
  backup="/path/to/your/profile.tar.gz"
  original="$HOME/open-clank-box"
  restore=$(mktemp -d "$HOME/open-clank-restore.XXXXXX")
  cp "$original/minimal.toml" "$original/serve.sh" "$original/open-clank.tar.gz" "$original/open-clank.tar.gz.sha256" "$restore/"
  cp "$backup" "$restore/profile.tar.gz"
  cd "$restore"
  sha256sum -c open-clank.tar.gz.sha256
  min session activate --name open-clank-restored --network host_ip --no-loadouts --no-hooks .
  min session exec open-clank-restored 'tar -C /workbench -xzf /workbench/profile.tar.gz && sh /workbench/serve.sh start'
)
```

Open the local address and sign in with your existing account. Check your Journal and files. Use `open-clank-restored` as the session name in subsequent commands.
