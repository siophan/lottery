import httpx
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import create_app
from app import db
from app.adapters import Draw
from app.dayys_session import DataYsSession
from app.draw_log import draw_rows_line
from tests.points_helpers import set_points_raw


def build(handler=None):
    conn = db.connect(":memory:"); db.init_db(conn)
    def router(req):
        if req.url.path.endswith("/auth/login"):
            return httpx.Response(200, json={"code": 0, "data": {"token": "DYTOKEN12345", "userInfo": {}}})
        if handler is None:
            raise AssertionError(f"不应转发上游: {req.url}")
        return handler(req)
    client = httpx.AsyncClient(base_url="https://up.example/api", transport=httpx.MockTransport(router))
    dayys = DataYsSession(client, "SRV", "pw", "dev", "1004", token_ttl=3600)
    app = create_app(Settings(session_ttl=3600), client=client, conn=conn, dayys=dayys)
    u = db.create_user(conn, "U1", "pw", None)
    set_points_raw(conn, "U1", 10)
    return conn, TestClient(app), {"token": db.create_session(conn, u.id, 3600)}


def rows_lines(out):
    return [l for l in out.splitlines() if l.startswith("[draw-rows]")]


def test_line_format_marks_short():
    assert draw_rows_line("ds/qkltj", "5001", 300, 10, "U1") == \
        "[draw-rows] ds/qkltj code=5001 req=300 ret=10 user=U1 SHORT"
    assert draw_rows_line("topRows", "6001", 20, 20, "U1") == \
        "[draw-rows] topRows code=6001 req=20 ret=20 user=U1"
    assert draw_rows_line("topRows", "6001", 20, None, "U1") == \
        "[draw-rows] topRows code=6001 req=20 ret=- user=U1"


def test_ds_draw_result_logs_requested_and_returned(capsys):
    conn, tc, H = build()
    db.insert_draws(conn, 1, "5001", [
        Draw("202611220001", "1,2,3,4,5", "2026-11-22 00:01:00"),
        Draw("202611220002", "5,4,3,2,1", "2026-11-22 00:02:00"),
    ], 1)
    assert tc.get("/api/ds/qkltj/draw-result?code=5001&rows=300", headers=H).json()["code"] == 0
    lines = rows_lines(capsys.readouterr().out)
    assert lines == ["[draw-rows] ds/qkltj code=5001 req=300 ret=2 user=U1 SHORT"]


def test_ds_draw_result_unauthenticated_not_logged(capsys):
    _, tc, _ = build()
    tc.get("/api/ds/qkltj/draw-result?code=5001&rows=300")
    assert rows_lines(capsys.readouterr().out) == []


def test_proxy_top_rows_post_logs_upstream_count(capsys):
    def handler(req):
        return httpx.Response(200, json={"code": 0, "data": [
            {"expect": str(i), "opennumber": "1,2,3"} for i in range(10)]})
    _, tc, H = build(handler)
    tc.post("/api/lotteryNumber/topRows", headers=H, json={"code": "1105", "rows": 300})
    tc.post("/api/lotteryNumber/mantissaTopRows", headers=H, json={"code": "1105", "rows": 240, "mantissa": "1"})
    assert rows_lines(capsys.readouterr().out) == [
        "[draw-rows] topRows code=1105 req=300 ret=10 user=U1 SHORT",
        "[draw-rows] mantissaTopRows code=1105 req=240 ret=10 user=U1 SHORT",
    ]


def test_proxy_top_rows_get_query_and_bad_body(capsys):
    def handler(req):
        return httpx.Response(200, json={"code": 10001, "msg": "x"})
    _, tc, H = build(handler)
    tc.get("/api/lotteryNumber/topRows?code=6001&rows=5", headers=H)
    tc.post("/api/lotteryNumber/topRows", headers=H, content=b"not json")
    assert rows_lines(capsys.readouterr().out) == [
        "[draw-rows] topRows code=6001 req=5 ret=- user=U1",
        "[draw-rows] topRows code=- req=- ret=- user=U1",
    ]


def test_other_paths_not_logged(capsys):
    def handler(req):
        return httpx.Response(200, json={"code": 0, "data": []})
    _, tc, H = build(handler)
    tc.get("/api/user/info", headers=H)
    assert rows_lines(capsys.readouterr().out) == []
