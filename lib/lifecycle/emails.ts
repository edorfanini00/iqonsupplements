import { escapeHtml } from "../orders/emails/format";
import { button, eyebrow, heading, paragraph, shell, spacer, supportBlock } from "../orders/emails/layout";
import type { EmailBrandConfig } from "../orders/emails/types";
import { BUSINESS_MAILING_ADDRESS, reviewBrandConfig } from "../reviews/config";
import { usageProduct } from "./products";
import type { Preference } from "./store";
export function renderLifecycleEmail(kind: "usage" | "reminder", pref: Preference, preferenceToken: string, unsubscribeToken: string, brand: EmailBrandConfig = reviewBrandConfig({})) {
  const origin = brand.assetOrigin.replace(/\/$/, "");
  const preferenceUrl = `${origin}/api/lifecycle/preferences?token=${encodeURIComponent(preferenceToken)}`;
  const unsubscribeUrl = `${origin}/api/lifecycle/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const title = kind === "usage" ? "A little guidance for your daily ritual." : "The reminder you asked for.";
  const intro = kind === "usage" ? "Your delivery is confirmed. Here are the directions for the products in this delivery. Always read the label before use." : "This is the reorder reminder you requested. It is a single reminder, with no automatic order or subscription.";
  const subject = kind === "usage" ? "Your IQON product guide" : "Your requested IQON reorder reminder";
  const blocks: string[] = [eyebrow("IQON DAILY"), heading(title), paragraph(intro)];
  const text: string[] = [title, intro];
  if (kind === "usage") {
    for (const p of pref.delivery.products) {
      const product = usageProduct(p.handle);
      if (!product) continue;
      blocks.push(spacer(16), heading(product.title), paragraph(product.directions));
      text.push(product.title, product.directions);
      for (const warning of [...new Set(product.warnings)]) { blocks.push(paragraph(warning)); text.push(warning); }
    }
    const note = "Would a reorder reminder help? Choose one product and confirm your timing. Reminders are off until you explicitly agree. For products without a verified fixed supply duration, we cannot suggest a reminder date.";
    blocks.push(spacer(24), paragraph(note), button(preferenceUrl, "Choose a reminder"));
    text.push(note, `Choose a reminder: ${preferenceUrl}`);
  } else if (pref.selection) {
    const s = pref.selection, product = usageProduct(s.product.handle);
    const note = `${product?.title ?? "Your product"}: ${s.product.quantity} container${s.product.quantity === 1 ? "" : "s"}, ${product?.supplyDays} days per container at directed use. Your chosen start date was ${s.start.replaceAll("-", "/")}. Your reminder date was ${s.due.replaceAll("-", "/")}. This estimate assumes one person uses the containers in sequence. Your actual use may differ.`;
    blocks.push(paragraph(note), button(`${origin}/products/${encodeURIComponent(s.product.handle)}`, "View your product"));
    text.push(note, `View your product: ${origin}/products/${s.product.handle}`);
  }
  blocks.push(spacer(24), supportBlock(brand));
  const footer = `<p class="t-muted" style="margin:14px 0 0;font-family:Inter,Arial,sans-serif;font-size:12px;line-height:18px;color:#777777;"><a href="${escapeHtml(unsubscribeUrl)}" class="t-muted" style="color:inherit;text-decoration:underline;">Stop product guidance and reorder emails</a><br>${escapeHtml(BUSINESS_MAILING_ADDRESS)}</p>`;
  text.push(`Stop product guidance and reorder emails: ${unsubscribeUrl}`, BUSINESS_MAILING_ADDRESS);
  return { subject, preheader: intro, html: shell({ title: subject, preheader: intro, body: blocks.join("\n"), brand, footerExtraHtml: footer }), text: text.join("\n\n"),
    headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}
