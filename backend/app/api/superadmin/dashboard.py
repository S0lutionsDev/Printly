from collections import defaultdict
from decimal import Decimal
from fastapi import APIRouter, Depends
from sqlalchemy import desc, func
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.superadmin_security import get_superadmin
from app.models.pedido import Pedido
from app.models.sucursal import Sucursal
from app.models.superadmin import Superadmin, SuperadminAudit
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from app.services.audit import serializar_audit

router = APIRouter()


@router.get("/dashboard")
def obtener_dashboard_plataforma(
    db: Session = Depends(get_db),
    _sa: Superadmin = Depends(get_superadmin),
):
    """Métricas agregadas de toda la plataforma multitenant."""
    tenants = db.query(Tenant).all()
    por_estado = defaultdict(int)
    por_plan = defaultdict(int)
    for t in tenants:
        por_estado[t.estado or "activo"] += 1
        por_plan[t.plan or "inicial"] += 1

    total_pedidos = db.query(func.count(Pedido.id)).scalar() or 0
    pagos_por_verificar = (
        db.query(func.count(Pedido.id))
        .filter(
            Pedido.estado_pago == "comprobante_enviado",
            Pedido.estado.notin_(["cancelado", "expirado"]),
        )
        .scalar()
        or 0
    )
    volumen_entregado = (
        db.query(func.coalesce(func.sum(Pedido.precio_estimado), 0))
        .filter(Pedido.estado == "entregado")
        .scalar()
    )
    total_sucursales_activas = (
        db.query(func.count(Sucursal.id)).filter(Sucursal.activa == True).scalar() or 0
    )
    total_staff_activo = (
        db.query(func.count(Usuario.id))
        .filter(Usuario.rol.in_(["operador", "admin"]), Usuario.activo == True)
        .scalar()
        or 0
    )

    audits = db.query(SuperadminAudit).order_by(desc(SuperadminAudit.id)).limit(10).all()
    actor_ids = {a.superadmin_id for a in audits if a.superadmin_id}
    actores = {}
    if actor_ids:
        actores = {
            s.id: s.email
            for s in db.query(Superadmin).filter(Superadmin.id.in_(actor_ids)).all()
        }

    return {
        "kpis": {
            "total_tenants": len(tenants),
            "tenants_activos": por_estado["activo"],
            "tenants_suspendidos": por_estado["suspendido"],
            "tenants_pendiente_borrado": por_estado["pendiente_borrado"],
            "total_pedidos": total_pedidos,
            "pagos_por_verificar": pagos_por_verificar,
            "volumen_entregado": float(Decimal(str(volumen_entregado or 0))),
            "sucursales_activas": total_sucursales_activas,
            "staff_activo": total_staff_activo,
        },
        "por_estado": dict(por_estado),
        "por_plan": dict(por_plan),
        "ultimos_eventos": [serializar_audit(a, actores.get(a.superadmin_id)) for a in audits],
    }
