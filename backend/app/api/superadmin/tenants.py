import os
import shutil
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, Literal, Optional

from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, func
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.planes import PLANES, limite
from app.core.superadmin_security import (
    SuperadminContext,
    get_superadmin,
    get_superadmin_ctx,
    obtener_ip,
    obtener_ua,
    requiere_stepup,
)
from app.models.archivo import Archivo
from app.models.contador import TenantContador
from app.models.pedido import Pedido
from app.models.precios import PreciosConfig
from app.models.sesion import SesionVerificacion
from app.models.sucursal import Sucursal
from app.models.superadmin import Superadmin
from app.models.suscripcion import Suscripcion
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from app.services.audit import auditar
from app.services.campos_personalizados import (
    CamposPersonalizadosUpdateSchema,
    normalizar_campos_para_guardar,
)
from app.services.negocio_admin import (
    OperadorCreateSchema,
    OperadorUpdateSchema,
    PreciosUpdateSchema,
    SucursalCreateSchema,
    SucursalUpdateSchema,
    actualizar_operador_tenant,
    actualizar_sucursal_tenant,
    aplicar_cobros_tenant,
    aplicar_config_negocio,
    aplicar_precios_tenant,
    crear_operador_tenant,
    crear_sucursal_tenant,
    serializar_operador,
    serializar_sucursal,
)
from app.services.pagos import CobrosConfigUpdateSchema
from app.services.tenants_service import (
    crear_enlace_activacion_usuario,
    provisionar_tenant,
    validar_subdominio,
)

router = APIRouter()

CAMPOS_LIMITE = (
    "max_archivos_pedido",
    "max_mb_archivo",
    "max_mb_pedido",
    "max_sucursales",
    "max_operadores",
    "cuota_storage_mb",
)


def _limites_efectivos(t: Tenant) -> Dict[str, Any]:
    return {campo: limite(t, campo) for campo in CAMPOS_LIMITE}


def _limites_override(t: Tenant) -> Dict[str, Optional[int]]:
    return {campo: getattr(t, campo, None) for campo in CAMPOS_LIMITE}


