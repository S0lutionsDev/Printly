#!/usr/bin/env python3
"""
Script de migración de almacenamiento por tenant (F1.4).
Mueve los archivos existentes en storage/ a sus respectivas carpetas por tenant:
storage/t_<tenant_id>/<archivo> y actualiza path_storage en la base de datos.
Es idempotente y cuenta con modo --dry-run.
"""
import os
import sys
import shutil
import argparse
import logging
from sqlalchemy import select
from sqlalchemy.orm import Session

# Permitir ejecución directa como script
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.core.database import SessionLocal
from app.models.archivo import Archivo
from app.models.pedido import Pedido
from app.core.config import settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("migrar_storage")


def mover_archivos_por_tenant(db: Session, dry_run: bool = False) -> dict:
    storage_root = os.path.abspath(getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage")))
    logger.info(f"Iniciando escaneo de archivos en {storage_root} (dry_run={dry_run})...")

    archivos = db.query(Archivo).all()
    total = len(archivos)
    movidos = 0
    ya_en_tenant = 0
    faltantes = 0
    errores = 0

    for a in archivos:
        # Obtener tenant_id del archivo o del pedido asociado
        tenant_id = a.tenant_id
        if tenant_id is None:
            ped = db.query(Pedido).filter(Pedido.id == a.pedido_id).first()
            if ped:
                tenant_id = ped.tenant_id
                if not dry_run:
                    a.tenant_id = tenant_id

        if tenant_id is None:
            logger.warning(f"Archivo id={a.id} sin tenant_id ni pedido asociado. Omitiendo.")
            errores += 1
            continue

        target_dir = os.path.join(storage_root, f"t_{tenant_id}")
        current_path = os.path.abspath(a.path_storage) if a.path_storage else ""

        if not current_path or not os.path.exists(current_path):
            faltantes += 1
            continue

        # Verificar si ya está en la carpeta de su tenant
        if os.path.dirname(current_path) == target_dir:
            ya_en_tenant += 1
            continue

        filename = os.path.basename(current_path)
        new_path = os.path.join(target_dir, filename)

        logger.info(f"Mover: {current_path} -> {new_path}")
        if not dry_run:
            try:
                os.makedirs(target_dir, exist_ok=True)
                shutil.move(current_path, new_path)
                a.path_storage = new_path
                movidos += 1
            except Exception as e:
                logger.error(f"Error moviendo archivo id={a.id} ({current_path}): {e}")
                errores += 1
        else:
            movidos += 1

    if not dry_run:
        db.commit()

    resultado = {
        "total_archivos": total,
        "movidos": movidos,
        "ya_en_tenant": ya_en_tenant,
        "faltantes_fisicos": faltantes,
        "errores": errores,
        "dry_run": dry_run
    }
    logger.info(f"Migración finalizada: {resultado}")
    return resultado


def main():
    parser = argparse.ArgumentParser(description="Mover archivos a storage/t_<tenant_id>/")
    parser.add_argument("--dry-run", action="store_true", help="Simula los cambios sin mover archivos ni escribir en DB")
    args = parser.parse_args()

    db = SessionLocal()
    try:
        mover_archivos_por_tenant(db, dry_run=args.dry_run)
    finally:
        db.close()


if __name__ == "__main__":
    main()

