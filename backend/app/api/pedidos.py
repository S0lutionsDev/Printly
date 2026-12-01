import os
import shutil
import uuid
import secrets
import json
import httpx
from collections import defaultdict
from decimal import Decimal
from typing import Any, Dict, Literal, Optional, List
from pydantic import BaseModel, Field, ValidationError
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, BackgroundTasks, status
from sqlalchemy.orm import Session
from sqlalchemy import desc
from sqlalchemy.sql import func

from app.core.database import get_db
from app.core.config import settings
from app.api.dependencies import (
    get_current_tenant, 
    get_tenant_user, 
    require_operador_o_admin
)
from app.models.pedido import Pedido
from app.models.archivo import Archivo
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.precios import PreciosConfig
from app.models.usuario import Usuario
from app.services.counter import generar_codigo_pedido
from app.core.email import send_status_update_email
from app.core.planes import limite
from app.services.uploads import (
    guardar_lote,
    guardar_archivo,
    borrar_archivos,
    ArchivoGuardado,
    TIPOS
)
from app.services.pedidos_service import (
    ItemConfig,
    TamanoPapel,
    crear_pedido,
    respuesta_creacion,
    evaluar_subtotales_y_opciones
)

router = APIRouter()

ALLOWED_EXTENSIONS = {
    ".pdf": b"%PDF-",
    ".png": b"\x89PNG\r\n\x1a\n",
    ".jpg": b"\xff\xd8\xff",
    ".jpeg": b"\xff\xd8\xff"
}

CATALOGO_ESTADOS = ["recibido", "en_cola", "imprimiendo", "listo", "entregado", "cancelado", "expirado"]

TRANSICIONES_PERMITIDAS = {
    "recibido": {"en_cola", "imprimiendo", "listo", "cancelado"},
    "en_cola": {"imprimiendo", "listo", "recibido", "cancelado"},
    "imprimiendo": {"listo", "en_cola", "cancelado"},
    "listo": {"entregado", "imprimiendo", "en_cola", "cancelado"},
    "entregado": {"listo"},
    "cancelado": {"recibido"},
    "expirado": set()
}

async def validar_turnstile(token: str, request_client_ip: Optional[str] = None):
    if settings.ENVIRONMENT == "production" and not settings.ALLOW_TEST_TURNSTILE:
        data = {
            "secret": settings.TURNSTILE_SECRET_KEY,
            "response": token
        }
        if request_client_ip:
            data["remoteip"] = request_client_ip

        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.post("https://challenges.cloudflare.com/turnstile/v0/siteverify", data=data)
                result = r.json()
                if not result.get("success"):
                    raise HTTPException(status_code=400, detail="Validación anti-bot fallida (SEC-11).")
        except httpx.RequestError:
            raise HTTPException(status_code=503, detail="Error conectando con el servicio anti-bot. Reintente.")
    else:
        if not token:
            raise HTTPException(status_code=400, detail="Token anti-bot requerido")

def parse_items(raw: str, n: int, defaults: ItemConfig) -> List[ItemConfig]:
    if not raw or raw.strip() == "":
        return [defaults] * n
    try:
        data = json.loads(raw)
        if not isinstance(data, list) or len(data) != n:
            raise ValueError
        return [ItemConfig.model_validate(d) for d in data]
    except (ValueError, ValidationError):
        raise HTTPException(status_code=422, detail="La configuración de los archivos no es válida.")

class CotizarItem(ItemConfig):
    paginas: int = Field(1, ge=1, le=settings.MAX_PAGINAS_ARCHIVO)

class CotizarIn(BaseModel):
    items: Optional[List[CotizarItem]] = Field(None, min_length=1, max_length=settings.MAX_ARCHIVOS_POR_PEDIDO)
    color: Optional[bool] = None
    tamano: Optional[Literal["A4", "A3", "Oficio"]] = None
    tamano_papel: Optional[Literal["A4", "A3", "Oficio"]] = None
    paginas: Optional[int] = Field(None, ge=1, le=settings.MAX_PAGINAS_ARCHIVO)
    copias: Optional[int] = Field(None, ge=1, le=settings.MAX_COPIAS_ITEM)
    doble_faz: Optional[bool] = None
    dobleFaz: Optional[bool] = None
    opciones: Optional[Dict[str, Any]] = None

