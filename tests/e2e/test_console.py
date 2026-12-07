"""Run the two Web consoles against an isolated database and published Git files."""

import os
import socket
import threading
import time

import pytest
import uvicorn

from server import worker
from server.agent import record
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
            "body": {"prompt": "结算使用订单号对账"},
            "occurred_at": "2026-12-04T00:00:00Z",
        },
    )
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
            customer.get_by_role("link", name="项目知识", exact=True).click()
            with customer.expect_response(lambda response: response.url.endswith("/analyze")) as started:
                customer.get_by_role("button", name="立即分析", exact=True).click()
            assert started.value.status == 202
            pw.expect(customer.get_by_text("正在分析新增开发轨迹")).to_be_visible()
            pw.expect(customer.get_by_role("button", name="立即分析", exact=True)).to_be_disabled()
            record(started.value.json()["id"], {"type": "stage.changed", "stage": "investigating"})

            assert worker.once(
                lambda _: {
                    "message": "",
                    "report_summary": "结算兼容要求",
                    "suggestions": [
                        {
                            "path": "external/orders.md",
                            "action": "add",
                            "title": "保留订单号",
                            "reason": "兼容结算",
                            "markdown": "# 对账字段",
                            "quote": "使用订单号",
                            "evidence_seq": trace.json()["seq"],
                            "non_code_context": "财务端对账规则由财务团队提供。",
                        },
                        {
                            "path": "external/extra.md",
                            "action": "add",
                            "title": "其他建议",
                            "reason": "用于验证整份表单",
                            "markdown": "# 未采纳",
                            "quote": "使用订单号",
                            "evidence_seq": trace.json()["seq"],
                            "non_code_context": "另一个外部对账期的约定。",
                        },
                    ],
                }
            )
            approval = customer.get_by_role("region", name="知识变更")
            pw.expect(approval.get_by_text("新增知识", exact=True)).to_have_count(2)
            pw.expect(customer.get_by_text("结算兼容要求", exact=True)).to_be_visible()
            approval.get_by_role("button", name="核对正文与证据").first.click()
            pw.expect(approval.get_by_role("heading", name="对账字段")).to_be_visible()
            approval.get_by_role("button", name="依据与原话").click()
            pw.expect(approval.get_by_text("财务端对账规则由财务团队提供。")).to_be_visible()
            pw.expect(approval.get_by_text("使用订单号")).to_be_visible()
            customer.get_by_role("checkbox", name="保留订单号").check()
            customer.get_by_role("button", name="提交审批", exact=True).click()
            pw.expect(customer.get_by_role("checkbox", name="保留订单号")).to_be_disabled()

            customer.get_by_role("link", name="项目知识", exact=True).click()
            customer.get_by_role("link", name="对账字段", exact=True).click()
            pw.expect(customer.locator("#knowledge-preview").get_by_role("heading", name="对账字段")).to_be_visible()

            # Grant temporary write permission from UI, write via agent API, then revoke.
            customer.get_by_role("button", name="临时授权整理", exact=True).click()
            grant_dialog = customer.get_by_role("dialog")
            grant_dialog.get_by_role("button", name="开启临时授权", exact=True).click()
            pw.expect(grant_dialog).not_to_be_visible()
            pw.expect(customer.get_by_text("整理授权", exact=False)).to_be_visible()

            write_res = client.post(
                "/api/knowledge/write",
                json={
                    "repository": remote,
                    "action": "write",
                    "path": "deployment/prod.md",
                    "markdown": "# 生产环境\n\n域名：`orders.prod.internal`",
                },
            )
            assert write_res.status_code == 200
            customer.get_by_role("button", name="收回", exact=True).click()
            pw.expect(customer.get_by_role("button", name="临时授权整理", exact=True)).to_be_visible()
        finally:
            browser.close()
