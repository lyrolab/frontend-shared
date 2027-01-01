const node = process.execPath
const state = process.env.E2E_STATE ?? ""

export default {
  name: "notes-example",
  paidServices: {
    mail: { key: "NOTES_MAIL_KEY", fake: { MAIL: "fake" } },
  },
  services: {
    backend: {
      command: node,
      args: ["server.mjs"],
      env: {
        PORT: "${port}",
        DATA: "${root}/.worker/data/${id}.json",
        STATE: state,
      },
      health: "/api/health",
    },
    frontend: {
      cwd: "web",
      command: "../node_modules/.bin/vite",
      args: ["--host", "127.0.0.1", "--port", "${port}", "--strictPort"],
      env: { BACKEND_URL: "${backend.url}", VITE_STATE: state },
      browser: true,
    },
  },
}
