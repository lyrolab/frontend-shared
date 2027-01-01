import { UserManager, WebStorageStateStore } from "oidc-client-ts"

// Three sites in one app, told apart by their subdomain.

interface Auth {
  who: () => Promise<string | undefined>
  renew: () => Promise<unknown>
  signOut: () => Promise<unknown>
}

const withTokens = (settings: {
  client_id: string
  userStore?: WebStorageStateStore
}): Auth => {
  const manager = new UserManager({
    authority: import.meta.env.VITE_AUTHORITY as string,
    redirect_uri: `${window.location.origin}/auth/callback`,
    automaticSilentRenew: false,
    ...settings,
  })
  return {
    who: async () => {
      const user = await manager.getUser()
      return user && !user.expired ? user.profile.email : undefined
    },
    renew: () => manager.signinSilent(),
    signOut: () => manager.removeUser(),
  }
}

const withCookie: Auth = {
  who: async () => {
    const answer = await fetch("/me")
    return answer.ok ? answer.text() : undefined
  },
  renew: async () => {},
  signOut: () => fetch("/auth/sign-out", { method: "POST" }),
}

const [subdomain] = window.location.hostname.split(".")
const auth =
  subdomain === "account"
    ? withCookie
    : subdomain === "portal"
      ? withTokens({
          client_id: "portal",
          userStore: new WebStorageStateStore({
            prefix: "portal.",
            store: localStorage,
          }),
        })
      : withTokens({ client_id: "web" })

const show = async () => {
  const email = await auth.who()
  document.querySelector("[role=status]")!.textContent = email
    ? `Signed in as ${email}`
    : "Signed out"
}

const onPress = (id: string, act: () => Promise<unknown>) =>
  document
    .getElementById(id)
    ?.addEventListener("click", () => void act().then(show))

onPress("renew", auth.renew)
onPress("sign-out", auth.signOut)
void show()
