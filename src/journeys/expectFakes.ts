import { readFakes } from "./runtime.js"

const expectFakes = () => {
  if (!readFakes())
    throw new Error(
      "Journeys run on `worker up --fakes` alone. `pnpm e2e <feature>` starts it, runs them and puts the environment back.",
    )
}

export default expectFakes
