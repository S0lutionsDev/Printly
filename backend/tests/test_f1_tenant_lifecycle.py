import os
import io
import pytest
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.planes import PLANES, limite
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.usuario import Usuario
from app.models.archivo import Archivo
from app.models.pedido import Pedido
from app.models.sesion import SesionVerificacion
from app.services.tenants_service import (
    validar_subdominio,
    provisionar_tenant,
    RESERVADOS,
    _sha256
)
from scripts.mover_storage_por_tenant import mover_archivos_por_tenant
from tests.conftest import make_pdf


def test_f1_validar_subdominio_rules(db_session, test_tenant):
    """
    F1.3: Validación estricta de subdominio.
    """
    # Inválidos por regex
    for sub_invalido in ["ab", "a" * 33, "-inicio", "fin-", "con_guionbajo", "con esp", "con.punto", "@sign"]:
        with pytest.raises(ValueError, match="Formato inválido"):
            validar_subdominio(db_session, sub_invalido)

    # Mayúsculas se normalizan a minúsculas
    assert validar_subdominio(db_session, "  MAYUS  ") == "mayus"

    # Reservados
    for res in ["admin", "superadmin", "www", "api", "backups"]:
        with pytest.raises(ValueError, match="reservado"):
            validar_subdominio(db_session, res)

    # Duplicado
    with pytest.raises(ValueError, match="ya existe"):
        validar_subdominio(db_session, "demo")

    # Válido
    assert validar_subdominio(db_session, "copisteria-centro") == "copisteria-centro"


def test_f1_subdominio_retencion(db_session):
    """
    F1.3: Subdominio retenido tras un cambio de nombre no puede ser tomado.
    """
    t = Tenant(
        subdominio="nuevo-nombre",
        nombre_negocio="Nuevo Negocio",
        subdominio_anterior="viejo-nombre",
        subdominio_anterior_hasta=datetime.now(timezone.utc) + timedelta(days=30)
    )
    db_session.add(t)
    db_session.commit()

    with pytest.raises(ValueError, match="retenido temporalmente"):
        validar_subdominio(db_session, "viejo-nombre")


def test_f1_provisionamiento_atomico(db_session):
    """
    F1.3: Alta atómica de un nuevo tenant con sucursal, contador, precios, admin y token de activación.
    """
    tenant, enlace = provisionar_tenant(
        db_session,
        subdominio="imprenta-norte",
        nombre_negocio="Imprenta Norte",
        plan="pro",
        admin_email="dueno@norte.ar",
        admin_nombre="Carlos Norte",
        actor_id=1
    )

    assert tenant.id is not None
    assert tenant.subdominio == "imprenta-norte"
    assert tenant.plan == "pro"
    assert tenant.estado == "activo"
    assert "/activar/" in enlace

    # Verificar sucursal y admin
    suc = db_session.query(Sucursal).filter(Sucursal.tenant_id == tenant.id).first()
    assert suc is not None
    assert suc.nombre == "Casa Central"

    admin = db_session.query(Usuario).filter(Usuario.tenant_id == tenant.id, Usuario.email == "dueno@norte.ar").first()
    assert admin is not None
    assert admin.rol == "admin"
    assert admin.password_hash is None # Nace sin contraseña conocida

    # Verificar token de activación en base
    sesion_act = db_session.query(SesionVerificacion).filter(
        SesionVerificacion.tenant_id == tenant.id,
        SesionVerificacion.tipo == "activacion_admin"
    ).first()
    assert sesion_act is not None
    assert sesion_act.usado is False

    # Verificar carpeta de storage por tenant (F1.4)
    storage_root = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
    assert os.path.exists(os.path.join(storage_root, f"t_{tenant.id}"))


def test_f1_provisionamiento_rollback_si_falla(db_session, monkeypatch):
    """
    F1.5: Atomicidad: si falla la creación del admin, no queda nada del tenant en la base.
    """
    def broken_flush(*args, **kwargs):
        raise RuntimeError("Fallo forzado en base de datos")

    # Intentar provisionar y forzar fallo
    with pytest.raises(RuntimeError):
        # Simular fallo en db.add_all o db.flush
        monkeypatch.setattr(db_session, "flush", broken_flush)
        provisionar_tenant(
            db_session,
            subdominio="fallido-local",
            nombre_negocio="Fallido",
            admin_email="fallido@local.ar",
            admin_nombre="Fallido"
        )

    # Verificar que el tenant no existe
    assert db_session.query(Tenant).filter(Tenant.subdominio == "fallido-local").first() is None