def _serializar_tenant_resumen(t: Tenant, counts: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    c = counts or {}
    return {
        "id": t.id,
        "subdominio": t.subdominio,
        "nombre_negocio": t.nombre_negocio,
        "estado": t.estado,
        "activo": bool(t.activo),
        "plan": t.plan,
        "color_marca": t.color_marca,
        "logo_url": t.logo_url,
        "politica_pago": getattr(t, "politica_pago", "solo_local"),
        "cantidad_alias": len(getattr(t, "cuentas_cobro", None) or []),
        "creado_en": t.creado_en.isoformat() if t.creado_en else None,
        "suspendido_en": t.suspendido_en.isoformat() if t.suspendido_en else None,
        "borrado_programado_en": t.borrado_programado_en.isoformat() if t.borrado_programado_en else None,
        "sucursales_count": c.get("sucursales", 0),
        "operadores_count": c.get("operadores", 0),
        "pedidos_count": c.get("pedidos", 0),
        "pagos_pendientes": c.get("pagos_pendientes", 0),
    }


def _get_tenant_or_404(db: Session, tenant_id: int) -> Tenant:
    t = db.query(Tenant).filter(Tenant.id == tenant_id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Negocio (tenant) no encontrado.")
    return t


def _serializar_tenant_detalle(db: Session, t: Tenant) -> Dict[str, Any]:
    sucursales = db.query(Sucursal).filter(Sucursal.tenant_id == t.id).order_by(Sucursal.id).all()
    staff = (
        db.query(Usuario)
        .filter(Usuario.tenant_id == t.id, Usuario.rol.in_(["operador", "admin"]))
        .order_by(Usuario.id)
        .all()
    )
    precios = db.query(PreciosConfig).filter(PreciosConfig.tenant_id == t.id).first()
    total_pedidos = db.query(func.count(Pedido.id)).filter(Pedido.tenant_id == t.id).scalar() or 0
    total_clientes = (
        db.query(func.count(Usuario.id))
        .filter(Usuario.tenant_id == t.id, Usuario.rol == "cliente")
        .scalar()
        or 0
    )
    pagos_por_verificar = (
        db.query(func.count(Pedido.id))
        .filter(
            Pedido.tenant_id == t.id,
            Pedido.estado_pago == "comprobante_enviado",
            Pedido.estado.notin_(["cancelado", "expirado"]),
        )
        .scalar()
        or 0
    )
    facturacion_entregada = (
        db.query(func.coalesce(func.sum(Pedido.precio_estimado), 0))
        .filter(Pedido.tenant_id == t.id, Pedido.estado == "entregado")
        .scalar()
    )
    pedidos_recientes = (
        db.query(Pedido)
        .filter(Pedido.tenant_id == t.id)
        .order_by(desc(Pedido.id))
        .limit(15)
        .all()
    )
    return {
        "tenant": {
            **_serializar_tenant_resumen(
                t,
                {
                    "sucursales": len(sucursales),
                    "operadores": len(staff),
                    "pedidos": total_pedidos,
                    "pagos_pendientes": pagos_por_verificar,
                },
            ),
            "whatsapp_contacto": t.whatsapp_contacto,
            "horario_atencion": t.horario_atencion,
            "mensaje_bienvenida": t.mensaje_bienvenida,
            "notas_internas": t.notas_internas,
            "motivo_suspension": t.motivo_suspension,
            "subdominio_anterior": t.subdominio_anterior,
            "subdominio_anterior_hasta": (
                t.subdominio_anterior_hasta.isoformat() if t.subdominio_anterior_hasta else None
            ),
            "url_publica": settings.get_public_url(t.subdominio, "/"),
        },
        "limites_plan": PLANES.get(t.plan or "inicial", PLANES["inicial"]),
        "limites_override": _limites_override(t),
        "limites_efectivos": _limites_efectivos(t),
        "cobros": {
            "politica_pago": getattr(t, "politica_pago", "solo_local"),
            "porcentaje_sena": getattr(t, "porcentaje_sena", 100),
            "cuentas_cobro": getattr(t, "cuentas_cobro", None) or [],
        },
        "precios": {
            "precio_bn_pagina": float(precios.precio_bn_pagina) if precios else 25.0,
            "precio_color_pagina": float(precios.precio_color_pagina) if precios else 60.0,
            "recargo_a3": float(precios.recargo_a3 or 1.6) if precios else 1.6,
            "recargo_oficio": float(precios.recargo_oficio or 1.15) if precios else 1.15,
            "descuento_doble_faz": float(precios.descuento_doble_faz or 1.0) if precios else 1.0,
            "ofrece_a3": bool(precios.ofrece_a3) if precios else True,
            "ofrece_oficio": bool(precios.ofrece_oficio) if precios else True,
        },
        "campos_personalizados": t.campos_personalizados or [],
        "sucursales": [serializar_sucursal(s) for s in sucursales],
        "staff": [serializar_operador(u) for u in staff],
        "stats": {
            "total_pedidos": total_pedidos,
            "total_clientes": total_clientes,
            "pagos_por_verificar": pagos_por_verificar,
            "facturacion_entregada": float(Decimal(str(facturacion_entregada or 0))),
        },
        "pedidos_recientes": [
            {
                "id": p.id,
                "codigo": p.codigo,
                "estado": p.estado,
                "estado_pago": getattr(p, "estado_pago", "pendiente"),
                "precio_estimado": float(p.precio_estimado or 0),
                "monto_a_transferir": float(p.monto_a_transferir or p.precio_estimado or 0),
                "creado_en": p.creado_en.isoformat() if p.creado_en else None,
            }
            for p in pedidos_recientes
        ],
    }


@router.get("/tenants")
def listar_tenants(
    q: Optional[str] = Query(None, max_length=100),
    estado: Optional[str] = Query(None, max_length=30),
    plan: Optional[str] = Query(None, max_length=30),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    _sa: Superadmin = Depends(get_superadmin),
):
    query = db.query(Tenant)
    if q:
        patron = f"%{q.strip()}%"
        query = query.filter((Tenant.subdominio.ilike(patron)) | (Tenant.nombre_negocio.ilike(patron)))
    if estado:
        query = query.filter(Tenant.estado == estado.strip())
    if plan:
        query = query.filter(Tenant.plan == plan.strip())

    total = query.count()
    tenants = query.order_by(desc(Tenant.id)).offset(offset).limit(limit).all()

    t_ids = [t.id for t in tenants]
    suc_counts, staff_counts, ped_counts, pend_counts = {}, {}, {}, {}
    if t_ids:
        suc_counts = dict(
            db.query(Sucursal.tenant_id, func.count(Sucursal.id))
            .filter(Sucursal.tenant_id.in_(t_ids))
            .group_by(Sucursal.tenant_id)
            .all()
        )
        staff_counts = dict(
            db.query(Usuario.tenant_id, func.count(Usuario.id))
            .filter(Usuario.tenant_id.in_(t_ids), Usuario.rol.in_(["operador", "admin"]))
            .group_by(Usuario.tenant_id)
            .all()
        )
        ped_counts = dict(
            db.query(Pedido.tenant_id, func.count(Pedido.id))
            .filter(Pedido.tenant_id.in_(t_ids))
            .group_by(Pedido.tenant_id)
            .all()
        )
        pend_counts = dict(
            db.query(Pedido.tenant_id, func.count(Pedido.id))
            .filter(
                Pedido.tenant_id.in_(t_ids),
                Pedido.estado_pago == "comprobante_enviado",
                Pedido.estado.notin_(["cancelado", "expirado"]),
            )
            .group_by(Pedido.tenant_id)
            .all()
        )

    items = [
        _serializar_tenant_resumen(
            t,
            {
                "sucursales": suc_counts.get(t.id, 0),
                "operadores": staff_counts.get(t.id, 0),
                "pedidos": ped_counts.get(t.id, 0),
                "pagos_pendientes": pend_counts.get(t.id, 0),
            },
        )
        for t in tenants
    ]
    return {"total": total, "limit": limit, "offset": offset, "items": items}


class CrearTenantSchema(BaseModel):
    subdominio: str = Field(..., min_length=3, max_length=32)
    nombre_negocio: str = Field(..., min_length=1, max_length=100)
    plan: Literal["inicial", "pro"] = "inicial"
    admin_email: str = Field(..., max_length=150)
    admin_nombre: str = Field(..., min_length=1, max_length=80)


@router.post("/tenants", status_code=status.HTTP_201_CREATED)
def crear_tenant_superadmin(
    payload: CrearTenantSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    try:
        admin_email = validate_email(payload.admin_email, check_deliverability=False).normalized.lower()
    except EmailNotValidError as exc:
        raise HTTPException(status_code=400, detail=f"Email de administrador inválido: {exc}")

    try:
        tenant, enlace = provisionar_tenant(
            db,
            subdominio=payload.subdominio,
            nombre_negocio=payload.nombre_negocio,
            plan=payload.plan,
            admin_email=admin_email,
            admin_nombre=payload.admin_nombre,
            actor_id=sa.id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.creado",
        entidad_tipo="tenant",
        entidad_id=tenant.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": tenant.subdominio, "plan": tenant.plan, "admin_email": admin_email},
    )
    db.commit()
    return {
        "tenant": _serializar_tenant_resumen(tenant, {"sucursales": 1, "operadores": 1}),
        "enlace_activacion": enlace,
    }


@router.get("/tenants/{tenant_id}")
def detalle_tenant_superadmin(
    tenant_id: int,
    db: Session = Depends(get_db),
    _sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    return _serializar_tenant_detalle(db, t)


class ActualizarTenantSchema(BaseModel):
    nombre_negocio: Optional[str] = Field(None, min_length=1, max_length=100)
    plan: Optional[Literal["inicial", "pro"]] = None
    color_marca: Optional[str] = Field(None, min_length=4, max_length=30)
    logo_url: Optional[str] = Field(None, max_length=300)
    whatsapp_contacto: Optional[str] = Field(None, max_length=40)
    horario_atencion: Optional[str] = Field(None, max_length=160)
    mensaje_bienvenida: Optional[str] = Field(None, max_length=280)
    notas_internas: Optional[str] = Field(None, max_length=2000)
    limites_override: Optional[Dict[str, Optional[int]]] = None


@router.patch("/tenants/{tenant_id}")
def actualizar_tenant_superadmin(
    tenant_id: int,
    payload: ActualizarTenantSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    aplicar_config_negocio(
        t,
        nombre_negocio=payload.nombre_negocio,
        color_marca=payload.color_marca,
        logo_url=payload.logo_url,
        whatsapp_contacto=payload.whatsapp_contacto,
        horario_atencion=payload.horario_atencion,
        mensaje_bienvenida=payload.mensaje_bienvenida,
    )
    if payload.plan is not None:
        t.plan = payload.plan
    if payload.notas_internas is not None:
        t.notas_internas = payload.notas_internas.strip() or None
    if payload.limites_override is not None:
        for campo, val in payload.limites_override.items():
            if campo not in CAMPOS_LIMITE:
                raise HTTPException(status_code=400, detail=f"Campo de límite desconocido: {campo}")
            if val is not None and val < 1:
                raise HTTPException(status_code=400, detail=f"El límite «{campo}» debe ser mayor o igual a 1.")
            setattr(t, campo, val)

    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.actualizado",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": t.subdominio, "plan": t.plan},
    )
    db.commit()
    return _serializar_tenant_detalle(db, t)


@router.put("/tenants/{tenant_id}/cobros")
def actualizar_cobros_superadmin(
    tenant_id: int,
    payload: CobrosConfigUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    res = aplicar_cobros_tenant(db, t, payload)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.cobros_actualizados",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"politica_pago": t.politica_pago, "cantidad_cuentas": len(t.cuentas_cobro or [])},
    )
    db.commit()
    return res


@router.put("/tenants/{tenant_id}/precios")
def actualizar_precios_superadmin(
    tenant_id: int,
    payload: PreciosUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    aplicar_precios_tenant(db, t, payload)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.precios_actualizados",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
    )
    db.commit()
    return {"message": "Tarifas actualizadas."}


@router.put("/tenants/{tenant_id}/campos-personalizados")
def actualizar_campos_superadmin(
    tenant_id: int,
    payload: CamposPersonalizadosUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    t.campos_personalizados = normalizar_campos_para_guardar(payload.campos)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.campos_actualizados",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"cantidad": len(t.campos_personalizados)},
    )
    db.commit()
    return {"campos_personalizados": t.campos_personalizados}


@router.post("/tenants/{tenant_id}/sucursales", status_code=201)
def crear_sucursal_superadmin(
    tenant_id: int,
    payload: SucursalCreateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    suc = crear_sucursal_tenant(db, t, payload, enforce_limit=False)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.sucursal_creada",
        entidad_tipo="sucursal",
        entidad_id=suc.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"tenant_id": t.id, "nombre": suc.nombre},
    )
    db.commit()
    db.refresh(suc)
    return serializar_sucursal(suc)


@router.patch("/tenants/{tenant_id}/sucursales/{sucursal_id}")
def actualizar_sucursal_superadmin(
    tenant_id: int,
    sucursal_id: int,
    payload: SucursalUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    suc = actualizar_sucursal_tenant(db, t, sucursal_id, payload, enforce_limit=False)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.sucursal_actualizada",
        entidad_tipo="sucursal",
        entidad_id=suc.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"tenant_id": t.id, "activa": suc.activa},
    )
    db.commit()
    db.refresh(suc)
    return serializar_sucursal(suc)


@router.post("/tenants/{tenant_id}/operadores", status_code=201)
def crear_operador_superadmin(
    tenant_id: int,
    payload: OperadorCreateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    nuevo, enlace = crear_operador_tenant(db, t, payload, enforce_limit=False)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.staff_creado",
        entidad_tipo="usuario",
        entidad_id=nuevo.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"tenant_id": t.id, "email": nuevo.email, "rol": nuevo.rol},
    )
    db.commit()
    db.refresh(nuevo)
    return {"operador": serializar_operador(nuevo), "enlace_activacion": enlace}


