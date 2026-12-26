# SuperbillOrbit

**Free, 100% browser-local Superbill + Good Faith Estimate (GFE) generator for US mental health clinicians.**

Live: https://superbillorbit.runlocaltools.com/

A solo therapist needs an itemized out-of-network **superbill** for a client and a No Surprises Act **Good Faith Estimate** for a self-pay client. SuperbillOrbit makes both in the browser tab already open on the clinician's own computer — with no account, no subscription, no server, no upload and no advertising scripts. Optional Google Analytics 4 is off by default and runs only after the visitor accepts cookies.

## Features

- **Superbill generator** — provider profile (name, credentials, NPI, tax ID/EIN, license, address, contact), client & insurance details, repeatable session rows (date of service, CPT preset or manual code, modifier, place of service 11/02/10/…, ICD-10, charge, paid, balance), automatic totals.
- **Good Faith Estimate generator** — expected items or services with CPT, frequency, session count, unit fee and line total; total expected cost, average per session, estimated plan length; expected diagnosis; the standard "Right to a Good Faith Estimate" notice (including the $400 dispute right, www.cms.gov/nosurprises, 1-800-985-3059) and statutory disclaimers.
- **Claim & compliance checks** — required fields, NPI Luhn checksum, EIN format, ICD-10 shape, date sanity (DOS before DOB), duplicate date + CPT + POS rows, telehealth modifier 95/93 hint for POS 02/10, totals and balance.
- **Local provider profile & session presets** — stored in this browser's localStorage only when you press Save (1 provider profile + 3 session presets on Free; Pro: unlimited profiles and presets).
- **Pro ($19 one-time)** — Gumroad https://2chil.gumroad.com/l/superbillorbit-pro · product ID `qBs_UcXkTxqDeP_aEx24pA==` · `assets/pro.js` (`window.SuperbillPro`): unlimited saved profiles/presets, monthly batch ZIP (one superbill PDF per client), clinic logo and custom footer. Storage keys `superbillorbit_pro_license`, `superbillorbit_pro_profiles_v1`, `superbillorbit_pro_brand_v1`.
- **Local case JSON backup** — download / restore a case file you keep on your device. Client details are never saved automatically.
- **Letter-size vector PDF** — built in the browser with pdf-lib; no watermark, no brand in the document body; printable HTML view (print CSS outputs only the document).
- **Static pages** — generator, FAQ, about, privacy policy, superbill template guide, Good Faith Estimate guide, mental health superbill template, No Surprises Act GFE template, SimplePractice superbill alternative, SimplePractice alternative, 404, robots.txt, sitemap.xml (10 URLs).

## Privacy architecture

- Static site only — no backend, no API calls, no ads, no external fonts or CDNs. Optional Google Analytics 4 (`G-42EZ5HK28S`) runs under Consent Mode v2: `analytics_storage` denied by default, cookie banner + footer Cookie settings (`superbillorbit_consent`), and after Accept only anonymous page views and button events (`pdf_export`, `pro_gate_click`, `pro_buy_click`, `pro_activate`) — never PHI, client details, codes or fees.
- Content-Security-Policy: `script-src 'self' https://www.googletagmanager.com` (GA init in same-origin `assets/ga-init.js`, no inline script); `connect-src https://api.gumroad.com https://www.google-analytics.com https://analytics.google.com https://*.google-analytics.com https://www.googletagmanager.com` on every page; `img-src 'self' data: blob: https://www.google-analytics.com https://*.google-analytics.com`; `object-src 'none'; base-uri 'self'; form-action 'none'`.
- Client details live in tab memory only. The optional localStorage keys are `superbillorbit_provider_v1`, `superbillorbit_presets_v1`, the cookie choice `superbillorbit_consent`, and (with Pro) `superbillorbit_pro_profiles_v1`, `superbillorbit_pro_brand_v1`, `superbillorbit_pro_license`.
- pdf-lib 1.17.1 (MIT) is served from `assets/vendor/pdf-lib.min.js`.

Verify it yourself: open DevTools → Network, fill the form and download a PDF. Only files from this site are requested; no request carries form data.

## Project layout

```
index.html                     Generator UI + landing + JSON-LD
faq.html, about.html, privacy.html
superbill-template.html        Long-tail guide
simplepractice-superbill-alternative.html  SimplePractice superbill alternative (pSEO comparison)
simplepractice-alternative.html  SimplePractice alternative (pSEO comparison)
good-faith-estimate-generator.html
mental-health-superbill-template.html / no-surprises-act-gfe-template.html
404.html, robots.txt, sitemap.xml, .nojekyll
assets/style.css               Dark teal theme + white Letter paper preview + print CSS
assets/app.js                  State, calculations, checks, preview, PDF generation
assets/data.js                 CPT presets, POS codes, state license titles, ICD-10 subset, GFE notice
assets/site.js                 Mobile nav helper for static pages
assets/ga-init.js              GA4 + Consent Mode v2 init (same-origin script for the strict CSP)
assets/consent.js              Cookie consent banner
assets/favicon.svg, og-image.png
assets/vendor/pdf-lib.min.js   pdf-lib 1.17.1 (MIT)
tests/e2e.py                   Local end-to-end test (Playwright + PyMuPDF)
tests/test_live.py             Live (GitHub Pages) end-to-end test
THIRD_PARTY_LICENSES.md
```

## Tests

```bash
# local (serves site/ on 127.0.0.1 and drives headless Chromium)
FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \
LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \
python3 tests/e2e.py

# live
FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \
LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \
python3 tests/test_live.py
```

The local test verifies static files and metadata, sample data, multi-session totals, adding/removing rows, editing sessions, presets, provider profile storage, JSON backup/restore, validation messages (bad NPI, EIN, ICD-10, telehealth modifier, duplicates), Superbill and GFE PDF downloads re-parsed with PyMuPDF (Letter size, vector text, amounts, notice text, no watermark), print CSS, mobile 390×844 layout, and a network audit (zero non-local requests, zero request bodies, zero console/page errors).

## Disclaimers

Not legal or medical billing advice or HIPAA compliance certification. Verify codes and No Surprises Act requirements independently. SuperbillOrbit is a document generator, not a covered entity, and does not provide a business associate agreement (BAA). CPT® is a registered trademark of the American Medical Association. ICD-10-CM is maintained by CDC/NCHS.

SuperbillOrbit is part of the [RunLocalTools](https://runlocaltools.com/) family of private browser tools.
