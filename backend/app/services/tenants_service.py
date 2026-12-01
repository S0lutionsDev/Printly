import os
import re
import secrets
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.contador import TenantContador
from app.models.precios import PreciosConfig
from app.models.usuario import Usuario
from app.models.sesion import SesionVerificacion

RESERVADOS = {
    "admin", "www", "api", "app", "superadmin", "mail", "status", "docs",
    "static", "assets", "cdn", "backup", "backups", "staging", "dev", "test"
}
SUBDOMINIO_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$")  # 3–32 caracteres

PRECIOS_INICIALES = {
    "precio_bn_pagina": 25.00,
    "precio_color_pagina": 60.00,
    "recargo_a3": 1.60,
    "recargo_oficio": 1.15,
    "descuento_doble_faz": 1.00,
    "ofrece_a3": True,
    "ofrece_oficio": True
}


def _sha256(val: str) -> str:
    return hashlib.sha256(val.encode("utf-8")).hexdigest()


def _en_retencion(db: Session, sub: str) -> bool:
    ahora = datetime.now(timezone.utc)
    t = db.query(Tenant).filter(
        Tenant.subdominio_anterior == sub,
        Tenant.subdominio_anterior_hasta > ahora
    ).first()
    return t is not None


def validar_subdominio(db: Session, sub: str) -> str:
    """
    Valida formato, caracteres, subdominios reservados, unicidad y período de retención (F1.3).
    """
    if not sub:
        raise ValueError("El subdominio no puede estar vacío.")
    sub = sub.strip().lower()
    if not SUBDOMINIO_RE.match(sub):
        raise ValueError("Formato inválido (3–32 caracteres; sólo letras minúsculas, números y guiones).")
    if sub in RESERVADOS:
        raise ValueError(f"El subdominio «{sub}» está reservado por el sistema.")
    if db.query(Tenant).filter(Tenant.subdominio == sub).first():
        raise ValueError(f"El subdominio «{sub}» ya existe.")
    if _en_retencion(db, sub):
        raise ValueError(f"El subdominio «{sub}» está retenido temporalmente tras un cambio de nombre.")
    return sub


def provisionar_tenant(
    db: Session,
    *,
    subdominio: str,
    nombre_negocio: str,
    plan: str = "inicial",
    admin_email: str,
    admin_nombre: str,
    actor_id: Optional[int] = None
) -> Tuple[Tenant, str]:
    """
    Servicio único de aprovisionamiento atómico de un nuevo tenant (F1.3).
    Crea el tenant, sucursal central, contador, precios iniciales y la cuenta de administrador
    con enlace de activación seguro de un solo uso (token con hash SHA-256).
    """
    sub = validar_subdominio(db, subdominio)
    try:
        t = Tenant(
            subdominio=sub,
            nombre_negocio=nombre_negocio.strip(),
            plan=plan,
            estado="provisionando",
            activo=True,
            creado_por_superadmin_id=actor_id
        )
        db.add(t)
        db.flush()

        suc = Sucursal(tenant_id=t.id, nombre="Casa Central")
        contador = TenantContador(tenant_id=t.id, ultimo_codigo=0)
        precios = PreciosConfig(tenant_id=t.id, **PRECIOS_INICIALES)
        db.add_all([suc, contador, precios])

        admin = Usuario(
            tenant_id=t.id,
            nombre=admin_nombre.strip(),
            email=admin_email.lower().strip(),
            rol="admin",
            password_hash=None,
            email_verificado=True,
            activo=True
        )
        db.add(admin)
        db.flush()

        raw_token = secrets.token_urlsafe(32)
        token_hash = _sha256(raw_token)
        expira = datetime.now(timezone.utc) + timedelta(days=7)
        db.add(SesionVerificacion(
            tenant_id=t.id,
            usuario_id=admin.id,
            tipo="activacion_admin",
            token=token_hash,
            expira_en=expira,
            usado=False
        ))

        t.estado = "activo"
        db.commit()
        db.refresh(t)
    except Exception:
        db.rollback()
        raise

    storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    os.makedirs(os.path.join(storage_dir, f"t_{t.id}"), exist_ok=True)

    enlace_activacion = settings.get_public_url(sub, f"/activar/{raw_token}")
    return t, enlace_activacion

