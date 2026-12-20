/**
 * Who may open an invoice: a super admin, the person it was issued to, or someone in the
 * company it was issued to. An empty company never matches another empty company, so
 * people with no company can't open each other's personal invoices.
 */
export function mayViewInvoice(
  viewer: { id: number; role?: string | null; organizationId?: number | null },
  invoice: { userId?: number | null; organizationId?: number | null },
): boolean {
  if (viewer.role === "super_admin") return true;
  if (invoice.userId != null && invoice.userId === viewer.id) return true;
  return invoice.organizationId != null && invoice.organizationId === viewer.organizationId;
}
