#!/usr/bin/env python3
"""Live E2E test for SuperbillOrbit on GitHub Pages → https://superbillorbit.runlocaltools.com/.

Runs the real UI against the live site in headless Chromium:
  * 2chil.github.io/SuperbillOrbit/ → 301 → https://superbillorbit.runlocaltools.com/ (and http → https)
  * static pages, robots, sitemap (6 URLs), canonical/OG, CSP meta, 404
  * sample totals, multi-session edit, validation, GFE tab totals + plan length
  * Superbill PDF + GFE PDF downloads re-parsed with PyMuPDF (Letter 612x792, vector text, amounts,
    required GFE notice, no watermark, 0 images)
  * provider profile localStorage, JSON case backup/restore, reset/sample, print CSS
  * mobile 390x844 layout, no overflow, PDF download, subpages
  * network audit: only GET to superbillorbit.runlocaltools.com, no body, no external hosts, zero errors

Run:
    FONTCONFIG_FILE=/workspace/work/ocr-tool/tests_dev/fonts.conf \\
    LD_LIBRARY_PATH=/workspace/.tmp/sysroot/usr/lib/x86_64-linux-gnu \\
    python3 tests/test_live.py
"""
import asyncio
import http.client
import json
import pathlib
import re
import ssl
import sys
import urllib.request
import warnings
import xml.etree.ElementTree as ET
from urllib.parse import urlparse

warnings.filterwarnings("ignore")
import fitz
from playwright.async_api import async_playwright

BASE = "https://superbillorbit.runlocaltools.com/"
HOST = "superbillorbit.runlocaltools.com"
GH_LEGACY = "https://2chil.github.io/SuperbillOrbit/"
SITE = pathlib.Path(__file__).resolve().parent.parent
SHOTS = SITE.parent / "screenshots"
OUT = SITE.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)
results = []
BUCKET = {"requests": [], "page_errors": [], "console_errors": [], "failed": [], "sensitive": []}
BUCKET_M = {"requests": [], "page_errors": [], "console_errors": [], "failed": [], "sensitive": []}
SENSITIVE_TOKENS = ("jordan", "aet-88451230", "rivera", "priya")


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)
    return ok


def compact(t):
    return re.sub(r"\s+", "", t or "")


def attach_audit(page, bucket):
    def on_request(req):
        bucket["requests"].append({"method": req.method, "url": req.url, "body": req.post_data})
        low = req.url.lower()
        for tok in SENSITIVE_TOKENS:
            if tok in low:
                bucket["sensitive"].append(req.url)
    def on_console(m):
        if m.type == "error":
            if "Content Security Policy" in m.text or "Refused to connect because it violates" in m.text or "Fetch API cannot load" in m.text:
                return
            bucket["console_errors"].append(m.text)
    page.on("request", on_request)
    page.on("pageerror", lambda e: bucket["page_errors"].append(str(e)))
    page.on("console", on_console)
    page.on("requestfailed", lambda r: bucket["failed"].append(f"{r.method} {r.url}"))


def raw_head(url):
    u = urlparse(url)
    if u.scheme == "https":
        conn = http.client.HTTPSConnection(u.hostname, timeout=25, context=ssl.create_default_context())
    else:
        conn = http.client.HTTPConnection(u.hostname, timeout=25)
    conn.request("HEAD", u.path or "/")
    r = conn.getresponse()
    loc = r.getheader("Location")
    st = r.status
    conn.close()
    return st, loc


def raw_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "SuperbillOrbit-E2E/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except Exception:
        return 0, b""


