from datetime import datetime, timedelta, timezone

import pyotp
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import cli
from app.core.config import settings
from app.core.database import get_db
from app.core.superadmin_security import (
    cifrar_totp_secret,
    generar_totp_secret,
    generar_y_guardar_recovery_codes,
    hash_superadmin_password,
)
from app.main import app
from app.models.superadmin import Superadmin, SuperadminAudit, SuperadminSesion


@pytest.fixture
def sa_https_client(db_session):
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app, base_url="https://admin.printly.ar") as c:
        yield c
    app.dependency_overrides.clear()


def _crear_superadmin(db_session, *, email="root@printly.ar", pwd="ClaveSuperSegura2026!"):
    secret = generar_totp_secret()
    sa = Superadmin(
        email=email,
        nombre="Root Ops",
        password_hash=hash_superadmin_password(pwd),
        totp_secret_enc=cifrar_totp_secret(secret),
        activo=True,
    )
    db_session.add(sa)
    db_session.flush()
    recovery = generar_y_guardar_recovery_codes(db_session, sa, cantidad=4)
    db_session.commit()
    db_session.refresh(sa)
    return sa, secret, recovery


def _totp_distinto(secret: str, momento: datetime) -> str:
    return pyotp.TOTP(secret).at(momento)


def test_superadmin_host_guard_aislado(monkeypatch, client, test_tenant):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "ADMIN_HOST", "admin.printly.ar")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")

    # Tenant host no ve /api/superadmin
    r_t = client.get("/api/superadmin/auth/me", headers={"Host": "demo.printly.ar"})
    assert r_t.status_code == 404

    # Admin host no ve /api/tenant ni /api/pedidos
    r_a = client.get("/api/tenant/info", headers={"Host": "admin.printly.ar"})
    assert r_a.status_code == 404

    # IP LAN privada bloqueada en production, permitida en development con ALLOW_SUPERADMIN_LOCAL
    r_lan_prod = client.get("/api/superadmin/auth/me", headers={"Host": "192.168.0.100"})
    assert r_lan_prod.status_code == 404

    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "ALLOW_SUPERADMIN_LOCAL", True)
    r_lan_dev = client.get("/api/superadmin/auth/me", headers={"Host": "192.168.0.100"})
    assert r_lan_dev.status_code == 401  # llega al endpoint de auth en vez de 404


def test_superadmin_cli_ciclo_completo(monkeypatch, db_session, capsys):
    monkeypatch.setattr(settings, "SUPERADMIN_TOTP_KEY", Fernet.generate_key().decode("utf-8"))

    # SessionLocal mockeado para no cerrar ni commitear fuera de la transacción de pytest
    class _NoCloseSessionProxy:
        def __init__(self, real):
            self._real = real

        def __getattr__(self, item):
            return getattr(self._real, item)

        def close(self):
            pass

    monkeypatch.setattr(cli, "SessionLocal", lambda: _NoCloseSessionProxy(db_session))

    assert cli.main(["superadmin", "crear", "--email", "cli@printly.ar", "--nombre", "CLI Admin", "--password", "PasswordMuyLarga123!"]) == 0
    out = capsys.readouterr().out
    assert "cli@printly.ar" in out
    assert "otpauth://totp/" in out

    assert cli.main(["superadmin", "listar"]) == 0
    assert "cli@printly.ar" in capsys.readouterr().out

    assert cli.main(["superadmin", "reset-totp", "--email", "cli@printly.ar"]) == 0
    assert "TOTP reseteado" in capsys.readouterr().out

    sa = db_session.query(Superadmin).filter(Superadmin.email == "cli@printly.ar").first()
    sa.intentos_fallidos = 5
    sa.bloqueado_hasta = datetime.now(timezone.utc) + timedelta(minutes=15)
    db_session.commit()

    assert cli.main(["superadmin", "desbloquear", "--email", "cli@printly.ar"]) == 0
    db_session.refresh(sa)
    assert sa.intentos_fallidos == 0 and sa.bloqueado_hasta is None

    assert cli.main(["superadmin", "desactivar", "--email", "cli@printly.ar"]) == 0
    db_session.refresh(sa)
    assert sa.activo is False


