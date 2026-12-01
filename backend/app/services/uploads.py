import os
import uuid
from dataclasses import dataclass
from typing import List, Optional

import aiofiles
from fastapi import HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from pypdf import PdfReader

from app.core.config import settings

CHUNK = 1024 * 1024
TIPOS = {                        # extensión → (magic bytes, mime)
    ".pdf":  (b"%PDF-", "application/pdf"),
    ".png":  (b"\x89PNG\r\n\x1a\n", "image/png"),
    ".jpg":  (b"\xff\xd8\xff", "image/jpeg"),
    ".jpeg": (b"\xff\xd8\xff", "image/jpeg"),
}


@dataclass
class ArchivoGuardado:
    path: str
    nombre_original: str
    tamano_bytes: int
    mime: str
    paginas: int


def borrar_archivos(archivos) -> None:
    dirs_to_check = set()
    for a in archivos:
        try:
            p = a.path if hasattr(a, "path") else a
            if p and os.path.exists(p):
                os.remove(p)
                dirs_to_check.add(os.path.dirname(p))
        except OSError:
            pass

    for d in dirs_to_check:
        try:
            if os.path.basename(d).startswith("t_") and os.path.exists(d) and not os.listdir(d):
                os.rmdir(d)
        except OSError:
            pass


def _contar_paginas(path: str, ext: str) -> int:
    if ext != ".pdf":
        return 1
    try:
        reader = PdfReader(path)
        if reader.is_encrypted:
            raise HTTPException(422, "El PDF está protegido con contraseña. Subilo sin protección.")
        n = len(reader.pages)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422, "No pudimos leer el PDF. Revisá que no esté dañado.")
    if n < 1:
        raise HTTPException(422, "El PDF no tiene páginas.")
    if n > settings.MAX_PAGINAS_ARCHIVO:
        raise HTTPException(413, f"El PDF supera el máximo de {settings.MAX_PAGINAS_ARCHIVO} páginas.")
    return n


async def guardar_archivo(
    upload: UploadFile,
    tenant_id: Optional[int] = None,
    max_mb_archivo: Optional[int] = None
) -> ArchivoGuardado:
    """
    Guarda un archivo de forma segura.
    Si se especifica tenant_id (F1.4), se almacena en storage/t_<tenant_id>/<uuid>.<ext>.
    """
    nombre = os.path.basename(upload.filename or "archivo")
    ext = os.path.splitext(nombre)[1].lower()
    if ext not in TIPOS:
        raise HTTPException(415, "Tipo de archivo no permitido. Subí PDF, PNG o JPG.")
    magic, mime = TIPOS[ext]

    storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    if tenant_id is not None:
        target_dir = os.path.join(storage_dir, f"t_{tenant_id}")
    else:
        target_dir = storage_dir
    os.makedirs(target_dir, exist_ok=True)
    path = os.path.join(target_dir, f"{uuid.uuid4().hex}{ext}")   # la extensión sale de la whitelist

    max_mb = max_mb_archivo if max_mb_archivo is not None else settings.MAX_MB_ARCHIVO
    limite = max_mb * 1024 * 1024
    size, primero = 0, True
    try:
        async with aiofiles.open(path, "wb") as out:
            while chunk := await upload.read(CHUNK):
                if primero:
                    if not chunk.startswith(magic):
                        raise HTTPException(415, f"«{nombre}» no parece un archivo {ext[1:].upper()} válido. El contenido del archivo no coincide con su formato declarado (SEC-01).")
                    primero = False
                size += len(chunk)
                if size > limite:
                    raise HTTPException(413, f"«{nombre}» supera el máximo de {max_mb} MB.")
                await out.write(chunk)
        if size == 0:
            raise HTTPException(400, f"«{nombre}» está vacío.")
        paginas = await run_in_threadpool(_contar_paginas, path, ext)
    except BaseException:
        borrar_archivos([path])
        raise
    return ArchivoGuardado(path, nombre, size, mime, paginas)


async def guardar_lote(
    uploads: List[UploadFile],
    tenant_id: Optional[int] = None,
    max_archivos: Optional[int] = None,
    max_mb_archivo: Optional[int] = None,
    max_mb_pedido: Optional[int] = None
) -> List[ArchivoGuardado]:
    """
    Guarda un conjunto de archivos aplicando límites del tenant o del plan (F1.2).
    """
    if not uploads:
        raise HTTPException(400, "Subí al menos un archivo.")
    limite_archivos = max_archivos if max_archivos is not None else settings.MAX_ARCHIVOS_POR_PEDIDO
    if len(uploads) > limite_archivos:
        raise HTTPException(413, f"Máximo {limite_archivos} archivos por pedido.")

    limite_total_mb = max_mb_pedido if max_mb_pedido is not None else settings.MAX_MB_PEDIDO
    guardados, total = [], 0
    try:
        for up in uploads:
            g = await guardar_archivo(up, tenant_id=tenant_id, max_mb_archivo=max_mb_archivo)
            guardados.append(g)
            total += g.tamano_bytes
            if total > limite_total_mb * 1024 * 1024:
                raise HTTPException(413, f"El pedido supera el máximo de {limite_total_mb} MB en total.")
    except BaseException:
        borrar_archivos(guardados)
        raise
    return guardados
