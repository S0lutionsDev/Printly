import math
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.api.dependencies import get_current_tenant, require_operador_o_admin
from app.models.pedido import Pedido
from app.models.archivo import Archivo
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.usuario import Usuario

router = APIRouter()

ESTADOS_CONOCIDOS = ["recibido", "en_cola", "imprimiendo", "listo", "entregado", "expirado", "cancelado"]

@router.get("", include_in_schema=False)
@router.get("/")
def get_stats(
    periodo: str = "hoy", # hoy, semana, mes, todos
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant),
    operador: Usuario = Depends(require_operador_o_admin)
):
    query = db.query(Pedido).filter(Pedido.tenant_id == tenant.id)
    
    # BUG-04: Usar huso horario configurado (America/Argentina/Buenos_Aires por defecto)
    try:
        tz = ZoneInfo(settings.DEFAULT_TIMEZONE)
    except Exception:
        tz = ZoneInfo("America/Argentina/Buenos_Aires")

    now_local = datetime.now(tz)
    if periodo == "hoy":
        start_local = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    elif periodo == "semana":
        start_local = now_local - timedelta(days=now_local.weekday())
        start_local = start_local.replace(hour=0, minute=0, second=0, microsecond=0)
    elif periodo == "mes":
        start_local = now_local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    else:
        start_local = None

    if start_local:
        start_utc = start_local.astimezone(timezone.utc)
        if db.bind and db.bind.dialect.name == "sqlite":
            query = query.filter(Pedido.creado_en >= start_utc.replace(tzinfo=None))
        else:
            query = query.filter(Pedido.creado_en >= start_utc)

    pedidos = query.all()

    por_estado = {estado: 0 for estado in ESTADOS_CONOCIDOS}
    por_sucursal = {}

    sucursales = db.query(Sucursal).filter(Sucursal.tenant_id == tenant.id).all()
    for s in sucursales:
        por_sucursal[s.nombre] = {
            "pedidos": 0, 
            "facturacion_estimada": Decimal("0.00"),
            "facturacion_cobrada": Decimal("0.00")
        }

    total_archivos_impresos = 0
    pedidos_listos = 0
    pedidos_entregados = 0
    pendientes = 0
    paginas_bn = 0
    paginas_color = 0
    total_hojas_fisicas = 0
    facturacion_estimada = Decimal("0.00")
    facturacion_cobrada = Decimal("0.00")
    facturacion_aprobada = Decimal("0.00")
    pagos_por_verificar = 0
    pagos_aprobados = 0

    ids = [p.id for p in pedidos]
    archivos_por_pedido = defaultdict(list)
    if ids:
        archivos_db = db.query(Archivo).filter(Archivo.pedido_id.in_(ids)).all()
        for a in archivos_db:
            archivos_por_pedido[a.pedido_id].append(a)

    for p in pedidos:
        archs = archivos_por_pedido[p.id]
        hojas_pedido = 0
        if archs:
            for a in archs:
                pags_unit = a.cantidad_paginas_detectada or 1
                cops = a.cantidad_copias or 1
                total_pags_archivo = pags_unit * cops
                if a.color:
                    paginas_color += total_pags_archivo
                else:
                    paginas_bn += total_pags_archivo
                
                hojas_por_copia = math.ceil(pags_unit / 2) if a.doble_faz else pags_unit
                hojas_pedido += hojas_por_copia * cops
        else:
            try:
                pags_unitarias = int(p.rango_paginas) if (p.rango_paginas and p.rango_paginas.isdigit()) else 1
            except (ValueError, TypeError):
                pags_unitarias = 1
            copias = p.cantidad_copias or 1
            total_pags_pedido = pags_unitarias * copias
            if p.color:
                paginas_color += total_pags_pedido
            else:
                paginas_bn += total_pags_pedido
            hojas_por_copia = math.ceil(pags_unitarias / 2) if p.doble_faz else pags_unitarias
            hojas_pedido = hojas_por_copia * copias

        # Contabilizar estado de forma segura sin KeyError
        estado_norm = p.estado.lower() if p.estado else "recibido"
        if estado_norm in por_estado:
            por_estado[estado_norm] += 1
        else:
            por_estado[estado_norm] = 1

        precio_p = Decimal(str(p.precio_estimado)) if p.precio_estimado is not None else Decimal("0.00")

        # Separar facturación estimada (no cancelados ni expirados) y facturación cobrada (entregados)
        if estado_norm not in ("cancelado", "expirado"):
            facturacion_estimada += precio_p
            estado_pago = getattr(p, "estado_pago", "pendiente")
            if estado_pago == "comprobante_enviado":
                pagos_por_verificar += 1
            elif estado_pago == "aprobado":
                pagos_aprobados += 1
                monto_apr = getattr(p, "monto_a_transferir", None)
                facturacion_aprobada += Decimal(str(monto_apr)) if monto_apr is not None else precio_p

        if estado_norm == "entregado":
            facturacion_cobrada += precio_p
            total_archivos_impresos += 1
            pedidos_entregados += 1
            total_hojas_fisicas += hojas_pedido
        elif estado_norm == "listo":
            total_archivos_impresos += 1
            pedidos_listos += 1
            total_hojas_fisicas += hojas_pedido
        elif estado_norm not in ("cancelado", "expirado"):
            pendientes += 1

        # Sucursal
        s_nombre = next((s.nombre for s in sucursales if s.id == p.sucursal_id), "Desconocida")
        if s_nombre not in por_sucursal:
            por_sucursal[s_nombre] = {
                "pedidos": 0, 
                "facturacion_estimada": Decimal("0.00"),
                "facturacion_cobrada": Decimal("0.00")
            }
        por_sucursal[s_nombre]["pedidos"] += 1
        if estado_norm not in ("cancelado", "expirado"):
            por_sucursal[s_nombre]["facturacion_estimada"] += precio_p
        if estado_norm == "entregado":
            por_sucursal[s_nombre]["facturacion_cobrada"] += precio_p

    chart_estados = [{"name": k.replace("_", " ").title(), "value": v} for k, v in por_estado.items() if v > 0]
    chart_sucursales = [
        {"name": k, "facturacion": float(v["facturacion_estimada"]), "cobrada": float(v["facturacion_cobrada"])} 
        for k, v in por_sucursal.items()
    ]
    
    return {
        "kpis": {
            "impresos": total_archivos_impresos,
            "pedidos_listos": pedidos_listos,
            "pedidos_entregados": pedidos_entregados,
            "pedidos_completados": total_archivos_impresos,
            "pendientes": pendientes,
            "facturacion": float(facturacion_estimada),
            "facturacion_estimada": float(facturacion_estimada),
            "facturacion_cobrada": float(facturacion_cobrada),
            "facturacion_aprobada": float(facturacion_aprobada),
            "pagos_por_verificar": pagos_por_verificar,
            "pagos_aprobados": pagos_aprobados,
            "paginas_bn": paginas_bn,
            "paginas_color": paginas_color,
            "total_paginas": paginas_bn + paginas_color,
            "total_hojas": total_hojas_fisicas
        },
        "charts": {
            "estados": chart_estados,
            "sucursales": chart_sucursales
        }
    }
