#!/usr/bin/env python3
"""SuperbillOrbit Pro E2E test (local static server + headless Chromium)."""
import asyncio
import functools
import http.server
import json
import pathlib
import sys
import threading
import warnings
import zipfile
from urllib.parse import parse_qs, quote

warnings.filterwarnings("ignore")
import fitz
from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = ROOT.parent / "screenshots"
OUT = ROOT.parent / "test-output"
SHOTS.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

PRODUCT_URL = "https://2chil.gumroad.com/l/superbillorbit-pro"
PRODUCT_ID = "qBs_UcXkTxqDeP_aEx24pA=="

results = []
BUCKET = {"page_errors": [], "console_errors": [], "verify_requests": []}


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


def attach(page):
    page.on("pageerror", lambda e: BUCKET["page_errors"].append(str(e)))
    page.on("console", lambda m: BUCKET["console_errors"].append(m.text) if m.type == "error" else None)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]


def make_logo(path):
    img = Image.new("RGB", (240, 80), (15, 70, 80))
    d = ImageDraw.Draw(img)
    d.rectangle((8, 8, 232, 72), outline=(94, 234, 212), width=4)
    d.text((30, 30), "RIVERBEND THERAPY", fill=(255, 255, 255))
    img.save(path)
    return path


async def make_verify_route(route, request, valid_key):
    body = request.post_data or ""
    BUCKET["verify_requests"].append(body)
    q = parse_qs(body)
    key = (q.get("license_key") or [""])[0]
    pid = (q.get("product_id") or [""])[0]
    if key == valid_key and pid == PRODUCT_ID:
        await route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "success": True,
            "purchase": {"email": "buyer@example.com", "product_id": PRODUCT_ID, "refunded": False, "chargebacked": False, "disputed": False}
        }))
    else:
        await route.fulfill(status=404, content_type="application/json", body=json.dumps({
            "success": False, "message": "That license does not exist for the provided product."
        }))


def pdf_info(path):
    doc = fitz.open(path)
    imgs = doc.get_page_images(0)
    txt = "".join(pg.get_text("text") for pg in doc)
    doc.close()
    return imgs, txt


async def text(page, sel):
    return (await page.text_content(sel)) or ""


async def download_via(page, selector, dest_name):
    async with page.expect_download(timeout=60000) as dl:
        await page.click(selector)
    d = await dl.value
    path = OUT / dest_name
    await d.save_as(str(path))
    return d.suggested_filename, path


async def close_modal(page):
    if await page.is_visible("#proModal"):
        await page.click("#btnProClose")
        await page.wait_for_timeout(150)


