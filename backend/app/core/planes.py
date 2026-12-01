from typing import Any, Dict
from app.core.config import settings

# Definición de límites base por plan (F1.2)
PLANES: Dict[str, Dict[str, Any]] = {
    "inicial": dict(
        max_archivos_pedido=10,
        max_mb_archivo=25,
        max_mb_pedido=100,
        max_sucursales=1,
        max_operadores=2,
        cuota_storage_mb=2048,
    ),
    "pro": dict(
        max_archivos_pedido=20,
        max_mb_archivo=50,
        max_mb_pedido=200,
        max_sucursales=5,
        max_operadores=10,
        cuota_storage_mb=10240,
    ),
}


def limite(tenant: Any, campo: str) -> Any:
    """
    Devuelve el límite efectivo para un tenant según la jerarquía (F1.2):
    1. Sobrescritura individual en el Tenant (si no es NULL)
    2. Límite definido en el Plan del tenant ('inicial' por defecto)
    3. Default global o techo duro en `settings`
    """
    v = getattr(tenant, campo, None) if tenant is not None else None
    if v is not None:
        val = v
    else:
        plan_nombre = getattr(tenant, "plan", "inicial") or "inicial"
        plan_config = PLANES.get(plan_nombre, PLANES["inicial"])
        val = plan_config.get(campo)

    # Si en settings se configuró o monkeypatcheó un límite más estricto que el inicial estándar
    if campo == "max_mb_archivo" and getattr(settings, "MAX_MB_ARCHIVO", 25) < 25:
        return settings.MAX_MB_ARCHIVO
    if campo == "max_mb_pedido" and getattr(settings, "MAX_MB_PEDIDO", 100) < 100:
        return settings.MAX_MB_PEDIDO
    if campo == "max_archivos_pedido" and getattr(settings, "MAX_ARCHIVOS_POR_PEDIDO", 10) < 10:
        return settings.MAX_ARCHIVOS_POR_PEDIDO

    return val if val is not None else getattr(settings, campo.upper(), None)