@router.post("/cotizar")
def cotizar_pedido(
    payload: CotizarIn,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant)
):
    """
    Única fuente de verdad para el cálculo de precios (BUG-05).
    Acepta lista de items para multi-archivo o campos planos por compatibilidad.
    """
    if payload.items:
        items_cfg = payload.items
        paginas_list = [it.paginas for it in payload.items]
    else:
        tam = payload.tamano_papel or payload.tamano or "A4"
        pags = payload.paginas or 1
        cops = payload.copias or 1
        col = bool(payload.color)
        df = bool(payload.doble_faz if payload.doble_faz is not None else payload.dobleFaz)
        items_cfg = [CotizarItem(
            color=col, doble_faz=df, tamano=tam, copias=cops, paginas=pags,
            opciones=payload.opciones or {}
        )]
        paginas_list = [pags]

    subs, snaps = evaluar_subtotales_y_opciones(
        db, tenant, items_cfg, paginas_list, ignorar_faltantes=True
    )
    total_dec = sum(subs, Decimal("0.00"))
    total_float = float(total_dec)

    return {
        "total": total_float,
        "precio_estimado": total_float, # compatibilidad
        "precio_total": total_float,    # compatibilidad
        "items": [{"subtotal": float(s), "opciones": snap} for s, snap in zip(subs, snaps)],
        "paginas": paginas_list[0] if len(paginas_list) == 1 else sum(paginas_list),
        "copias": items_cfg[0].copias if len(items_cfg) == 1 else sum(c.copias for c in items_cfg),
        "tamano": items_cfg[0].tamano if len(items_cfg) == 1 else "Mixto",
        "tamano_papel": items_cfg[0].tamano if len(items_cfg) == 1 else "Mixto",
        "color": items_cfg[0].color if len(items_cfg) == 1 else any(c.color for c in items_cfg),
        "doble_faz": items_cfg[0].doble_faz if len(items_cfg) == 1 else all(c.doble_faz for c in items_cfg),
    }

@router.post("/invitado")
async def crear_pedido_invitado(
    nombre: str = Form(..., min_length=1, max_length=80),
    contacto: str = Form("", max_length=120),
    desc: str = Form("", max_length=500),
    sucursal_id: int = Form(...),
    turnstile_token: str = Form(...),
    items: str = Form(""),
    color: bool = Form(False),
    doble_faz: bool = Form(False),
    tamano: TamanoPapel = Form("A4"),
    copias: int = Form(1, ge=1, le=settings.MAX_COPIAS_ITEM),
    paginas: Optional[int] = Form(None), # legado / ignorado
    archivos: List[UploadFile] = File(default=[]),
    archivo: Optional[UploadFile] = File(default=None), # legado (D8)
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
):
    await validar_turnstile(turnstile_token)

    sucursal = db.query(Sucursal).filter(Sucursal.id == sucursal_id, Sucursal.tenant_id == tenant.id).first()
    if not sucursal:
        raise HTTPException(status_code=400, detail="Sucursal inválida")

    uploads = [a for a in list(archivos) if a and a.filename] + ([archivo] if archivo and archivo.filename else [])
    if not uploads:
        raise HTTPException(status_code=400, detail="Subí al menos un archivo.")
    
    lim_archivos = limite(tenant, "max_archivos_pedido")
    lim_mb_archivo = limite(tenant, "max_mb_archivo")
    lim_mb_pedido = limite(tenant, "max_mb_pedido")

    if len(uploads) > lim_archivos:
        raise HTTPException(status_code=413, detail=f"Máximo {lim_archivos} archivos por pedido.")

    cfgs = parse_items(items, len(uploads), ItemConfig(color=color, doble_faz=doble_faz, tamano=tamano, copias=copias))
    guardados = await guardar_lote(
        uploads,
        tenant_id=tenant.id,
        max_archivos=lim_archivos,
        max_mb_archivo=lim_mb_archivo,
        max_mb_pedido=lim_mb_pedido
    )
    pedido = crear_pedido(
        db,
        tenant=tenant,
        sucursal=sucursal,
        cfgs=cfgs,
        archivos=guardados,
        descripcion=desc.strip(),
        contacto_nombre=nombre.strip(),
        contacto=contacto.strip()
    )
    return respuesta_creacion(pedido, db)

