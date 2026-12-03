import hashlib
import os
import re
import uuid
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, List, Literal, Optional, Set

import aiofiles
from fastapi import HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, model_validator
from pypdf import PdfReader
from sqlalchemy.orm import Session

from app.core.config import settings
from app.services.uploads import CHUNK, TIPOS, borrar_archivos

PoliticaPago = Literal["solo_local", "transferencia_opcional", "transferencia_obligatoria"]
MAX_CUENTAS_COBRO = 15
MAX_MB_COMPROBANTE = 15


class CuentaCobroIn(BaseModel):
    id: Optional[str] = Field(None, max_length=50)
    etiqueta: str = Field(..., min_length=1, max_length=60)
    alias: str = Field(..., min_length=3, max_length=120)
    cbu_cvu: str = Field("", max_length=40)
    titular: str = Field("", max_length=100)
    instrucciones: str = Field("", max_length=200)
    sucursal_id: Optional[int] = None
    activo: bool = True
    principal: bool = False

    @model_validator(mode="after")
    def limpiar_campos(self):
        self.etiqueta = self.etiqueta.strip()
        self.alias = self.alias.strip()
        self.cbu_cvu = (self.cbu_cvu or "").strip()
        self.titular = (self.titular or "").strip()
        self.instrucciones = (self.instrucciones or "").strip()
        if not self.etiqueta:
            raise ValueError("La etiqueta de la cuenta no puede estar vacía.")
        if len(self.alias) < 3:
            raise ValueError("El alias debe tener al menos 3 caracteres.")
        return self


class CobrosConfigUpdateSchema(BaseModel):
    politica_pago: PoliticaPago = "solo_local"
    porcentaje_sena: int = Field(100, ge=10, le=100)
    cuentas_cobro: List[CuentaCobroIn] = Field(default_factory=list, max_length=MAX_CUENTAS_COBRO)


def _slug_cuenta(texto: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "_", (texto or "").lower()).strip("_")
    return s[:36] or "cuenta"


def normalizar_cuentas_cobro(
    cuentas: List[CuentaCobroIn],
    sucursales_validas: Optional[Set[int]] = None,
) -> List[Dict[str, Any]]:
    usados: Set[str] = set()
    resultado: List[Dict[str, Any]] = []
    hay_principal = False

    for c in cuentas:
        if c.sucursal_id is not None and sucursales_validas is not None:
            if c.sucursal_id not in sucursales_validas:
                raise HTTPException(status_code=400, detail=f"Sucursal inválida en la cuenta «{c.etiqueta}».")

        base_id = _slug_cuenta(c.id) if (c.id and c.id.strip()) else _slug_cuenta(f"{c.etiqueta}_{c.alias}")
        cid = base_id
        idx = 2
        while cid in usados:
            cid = f"{base_id}_{idx}"
            idx += 1
        usados.add(cid)

        es_principal = bool(c.principal) and bool(c.activo) and not hay_principal
        if es_principal:
            hay_principal = True

        resultado.append({
            "id": cid,
            "etiqueta": c.etiqueta,
            "alias": c.alias,
            "cbu_cvu": c.cbu_cvu,
            "titular": c.titular,
            "instrucciones": c.instrucciones,
            "sucursal_id": c.sucursal_id,
            "activo": bool(c.activo),
            "principal": es_principal,
        })

    # Si ninguna activa quedó principal, marcar la primera activa como principal
    if not hay_principal:
        for item in resultado:
            if item["activo"]:
                item["principal"] = True
                break
    return resultado


def cuentas_para_sucursal(tenant, sucursal_id: Optional[int] = None) -> List[Dict[str, Any]]:
    cuentas = getattr(tenant, "cuentas_cobro", None) or []
    activas = [
        c for c in cuentas
        if isinstance(c, dict)
        and c.get("activo", True)
        and (c.get("sucursal_id") is None or c.get("sucursal_id") == sucursal_id)
    ]
    activas.sort(
        key=lambda c: (
            0 if (sucursal_id is not None and c.get("sucursal_id") == sucursal_id) else 1,
            0 if c.get("principal") else 1,
        )
    )
    return activas


