# 开奖列表取数日志：记下客户端要了多少期、实际返回多少期，便于追查「选了 N 期却只显示几期」。
# 一行一条，以 [draw-rows] 开头（journalctl -u ys-middleware | grep draw-rows）；返回少于请求时行尾带 SHORT。
# 覆盖两条取数路径：我方数据源 /api/ds/<source>/draw-result 和转发上游的 lotteryNumber/topRows、mantissaTopRows。
import json

# 键是 gate.normalize 之后的小写路径
UPSTREAM_DRAW_PATHS = {"lotterynumber/toprows": "topRows", "lotterynumber/mantissatoprows": "mantissaTopRows"}


def _show(v) -> str:
    return "-" if v is None or v == "" else str(v)


def draw_rows_line(route: str, code, requested, returned, user_code) -> str:
    line = (f"[draw-rows] {route} code={_show(code)} req={_show(requested)} "
            f"ret={_show(returned)} user={_show(user_code)}")
    try:
        if returned is not None and int(returned) < int(requested):
            line += " SHORT"
    except (TypeError, ValueError):
        pass
    return line


def log_draw_rows(route: str, code, requested, returned, user_code) -> None:
    print(draw_rows_line(route, code, requested, returned, user_code))


def upstream_request_params(body: bytes, query) -> tuple:
    """转发上游的取数请求里客户端要的 (code, rows)：POST 读 JSON 体，GET 读查询参数；读不出来给 None。"""
    params = {}
    try:
        obj = json.loads(body) if body else {}
        if isinstance(obj, dict):
            params = obj
    except (ValueError, RecursionError):
        pass
    code = params.get("code", query.get("code"))
    rows = params.get("rows", query.get("rows"))
    return code, rows


def returned_count(content: bytes):
    """上游返回体里 data 列表的长度；不是成功的列表返回 None。"""
    try:
        obj = json.loads(content)
    except (ValueError, RecursionError):
        return None
    data = obj.get("data") if isinstance(obj, dict) else None
    return len(data) if isinstance(data, list) else None
