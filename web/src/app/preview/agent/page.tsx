import { notFound } from "next/navigation";
import { AgentPreview } from "./AgentPreview";

export const metadata = { title: "Agent log preview" };

/** The agent log from fixture decisions, for checking the cards. Development only: 404 in production. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AgentPreview />;
}
