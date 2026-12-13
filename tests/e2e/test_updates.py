"""Exercise the built Gateway UI with a fake Tauri bridge and no live installations."""

import os
from pathlib import Path

import pytest

pw = pytest.importorskip("playwright.sync_api")


def test_updates_are_explicit_and_independent():
    with pw.sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("DEVCONTEXT_TEST_CHROMIUM"))
        page = browser.new_page(viewport={"width": 720, "height": 480})
        page.set_default_timeout(6000)
        page.route("http://localhost/*", lambda route: route.fulfill(
            path=Path("apps/gateway/ui") / (route.request.url.rsplit("/", 1)[1] or "index.html")))
        page.add_init_script("""
          window.installs = [];
          window.__TAURI__ = { core: { invoke: async (cmd, args) => {
            if (cmd === "status") return { email: "person@example.test", backend: "https://example.test",
              repositories: [], queued: 0, activity: [], backend_unavailable: false };
            if (cmd === "check_update") return {
              client: "0.1.0", plugin: window.installs.length ? "2.2.0" : "2.1.0",
              plugin_known: true, reported: true, restart: false, platform: "windows-x86_64",
              latest: { stale: false,
                client: {version:"0.2.0", available:true, notes:"客户端说明", sizes:{"devcontext-windows-x86_64.exe":5242880}},
                plugin: {version:"2.2.0", available:!window.installs.length, notes:"插件说明", sizes:{"devcontext.zip":2048}} }
            };
            if (cmd.startsWith("install_")) { window.installs.push([cmd,args.version]); return {hooks_changed: true}; }
          }}};
        """)
        try:
            page.goto("http://localhost/")
            page.get_by_role("button", name="2 项可用更新").click()
            dialog = page.get_by_role("dialog")
            pw.expect(dialog).to_contain_text("5.0 MB")
            pw.expect(dialog).to_contain_text("插件说明")
            dialog.get_by_role("button", name="稍后再说").click()
            assert page.evaluate("window.installs") == []
            page.get_by_role("button", name="2 项可用更新").click()
            dialog.get_by_role("button", name="立即更新").click()
            pw.expect(dialog).to_contain_text("重启 Codex")
            pw.expect(dialog).to_contain_text("/hooks")
            assert page.evaluate("window.installs") == [["install_plugin", "2.2.0"]]
            dialog.get_by_role("button", name="更新并重启").click()
            assert page.evaluate("window.installs")[-1] == ["install_update", "0.2.0"]
        finally:
            browser.close()