def test_superadmin_auth_totp_antireplay_recovery_lockout_y_csrf(monkeypatch, db_session, sa_https_client):
    monkeypatch.setattr(settings, "SUPERADMIN_TOTP_KEY", Fernet.generate_key().decode("utf-8"))
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "ADMIN_HOST", "admin.printly.ar")

    sa, secret, recovery_codes = _crear_superadmin(db_session)

    # Lockout progresivo tras 5 fallos
    for _ in range(5):
        r_bad = sa_https_client.post(
            "/api/superadmin/auth/login",
            json={"email": "root@printly.ar", "password": "incorrecta"},
        )
        assert r_bad.status_code == 401

    r_lock = sa_https_client.post(
        "/api/superadmin/auth/login",
        json={"email": "root@printly.ar", "password": "ClaveSuperSegura2026!"},
    )
    assert r_lock.status_code == 429

    # Desbloquear y completar login 2 pasos
    sa.intentos_fallidos = 0
    sa.bloqueado_hasta = None
    db_session.commit()

    r1 = sa_https_client.post(
        "/api/superadmin/auth/login",
        json={"email": "root@printly.ar", "password": "ClaveSuperSegura2026!"},
    )
    assert r1.status_code == 200
    preauth = r1.json()["preauth_token"]

    codigo_actual = _totp_distinto(secret, datetime.now(timezone.utc))
    r2 = sa_https_client.post(
        "/api/superadmin/auth/totp",
        json={"preauth_token": preauth, "codigo": codigo_actual},
    )
    assert r2.status_code == 200, r2.text
    csrf = r2.json()["csrf_token"]

    # Verificar cookie __Host-sa_session con atributos estrictos
    set_cookie_headers = r2.headers.get_list("set-cookie")
    session_cookie_hdr = next(h for h in set_cookie_headers if h.startswith("__Host-sa_session="))
    assert "HttpOnly" in session_cookie_hdr
    assert "Secure" in session_cookie_hdr
    assert "SameSite=strict" in session_cookie_hdr.replace("SameSite=Strict", "SameSite=strict")

    # Anti-replay: reutilizar el mismo código TOTP en otro login falla
    r1_dup = sa_https_client.post(
        "/api/superadmin/auth/login",
        json={"email": "root@printly.ar", "password": "ClaveSuperSegura2026!"},
    )
    r2_replay = sa_https_client.post(
        "/api/superadmin/auth/totp",
        json={"preauth_token": r1_dup.json()["preauth_token"], "codigo": codigo_actual},
    )
    assert r2_replay.status_code == 401

    # CSRF requerido en POST/PATCH/DELETE
    r_no_csrf = sa_https_client.post("/api/superadmin/auth/logout")
    assert r_no_csrf.status_code == 403

    r_out = sa_https_client.post("/api/superadmin/auth/logout", headers={"X-CSRF-Token": csrf})
    assert r_out.status_code == 200
    assert sa_https_client.get("/api/superadmin/auth/me").status_code == 401

    # Recovery code inicia sesión sin step-up y es de un solo uso
    r1_rec = sa_https_client.post(
        "/api/superadmin/auth/login",
        json={"email": "root@printly.ar", "password": "ClaveSuperSegura2026!"},
    ).json()["preauth_token"]
    r_rec = sa_https_client.post(
        "/api/superadmin/auth/recovery",
        json={"preauth_token": r1_rec, "codigo_recuperacion": recovery_codes[0]},
    )
    assert r_rec.status_code == 200
    assert r_rec.json()["admin"]["stepup_activo"] is False
    assert r_rec.json()["admin"]["codigos_recuperacion_disponibles"] == 3

    # Reutilizar mismo recovery code falla
    assert sa_https_client.post(
        "/api/superadmin/auth/recovery",
        json={"preauth_token": r1_rec, "codigo_recuperacion": recovery_codes[0]},
    ).status_code == 401


