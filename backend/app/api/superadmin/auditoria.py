from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy import desc
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.superadmin_security import get_superadmin
from app.models.superadmin import Superadmin, SuperadminAudit
from app.services.audit import serializar_audit

router = APIRouter()


@router.get("/auditoria")
def listar_auditoria(
    accion: Optional[str] = Query(None, max_length=80),
    tenant_id: Optional[int] = Query(None),
    resultado: Optional[str] = Query(None, max_length=20),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    _sa: Superadmin = Depends(get_superadmin),
):
    q = db.query(SuperadminAudit)
    if accion:
        q = q.filter(SuperadminAudit.accion.ilike(f"%{accion.strip()}%"))
    if tenant_id is not None:
        q = q.filter(SuperadminAudit.tenant_id == tenant_id)
    if resultado:
        q = q.filter(SuperadminAudit.resultado == resultado.strip())

    total = q.count()
    rows = q.order_by(desc(SuperadminAudit.id)).offset(offset).limit(limit).all()

    actor_ids = {r.superadmin_id for r in rows if r.superadmin_id}
    actores = {}
    if actor_ids:
        actores = {
            s.id: s.email
            for s in db.query(Superadmin).filter(Superadmin.id.in_(actor_ids)).all()
        }

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [serializar_audit(r, actores.get(r.superadmin_id)) for r in rows],
    }
