import { redirect } from "next/navigation";

/** Historical Archive has been streamlined out; redirect legacy bookmarks to Player Gallery. */
export default function ArchivePage() {
  redirect("/images");
}
