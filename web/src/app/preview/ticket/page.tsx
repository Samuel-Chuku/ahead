import { notFound } from "next/navigation";
import { TicketPreview } from "./TicketPreview";

export const metadata = { title: "Ticket preview" };

/** Every Advance Ticket state on one page, for checking the component. Development only: 404 in production. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <TicketPreview />;
}