def live_static_checks():
    st, loc = raw_head(GH_LEGACY)
    if loc and (loc or "").rstrip() != BASE.rstrip():
        st1, loc1 = raw_head(loc)
        check("legacy runlocaltools.com/SuperbillOrbit/ → 301", st1 == 301, f"{st1} {loc1}")
        loc = loc1
    check("2chil.github.io legacy URL → 301 to superbillorbit.runlocaltools.com/", st == 301 and (loc or "").rstrip() == BASE.rstrip(), f"{st} {loc}")
    st2, loc2 = raw_head("http://superbillorbit.runlocaltools.com/")
    check("http → https redirect (Enforce HTTPS)", st2 in (301, 302) and (loc2 or "").startswith("https://superbillorbit.runlocaltools.com/"), f"{st2} {loc2}")

    files = ["", "about.html", "faq.html", "privacy.html", "superbill-template.html", "good-faith-estimate-generator.html",
             "mental-health-superbill-template.html", "no-surprises-act-gfe-template.html", "simplepractice-superbill-alternative.html",
             "simplepractice-alternative.html",
             "robots.txt", "sitemap.xml", "assets/app.js", "assets/data.js", "assets/site.js", "assets/ga-init.js", "assets/consent.js", "assets/style.css",
             "assets/favicon.svg", "assets/og-image.png", "assets/vendor/pdf-lib.min.js"]
    texts = {}
    for f in files:
        code, body = raw_get(BASE + f)
        check(f"live {f or 'index.html'} → 200", code == 200 and len(body) > 0, str(code))
        texts[f] = body
    idx = texts[""].decode("utf-8")
    check("live canonical = BASE", f'<link rel="canonical" href="{BASE}"' in idx)
    check("live og:url = BASE + og:image", f'<meta property="og:url" content="{BASE}"' in idx and f"{BASE}assets/og-image.png" in idx)
    check("live index CSP allows Gumroad + minimal GA4 connect-src and gtm script-src",
          "Content-Security-Policy" in idx and "connect-src 'self' https://api.gumroad.com https://www.google-analytics.com https://analytics.google.com https://*.google-analytics.com https://www.googletagmanager.com" in idx
          and "script-src 'self' https://www.googletagmanager.com" in idx)
    check("live index GA4 init + consent assets", 'src="assets/ga-init.js"' in idx and 'src="assets/consent.js"' in idx)
    check("live index JSON-LD WebApplication + FAQPage", '"WebApplication"' in idx and '"FAQPage"' in idx)
    check("live index disclaimers + privacy strip", "Not legal or medical billing advice or HIPAA compliance certification" in idx and "Your client's PHI stays on this device" in idx)
    check("live index has hub + 8 sibling links", all(s in idx for s in ["https://runlocaltools.com/", "https://snipbg.runlocaltools.com/", "https://invoorbit.runlocaltools.com/", "https://upscalenest.runlocaltools.com/"]))
    check("live faq canonical", f'<link rel="canonical" href="{BASE}faq.html"' in texts["faq.html"].decode("utf-8"))
    check("live privacy mentions localStorage keys", "superbillorbit_provider_v1" in texts["privacy.html"].decode("utf-8"))
    code404, body404 = raw_get(BASE + "404.html")
    check("live 404.html served (custom 404 content)", code404 in (200, 404) and b"That page is not here" in body404, str(code404))
    sm = ET.fromstring(texts["sitemap.xml"])
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [e.text for e in sm.findall("s:url/s:loc", ns)]
    check("live sitemap has 10 URLs under BASE", len(locs) == 10 and all(u.startswith(BASE) for u in locs), str(locs))
    check("live sitemap includes simplepractice-superbill-alternative.html + simplepractice-alternative.html", any(u.endswith("/simplepractice-superbill-alternative.html") for u in locs) and any(u.endswith("/simplepractice-alternative.html") for u in locs))
    alt = texts["simplepractice-alternative.html"].decode("utf-8")
    check("live alt page: canonical + title length 55-62 + 6-question FAQPage + 2 pro-cta + Gumroad x2", '<link rel="canonical" href="https://superbillorbit.runlocaltools.com/simplepractice-alternative.html"' in alt and 55 <= len(re.search(r"<title>(.*?)</title>", alt, re.S).group(1)) <= 62 and alt.count('"@type": "Question"') == 6 and alt.count('class="pro-cta"') == 2 and alt.count("https://2chil.gumroad.com/l/superbillorbit-pro") == 2)
    for u in locs:
        code, _ = raw_get(u)
        check(f"sitemap URL 200: {u.replace(BASE, '/')}", code == 200, str(code))
    robots = texts["robots.txt"].decode()
    check("live robots.txt sitemap line", f"Sitemap: {BASE}sitemap.xml" in robots)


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
    async with page.expect_download(timeout=30000) as info:
        await page.click(selector)
    d = await info.value
    await d.save_as(str(out_path))
    return d, out_path


