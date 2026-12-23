/** Stands in for `vitest`, so the specs' helpers load outside a test run. */
const nothing = () => {}

export const beforeAll = nothing
export const beforeEach = nothing
export const afterAll = nothing
export const afterEach = nothing
export const onTestFinished = nothing

const outsideSpecs = new Proxy(nothing, {
  get: (_, name) => {
    throw new Error(
      `A scenario ran a spec's ${String(name)}: use a helper that only serves data`,
    )
  },
})

export const vi = outsideSpecs
export const expect = outsideSpecs
