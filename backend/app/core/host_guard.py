from starlette.responses import JSONResponse
from app.core.config import settings


class GuardaDeHost:
    """
    /api/superadmin sólo existe en ADMIN_HOST; el host de admin no sirve rutas de tenant (F0.3).
    En desarrollo/testing se permite localhost si ALLOW_SUPERADMIN_LOCAL está activo.
    """
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = dict(scope.get("headers", []))
            host = headers.get(b"host", b"").decode("latin1", errors="ignore").split(":")[0].strip().lower()
            path = scope.get("path", "")

            admin_host = settings.ADMIN_HOST.lower().split(":")[0].strip()
            es_ruta_admin = path.startswith("/api/superadmin")

            if settings.ENVIRONMENT == "production":
                es_admin_host = (host == admin_host)
                if (es_ruta_admin != es_admin_host) and (path != "/api/health"):
                    response = JSONResponse({"detail": "No encontrado"}, status_code=404)
                    return await response(scope, receive, send)
            else:
                if es_ruta_admin:
                    local_permitido = settings.ALLOW_SUPERADMIN_LOCAL and host in ("localhost", "127.0.0.1", "testserver")
                    if not (host == admin_host or local_permitido):
                        response = JSONResponse({"detail": "No encontrado"}, status_code=404)
                        return await response(scope, receive, send)
                elif host == admin_host and path != "/api/health":
                    response = JSONResponse({"detail": "No encontrado"}, status_code=404)
                    return await response(scope, receive, send)

        await self.app(scope, receive, send)

