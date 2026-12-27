const paths = {
  video: "M3 5h18v14H3z M10 9l5 3-5 3z",
  link: "M13 5h6v6m0-6-9 9m7-2v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6",
  delete: "M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5",
  play: "M8 5l12 7-12 7z",
  retry: "M4 11a8 8 0 1 1 2.3 6M4 6v5h5",
  stop: "M7 7h10v10H7z",
  download: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
} as const;

export function AcquisitionLedgerIcon({ kind }: { kind: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65"
      viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[kind]} />
    </svg>
  );
}