@router.patch("/tenants/{tenant_id}/operadores/{usuario_id}")
def actualizar_operador_superadmin(
    tenant_id: int,
    usuario_id: int,
    payload: OperadorUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    u = actualizar_operador_tenant(db, t, usuario_id, payload, enforce_limit=False)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.staff_actualizado",
        entidad_tipo="usuario",
        entidad_id=u.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"tenant_id": t.id, "rol": u.rol, "activo": u.activo},
    )
    db.commit()
    db.refresh(u)
    return serializar_operador(u)


@router.post("/tenants/{tenant_id}/operadores/{usuario_id}/enlace-reset")
def reset_operador_superadmin(
    tenant_id: int,
    usuario_id: int,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    usuario = (
        db.query(Usuario)
        .filter(Usuario.id == usuario_id, Usuario.tenant_id == t.id, Usuario.rol.in_(["operador", "admin"]))
        .first()
    )
    if not usuario:
        raise HTTPException(status_code=404, detail="Integrante no encontrado.")

    enlace = crear_enlace_activacion_usuario(db, t, usuario, dias_validez=7)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.staff_reset_link",
        entidad_tipo="usuario",
        entidad_id=usuario.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"tenant_id": t.id, "email": usuario.email},
    )
    db.commit()
    return {"enlace_activacion": enlace, "email": usuario.email}