def calcular_monto_a_transferir(
    precio_estimado: Decimal,
    politica_pago: Optional[str],
    porcentaje_sena: Optional[int],
) -> Decimal:
    if politica_pago not in ("transferencia_opcional", "transferencia_obligatoria"):
        return Decimal("0.00")
    pct = Decimal(str(porcentaje_sena if porcentaje_sena is not None else 100))
    return (precio_estimado * pct / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


@dataclass
class ComprobanteGuardado:
    path: str
    nombre_original: str
    tamano_bytes: int
    sha256: str
    ext: str


def _analizar_texto_pdf(path: str, monto_esperado: Decimal, cuentas: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Extrae pistas de verificación automática desde un comprobante PDF (si contiene texto).
    Nunca lanza excepciones: es una ayuda visual para el operador del local.
    """
    info: Dict[str, Any] = {
        "tipo": "pdf",
        "texto_extraido": False,
        "monto_detectado_coincide": False,
        "alias_o_titular_detectado": None,
        "operacion_detectada": None,
    }
    try:
        reader = PdfReader(path)
        if reader.is_encrypted:
            return info
        partes = []
        for page in reader.pages[:3]:
            txt = page.extract_text() or ""
            if txt:
                partes.append(txt)
        texto = "\n".join(partes)
        if not texto.strip():
            return info

        info["texto_extraido"] = True
        norm = re.sub(r"\s+", " ", texto).lower()

        # Buscar variantes del monto esperado (ej: 1250, 1.250, 1.250,00, 1250.00)
        if monto_esperado > Decimal("0.00"):
            entero = int(monto_esperado)
            dec_str = f"{monto_esperado:.2f}"
            entero_puntos = f"{entero:,}".replace(",", ".")
            con_coma = dec_str.replace(".", ",")
            completo_es = f"{entero_puntos},{dec_str.split('.')[1]}"
            candidatos = {str(entero), entero_puntos, dec_str, con_coma, completo_es}
            if any(c in norm for c in candidatos):
                info["monto_detectado_coincide"] = True

        # Buscar alias, CBU/CVU o titular del comercio en el comprobante
        for cta in cuentas:
            for clave in (cta.get("alias"), cta.get("cbu_cvu"), cta.get("titular")):
                val = (clave or "").strip().lower()
                if len(val) >= 4 and val in norm:
                    info["alias_o_titular_detectado"] = clave.strip()
                    break
            if info["alias_o_titular_detectado"]:
                break

        # Buscar número de operación/comprobante largo
        m_op = re.search(r"(?:operaci[oó]n|comprobante|nro\.?|referencia|c[oó]digo)[^0-9a-z]{0,8}([0-9]{6,18})", norm)
        if m_op:
            info["operacion_detectada"] = m_op.group(1)
    except Exception:
        pass
    return info


async def guardar_comprobante_upload(upload: UploadFile, tenant_id: int) -> ComprobanteGuardado:
    nombre = os.path.basename(upload.filename or "comprobante")
    ext = os.path.splitext(nombre)[1].lower()
    if ext not in TIPOS:
        raise HTTPException(415, "Formato de comprobante no permitido. Subí una imagen (PNG/JPG) o PDF.")

    magic, _ = TIPOS[ext]
    storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    target_dir = os.path.join(storage_dir, f"t_{tenant_id}", "comprobantes")
    os.makedirs(target_dir, exist_ok=True)
    path = os.path.join(target_dir, f"{uuid.uuid4().hex}{ext}")

    limite_bytes = MAX_MB_COMPROBANTE * 1024 * 1024
    size = 0
    primero = True
    h = hashlib.sha256()

    try:
        async with aiofiles.open(path, "wb") as out:
            while chunk := await upload.read(CHUNK):
                if primero:
                    if not chunk.startswith(magic):
                        raise HTTPException(
                            415,
                            f"«{nombre}» no parece un archivo {ext[1:].upper()} válido."
                        )
                    primero = False
                size += len(chunk)
                if size > limite_bytes:
                    raise HTTPException(413, f"El comprobante supera el máximo de {MAX_MB_COMPROBANTE} MB.")
                h.update(chunk)
                await out.write(chunk)
        if size == 0:
            raise HTTPException(400, "El archivo de comprobante está vacío.")
    except BaseException:
        borrar_archivos([path])
        raise

    return ComprobanteGuardado(
        path=path,
        nombre_original=nombre,
        tamano_bytes=size,
        sha256=h.hexdigest(),
        ext=ext,
    )


async def analizar_comprobante(
    db: Session,
    *,
    pedido,
    tenant,
    guardado: ComprobanteGuardado,
) -> Dict[str, Any]:
    from app.models.pedido import Pedido

    cuentas = getattr(tenant, "cuentas_cobro", None) or []
    monto_obj = pedido.monto_a_transferir or pedido.precio_estimado or Decimal("0.00")

    if guardado.ext == ".pdf":
        meta = await run_in_threadpool(_analizar_texto_pdf, guardado.path, Decimal(str(monto_obj)), cuentas)
    else:
        meta = {
            "tipo": "imagen",
            "texto_extraido": False,
            "monto_detectado_coincide": False,
            "alias_o_titular_detectado": None,
            "operacion_detectada": None,
        }

    duplicado = (
        db.query(Pedido.codigo)
        .filter(
            Pedido.tenant_id == tenant.id,
            Pedido.id != pedido.id,
            Pedido.comprobante_sha256 == guardado.sha256,
        )
        .first()
    )
    meta["duplicado_de_codigo"] = duplicado.codigo if duplicado else None
    return meta
