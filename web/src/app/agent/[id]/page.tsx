import { DecisionPage } from "@/components/agent/DecisionPage";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return { title: `Decision #${id}` };
}

/** /agent/<id>: one underwriting decision in full, with the shop it was for and what happens next. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DecisionPage id={Number(id)} />;
}
