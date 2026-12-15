import { runOpenClankDriver } from "./cli/cmd/openclank-driver"

const args = process.argv.slice(2)

// Rust launches this child over a private duplex channel. The regular CLI's
// profile, HTTP and provider setup wait until the host activates the driver.
if (args[0] === "openclank-driver") {
  const allowed = new Set(["--protocol-major", "--protocol-minor", "--control-fd", "--control-pipe"])
  const values = new Map<string, string>()
  for (let index = 1; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]
    if (!flag || !allowed.has(flag) || !value || value.startsWith("--") || values.has(flag)) {
      throw new Error("invalid openclank-driver arguments")
    }
    values.set(flag, value)
  }
  if (values.size !== 3 || values.get("--protocol-major") !== "1" || values.get("--protocol-minor") !== "0") {
    throw new Error("unsupported direct-driver protocol")
  }
  const controlPipe = values.get("--control-pipe")
  const controlFd = values.get("--control-fd")
  if ((controlPipe === undefined) === (controlFd === undefined)) throw new Error("exactly one driver control transport is required")
  await runOpenClankDriver(controlPipe ?? Number(controlFd))
  process.exit(0)
} else {
  await import("./cli-main")
}
