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
from app.services.pagos import calcular_monto_a_transferir, cuentas_para_sucursal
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
            es_color=bool(c.color),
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
                 usuario=None, ignorar_faltantes: bool = False,
                 extra_subtotal: Decimal = Decimal("0.00"),
                 extra_paginas: int = 0,
                 extra_copias: int = 0,
                 extra_cfg: Optional[ItemConfig] = None) -> Pedido:
    try:
        if cfgs and archivos:
            subtotales, snapshots = evaluar_subtotales_y_opciones(
                db,
                tenant,
                cfgs,
                [a.paginas for a in archivos],
                ignorar_faltantes=ignorar_faltantes,
            )
        else:
            subtotales, snapshots = [], []
    except Exception:
        borrar_archivos(archivos)
        raise

    total = sum(subtotales, Decimal("0.00")) + (extra_subtotal or Decimal("0.00"))
    politica_pago = getattr(tenant, "politica_pago", "solo_local") or "solo_local"
    porcentaje_sena = getattr(tenant, "porcentaje_sena", 100) or 100
    monto_transferencia = calcular_monto_a_transferir(total, politica_pago, porcentaje_sena)
    estado_pago_inicial = "pago_en_local" if politica_pago == "solo_local" else "pendiente"
    all_cfgs = list(cfgs) + ([extra_cfg] if extra_cfg else [])
    tamanos = {c.tamano for c in all_cfgs} if all_cfgs else {"A4"}
    try:
        codigo = generar_codigo_pedido(db, tenant.id)     # lock corto: justo antes del commit (BUG-02)
        pedido = Pedido(
            tenant_id=tenant.id, sucursal_id=sucursal.id,
            usuario_id=usuario.id if usuario else None,
            codigo=codigo, token_seguimiento=secrets.token_urlsafe(12),
            contacto_invitado_nombre=contacto_nombre, contacto_invitado_mail_o_tel=contacto,
            descripcion_trabajo=descripcion, estado="recibido",
            precio_estimado=total,
            estado_pago=estado_pago_inicial,
            monto_a_transferir=monto_transferencia if monto_transferencia > Decimal("0.00") else total,
            # resumen deprecado (D7)
            cantidad_copias=sum(c.copias for c in cfgs) + extra_copias,
            rango_paginas=str(sum(a.paginas for a in archivos) + extra_paginas),
            color=any(c.color for c in all_cfgs),
            tamano_papel=tamanos.pop() if len(tamanos) == 1 else "Mixto",
            doble_faz=all(c.doble_faz for c in all_cfgs) if all_cfgs else False,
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


def respuesta_creacion(pedido: Pedido, db: Session, tenant=None) -> dict:
    from app.models.tenant import Tenant
    if tenant is None:
        tenant = db.query(Tenant).filter(Tenant.id == pedido.tenant_id).first()

    items = (db.query(Archivo).filter(Archivo.pedido_id == pedido.id)
               .order_by(Archivo.orden).all())
    cuentas = cuentas_para_sucursal(tenant, pedido.sucursal_id) if tenant else []
    politica_pago = getattr(tenant, "politica_pago", "solo_local") if tenant else "solo_local"
    porcentaje_sena = getattr(tenant, "porcentaje_sena", 100) if tenant else 100
    whatsapp_contacto = getattr(tenant, "whatsapp_contacto", None) if tenant else None

    return {
        "id": pedido.id, "codigo": pedido.codigo,
        "token_seguimiento": pedido.token_seguimiento,
        "precio_estimado": float(pedido.precio_estimado),
        "monto_a_transferir": float(pedido.monto_a_transferir if pedido.monto_a_transferir is not None else pedido.precio_estimado or 0),
        "estado_pago": getattr(pedido, "estado_pago", "pendiente"),
        "politica_pago": politica_pago,
        "porcentaje_sena": porcentaje_sena,
        "cuentas_cobro": cuentas,
        "whatsapp_contacto": whatsapp_contacto,
        "archivos": [{"id": a.id, "nombre": a.nombre_original,
                      "paginas": a.cantidad_paginas_detectada, "copias": a.cantidad_copias,
                      "subtotal": float(a.precio_subtotal or 0),
                      "opciones": a.opciones_extra or []} for a in items],
    }