def test_superadmin_tenants_lifecycle_ampliado_y_borrado(monkeypatch, db_session, client, test_tenant, sa_https_client):
    monkeypatch.setattr(settings, "SUPERADMIN_TOTP_KEY", Fernet.generate_key().decode("utf-8"))
    monkeypatch.setattr(settings, "ALLOW_SUPERADMIN_LOCAL", True)

    sa, secret, _ = _crear_superadmin(db_session)
    # Avanzar tiempo 30s respecto a ahora o usar código actual sin paso previo
    r1 = sa_https_client.post(
        "/api/superadmin/auth/login",
        json={"email": "root@printly.ar", "password": "ClaveSuperSegura2026!"},
    )
    codigo = _totp_distinto(secret, datetime.now(timezone.utc) - timedelta(seconds=30))
    r2 = sa_https_client.post(
        "/api/superadmin/auth/totp",
        json={"preauth_token": r1.json()["preauth_token"], "codigo": codigo},
    )
    assert r2.status_code == 200
    csrf_headers = {"X-CSRF-Token": r2.json()["csrf_token"]}

    # Crear tenant nuevo
    r_new = sa_https_client.post(
        "/api/superadmin/tenants",
        json={
            "subdominio": "grafica-sur",
            "nombre_negocio": "Gráfica del Sur",
            "plan": "inicial",
            "admin_email": "dueno@sur.com",
            "admin_nombre": "Carlos",
        },
        headers=csrf_headers,
    )
    assert r_new.status_code == 201, r_new.text
    tid = r_new.json()["tenant"]["id"]
    assert "/activar/" in r_new.json()["enlace_activacion"]

    # Opciones ampliadas por negocio desde Superadmin: límites override, alias cobros, sucursal y staff
    r_patch = sa_https_client.patch(
        f"/api/superadmin/tenants/{tid}",
        json={
            "plan": "pro",
            "whatsapp_contacto": "1166667777",
            "horario_atencion": "9 a 18",
            "limites_override": {"max_archivos_pedido": 50},
        },
        headers=csrf_headers,
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["limites_efectivos"]["max_archivos_pedido"] == 50

    r_cob = sa_https_client.put(
        f"/api/superadmin/tenants/{tid}/cobros",
        json={
            "politica_pago": "transferencia_opcional",
            "porcentaje_sena": 50,
            "cuentas_cobro": [{"etiqueta": "MP Sur", "alias": "sur.impresion.mp", "activo": True, "principal": True}],
        },
        headers=csrf_headers,
    )
    assert r_cob.status_code == 200
    assert r_cob.json()["cuentas_cobro"][0]["alias"] == "sur.impresion.mp"

    r_suc = sa_https_client.post(
        f"/api/superadmin/tenants/{tid}/sucursales",
        json={"nombre": "Anexo Centro", "direccion": "Belgrano 40"},
        headers=csrf_headers,
    )
    assert r_suc.status_code == 201

    r_op = sa_https_client.post(
        f"/api/superadmin/tenants/{tid}/operadores",
        json={"nombre": "Lucia", "email": "lucia@sur.com", "rol": "operador"},
        headers=csrf_headers,
    )
    assert r_op.status_code == 201
    assert "/activar/" in r_op.json()["enlace_activacion"]

    # Reset link admin principal + dashboard + auditoria
    assert sa_https_client.post(f"/api/superadmin/tenants/{tid}/admin-reset-link", headers=csrf_headers).status_code == 200
    dash = sa_https_client.get("/api/superadmin/dashboard").json()
    assert dash["kpis"]["total_tenants"] >= 2

    # Suspender y reactivar
    assert sa_https_client.post(
        f"/api/superadmin/tenants/{tid}/suspender",
        json={"motivo": "Falta de pago"},
        headers=csrf_headers,
    ).status_code == 200
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "BASE_DOMAIN", "printly.ar")
    assert client.get("/api/tenant/info", headers={"Host": "grafica-sur.printly.ar"}).status_code == 503

    assert sa_https_client.post(f"/api/superadmin/tenants/{tid}/reactivar", headers=csrf_headers).status_code == 200
    assert client.get("/api/tenant/info", headers={"Host": "grafica-sur.printly.ar"}).status_code == 200

    # Renombrar subdominio -> viejo redirige 301 al nuevo
    r_ren = sa_https_client.post(
        f"/api/superadmin/tenants/{tid}/subdominio",
        json={"nuevo_subdominio": "grafica-norte"},
        headers=csrf_headers,
    )
    assert r_ren.status_code == 200
    redir = client.get("/api/tenant/info", headers={"Host": "grafica-sur.printly.ar"}, follow_redirects=False)
    assert redir.status_code == 301
    assert "grafica-norte.printly.ar" in redir.headers["location"]

    # Expirar step-up manualmente y verificar rechazo 403 stepup_requerido
    sesion = db_session.query(SuperadminSesion).order_by(SuperadminSesion.id.desc()).first()
    sesion.stepup_hasta = datetime.now(timezone.utc) - timedelta(minutes=1)
    db_session.commit()

    r_no_stepup = sa_https_client.request(
        "DELETE",
        f"/api/superadmin/tenants/{tid}",
        json={"confirmacion_subdominio": "grafica-norte", "motivo": "Cierre de prueba"},
        headers=csrf_headers,
    )
    assert r_no_stepup.status_code == 403
    assert r_no_stepup.json()["detail"]["codigo"] == "stepup_requerido"

    # Renovar step-up con TOTP paso +30s
    codigo_stepup = _totp_distinto(secret, datetime.now(timezone.utc) + timedelta(seconds=30))
    assert sa_https_client.post(
        "/api/superadmin/auth/stepup",
        json={"codigo": codigo_stepup},
        headers=csrf_headers,
    ).status_code == 200

    # Solicitar borrado -> tenant da 404 -> cancelar borrado -> vuelve a 200
    r_del = sa_https_client.request(
        "DELETE",
        f"/api/superadmin/tenants/{tid}",
        json={"confirmacion_subdominio": "grafica-norte", "motivo": "Cierre de prueba"},
        headers=csrf_headers,
    )
    assert r_del.status_code == 200
    assert client.get("/api/tenant/info", headers={"Host": "grafica-norte.printly.ar"}).status_code == 404

    assert sa_https_client.post(f"/api/superadmin/tenants/{tid}/cancelar-borrado", headers=csrf_headers).status_code == 200
    assert client.get("/api/tenant/info", headers={"Host": "grafica-norte.printly.ar"}).status_code == 200

    # Solicitar borrado y purgar definitivamente sin afectar a 'demo'
    assert sa_https_client.request(
        "DELETE",
        f"/api/superadmin/tenants/{tid}",
        json={"confirmacion_subdominio": "grafica-norte", "motivo": "Purgar definitivo"},
        headers=csrf_headers,
    ).status_code == 200
    assert sa_https_client.post(
        f"/api/superadmin/tenants/{tid}/purgar",
        json={"confirmacion_subdominio": "grafica-norte"},
        headers=csrf_headers,
    ).status_code == 200

    assert client.get("/api/tenant/info", headers={"Host": "demo.printly.ar"}).status_code == 200
    aud_items = sa_https_client.get("/api/superadmin/auditoria").json()["items"]
    acciones = {a["accion"] for a in aud_items}
    assert {"tenant.creado", "tenant.suspendido", "tenant.subdominio_cambiado", "tenant.borrado_solicitado", "tenant.purgado"} <= acciones
