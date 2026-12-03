import os
import shutil
import uuid
import secrets
import json
import httpx
from datetime import datetime, timezone
from collections import defaultdict
from decimal import Decimal
from typing import Any, Dict, Literal, Optional, List
from pydantic import BaseModel, Field, ValidationError
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, BackgroundTasks, status
from fastapi.responses import FileResponse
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
from app.core.email import extraer_email, send_order_confirmation_email, send_status_update_email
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
from app.services.pagos import (
    cuentas_para_sucursal,
    guardar_comprobante_upload,
    analizar_comprobante,
)

router = APIRouter()

COMPROBANTE_MIME_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
}


def _serializar_pago_pedido(p: Pedido, tenant: Tenant, *, incluir_diagnostico: bool = False) -> Dict[str, Any]:
    """Devuelve los campos de pago/comprobante de un pedido sin exponer datos internos al cliente."""
    meta = dict(p.comprobante_metadata) if isinstance(p.comprobante_metadata, dict) else None
    if meta and not incluir_diagnostico:
        meta = {k: v for k, v in meta.items() if k != "duplicado_de_codigo"}

    monto = (
        float(p.monto_a_transferir)
        if getattr(p, "monto_a_transferir", None) is not None
        else float(p.precio_estimado or 0)
    )
    data: Dict[str, Any] = {
        "estado_pago": getattr(p, "estado_pago", "pendiente"),
        "monto_a_transferir": monto,
        "alias_usado": getattr(p, "alias_usado", None),
        "referencia_pago": getattr(p, "referencia_pago", None),
        "tiene_comprobante": bool(getattr(p, "comprobante_path", None)),
        "comprobante_nombre": getattr(p, "comprobante_nombre", None),
        "comprobante_subido_en": p.comprobante_subido_en.isoformat() if getattr(p, "comprobante_subido_en", None) else None,
        "motivo_rechazo_pago": getattr(p, "motivo_rechazo_pago", None),
        "politica_pago": getattr(tenant, "politica_pago", "solo_local"),
        "porcentaje_sena": getattr(tenant, "porcentaje_sena", 100),
        "cuentas_cobro": cuentas_para_sucursal(tenant, p.sucursal_id),
        "whatsapp_contacto": getattr(tenant, "whatsapp_contacto", None),
    }
    if incluir_diagnostico:
        data["comprobante_metadata"] = meta
        data["pago_verificado_en"] = (
            p.pago_verificado_en.isoformat() if getattr(p, "pago_verificado_en", None) else None
        )
    elif meta:
        data["comprobante_metadata"] = meta
    return data


def _servir_comprobante(pedido: Pedido) -> FileResponse:
    """Entrega un comprobante subido con cabeceras sandbox y nosniff."""
    path = getattr(pedido, "comprobante_path", None)
    if not path or not os.path.exists(path):
        raise HTTPException(status_code=404, detail="Este pedido no tiene comprobante adjunto.")
    ext = os.path.splitext(path)[1].lower()
    media_type = COMPROBANTE_MIME_TYPES.get(ext, "application/octet-stream")
    disposition = "inline" if ext in COMPROBANTE_MIME_TYPES else "attachment"
    return FileResponse(
        path=path,
        filename=pedido.comprobante_nombre or f"comprobante_{pedido.codigo}{ext}",
        media_type=media_type,
        content_disposition_type=disposition,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
            "Referrer-Policy": "no-referrer",
        },
    )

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

def _programar_email_confirmacion(
    background_tasks: BackgroundTasks,
    pedido: Pedido,
    db: Session,
    tenant: Tenant,
    sucursal: Sucursal,
    to_email: Optional[str],
):
    email_destino = extraer_email(to_email)
    if not email_destino:
        return
    archs = (
        db.query(Archivo)
        .filter(Archivo.pedido_id == pedido.id)
        .order_by(Archivo.orden)
        .all()
    )
    archivos_detalle = [
        {
            "nombre": a.nombre_original,
            "paginas": a.cantidad_paginas_detectada,
            "copias": a.cantidad_copias,
            "color": a.color,
            "dobleFaz": a.doble_faz,
            "tamano": a.tamano_papel,
            "subtotal": float(a.precio_subtotal or 0),
            "opciones": a.opciones_extra or [],
        }
        for a in archs
    ]
    background_tasks.add_task(
        send_order_confirmation_email,
        email_destino,
        nombre=pedido.contacto_invitado_nombre or "Cliente",
        codigo_pedido=pedido.codigo,
        token_seguimiento=pedido.token_seguimiento,
        subdominio=tenant.subdominio,
        nombre_negocio=tenant.nombre_negocio or tenant.subdominio,
        sucursal_nombre=sucursal.nombre,
        sucursal_direccion=sucursal.direccion or "",
        precio_estimado=float(pedido.precio_estimado or 0),
        archivos=archivos_detalle,
        descripcion=pedido.descripcion_trabajo or "",
    )