@router.post("/tenants/{tenant_id}/admin-reset-link")
def reset_admin_principal_superadmin(
    tenant_id: int,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    admin = (
        db.query(Usuario)
        .filter(Usuario.tenant_id == t.id, Usuario.rol == "admin")
        .order_by(desc(Usuario.activo), Usuario.id)
        .first()
    )
    if not admin:
        admin = (
            db.query(Usuario)
            .filter(Usuario.tenant_id == t.id, Usuario.rol == "operador")
            .order_by(Usuario.id)
            .first()
        )
    if not admin:
        raise HTTPException(status_code=404, detail="Este negocio no tiene cuenta de administrador u operador.")

    enlace = crear_enlace_activacion_usuario(db, t, admin, dias_validez=7)
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.admin_reset_link",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"usuario_id": admin.id, "email": admin.email},
    )
    db.commit()
    return {"enlace_activacion": enlace, "email": admin.email}


class SuspenderSchema(BaseModel):
    motivo: Optional[str] = Field(None, max_length=500)


@router.post("/tenants/{tenant_id}/suspender")
def suspender_tenant(
    tenant_id: int,
    payload: SuspenderSchema,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    if t.estado in ("pendiente_borrado", "eliminado"):
        raise HTTPException(status_code=400, detail="El negocio está en proceso de borrado.")

    t.estado = "suspendido"
    t.activo = False
    t.suspendido_en = datetime.now(timezone.utc)
    t.motivo_suspension = payload.motivo.strip() if payload.motivo else None
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.suspendido",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": t.subdominio, "motivo": t.motivo_suspension},
    )
    db.commit()
    return {"message": "Negocio suspendido.", "estado": t.estado}


