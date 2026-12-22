export const renderApp = (_: { path: string }): Promise<void> => {
  throw new Error("Only a test run can render the app")
}