@router.post("/analizar-pdf")
async def analizar_pdf(
    archivo: UploadFile = File(...),
    tenant: Tenant = Depends(get_current_tenant),
):
    """
    Inspecciona un PDF en memoria con pypdf para obtener el número exacto de páginas
    y el tamaño de hoja (A4 / A3 / Oficio), incluso si el PDF usa object streams comprimidos.
    """
    import io
    from pypdf import PdfReader

    if not archivo.filename or not archivo.filename.lower().endswith(".pdf"):
        return {"paginas": 1, "tamano": None}

    max_bytes = (limite(tenant, "max_mb_archivo") or 25) * 1024 * 1024
    content = await archivo.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise HTTPException(status_code=413, detail="El archivo supera el tamaño máximo permitido.")

    try:
        reader = PdfReader(io.BytesIO(content))
        paginas = max(1, len(reader.pages))
        tamano = None
        if reader.pages:
            box = reader.pages[0].mediabox
            w = float(abs(box.width))
            h = float(abs(box.height))
            min_pt, max_pt = min(w, h), max(w, h)
            if abs(min_pt - 842) <= 30 and abs(max_pt - 1191) <= 35:
                tamano = "A3"
            elif abs(min_pt - 612) <= 25 and 910 <= max_pt <= 1030:
                tamano = "Oficio"
            elif (abs(min_pt - 595) <= 30 and abs(max_pt - 842) <= 35) or (
                abs(min_pt - 612) <= 20 and abs(max_pt - 792) <= 25
            ):
                tamano = "A4"
        return {"paginas": paginas, "tamano": tamano}
    except Exception:
        return {"paginas": 1, "tamano": None}


def _procesar_link_externo(
    db: Session,
    tenant: Tenant,
    link_externo: str,
    link_paginas: int,
    link_cfg_raw: str,
    desc_base: str,
) -> tuple[str, Decimal, int, int, Optional[ItemConfig]]:
    url = (link_externo or "").strip()
    if not url:
        return desc_base.strip(), Decimal("0.00"), 0, 0, None
    if not (url.startswith("https://") or url.startswith("http://")):
        raise HTTPException(status_code=400, detail="El enlace externo debe comenzar con https:// o http://")

    cfg = parse_items(link_cfg_raw, 1, ItemConfig())[0] if link_cfg_raw.strip() else ItemConfig()
    subs, _ = evaluar_subtotales_y_opciones(db, tenant, [cfg], [link_paginas])
    sub = subs[0] if subs else Decimal("0.00")
    resumen = (
        f"🔗 Enlace externo: {url} "
        f"({link_paginas} pág, {cfg.copias} copia/s, {'Color' if cfg.color else 'B/N'}, "
        f"{'Doble faz' if cfg.doble_faz else 'Simple'}, {cfg.tamano})"
    )
    desc_final = f"{resumen}\n{desc_base.strip()}".strip() if desc_base.strip() else resumen
    return desc_final, sub, link_paginas, cfg.copias, cfg


