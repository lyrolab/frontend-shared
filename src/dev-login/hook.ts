/**
 * Runs a function of `e2e/session.ts`. What it throws can quote the headers it sent, and a token
 * with them, so its text goes no further: the error is the `cause` of one that is safe to show.
 */
export const runHook = async <Result>(
  what: string,
  hook: () => Result,
): Promise<Awaited<Result>> => {
  try {
    return await hook()
  } catch (cause) {
    throw new Error(
      `${what} failed. Its error is not shown, as it can hold a token: catch it in e2e/session.ts to read it.`,
      { cause },
    )
  }
}
