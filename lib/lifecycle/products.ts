import { findProduct } from "../catalog";
import { supplementBuyingFactsFor } from "../supplement-buying-facts";
import { retinolRxPath } from "../retinol-rx-path";
import facts from "./verified-directions.json";
import { stripDashes } from "../reviews/emails";
import { DAY } from "./config";
export interface DeliveredProduct { handle: string; quantity: number; lineId: string }
export function usageProduct(handle: string) {
  const product = findProduct(handle);
  const fact = facts[handle as keyof typeof facts];
  if (!product || !fact) return null;
  return { handle, title: stripDashes(product.name), directions: fact.directions,
    warnings: [...fact.warnings, ...(handle === "retinol-rx" ? retinolRxPath.cautions.items.map(i => stripDashes(i.body)) : [])],
    supplyDays: supplementBuyingFactsFor(product)?.supplyDays ?? null };
}
export function reminderDate(product: DeliveredProduct, start: string): string | null {
  const days = usageProduct(product.handle)?.supplyDays;
  if (!days || !Number.isSafeInteger(product.quantity) || product.quantity < 1 || product.quantity > 12 || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const date = new Date(`${start}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== start) return null;
  return new Date(date.getTime() + days * product.quantity * DAY).toISOString().slice(0, 10);
}
