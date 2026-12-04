"""Run the two Web consoles against an isolated database and published Git files."""

import os
import socket
import threading
import time

import pytest
import uvicorn

from server import worker
from server.api import api

pw = pytest.importorskip("playwright.sync_api", reason="install the e2e dependency group")


@pytest.fixture
def console_url(client):
    # The client fixture owns the FastAPI lifespan, database schema and Git directory.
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


def test_select_reviewers_approve_and_retrieve(console_url, client):
    admin_email = "admin@localhost"
    admin_password = os.environ["DEVCONTEXT_ADMIN_PASSWORD"]
    client.post("/api/login", json={"email": admin_email, "password": admin_password}).raise_for_status()
    org = client.post("/api/orgs", json={"name": "测试组织"}).json()["id"]
    for n in range(10):
        result = client.post(f"/api/orgs/{org}/accounts", json={"email": f"member{n}@example.test"})
        result.raise_for_status()
        if n == 0:
            member = result.json()
    client.post("/api/logout")
    client.post("/api/login", json={"email": member["email"], "password": member["initial_password"]}).raise_for_status()
    remote = "https://example.test/team/orders.git"
    trace = client.post("/api/traces", json={
        "remotes": [remote], "session_id": "e2e", "event_id": "turn1",
        "kind": "UserPromptSubmit", "body": {"prompt": "结算使用订单号对账"},
        "occurred_at": "2026-12-04T00:00:00Z",
    })
    trace.raise_for_status()
    project = next(p["id"] for p in client.get("/api/projects").json() if p["remote"].endswith("/orders"))
    report_url = f"{console_url}/user/#project/{project}/report"

    with pw.sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        try:
            context = browser.new_context()
            admin = context.new_page()
            customer = context.new_page()
            login(customer, report_url, member["email"], member["initial_password"])
            pw.expect(customer.get_by_role("heading", name="暂无变更审阅权限")).to_be_visible()
            login(admin, console_url + "/admin/", member["email"], member["initial_password"])
            pw.expect(admin.locator("#login-error")).to_have_text("需要平台管理员")
            login(admin, console_url + "/admin/", admin_email, admin_password)
            customer.reload()
            pw.expect(customer.locator("#identity")).to_have_text(member["email"])
            admin.get_by_role("button", name="管理权限 · example.test/team/orders").click()
            dialog = admin.get_by_role("dialog")
            dialog.get_by_role("checkbox", name=member["email"]).check()
            dialog.get_by_role("button", name="下一页").click()
            dialog.get_by_role("checkbox", name="member9@example.test").check()
            dialog.get_by_role("button", name="下一步：设置权限").click()
            pw.expect(dialog.locator(".selected-members li")).to_have_count(2)
            dialog.get_by_text("审批发布", exact=True).click()
            dialog.get_by_role("button", name="保存权限").click()
            pw.expect(dialog).not_to_be_visible()

            # The real queue, approval and publication use a deterministic analysis result.
            client.post(f"/api/projects/{project}/analyze", json={}).raise_for_status()
            assert worker.once(lambda _: {"message": "", "report_summary": "结算兼容要求", "suggestions": [{
                "path": "api/orders.md", "action": "add", "title": "保留订单号", "reason": "兼容结算",
                "markdown": "# 对账字段", "quote": "使用订单号", "evidence_seq": trace.json()["seq"],
            }, {
                "path": "api/extra.md", "action": "add", "title": "其他建议", "reason": "用于验证整份表单",
                "markdown": "# 未采纳", "quote": "使用订单号", "evidence_seq": trace.json()["seq"],
            }]})
            customer.reload()
            customer.get_by_role("checkbox", name="保留订单号").check()
            customer.get_by_role("button", name="预览所选版本").click()
            pw.expect(customer.locator("#approval-preview")).to_contain_text("api/orders.md")
            pw.expect(customer.locator("#approval-preview")).not_to_contain_text("api/extra.md")
            customer.get_by_role("button", name="提交审批", exact=True).click()
            pw.expect(customer.get_by_role("checkbox", name="保留订单号")).to_be_disabled()
            customer.get_by_role("link", name="项目知识", exact=True).click()
            customer.locator("#preview").get_by_role("link", name="api", exact=True).click()
            customer.locator("#preview").get_by_role("link", name="orders.md", exact=True).click()
            pw.expect(customer.get_by_role("heading", name="对账字段")).to_be_visible()
            result = client.get("/api/search", params={"repository": remote, "q": "对账字段"})
            assert [r["path"] for r in result.json()] == ["api/orders.md"]
            customer.locator("#message").fill("补充订单号适用范围")
            with customer.expect_response(lambda response: response.url.endswith("/chat") and response.request.method == "POST") as sent:
                customer.get_by_role("button", name="发送", exact=True).click()
            assert sent.value.status == 202
            assert worker.once(lambda _: {"message": "已整理待审建议", "report_summary": "订单号适用范围", "suggestions": [{
                "path": "api/orders.md", "action": "modify", "title": "补充适用范围", "reason": "用户提出补充",
                "markdown": "# 对账字段\n限财务结算", "quote": "补充订单号适用范围", "evidence_seq": None,
            }]})
            customer.get_by_role("link", name="查看审批报告", exact=True).click()
            customer.get_by_role("checkbox", name="补充适用范围").check()
            customer.get_by_role("button", name="提交审批", exact=True).click()
            pw.expect(customer.get_by_role("checkbox", name="补充适用范围")).to_be_disabled()
            customer.get_by_role("link", name="项目知识", exact=True).click()
            customer.locator("#preview").get_by_role("link", name="api", exact=True).click()
            customer.locator("#preview").get_by_role("link", name="orders.md", exact=True).click()
            pw.expect(customer.get_by_text("限财务结算", exact=True)).to_be_visible()
            admin.get_by_role("button", name="退出", exact=True).click()
            pw.expect(admin.get_by_role("heading", name="登录平台管理后台")).to_be_visible()
            customer.reload()
            pw.expect(customer.get_by_role("heading", name="对账字段")).to_be_visible()
        finally:
            browser.close()