@router.post("/registrado")
async def crear_pedido_registrado(
    desc: str = Form("", max_length=500),
    sucursal_id: int = Form(...),
    items: str = Form(""),
    color: bool = Form(False),
    doble_faz: bool = Form(False),
    tamano: TamanoPapel = Form("A4"),
    copias: int = Form(1, ge=1, le=settings.MAX_COPIAS_ITEM),
    paginas: Optional[int] = Form(None), # legado / ignorado
    archivos: List[UploadFile] = File(default=[]),
    archivo: Optional[UploadFile] = File(default=None), # legado (D8)
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    user: Usuario = Depends(get_tenant_user) # SEC-02: Garantiza tenant match
):
    sucursal = db.query(Sucursal).filter(Sucursal.id == sucursal_id, Sucursal.tenant_id == tenant.id).first()
    if not sucursal:
        raise HTTPException(status_code=400, detail="Sucursal inválida")

    uploads = [a for a in list(archivos) if a and a.filename] + ([archivo] if archivo and archivo.filename else [])
    if not uploads:
        raise HTTPException(status_code=400, detail="Subí al menos un archivo.")
    
    lim_archivos = limite(tenant, "max_archivos_pedido")
    lim_mb_archivo = limite(tenant, "max_mb_archivo")
    lim_mb_pedido = limite(tenant, "max_mb_pedido")

    if len(uploads) > lim_archivos:
        raise HTTPException(status_code=413, detail=f"Máximo {lim_archivos} archivos por pedido.")

    cfgs = parse_items(items, len(uploads), ItemConfig(color=color, doble_faz=doble_faz, tamano=tamano, copias=copias))
    guardados = await guardar_lote(
        uploads,
        tenant_id=tenant.id,
        max_archivos=lim_archivos,
        max_mb_archivo=lim_mb_archivo,
        max_mb_pedido=lim_mb_pedido
    )
    pedido = crear_pedido(
        db,
        tenant=tenant,
        sucursal=sucursal,
        cfgs=cfgs,
        archivos=guardados,
        descripcion=desc.strip(),
        contacto_nombre=f"{user.nombre} {user.apellido}".strip(),
        contacto=user.email,
        usuario=user
    )
    return respuesta_creacion(pedido, db)

@router.post("/{pedido_id}/repetir")
def repetir_pedido(
    pedido_id: int,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    user: Usuario = Depends(get_tenant_user) # SEC-02
):
    pedido_viejo = db.query(Pedido).filter(
        Pedido.id == pedido_id, 
        Pedido.usuario_id == user.id, 
        Pedido.tenant_id == tenant.id
    ).first()
    if not pedido_viejo:
        raise HTTPException(status_code=404, detail="Pedido original no encontrado")
    
    originales = (db.query(Archivo).filter(Archivo.pedido_id == pedido_viejo.id).order_by(Archivo.orden).all())
    vigentes = [a for a in originales if a.path_storage and os.path.exists(a.path_storage)]
    omitidos = [a.nombre_original for a in originales if a not in vigentes]
    if not vigentes:
        raise HTTPException(
            status_code=status.HTTP_410_GONE, 
            detail="El archivo original ya no está disponible en el servidor (fue purgado por antigüedad). Los archivos de este pedido ya no están disponibles. Subilos de nuevo."
        )

    sucursal = db.query(Sucursal).filter(Sucursal.id == pedido_viejo.sucursal_id, Sucursal.tenant_id == tenant.id).first()
    if not sucursal:
        sucursal = db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id).first()

    storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    tenant_storage_dir = os.path.join(storage_dir, f"t_{tenant.id}")
    os.makedirs(tenant_storage_dir, exist_ok=True)

    archivos_guardados: List[ArchivoGuardado] = []
    cfgs: List[ItemConfig] = []
    try:
        for a in vigentes:
            ext = os.path.splitext(a.path_storage)[1]
            nuevo_path = os.path.join(tenant_storage_dir, f"{uuid.uuid4().hex}{ext}")
            shutil.copy2(a.path_storage, nuevo_path)
            archivos_guardados.append(ArchivoGuardado(
                path=nuevo_path,
                nombre_original=a.nombre_original,
                tamano_bytes=a.tamano_bytes,
                mime="application/pdf" if ext == ".pdf" else "image/jpeg",
                paginas=a.cantidad_paginas_detectada or 1
            ))
            opciones_prev = {
                op["id"]: op["valor"]
                for op in (a.opciones_extra or [])
                if isinstance(op, dict) and "id" in op and "valor" in op
            }
            cfgs.append(ItemConfig(
                color=a.color,
                doble_faz=a.doble_faz,
                tamano=a.tamano_papel if a.tamano_papel in ("A4", "A3", "Oficio") else "A4",
                copias=a.cantidad_copias or 1,
                opciones=opciones_prev
            ))
        desc = f"{pedido_viejo.descripcion_trabajo or ''} (Reimpresión)".strip()
        nuevo_pedido = crear_pedido(
            db,
            tenant=tenant,
            sucursal=sucursal,
            cfgs=cfgs,
            archivos=archivos_guardados,
            descripcion=desc,
            contacto_nombre=f"{user.nombre} {user.apellido}".strip(),
            contacto=user.email,
            usuario=user,
            ignorar_faltantes=True
        )
    except Exception:
        borrar_archivos(archivos_guardados)
        raise

    res = respuesta_creacion(nuevo_pedido, db)
    res["omitidos"] = omitidos
    return res

