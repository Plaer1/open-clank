import { expect, test } from "bun:test"
import { currentHostReview, hostReviewAction, installHostReviewLookup, parseHostReview } from "../../src/permission/host-review"

test("scoped reviews survive transport without weakening stricter parent rules", () => {
  const host = parseHostReview({ file_read: "scoped", file_sensitive: "ask", desktop_input: "deny" })
  expect(hostReviewAction(host, "read", ["notes.txt"])?.action).toBe("scoped")
  expect(hostReviewAction(host, "grep", ["anything"])?.action).toBe("ask")
  expect(hostReviewAction(host, "lifetools_x_control_desktop", ["*"])?.action).toBe("deny")
  installHostReviewLookup((id) => id === "parent" ? { file_read: "ask" } : host)
  try {
    expect(currentHostReview("child", "parent", { file_sensitive: "deny" })).toEqual({
      file_read: "ask", file_sensitive: "deny", desktop_input: "deny",
    })
  } finally {
    installHostReviewLookup(() => undefined)
  }
})
