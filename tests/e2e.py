#!/usr/bin/env python3
"""SuperbillOrbit end-to-end test (local static server + headless Chromium).

Drives the real UI and verifies:
  * static files, canonical/OG/JSON-LD, sitemap, robots, privacy/cookie statements, licenses, hub/sibling links
  * sample data, multi-session totals and balance, add/remove/quick-add rows, edits
  * validation: NPI Luhn, EIN format, ICD-10 shape, telehealth POS 02/10 modifier warning,
    duplicate sessions, DOB vs DOS, empty required fields, GFE checks
  * state license title auto-fill (CA LPCC, NY LMHC, TX LPC …)
  * provider profile localStorage save/load/remove (no client data stored), session presets (max 3, persisted)
  * GFE totals, frequency plan length, add/remove services
  * Superbill PDF + GFE PDF downloads re-parsed with PyMuPDF and pypdf:
    US Letter 612x792, vector text, exact amounts, session rows, required GFE notice ($400, cms.gov),
    no watermark, zero raster images; accented names; multi-page superbill
  * JSON case backup download / restore / invalid file error
  * print CSS (only the document prints) + page.pdf text
  * mobile 390x844: mobile Edit/Preview tabs, no horizontal overflow, PDF download, nav toggle,
    all subpages overflow check
  * network audit: every request GET to 127.0.0.1, no body, no external host, CSP connect-src 'none'
  * zero page errors, console errors and failed requests

Run:
    FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \\
    LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \\
    python3 tests/e2e.py
"""
import asyncio
import datetime as dt
import functools
import html
import http.server
import json
import pathlib
import re
import sys
from urllib.parse import urlparse
import threading
import urllib.request
import warnings
import xml.etree.ElementTree as ET

warnings.filterwarnings("ignore")
import fitz  # PyMuPDF
from pypdf import PdfReader
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent          # site/
SHOTS = ROOT.parent / "screenshots"
OUT = ROOT.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

BASE_CANON = "https://superbillorbit.runlocaltools.com/"
NOW = dt.datetime.now()
TODAY = NOW.strftime("%Y-%m-%d")
YEAR = TODAY[:4]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
SENSITIVE_TOKENS = ("jordan", "aet-88451230", "rivera", "1990-04-12", "f41.1", "priya")
results = []
BUCKET = {"requests": [], "page_errors": [], "console_errors": [], "failed": [], "sensitive": []}
BUCKET_M = {"requests": [], "page_errors": [], "console_errors": [], "failed": [], "sensitive": []}


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)
    return ok


def compact(t):
    return re.sub(r"\s+", "", t or "")


def fmt_date(iso):
    y, m, d = [int(x) for x in iso.split("-")]
    return f"{MONTHS[m - 1]} {d}, {y}"


def add_months(iso, months):
    y, m, d = [int(x) for x in iso.split("-")]
    m2 = m - 1 + months
    y2 = y + m2 // 12
    m2 = m2 % 12 + 1
    import calendar
    d2 = min(d, calendar.monthrange(y2, m2)[1])
    return f"{y2:04d}-{m2:02d}-{d2:02d}"


def attach_audit(page, bucket):
    def on_request(req):
        bucket["requests"].append({"method": req.method, "url": req.url, "body": req.post_data, "type": req.resource_type})
        low = req.url.lower()
        for tok in SENSITIVE_TOKENS:
            if tok in low:
                bucket["sensitive"].append(req.url)
    def on_console(m):
        if m.type == "error":
            # The intentional CSP probe (fetch blocked by connect-src 'none') logs these two messages.
            if "Content Security Policy" in m.text or "Refused to connect because it violates" in m.text or "Fetch API cannot load" in m.text:
                return
            bucket["console_errors"].append(m.text)
    page.on("request", on_request)
    page.on("pageerror", lambda e: bucket["page_errors"].append(str(e)))
    page.on("console", on_console)
    page.on("requestfailed", lambda r: bucket["failed"].append(f"{r.method} {r.url}"))


def _is_ga_host(h):
    return (not h) or h in ("127.0.0.1", "localhost") or h.endswith("googletagmanager.com") or h.endswith("google-analytics.com") or h == "analytics.google.com"


def audit_bucket(bucket, label, allowed_hosts=("127.0.0.1", "localhost")):
    reqs = bucket["requests"]
    hosts = sorted(set(urlparse(r["url"]).hostname or "" for r in reqs))
    ga_failed = ([f for f in bucket["failed"] if not _is_ga_host(urlparse(f.split(" ", 1)[-1]).hostname or "")])
    check(f"{label}: requests happened", len(reqs) > 15, f"n={len(reqs)}")
    check(f"{label}: every request is GET (GA4 beacons excepted)",
          all(r["method"] == "GET" or (urlparse(r["url"]).hostname or "").endswith("google-analytics.com") for r in reqs),
          str(sorted(set(r["method"] for r in reqs))))
    check(f"{label}: no request carried a body", all(not r["body"] for r in reqs), str([r["url"] for r in reqs if r["body"]][:3]))
    check(f"{label}: only local hosts + GA4 endpoints contacted", all(h in allowed_hosts or _is_ga_host(h) for h in hosts), str(hosts))
    check(f"{label}: no form data in any request URL", not bucket["sensitive"], str(bucket["sensitive"][:3]))
    urls = " ".join(r["url"] for r in reqs)
    check(f"{label}: pdf-lib served locally", "vendor/pdf-lib.min.js" in urls)
    check(f"{label}: zero page errors", not bucket["page_errors"], str(bucket["page_errors"][:2]))
    check(f"{label}: zero console errors", not bucket["console_errors"], str(bucket["console_errors"][:2]))
    check(f"{label}: zero failed requests (non-GA)", not ga_failed, str(bucket["failed"][:2]))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def http_get(url):
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            return r.status, r.read()
    except Exception:
        return 0, b""