@router.post("/tenants/{tenant_id}/reactivar")
def reactivar_tenant(
    tenant_id: int,
    request: Request,
    db: Session = Depends(get_db),
    sa: Superadmin = Depends(get_superadmin),
):
    t = _get_tenant_or_404(db, tenant_id)
    if t.estado in ("pendiente_borrado", "eliminado"):
        raise HTTPException(status_code=400, detail="Cancelá primero el borrado programado.")

    t.estado = "activo"
    t.activo = True
    t.suspendido_en = None
    t.motivo_suspension = None
    auditar(
        db,
        actor_id=sa.id,
        accion="tenant.reactivado",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": t.subdominio},
    )
    db.commit()
    return {"message": "Negocio reactivado.", "estado": t.estado}


class RenombrarSubdominioSchema(BaseModel):
    nuevo_subdominio: str = Field(..., min_length=3, max_length=32)


@router.post("/tenants/{tenant_id}/subdominio")
def renombrar_subdominio_tenant(
    tenant_id: int,
    payload: RenombrarSubdominioSchema,
    request: Request,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(requiere_stepup),
):
    t = _get_tenant_or_404(db, tenant_id)
    try:
        nuevo = validar_subdominio(db, payload.nuevo_subdominio)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    anterior = t.subdominio
    t.subdominio_anterior = anterior
    t.subdominio_anterior_hasta = datetime.now(timezone.utc) + timedelta(days=30)
    t.subdominio = nuevo
    auditar(
        db,
        actor_id=ctx.admin.id,
        accion="tenant.subdominio_cambiado",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"anterior": anterior, "nuevo": nuevo},
    )
    db.commit()
    return {
        "subdominio": t.subdominio,
        "subdominio_anterior": t.subdominio_anterior,
        "subdominio_anterior_hasta": t.subdominio_anterior_hasta.isoformat(),
    }


class EliminarTenantSchema(BaseModel):
    confirmacion_subdominio: str = Field(..., min_length=1, max_length=60)
    motivo: str = Field(..., min_length=3, max_length=500)