@router.get("/mis-pedidos")
def mis_pedidos(
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    user: Usuario = Depends(get_tenant_user) # SEC-02
):
    pedidos = db.query(Pedido).filter(
        Pedido.usuario_id == user.id, 
        Pedido.tenant_id == tenant.id
    ).order_by(desc(Pedido.creado_en)).limit(100).all()

    ids = [p.id for p in pedidos]
    por_pedido = defaultdict(list)
    if ids:
        archivos_db = (
            db.query(Archivo)
            .filter(Archivo.pedido_id.in_(ids))
            .order_by(Archivo.pedido_id, Archivo.orden)
            .all()
        )
        for a in archivos_db:
            por_pedido[a.pedido_id].append(a)

    resultado = []
    for p in pedidos:
        archs = por_pedido[p.id]
        primer_archivo = archs[0] if archs else None
        resultado.append({
            "id": p.id,
            "codigo": p.codigo,
            "token": p.token_seguimiento,
            "desc": p.descripcion_trabajo,
            "copias": p.cantidad_copias,
            "paginas": p.rango_paginas,
            "color": p.color,
            "tamano": p.tamano_papel,
            "dobleFaz": p.doble_faz,
            "precio": float(p.precio_estimado) if p.precio_estimado is not None else 0.0,
            "estado": p.estado,
            "creado": p.creado_en.isoformat() if p.creado_en else None,
            "archivos": [{
                "id": a.id,
                "nombre": a.nombre_original,
                "paginas": a.cantidad_paginas_detectada,
                "copias": a.cantidad_copias,
                "color": a.color,
                "dobleFaz": a.doble_faz,
                "tamano": a.tamano_papel,
                "subtotal": float(a.precio_subtotal or 0),
                "opciones": a.opciones_extra or []
            } for a in archs],
            "fileName": primer_archivo.nombre_original if primer_archivo else "Sin archivo"
        })
    return resultado

@router.get("/seguimiento/{token}")
def seguimiento_pedido(
    token: str,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant)
):
    """
    Pantalla pública de solo lectura: código, estado con stepper, sucursal, precio, hora de creación.
    NO expone el archivo ni datos sensibles personales.
    """
    pedido = db.query(Pedido).filter(
        Pedido.token_seguimiento == token,
        Pedido.tenant_id == tenant.id
    ).first()

    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado con este token")

    sucursal = db.query(Sucursal).filter(Sucursal.id == pedido.sucursal_id).first()
    archivos = (
        db.query(Archivo)
        .filter(Archivo.pedido_id == pedido.id)
        .order_by(Archivo.orden)
        .all()
    )

    return {
        "codigo": pedido.codigo,
        "estado": pedido.estado,
        "sucursal_nombre": sucursal.nombre if sucursal else "Casa Central",
        "sucursal_direccion": sucursal.direccion if sucursal else None,
        "precio_estimado": float(pedido.precio_estimado) if pedido.precio_estimado is not None else 0.0,
        "creado_en": pedido.creado_en.isoformat() if pedido.creado_en else None,
        "cantidad_copias": pedido.cantidad_copias,
        "color": pedido.color,
        "tamano_papel": pedido.tamano_papel,
        "doble_faz": pedido.doble_faz,
        "archivos": [{
            "nombre": a.nombre_original,
            "paginas": a.cantidad_paginas_detectada,
            "copias": a.cantidad_copias,
            "color": a.color,
            "tamano": a.tamano_papel,
            "dobleFaz": a.doble_faz,
            "opciones": a.opciones_extra or []
        } for a in archivos]
    }

