import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const workflow = readFileSync(
  join(import.meta.dirname, "../.github/workflows/reusable-nightly.yml"),
  "utf8",
)

test("a command of the nightly fails its job, unless it ran to its end", () => {
  const commands = [...workflow.matchAll(/^ +run: (pnpm "\$SCRIPT" .+)$/gm)]
  assert.equal(commands.length, 2)
  for (const [, command] of commands)
    for (const [ended, expected] of [
      [0, 0],
      [1, 0],
      [2, 1],
      [124, 1],
    ]) {
      const { status } = spawnSync(
        "bash",
        ["-eo", "pipefail", "-c", `pnpm() { return ${ended}; }\n${command}`],
        { env: { ...process.env, SCRIPT: "e2e", PART: "1/1" } },
      )
      assert.equal(status, expected, command)
    }
})

test("a part of the nightly that left nothing is not passed over", () => {
  assert.doesNotMatch(workflow, /continue-on-error/)
  assert.equal(workflow.match(/if-no-files-found: error/g)?.length, 2)
})
