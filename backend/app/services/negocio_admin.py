from decimal import Decimal
from typing import Dict, Literal, Optional, Tuple

from email_validator import EmailNotValidError, validate_email
from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.planes import limite
from app.core.security import get_password_hash
from app.models.precios import PreciosConfig
from app.models.sucursal import Sucursal
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from app.services.pagos import CobrosConfigUpdateSchema, normalizar_cuentas_cobro
from app.services.tenants_service import crear_enlace_activacion_usuario

COMMON_STAFF_PASSWORDS = {"12345678", "password", "contraseña", "qwerty123", "admin1234", "printly123"}


def limpiar_opcional(val: Optional[str]) -> Optional[str]:
    if val is None:
        return None
    limpio = val.strip()
    return limpio or None


class PreciosUpdateSchema(BaseModel):
    precio_bn_pagina: Optional[Decimal] = Field(None, ge=Decimal("0.01"))
    precio_color_pagina: Optional[Decimal] = Field(None, ge=Decimal("0.01"))
    recargo_a3: Optional[Decimal] = Field(None, ge=Decimal("0.50"), le=Decimal("10.00"))
    recargo_oficio: Optional[Decimal] = Field(None, ge=Decimal("0.50"), le=Decimal("10.00"))
    descuento_doble_faz: Optional[Decimal] = Field(None, ge=Decimal("0.10"), le=Decimal("2.00"))
    ofrece_a3: Optional[bool] = None
    ofrece_oficio: Optional[bool] = None


class SucursalCreateSchema(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=100)
    direccion: Optional[str] = Field(None, max_length=200)
    horario: Optional[str] = Field(None, max_length=160)
    whatsapp: Optional[str] = Field(None, max_length=40)


class SucursalUpdateSchema(BaseModel):
    nombre: Optional[str] = Field(None, min_length=1, max_length=100)
    direccion: Optional[str] = Field(None, max_length=200)
    horario: Optional[str] = Field(None, max_length=160)
    whatsapp: Optional[str] = Field(None, max_length=40)
    activa: Optional[bool] = None


class OperadorCreateSchema(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=60)
    apellido: str = Field("", max_length=60)
    email: str = Field(..., max_length=150)
    telefono: Optional[str] = Field(None, max_length=30)
    rol: Literal["operador", "admin"] = "operador"
    password: Optional[str] = Field(None, min_length=8, max_length=72)


class OperadorUpdateSchema(BaseModel):
    nombre: Optional[str] = Field(None, min_length=1, max_length=60)
    apellido: Optional[str] = Field(None, max_length=60)
    telefono: Optional[str] = Field(None, max_length=30)
    rol: Optional[Literal["operador", "admin"]] = None
    activo: Optional[bool] = None


def serializar_sucursal(s: Sucursal) -> Dict[str, object]:
    return {
        "id": s.id,
        "nombre": s.nombre,
        "direccion": s.direccion,
        "horario": getattr(s, "horario", None),
        "whatsapp": getattr(s, "whatsapp", None),
        "activa": bool(s.activa),
    }


def serializar_operador(u: Usuario) -> Dict[str, object]:
    return {
        "id": u.id,
        "nombre": u.nombre,
        "apellido": u.apellido,
        "email": u.email,
        "telefono": u.telefono,
        "rol": u.rol,
        "activo": bool(u.activo),
        "email_verificado": bool(u.email_verificado),
        "pendiente_activacion": u.password_hash is None,
        "creado_en": u.creado_en.isoformat() if u.creado_en else None,
    }


def aplicar_config_negocio(
    tenant: Tenant,
    *,
    nombre_negocio: Optional[str] = None,
    color_marca: Optional[str] = None,
    logo_url: Optional[str] = None,
    whatsapp_contacto: Optional[str] = None,
    horario_atencion: Optional[str] = None,
    mensaje_bienvenida: Optional[str] = None,
) -> None:
    if nombre_negocio is not None:
        limpio = nombre_negocio.strip()
        if not limpio:
            raise HTTPException(status_code=400, detail="El nombre del negocio no puede estar vacío.")
        tenant.nombre_negocio = limpio
    if color_marca is not None:
        color = color_marca.strip()
        if color.startswith("#") and len(color) in (4, 7):
            tenant.color_marca = color
        else:
            raise HTTPException(
                status_code=400,
                detail="Formato de color inválido. Use formato hexadecimal (ej: #2563eb).",
            )
    if logo_url is not None:
        logo = limpiar_opcional(logo_url)
        if logo and not (logo.startswith("https://") or logo.startswith("http://") or logo.startswith("/")):
            raise HTTPException(status_code=400, detail="URL de logo inválida. Usá https:// o una ruta relativa.")
        tenant.logo_url = logo
    if whatsapp_contacto is not None:
        tenant.whatsapp_contacto = limpiar_opcional(whatsapp_contacto)
    if horario_atencion is not None:
        tenant.horario_atencion = limpiar_opcional(horario_atencion)
    if mensaje_bienvenida is not None:
        tenant.mensaje_bienvenida = limpiar_opcional(mensaje_bienvenida)


