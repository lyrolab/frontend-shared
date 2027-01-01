interface Note {
  title: string
  writtenOn: string
}

const find = <Found extends Element>(selector: string) =>
  document.querySelector<Found>(selector)!

const address = `/api/notes?book=${new URLSearchParams(location.search).get("book") ?? ""}`

const show = ({ title, writtenOn }: Note) => {
  const time = document.createElement("time")
  time.textContent = writtenOn
  const line = document.createElement("li")
  line.append(time, title)
  find("ul").append(line)
}

const say = (words: string) => {
  find('[role="status"]').textContent = words
}

const call = async (init?: RequestInit) => {
  const answer = await fetch(address, init)
  if (answer.ok) return (await answer.json()) as unknown
  const { title } = (await answer.json()) as { title?: string }
  say(title ?? "Something went wrong")
  return undefined
}

find<HTMLFormElement>("form").addEventListener("submit", (event) => {
  event.preventDefault()
  const { value } = find<HTMLInputElement>("input")
  const body = JSON.stringify({ title: value })
  void call({ method: "POST", body }).then((note) => {
    if (note) show(note as Note)
  })
})

if (import.meta.env.VITE_STATE === "picture-changed")
  document.body.classList.add("changed")

const notes = (await call()) as Note[] | undefined
for (const note of notes ?? []) show(note)
if (notes?.length === 0) say("No note yet")
