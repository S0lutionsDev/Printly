import secrets
from decimal import Decimal
from typing import Any, Dict, Literal, Optional, List, Tuple

from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.archivo import Archivo
from app.models.pedido import Pedido
from app.models.precios import PreciosConfig
from app.services.campos_personalizados import calcular_con_opciones_extra
from app.services.counter import generar_codigo_pedido
from app.services.pricing import calcular_precio_con_config
from app.services.uploads import ArchivoGuardado, borrar_archivos

TamanoPapel = Literal["A4", "A3", "Oficio"]


class ItemConfig(BaseModel):
    color: bool = False
    doble_faz: bool = False
    tamano: TamanoPapel = "A4"
    copias: int = Field(1, ge=1, le=settings.MAX_COPIAS_ITEM)
    opciones: Dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def handle_aliases(cls, values):
        if isinstance(values, dict) and "dobleFaz" in values and "doble_faz" not in values:
            values["doble_faz"] = values["dobleFaz"]
        return values


def evaluar_subtotales_y_opciones(
    db: Session,
    tenant,
    cfgs: List[ItemConfig],
    paginas: List[int],
    *,
    ignorar_faltantes: bool = False,
) -> Tuple[List[Decimal], List[List[Dict[str, Any]]]]:
    pc = (db.query(PreciosConfig).filter(PreciosConfig.tenant_id == tenant.id)
            .order_by(PreciosConfig.id).first())
    campos_tenant = getattr(tenant, "campos_personalizados", None) or []
    subtotales: List[Decimal] = []
    snapshots: List[List[Dict[str, Any]]] = []
    for c, p in zip(cfgs, paginas):
        base = calcular_precio_con_config(pc, c.color, c.tamano, p, c.copias, c.doble_faz)
        total_item, snap = calcular_con_opciones_extra(
            campos_tenant,
            c.opciones,
            base_subtotal=base,
            paginas=p,
            copias=c.copias,
            ignorar_faltantes=ignorar_faltantes,
        )
        subtotales.append(total_item)
        snapshots.append(snap)
    return subtotales, snapshots


def calcular_subtotales(db: Session, tenant_id: int, cfgs: List[ItemConfig],
                        paginas: List[int]) -> List[Decimal]:
    pc = (db.query(PreciosConfig).filter(PreciosConfig.tenant_id == tenant_id)
            .order_by(PreciosConfig.id).first())
    return [calcular_precio_con_config(pc, c.color, c.tamano, p, c.copias, c.doble_faz)
            for c, p in zip(cfgs, paginas)]


def crear_pedido(db: Session, *, tenant, sucursal, cfgs: List[ItemConfig],
                 archivos: List[ArchivoGuardado], descripcion: str,
                 contacto_nombre: Optional[str] = None, contacto: Optional[str] = None,
                 usuario=None, ignorar_faltantes: bool = False) -> Pedido:
    try:
        subtotales, snapshots = evaluar_subtotales_y_opciones(
            db,
            tenant,
            cfgs,
            [a.paginas for a in archivos],
            ignorar_faltantes=ignorar_faltantes,
        )
    except Exception:
        borrar_archivos(archivos)
        raise

    total = sum(subtotales, Decimal("0.00"))
    tamanos = {c.tamano for c in cfgs}
    try:
        codigo = generar_codigo_pedido(db, tenant.id)     # lock corto: justo antes del commit (BUG-02)
        pedido = Pedido(
            tenant_id=tenant.id, sucursal_id=sucursal.id,
            usuario_id=usuario.id if usuario else None,
            codigo=codigo, token_seguimiento=secrets.token_urlsafe(12),
            contacto_invitado_nombre=contacto_nombre, contacto_invitado_mail_o_tel=contacto,
            descripcion_trabajo=descripcion, estado="recibido",
            precio_estimado=total,
            # resumen deprecado (D7)
            cantidad_copias=sum(c.copias for c in cfgs),
            rango_paginas=str(sum(a.paginas for a in archivos)),
            color=any(c.color for c in cfgs),
            tamano_papel=tamanos.pop() if len(tamanos) == 1 else "Mixto",
            doble_faz=all(c.doble_faz for c in cfgs),
        )
        db.add(pedido)
        db.flush()
        for i, (c, a, sub, snap) in enumerate(zip(cfgs, archivos, subtotales, snapshots)):
            db.add(Archivo(
                tenant_id=tenant.id,
                pedido_id=pedido.id, orden=i, path_storage=a.path,
                nombre_original=a.nombre_original, tamano_bytes=a.tamano_bytes,
                cantidad_paginas_detectada=a.paginas, cantidad_copias=c.copias,
                color=c.color, tamano_papel=c.tamano, doble_faz=c.doble_faz,
                precio_subtotal=sub,
                opciones_extra=snap or None,
            ))
        db.commit()                                        # UN solo commit (BUG-01)
    except Exception:
        db.rollback()
        borrar_archivos(archivos)
        raise
    db.refresh(pedido)
    return pedido


def respuesta_creacion(pedido: Pedido, db: Session) -> dict:
    items = (db.query(Archivo).filter(Archivo.pedido_id == pedido.id)
               .order_by(Archivo.orden).all())
    return {
        "id": pedido.id, "codigo": pedido.codigo,
        "token_seguimiento": pedido.token_seguimiento,
        "precio_estimado": float(pedido.precio_estimado),
        "archivos": [{"id": a.id, "nombre": a.nombre_original,
                      "paginas": a.cantidad_paginas_detectada, "copias": a.cantidad_copias,
                      "subtotal": float(a.precio_subtotal or 0),
                      "opciones": a.opciones_extra or []} for a in items],
    }