def aplicar_precios_tenant(db: Session, tenant: Tenant, payload: PreciosUpdateSchema) -> PreciosConfig:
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
            ofrece_oficio=True,
        )
        db.add(precios)

    for campo in (
        "precio_bn_pagina",
        "precio_color_pagina",
        "recargo_a3",
        "recargo_oficio",
        "descuento_doble_faz",
        "ofrece_a3",
        "ofrece_oficio",
    ):
        val = getattr(payload, campo)
        if val is not None:
            setattr(precios, campo, val)
    db.flush()
    return precios


def aplicar_cobros_tenant(db: Session, tenant: Tenant, payload: CobrosConfigUpdateSchema) -> Dict[str, object]:
    sucursales_validas = {s.id for s in db.query(Sucursal.id).filter(Sucursal.tenant_id == tenant.id).all()}
    cuentas_limpias = normalizar_cuentas_cobro(payload.cuentas_cobro, sucursales_validas)
    if payload.politica_pago == "transferencia_obligatoria" and not any(c["activo"] for c in cuentas_limpias):
        raise HTTPException(
            status_code=400,
            detail="Activá al menos una cuenta o alias de cobro para exigir transferencia.",
        )

    tenant.politica_pago = payload.politica_pago
    tenant.porcentaje_sena = payload.porcentaje_sena
    tenant.cuentas_cobro = cuentas_limpias
    db.flush()
    return {
        "politica_pago": tenant.politica_pago,
        "porcentaje_sena": tenant.porcentaje_sena,
        "cuentas_cobro": tenant.cuentas_cobro or [],
    }


def _validar_cupo_sucursales(db: Session, tenant: Tenant) -> None:
    max_suc = limite(tenant, "max_sucursales")
    activas = db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id, Sucursal.activa == True).count()
    if activas >= max_suc:
        raise HTTPException(
            status_code=403,
            detail=f"Tu plan ({tenant.plan}) permite hasta {max_suc} sucursal(es) activa(s).",
        )


def _validar_cupo_operadores(db: Session, tenant: Tenant) -> None:
    max_ops = limite(tenant, "max_operadores")
    activos = (
        db.query(Usuario)
        .filter(Usuario.tenant_id == tenant.id, Usuario.rol.in_(["operador", "admin"]), Usuario.activo == True)
        .count()
    )
    if activos >= max_ops:
        raise HTTPException(
            status_code=403,
            detail=f"Tu plan ({tenant.plan}) permite hasta {max_ops} operador(es)/admin(s) activos.",
        )


def crear_sucursal_tenant(
    db: Session,
    tenant: Tenant,
    payload: SucursalCreateSchema,
    *,
    enforce_limit: bool = True,
) -> Sucursal:
    nombre = payload.nombre.strip()
    if not nombre:
        raise HTTPException(status_code=400, detail="El nombre de la sucursal no puede estar vacío.")
    if enforce_limit:
        _validar_cupo_sucursales(db, tenant)

    suc = Sucursal(
        tenant_id=tenant.id,
        nombre=nombre,
        direccion=limpiar_opcional(payload.direccion),
        horario=limpiar_opcional(payload.horario),
        whatsapp=limpiar_opcional(payload.whatsapp),
        activa=True,
    )
    db.add(suc)
    db.flush()
    return suc


