import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from app.core.config import settings
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.usuario import Usuario
from app.core.security import create_access_token
from app.main import app, seed_demo_data


def test_f0_production_subdomain_resolution_rejects_internal_host(monkeypatch, client, test_tenant):
    """
    T1 & F0.5: En ENVIRONMENT='production', Host: backend:8000 con header X-Tenant-Subdomain: demo
    debe devolver 404 y NO confiar en el header.
    """
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")
    monkeypatch.setattr(settings, "ALLOW_SUBDOMAIN_HEADER", False)

    res = client.get(
        "/api/tenant/info",
        headers={"Host": "backend:8000", "X-Tenant-Subdomain": "demo"}
    )
    assert res.status_code == 404
    assert "Tenant no encontrado" in res.json()["detail"]


def test_f0_production_subdomain_resolution_rejects_ip_host(monkeypatch, client, test_tenant):
    """
    T2 & F0.5: En ENVIRONMENT='production', Host: 192.168.1.10:8000 con header X-Tenant-Subdomain: demo
    debe devolver 404.
    """
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")
    monkeypatch.setattr(settings, "ALLOW_SUBDOMAIN_HEADER", False)

    res = client.get(
        "/api/tenant/info",
        headers={"Host": "192.168.1.10:8000", "X-Tenant-Subdomain": "demo"}
    )
    assert res.status_code == 404


def test_f0_production_host_based_resolution(monkeypatch, client, test_tenant):
    """
    T3 & F0.5: En ENVIRONMENT='production', Host: demo.printly.ar resuelve el tenant 'demo',
    ignorando cualquier header X-Tenant-Subdomain falso.
    """
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")
    monkeypatch.setattr(settings, "ALLOW_SUBDOMAIN_HEADER", False)

    res = client.get(
        "/api/tenant/info",
        headers={"Host": "demo.printly.ar", "X-Tenant-Subdomain": "otro-local"}
    )
    assert res.status_code == 200
    assert res.json()["subdominio"] == "demo"


def test_f0_production_root_domain_rejects_fallback(monkeypatch, client, test_tenant):
    """
    T5 & F0.5: En ENVIRONMENT='production', Host: printly.ar (raíz) no cae en demo; da 404.
    """
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")

    res = client.get(
        "/api/tenant/info",
        headers={"Host": "printly.ar"}
    )
    assert res.status_code == 404


def test_f0_reserved_subdomains_rejected(monkeypatch, client):
    """
    T6 & F0.5: Subdominios reservados (admin, www, api, superadmin) dan 404.
    """
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")

    for reservado in ["admin", "www", "api", "superadmin", "backups"]:
        res = client.get(
            "/api/tenant/info",
            headers={"Host": f"{reservado}.printly.ar"}
        )
        assert res.status_code == 404


def test_f0_suspended_and_deleted_tenant(client, db_session):
    """
    T4 & F0.2: Tenant suspendido da 503 con código tenant_suspendido;
    tenant inactivo o pendiente_borrado da 404.
    """
    tenant_susp = Tenant(
        subdominio="suspendido",
        nombre_negocio="Local Suspendido",
        activo=False
    )
    db_session.add(tenant_susp)

    tenant_borrado = Tenant(
        subdominio="borrado",
        nombre_negocio="Local Borrado",
        activo=False
    )
    # Si tiene estado
    if hasattr(tenant_borrado, "estado"):
        tenant_borrado.estado = "pendiente_borrado"
    db_session.add(tenant_borrado)
    db_session.commit()

    # Suspendido -> 503
    res_susp = client.get(
        "/api/tenant/info",
        headers={"X-Tenant-Subdomain": "suspendido"}
    )
    assert res_susp.status_code == 503
    assert res_susp.json()["detail"]["codigo"] == "tenant_suspendido"

    # Pendiente borrado (si aplica atributo) o si estado es pendiente_borrado
    if hasattr(tenant_borrado, "estado"):
        res_borrado = client.get(
            "/api/tenant/info",
            headers={"X-Tenant-Subdomain": "borrado"}
        )
        assert res_borrado.status_code == 404


def test_f0_user_token_blocked_if_tenant_suspended(client, db_session):
    """
    F0.2: get_current_user debe rechazar tokens cuyo tenant esté inactivo o suspendido.
    """
    tenant = Tenant(subdominio="cerrado", nombre_negocio="Cerrado", activo=False)
    db_session.add(tenant)
    db_session.commit()
    db_session.refresh(tenant)

    user = Usuario(
        tenant_id=tenant.id,
        nombre="Juan",
        email="juan@cerrado.ar",
        rol="operador",
        activo=True
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    token = create_access_token(data={"sub": str(user.id), "rol": user.rol, "tid": tenant.id})

    res = client.get(
        "/api/pedidos/",
        headers={
            "Authorization": f"Bearer {token}",
            "X-Tenant-Subdomain": "cerrado"
        }
    )
    # Debe ser rechazado porque el tenant está suspendido/inactivo
    assert res.status_code in (401, 503)


def test_f0_host_guard_rules(monkeypatch, client):
    """
    F0.3: GuardaDeHost.
    - ADMIN_HOST no sirve rutas de tenant (404)
    - Host de tenant no sirve rutas /api/superadmin (404)
    - /api/health funciona en ADMIN_HOST
    """
    monkeypatch.setattr(settings, "ADMIN_HOST", "admin.printly.ar")
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    # 1. ADMIN_HOST accediendo a ruta de tenant -> 404
    r1 = client.get("/api/pedidos/", headers={"Host": "admin.printly.ar"})
    assert r1.status_code == 404

    # 2. Host de tenant accediendo a /api/superadmin -> 404
    r2 = client.get("/api/superadmin/dashboard", headers={"Host": "demo.printly.ar"})
    assert r2.status_code == 404

    # 3. /api/health en ADMIN_HOST -> 200
    r3 = client.get("/api/health", headers={"Host": "admin.printly.ar"})
    assert r3.status_code == 200
    assert r3.json()["status"] == "ok"


def test_f0_demo_seed_does_not_run_in_production(monkeypatch):
    """
    F0.4: seed_demo_data no se ejecuta si ENVIRONMENT != 'development'.
    """
    called = False
    def fake_seed():
        nonlocal called
        called = True

    monkeypatch.setattr("app.main.seed_demo_data", fake_seed)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "ALLOW_SUBDOMAIN_HEADER", False)
    monkeypatch.setattr(settings, "ALLOW_TEST_TURNSTILE", True)
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")
    monkeypatch.setattr(settings, "ADMIN_HOST", "admin.printly.ar")

    from app.main import lifespan
    import asyncio
    async def run_lifespan():
        async with lifespan(app):
            pass
    asyncio.run(run_lifespan())

    assert called is False


def test_f0_env_example_secret_key_rejected_in_production():
    """
    SEC-03: La clave placeholder de .env.example no debe pasar validate_security() en producción.
    """
    from app.core.config import Settings
    s = Settings(
        ENVIRONMENT="production",
        SECRET_KEY="generate_a_random_32_byte_hex_string_using_openssl_rand_hex_32",
        ALLOW_SUBDOMAIN_HEADER=False,
        ALLOW_TEST_TURNSTILE=True,
    )
    with pytest.raises(RuntimeError, match="SECRET_KEY débil"):
        s.validate_security()