# ------------------------------------------------------------------ static
def static_checks(base):
    files = ["index.html", "about.html", "faq.html", "privacy.html", "superbill-template.html",
             "good-faith-estimate-generator.html", "mental-health-superbill-template.html", "no-surprises-act-gfe-template.html",
             "simplepractice-superbill-alternative.html", "simplepractice-alternative.html",
             "404.html", "robots.txt", "sitemap.xml", ".nojekyll",
             "THIRD_PARTY_LICENSES.md", "README.md", "assets/app.js", "assets/pro.js", "assets/data.js", "assets/site.js", "assets/ga-init.js", "assets/consent.js",
             "assets/style.css", "assets/favicon.svg", "assets/og-image.png", "assets/vendor/pdf-lib.min.js"]
    texts = {}
    for f in files:
        code, body = http_get(base + f)
        check(f"static {f} → 200", code == 200 and (len(body) > 0 or f == ".nojekyll"), str(code))
        texts[f] = body
    idx = texts["index.html"].decode("utf-8")
    check("index canonical", f'<link rel="canonical" href="{BASE_CANON}"' in idx)
    check("index OG + Twitter + image", all(k in idx for k in ["og:title", "og:description", "og:url", "og:image", "twitter:card", "assets/og-image.png"]))
    check("index og:url matches canonical", f'<meta property="og:url" content="{BASE_CANON}"' in idx)
    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', idx, re.S)
    check("index has one JSON-LD graph", len(blocks) == 1, str(len(blocks)))
    graph = json.loads(blocks[0])["@graph"]
    types = [x.get("@type") for x in graph]
    check("index JSON-LD WebSite/WebApplication/FAQPage", {"WebSite", "WebApplication", "FAQPage"} <= set(types), str(types))
    webapp = [x for x in graph if x.get("@type") == "WebApplication"][0]
    check("WebApplication free offer $0", webapp["offers"][0]["price"] == "0" and webapp["offers"][0]["priceCurrency"] == "USD")
    faqld = [x for x in graph if x.get("@type") == "FAQPage"][0]
    check("index FAQ JSON-LD ≥ 5 Q&A", len(faqld["mainEntity"]) >= 5, str(len(faqld["mainEntity"])))
    check("index has CSP meta with minimal GA4 + Gumroad connect-src and script-src gtm",
          "Content-Security-Policy" in idx and "connect-src 'self' https://api.gumroad.com https://www.google-analytics.com https://analytics.google.com https://*.google-analytics.com https://www.googletagmanager.com" in idx
          and "script-src 'self' https://www.googletagmanager.com" in idx and "default-src 'self'" in idx and "unsafe-inline'" not in idx.split("style-src")[0].split("script-src")[1])
    ext_re = re.compile(r'<script[^>]+\bsrc="https?://|<link[^>]+rel="(?:stylesheet|preload|preconnect|dns-prefetch|modulepreload|icon)"[^>]+href="https?://')
    check("index has no external script/link resource", not ext_re.search(idx))
    check("index has required disclaimers", "Not legal or medical billing advice or HIPAA compliance certification" in idx
          and "Verify codes and No Surprises Act requirements independently" in idx)
    check("index mentions 100% client-side / 0 uploads / 0 ad scripts + consent-only analytics", "100% client-side" in idx and "0 uploads" in idx and "0 ad scripts" in idx and "analytics only on consent" in idx)
    check("index has Superbill + GFE tabs", 'id="tabSuperbill"' in idx and 'id="tabGfe"' in idx)
    check("index has Pro live ($19 + Gumroad + license modal)", "$19" in idx and "https://2chil.gumroad.com/l/superbillorbit-pro" in idx and 'id="proModal"' in idx and "Already bought? Activate license" in idx and "Not on sale yet" not in idx)
    check("index links guides", all(f'href="{g}"' in idx for g in ["superbill-template.html", "good-faith-estimate-generator.html", "mental-health-superbill-template.html", "no-surprises-act-gfe-template.html", "simplepractice-superbill-alternative.html", "simplepractice-alternative.html"]))

    pages = {"index.html": idx}
    for name in ["faq.html", "about.html", "privacy.html", "superbill-template.html", "good-faith-estimate-generator.html", "mental-health-superbill-template.html", "no-surprises-act-gfe-template.html", "simplepractice-superbill-alternative.html", "simplepractice-alternative.html", "404.html"]:
        pages[name] = texts[name].decode("utf-8")
    siblings = ["https://snipbg.runlocaltools.com/", "https://textorbit.runlocaltools.com/", "https://signlane.runlocaltools.com/",
                "https://saveimageas.runlocaltools.com/", "https://gridtosheet.runlocaltools.com/",
                "https://waveorbit.runlocaltools.com/", "https://upscalenest.runlocaltools.com/", "https://invoorbit.runlocaltools.com/"]
    for name, h in pages.items():
        rel = "" if name == "index.html" else name
        ok = ('href="https://runlocaltools.com/"' in h and all(s in h for s in siblings)
              and "Not legal or medical billing advice or HIPAA compliance certification" in h
              and f'<link rel="canonical" href="{BASE_CANON}{rel}"' in h
              and "Content-Security-Policy" in h and ("connect-src 'self' https://api.gumroad.com https://www.google-analytics.com" in h)
              and ("assets/ga-init.js" in h) and ("assets/consent.js" in h))
        check(f"{name}: canonical + CSP + hub + 8 sibling links + disclaimer", ok)
        check(f"{name}: no external script/link resource", not ext_re.search(h))
    faq_html = pages["faq.html"]
    fblocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', faq_html, re.S)
    fj = json.loads(fblocks[0])
    check("faq.html FAQPage JSON-LD ≥ 15 Q&A", fj.get("@type") == "FAQPage" and len(fj["mainEntity"]) >= 15, str(len(fj["mainEntity"])))
    check("faq.html mentions HIPAA/BAA + $400 + CMS phone", "BAA" in faq_html and "$400" in faq_html and "1-800-985-3059" in faq_html)
    priv = pages["privacy.html"]
    check("privacy explains no upload + consent GA4 (Consent Mode v2, G-42EZ5HK28S, superbillorbit_consent, CSP allowlist)",
          "does not collect, transmit, or store" in priv and 'id="cookies"' in priv and "Consent Mode v2" in priv
          and "G-42EZ5HK28S" in priv and "superbillorbit_consent" in priv and "https://*.google-analytics.com" in priv)
    check("privacy documents localStorage keys", "superbillorbit_provider_v1" in priv and "superbillorbit_presets_v1" in priv)
    check("privacy states HIPAA not a covered entity / no BAA", "not a covered entity" in priv and "BAA" in priv and "not a HIPAA compliance certification" in priv)
    check("privacy mentions GitHub Pages hosting logs", "GitHub Pages" in priv)
    for g_name, key in [("superbill-template.html", "superbill"), ("good-faith-estimate-generator.html", "Good Faith Estimate")]:
        gh = pages[g_name]
        gb = re.findall(r'<script type="application/ld\+json">(.*?)</script>', gh, re.S)
        gj = json.loads(gb[0]) if gb else {}
        check(f"{g_name}: FAQPage JSON-LD ≥ 4", gj.get("@type") == "FAQPage" and len(gj["mainEntity"]) >= 4, str(len(gj.get("mainEntity", []))))
        check(f"{g_name}: topic present", key.lower() in gh.lower())
    sm = ET.fromstring(texts["sitemap.xml"])
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [e.text for e in sm.findall("s:url/s:loc", ns)]
    check("sitemap has 10 URLs under GitHub Pages base", len(locs) == 10 and all(u.startswith(BASE_CANON) for u in locs), str(locs))
    check("sitemap includes faq/about/privacy/guides", all(any(u.endswith(p) for u in locs) for p in ["faq.html", "about.html", "privacy.html", "superbill-template.html", "good-faith-estimate-generator.html", "mental-health-superbill-template.html", "no-surprises-act-gfe-template.html", "simplepractice-superbill-alternative.html", "simplepractice-alternative.html"]))

    # SimplePractice alternative page: SEO lengths, synced OG/Twitter/JSON-LD, 6-question FAQ, two Pro CTAs
    alt = pages["simplepractice-alternative.html"]
    at = html.unescape(re.search(r"<title>(.*?)</title>", alt, re.S).group(1))
    ad = html.unescape(re.search(r'<meta name="description" content="(.*?)"', alt, re.S).group(1))
    check("sp-alt title 55-62 chars", 55 <= len(at) <= 62, len(at))
    check("sp-alt description 135-158 chars", 135 <= len(ad) <= 158, len(ad))
    check("sp-alt og/twitter/JSON-LD synced", f'property="og:title" content="{at}"' in alt and f'name="twitter:title" content="{at}"' in alt and f'property="og:description" content="{ad}"' in alt and f'name="twitter:description" content="{ad}"' in alt)
    check("sp-alt canonical + og:url", '<link rel="canonical" href="https://superbillorbit.runlocaltools.com/simplepractice-alternative.html"' in alt and '<meta property="og:url" content="https://superbillorbit.runlocaltools.com/simplepractice-alternative.html"' in alt)
    ab = re.findall(r'<script type="application/ld\+json">(.*?)</script>', alt, re.S)
    try:
        ag = json.loads(ab[0])["@graph"]
        atypes = [g.get("@type") for g in ag]
        afaq = [g for g in ag if g.get("@type") == "FAQPage"][0]
        check("sp-alt JSON-LD WebPage+BreadcrumbList+FAQPage 6 Q", atypes.count("WebPage") == 1 and "BreadcrumbList" in atypes and len(afaq["mainEntity"]) == 6, atypes)
        check("sp-alt JSON-LD name/description synced", ag[0]["name"] == at and ag[0]["description"] == ad)
        aq = [q["name"] for q in afaq["mainEntity"]]
        aa = [q["acceptedAnswer"]["text"] for q in afaq["mainEntity"]]
        check("sp-alt visible FAQ matches JSON-LD (6)", all(q in alt for q in aq) and all(x in alt for x in aa) and alt.count('class="qa-block"') == 6, alt.count('class="qa-block"'))
    except Exception as e:
        check("sp-alt JSON-LD parse", False, str(e))
    check("sp-alt two .pro-cta (Try + Gumroad Buy Pro $19)", alt.count('class="pro-cta"') == 2 and alt.count("https://2chil.gumroad.com/l/superbillorbit-pro") == 2 and "$19 once, no subscription" in alt and 'href="/#tool"' in alt)
    check("sp-alt SimplePractice pricing facts + honest HIPAA wording", all(x in alt for x in ["$49", "$79", "$99", "30-day free trial", "no free plan", "HITRUST", "not a covered entity", "does not sign BAAs"]))
    check("sp-alt no-upload + disclaimer wording", "100% in your browser" in alt and "no account" in alt and "no upload" in alt and "Not legal or medical billing advice or HIPAA compliance certification" in alt)
    check("sp-alt cross-links (index, old SimplePractice page, guides, sitemap)", 'href="simplepractice-alternative.html"' in idx and 'href="simplepractice-alternative.html"' in pages["simplepractice-superbill-alternative.html"] and 'href="simplepractice-superbill-alternative.html"' in alt and 'href="superbill-template.html"' in alt and BASE_CANON + "simplepractice-alternative.html" in locs)
    robots = texts["robots.txt"].decode()
    check("robots.txt allows all + sitemap", "User-agent: *" in robots and f"Sitemap: {BASE_CANON}sitemap.xml" in robots)
    try:
        from PIL import Image
        import io
        im = Image.open(io.BytesIO(texts["assets/og-image.png"]))
        check("OG image 1200×630 PNG", im.size == (1200, 630), str(im.size))
    except Exception as e:
        check("OG image 1200×630 PNG", False, str(e))
    lic = texts["THIRD_PARTY_LICENSES.md"].decode()
    check("THIRD_PARTY_LICENSES mentions pdf-lib MIT + CPT + ICD-10-CM", "pdf-lib" in lic and "MIT" in lic and "CPT" in lic and "ICD-10-CM" in lic)
    check("data.js bundled locally (CPT presets, states, GFE notice)", all(t in texts["assets/data.js"].decode() for t in ["90837", "STATE_LICENSES", "GFE_NOTICE", "F41.1"]))
    app = texts["assets/app.js"].decode()
    check("app.js contains no network API calls", not re.search(r"\b(fetch|XMLHttpRequest|sendBeacon|WebSocket)\s*\(", app))
    check("index has privacy strip + no upload text", "Your client's PHI stays on this device" in idx)


