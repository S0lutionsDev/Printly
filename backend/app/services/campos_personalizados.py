import re
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, List, Literal, Optional, Tuple
from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator

TipoCampo = Literal["select", "checkbox", "text"]
ModoPrecio = Literal["sin_cargo", "por_pagina", "por_copia", "por_archivo", "multiplicador"]

MAX_CAMPOS_POR_TENANT = 20
MAX_OPCIONES_POR_CAMPO = 20


def _slugify_id(nombre: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", (nombre or "").strip().lower()).strip("_")
    return slug[:40] or "campo"


def _to_decimal(val: Any, default: Decimal = Decimal("0.00")) -> Decimal:
    if val is None or val == "":
        return default
    if isinstance(val, Decimal):
        return val
    return Decimal(str(val))


def _as_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        return val.strip().lower() in ("true", "1", "si", "sí", "on", "yes")
    return False


class OpcionCampoIn(BaseModel):
    valor: str = Field(..., min_length=1, max_length=60)
    precio: Decimal = Field(Decimal("0.00"), ge=Decimal("0.00"), le=Decimal("1000000.00"))


class CampoPersonalizadoIn(BaseModel):
    id: Optional[str] = Field(None, max_length=50)
    nombre: str = Field(..., min_length=1, max_length=60)
    tipo: TipoCampo = "select"
    modo_precio: ModoPrecio = "por_pagina"
    precio: Decimal = Field(Decimal("0.00"), ge=Decimal("0.00"), le=Decimal("1000000.00"))
    obligatorio: bool = False
    obligatorio_si_color: bool = False
    activo: bool = True
    placeholder: str = Field("", max_length=100)
    opciones: List[OpcionCampoIn] = Field(default_factory=list, max_length=MAX_OPCIONES_POR_CAMPO)

    @model_validator(mode="after")
    def validar_consistencia(self):
        self.nombre = self.nombre.strip()
        if not self.nombre:
            raise ValueError("El nombre del campo no puede estar vacío.")

        self.placeholder = (self.placeholder or "").strip()

        if self.tipo == "select":
            if not self.opciones:
                raise ValueError(f"El campo de lista «{self.nombre}» debe tener al menos una opción.")
            vistos = set()
            limpias = []
            for op in self.opciones:
                val = op.valor.strip()
                if not val:
                    raise ValueError(f"Las opciones de «{self.nombre}» no pueden estar vacías.")
                key = val.lower()
                if key in vistos:
                    raise ValueError(f"Opción duplicada «{val}» en «{self.nombre}».")
                vistos.add(key)
                if self.modo_precio == "multiplicador" and (op.precio < Decimal("0.10") or op.precio > Decimal("20.00")):
                    raise ValueError(f"El multiplicador de «{val}» debe estar entre 0.10 y 20.00.")
                limpias.append(OpcionCampoIn(valor=val, precio=op.precio))
            self.opciones = limpias
        else:
            if self.modo_precio == "multiplicador" and self.precio != Decimal("0.00"):
                if self.precio < Decimal("0.10") or self.precio > Decimal("20.00"):
                    raise ValueError(f"El multiplicador de «{self.nombre}» debe estar entre 0.10 y 20.00.")
        return self


class CamposPersonalizadosUpdateSchema(BaseModel):
    campos: List[CampoPersonalizadoIn] = Field(default_factory=list, max_length=MAX_CAMPOS_POR_TENANT)


def normalizar_campos_para_guardar(campos: List[CampoPersonalizadoIn]) -> List[Dict[str, Any]]:
    """
    Convierte los campos validados en una lista JSON serializable con IDs únicos por comercio.
    """
    usados = set()
    resultado: List[Dict[str, Any]] = []
    for c in campos:
        base_id = _slugify_id(c.id) if (c.id and c.id.strip()) else _slugify_id(c.nombre)
        cid = base_id
        idx = 2
        while cid in usados:
            cid = f"{base_id}_{idx}"
            idx += 1
        usados.add(cid)

        resultado.append({
            "id": cid,
            "nombre": c.nombre,
            "tipo": c.tipo,
            "modo_precio": c.modo_precio,
            "precio": float(c.precio),
            "obligatorio": bool(c.obligatorio),
            "obligatorio_si_color": bool(c.obligatorio_si_color),
            "activo": bool(c.activo),
            "placeholder": c.placeholder,
            "opciones": [
                {"valor": op.valor, "precio": float(op.precio)}
                for op in (c.opciones if c.tipo == "select" else [])
            ],
        })
    return resultado


def calcular_con_opciones_extra(
    campos_tenant: Optional[List[Dict[str, Any]]],
    raw_opciones: Optional[Dict[str, Any]],
    *,
    base_subtotal: Decimal,
    paginas: int,
    copias: int,
    es_color: bool = False,
    ignorar_faltantes: bool = False,
) -> Tuple[Decimal, List[Dict[str, Any]]]:
    """
    Valida las opciones personalizadas enviadas para un archivo y calcula:
    - subtotal final (Decimal cuantizado a 0.01)
    - snapshot legible de opciones aplicadas para guardar en Archivo.opciones_extra
    """
    campos = [c for c in (campos_tenant or []) if c.get("activo", True)]
    if not campos:
        return base_subtotal.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), []

    raw = raw_opciones if isinstance(raw_opciones, dict) else {}
    subtotal_actual = base_subtotal
    seleccionadas: List[Tuple[Dict[str, Any], Any, Decimal]] = []

    for campo in campos:
        cid = campo.get("id")
        nombre = campo.get("nombre", cid)
        tipo = campo.get("tipo", "select")
        modo = campo.get("modo_precio", "sin_cargo")
        obligatorio = bool(campo.get("obligatorio", False)) or (
            es_color and bool(campo.get("obligatorio_si_color", False))
        )
        val = raw.get(cid)

        if tipo == "select":
            if val is None or str(val).strip() == "":
                if obligatorio and not ignorar_faltantes:
                    raise HTTPException(status_code=422, detail=f"Seleccioná una opción para «{nombre}».")
                continue
            val_str = str(val).strip()
            opciones = campo.get("opciones") or []
            match = next((o for o in opciones if o.get("valor") == val_str), None)
            if not match:
                if ignorar_faltantes:
                    continue
                raise HTTPException(status_code=422, detail=f"Opción inválida para «{nombre}».")
            precio_cfg = _to_decimal(match.get("precio"), Decimal("0.00"))
            seleccionadas.append((campo, val_str, precio_cfg))

        elif tipo == "checkbox":
            checked = _as_bool(val)
            if not checked:
                if obligatorio and not ignorar_faltantes:
                    raise HTTPException(status_code=422, detail=f"El campo «{nombre}» es obligatorio.")
                continue
            precio_cfg = _to_decimal(campo.get("precio"), Decimal("0.00"))
            seleccionadas.append((campo, True, precio_cfg))

        elif tipo == "text":
            txt = str(val).strip()[:120] if val is not None else ""
            if not txt:
                if obligatorio and not ignorar_faltantes:
                    raise HTTPException(status_code=422, detail=f"Completá el campo «{nombre}».")
                continue
            precio_cfg = _to_decimal(campo.get("precio"), Decimal("0.00"))
            seleccionadas.append((campo, txt, precio_cfg))

    snapshot: List[Dict[str, Any]] = []
    # Aplicar primero multiplicadores sobre el subtotal base, luego cargos fijos/por página/por copia
    for campo, valor_resuelto, precio_cfg in seleccionadas:
        modo = campo.get("modo_precio", "sin_cargo")
        if modo == "multiplicador" and precio_cfg > Decimal("0.00"):
            antes = subtotal_actual
            subtotal_actual = subtotal_actual * precio_cfg
            cargo = (subtotal_actual - antes).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            snapshot.append({
                "id": campo.get("id"),
                "nombre": campo.get("nombre"),
                "tipo": campo.get("tipo"),
                "valor": valor_resuelto,
                "modo_precio": modo,
                "precio_unitario": float(precio_cfg),
                "cargo_total": float(cargo),
            })

    cargos_adicionales = Decimal("0.00")
    for campo, valor_resuelto, precio_cfg in seleccionadas:
        modo = campo.get("modo_precio", "sin_cargo")
        if modo == "multiplicador":
            continue
        if modo == "por_pagina":
            cargo = precio_cfg * Decimal(paginas) * Decimal(copias)
        elif modo == "por_copia":
            cargo = precio_cfg * Decimal(copias)
        elif modo == "por_archivo":
            cargo = precio_cfg
        else:
            cargo = Decimal("0.00")

        cargo_q = cargo.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        cargos_adicionales += cargo_q
        snapshot.append({
            "id": campo.get("id"),
            "nombre": campo.get("nombre"),
            "tipo": campo.get("tipo"),
            "valor": valor_resuelto,
            "modo_precio": modo,
            "precio_unitario": float(precio_cfg),
            "cargo_total": float(cargo_q),
        })

    total_final = (subtotal_actual + cargos_adicionales).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return total_final, snapshot