@router.delete("/tenants/{tenant_id}")
def solicitar_borrado_tenant(
    tenant_id: int,
    payload: EliminarTenantSchema,
    request: Request,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(requiere_stepup),
):
    t = _get_tenant_or_404(db, tenant_id)
    if payload.confirmacion_subdominio.strip().lower() != t.subdominio.lower():
        raise HTTPException(
            status_code=400,
            detail="El subdominio de confirmación no coincide exactamente.",
        )

    ahora = datetime.now(timezone.utc)
    t.estado = "pendiente_borrado"
    t.activo = False
    t.motivo_suspension = payload.motivo.strip()
    t.borrado_programado_en = ahora + timedelta(days=settings.TENANT_DELETE_GRACE_DAYS)
    auditar(
        db,
        actor_id=ctx.admin.id,
        accion="tenant.borrado_solicitado",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={
            "subdominio": t.subdominio,
            "motivo": t.motivo_suspension,
            "borrado_programado_en": t.borrado_programado_en.isoformat(),
        },
    )
    db.commit()
    return {
        "estado": t.estado,
        "borrado_programado_en": t.borrado_programado_en.isoformat(),
    }


@router.post("/tenants/{tenant_id}/cancelar-borrado")
def cancelar_borrado_tenant(
    tenant_id: int,
    request: Request,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(requiere_stepup),
):
    t = _get_tenant_or_404(db, tenant_id)
    if t.estado != "pendiente_borrado":
        raise HTTPException(status_code=400, detail="Este negocio no tiene un borrado programado pendiente.")

    t.estado = "activo"
    t.activo = True
    t.borrado_programado_en = None
    t.motivo_suspension = None
    auditar(
        db,
        actor_id=ctx.admin.id,
        accion="tenant.borrado_cancelado",
        entidad_tipo="tenant",
        entidad_id=t.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": t.subdominio},
    )
    db.commit()
    return {"estado": t.estado}


class PurgarTenantSchema(BaseModel):
    confirmacion_subdominio: str = Field(..., min_length=1, max_length=60)


@router.post("/tenants/{tenant_id}/purgar")
def purgar_tenant_definitivo(
    tenant_id: int,
    payload: PurgarTenantSchema,
    request: Request,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(requiere_stepup),
):
    """Elimina físicamente los archivos y registros de un negocio en estado `pendiente_borrado` sin tocar otros tenants."""
    t = _get_tenant_or_404(db, tenant_id)
    if t.estado != "pendiente_borrado":
        raise HTTPException(
            status_code=400,
            detail="Solo se pueden purgar negocios que ya estén en estado pendiente_borrado.",
        )
    if payload.confirmacion_subdominio.strip().lower() != t.subdominio.lower():
        raise HTTPException(status_code=400, detail="El subdominio de confirmación no coincide.")

    sub_purgado = t.subdominio
    tid = t.id

    db.query(Archivo).filter(Archivo.tenant_id == tid).delete(synchronize_session=False)
    db.query(Pedido).filter(Pedido.tenant_id == tid).delete(synchronize_session=False)
    db.query(SesionVerificacion).filter(SesionVerificacion.tenant_id == tid).delete(synchronize_session=False)
    db.query(Usuario).filter(Usuario.tenant_id == tid).delete(synchronize_session=False)
    db.query(Sucursal).filter(Sucursal.tenant_id == tid).delete(synchronize_session=False)
    db.query(PreciosConfig).filter(PreciosConfig.tenant_id == tid).delete(synchronize_session=False)
    db.query(TenantContador).filter(TenantContador.tenant_id == tid).delete(synchronize_session=False)
    db.query(Suscripcion).filter(Suscripcion.tenant_id == tid).delete(synchronize_session=False)
    db.delete(t)

    auditar(
        db,
        actor_id=ctx.admin.id,
        accion="tenant.purgado",
        entidad_tipo="tenant",
        entidad_id=tid,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
        detalle={"subdominio": sub_purgado},
    )
    db.commit()

    storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    tenant_dir = os.path.join(storage_dir, f"t_{tid}")
    if os.path.exists(tenant_dir):
        shutil.rmtree(tenant_dir, ignore_errors=True)

    return {"message": f"Negocio «{sub_purgado}» eliminado definitivamente."}