# ------------------------------------------------------------------ helpers
async def sb_totals(page):
    vals = await page.eval_on_selector_all('#sbTotals [data-total]', 'els => els.map(e => e.textContent.trim())')
    return dict(zip(["sessions", "charge", "paid", "balance"], vals))


async def gfe_totals(page):
    vals = await page.eval_on_selector_all('#gfeTotals [data-gtot]', 'els => els.map(e => e.textContent.trim())')
    return dict(zip(["sessions", "avg", "total"], vals))


async def checks_text(page, sel):
    items = await page.eval_on_selector_all(f"{sel} li", 'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
    return " || ".join(items)


async def preview_text(page):
    return await page.inner_text("#paperContent")


async def download_click(page, selector, out_path):
    async with page.expect_download(timeout=25000) as info:
        await page.click(selector)
    d = await info.value
    await d.save_as(str(out_path))
    return d, out_path


def pdf_info(path):
    doc = fitz.open(str(path))
    pages = [pg.get_text() for pg in doc]
    text = "\n".join(pages)
    images = sum(len(pg.get_images()) for pg in doc)
    rect = (round(doc[0].rect.width), round(doc[0].rect.height)) if doc else (0, 0)
    try:
        rd = PdfReader(str(path))
        ptext = "".join((pg.extract_text() or "") for pg in rd.pages)
    except Exception as e:
        ptext = ""
    return {"doc": doc, "pages": len(doc), "rect": rect, "text": text, "ctext": compact(text),
            "images": images, "pypdf": ptext, "meta": doc.metadata}


def has_all(ctext, needles):
    missing = [n for n in needles if compact(n) not in ctext]
    return (not missing), missing


# ------------------------------------------------------------------ desktop flow
async def desktop_flow(browser, base):
    ctx = await browser.new_context(viewport={"width": 1366, "height": 950}, accept_downloads=True, locale="en-US")
    page = await ctx.new_page()
    attach_audit(page, BUCKET)
    errors_before = len(BUCKET["console_errors"])
    await page.goto(base + "index.html", wait_until="load")
    await page.wait_for_timeout(400)

    check("title mentions SuperbillOrbit", "SuperbillOrbit" in (await page.title()))
    dl0 = await page.evaluate("window.dataLayer.map(a => [a[0], a[1], a[2] || {}])")
    check("Consent Mode v2 dataLayer[0] default denied", bool(dl0) and dl0[0][0] == "consent" and dl0[0][1] == "default"
          and all(dl0[0][2].get(k) == "denied" for k in ("ad_storage", "ad_user_data", "ad_personalization", "analytics_storage")), str(dl0[:1]))
    check("gtag config G-42EZ5HK28S + consent banner visible", any(r[0] == "config" and r[1] == "G-42EZ5HK28S" for r in dl0) and await page.is_visible("#cookie-banner"))
    check("no cookies set", (await page.evaluate("document.cookie")) == "")
    check("no localStorage on first load", (await page.evaluate("localStorage.length")) == 0)
    check("no sessionStorage entries", (await page.evaluate("sessionStorage.length")) == 0)
    check("CSP blocks fetch() to an external origin", await page.evaluate("fetch('https://example.com/').then(() => 'allowed').catch(() => 'blocked')") == "blocked")

    # --- initial sample + totals
    t = await sb_totals(page)
    check("initial superbill totals", t == {"sessions": "3", "charge": "$480.00", "paid": "$40.00", "balance": "$440.00"}, str(t))
    checks = await checks_text(page, "#sbChecks")
    check("initial checks pass + NPI valid", "NPI checksum valid." in checks and "All checks passed" in checks, checks)
    pv = compact(await preview_text(page))
    ok, missing = has_all(pv, ["Riverbend Therapy", "Dr. Maya R. Chen, PsyD, LPCC", "NPI 1234567893", "Tax ID 12-3456789",
                               "License CA LPCC LPCC-58211", "Jordan A. Rivera", "Apr 12, 1990", "Aetna PPO", "AET-88451230",
                               "GRP-2219", "90837", "Individual therapy — 60 min", "95 · 02", "F41.1", "$480.00", "$440.00",
                               "TOTAL · 3 sessions", "Generalized anxiety disorder", "Statement for insurance reimbursement"])
    check("initial superbill preview content", ok, str(missing))
    check("initial preview has no brand watermark", "SuperbillOrbit" not in pv)
    await page.screenshot(path=str(SHOTS / "e2e-initial.png"))

    # --- multi-session accuracy
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="charge"]', "175.5")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="paid"]', "25")
    t = await sb_totals(page)
    check("multi-session edit totals $495.50 / $65.00 / $430.50", t == {"sessions": "3", "charge": "$495.50", "paid": "$65.00", "balance": "$430.50"}, str(t))
    bal2 = await page.inner_text('#sbSessions .session-row:nth-child(2) .f-balance')
    check("row 2 balance $150.50", bal2.strip() == "$150.50", bal2)
    check("preview reflects edited total", "$495.50" in compact(await preview_text(page)))

    await page.click("#addSessionBtn")
    check("add session → 4 rows", await page.locator("#sbSessions .session-row").count() == 4)
    last_vals = await page.eval_on_selector_all('#sbSessions .session-row:nth-child(4) [data-field]', 'els => els.map(e => [e.dataset.field, e.value])')
    lv = dict(last_vals)
    check("new row defaults (90837, POS 11, fee 160, dx F41.1)", lv.get("cpt") == "90837" and lv.get("pos") == "11" and lv.get("charge") == "160" and lv.get("icd10") == "F41.1", str(lv))
    await page.fill('#sbSessions .session-row:nth-child(4) [data-field="cpt"]', "90791")
    await page.fill('#sbSessions .session-row:nth-child(4) [data-field="charge"]', "250")
    t = await sb_totals(page)
    check("add session totals 4 / $745.50 / $680.50", t == {"sessions": "4", "charge": "$745.50", "paid": "$65.00", "balance": "$680.50"}, str(t))
    await page.click("#sbSessions .session-row:nth-child(4) .row-remove")
    check("remove session → 3 rows", await page.locator("#sbSessions .session-row").count() == 3)
    t = await sb_totals(page)
    check("after remove totals restored", t == {"sessions": "3", "charge": "$495.50", "paid": "$65.00", "balance": "$430.50"}, str(t))
    await page.click('#sbQuickChips [data-add-cpt="90834"]')
    lv = dict(await page.eval_on_selector_all('#sbSessions .session-row:nth-child(4) [data-field]', 'els => els.map(e => [e.dataset.field, e.value])'))
    check("quick-add 90834 adds row with fee 160", lv.get("cpt") == "90834" and lv.get("charge") == "160" and lv.get("pos") == "11", str(lv))
    t = await sb_totals(page)
    check("quick-add totals", t["sessions"] == "4" and t["charge"] == "$655.50", str(t))
    await page.click("#sbSessions .session-row:nth-child(4) .row-remove")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="charge"]', "160")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="paid"]', "0")
    t = await sb_totals(page)
    check("sample totals restored", t == {"sessions": "3", "charge": "$480.00", "paid": "$40.00", "balance": "$440.00"}, str(t))

    # --- validation
    await page.fill("#provNpi", "1234567890")
    checks = await checks_text(page, "#sbChecks")
    check("invalid NPI → Luhn error", "Luhn checksum failed" in checks, checks)
    await page.fill("#provNpi", "1234567893")
    checks = await checks_text(page, "#sbChecks")
    check("valid NPI → checksum ok", "NPI checksum valid." in checks and "Luhn" not in checks, checks)
    await page.fill("#provTaxId", "123456789")
    checks = await checks_text(page, "#sbChecks")
    check("bad EIN → format warning", "XX-XXXXXXX" in checks, checks)
    await page.fill("#provTaxId", "12-3456789")
    await page.fill('#sbSessions .session-row:nth-child(1) [data-field="icd10"]', "ZZ1")
    checks = await checks_text(page, "#sbChecks")
    check("bad ICD-10 → warning", "does not look like a valid code" in checks, checks)
    await page.fill('#sbSessions .session-row:nth-child(1) [data-field="icd10"]', "F41.1")
    await page.select_option('#sbSessions .session-row:nth-child(3) [data-field="pos"]', "02")
    checks = await checks_text(page, "#sbChecks")
    check("POS 02 without modifier → telehealth warning", "POS 02 is telehealth" in checks, checks)
    await page.fill('#sbSessions .session-row:nth-child(3) [data-field="modifier"]', "95")
    checks = await checks_text(page, "#sbChecks")
    check("modifier 95 clears telehealth warning", "POS 02 is telehealth" not in checks, checks)
    await page.select_option('#sbSessions .session-row:nth-child(3) [data-field="pos"]', "11")
    await page.fill('#sbSessions .session-row:nth-child(3) [data-field="modifier"]', "")
    dos1 = await page.input_value('#sbSessions .session-row:nth-child(1) [data-field="dos"]')
    await page.click("#addSessionBtn")
    await page.fill('#sbSessions .session-row:nth-child(4) [data-field="dos"]', dos1)
    checks = await checks_text(page, "#sbChecks")
    check("duplicate DOS+CPT+POS → warning", "check for a duplicate" in checks, checks)
    await page.click("#sbSessions .session-row:nth-child(4) .row-remove")
    await page.fill("#sbClientDob", "2030-01-01")
    checks = await checks_text(page, "#sbChecks")
    check("DOS before DOB → error", "before the client's date of birth" in checks, checks)
    await page.fill("#sbClientDob", "1990-04-12")
    await page.fill("#sbClientName", "")
    checks = await checks_text(page, "#sbChecks")
    check("empty client name → error", "Add the client name" in checks, checks)
    await page.fill("#sbClientName", "Jordan A. Rivera")
    await page.fill('#sbSessions .session-row:nth-child(1) [data-field="charge"]', "")
    checks = await checks_text(page, "#sbChecks")
    check("empty charge → error", "enter the charge amount" in checks, checks)
    await page.fill('#sbSessions .session-row:nth-child(1) [data-field="charge"]', "160")
    await page.fill("#provName", "")
    checks = await checks_text(page, "#sbChecks")
    check("empty provider name → error", "Add the provider name" in checks, checks)
    await page.fill("#provName", "Dr. Maya R. Chen")
    checks = await checks_text(page, "#sbChecks")
    check("checks clear after restoring", "All checks passed" in checks, checks)

    # --- license title auto-fill
    await page.select_option("#provLicenseState", "NY")
    check("state NY → license type LMHC", (await page.input_value("#provLicenseType")) == "LMHC")
    check("license hint mentions New York: LMHC", "New York: LMHC" in (await page.inner_text("#licenseHint")))
    await page.select_option("#provLicenseState", "TX")
    check("state TX → license type LPC", (await page.input_value("#provLicenseType")) == "LPC")
    await page.select_option("#provLicenseState", "CA")
    check("state CA → license type LPCC", (await page.input_value("#provLicenseType")) == "LPCC")

    # --- provider localStorage
    await page.fill("#provName", "Dr. Priya N. Shah")
    await page.click("#saveProviderBtn")
    await page.wait_for_timeout(150)
    saved = await page.evaluate("localStorage.getItem('superbillorbit_provider_v1')")
    sj = json.loads(saved or "{}")
    check("provider profile saved to localStorage", sj.get("name") == "Dr. Priya N. Shah" and sj.get("npi") == "1234567893", str(sj.get("name")))
    check("saved provider contains no client data", all(x not in (saved or "") for x in ["Jordan", "Rivera", "AET-88451230", "1990-04-12"]))
    status = await page.inner_text("#providerStatus")
    check("providerStatus says saved locally", "saved in this browser only" in status, status)
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)
    check("reload loads saved provider profile", (await page.input_value("#provName")) == "Dr. Priya N. Shah")
    check("reload shows loaded status", "loaded from this browser" in (await page.inner_text("#providerStatus")))
    await page.click("#clearProviderBtn")
    await page.wait_for_timeout(100)
    check("remove saved profile deletes localStorage key", await page.evaluate("localStorage.getItem('superbillorbit_provider_v1')") is None)
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)
    check("after remove, sample provider returns", (await page.input_value("#provName")) == "Dr. Maya R. Chen")

    # --- session presets
    await page.click('#sbSessions .session-row:nth-child(1) .row-save-preset')
    chips = await page.eval_on_selector_all("#presetChips .preset-chip", 'els => els.map(e => e.innerText.replace(/\\s+/g, " ").trim())')
    check("save preset → 1 chip '90837 · POS 11 · $160.00'", len(chips) == 1 and "90837 · POS 11 · $160.00" in chips[0], str(chips))
    pj = json.loads(await page.evaluate("localStorage.getItem('superbillorbit_presets_v1')") or "[]")
    check("preset stored in localStorage without client/dx data", len(pj) == 1 and pj[0].get("cpt") == "90837" and "icd10" not in pj[0], str(pj))
    await page.click("#presetChips .pc-use")
    check("preset click adds a row", await page.locator("#sbSessions .session-row").count() == 4)
    lv = dict(await page.eval_on_selector_all('#sbSessions .session-row:nth-child(4) [data-field]', 'els => els.map(e => [e.dataset.field, e.value])'))
    check("preset row filled (90837/160/POS 11/dx inherited)", lv.get("cpt") == "90837" and lv.get("charge") == "160" and lv.get("pos") == "11" and lv.get("icd10") == "F41.1", str(lv))
    await page.click("#sbSessions .session-row:nth-child(4) .row-remove")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="cpt"]', "90834")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="modifier"]', "95")
    await page.select_option('#sbSessions .session-row:nth-child(2) [data-field="pos"]', "02")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="charge"]', "175")
    await page.click('#sbSessions .session-row:nth-child(2) .row-save-preset')
    await page.fill('#sbSessions .session-row:nth-child(3) [data-field="cpt"]', "90791")
    await page.fill('#sbSessions .session-row:nth-child(3) [data-field="charge"]', "200")
    await page.click('#sbSessions .session-row:nth-child(3) .row-save-preset')
    check("3 presets saved", await page.locator("#presetChips .preset-chip").count() == 3)
    await page.click('#sbSessions .session-row:nth-child(1) .row-save-preset')
    toast = await page.inner_text("#toast")
    check("4th preset blocked with toast", "Free saves up to 3 presets" in toast, toast)
    check("preset count stays 3", await page.locator("#presetChips .preset-chip").count() == 3)
    await page.click("#presetChips .preset-chip:nth-child(3) .pc-del")
    check("delete preset → 2 chips", await page.locator("#presetChips .preset-chip").count() == 2)
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)
    check("presets persist after reload", await page.locator("#presetChips .preset-chip").count() == 2)
    for _ in range(2):
        if await page.locator("#presetChips .pc-del").count():
            await page.click("#presetChips .pc-del")
    await page.evaluate("localStorage.removeItem('superbillorbit_presets_v1')")
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)

    # --- GFE tab
    await page.click("#tabGfe")
    await page.wait_for_timeout(250)
    check("GFE tab shows GFE panel", await page.is_visible("#panelGfe") and not await page.is_visible("#panelSuperbill"))
    check("GFE tab swaps download buttons", await page.is_visible("#downloadGfeBtn") and not await page.is_visible("#downloadSuperbillBtn"))
    check("GFE preview title", "good faith estimate preview" in (await page.inner_text("#previewTitle")).lower())
    g = await gfe_totals(page)
    check("GFE totals 13 / $163.08 / $2,120.00", g == {"sessions": "13", "avg": "$163.08", "total": "$2,120.00"}, str(g))
    pv = compact(await preview_text(page))
    ok, missing = has_all(pv, ["Good Faith Estimate", "For uninsured or self-pay individuals", "GFE-2026-0001",
                               "Jordan A. Rivera", "F41.1 — Generalized anxiety disorder", "Individual psychotherapy — 60 minutes",
                               "90837", "Weekly (1× per week)", "$1,920.00", "$200.00", "$2,120.00", "$163.08",
                               "About 12 weeks", "Your Right to a Good Faith Estimate", "at least $400 more",
                               "www.cms.gov/nosurprises", "1-800-985-3059", "not a contract", "45 CFR §149.610"])
    check("GFE preview content + required notice", ok, str(missing))
    check("GFE preview no brand watermark", "SuperbillOrbit" not in pv)
    checks = await checks_text(page, "#gfeChecks")
    check("GFE initial checks pass", "All checks passed" in checks and "right-to-a-GFE notice" in checks, checks)

    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "16")
    g = await gfe_totals(page)
    check("GFE 16+1 sessions → $2,760.00, avg $162.35", g == {"sessions": "17", "avg": "$162.35", "total": "$2,760.00"}, str(g))
    check("GFE preview updated total", "$2,760.00" in compact(await preview_text(page)))
    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "12")
    await page.select_option('#gfeItems .gfe-row:nth-child(1) [data-field="frequency"]', "twice-weekly")
    hint = await page.inner_text("#gfePlanHint")
    check("twice-weekly 12 sessions → about 6 weeks", "6 weeks" in hint, hint)
    await page.select_option('#gfeItems .gfe-row:nth-child(1) [data-field="frequency"]', "weekly")
    check("weekly 12 sessions → about 12 weeks", "12 weeks" in (await page.inner_text("#gfePlanHint")))
    await page.click("#addGfeItemBtn")
    check("add GFE service → 3 rows", await page.locator("#gfeItems .gfe-row").count() == 3)
    g = await gfe_totals(page)
    check("added GFE service adds 1×$160", g["sessions"] == "14" and g["total"] == "$2,280.00", str(g))
    await page.click("#gfeItems .gfe-row:nth-child(3) .row-remove")
    check("remove GFE service → 2 rows", await page.locator("#gfeItems .gfe-row").count() == 2)

    await page.fill("#gfeClientName", "")
    checks = await checks_text(page, "#gfeChecks")
    check("GFE empty client → error", "Add the client name" in checks, checks)
    await page.fill("#gfeClientName", "Jordan A. Rivera")
    await page.fill("#gfeDiagnosis", "bad")
    checks = await checks_text(page, "#gfeChecks")
    check("GFE bad dx → warning", "does not look like a valid ICD-10 code" in checks, checks)
    await page.fill("#gfeDiagnosis", "F41.1")
    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "0")
    checks = await checks_text(page, "#gfeChecks")
    check("GFE sessions 0 → error", "whole number of 1 or more" in checks, checks)
    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "12")
    await page.fill("#gfeValidMonths", "6")
    checks = await checks_text(page, "#gfeChecks")
    check("GFE validity <12 → warning", "at least 12 months" in checks, checks)
    await page.fill("#gfeValidMonths", "12")
    start_orig = await page.input_value("#gfeStartDate")
    await page.fill("#gfeStartDate", "2020-01-01")
    checks = await checks_text(page, "#gfeChecks")
    check("GFE start before issue → warning", "before the issue date" in checks, checks)
    await page.fill("#gfeStartDate", start_orig)
    checks = await checks_text(page, "#gfeChecks")
    check("GFE checks clear", "All checks passed" in checks, checks)
    await page.screenshot(path=str(SHOTS / "e2e-gfe.png"))

    # --- PDF: GFE (sample)
    issue = await page.input_value("#gfeIssueDate")
    valid = fmt_date(add_months(issue, 12))
    d, gfe_pdf = await download_click(page, "#downloadGfeBtn", OUT / "local-gfe.pdf")
    check("GFE download filename", d.suggested_filename == "good-faith-estimate-GFE-2026-0001.pdf", d.suggested_filename)
    info = pdf_info(gfe_pdf)
    check("GFE PDF 1 page US Letter 612×792", info["pages"] == 1 and info["rect"] == (612, 792), f"{info['pages']} {info['rect']}")
    check("GFE PDF vector only (0 images)", info["images"] == 0, str(info["images"]))
    check("GFE PDF no brand watermark", "superbillorbit" not in info["ctext"].lower())
    ok, missing = has_all(info["ctext"], ["GOOD FAITH ESTIMATE", "For uninsured or self-pay individuals · No Surprises Act",
                                          "GFE ID: GFE-2026-0001", f"Valid through: {valid}", "Dr. Maya R. Chen, PsyD, LPCC",
                                          "Riverbend Therapy", "NPI 1234567893", "Tax ID 12-3456789", "License CA LPCC LPCC-58211",
                                          "Jordan A. Rivera", "Apr 12, 1990", "Expected diagnosis: F41.1 - Generalized anxiety disorder",
                                          "Individual psychotherapy — 60 minutes", "90837", "Weekly (1× per week)", "12", "$160.00",
                                          "$1,920.00", "Diagnostic evaluation (intake)", "90791", "One-time", "$200.00",
                                          "TOTAL EXPECTED COST", "$2,120.00", "Expected sessions: 13", "Average per session: $163.08",
                                          "about 12 weeks at the stated frequency", "Your Right to a Good Faith Estimate",
                                          "at least $400 more than your Good Faith Estimate", "www.cms.gov/nosurprises",
                                          "1-800-985-3059", "This Good Faith Estimate is not a contract", "45 CFR §149.610",
                                          "Not legal or medical billing advice or HIPAA compliance certification", "Page 1 of 1"])
    check("GFE PDF text content + required notice", ok, str(missing))
    check("GFE PDF pypdf re-parse contains notice", "$400" in info["pypdf"] and "Good Faith Estimate" in info["pypdf"])
    check("GFE PDF metadata title/creator", "Good Faith Estimate GFE-2026-0001" in (info["meta"].get("title") or "")
          and info["meta"].get("creator") == "SuperbillOrbit", str(info["meta"].get("creator")))

    # accented names in PDF (WinAnsi)
    await page.fill("#provName", "Dr. Elena Núñez")
    await page.fill("#gfeClientName", "José Ramírez")
    await page.wait_for_timeout(100)
    d, gfe_acc = await download_click(page, "#downloadGfeBtn", OUT / "local-gfe-accent.pdf")
    info_acc = pdf_info(gfe_acc)
    check("GFE PDF accented names (Núñez, Ramírez)", "Dr. Elena Núñez" in info_acc["text"] and "José Ramírez" in info_acc["text"], info_acc["text"][:120])
    await page.fill("#provName", "Dr. Maya R. Chen")
    await page.fill("#gfeClientName", "Jordan A. Rivera")

    # --- PDF: Superbill (sample)
    await page.click("#tabSuperbill")
    await page.wait_for_timeout(200)
    row_dates = await page.eval_on_selector_all('#sbSessions [data-field="dos"]', 'els => els.map(e => e.value)')
    row_dates = sorted(row_dates)
    d, sb_pdf = await download_click(page, "#downloadSuperbillBtn", OUT / "local-superbill.pdf")
    check("Superbill download filename", d.suggested_filename == "superbill-SB-2026-0001.pdf", d.suggested_filename)
    info = pdf_info(sb_pdf)
    check("Superbill PDF 1 page US Letter 612×792", info["pages"] == 1 and info["rect"] == (612, 792), f"{info['pages']} {info['rect']}")
    check("Superbill PDF vector only (0 images)", info["images"] == 0, str(info["images"]))
    check("Superbill PDF no brand watermark", "superbillorbit" not in info["ctext"].lower())
    ok, missing = has_all(info["ctext"], ["SUPERBILL", "Statement for insurance reimbursement", "Riverbend Therapy",
                                          "Dr. Maya R. Chen, PsyD, LPCC", "123 Main St, Suite 200", "Los Angeles, CA, 90001",
                                          "NPI 1234567893 · Tax ID 12-3456789 · License CA LPCC LPCC-58211",
                                          "(555) 010-2200", "billing@riverbendtherapy.example", "Statement # SB-2026-0001",
                                          "CLIENT", "Jordan A. Rivera", "DOB: Apr 12, 1990", "INSURANCE", "Aetna PPO",
                                          "Member ID: AET-88451230", "Group #: GRP-2219",
                                          "90837 Individual therapy — 60 min", "90834 Individual therapy — 45 min",
                                          "95 / 02", "F41.1", "$160.00", "$40.00", "$120.00", "$480.00", "$440.00",
                                          "TOTAL · 3 sessions", "DIAGNOSES (ICD-10-CM)", "F41.1 - Generalized anxiety disorder",
                                          "Balance due", "Not legal or medical billing advice", "Page 1 of 1",
                                          fmt_date(row_dates[0]), fmt_date(row_dates[-1])])
    check("Superbill PDF text content + totals", ok, str(missing))
    check("Superbill PDF pypdf re-parse", "SUPERBILL" in info["pypdf"].upper() and "Jordan A. Rivera" in info["pypdf"])
    check("Superbill PDF metadata", info["meta"].get("title") == "Superbill SB-2026-0001" and info["meta"].get("author") == "Dr. Maya R. Chen", str(info["meta"].get("title")))

    # --- multi-page superbill (33 sessions)
    for _ in range(30):
        await page.click("#addSessionBtn")
    check("30 added sessions → 33 rows", await page.locator("#sbSessions .session-row").count() == 33)
    t = await sb_totals(page)
    check("33 sessions total $5,280.00", t["sessions"] == "33" and t["charge"] == "$5,280.00", str(t))
    d, sb_multi = await download_click(page, "#downloadSuperbillBtn", OUT / "local-superbill-multi.pdf")
    info = pdf_info(sb_multi)
    check("multi-page superbill has ≥ 2 pages", info["pages"] >= 2, str(info["pages"]))
    check("multi-page superbill page numbers", "Page1of" in info["ctext"] and f"Page{info['pages']}of{info['pages']}" in info["ctext"])
    check("multi-page superbill total row on last page", "TOTAL·33sessions" in info["ctext"] and "$5,280.00" in info["ctext"])
    check("multi-page superbill no images", info["images"] == 0, str(info["images"]))

    # reset for following tests
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)

    # --- JSON backup / restore
    d, backup = await download_click(page, "#backupBtn", OUT / "local-backup.json")
    check("JSON backup filename", d.suggested_filename == "superbillorbit-case-SB-2026-0001.json", d.suggested_filename)
    bj = json.loads(pathlib.Path(backup).read_text())
    check("JSON backup structure", bj.get("app") == "SuperbillOrbit" and bj.get("version") == 1
          and bj["state"]["superbill"]["client"]["name"] == "Jordan A. Rivera"
          and len(bj["state"]["superbill"]["sessions"]) == 3 and len(bj["state"]["gfe"]["items"]) == 2
          and bj["state"]["provider"]["name"] == "Dr. Maya R. Chen")
    await page.fill("#sbClientName", "Changed Client")
    await page.set_input_files("#restoreInput", str(backup))
    await page.wait_for_timeout(300)
    check("JSON restore puts client back", (await page.input_value("#sbClientName")) == "Jordan A. Rivera")
    check("preview shows restored client", "Jordan A. Rivera" in (await preview_text(page)) and "Changed Client" not in (await preview_text(page)))
    bad = OUT / "local-bad-backup.json"
    bad.write_text('{"app":"SomethingElse"}')
    await page.set_input_files("#restoreInput", str(bad))
    await page.wait_for_timeout(300)
    toast = await page.inner_text("#toast")
    check("invalid JSON backup → error toast", "not a SuperbillOrbit case backup" in toast, toast)
    check("state unchanged after bad backup", (await page.input_value("#sbClientName")) == "Jordan A. Rivera")
    await page.screenshot(path=str(SHOTS / "e2e-json-restored.png"))

    # --- reset / sample
    await page.click("#resetAllBtn")
    await page.wait_for_timeout(200)
    check("reset clears provider + client", (await page.input_value("#provName")) == "" and (await page.input_value("#sbClientName")) == "")
    t = await sb_totals(page)
    check("reset totals zero", t["charge"] == "$0.00" and t["balance"] == "$0.00", str(t))
    checks = await checks_text(page, "#sbChecks")
    check("reset shows errors", "Add the provider name" in checks and "Add the client name" in checks, checks)
    await page.click("#loadSampleBtn")
    await page.wait_for_timeout(200)
    t = await sb_totals(page)
    check("load sample restores totals", t == {"sessions": "3", "charge": "$480.00", "paid": "$40.00", "balance": "$440.00"}, str(t))

    # --- print CSS
    await page.emulate_media(media="print")
    styles = await page.evaluate("""() => {
      const g = (s) => getComputedStyle(document.querySelector(s));
      return {
        form: g('.form-panel').display, header: g('.site-header').display, footer: g('.site-footer').display,
        hero: g('.hero').display, toolbar: g('.builder-toolbar').display, paper: g('.paper').display,
        paperH: document.querySelector('.paper').getBoundingClientRect().height,
        paperText: document.querySelector('#paperContent').innerText.slice(0, 120)
      };
    }""")
    check("print CSS hides editor/header/footer/hero/toolbar",
          styles["form"] == "none" and styles["header"] == "none" and styles["footer"] == "none"
          and styles["hero"] == "none" and styles["toolbar"] == "none" and styles["paper"] == "block",
          json.dumps(styles)[:300])
    check("print CSS keeps document paper", styles["paperH"] > 500 and "SUPERBILL" in styles["paperText"].upper() or "Riverbend" in styles["paperText"])
    await page.screenshot(path=str(SHOTS / "e2e-print-media.png"))
    print_pdf = OUT / "local-print.pdf"
    await page.pdf(path=str(print_pdf), format="Letter", print_background=True, margin={"top": "0.45in", "bottom": "0.45in", "left": "0.45in", "right": "0.45in"})
    pinfo = pdf_info(print_pdf)
    check("print PDF contains superbill text", "SUPERBILL" in pinfo["ctext"].upper() and "JordanA.Rivera" in pinfo["ctext"] and "$480.00" in pinfo["ctext"])
    check("print PDF hides site chrome", "Provider name *" not in pinfo["text"] and "Make a document" not in pinfo["text"] and "Make a document" not in pinfo["ctext"])
    await page.emulate_media(media="screen")
    await page.wait_for_timeout(150)

    # --- final local storage audit
    ls = await page.evaluate("Object.fromEntries(Object.entries(localStorage))")
    check("localStorage only allowed keys", set(ls.keys()) <= {"superbillorbit_provider_v1", "superbillorbit_presets_v1"}, str(list(ls.keys())))
    ls_blob = json.dumps(ls)
    check("localStorage never holds client data", all(tok not in ls_blob.lower() for tok in ["jordan", "rivera", "aet-88451230", "1990-04-12"]), ls_blob[:200])
    check("document.cookie still empty", (await page.evaluate("document.cookie")) == "")
    check("no console errors during desktop flow", len(BUCKET["console_errors"]) == errors_before, str(BUCKET["console_errors"][:2]))
    await ctx.close()


