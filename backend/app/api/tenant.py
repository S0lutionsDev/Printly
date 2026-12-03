import io
from typing import Optional

import qrcode
import qrcode.image.svg
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_tenant, require_admin, require_operador_o_admin
from app.core.config import settings
from app.core.database import get_db
from app.core.planes import limite
from app.models.precios import PreciosConfig
from app.models.sucursal import Sucursal
from app.models.tenant import Tenant
from app.models.usuario import Usuario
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
from app.services.tenants_service import crear_enlace_activacion_usuario

router = APIRouter()


@router.get("/info")
def get_tenant_info(
    tenant: Tenant = Depends(get_current_tenant),
    db: Session = Depends(get_db),
):
    sucursales = db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id, Sucursal.activa == True).all()
    precios = db.query(PreciosConfig).filter(PreciosConfig.tenant_id == tenant.id).first()

    if not precios:
        precios_dict = {
            "precio_bn_pagina": 25.00,
            "precio_color_pagina": 60.00,
            "recargo_a3": 1.60,
            "recargo_oficio": 1.15,
            "descuento_doble_faz": 1.00,
            "ofrece_a3": True,
            "ofrece_oficio": True,
        }
    else:
        precios_dict = {
            "precio_bn_pagina": float(precios.precio_bn_pagina),
            "precio_color_pagina": float(precios.precio_color_pagina),
            "recargo_a3": float(precios.recargo_a3) if precios.recargo_a3 is not None else 1.0,
            "recargo_oficio": float(precios.recargo_oficio) if precios.recargo_oficio is not None else 1.0,
            "descuento_doble_faz": float(precios.descuento_doble_faz) if precios.descuento_doble_faz is not None else 1.0,
            "ofrece_a3": bool(precios.ofrece_a3) if precios.ofrece_a3 is not None else True,
            "ofrece_oficio": bool(precios.ofrece_oficio) if precios.ofrece_oficio is not None else True,
        }

    cuentas_activas = [
        c
        for c in (getattr(tenant, "cuentas_cobro", None) or [])
        if isinstance(c, dict) and c.get("activo", True)
    ]

    return {
        "id": tenant.id,
        "subdominio": tenant.subdominio,
        "nombre_negocio": tenant.nombre_negocio,
        "color_marca": tenant.color_marca,
        "logo_url": tenant.logo_url,
        "whatsapp_contacto": getattr(tenant, "whatsapp_contacto", None),
        "horario_atencion": getattr(tenant, "horario_atencion", None),
        "mensaje_bienvenida": getattr(tenant, "mensaje_bienvenida", None),
        "politica_pago": getattr(tenant, "politica_pago", "solo_local"),
        "porcentaje_sena": getattr(tenant, "porcentaje_sena", 100),
        "cuentas_cobro": cuentas_activas,
        "sucursales": [
            {
                "id": s.id,
                "nombre": s.nombre,
                "direccion": s.direccion,
                "horario": getattr(s, "horario", None),
                "whatsapp": getattr(s, "whatsapp", None),
            }
            for s in sucursales
        ],
        "precios": precios_dict,
        "campos_personalizados": tenant.campos_personalizados or [],
        "limites": {
            "max_archivos": limite(tenant, "max_archivos_pedido"),
            "max_mb_archivo": limite(tenant, "max_mb_archivo"),
            "max_mb_pedido": limite(tenant, "max_mb_pedido"),
            "tipos": [".pdf", ".png", ".jpg", ".jpeg"],
        },
    }


