import { describe, expect, it } from "vitest";
import { mayViewInvoice } from "../../server/invoice-access";

describe("mayViewInvoice", () => {
  const personal = { userId: 4, organizationId: null };
  const company = { userId: 6, organizationId: 1 };

  it("the person it was issued to can open it", () => {
    expect(mayViewInvoice({ id: 4, role: "consumer", organizationId: null }, personal)).toBe(true);
  });
  it("another person with no company can't (empty never matches empty)", () => {
    expect(mayViewInvoice({ id: 1, role: "consumer", organizationId: null }, personal)).toBe(false);
    expect(mayViewInvoice({ id: 1, role: "consumer" }, personal)).toBe(false);
  });
  it("a company admin can't open someone's personal invoice", () => {
    expect(mayViewInvoice({ id: 10, role: "company_admin", organizationId: 2 }, personal)).toBe(false);
  });
  it("company members can open their company's invoice, others can't", () => {
    expect(mayViewInvoice({ id: 7, role: "company_admin", organizationId: 1 }, company)).toBe(true);
    expect(mayViewInvoice({ id: 10, role: "company_admin", organizationId: 2 }, company)).toBe(false);
    expect(mayViewInvoice({ id: 1, role: "consumer", organizationId: null }, company)).toBe(false);
  });
  it("super admin can open any invoice", () => {
    expect(mayViewInvoice({ id: 9, role: "super_admin", organizationId: null }, personal)).toBe(true);
  });
  it("an invoice with no owner at all opens for nobody but super admin", () => {
    expect(mayViewInvoice({ id: 1, role: "consumer", organizationId: null }, { userId: null, organizationId: null })).toBe(false);
  });
});
