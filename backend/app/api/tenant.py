from decimal import Decimal
from typing import Optional
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.core.config import settings
from app.core.database import get_db
from app.core.planes import limite
from app.api.dependencies import get_current_tenant, require_operador_o_admin
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.precios import PreciosConfig
from app.models.usuario import Usuario
from app.services.campos_personalizados import (
    CamposPersonalizadosUpdateSchema,
    normalizar_campos_para_guardar,
)

router = APIRouter()

@router.get("/info")
def get_tenant_info(
    tenant: Tenant = Depends(get_current_tenant),
    db: Session = Depends(get_db)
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
            "ofrece_oficio": True
        }
    else:
        precios_dict = {
            "precio_bn_pagina": float(precios.precio_bn_pagina),
            "precio_color_pagina": float(precios.precio_color_pagina),
            "recargo_a3": float(precios.recargo_a3) if precios.recargo_a3 is not None else 1.0,
            "recargo_oficio": float(precios.recargo_oficio) if precios.recargo_oficio is not None else 1.0,
            "descuento_doble_faz": float(precios.descuento_doble_faz) if precios.descuento_doble_faz is not None else 1.0,
            "ofrece_a3": bool(precios.ofrece_a3) if precios.ofrece_a3 is not None else True,
            "ofrece_oficio": bool(precios.ofrece_oficio) if precios.ofrece_oficio is not None else True
        }
    
    return {
        "id": tenant.id,
        "subdominio": tenant.subdominio,
        "nombre_negocio": tenant.nombre_negocio,
        "color_marca": tenant.color_marca,
        "sucursales": [{"id": s.id, "nombre": s.nombre, "direccion": s.direccion} for s in sucursales],
        "precios": precios_dict,
        "campos_personalizados": tenant.campos_personalizados or [],
        "limites": {
            "max_archivos": limite(tenant, "max_archivos_pedido"),
            "max_mb_archivo": limite(tenant, "max_mb_archivo"),
            "max_mb_pedido": limite(tenant, "max_mb_pedido"),
            "tipos": [".pdf", ".png", ".jpg", ".jpeg"]
        }
    }

class PreciosUpdateSchema(BaseModel):
    precio_bn_pagina: Optional[Decimal] = Field(None, ge=Decimal("0.01"))
    precio_color_pagina: Optional[Decimal] = Field(None, ge=Decimal("0.01"))
    recargo_a3: Optional[Decimal] = Field(None, ge=Decimal("0.50"), le=Decimal("10.00"))
    recargo_oficio: Optional[Decimal] = Field(None, ge=Decimal("0.50"), le=Decimal("10.00"))
    descuento_doble_faz: Optional[Decimal] = Field(None, ge=Decimal("0.10"), le=Decimal("2.00"))
    ofrece_a3: Optional[bool] = None
    ofrece_oficio: Optional[bool] = None

@router.put("/precios")
def actualizar_precios(
    payload: PreciosUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    precios = db.query(PreciosConfig).filter(PreciosConfig.tenant_id == tenant.id).first()
    if not precios:
        precios = PreciosConfig(
            tenant_id=tenant.id,
            precio_bn_pagina=Decimal("25.00"),
            precio_color_pagina=Decimal("60.00"),
            recargo_a3=Decimal("1.60"),
            recargo_oficio=Decimal("1.15"),
            descuento_doble_faz=Decimal("1.00"),
            ofrece_a3=True,
            ofrece_oficio=True
        )
        db.add(precios)

    if payload.precio_bn_pagina is not None:
        precios.precio_bn_pagina = payload.precio_bn_pagina
    if payload.precio_color_pagina is not None:
        precios.precio_color_pagina = payload.precio_color_pagina
    if payload.recargo_a3 is not None:
        precios.recargo_a3 = payload.recargo_a3
    if payload.recargo_oficio is not None:
        precios.recargo_oficio = payload.recargo_oficio
    if payload.descuento_doble_faz is not None:
        precios.descuento_doble_faz = payload.descuento_doble_faz
    if payload.ofrece_a3 is not None:
        precios.ofrece_a3 = payload.ofrece_a3
    if payload.ofrece_oficio is not None:
        precios.ofrece_oficio = payload.ofrece_oficio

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

@router.put("/configuracion")
def actualizar_configuracion(
    payload: TenantConfigUpdateSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    if payload.nombre_negocio is not None:
        tenant.nombre_negocio = payload.nombre_negocio.strip()
    if payload.color_marca is not None:
        color = payload.color_marca.strip()
        # Validación básica de color hex (#RRGGBB o #RGB)
        if color.startswith("#") and len(color) in (4, 7):
            tenant.color_marca = color
        else:
            raise HTTPException(status_code=400, detail="Formato de color inválido. Use formato hexadecimal (ej: #2563eb).")

    db.commit()
    return {
        "message": "Configuración del negocio actualizada con éxito",
        "nombre_negocio": tenant.nombre_negocio,
        "color_marca": tenant.color_marca
    }

@router.get("/poster")
def get_poster_info(
    tenant: Tenant = Depends(get_current_tenant)
):
    """
    F-03: Información y URL para generar el póster / cartel QR de mostrador.
    """
    public_url = settings.get_public_url(tenant.subdominio, "/")
    return {
        "nombre_negocio": tenant.nombre_negocio,
        "subdominio": tenant.subdominio,
        "url_pedido": public_url,
        "color_marca": tenant.color_marca or "#2563eb"
    }