def actualizar_sucursal_tenant(
    db: Session,
    tenant: Tenant,
    sucursal_id: int,
    payload: SucursalUpdateSchema,
    *,
    enforce_limit: bool = True,
) -> Sucursal:
    suc = db.query(Sucursal).filter(Sucursal.id == sucursal_id, Sucursal.tenant_id == tenant.id).first()
    if not suc:
        raise HTTPException(status_code=404, detail="Sucursal no encontrada.")

    if payload.activa is False and suc.activa:
        otras_activas = (
            db.query(Sucursal)
            .filter(Sucursal.tenant_id == tenant.id, Sucursal.activa == True, Sucursal.id != suc.id)
            .count()
        )
        if otras_activas == 0:
            raise HTTPException(status_code=400, detail="Debe quedar al menos una sucursal activa.")
    elif payload.activa is True and not suc.activa and enforce_limit:
        _validar_cupo_sucursales(db, tenant)

    if payload.nombre is not None:
        limpio = payload.nombre.strip()
        if not limpio:
            raise HTTPException(status_code=400, detail="El nombre de la sucursal no puede estar vacío.")
        suc.nombre = limpio
    if payload.direccion is not None:
        suc.direccion = limpiar_opcional(payload.direccion)
    if payload.horario is not None:
        suc.horario = limpiar_opcional(payload.horario)
    if payload.whatsapp is not None:
        suc.whatsapp = limpiar_opcional(payload.whatsapp)
    if payload.activa is not None:
        suc.activa = payload.activa

    db.flush()
    return suc


def crear_operador_tenant(
    db: Session,
    tenant: Tenant,
    payload: OperadorCreateSchema,
    *,
    enforce_limit: bool = True,
) -> Tuple[Usuario, Optional[str]]:
    nombre = payload.nombre.strip()
    if not nombre:
        raise HTTPException(status_code=400, detail="El nombre no puede estar vacío.")

    try:
        email = validate_email(payload.email, check_deliverability=False).normalized.lower()
    except EmailNotValidError as e:
        raise HTTPException(status_code=400, detail=str(e))

    if enforce_limit:
        _validar_cupo_operadores(db, tenant)

    existente = db.query(Usuario).filter(Usuario.tenant_id == tenant.id, Usuario.email == email).first()
    if existente:
        raise HTTPException(status_code=400, detail="Ya existe una cuenta con ese email en este comercio.")

    pwd_hash = None
    if payload.password:
        if payload.password.lower() in COMMON_STAFF_PASSWORDS:
            raise HTTPException(status_code=400, detail="La contraseña elegida es demasiado común o insegura.")
        pwd_hash = get_password_hash(payload.password)

    nuevo = Usuario(
        tenant_id=tenant.id,
        nombre=nombre,
        apellido=payload.apellido.strip(),
        email=email,
        telefono=limpiar_opcional(payload.telefono),
        password_hash=pwd_hash,
        email_verificado=True,
        activo=True,
        rol=payload.rol,
    )
    db.add(nuevo)
    db.flush()

    enlace = None if pwd_hash else crear_enlace_activacion_usuario(db, tenant, nuevo, dias_validez=7)
    return nuevo, enlace


def actualizar_operador_tenant(
    db: Session,
    tenant: Tenant,
    usuario_id: int,
    payload: OperadorUpdateSchema,
    *,
    enforce_limit: bool = True,
) -> Usuario:
    usuario = (
        db.query(Usuario)
        .filter(Usuario.id == usuario_id, Usuario.tenant_id == tenant.id, Usuario.rol.in_(["operador", "admin"]))
        .first()
    )
    if not usuario:
        raise HTTPException(status_code=404, detail="Integrante no encontrado.")

    seria_desactivado = payload.activo is False and usuario.activo
    seria_degradado = payload.rol == "operador" and usuario.rol == "admin"
    if (seria_desactivado or seria_degradado) and usuario.rol == "admin" and usuario.activo:
        otros_admins = (
            db.query(Usuario)
            .filter(
                Usuario.tenant_id == tenant.id,
                Usuario.rol == "admin",
                Usuario.activo == True,
                Usuario.id != usuario.id,
            )
            .count()
        )
        if otros_admins == 0:
            raise HTTPException(
                status_code=400,
                detail="Debe quedar al menos un administrador activo en el comercio.",
            )

    if payload.activo is True and not usuario.activo and enforce_limit:
        _validar_cupo_operadores(db, tenant)

    if payload.nombre is not None:
        limpio = payload.nombre.strip()
        if not limpio:
            raise HTTPException(status_code=400, detail="El nombre no puede estar vacío.")
        usuario.nombre = limpio
    if payload.apellido is not None:
        usuario.apellido = payload.apellido.strip()
    if payload.telefono is not None:
        usuario.telefono = limpiar_opcional(payload.telefono)
    if payload.rol is not None:
        usuario.rol = payload.rol
    if payload.activo is not None:
        usuario.activo = payload.activo

    db.flush()
    return usuario
