import { businessToday } from "./dates.js";
import type { Tenant } from "./support.js";

const today = () => businessToday();

/** Master data penjualan/pembelian dasar: satuan, produk berstok (diterima ke gudang), pelanggan, pemasok. */
export async function salesSetup(t: Tenant, opts: { stock?: number } = {}) {
  const uom = (await t.call<{ items: { id: string }[] }>("/uoms?q=Pcs")).items[0]!.id;
  const product = await t.call<{ id: string }>("/products", "POST", {
    sku: "PPK-E2E",
    name: "Pupuk NPK E2E",
    barcode: "8990001112223",
    salePrice: "100000",
    purchasePrice: "60000",
    uomId: uom,
  });
  const customer = await t.call<{ id: string }>("/partners", "POST", {
    name: "CV Pelanggan E2E",
    isCustomer: true,
    email: "pelanggan@example.com",
  });
  const vendor = await t.call<{ id: string }>("/partners", "POST", {
    name: "PT Pemasok E2E",
    isSupplier: true,
  });
  if (opts.stock) {
    const receipt = await t.call<{ id: string }>("/pickings", "POST", {
      pickingType: "incoming",
      scheduledDate: today(),
      moves: [{ productId: product.id, quantity: String(opts.stock), priceUnit: "60000" }],
    });
    await t.call(`/pickings/${receipt.id}/validate`, "POST", {});
  }
  return { uom, product: product.id, customer: customer.id, vendor: vendor.id, today: today() };
}
