import re
from datetime import datetime, timezone
from fastapi import Request, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from app.core.config import settings
from app.core.security import ALGORITHM
from jose import jwt, JWTError

RESERVADOS = {
    "admin", "www", "api", "app", "superadmin", "mail", "status", "docs",
    "static", "assets", "cdn", "backup", "backups", "staging", "dev", "test"
}
SUBDOMINIO_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$")   # 3–32 caracteres

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="api/auth/login")

def _host(request: Request) -> str:
    return request.headers.get("host", "").split(":")[0].strip().lower()

def get_tenant_subdomain(request: Request) -> str:
    """
    Resuelve el subdominio del tenant (F0.1).
    En producción:
    - Se extrae estrictamente del Host respecto a settings.BASE_DOMAIN.
    - Se rechazan hosts raíz, hosts sin subdominio válido y subdominios reservados.
    - Se ignora completamente X-Tenant-Subdomain y se elimina cualquier fallback a demo.
    En development / testing:
    - Se permite el header X-Tenant-Subdomain o fallback a 'demo' para desarrollo local y pruebas.
    """
    host = _host(request)
    if settings.ENVIRONMENT == "production":
        base = settings.BASE_DOMAIN.lower()
        if not host.endswith("." + base):
            raise HTTPException(status_code=404, detail="Tenant no encontrado")
        sub = host[: -(len(base) + 1)]
        if "." in sub or sub in RESERVADOS or not SUBDOMINIO_RE.match(sub):
            raise HTTPException(status_code=404, detail="Tenant no encontrado")
        return sub

    # development / testing: se permite el header y el fallback a "demo"
    hdr = (request.headers.get("X-Tenant-Subdomain") or "").strip().lower()
    return hdr or "demo"

def get_current_tenant(
    db: Session = Depends(get_db), 
    subdomain: str = Depends(get_tenant_subdomain)
) -> Tenant:
    """
    Obtiene el tenant actual y valida su estado de ciclo de vida (F0.2).
    - Inexistente, pendiente_borrado o eliminado -> 404
    - Suspendido o activo=False -> 503 con código 'tenant_suspendido'
    """
    tenant = db.query(Tenant).filter(Tenant.subdominio == subdomain).first()
    if not tenant:
        antiguo = db.query(Tenant).filter(Tenant.subdominio_anterior == subdomain).first()
        if antiguo and getattr(antiguo, "subdominio_anterior_hasta", None):
            hasta = antiguo.subdominio_anterior_hasta
            if hasta.tzinfo is None:
                hasta = hasta.replace(tzinfo=timezone.utc)
            if hasta > datetime.now(timezone.utc) and getattr(antiguo, "estado", None) not in ("pendiente_borrado", "eliminado"):
                raise HTTPException(
                    status_code=301,
                    detail={"codigo": "subdominio_renombrado", "nuevo_subdominio": antiguo.subdominio},
                    headers={"Location": settings.get_public_url(antiguo.subdominio, "/")},
                )
        raise HTTPException(status_code=404, detail="Tenant no encontrado")

    estado = getattr(tenant, "estado", None)
    if estado in ("pendiente_borrado", "eliminado"):
        raise HTTPException(status_code=404, detail="Tenant no encontrado")
    if estado == "suspendido" or not getattr(tenant, "activo", True):
        raise HTTPException(
            status_code=503,
            detail={"codigo": "tenant_suspendido", "mensaje": "Este servicio está temporalmente suspendido."}
        )
    return tenant

def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> Usuario:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="No se pudo validar las credenciales",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        user_id_str: str = payload.get("sub")
        if user_id_str is None:
            raise credentials_exception
        user_id = int(user_id_str) # Protegido contra no-enteros (SEC-14)
    except (JWTError, ValueError, TypeError):
        raise credentials_exception
        
    user = db.query(Usuario).filter(Usuario.id == user_id).first()
    if user is None:
        raise credentials_exception

    # Validar claim de tenant si viene presente en el JWT (SEC-08)
    token_tid = payload.get("tid")
    if token_tid is not None and int(token_tid) != user.tenant_id:
        raise credentials_exception

    # Validar que el comercio del usuario esté activo y no suspendido (F0.2)
    if user.tenant_id:
        t = db.query(Tenant).filter(Tenant.id == user.tenant_id).first()
        if not t:
            raise credentials_exception
        estado = getattr(t, "estado", None)
        if estado in ("suspendido", "pendiente_borrado", "eliminado") or not getattr(t, "activo", True):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Comercio inactivo o suspendido"
            )

    return user

def get_current_active_user(current_user: Usuario = Depends(get_current_user)) -> Usuario:
    if not current_user.activo:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Usuario inactivo")
    return current_user

def get_tenant_user(
    current_user: Usuario = Depends(get_current_active_user),
    tenant: Tenant = Depends(get_current_tenant)
) -> Usuario:
    """
    Garantiza que el usuario registrado pertenezca al tenant resuelto en la request (SEC-02).
    Evita que un usuario de un comercio cree pedidos en otro comercio.
    """
    if current_user.tenant_id != tenant.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Esta cuenta no pertenece a este comercio"
        )
    return current_user

def require_operador_o_admin(
    current_user: Usuario = Depends(get_current_active_user),
    tenant: Tenant = Depends(get_current_tenant)
) -> Usuario:
    if current_user.tenant_id != tenant.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, 
            detail="No autorizado para este negocio"
        )
    if current_user.rol not in ("operador", "admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, 
            detail="Se requiere rol de operador o administrador"
        )
    return current_user

def require_admin(
    current_user: Usuario = Depends(get_current_active_user),
    tenant: Tenant = Depends(get_current_tenant)
) -> Usuario:
    if current_user.tenant_id != tenant.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No autorizado para este negocio"
        )
    if current_user.rol != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Se requiere rol de administrador del comercio"
        )
    return current_user