@router.post("/invitado")
async def crear_pedido_invitado(
    background_tasks: BackgroundTasks,
    nombre: str = Form(..., min_length=1, max_length=80),
    contacto: str = Form("", max_length=120),
    desc: str = Form("", max_length=500),
    sucursal_id: int = Form(...),
    turnstile_token: str = Form(...),
    items: str = Form(""),
    link_externo: str = Form("", max_length=500),
    link_paginas: int = Form(1, ge=1, le=2000),
    link_cfg: str = Form(""),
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
    if not uploads and not link_externo.strip():
        raise HTTPException(status_code=400, detail="Subí al menos un archivo o pegá un enlace externo.")
    
    lim_archivos = limite(tenant, "max_archivos_pedido")
    lim_mb_archivo = limite(tenant, "max_mb_archivo")
    lim_mb_pedido = limite(tenant, "max_mb_pedido")

    if len(uploads) > lim_archivos:
        raise HTTPException(status_code=413, detail=f"Máximo {lim_archivos} archivos por pedido.")

    desc_final, extra_sub, extra_pags, extra_cops, extra_cfg = _procesar_link_externo(
        db, tenant, link_externo, link_paginas, link_cfg, desc
    )
    cfgs = parse_items(items, len(uploads), ItemConfig(color=color, doble_faz=doble_faz, tamano=tamano, copias=copias)) if uploads else []
    guardados = await guardar_lote(
        uploads,
        tenant_id=tenant.id,
        max_archivos=lim_archivos,
        max_mb_archivo=lim_mb_archivo,
        max_mb_pedido=lim_mb_pedido
    ) if uploads else []
    pedido = crear_pedido(
        db,
        tenant=tenant,
        sucursal=sucursal,
        cfgs=cfgs,
        archivos=guardados,
        descripcion=desc_final,
        contacto_nombre=nombre.strip(),
        contacto=contacto.strip(),
        extra_subtotal=extra_sub,
        extra_paginas=extra_pags,
        extra_copias=extra_cops,
        extra_cfg=extra_cfg,
    )
    _programar_email_confirmacion(background_tasks, pedido, db, tenant, sucursal, contacto)
    return respuesta_creacion(pedido, db, tenant=tenant)

@router.post("/registrado")
async def crear_pedido_registrado(
    background_tasks: BackgroundTasks,
    desc: str = Form("", max_length=500),
    sucursal_id: int = Form(...),
    items: str = Form(""),
    link_externo: str = Form("", max_length=500),
    link_paginas: int = Form(1, ge=1, le=2000),
    link_cfg: str = Form(""),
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
    if not uploads and not link_externo.strip():
        raise HTTPException(status_code=400, detail="Subí al menos un archivo o pegá un enlace externo.")
    
    lim_archivos = limite(tenant, "max_archivos_pedido")
    lim_mb_archivo = limite(tenant, "max_mb_archivo")
    lim_mb_pedido = limite(tenant, "max_mb_pedido")

    if len(uploads) > lim_archivos:
        raise HTTPException(status_code=413, detail=f"Máximo {lim_archivos} archivos por pedido.")

    desc_final, extra_sub, extra_pags, extra_cops, extra_cfg = _procesar_link_externo(
        db, tenant, link_externo, link_paginas, link_cfg, desc
    )
    cfgs = parse_items(items, len(uploads), ItemConfig(color=color, doble_faz=doble_faz, tamano=tamano, copias=copias)) if uploads else []
    guardados = await guardar_lote(
        uploads,
        tenant_id=tenant.id,
        max_archivos=lim_archivos,
        max_mb_archivo=lim_mb_archivo,
        max_mb_pedido=lim_mb_pedido
    ) if uploads else []
    pedido = crear_pedido(
        db,
        tenant=tenant,
        sucursal=sucursal,
        cfgs=cfgs,
        archivos=guardados,
        descripcion=desc_final,
        contacto_nombre=f"{user.nombre} {user.apellido}".strip(),
        contacto=user.email,
        usuario=user,
        extra_subtotal=extra_sub,
        extra_paginas=extra_pags,
        extra_copias=extra_cops,
        extra_cfg=extra_cfg,
    )
    _programar_email_confirmacion(background_tasks, pedido, db, tenant, sucursal, user.email)
    return respuesta_creacion(pedido, db, tenant=tenant)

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

    res = respuesta_creacion(nuevo_pedido, db, tenant=tenant)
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
            "token_seguimiento": p.token_seguimiento,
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
            "fileName": primer_archivo.nombre_original if primer_archivo else "Sin archivo",
            **_serializar_pago_pedido(p, tenant, incluir_diagnostico=False),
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
        "sucursal_id": pedido.sucursal_id,
        "sucursal_nombre": sucursal.nombre if sucursal else "Casa Central",
        "sucursal_direccion": sucursal.direccion if sucursal else None,
        "sucursal_horario": getattr(sucursal, "horario", None) if sucursal else None,
        "sucursal_whatsapp": getattr(sucursal, "whatsapp", None) if sucursal else None,
        "precio_estimado": float(pedido.precio_estimado) if pedido.precio_estimado is not None else 0.0,
        "creado_en": pedido.creado_en.isoformat() if pedido.creado_en else None,
        "cantidad_copias": pedido.cantidad_copias,
        "color": pedido.color,
        "tamano_papel": pedido.tamano_papel,
        "doble_faz": pedido.doble_faz,
        **_serializar_pago_pedido(pedido, tenant, incluir_diagnostico=False),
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


@router.post("/seguimiento/{token}/comprobante")
async def subir_comprobante_seguimiento(
    token: str,
    comprobante: UploadFile = File(...),
    alias_usado: str = Form("", max_length=120),
    referencia_pago: str = Form("", max_length=80),
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
):
    """Permite al cliente adjuntar o reenviar el comprobante de transferencia usando el token del pedido."""
    pedido = db.query(Pedido).filter(
        Pedido.token_seguimiento == token,
        Pedido.tenant_id == tenant.id,
    ).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado con este token")

    if pedido.estado in ("cancelado", "expirado"):
        raise HTTPException(status_code=400, detail="No se puede adjuntar un comprobante a un pedido cancelado o expirado.")
    if getattr(pedido, "estado_pago", "pendiente") == "aprobado":
        raise HTTPException(status_code=400, detail="El pago de este pedido ya fue verificado y aprobado.")
    if getattr(tenant, "politica_pago", "solo_local") == "solo_local":
        raise HTTPException(status_code=400, detail="Este comercio solo acepta pagos presenciales en el local.")

    guardado = await guardar_comprobante_upload(comprobante, tenant.id)
    ruta_anterior = pedido.comprobante_path
    try:
        meta = await analizar_comprobante(db, pedido=pedido, tenant=tenant, guardado=guardado)
        pedido.comprobante_path = guardado.path
        pedido.comprobante_nombre = guardado.nombre_original
        pedido.comprobante_sha256 = guardado.sha256
        pedido.comprobante_metadata = meta
        pedido.comprobante_subido_en = datetime.now(timezone.utc)
        pedido.alias_usado = alias_usado.strip() or meta.get("alias_o_titular_detectado") or None
        pedido.referencia_pago = referencia_pago.strip() or meta.get("operacion_detectada") or None
        pedido.estado_pago = "comprobante_enviado"
        pedido.motivo_rechazo_pago = None
        db.commit()
    except Exception:
        db.rollback()
        borrar_archivos([guardado.path])
        raise

    if ruta_anterior and ruta_anterior != guardado.path:
        borrar_archivos([ruta_anterior])

    db.refresh(pedido)
    return {
        "message": "Comprobante recibido. El comercio verificará el pago a la brevedad.",
        **_serializar_pago_pedido(pedido, tenant, incluir_diagnostico=False),
    }


@router.get("/seguimiento/{token}/comprobante")
def obtener_comprobante_seguimiento(
    token: str,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
):
    pedido = db.query(Pedido).filter(
        Pedido.token_seguimiento == token,
        Pedido.tenant_id == tenant.id,
    ).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado con este token")
    return _servir_comprobante(pedido)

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
            "sucursal_nombre": sucursales.get(p.sucursal_id, "Desconocida"),
            **_serializar_pago_pedido(p, tenant, incluir_diagnostico=True),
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
    if nuevo_estado == "listo" and estado_anterior != "listo":
        to_email = None
        nombre_dest = pedido.contacto_invitado_nombre or "Cliente"
        if pedido.usuario_id:
            usuario = db.query(Usuario).filter(Usuario.id == pedido.usuario_id).first()
            if usuario and usuario.email:
                to_email = usuario.email
                nombre_dest = usuario.nombre or nombre_dest
        else:
            to_email = extraer_email(pedido.contacto_invitado_mail_o_tel)

        if to_email:
            sucursal = db.query(Sucursal).filter(Sucursal.id == pedido.sucursal_id).first()
            background_tasks.add_task(
                send_status_update_email,
                to_email,
                nombre_dest,
                pedido.codigo,
                pedido.estado,
                tenant.subdominio,
                nombre_negocio=tenant.nombre_negocio or tenant.subdominio,
                sucursal_nombre=sucursal.nombre if sucursal else "",
                sucursal_direccion=(sucursal.direccion or "") if sucursal else "",
                token_seguimiento=pedido.token_seguimiento or "",
            )
            
    return {"message": "Estado actualizado", "nuevo_estado": pedido.estado}


@router.get("/{pedido_id}/comprobante")
def obtener_comprobante_operador(
    pedido_id: int,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    pedido = db.query(Pedido).filter(Pedido.id == pedido_id, Pedido.tenant_id == tenant.id).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")
    return _servir_comprobante(pedido)


class PagoEstadoUpdate(BaseModel):
    estado_pago: Literal["aprobado", "rechazado", "pago_en_local", "pendiente"]
    motivo_rechazo: Optional[str] = Field(None, max_length=240)


@router.patch("/{pedido_id}/pago")
def actualizar_estado_pago(
    pedido_id: int,
    payload: PagoEstadoUpdate,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin),
):
    """Aprueba o rechaza el comprobante de pago de un pedido dentro del tenant."""
    pedido = db.query(Pedido).filter(Pedido.id == pedido_id, Pedido.tenant_id == tenant.id).first()
    if not pedido:
        raise HTTPException(status_code=404, detail="Pedido no encontrado")

    if payload.estado_pago == "rechazado":
        motivo = (payload.motivo_rechazo or "").strip()
        if not motivo:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Indicá el motivo del rechazo para que el cliente pueda reenviar el comprobante.",
            )
        pedido.motivo_rechazo_pago = motivo
    else:
        pedido.motivo_rechazo_pago = None

    pedido.estado_pago = payload.estado_pago
    if payload.estado_pago in ("aprobado", "rechazado", "pago_en_local"):
        pedido.pago_verificado_por_id = operador.id
        pedido.pago_verificado_en = datetime.now(timezone.utc)
    else:
        pedido.pago_verificado_por_id = None
        pedido.pago_verificado_en = None

    db.commit()
    db.refresh(pedido)
    return {
        "message": "Estado de pago actualizado",
        "id": pedido.id,
        **_serializar_pago_pedido(pedido, tenant, incluir_diagnostico=True),
    }
