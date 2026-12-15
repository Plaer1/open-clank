const held = new Map<string, object>()
const key = (sessionID: string, taskID: string) => JSON.stringify([sessionID, taskID])

export function nativeTaskAssignmentPinned(sessionID: string, taskID: string) {
  return held.has(key(sessionID, taskID))
}

export function pinNativeTaskAssignment(sessionID: string, taskID: string): (() => void) | undefined {
  const id = key(sessionID, taskID)
  if (held.has(id)) return
  const token = {}
  held.set(id, token)
  return () => { if (held.get(id) === token) held.delete(id) }
}
