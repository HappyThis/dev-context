"""Run the two Web consoles against an isolated database and published Git files."""

import os
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
import uvicorn

from server import worker
from server.agent import ApplyResult, FileOperation
from server.api import api

pw = pytest.importorskip("playwright.sync_api", reason="install the e2e dependency group")


@pytest.fixture
def console_url(client):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        server = uvicorn.Server(uvicorn.Config(api, lifespan="off", log_level="warning"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started:
                if not thread.is_alive() or time.monotonic() >= deadline:
                    pytest.fail("Test API did not start")
                time.sleep(0.05)
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(timeout=10)


def login(page, url, email, password):
    page.goto(url)
    page.get_by_label("邮箱", exact=True).fill(email)
    page.locator("#login-password").fill(password)
    page.get_by_role("button", name="登录", exact=True).click()


def test_select_approvers_analyze_approve_and_temp_grant(console_url, client):
    admin_email = "admin@localhost"
    admin_password = os.environ["DEVCONTEXT_ADMIN_PASSWORD"]
    client.post("/api/login", json={"email": admin_email, "password": admin_password}).raise_for_status()
    org = client.post("/api/orgs", json={"name": "测试组织"}).json()["id"]
    for n in range(10):
        result = client.post(f"/api/orgs/{org}/accounts", json={"email": f"member{n}@example.test"})
        result.raise_for_status()
        if n == 0:
            member = result.json()
    other_org = client.post("/api/orgs", json={"name": "外部组织"}).json()["id"]
    client.post(f"/api/orgs/{other_org}/accounts", json={"email": "other-a8c@example.test"}).raise_for_status()
    client.post("/api/logout")
    client.post("/api/login", json={"email": member["email"], "password": member["initial_password"]}).raise_for_status()
    remote = "https://example.test/team/orders.git"
    trace = client.post(
        "/api/traces",
        json={
            "remotes": [remote],
            "session_id": "e2e",
            "event_id": "turn1",
            "kind": "UserPromptSubmit",
            "body": {"prompt": "结算使用订单号对账。财务每周五出账。"},
            "occurred_at": "2026-12-04T00:00:00Z",
        },
    )
    trace.raise_for_status()
    project = next(p["id"] for p in client.get("/api/projects").json() if p["remote"].endswith("/orders"))
    report_url = f"{console_url}/user/#project/{project}/report"

    with pw.sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("DEVCONTEXT_TEST_CHROMIUM"))
        try:
            context = browser.new_context()
            admin = context.new_page()
            customer = context.new_page()
            login(customer, report_url, member["email"], member["initial_password"])
            pw.expect(customer.get_by_role("heading", name="需要准入审批权限")).to_be_visible()
            login(admin, console_url + "/admin/", member["email"], member["initial_password"])
            pw.expect(admin.locator("#login-error")).to_have_text("需要平台管理员")
            login(admin, console_url + "/admin/", admin_email, admin_password)

            search = admin.get_by_role("search")
            search.get_by_label("按邮箱搜索客户").fill("A8C")
            search.get_by_role("button", name="搜索", exact=True).click()
            matches = admin.get_by_role("region", name="客户账号搜索结果")
            pw.expect(matches).to_contain_text("外部组织")
            matches.get_by_role("link", name="查看账号 other-a8c@example.test").click()
            pw.expect(admin.get_by_role("row", name="other-a8c@example.test", exact=False)).to_be_focused()

            search.get_by_label("按邮箱搜索客户").fill("member0")
            search.get_by_role("button", name="搜索", exact=True).click()
            matches.get_by_role("link", name="查看账号 " + member["email"]).click()

            customer.reload()
            admin.get_by_role("button", name="管理权限 · example.test/team/orders").click()
            dialog = admin.get_by_role("dialog")
            dialog.get_by_role("checkbox", name=member["email"]).check()
            dialog.get_by_role("button", name="下一页").click()
            dialog.get_by_role("checkbox", name="member9@example.test").check()
            dialog.get_by_role("button", name="下一步：设置权限").click()
            pw.expect(dialog.locator(".selected-members li")).to_have_count(2)
            dialog.get_by_text("准入审批", exact=True).click()
            dialog.get_by_role("button", name="保存权限").click()
            pw.expect(dialog).not_to_be_visible()

            customer.reload()
            customer.get_by_role("link", name="变更审批", exact=True).click()
            # Capturing a trace and opening the report must not enqueue analysis.
            analyze = customer.get_by_role("button", name="立即分析", exact=True)
            pw.expect(analyze).to_be_enabled()
            pw.expect(customer.get_by_text("还没有分析记录", exact=True)).to_be_visible()
            assert not worker.once(analyzer=lambda _: pytest.fail("Analysis started without a click"))
            with customer.expect_response(f"**/projects/{project}/analyze") as started:
                analyze.click()
            assert started.value.status == 202
            run_id = started.value.json()["id"]
            pw.expect(customer.get_by_text("正在分析新增开发轨迹")).to_be_visible()
            pw.expect(analyze).to_be_disabled()

            assert worker.once(
                lambda _: {
                    "message": "",
                    "report_summary": "结算兼容要求",
                    "suggestions": [
                        {
                            "category": "external",
                            "action": "create",
                            "title": "保留订单号",
                            "summary": "财务使用订单号对账",
                            "content": "结算回调必须保留订单号。",
                            "reason": "兼容结算",
                            "quote": "使用订单号",
                            "evidence_seq": trace.json()["seq"],
                            "non_code_context": "财务端对账规则由财务团队提供。",
                        },
                        {
                            "category": "domain",
                            "action": "create",
                            "title": "每周出账",
                            "summary": "财务出账安排",
                            "content": "财务每周五出账。",
                            "reason": "安排对账时间",
                            "quote": "财务每周五出账",
                            "evidence_seq": trace.json()["seq"],
                            "non_code_context": "另一个外部对账期的约定。",
                        },
                    ],
                }
            )
            pw.expect(customer.get_by_text("结算回调必须保留订单号。", exact=True)).to_be_visible()
            pw.expect(customer.get_by_text("财务端对账规则由财务团队提供。")).to_be_visible()
            pw.expect(customer.get_by_text("使用订单号", exact=True)).to_be_visible()
            pw.expect(customer.get_by_role("checkbox", name="采纳建议：每周出账")).not_to_be_checked()
            customer.get_by_role("checkbox", name="采纳建议：保留订单号").check()
            with customer.expect_response(f"**/runs/{run_id}/approve") as approval:
                customer.get_by_role("button", name="确认通过并同步入库（1）").click()
            assert approval.value.json()["status"] == "applying"
            pw.expect(customer.get_by_text("正在合稿并同步入库", exact=True)).to_be_visible()

            def apply_approved(payload):
                assert [item["title"] for item in payload["approved_items"]] == ["保留订单号"]
                return ApplyResult(
                    summary="新增结算契约",
                    operations=[
                        FileOperation(
                            action="write",
                            path="external/orders.md",
                            markdown=(
                                "---\nname: orders\ndescription: 修改结算回调前必读\n---\n\n"
                                "# 对账字段\n\n结算回调必须保留订单号。\n"
                            ),
                        )
                    ],
                )

            # Playwright's synchronous driver already runs an asyncio loop on this thread.
            with ThreadPoolExecutor(max_workers=1) as pool:
                assert pool.submit(worker.once, applier=apply_approved).result()
            published = client.get(f"/api/runs/{run_id}").json()
            assert published["status"] == "published", published.get("apply_error")
            pw.expect(customer.get_by_text("已发布 · 采纳 1/2", exact=True)).to_be_visible()
            pw.expect(customer.get_by_text("已拒绝", exact=True)).to_be_visible()
            customer.get_by_role("button", name="查看入库 Git Diff").click()
            pw.expect(customer.get_by_text("external/orders.md", exact=True)).to_be_visible()
            pw.expect(analyze).to_be_disabled()

            customer.get_by_role("link", name="知识内容", exact=True).click()
            customer.get_by_role("navigation", name="知识目录").get_by_role("link", name="对账字段").click()
            pw.expect(customer.get_by_role("heading", name="对账字段", exact=True)).to_be_visible()
            pw.expect(customer.get_by_text("结算回调必须保留订单号。", exact=True)).to_be_visible()

            # Grant temporary write permission from UI, write via agent API, then revoke.
            customer.get_by_role("button", name="临时授权整理", exact=True).click()
            grant_dialog = customer.get_by_role("dialog")
            grant_dialog.get_by_role("button", name="开启临时授权", exact=True).click()
            pw.expect(grant_dialog).not_to_be_visible()
            pw.expect(customer.get_by_text("整理授权", exact=False)).to_be_visible()

            write = {
                "project": remote,
                "action": "write",
                "path": "runtime/prod.md",
                "markdown": (
                    "---\nname: prod\ndescription: 发布前核对生产域名\n---\n\n"
                    "# 生产环境\n\n域名：`orders.prod.internal`"
                ),
            }
            client.post("/api/knowledge/write", json=write).raise_for_status()
            customer.get_by_role("button", name="收回", exact=True).click()
            pw.expect(customer.get_by_role("button", name="临时授权整理", exact=True)).to_be_visible()
            assert client.post("/api/knowledge/write", json=write).status_code == 403
        finally:
            browser.close()


def test_version_overview(console_url, client, monkeypatch):
    from server import releases

    monkeypatch.setattr(releases, "catalog", lambda: {
        "client": {"version": "0.10.0"}, "plugin": {"version": "2.2.0"}, "stale": False,
    })
    admin = {"email": "admin@localhost", "password": os.environ["DEVCONTEXT_ADMIN_PASSWORD"]}
    client.post("/api/login", json=admin).raise_for_status()
    org = client.post("/api/orgs", json={"name": "更新测试"}).json()["id"]
    member = client.post(f"/api/orgs/{org}/accounts", json={
        "email": "owner@example.test", "org_role":"org_admin",
    }).json()
    client.post(f"/api/orgs/{org}/accounts", json={"email":"unknown@example.test"}).raise_for_status()
    client.post("/api/login", json={"email": member["email"], "password":member["initial_password"]}).raise_for_status()
    client.post("/api/versions", json={"client":"0.9.0", "plugin":"2.2.0", "platform":"windows-x86_64"}).raise_for_status()
    with pw.sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("DEVCONTEXT_TEST_CHROMIUM"))
        try:
            page = browser.new_page()
            for url, email, password in [
                ("/admin/", admin["email"], admin["password"]),
                ("/user/#org", member["email"], member["initial_password"]),
            ]:
                login(page, console_url + url, email, password)
                page.get_by_role("button", name="客户端与插件版本").click(timeout=6000)
                region = page.get_by_role("region", name="版本统计")
                pw.expect(region).to_contain_text("1/2 人已上报")
                pw.expect(region).to_contain_text("待更新 1 人")
                region.get_by_label("只看待更新").check()
                pw.expect(region).to_contain_text(member["email"])
                pw.expect(region).not_to_contain_text("unknown@example.test")
                page.set_viewport_size({"width": 390, "height": 844})
                table = region.locator("table")
                pw.expect(table).to_be_visible()
                assert table.evaluate("el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1")
                page.set_viewport_size({"width": 1280, "height": 800})
            page.goto(console_url + "/user/#setup")
            prompt = page.get_by_label("安装提示词")
            pw.expect(page.get_by_text("可安装客户端 v0.10.0 和 Codex 插件 v2.2.0。")).to_be_visible()
            assert "client-v0.10.0" in prompt.input_value() and "install_plugin.py" not in prompt.input_value()
            page.route("**/api/releases", lambda route: route.fulfill(json={"client": None, "plugin": None, "stale": False}))
            page.reload()
            pw.expect(page.get_by_text("客户端和插件尚未正式发布。", exact=False)).to_be_visible()
            assert "install_plugin.py" in prompt.input_value() and "/releases/tag/" not in prompt.input_value()
        finally:
            browser.close()
