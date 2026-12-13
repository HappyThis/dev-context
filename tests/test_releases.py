import json
from zipfile import ZipFile

import pytest

from scripts import release
from server import releases


def make_release(tag, **extra):
    names = ["latest.json"] if tag.startswith("client") else ["devcontext.zip", "devcontext.zip.sig"]
    return {"tag_name": tag, "assets": [{"name": n, "size": 100, "state": "uploaded"} for n in names], **extra}


def test_independent_versions_and_cache(monkeypatch):
    rows = [
        make_release("client-v1.10.0"), make_release("plugin-v2.1.0"),
        make_release("plugin-v2.1.1", draft=True), make_release("plugin-v3.0.0", prerelease=True),
        make_release("client-v1.9.0"), make_release("client-v9.0.0", assets=[]),
        make_release("plugin-v2.2.0-beta"), make_release("v8.0.0"),
    ]
    monkeypatch.setattr(releases, "_deadline", 0)
    monkeypatch.setattr(releases, "_cache", {})
    monkeypatch.setattr(releases, "releases", lambda: rows)
    catalog = releases.catalog()
    assert catalog["client"]["version"] == "1.10.0"
    assert catalog["plugin"]["version"] == "2.1.0"
    assert not catalog["stale"]
    monkeypatch.setattr(releases, "releases", lambda: (_ for _ in ()).throw(OSError()))
    assert releases.catalog() == catalog
    monkeypatch.setattr(releases, "_deadline", 0)
    assert releases.catalog() == {**catalog, "stale": True}


def test_release_package(tmp_path):
    with pytest.raises(ValueError):
        release.validate("client-v999.0.0")
    version = json.loads((release.PLUGIN / ".codex-plugin/plugin.json").read_bytes())["version"]
    assert release.validate("plugin-v" + version) == ("plugin", version)
    release.validate("client-v" + json.loads((release.DESKTOP / "tauri.conf.json").read_bytes())["version"])
    release.package_plugin(tmp_path)
    with ZipFile(tmp_path / "devcontext.zip") as archive:
        assert "hooks/hooks.json" in archive.namelist()
        assert ".codex-plugin/plugin.json" in archive.namelist()
        assert "{{token}}" in archive.read(".mcp.json").decode()
        hooks = json.loads(archive.read("hooks/hooks.json"))["hooks"]
        assert len(hooks) == 4
        for event, groups in hooks.items():
            command = groups[0]["hooks"][0]
            assert not command.get("async")
            for key in ["command", "commandWindows"]:
                assert command[key].startswith("curl")
                assert ("/context" if event == "SessionStart" else "/capture") in command[key]


def test_version_reporting_and_tool_permissions(client, monkeypatch):
    monkeypatch.setattr(releases, "catalog", lambda: releases.latest([]))
    def login(email, password):
        r = client.post("/api/login", json={"email": email, "password": password})
        client.cookies.clear()
        return {"Authorization": "Bearer " + r.json()["token"]}

    admin = login("admin@localhost", "integration-password")
    org = client.post("/api/orgs", headers=admin, json={"name": "updates"}).json()["id"]
    other = client.post("/api/orgs", headers=admin, json={"name": "other"}).json()["id"]
    accounts = f"/api/orgs/{org}/accounts"
    employee = client.post(accounts, headers=admin, json={"email": "staff@test.example"}).json()
    user = login(employee["email"], employee["initial_password"])
    endpoint = f"/api/orgs/{org}/versions"
    assert client.get(endpoint, headers=user).status_code == 403
    assert client.get("/api/org/versions", headers=user).status_code == 403
    assert client.get(endpoint, headers=admin).json()["accounts"][0]["reported_at"] is None
    info = {"client": "0.2.0", "plugin": "2.2.0", "platform": "windows-x86_64"}
    assert client.post("/api/versions", json=info).status_code == 401
    for i in [info, {**info, "client": "0.3.0"}]:
        client.post("/api/versions", headers=user, json=i).raise_for_status()
    assert client.post("/api/versions", headers=user, json={**info,"client":"bad"}).status_code == 422
    row, = client.get(endpoint, headers=admin).json()["accounts"]
    assert row["client"] == "0.3.0" and row["plugin"] == "2.2.0" and row["reported_at"]
    assert not client.get(f"/api/orgs/{other}/versions", headers=admin).json()["accounts"]
    arguments = {"project": "@environment"}
    for name, args, status in [
        ("read_knowledge", arguments, 200),
        ("unknown_tool", arguments, 404),
        ("search_archive", {**arguments, "query":"x", "limit":51}, 422),
        ("write_knowledge", {**arguments, "action":"delete", "path":"test.md"}, 403),
    ]:
        r = client.post("/api/mcp/call", headers=user, json={"name": name, "arguments": args})
        assert r.status_code == status, r.text
    assert client.get("/api/knowledge/context", headers=user).json() == {}


def test_client_release_asset_index(tmp_path):
    import base64

    signature = base64.b64encode(b"comment\nsignature\ntrusted comment: test\tversion:1.0.0\nend").decode()
    for target, suffix in release.TARGETS.items():
        asset = tmp_path / ("devcontext-" + target + suffix)
        asset.write_bytes(b"example")
        (tmp_path / (asset.name + ".sig")).write_text(signature)
    with pytest.raises(ValueError):
        release.finish(tmp_path, "client", "1.0.1")
    release.finish(tmp_path, "client", "1.0.0")
    index = json.loads((tmp_path / "latest.json").read_bytes())
    assert set(index["platforms"]) == set(release.TARGETS)
    for target, platform in index["platforms"].items():
        assert "/client-v1.0.0/" in platform["url"] and target in platform["url"]
        assert platform["signature"] == signature
