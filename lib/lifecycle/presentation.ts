/** Presentation only: shared by review, product guidance and optional reorder mail.
 * New JPEGs are local draft assets until explicitly approved for hosting.
 */
import { findProduct } from '../catalog';
import { escapeHtml } from '../orders/emails/format';
import type { EmailBrandConfig } from '../orders/emails/types';
export const INK = '#242928', MUTED = '#626b6c', LINE = '#dce1e1', PAPER = '#f4f5f3', CARD = '#ffffff';
export const SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif";
export const ASSET_PATH = '/images/email/premium-lifecycle/';
export function asset(brand: EmailBrandConfig, name: string): string { return `${brand.assetOrigin.replace(/\/$/, '')}${ASSET_PATH}${name}`; }
export function photo(brand: EmailBrandConfig, handle: string, context = false): { src: string; alt: string; width: number; height: number } | null {
  const p = findProduct(handle);
  if (!p) return null;
  const title = p.name.replace(/[-‐-―−﹘﹣－]+/g, ' ');
  if (context && handle === 'creatine-monohydrate') return { src: asset(brand, 'creatine-context.jpg'), alt: 'IQON Creatine Monohydrate beside a glass of water and a scoop of powder', width: 1200, height: 1200 };
  if (context && handle === 'nmn') return { src: asset(brand, 'nmn-context.jpg'), alt: 'IQON NMN beside a glass of water and a capsule', width: 1200, height: 1200 };
  if (context && handle === 'colostrum-powder') return { src: asset(brand, 'colostrum-context.jpg'), alt: 'Hands stirring water beside an open jar of IQON Colostrum Powder', width: 1200, height: 675 };
  return { src: asset(brand, `${handle}.jpg`), alt: `IQON ${title} packaging`, width: 1200, height: 1500 };
}
export function picture(image: NonNullable<ReturnType<typeof photo>>, width = 600): string {
  return `<img src="${escapeHtml(image.src)}" width="${width}" height="${Math.round(width * image.height / image.width)}" alt="${escapeHtml(image.alt)}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;font-family:${SANS};font-size:14px;color:${INK};background:#eef0f1;">`;
}
export function hero(brand: EmailBrandConfig, handles: string[]): string {
  const known = [...new Set(handles)].filter(h => findProduct(h));
  if (!known.length) return '';
  if (known.length === 1) {
    const h = known[0];
    if (h === 'retinol-rx' || h === 'hydra-c-ferulic-serum') {
      const context = { src: asset(brand, h === 'retinol-rx' ? 'retinol-context.jpg' : 'serum-context.jpg'), alt: 'A skincare application ritual', width: 1122, height: 1402 };
      return pair(picture(context, 300), picture(photo(brand, h)!, 300));
    }
    return `<tr><td>${picture(photo(brand, h, true)!)}</td></tr>`;
  }
  // Mixed deliveries get their own packaging, never an unrelated lifestyle scene.
  return pair(picture(photo(brand, known[0])!, 300), picture(photo(brand, known[1])!, 300));
}
function pair(left: string, right: string): string {
  return `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;"><tr><td width="50%" valign="top">${left}</td><td width="50%" valign="top">${right}</td></tr></table></td></tr>`;
}
export function section(inner: string, tone: 'white' | 'soft' = 'white'): string {
  const bg = tone === 'soft' ? '#f0f3f2' : CARD;
  return `<tr><td class="pad ${tone === 'soft' ? 'bg-soft' : 'bg-card'}" bgcolor="${bg}" style="padding:32px 40px;background:${bg};">${inner}</td></tr>`;
}
export function eyebrow(text: string): string { return `<p class="t-muted" style="margin:0 0 12px;font-family:${SANS};font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;color:${MUTED};">${escapeHtml(text)}</p>`; }
export function heading(text: string, level: 1 | 2 = 1): string {
  return `<h${level} class="${level === 1 ? 'h1' : 'h2'} t-ink" style="margin:0 0 16px;font-family:${SANS};font-size:${level === 1 ? 40 : 26}px;line-height:${level === 1 ? 44 : 32}px;letter-spacing:-1.1px;font-weight:500;color:${INK};">${escapeHtml(text)}</h${level}>`;
}
export function paragraph(text: string, muted = false): string { return `<p class="${muted ? 't-muted' : 't-ink'}" style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:25px;color:${muted ? MUTED : INK};">${escapeHtml(text)}</p>`; }
export function spacer(px: number): string { return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="${px}" style="height:${px}px;line-height:${px}px;font-size:0;">&nbsp;</td></tr></table>`; }
export function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td>
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapeHtml(href)}" style="height:48px;v-text-anchor:middle;width:260px;" arcsize="50%" stroke="f" fillcolor="${INK}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:15px;">${escapeHtml(label)}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a class="btn" href="${escapeHtml(href)}" target="_blank" style="display:inline-block;background:${INK};border:1px solid ${INK};border-radius:28px;color:#ffffff;font-family:${SANS};font-size:15px;font-weight:500;line-height:22px;padding:13px 28px;text-align:center;text-decoration:none;mso-hide:all;">${escapeHtml(label)}</a><!--<![endif]-->
</td></tr></table>`;
}
export function shell(opts: { title: string; preheader: string; body: string; brand: EmailBrandConfig; footerExtraHtml: string; purpose: string }): string {
  const {brand} = opts;
  return `<!DOCTYPE html><html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(opts.title)}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><style>table,td,p,a,h1,h2{font-family:Arial,sans-serif!important;}</style><![endif]-->
<style>body{margin:0!important;padding:0!important;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table{border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt}img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}a[x-apple-data-detectors]{color:inherit!important}a:focus-visible{outline:3px solid #849baf;outline-offset:3px}p,h1,h2,a{overflow-wrap:anywhere}
@media screen and (max-width:620px){.container{width:100%!important}.outer{padding:0!important}.pad{padding:28px 26px!important}.h1{font-size:34px!important;line-height:38px!important}.h2{font-size:25px!important;line-height:31px!important}.product-copy{padding:18px!important}.foot{padding:28px 26px!important}}
@media (prefers-color-scheme:dark){.bg-page{background:#151a1b!important}.bg-card{background:#202728!important}.bg-soft{background:#293233!important}.t-ink{color:#f1f3f0!important}.t-muted{color:#bdc7c7!important}.b-line{border-color:#536060!important}.btn{background:#eff2ef!important;border-color:#eff2ef!important;color:#202728!important}.rating{background:#293233!important;color:#f1f3f0!important;border-color:#7d8989!important}}
[data-ogsc] .t-ink{color:#f1f3f0!important}[data-ogsc] .t-muted{color:#bdc7c7!important}[data-ogsb] .bg-card{background:#202728!important}[data-ogsb] .bg-soft{background:#293233!important}[data-ogsb] .bg-page{background:#151a1b!important}[data-ogsc] .btn{background:#eff2ef!important;color:#202728!important}
</style></head><body class="bg-page" style="margin:0;padding:0;background:${PAPER};"><div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(opts.preheader)}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg-page" bgcolor="${PAPER}"><tr><td align="center" class="outer" style="padding:32px 12px;">
<!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]--><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="container bg-card" bgcolor="${CARD}" style="width:100%;max-width:600px;table-layout:fixed;background:${CARD};">
<tr><td style="padding:22px 26px;background:#ffffff;" bgcolor="#ffffff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td><a href="${escapeHtml(brand.siteUrl)}"><img src="${escapeHtml(asset(brand, 'logo.png'))}" width="90" alt="IQON" style="display:block;width:90px;height:auto;color:#242928;font-family:Arial,sans-serif;font-size:24px;"></a></td><td align="right" style="font-family:${SANS};font-size:10px;line-height:16px;letter-spacing:1.2px;color:#626b6c;text-transform:uppercase;">${escapeHtml(opts.purpose)}</td></tr></table></td></tr>
${opts.body}
<tr><td class="foot bg-card b-line" style="padding:28px 40px;border-top:1px solid ${LINE};"><p class="t-ink" style="margin:0 0 8px;font-family:${SANS};font-size:15px;line-height:23px;color:${INK};">Need a hand? Reply to this email or write to us at <a href="mailto:${escapeHtml(brand.supportEmail)}" class="t-ink" style="color:${INK};text-decoration:underline;">${escapeHtml(brand.supportEmail)}</a></p><p class="t-muted" style="margin:22px 0 8px;font-family:${SANS};font-size:12px;line-height:19px;color:${MUTED};">IQON Supplements &amp; Skincare<br>You are receiving this email because you placed an order with IQON.<br><a href="${escapeHtml(brand.siteUrl)}" class="t-muted" style="color:${MUTED};text-decoration:underline;">${escapeHtml(new URL(brand.siteUrl).host)}</a></p>${opts.footerExtraHtml}</td></tr></table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
