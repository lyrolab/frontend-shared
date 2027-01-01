import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname } from "node:path"

const { PORT, DATA, MAIL, STATE, NOTES_PASSWORD } = process.env
if (STATE === "app-down") throw new Error("The notes cannot be opened")

// One file per set of data, as a real app has one database.
const books = existsSync(DATA) ? JSON.parse(readFileSync(DATA, "utf8")) : {}
mkdirSync(dirname(DATA), { recursive: true })
writeFileSync(DATA, JSON.stringify(books))

let ahead = 0

const answer = (method, { pathname, searchParams }, body) => {
  if (pathname === "/api/health") return [200, {}]
  // The clock moves with fakes alone.
  if (method === "PUT" && pathname === "/api/clock" && MAIL === "fake") {
    ahead = body.now ? Date.parse(body.now) - Date.now() : 0
    return [200, {}]
  }
  if (pathname === "/api/session") {
    if (STATE !== "account-refused" && body.password === NOTES_PASSWORD)
      return [200, {}]
    console.log(`Refused ?password=${encodeURIComponent(body.password)}`)
    return [401, { title: `Refused ${body.password}` }]
  }
  if (pathname !== "/api/notes") return [404, { title: "Not found" }]
  const book = searchParams.get("book") ?? ""
  if (method === "GET") return [200, books[book] ?? []]
  if (!body.title && STATE !== "journey-failed")
    return [400, { title: "A note needs some words" }]
  const note = {
    title: body.title,
    writtenOn: new Date(Date.now() + ahead).toISOString().slice(0, 10),
  }
  books[book] = [...(books[book] ?? []), note]
  writeFileSync(DATA, JSON.stringify(books))
  return [201, note]
}

createServer(async (request, response) => {
  const chunks = await request.toArray()
  const [status, body] = answer(
    request.method,
    new URL(request.url, "http://localhost"),
    JSON.parse(Buffer.concat(chunks).toString() || "{}"),
  )
  response.writeHead(status, { "Content-Type": "application/json" })
  response.end(JSON.stringify(body))
}).listen(Number(PORT), "127.0.0.1")
