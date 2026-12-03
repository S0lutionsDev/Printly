import os
import logging
from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session
from app.models.pedido import Pedido
from app.models.archivo import Archivo

logger = logging.getLogger("printly.cleanup")

def limpiar_archivos_expirados(
    db: Session, 
    dias_retencion_entregados: int = 2,
    dias_retencion_maxima: int = 7
) -> dict:
    """
    Rutina de limpieza y expiración de archivos (BUG-09, F-08, SEC-13).
    - Borra archivos de pedidos 'entregados' con más de `dias_retencion_entregados` días.
    - Borra archivos y pasa a 'expirado' cualquier pedido con más de `dias_retencion_maxima` días.
    - Elimina los archivos físicos de forma segura y actualiza el estado.
    """
    now = datetime.now(timezone.utc)
    limite_entregados = now - timedelta(days=dias_retencion_entregados)
    limite_maximo = now - timedelta(days=dias_retencion_maxima)

    # 1. Pedidos entregados antiguos
    pedidos_entregados = db.query(Pedido).filter(
        Pedido.estado == "entregado",
        Pedido.creado_en <= limite_entregados
    ).all()

    # 2. Pedidos no entregados que superaron la retención máxima
    pedidos_antiguos = db.query(Pedido).filter(
        Pedido.estado.notin_(["entregado", "cancelado"]),
        Pedido.creado_en <= limite_maximo
    ).all()

    for p in pedidos_antiguos:
        p.estado = "expirado"
        if not p.expira_en:
            p.expira_en = now

    todos_pedidos = list(set(pedidos_entregados + pedidos_antiguos))
    archivos_eliminados = 0
    bytes_liberados = 0

    for p in todos_pedidos:
        archivos = db.query(Archivo).filter(Archivo.pedido_id == p.id).all()
        for arch in archivos:
            if arch.path_storage and os.path.exists(arch.path_storage):
                try:
                    tamano = os.path.getsize(arch.path_storage)
                    os.remove(arch.path_storage)
                    bytes_liberados += tamano
                    archivos_eliminados += 1
                except OSError as e:
                    logger.warning(f"No se pudo eliminar archivo físico {arch.path_storage}: {e}")

        if getattr(p, "comprobante_path", None) and os.path.exists(p.comprobante_path):
            try:
                tamano_comp = os.path.getsize(p.comprobante_path)
                os.remove(p.comprobante_path)
                bytes_liberados += tamano_comp
                archivos_eliminados += 1
            except OSError as e:
                logger.warning(f"No se pudo eliminar comprobante físico {p.comprobante_path}: {e}")

    db.commit()

    resultado = {
        "pedidos_procesados": len(todos_pedidos),
        "archivos_eliminados": archivos_eliminados,
        "bytes_liberados": bytes_liberados
    }
    logger.info(f"Limpieza ejecutada: {resultado}")
    return resultado

if __name__ == "__main__":
    from app.core.database import SessionLocal
    db = SessionLocal()
    try:
        res = limpiar_archivos_expirados(db)
        print(f"Limpieza completada: {res}")
    finally:
        db.close()

