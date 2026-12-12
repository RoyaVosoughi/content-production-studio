import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** The scenario page is gone: the tabs write the post directly. Old links land on the post page. */
export default async function IdeaPage({ params }: { params: Promise<{ lang: string; id: string }> }) {
  const { lang, id } = await params;
  redirect(`/${lang}/ideas/${id}/content`);
}