def test_f1_activacion_cuenta_admin(client, db_session):
    """
    F1.3: Activación de cuenta por token de un solo uso.
    """
    tenant, enlace = provisionar_tenant(
        db_session,
        subdominio="activacion-test",
        nombre_negocio="Activación Test",
        admin_email="admin@act.ar",
        admin_nombre="Admin Act"
    )
    raw_token = enlace.split("/activar/")[1]

    # 1. Contraseña débil -> rechazada
    r_debil = client.post(
        "/api/auth/activar",
        json={"token": raw_token, "password": "password"},
        headers={"X-Tenant-Subdomain": "activacion-test"}
    )
    assert r_debil.status_code == 400
    assert "insegura" in r_debil.json()["detail"]

    # 2. Contraseña válida -> éxito
    r_ok = client.post(
        "/api/auth/activar",
        json={"token": raw_token, "password": "MiClaveSegura123!"},
        headers={"X-Tenant-Subdomain": "activacion-test"}
    )
    assert r_ok.status_code == 200
    assert "Cuenta activada exitosamente" in r_ok.json()["message"]

    # Verificar que el admin ahora tiene hash y sesión marcada como usada
    admin = db_session.query(Usuario).filter(Usuario.tenant_id == tenant.id, Usuario.email == "admin@act.ar").first()
    assert admin.password_hash is not None

    # 3. Reuso de token -> rechazado
    r_reuso = client.post(
        "/api/auth/activar",
        json={"token": raw_token, "password": "OtraClaveSegura123!"},
        headers={"X-Tenant-Subdomain": "activacion-test"}
    )
    assert r_reuso.status_code == 400
    assert "inválido o ya ha sido utilizado" in r_reuso.json()["detail"]


def test_f1_planes_y_limites():
    """
    F1.2: Resolución de límites por tenant > plan > default global.
    """
    t_inicial = Tenant(subdominio="t-ini", nombre_negocio="T Ini", plan="inicial")
    t_pro = Tenant(subdominio="t-pro", nombre_negocio="T Pro", plan="pro")
    t_custom = Tenant(
        subdominio="t-custom",
        nombre_negocio="T Custom",
        plan="inicial",
        max_archivos_pedido=50
    )

    # Inicial
    assert limite(t_inicial, "max_archivos_pedido") == 10
    assert limite(t_inicial, "max_mb_archivo") == 25

    # Pro
    assert limite(t_pro, "max_archivos_pedido") == 20
    assert limite(t_pro, "max_mb_archivo") == 50

    # Sobrescritura tenant
    assert limite(t_custom, "max_archivos_pedido") == 50
    assert limite(t_custom, "max_mb_archivo") == 25 # cae al plan


def test_f1_storage_por_tenant_en_subida(client, db_session, test_tenant):
    """
    F1.4: Subida de archivo se guarda en storage/t_<tenant_id>/ y guarda tenant_id en Archivo.
    """
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    pdf = io.BytesIO(make_pdf(1))

    res = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Tester F1",
            "copias": 1,
            "tamano": "A4",
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok"
        },
        files={"archivos": ("doc_f1.pdf", pdf, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert res.status_code == 200

    archivo_db = db_session.query(Archivo).filter(Archivo.nombre_original == "doc_f1.pdf").first()
    assert archivo_db is not None
    assert archivo_db.tenant_id == test_tenant.id
    # La ruta física debe contener la carpeta t_<tenant_id>
    expected_part = f"t_{test_tenant.id}"
    assert expected_part in archivo_db.path_storage
    assert os.path.exists(archivo_db.path_storage)


def test_f1_mover_storage_por_tenant_script(db_session, test_tenant, tmp_path):
    """
    F1.4: Script de migración de almacenamiento mueve archivos viejos a carpetas por tenant.
    """
    storage_root = os.path.abspath(getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage")))
    os.makedirs(storage_root, exist_ok=True)

    # Crear archivo físico plano en storage/
    old_file_path = os.path.join(storage_root, "legacy_file.pdf")
    with open(old_file_path, "wb") as f:
        f.write(b"%PDF-1.4 legacy")

    # Crear pedido y archivo en base de datos
    pedido = Pedido(
        tenant_id=test_tenant.id,
        sucursal_id=1,
        codigo="PL-LEGACY",
        estado="recibido",
        cantidad_copias=1,
        tamano_papel="A4"
    )
    db_session.add(pedido)
    db_session.flush()

    archivo = Archivo(
        tenant_id=test_tenant.id,
        pedido_id=pedido.id,
        path_storage=old_file_path,
        nombre_original="legacy_file.pdf",
        tamano_bytes=len(b"%PDF-1.4 legacy"),
        cantidad_copias=1
    )
    db_session.add(archivo)
    db_session.commit()

    # 1. Dry run
    res_dry = mover_archivos_por_tenant(db_session, dry_run=True)
    assert res_dry["movidos"] >= 1
    assert os.path.exists(old_file_path) # No se movió en dry run

    # 2. Real run
    res_real = mover_archivos_por_tenant(db_session, dry_run=False)
    assert res_real["movidos"] >= 1
    assert not os.path.exists(old_file_path) # Se movió

    db_session.refresh(archivo)
    assert f"t_{test_tenant.id}" in archivo.path_storage
    assert os.path.exists(archivo.path_storage)

    # 3. Idempotente (correrlo de nuevo no mueve nada)
    res_idem = mover_archivos_por_tenant(db_session, dry_run=False)
    assert res_idem["movidos"] == 0
    assert res_idem["ya_en_tenant"] >= 1