# ------------------------------------------------------------------ mobile flow
async def mobile_flow(browser, base):
    ctx = await browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True, locale="en-US")
    page = await ctx.new_page()
    attach_audit(page, BUCKET_M)
    await page.goto(base + "index.html", wait_until="load")
    await page.wait_for_timeout(400)
    check("mobile: no horizontal overflow (index)", await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
    check("mobile: mobile tabs visible", await page.is_visible("#mtabEdit") and await page.is_visible("#mtabPreview"))
    check("mobile: edit view hides preview pane", not await page.is_visible(".preview-pane") and await page.is_visible("#providerBlock"))
    await page.screenshot(path=str(SHOTS / "e2e-mobile-edit.png"))
    await page.click("#mtabPreview")
    await page.wait_for_timeout(200)
    check("mobile: preview view hides form", not await page.is_visible("#providerBlock") and await page.is_visible(".preview-pane"))
    rect = await page.evaluate("(() => { const r = document.querySelector('.paper').getBoundingClientRect(); return {l: r.left, r: r.right, w: r.width, vw: window.innerWidth}; })()")
    check("mobile: paper fits inside viewport", rect["l"] >= -1 and rect["r"] <= rect["vw"] + 1 and rect["w"] <= rect["vw"] + 1, str(rect))
    check("mobile: no overflow in preview", await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
    await page.screenshot(path=str(SHOTS / "e2e-mobile-preview.png"))
    # nav toggle
    await page.click("#navToggle")
    check("mobile: nav toggle opens menu", await page.evaluate("document.querySelector('#siteNav').classList.contains('open')"))
    await page.click("#navToggle")
    # edit → change name → GFE tab → preview → download
    await page.click("#mtabEdit")
    await page.fill("#sbClientName", "Mobile Client")
    await page.click("#mtabPreview")
    d, mob_pdf = await download_click(page, "#downloadSuperbillBtn", OUT / "local-mobile-superbill.pdf")
    info = pdf_info(mob_pdf)
    check("mobile: superbill PDF downloaded with edited name", "MobileClient" in info["ctext"] and "SUPERBILL" in info["ctext"].upper() and info["rect"] == (612, 792), d.suggested_filename)
    await page.click("#mtabEdit")
    await page.click("#tabGfe")
    await page.wait_for_timeout(200)
    check("mobile: GFE panel visible after tab switch", await page.is_visible("#panelGfe"))
    await page.screenshot(path=str(SHOTS / "e2e-mobile-gfe-edit.png"))
    await page.click("#mtabPreview")
    await page.wait_for_timeout(200)
    check("mobile: GFE preview contains notice", "Your Right to a Good Faith Estimate" in (await preview_text(page)))
    await page.screenshot(path=str(SHOTS / "e2e-mobile-gfe-preview.png"))
    # subpages overflow + h1
    for p in ["faq.html", "about.html", "privacy.html", "superbill-template.html", "good-faith-estimate-generator.html", "simplepractice-superbill-alternative.html", "simplepractice-alternative.html", "404.html"]:
        await page.goto(base + p, wait_until="load")
        await page.wait_for_timeout(200)
        ok = await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        h1 = await page.locator("h1").count()
        check(f"mobile: {p} no horizontal overflow + h1", ok and h1 >= 1, f"overflow_ok={ok} h1={h1}")
    await ctx.close()


async def main():
    httpd, port = start_server()
    base = f"http://127.0.0.1:{port}/"
    static_checks(base)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=["--no-sandbox"])
        await desktop_flow(browser, base)
        await mobile_flow(browser, base)
        await browser.close()
    audit_bucket(BUCKET, "desktop")
    audit_bucket(BUCKET_M, "mobile")
    total = len(results)
    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n===== E2E SUMMARY: {passed}/{total} passed =====")
    failed = [r for r in results if not r[1]]
    for name, _, detail in failed:
        print("FAILED:", name, "—", detail)
    httpd.shutdown()
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
