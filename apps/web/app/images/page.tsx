import Link from "next/link";
import ImageReviewPanel from "../../components/ImageReviewPanel";
export default function ImagesPage() {
  return <main className="studio-shell"><Link href="/">Back to lobby</Link><h1>Player Gallery</h1><p>Administrator access required to manage player data and portraits.</p><ImageReviewPanel /></main>;
}
