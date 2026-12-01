from starlette.responses import JSONResponse

class LimitarTamanoSubida:
    """Rechaza con 413 los POST a /api/pedidos/ cuyo Content-Length supera el máximo del pedido."""
    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] == "POST" and scope["path"].startswith("/api/pedidos"):
            headers = dict(scope.get("headers", []))
            cl = headers.get(b"content-length")
            if cl:
                try:
                    val = int(cl.decode("ascii", errors="ignore"))
                    if val > self.max_bytes:
                        resp = JSONResponse({"detail": "El pedido supera el tamaño máximo permitido."}, status_code=413)
                        return await resp(scope, receive, send)
                except ValueError:
                    pass
        await self.app(scope, receive, send)

