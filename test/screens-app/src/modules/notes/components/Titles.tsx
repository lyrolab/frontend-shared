export const Titles = ({ notes }: { notes: { title: string }[] }) => (
  <ul>
    {notes.map(({ title }) => (
      <li key={title}>{title.trim()}</li>
    ))}
  </ul>
)
