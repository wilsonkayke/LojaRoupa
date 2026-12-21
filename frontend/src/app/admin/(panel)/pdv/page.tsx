import type { Metadata } from "next";
import { PosPage } from "../../../../components/admin/pos/PosPage";

export const metadata: Metadata = { title: "PDV" };

/** OWNER, MANAGER and SELLER. The API authorizes every PDV request on its own. */
export default function PosRoute() {
  return <PosPage />;
}
