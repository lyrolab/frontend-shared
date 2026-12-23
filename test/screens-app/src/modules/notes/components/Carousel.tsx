export const Carousel = () => (
  <div style={{ overflowX: "auto", whiteSpace: "nowrap" }}>
    {Array.from({ length: 30 }, (_, index) => (
      <img
        key={index}
        src={`/api/photos/${index}`}
        alt=""
        loading="lazy"
        width={300}
        height={200}
      />
    ))}
  </div>
)
