# Supplement buying facts

Canonical evidence: `~/.hermes/workspace/iqondaily-growth-program/T4-product-facts/FACTS.md` and `facts.json`, completed December 14, 2026. This change uses those captures, without new source research. Each section below includes the original source URLs and evidence file citations in that sheet.

The purchase essentials show the current single-container price divided by a verified panel count. The explicit wording “per serving at 1 container, before bundle savings” remains true with the default two-unit offer selected. This is display math only; checkout prices and bundle calculations are unchanged. Unpriced products and multiple pack variants do not receive a per-serving estimate.

| Product / FACTS.md section | Serving size included | Servings per container / price per serving | Duration included | Source evidence cited by canonical sheet |
|---|---|---|---|---|
| Colostrum Powder, §9 | 1 scoop (2.3 g) | 30 / current price ÷ 30 | Omitted: frequency unknown | `supplier-colostrum-facts.png`, `supplier-colostrum-iqon-label.png` |
| Creatine Monohydrate, §10 | 1 scoop; grams omitted due to conflict | 50 / current price ÷ 50 | 25 to 50 days after loading; about 20 to 35 including 5 day loading | `supplier-creatine-facts.png`, `supplier-creatine-iqon-label.png` |
| Chocolate Collagen, §11 | 2 scoops (27 g) | 14 / current price ÷ 14 | Omitted: frequency unknown | `supplier-chocolate-facts.png`, `supplier-chocolate-iqon-label.png` |
| Hydrolyzed Collagen, §12 | 1 level scoop (20 g) | 14 / current price ÷ 14 | 14 days at 1 shake daily, explicitly tied to published directions | `supplier-plain-collagen-facts.png`, `supplier-plain-collagen-details.txt`; live `/products/hydrolyzed-collagen-peptides` |
| NMN, §13 | 1 capsule | 30 / current price ÷ 30 | 30 days at directed daily use | `supplier-nmn-facts.png`, `supplier-nmn-iqon-label.png` |
| Resveratrol, §14 | 1 capsule | 60 / current price ÷ 60 | 30 days at 1 capsule twice daily | `supplier-resveratrol-facts.png`, `iqon-resveratrol-live-custom-label.png` |
| GLP-1 Support, §15 | 2 capsules | 30 / current price ÷ 30 | 30 days at directed daily use | IQON label artwork, September 2, 2026, as transcribed in §15 |
| Gut Health, §16 | 2 capsules | 30 / current price ÷ 30 | 30 days at directed daily use | IQON label preview as transcribed in §16 |
| Hair, Skin & Nails Gummies, §17 | Panel serving size omitted; directed use: 2 gummies daily | Both omitted: panel unverified | 30 days from 60 gummies and verified daily directions | `evidence/live-text/hair-skin-nails-gummies.txt`, supplier transcription |
| Keto-5, §18 | Panel serving size omitted; directed use: 1 capsule twice daily | Both omitted: panel unverified | 30 days from 60 capsules and verified twice-daily directions | `evidence/live-text/keto-5.txt`, supplier transcription |
| Liver Support, §19 | 2 capsules | 30 / current price ÷ 30 | 30 days at directed daily use | `evidence/supliful/IQON_LiverSupport_Label.capsule.pdf` |

The named supplier images are in the canonical sheet's cited `~/.hermes/workspace/seed-iqon-recreations/Resume-20261105/live-products/` directory. The sheet's summary and `facts.json` record 30 servings for Gummies and Keto-5 via daily-dose arithmetic, but explicitly mark their panel counts unverified. Those numbers are therefore not promoted to panel serving facts or used as per-serving price denominators. Duration comes independently from verified contents and directions. A serving of Resveratrol is one capsule; daily use is two servings.

The verified caution text from §10 to §12 is restored for Creatine and both Collagens, including the collagen settling notice. No new health or structure/function claims are included. Creatine has no exact `supplyDays`; Colostrum and Chocolate Collagen have neither duration nor daily cost. Hydrolyzed Collagen's daily frequency is published supplier/live wording, not the printed label's frequency.

Open source issues remain with the owner: conflicting Creatine scoop weights; unreadable Gummies/Keto-5 panels; Resveratrol extract composition and printed claims; Liver Support ingredient amounts versus existing editorial copy and PDF placeholders; unverified dietary badges, batch COAs, and other label claims. These are not resolved by buying-facts arithmetic. Other tasks own the existing editorial copy and skincare files.