@router.get("", include_in_schema=False)
@router.get("/")
def listar_pedidos(
    db: Session = Depends(get_db), 
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    """
    Lista de pedidos optimizada sin N+1 (BUG-10).
    Devuelve lista completa de archivos por pedido y campos de compatibilidad.
    """
    pedidos = (
        db.query(Pedido)
        .filter(Pedido.tenant_id == tenant.id)
        .order_by(desc(Pedido.creado_en))
        .limit(200)
        .all()
    )

    ids = [p.id for p in pedidos]
    por_pedido = defaultdict(list)
    if ids:
        archivos_db = (
            db.query(Archivo)
            .filter(Archivo.pedido_id.in_(ids))
            .order_by(Archivo.pedido_id, Archivo.orden)
            .all()
        )
        for a in archivos_db:
            por_pedido[a.pedido_id].append(a)

    sucursales = {s.id: s.nombre for s in db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id).all()}

    resultado = []
    for p in pedidos:
        archs = por_pedido[p.id]
        primer_archivo = archs[0] if archs else None
        resultado.append({
            "id": p.id,
            "codigo": p.codigo,
            "token": p.token_seguimiento,
            "nombre": p.contacto_invitado_nombre or "Usuario registrado",
            "contacto": p.contacto_invitado_mail_o_tel or "",
            "tipo": "invitado" if p.usuario_id is None else "registrado",
            "desc": p.descripcion_trabajo or "",
            "copias": p.cantidad_copias,
            "paginas": p.rango_paginas,
            "color": p.color,
            "tamano": p.tamano_papel,
            "dobleFaz": p.doble_faz,
            "precio": float(p.precio_estimado) if p.precio_estimado is not None else 0.0,
            "estado": p.estado,
            "creado": p.creado_en.isoformat() if p.creado_en else None,
            "archivos": [{
                "id": a.id,
                "nombre": a.nombre_original,
                "paginas": a.cantidad_paginas_detectada,
                "copias": a.cantidad_copias,
                "color": a.color,
                "dobleFaz": a.doble_faz,
                "tamano": a.tamano_papel,
                "subtotal": float(a.precio_subtotal or 0),
                "impreso": a.impreso_en is not None,
                "opciones": a.opciones_extra or []
            } for a in archs],
            # compatibilidad (D8)
            "fileId": primer_archivo.id if primer_archivo else None,
            "fileName": primer_archivo.nombre_original if primer_archivo else "Sin archivo",
            "sucursal_id": p.sucursal_id,
            "sucursal_nombre": sucursales.get(p.sucursal_id, "Desconocida")
        })
    return resultado

@router.patch("/{pedido_id}/archivos/{archivo_id}/impreso")
def marcar_archivo_impreso(
    pedido_id: int,
    archivo_id: int,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    """
    Fase 4: Marca/desmarca impreso_en para un archivo de un pedido del tenant.
    """
    pedido = db.query(Pedido).filter(Pedido.id == pedido_id, Pedido.tenant_id == tenant.id).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    archivo = db.query(Archivo).filter(Archivo.id == archivo_id, Archivo.pedido_id == pedido.id).first()
    if not archivo:
        raise HTTPException(status_code=404, detail="Archivo no encontrado")

    if archivo.impreso_en:
        archivo.impreso_en = None
    else:
        archivo.impreso_en = func.now()
    db.commit()
    db.refresh(archivo)
    return {
        "id": archivo.id,
        "impreso": archivo.impreso_en is not None,
        "impreso_en": archivo.impreso_en.isoformat() if archivo.impreso_en else None
    }

class EstadoUpdate(BaseModel):
    estado: Literal["recibido", "en_cola", "imprimiendo", "listo", "entregado", "cancelado", "expirado"]

@router.patch("/{pedido_id}/estado")
def actualizar_estado(
    pedido_id: int, 
    payload: EstadoUpdate, 
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    """
    Actualiza el estado con validación estricta de transiciones (BUG-07).
    Envía notificaciones por email en segundo plano sin bloquear el worker (BUG-27).
    """
    pedido = db.query(Pedido).filter(Pedido.id == pedido_id, Pedido.tenant_id == tenant.id).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    estado_anterior = pedido.estado
    nuevo_estado = payload.estado

    if nuevo_estado == estado_anterior:
        return {"message": "El pedido ya se encuentra en este estado", "nuevo_estado": nuevo_estado}

    transiciones_validas = TRANSICIONES_PERMITIDAS.get(estado_anterior, set())
    if nuevo_estado not in transiciones_validas:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Transición no permitida: no se puede pasar un pedido de '{estado_anterior}' a '{nuevo_estado}' (BUG-07)"
        )
    
    pedido.estado = nuevo_estado
    db.commit()
    
    # Enviar email solo en el primer paso a 'listo' (BUG-07, BUG-27)
    if nuevo_estado == "listo" and estado_anterior != "listo" and pedido.usuario_id:
        usuario = db.query(Usuario).filter(Usuario.id == pedido.usuario_id).first()
        if usuario and usuario.email:
            background_tasks.add_task(
                send_status_update_email,
                usuario.email, 
                usuario.nombre, 
                pedido.codigo, 
                pedido.estado, 
                tenant.subdominio
            )
            
    return {"message": "Estado actualizado", "nuevo_estado": pedido.estado}