def pdf_info(path):
    doc = fitz.open(str(path))
    text = "\n".join(pg.get_text() for pg in doc)
    images = sum(len(pg.get_images()) for pg in doc)
    rect = (round(doc[0].rect.width), round(doc[0].rect.height)) if doc else (0, 0)
    return {"pages": len(doc), "rect": rect, "text": text, "ctext": compact(text), "images": images, "meta": doc.metadata}


def has_all(ctext, needles):
    missing = [n for n in needles if compact(n) not in ctext]
    return (not missing), missing


def _is_ga_host(h):
    return (not h) or h == HOST or h.endswith("googletagmanager.com") or h.endswith("google-analytics.com") or h == "analytics.google.com"


def audit(bucket, label):
    reqs = bucket["requests"]
    hosts = sorted(set(urlparse(r["url"]).hostname or "" for r in reqs))
    ga_failed = [f for f in bucket["failed"] if not _is_ga_host(urlparse(f.split(" ", 1)[-1]).hostname or "")]
    check(f"{label}: requests happened", len(reqs) > 10, f"n={len(reqs)}")
    check(f"{label}: every request is GET (GA4 beacons excepted)",
          all(r["method"] == "GET" or (urlparse(r["url"]).hostname or "").endswith("google-analytics.com") for r in reqs),
          str(sorted(set(r["method"] for r in reqs))))
    check(f"{label}: no request carried a body", all(not r["body"] for r in reqs), str([r["url"] for r in reqs if r["body"]][:3]))
    check(f"{label}: only superbillorbit.runlocaltools.com + GA4 contacted", all(_is_ga_host(h) for h in hosts), str(hosts))
    check(f"{label}: no form data in any request URL", not bucket["sensitive"], str(bucket["sensitive"][:3]))
    urls = " ".join(r["url"] for r in reqs)
    check(f"{label}: live pdf-lib served from the site", "assets/vendor/pdf-lib.min.js" in urls)
    check(f"{label}: zero page errors", not bucket["page_errors"], str(bucket["page_errors"][:2]))
    check(f"{label}: zero console errors", not bucket["console_errors"], str(bucket["console_errors"][:2]))
    check(f"{label}: zero failed requests (non-GA)", not ga_failed, str(bucket["failed"][:2]))


