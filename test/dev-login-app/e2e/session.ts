import { defineSession } from "@lyrolab/frontend-shared/dev-login"

export default defineSession(({ env }) => {
  const authority = env.VITE_AUTHORITY ?? ""
  return [
    { authority, clientId: "web", accounts: { member: {}, admin: {} } },
    {
      subdomain: "portal",
      authority,
      clientId: "portal",
      storage: "local",
      storagePrefix: "portal.",
      accounts: { customer: {} },
    },
    {
      subdomain: "account",
      session: "cookie",
      signInPath: "/auth/sign-in",
      authority,
      accounts: { visitor: {} },
    },
  ]
})
