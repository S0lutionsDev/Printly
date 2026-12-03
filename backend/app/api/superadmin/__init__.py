from fastapi import APIRouter
from app.api.superadmin.auth import router as auth_router
from app.api.superadmin.dashboard import router as dashboard_router
from app.api.superadmin.tenants import router as tenants_router
from app.api.superadmin.auditoria import router as auditoria_router

superadmin_router = APIRouter()
superadmin_router.include_router(auth_router, prefix="/auth", tags=["superadmin-auth"])
superadmin_router.include_router(dashboard_router, tags=["superadmin-dashboard"])
superadmin_router.include_router(tenants_router, tags=["superadmin-tenants"])
superadmin_router.include_router(auditoria_router, tags=["superadmin-auditoria"])