@router.put("/precios")
def actualizar_precios(
    payload: PreciosUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    aplicar_precios_tenant(db, tenant, payload)
    db.commit()
    return {"message": "Precios actualizados con éxito"}


@router.put("/campos-personalizados")
def actualizar_campos_personalizados(
    payload: CamposPersonalizadosUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    """
    Permite a cada comercio definir campos personalizados para los documentos
    (por ej. Papel Fotográfico, Anillado, Terminación) junto con sus reglas de precio.
    """
    campos_limpios = normalizar_campos_para_guardar(payload.campos)
    tenant.campos_personalizados = campos_limpios
    db.commit()
    db.refresh(tenant)
    return {
        "message": "Campos personalizados actualizados con éxito",
        "campos_personalizados": tenant.campos_personalizados or [],
    }


class TenantConfigUpdateSchema(BaseModel):
    nombre_negocio: Optional[str] = Field(None, min_length=1, max_length=100)
    color_marca: Optional[str] = Field(None, min_length=4, max_length=30)
    logo_url: Optional[str] = Field(None, max_length=300)
    whatsapp_contacto: Optional[str] = Field(None, max_length=40)
    horario_atencion: Optional[str] = Field(None, max_length=160)
    mensaje_bienvenida: Optional[str] = Field(None, max_length=280)


@router.put("/configuracion")
def actualizar_configuracion(
    payload: TenantConfigUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    aplicar_config_negocio(
        tenant,
        nombre_negocio=payload.nombre_negocio,
        color_marca=payload.color_marca,
        logo_url=payload.logo_url,
        whatsapp_contacto=payload.whatsapp_contacto,
        horario_atencion=payload.horario_atencion,
        mensaje_bienvenida=payload.mensaje_bienvenida,
    )
    db.commit()
    db.refresh(tenant)
    return {
        "message": "Configuración del negocio actualizada con éxito",
        "nombre_negocio": tenant.nombre_negocio,
        "color_marca": tenant.color_marca,
        "logo_url": tenant.logo_url,
        "whatsapp_contacto": tenant.whatsapp_contacto,
        "horario_atencion": tenant.horario_atencion,
        "mensaje_bienvenida": tenant.mensaje_bienvenida,
    }


@router.get("/cobros")
def obtener_cobros_admin(
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    return {
        "politica_pago": getattr(tenant, "politica_pago", "solo_local"),
        "porcentaje_sena": getattr(tenant, "porcentaje_sena", 100),
        "cuentas_cobro": getattr(tenant, "cuentas_cobro", None) or [],
    }


@router.put("/cobros")
def actualizar_cobros_admin(
    payload: CobrosConfigUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    res = aplicar_cobros_tenant(db, tenant, payload)
    db.commit()
    return {"message": "Configuración de cobros y alias guardada", **res}


@router.get("/sucursales")
def listar_sucursales_admin(
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    sucs = db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id).order_by(Sucursal.id).all()
    return {
        "plan": tenant.plan,
        "max_sucursales": limite(tenant, "max_sucursales"),
        "sucursales": [serializar_sucursal(s) for s in sucs],
    }


@router.post("/sucursales", status_code=201)
def crear_sucursal_admin(
    payload: SucursalCreateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    suc = crear_sucursal_tenant(db, tenant, payload, enforce_limit=True)
    db.commit()
    db.refresh(suc)
    return serializar_sucursal(suc)


@router.patch("/sucursales/{sucursal_id}")
def actualizar_sucursal_admin(
    sucursal_id: int,
    payload: SucursalUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    suc = actualizar_sucursal_tenant(db, tenant, sucursal_id, payload, enforce_limit=True)
    db.commit()
    db.refresh(suc)
    return serializar_sucursal(suc)


@router.get("/operadores")
def listar_operadores_admin(
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    admin: Usuario = Depends(require_admin),
):
    staff = (
        db.query(Usuario)
        .filter(Usuario.tenant_id == tenant.id, Usuario.rol.in_(["operador", "admin"]))
        .order_by(Usuario.id)
        .all()
    )
    return {
        "plan": tenant.plan,
        "max_operadores": limite(tenant, "max_operadores"),
        "operadores": [serializar_operador(u) for u in staff],
    }


@router.post("/operadores", status_code=201)
def crear_operador_admin(
    payload: OperadorCreateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    admin: Usuario = Depends(require_admin),
):
    nuevo, enlace = crear_operador_tenant(db, tenant, payload, enforce_limit=True)
    db.commit()
    db.refresh(nuevo)
    return {"operador": serializar_operador(nuevo), "enlace_activacion": enlace}


@router.patch("/operadores/{usuario_id}")
def actualizar_operador_admin(
    usuario_id: int,
    payload: OperadorUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    admin: Usuario = Depends(require_admin),
):
    usuario = actualizar_operador_tenant(db, tenant, usuario_id, payload, enforce_limit=True)
    db.commit()
    db.refresh(usuario)
    return serializar_operador(usuario)


@router.post("/operadores/{usuario_id}/enlace-reset")
def generar_enlace_reset_operador(
    usuario_id: int,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    admin: Usuario = Depends(require_admin),
):
    usuario = (
        db.query(Usuario)
        .filter(Usuario.id == usuario_id, Usuario.tenant_id == tenant.id, Usuario.rol.in_(["operador", "admin"]))
        .first()
    )
    if not usuario:
        raise HTTPException(status_code=404, detail="Integrante no encontrado.")

    enlace = crear_enlace_activacion_usuario(db, tenant, usuario, dias_validez=7)
    db.commit()
    return {"enlace_activacion": enlace, "email": usuario.email}


@router.get("/poster")
def get_poster_info(tenant: Tenant = Depends(get_current_tenant)):
    """F-03: Información y URL para generar el póster / cartel QR de mostrador."""
    public_url = settings.get_public_url(tenant.subdominio, "/")
    return {
        "nombre_negocio": tenant.nombre_negocio,
        "subdominio": tenant.subdominio,
        "url_pedido": public_url,
        "color_marca": tenant.color_marca or "#2563eb",
        "logo_url": tenant.logo_url,
    }


@router.get("/poster-qr.svg")
def get_poster_qr_svg(tenant: Tenant = Depends(get_current_tenant)):
    """Genera localmente el código QR en formato SVG sin depender de APIs externas."""
    public_url = settings.get_public_url(tenant.subdominio, "/")
    qr = qrcode.QRCode(border=2, box_size=10)
    qr.add_data(public_url)
    qr.make(fit=True)
    img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="image/svg+xml",
        headers={"Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff"},
    )