async def main():
    srv, port = start_server()
    base = f"http://127.0.0.1:{port}/"
    valid_key = "VALID-KEY-1234-ABCD"
    logo_path = make_logo(OUT / "sb-pro-logo-test.png")

    idx = (ROOT / "index.html").read_text(encoding="utf-8")
    projs = (ROOT / "assets/pro.js").read_text(encoding="utf-8")
    check("static: index Pro section Gumroad URL", PRODUCT_URL in idx and "Buy SuperbillOrbit Pro — $19" in idx)
    check("static: index Activate license + modal", 'id="proActivateBtn"' in idx and 'id="proModal"' in idx and "Already bought? Activate license" in idx and "Activate license</button>" in idx)
    check("static: pro.js PRODUCT_ID matches Gumroad", f"'{PRODUCT_ID}'" in projs)
    check("static: pro.js PRODUCT_URL", f"'{PRODUCT_URL}'" in projs)
    check("static: Gumroad verify endpoint", "https://api.gumroad.com/v2/licenses/verify" in projs)
    check("static: CSP connect-src allows same-origin + Gumroad license API", "connect-src 'self' https://api.gumroad.com https://www.google-analytics.com" in idx)
    check("static: JSON-LD paid offer $19", '"price": "19"' in idx and PRODUCT_URL in idx)
    check("static: no 'not on sale' left in index", "Not on sale yet" not in idx and "planned" not in idx.lower())
    check("static: pro.js before app.js", idx.index('src="assets/pro.js"') < idx.index('src="assets/app.js"'))
    check("static: Pro tools block present", 'id="proLibraryBlock"' in idx and 'id="proBatchZipBtn"' in idx and 'id="proLogoInput"' in idx)

    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        ctx = await browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = await ctx.new_page()
        attach(page)
        await ctx.route("https://api.gumroad.com/v2/licenses/verify", lambda route, request: make_verify_route(route, request, valid_key))
        await page.goto(base + "index.html", wait_until="load")
        await page.wait_for_timeout(400)

        # ---------- free ----------
        check("free: pro inactive", await page.evaluate("window.SuperbillPro.isActive()") is False)
        check("free: proStateText inactive", "not active" in (await text(page, "#proStateText")))
        check("free: profile hint mentions 1 slot", "1 profile slot" in (await text(page, "#proProfileHint")))
        await page.fill("#proProfileName", "Profile One")
        await page.click("#proSaveProfileBtn")
        await page.wait_for_timeout(200)
        check("free: first profile saved (1 item)", await page.locator("#proProfileList .pro-item").count() == 1)
        check("free: localStorage profile = 1", await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_profiles_v1')||'[]').length") == 1)
        await page.fill("#proProfileName", "Profile Two")
        await page.click("#proSaveProfileBtn")
        await page.wait_for_timeout(200)
        check("free: second profile opens Pro modal", await page.is_visible("#proModal"))
        check("free: still 1 profile", await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_profiles_v1')||'[]').length") == 1)
        await close_modal(page)

        await page.click("#proLogoBtn")
        await page.wait_for_timeout(200)
        check("free: logo button opens Pro modal", await page.is_visible("#proModal"))
        await close_modal(page)

        await page.fill("#proFooterInput", "My Footer")
        await page.click("#proFooterSaveBtn")
        await page.wait_for_timeout(200)
        check("free: footer save opens Pro modal", await page.is_visible("#proModal"))
        await close_modal(page)

        await page.fill("#proBatchInput", "Test Client | 2026-12-01 | 90837 | F41.1 | 160 | 0")
        await page.click("#proBatchZipBtn")
        await page.wait_for_timeout(200)
        check("free: batch ZIP opens Pro modal", await page.is_visible("#proModal"))
        await close_modal(page)

        # ---------- license modal ----------
        await page.click("#proActivateBtn")
        await page.wait_for_timeout(200)
        check("modal: opens with key input", await page.is_visible("#licenseKeyInput"))
        await page.fill("#licenseKeyInput", "WRONG-KEY-0000-0000")
        await page.click("#btnActivate")
        await page.wait_for_timeout(400)
        status = await text(page, "#licenseStatus")
        check("modal: invalid key error", "recognized" in status, status)
        check("modal: verify request product_id + key", len(BUCKET["verify_requests"]) == 1 and ("product_id=" + quote(PRODUCT_ID, safe="")) in BUCKET["verify_requests"][0] and "increment_uses_count=false" in BUCKET["verify_requests"][0], str(BUCKET["verify_requests"][:1]))
        await page.fill("#licenseKeyInput", valid_key)
        await page.click("#btnActivate")
        await page.wait_for_timeout(500)
        check("activate: Pro active", await page.evaluate("window.SuperbillPro.isActive()") is True)
        check("activate: localStorage license + body class", await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_license')||'null')?.productId") == PRODUCT_ID and await page.evaluate("document.body.classList.contains('pro-active')"))
        check("activate: masked key shown", "…" in (await text(page, "#proStateText")), await text(page, "#proStateText"))
        await page.screenshot(path=str(SHOTS / "e2e-pro-active.png"))
        await close_modal(page)

        # ---------- Pro: profiles ----------
        await page.fill("#proProfileName", "Profile Two")
        await page.click("#proSaveProfileBtn")
        await page.wait_for_timeout(200)
        check("pro: second profile saved", await page.locator("#proProfileList .pro-item").count() == 2)
        check("pro: profile hint says unlimited", "unlimited" in (await text(page, "#proProfileHint")).lower())
        saved_first_name = await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_profiles_v1')||'[]')[1].provider.name")
        await page.fill("#provName", "CHANGED NAME")
        await page.dispatch_event("#provName", "input")
        await page.locator("#proProfileList [data-prof-load]").nth(1).click()
        await page.wait_for_timeout(200)
        check("pro: load restores provider profile", (await page.input_value("#provName")) == saved_first_name, await page.input_value("#provName"))
        await page.locator("#proProfileList [data-prof-del]").nth(0).click()
        await page.wait_for_timeout(200)
        check("pro: delete removes profile", await page.locator("#proProfileList .pro-item").count() == 1)

        # ---------- Pro: unlimited session presets (4th allowed) ----------
        for i in [1, 2, 3]:
            await page.click(f"#sbSessions .session-row:nth-child({i}) .row-save-preset")
            await page.wait_for_timeout(80)
        check("pro: 3 presets saved", await page.locator("#presetChips .preset-chip").count() == 3)
        await page.click("#sbSessions .session-row:nth-child(1) .row-save-preset")
        await page.wait_for_timeout(150)
        check("pro: 4th preset allowed (unlimited)", await page.locator("#presetChips .preset-chip").count() == 4, str(await page.locator("#presetChips .preset-chip").count()))

        # ---------- Pro: logo + footer on PDFs ----------
        await page.set_input_files("#proLogoInput", str(logo_path))
        await page.wait_for_timeout(600)
        check("pro: logo preview visible", await page.is_visible("#proLogoPreview"))
        check("pro: preview shows clinic logo", await page.locator("#paperContent .pv-brand-logo img").count() == 1)
        brand = await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_brand_v1')||'null')")
        check("pro: brand logo stored", bool(brand) and str(brand.get("logo", "")).startswith("data:image/png;base64,") and brand.get("w") == 240)

        await page.fill("#proFooterInput", "Riverbend Therapy · 123 Main St · (555) 010-2200")
        await page.click("#proFooterSaveBtn")
        await page.wait_for_timeout(200)
        check("pro: footer saved + preview shows footer", "Riverbend Therapy · 123 Main St" in (await text(page, "#paperContent")))

        fn, sb_path = await download_via(page, "#downloadSuperbillBtn", "pro-superbill.pdf")
        simgs, stxt = pdf_info(sb_path)
        check("pro: superbill PDF has logo image", len(simgs) >= 1, str(len(simgs)))
        check("pro: superbill PDF text + footer intact", "SUPERBILL" in stxt and "Riverbend Therapy · 123 Main St · (555) 010-2200" in stxt)

        await page.click("#tabGfe")
        await page.wait_for_timeout(200)
        fng, g_path = await download_via(page, "#downloadGfeBtn", "pro-gfe.pdf")
        gimgs, gtxt = pdf_info(g_path)
        check("pro: GFE PDF has logo image", len(gimgs) >= 1, str(len(gimgs)))
        check("pro: GFE PDF text + footer intact", "GOOD FAITH ESTIMATE" in gtxt and "Riverbend Therapy · 123 Main St" in gtxt)

        # ---------- Pro: batch ZIP ----------
        await page.click("#proBatchSampleBtn")
        fnz, zpath = await download_via(page, "#proBatchZipBtn", "pro-batch.zip")
        check("pro: batch zip filename", fnz == "superbillorbit-batch.zip", fnz)
        zf = zipfile.ZipFile(zpath)
        names = zf.namelist()
        check("pro: zip has 2 client superbills + manifest", len([n for n in names if n.endswith(".pdf")]) == 2 and "batch-manifest.txt" in names, str(names))
        check("pro: zip files named per client", any("jordan-rivera" in n for n in names) and any("alex-kim" in n for n in names), str(names))
        jn = [n for n in names if "jordan-rivera" in n][0]
        d = fitz.open(stream=zf.read(jn), filetype="pdf")
        jt = "".join(pg.get_text("text") for pg in d)
        j_imgs = d.get_page_images(0)
        d.close()
        check("pro: batch superbill has client + 2 sessions + logo", "Jordan Rivera" in jt and "90837" in jt and "90834" in jt and len(j_imgs) >= 1, jt[:120].replace("\n", " "))
        man = zf.read("batch-manifest.txt").decode("utf-8")
        check("pro: manifest lists clients", "Jordan Rivera" in man and "Alex Kim" in man)
        zf.close()
        check("pro: current superbill restored after batch", (await page.input_value("#sbClientName")) == "Jordan A. Rivera", await page.input_value("#sbClientName"))

        # ---------- deactivate ----------
        await page.click("#tabSuperbill")
        await page.click("#proActivateBtn")
        await page.wait_for_timeout(200)
        await page.click("#btnDeactivate")
        await page.wait_for_timeout(200)
        check("deactivate: Pro inactive + license removed", await page.evaluate("window.SuperbillPro.isActive()") is False and await page.evaluate("localStorage.getItem('superbillorbit_pro_license')") is None)
        check("deactivate: preview logo + footer removed", await page.locator("#paperContent .pv-brand-logo").count() == 0 and "Riverbend Therapy · 123 Main St" not in (await text(page, "#paperContent")))
        await close_modal(page)
        fn2, sb2 = await download_via(page, "#downloadSuperbillBtn", "pro-superbill-after-deactivate.pdf")
        imgs2, txt2 = pdf_info(sb2)
        check("deactivate: PDF no longer has logo or custom footer", len(imgs2) == 0 and "Riverbend Therapy · 123 Main St" not in txt2, str(len(imgs2)))

        # preset limit returns: delete one of 4 → 3, 4th blocked with toast
        await page.click("#presetChips .preset-chip:nth-child(4) .pc-del")
        await page.wait_for_timeout(150)
        check("deactivate: 3 presets left", await page.locator("#presetChips .preset-chip").count() == 3)
        await page.click("#sbSessions .session-row:nth-child(1) .row-save-preset")
        await page.wait_for_timeout(200)
        toast_txt = await text(page, "#toast")
        check("deactivate: 4th preset blocked (free limit)", "Free saves up to 3 presets" in toast_txt and await page.locator("#presetChips .preset-chip").count() == 3, toast_txt)

        # profile limit returns
        await page.fill("#proProfileName", "Blocked profile")
        await page.click("#proSaveProfileBtn")
        await page.wait_for_timeout(200)
        check("deactivate: profile save opens Pro modal (limit)", await page.is_visible("#proModal"))
        check("deactivate: profile count still 1", await page.evaluate("JSON.parse(localStorage.getItem('superbillorbit_pro_profiles_v1')||'[]').length") == 1)
        await close_modal(page)

        # reactivate + reload persistence
        await page.click("#proActivateBtn")
        await page.fill("#licenseKeyInput", valid_key)
        await page.click("#btnActivate")
        await page.wait_for_timeout(400)
        await page.reload(wait_until="load")
        await page.wait_for_timeout(400)
        check("reload: Pro persists", await page.evaluate("window.SuperbillPro.isActive()") is True)
        check("reload: logo + footer active again", await page.locator("#paperContent .pv-brand-logo img").count() == 1 and "Riverbend Therapy · 123 Main St" in (await text(page, "#paperContent")))

        left = [m for m in BUCKET["console_errors"] if "404" not in m and "Failed to load resource" not in m]
        check("zero page errors", not BUCKET["page_errors"], str(BUCKET["page_errors"][:3]))
        check("zero console errors (stubbed 404 allowed)", not left, str(left[:3]))
        await ctx.close()
        await browser.close()

    srv.shutdown()
    passed = sum(1 for r in results if r[1])
    print(f"\nSUPERBILL PRO E2E SUMMARY: {passed}/{len(results)} checks passed")
    fails = [r for r in results if not r[1]]
    for name, _, detail in fails:
        print("FAILED:", name, "—", detail)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
