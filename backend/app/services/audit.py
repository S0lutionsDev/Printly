from typing import Any, Dict, Optional
from sqlalchemy.orm import Session
from app.models.superadmin import SuperadminAudit


def auditar(
    db: Session,
    *,
    actor_id: Optional[int],
    accion: str,
    entidad_tipo: Optional[str] = None,
    entidad_id: Optional[int] = None,
    tenant_id: Optional[int] = None,
    objetivo: Optional[str] = None,
    resultado: str = "ok",
    ip: Optional[str] = None,
    ua: Optional[str] = None,
    detalle: Optional[Dict[str, Any]] = None,
) -> SuperadminAudit:
    """Registra una entrada en la bitácora inmutable `superadmin_audit`."""
    obj = objetivo
    if not obj and entidad_tipo:
        obj = f"{entidad_tipo}:{entidad_id}" if entidad_id is not None else entidad_tipo
    tid = tenant_id if tenant_id is not None else (entidad_id if entidad_tipo == "tenant" else None)
    registro = SuperadminAudit(
        superadmin_id=actor_id,
        accion=accion[:80],
        tenant_id=tid,
        objetivo=obj[:160] if obj else None,
        resultado=resultado[:20],
        ip=ip[:64] if ip else None,
        user_agent=ua[:300] if ua else None,
        detalle=detalle,
    )
    db.add(registro)
    return registro


def serializar_audit(row: SuperadminAudit, actor_email: Optional[str] = None) -> Dict[str, Any]:
    return {
        "id": row.id,
        "ts": row.ts.isoformat() if row.ts else None,
        "creado_en": row.ts.isoformat() if row.ts else None,
        "actor_id": row.superadmin_id,
        "actor_email": actor_email,
        "accion": row.accion,
        "tenant_id": row.tenant_id,
        "objetivo": row.objetivo,
        "resultado": row.resultado,
        "ip": row.ip,
        "user_agent": row.user_agent,
        "detalle": row.detalle,
    }
