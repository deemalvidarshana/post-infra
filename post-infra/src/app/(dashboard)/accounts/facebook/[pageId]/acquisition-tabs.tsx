import Link from "next/link";

export function AcquisitionTabs({ pageId, ownerId, current }: {
  pageId: string;
  ownerId: string;
  current: "apify" | "rednote";
}) {
  const query = ownerId.trim() ? `?userId=${encodeURIComponent(ownerId.trim())}` : "";
  const base = `/accounts/facebook/${encodeURIComponent(pageId)}`;
  return (
    <nav className="sm-tool-tabs" aria-label="Page acquisition tools">
      <Link href={`${base}/apify${query}`} aria-current={current === "apify" ? "page" : undefined}>
        <span className="material-symbols-outlined" aria-hidden="true">movie</span> Reels Scraper
      </Link>
      <Link href={`${base}/rednote${query}`} aria-current={current === "rednote" ? "page" : undefined}>
        <span className="material-symbols-outlined" aria-hidden="true">download</span> RedNote Bulk Download
      </Link>
    </nav>
  );
}
