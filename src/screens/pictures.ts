const hueOf = (text: string) =>
  [...text].reduce(
    (sum, character) => (sum * 31 + character.charCodeAt(0)) % 360,
    7,
  )

/** A drawn photo, always the same for one image id: a horizon, a light and a shape in front. */
export const picture = (imageId: string): Response => {
  const hue = hueOf(imageId)
  return new Response(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
      <defs><linearGradient id="sky" x2="0" y2="1">
        <stop stop-color="hsl(${hue} 45% 62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 55% 80%)"/>
      </linearGradient></defs>
      <rect width="1200" height="900" fill="url(#sky)"/>
      <circle cx="${300 + (hue % 6) * 110}" cy="300" r="90" fill="hsl(${(hue + 50) % 360} 90% 90%)"/>
      <path d="M0 620 Q300 480 620 600 T1200 540 V900 H0Z" fill="hsl(${hue} 30% 38%)"/>
      <path d="M0 740 Q400 620 760 730 T1200 700 V900 H0Z" fill="hsl(${hue} 34% 24%)"/>
    </svg>`,
    { headers: { "Content-Type": "image/svg+xml" } },
  )
}
