
export function ModelEmblem({ isAuto }: { isAuto: boolean }) {
  if (isAuto) {
    return (
      <svg
        class="model-emblem model-emblem-auto"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="10.5" cy="13" r="6.8" />
        <path d="M10.5 3.8v2.4M10.5 19.8v2.2M1.5 13h2.2M17.3 13h2.2" />
        <circle cx="10.5" cy="13" r="1.8" fill="currentColor" stroke="none" />
        <path
          d="m18.5 2.4.95 2.35L21.8 5.7l-2.35.95-.95 2.35-.95-2.35L15.2 5.7l2.35-.95Z"
          fill="currentColor"
          stroke="none"
        />
      </svg>
    );
  }
  return (
    <svg class="model-emblem" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M2 24 11 8l5 8 5-12 9 20M2 29h28" />
    </svg>
  );
}
