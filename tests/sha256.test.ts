import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { sha256Hex } from "../core/sha256"

test("browser-safe SHA-256 preserves Node digests for ASCII, Unicode, and block-boundary inputs", () => {
  for (const value of ["", "abc", "one hundred percent ✓", "a".repeat(55), "b".repeat(56), "c".repeat(64), "d".repeat(1024)]) {
    assert.equal(sha256Hex(value), createHash("sha256").update(value).digest("hex"), `digest for ${value.length} UTF-16 code units`)
  }
})
