import { escapeHtml } from "../orders/emails/format";
import { supportText } from "../orders/emails/layout";
import { button, eyebrow, heading, paragraph, shell, spacer, section, hero, SANS, MUTED } from "./presentation";
import type { EmailBrandConfig } from "../orders/emails/types";
import { BUSINESS_MAILING_ADDRESS, reviewBrandConfig } from "../reviews/config";
import { usageProduct } from "./products";
import type { Preference } from "./store";
export function renderLifecycleEmail(kind: "usage" | "reminder", pref: Preference, preferenceToken: string, unsubscribeToken: string, brand: EmailBrandConfig = reviewBrandConfig({})) {
  const origin = brand.assetOrigin.replace(/\/$/, "");
  const preferenceUrl = `${origin}/api/lifecycle/preferences?token=${encodeURIComponent(preferenceToken)}`;
  const unsubscribeUrl = `${origin}/api/lifecycle/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const title = kind === "usage" ? "Your daily guide." : "Your reminder.";
  const intro = kind === "usage" ? "Your delivery is confirmed. Here are the directions for the products in this delivery. Always read the label before use." : "This is the reorder reminder you requested. It is a single reminder, with no automatic order or subscription.";
  const subject = kind === "usage" ? "Your IQON product guide" : "Your requested IQON reorder reminder";
  const handles = kind === "usage" ? pref.delivery.products.map(p => p.handle) : pref.selection ? [pref.selection.product.handle] : [];
  const blocks: string[] = [section(eyebrow(kind === "usage" ? "Product guidance" : "Your chosen timing") + heading(title)), hero(brand, handles)];
  const text: string[] = [title, intro];
  if (kind === "usage") {
    blocks.push(section(paragraph(intro) + button(preferenceUrl, "Choose a reminder")));
    for (const p of pref.delivery.products) {
      const product = usageProduct(p.handle);
      if (!product) continue;
      blocks.push(section(eyebrow("How to use") + heading(product.title, 2) + paragraph(product.directions)));
      text.push(product.title, product.directions);
      const warnings = [...new Set(product.warnings)];
      if (warnings.length) {
        blocks.push(section(heading(`Before you use ${product.title}`, 2) + warnings.map(warning => paragraph(warning)).join(spacer(4)), "soft"));
        text.push(...warnings);
      }
    }
    const note = "Would a reorder reminder help? Choose one product and confirm your timing. Reminders are off until you explicitly agree. For products without a verified fixed supply duration, we cannot suggest a reminder date.";
    blocks.push(section(heading("On your schedule.", 2) + paragraph(note) + button(preferenceUrl, "Choose a reminder")));
    text.push(note, `Choose a reminder: ${preferenceUrl}`);
  } else if (pref.selection) {
    const s = pref.selection, product = usageProduct(s.product.handle);
    const note = `${product?.title ?? "Your product"}: ${s.product.quantity} container${s.product.quantity === 1 ? "" : "s"}, ${product?.supplyDays} days per container at directed use. Your chosen start date was ${s.start.replaceAll("-", "/")}. Your reminder date was ${s.due.replaceAll("-", "/")}. This estimate assumes one person uses the containers in sequence. Your actual use may differ.`;
    blocks.push(section(heading(product?.title ?? "Your product", 2) + paragraph(intro) + button(`${origin}/products/${encodeURIComponent(s.product.handle)}`, "View your product")));
    blocks.push(section(eyebrow("Your reminder details") + paragraph(note), "soft"));
    text.push(note, `View your product: ${origin}/products/${s.product.handle}`);
  } else {
    blocks.push(section(paragraph(intro)));
  }
  const footer = `<p class="t-muted" style="margin:14px 0 0;font-family:${SANS};font-size:12px;line-height:19px;color:${MUTED};"><a href="${escapeHtml(unsubscribeUrl)}" class="t-muted" style="color:${MUTED};text-decoration:underline;">Stop product guidance and reorder emails</a><br>${escapeHtml(BUSINESS_MAILING_ADDRESS)}</p>`;
  text.push(supportText(brand), "IQON Supplements & Skincare", "You are receiving this email because you placed an order with IQON.", brand.siteUrl, `Stop product guidance and reorder emails: ${unsubscribeUrl}`, BUSINESS_MAILING_ADDRESS);
  return { subject, preheader: intro, html: shell({ title: subject, preheader: intro, body: blocks.join("\n"), brand, purpose: kind === "usage" ? "Your product guide" : "Your reminder", footerExtraHtml: footer }), text: text.join("\n\n"),
    headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}