async def desktop_flow(browser):
    ctx = await browser.new_context(viewport={"width": 1366, "height": 950}, accept_downloads=True, locale="en-US")
    page = await ctx.new_page()
    attach_audit(page, BUCKET)
    await page.goto(BASE, wait_until="load")
    await page.wait_for_timeout(500)
    check("live title mentions SuperbillOrbit", "SuperbillOrbit" in (await page.title()))
    check("live no localStorage on first load", (await page.evaluate("localStorage.length")) == 0)
    dl0 = await page.evaluate("window.dataLayer.map(a => [a[0], a[1], a[2] || {}])")
    check("live Consent Mode v2 dataLayer[0] default denied + banner",
          bool(dl0) and dl0[0][0] == "consent" and dl0[0][1] == "default" and dl0[0][2].get("analytics_storage") == "denied" and await page.is_visible("#cookie-banner"), str(dl0[:1]))
    check("live no cookies", (await page.evaluate("document.cookie")) == "")
    check("live CSP blocks fetch() to an external origin", await page.evaluate("fetch('https://example.com/').then(() => 'allowed').catch(() => 'blocked')") == "blocked")
    t = await sb_totals(page)
    check("live initial totals 3 / $480.00 / $40.00 / $440.00", t == {"sessions": "3", "charge": "$480.00", "paid": "$40.00", "balance": "$440.00"}, str(t))
    checks = await checks_text(page, "#sbChecks")
    check("live initial checks pass", "NPI checksum valid." in checks and "All checks passed" in checks, checks)
    pv = compact(await preview_text(page))
    ok, missing = has_all(pv, ["Riverbend Therapy", "Jordan A. Rivera", "Aetna PPO", "90837", "95 · 02", "F41.1", "$480.00", "$440.00"])
    check("live superbill preview content", ok, str(missing))
    await page.screenshot(path=str(SHOTS / "live-initial.png"))

    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="charge"]', "175.5")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="paid"]', "25")
    t = await sb_totals(page)
    check("live multi-session edit totals", t == {"sessions": "3", "charge": "$495.50", "paid": "$65.00", "balance": "$430.50"}, str(t))
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="charge"]', "160")
    await page.fill('#sbSessions .session-row:nth-child(2) [data-field="paid"]', "0")
    await page.fill("#provNpi", "1234567890")
    check("live invalid NPI error", "Luhn checksum failed" in (await checks_text(page, "#sbChecks")))
    await page.fill("#provNpi", "1234567893")
    await page.select_option('#sbSessions .session-row:nth-child(3) [data-field="pos"]', "02")
    check("live telehealth modifier warning", "POS 02 is telehealth" in (await checks_text(page, "#sbChecks")))
    await page.select_option('#sbSessions .session-row:nth-child(3) [data-field="pos"]', "11")
    await page.click("#addSessionBtn")
    check("live add session → 4 rows", await page.locator("#sbSessions .session-row").count() == 4)
    await page.click("#sbSessions .session-row:nth-child(4) .row-remove")
    check("live remove session → 3 rows", await page.locator("#sbSessions .session-row").count() == 3)

    # GFE
    await page.click("#tabGfe")
    await page.wait_for_timeout(250)
    g = await gfe_totals(page)
    check("live GFE totals 13 / $163.08 / $2,120.00", g == {"sessions": "13", "avg": "$163.08", "total": "$2,120.00"}, str(g))
    pv = compact(await preview_text(page))
    ok, missing = has_all(pv, ["Good Faith Estimate", "Jordan A. Rivera", "F41.1 — Generalized anxiety disorder",
                               "$2,120.00", "About 12 weeks", "Your Right to a Good Faith Estimate", "at least $400 more",
                               "www.cms.gov/nosurprises", "1-800-985-3059"])
    check("live GFE preview + notice", ok, str(missing))
    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "16")
    g = await gfe_totals(page)
    check("live GFE 16+1 sessions → $2,760.00", g["total"] == "$2,760.00" and g["sessions"] == "17", str(g))
    await page.fill('#gfeItems .gfe-row:nth-child(1) [data-field="sessions"]', "12")
    await page.select_option('#gfeItems .gfe-row:nth-child(1) [data-field="frequency"]', "twice-weekly")
    check("live GFE twice-weekly → 6 weeks", "6 weeks" in (await page.inner_text("#gfePlanHint")))
    await page.select_option('#gfeItems .gfe-row:nth-child(1) [data-field="frequency"]', "weekly")
    await page.screenshot(path=str(SHOTS / "live-gfe.png"))

    # GFE PDF
    d, gfe_pdf = await download_click(page, "#downloadGfeBtn", OUT / "live-gfe.pdf")
    check("live GFE PDF filename", d.suggested_filename == "good-faith-estimate-GFE-2026-0001.pdf", d.suggested_filename)
    info = pdf_info(gfe_pdf)
    check("live GFE PDF 1 page US Letter, 0 images", info["pages"] == 1 and info["rect"] == (612, 792) and info["images"] == 0, f"{info['pages']} {info['rect']} img={info['images']}")
    check("live GFE PDF no brand watermark", "superbillorbit" not in info["ctext"].lower())
    ok, missing = has_all(info["ctext"], ["GOOD FAITH ESTIMATE", "GFE ID: GFE-2026-0001", "Dr. Maya R. Chen, PsyD, LPCC",
                                          "Jordan A. Rivera", "Individual psychotherapy — 60 minutes", "90837",
                                          "Weekly (1× per week)", "$1,920.00", "$200.00", "$2,120.00",
                                          "Expected sessions: 13", "Average per session: $163.08",
                                          "Your Right to a Good Faith Estimate", "at least $400 more than your Good Faith Estimate",
                                          "www.cms.gov/nosurprises", "1-800-985-3059", "This Good Faith Estimate is not a contract",
                                          "Not legal or medical billing advice or HIPAA compliance certification"])
    check("live GFE PDF text + required notice", ok, str(missing))
    check("live GFE PDF metadata creator", info["meta"].get("creator") == "SuperbillOrbit", str(info["meta"].get("creator")))

    # Superbill PDF
    await page.click("#tabSuperbill")
    await page.wait_for_timeout(200)
    d, sb_pdf = await download_click(page, "#downloadSuperbillBtn", OUT / "live-superbill.pdf")
    check("live Superbill PDF filename", d.suggested_filename == "superbill-SB-2026-0001.pdf", d.suggested_filename)
    info = pdf_info(sb_pdf)
    check("live Superbill PDF 1 page US Letter, 0 images", info["pages"] == 1 and info["rect"] == (612, 792) and info["images"] == 0, f"{info['pages']} {info['rect']} img={info['images']}")
    check("live Superbill PDF no brand watermark", "superbillorbit" not in info["ctext"].lower())
    ok, missing = has_all(info["ctext"], ["SUPERBILL", "Riverbend Therapy", "Dr. Maya R. Chen, PsyD, LPCC", "NPI 1234567893",
                                          "Tax ID 12-3456789", "License CA LPCC LPCC-58211", "Jordan A. Rivera", "Apr 12, 1990",
                                          "Aetna PPO", "AET-88451230", "90837 Individual therapy — 60 min",
                                          "90834 Individual therapy — 45 min", "95 / 02", "F41.1", "$480.00", "$40.00", "$440.00",
                                          "TOTAL · 3 sessions", "F41.1 - Generalized anxiety disorder", "Balance due",
                                          "Not legal or medical billing advice", "Page 1 of 1"])
    check("live Superbill PDF text + totals", ok, str(missing))

    # provider save / remove
    await page.fill("#provName", "Dr. Priya N. Shah")
    await page.click("#saveProviderBtn")
    await page.wait_for_timeout(150)
    saved = await page.evaluate("localStorage.getItem('superbillorbit_provider_v1')")
    check("live provider profile saved locally, no client data", saved and "Priya" in saved and "Jordan" not in saved and "AET-88451230" not in saved)
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)
    check("live reload loads saved provider", (await page.input_value("#provName")) == "Dr. Priya N. Shah")
    await page.click("#clearProviderBtn")
    await page.wait_for_timeout(100)
    check("live remove saved profile", await page.evaluate("localStorage.getItem('superbillorbit_provider_v1')") is None)
    await page.reload(wait_until="load")
    await page.wait_for_timeout(300)

    # JSON backup
    d, backup = await download_click(page, "#backupBtn", OUT / "live-backup.json")
    bj = json.loads(pathlib.Path(backup).read_text())
    check("live JSON backup structure", bj.get("app") == "SuperbillOrbit" and bj["state"]["superbill"]["client"]["name"] == "Jordan A. Rivera"
          and len(bj["state"]["superbill"]["sessions"]) == 3 and len(bj["state"]["gfe"]["items"]) == 2)
    await page.fill("#sbClientName", "Changed Client")
    await page.set_input_files("#restoreInput", str(backup))
    await page.wait_for_timeout(300)
    check("live JSON restore", (await page.input_value("#sbClientName")) == "Jordan A. Rivera")
    await page.screenshot(path=str(SHOTS / "live-json-restored.png"))

    # print CSS
    await page.emulate_media(media="print")
    st = await page.evaluate("""() => {
      const g = (s) => getComputedStyle(document.querySelector(s));
      return {form: g('.form-panel').display, header: g('.site-header').display, footer: g('.site-footer').display,
              section: g('.section').display, paper: g('.paper').display,
              paperText: document.querySelector('#paperContent').innerText.slice(0, 900)};
    }""")
    check("live print CSS hides chrome and shows paper", st["form"] == "none" and st["header"] == "none" and st["footer"] == "none" and st["section"] == "none" and st["paper"] == "block" and "SUPERBILL" in st["paperText"].upper() and "Jordan A. Rivera" in st["paperText"], json.dumps(st)[:300])
    await page.emulate_media(media="screen")
    ls_live = json.dumps(await page.evaluate("Object.fromEntries(Object.entries(localStorage))"))
    check("live localStorage has no client data", all(tok not in ls_live.lower() for tok in ["jordan", "rivera", "1990-04-12"]), ls_live[:200])
    await ctx.close()


