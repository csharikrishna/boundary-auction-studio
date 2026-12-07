import { redirect } from "next/navigation";

/** Legacy archive bookmarks redirect back to the main lobby. */
export default function ArchivePage() {
  redirect("/");
}