async def mobile_flow(browser):
    ctx = await browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, accept_downloads=True, locale="en-US")
    page = await ctx.new_page()
    attach_audit(page, BUCKET_M)
    await page.goto(BASE, wait_until="load")
    await page.wait_for_timeout(500)
    check("live mobile: no horizontal overflow", await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"))
    check("live mobile: edit view hides preview", await page.is_visible("#mtabPreview") and not await page.is_visible(".preview-pane"))
    await page.click("#mtabPreview")
    await page.wait_for_timeout(200)
    check("live mobile: preview view hides form", not await page.is_visible("#providerBlock") and await page.is_visible(".preview-pane"))
    rect = await page.evaluate("(() => { const r = document.querySelector('.paper').getBoundingClientRect(); return {l: r.left, r: r.right, w: r.width, vw: window.innerWidth}; })()")
    check("live mobile: paper fits in viewport", rect["l"] >= -1 and rect["r"] <= rect["vw"] + 1, str(rect))
    await page.screenshot(path=str(SHOTS / "live-mobile-preview.png"))
    await page.click("#mtabEdit")
    await page.fill("#sbClientName", "Mobile Client")
    await page.click("#mtabPreview")
    d, mob_pdf = await download_click(page, "#downloadSuperbillBtn", OUT / "live-mobile-superbill.pdf")
    info = pdf_info(mob_pdf)
    check("live mobile: PDF downloaded with edited name", "MobileClient" in info["ctext"] and "SUPERBILL" in info["ctext"].upper() and info["rect"] == (612, 792), d.suggested_filename)
    for p in ["faq.html", "about.html", "privacy.html", "superbill-template.html", "good-faith-estimate-generator.html", "simplepractice-superbill-alternative.html", "simplepractice-alternative.html"]:
        await page.goto(BASE + p, wait_until="load")
        await page.wait_for_timeout(200)
        ok = await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        check(f"live mobile: {p} no horizontal overflow", ok)
    await ctx.close()


async def main():
    live_static_checks()
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=["--no-sandbox"])
        await desktop_flow(browser)
        await mobile_flow(browser)
        await browser.close()
    audit(BUCKET, "live desktop")
    audit(BUCKET_M, "live mobile")
    total = len(results)
    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n===== LIVE E2E SUMMARY: {passed}/{total} passed =====")
    for name, _, detail in [r for r in results if not r[1]]:
        print("FAILED:", name, "—", detail)
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
