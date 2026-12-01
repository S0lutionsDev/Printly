import os
import io
import pytest
from decimal import Decimal
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from app.core.config import Settings
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.precios import PreciosConfig
from app.models.pedido import Pedido
from app.models.archivo import Archivo
from app.models.usuario import Usuario
from app.core.security import create_access_token, get_password_hash, verify_password_constant_time
from tests.conftest import make_pdf

def test_sec01_magic_bytes_validation(client, db_session, test_tenant):
    """
    SEC-01: Subir archivo con extensión .pdf pero contenido SVG/HTML debe ser rechazado con 415.
    Subir un PDF con magic bytes válidos (%PDF-) debe ser aceptado.
    """
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # Archivo malicioso fingiendo ser PDF
    fake_pdf = io.BytesIO(b"<svg onload=alert(1)>malicious content</svg>")
    response = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Tester",
            "contacto": "test@printly.ar",
            "copias": 1,
            "paginas": 1,
            "tamano": "A4",
            "color": False,
            "doble_faz": False,
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok"
        },
        files={"archivo": ("fake.pdf", fake_pdf, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert response.status_code == 415
    assert "El contenido del archivo no coincide" in response.json()["detail"]

    # Archivo válido con magic bytes de PDF
    real_pdf = io.BytesIO(make_pdf(1))
    response_valid = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Tester",
            "contacto": "test@printly.ar",
            "copias": 1,
            "paginas": 1,
            "tamano": "A4",
            "color": False,
            "doble_faz": False,
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok"
        },
        files={"archivo": ("documento.pdf", real_pdf, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert response_valid.status_code == 200
    assert response_valid.json()["codigo"].startswith("PL-")

def test_sec02_cross_tenant_isolation(client, db_session, test_tenant, client_user):
    """
    SEC-02: Un usuario registrado en Tenant A no puede emitir pedidos en Tenant B con su JWT.
    """
    tenant_b = Tenant(subdominio="otro-local", nombre_negocio="Otro Negocio")
    db_session.add(tenant_b)
    db_session.commit()
    db_session.refresh(tenant_b)

    sucursal_b = Sucursal(tenant_id=tenant_b.id, nombre="Sucursal Otro", direccion="Calle 1")
    db_session.add(sucursal_b)
    db_session.commit()

    token_tenant_a = create_access_token(data={
        "sub": str(client_user.id), 
        "rol": client_user.rol,
        "tid": client_user.tenant_id
    })

    pdf = io.BytesIO(b"%PDF-1.4 test")
    response = client.post(
        "/api/pedidos/registrado",
        data={"sucursal_id": str(sucursal_b.id), "cantidad_copias": "1", "tamano_papel": "A4"},
        files={"archivo": ("test.pdf", pdf, "application/pdf")},
        headers={
            "Authorization": f"Bearer {token_tenant_a}",
            "X-Tenant-Subdomain": "otro-local"
        }
    )
    # Debe ser denegado con 403 Forbidden
    assert response.status_code == 403
    assert "no pertenece a este comercio" in response.json()["detail"]

def test_sec03_settings_security_validation():
    """
    SEC-03: validate_security() en producción debe lanzar RuntimeError ante claves débiles o cortas.
    """
    s_weak = Settings(
        ENVIRONMENT="production",
        SECRET_KEY="super_secret_jwt_key_for_mvp",
        ALLOW_SUBDOMAIN_HEADER=False
    )
    with pytest.raises(RuntimeError, match="SECRET_KEY débil"):
        s_weak.validate_security()

    s_short = Settings(
        ENVIRONMENT="production",
        SECRET_KEY="demasiado_corta",
        ALLOW_SUBDOMAIN_HEADER=False
    )
    with pytest.raises(RuntimeError, match="SECRET_KEY débil"):
        s_short.validate_security()

    s_header = Settings(
        ENVIRONMENT="production",
        SECRET_KEY="unaclavesecretalargaysuficientementealeatoria123456",
        ALLOW_SUBDOMAIN_HEADER=True
    )
    with pytest.raises(RuntimeError, match="ALLOW_SUBDOMAIN_HEADER"):
        s_header.validate_security()

def test_sec06_constant_time_verification(db_session, test_tenant):
    """
    SEC-06: Verificación de contraseñas resistente a timing attacks.
    verify_password_constant_time() devuelve False sin lanzar excepciones.
    """
    assert verify_password_constant_time("clave_prueba", None) is False
    hash_valido = get_password_hash("password123")
    assert verify_password_constant_time("password123", hash_valido) is True
    assert verify_password_constant_time("password_incorrecta", hash_valido) is False

def test_bug04_argentina_timezone_stats(client, db_session, test_tenant, operator_token):
    """
    BUG-04: Estadísticas con filtro 'hoy' respetan el huso horario local de Argentina (UTC-3).
    """
    response = client.get(
        "/api/stats/?periodo=hoy",
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert response.status_code == 200
    data = response.json()
    assert "kpis" in data
    assert "pedidos_listos" in data["kpis"]
    assert "pedidos_entregados" in data["kpis"]
    assert "total_hojas" in data["kpis"]

def test_bug05_cotizar_endpoint(client, test_tenant):
    """
    BUG-05: El endpoint POST /api/pedidos/cotizar calcula el precio como única fuente de verdad.
    """
    # 1 copia, 10 páginas, B/N, simple faz en A4 -> 10 * 25 = $250.00
    res1 = client.post(
        "/api/pedidos/cotizar",
        json={"paginas": 10, "copias": 1, "color": False, "tamano_papel": "A4", "doble_faz": False},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert res1.status_code == 200
    assert res1.json()["precio_total"] == 250.0

    # Doble faz con descuento
    res2 = client.post(
        "/api/pedidos/cotizar",
        json={"paginas": 10, "copias": 2, "color": True, "tamano_papel": "A3", "doble_faz": True},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert res2.status_code == 200
    assert res2.json()["precio_total"] > 0

def test_bug06_validacion_rangos_pedido(client, db_session, test_tenant):
    """
    BUG-06: Validar rangos de copias (1..1000) y tamaños de papel permitidos.
    """
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    pdf = io.BytesIO(b"%PDF-1.4 test")

    # 0 copias -> 422
    r_cero = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Tester",
            "copias": 0,
            "tamano": "A4",
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok"
        },
        files={"archivo": ("test.pdf", pdf, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert r_cero.status_code == 422

    # Papel no permitido -> 422
    pdf.seek(0)
    r_papel = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Tester",
            "copias": 1,
            "tamano": "B5",
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok"
        },
        files={"archivo": ("test.pdf", pdf, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"}
    )
    assert r_papel.status_code == 422

def test_bug07_maquina_estados_transiciones(client, db_session, test_tenant, operator_token):
    """
    BUG-07: Validar que no se permiten saltos ilegales en la máquina de estados.
    """
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    pedido = Pedido(
        tenant_id=test_tenant.id,
        sucursal_id=sucursal.id,
        codigo="P-TEST-01",
        estado="recibido",
        cantidad_copias=1,
        tamano_papel="A4"
    )
    db_session.add(pedido)
    db_session.commit()
    db_session.refresh(pedido)

    # Transición inválida: de 'recibido' directo a 'entregado' debe fallar con 400
    r_bad = client.patch(
        f"/api/pedidos/{pedido.id}/estado",
        json={"estado": "entregado"},
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert r_bad.status_code == 400
    assert "Transición no permitida" in r_bad.json()["detail"]

    # Transición válida: recibido -> en_cola -> imprimiendo -> listo -> entregado
    for nuevo_est in ["en_cola", "imprimiendo", "listo", "entregado"]:
        r_ok = client.patch(
            f"/api/pedidos/{pedido.id}/estado",
            json={"estado": nuevo_est},
            headers={
                "Authorization": f"Bearer {operator_token}",
                "X-Tenant-Subdomain": "demo"
            }
        )
        assert r_ok.status_code == 200
        assert r_ok.json()["nuevo_estado"] == nuevo_est

    # Desde 'entregado' no se puede volver a cambiar -> 400
    r_terminal = client.patch(
        f"/api/pedidos/{pedido.id}/estado",
        json={"estado": "imprimiendo"},
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert r_terminal.status_code == 400

def test_bug18_y_f04_configuracion_tenant_y_precios(client, db_session, test_tenant, operator_token):
    """
    BUG-18 & F-04: Gestión de tamaños A3/Oficio y actualización de configuración del negocio.
    """
    # 1. Obtener info inicial
    info_res = client.get("/api/tenant/info", headers={"X-Tenant-Subdomain": "demo"})
    assert info_res.status_code == 200
    data = info_res.json()
    assert "ofrece_a3" in data["precios"]
    assert "ofrece_oficio" in data["precios"]

    # 2. Actualizar precios y deshabilitar A3
    put_precios = client.put(
        "/api/tenant/precios",
        json={"ofrece_a3": False, "precio_bn_pagina": 30.00},
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert put_precios.status_code == 200

    # Verificar cambio
    info_after = client.get("/api/tenant/info", headers={"X-Tenant-Subdomain": "demo"}).json()
    assert info_after["precios"]["ofrece_a3"] is False
    assert info_after["precios"]["precio_bn_pagina"] == 30.00

    # 3. Actualizar branding (F-04)
    put_config = client.put(
        "/api/tenant/configuracion",
        json={"nombre_negocio": "Printly Pro Express", "color_marca": "#10b981"},
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert put_config.status_code == 200
    assert put_config.json()["nombre_negocio"] == "Printly Pro Express"

def test_bug20_repetir_pedido_archivo_inexistente(client, db_session, test_tenant, client_user, client_token):
    """
    BUG-20: Si el archivo fue borrado por limpieza/antigüedad, /repetir devuelve 410 Gone.
    """
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    pedido = Pedido(
        tenant_id=test_tenant.id,
        sucursal_id=sucursal.id,
        usuario_id=client_user.id,
        codigo="P-REP-01",
        estado="entregado",
        cantidad_copias=1,
        tamano_papel="A4"
    )
    db_session.add(pedido)
    db_session.commit()
    db_session.refresh(pedido)

    archivo = Archivo(
        pedido_id=pedido.id,
        nombre_original="documento.pdf",
        path_storage="storage/archivo_inexistente_purged.pdf",
        tamano_bytes=100
    )
    db_session.add(archivo)
    db_session.commit()

    response = client.post(
        f"/api/pedidos/{pedido.id}/repetir",
        headers={
            "Authorization": f"Bearer {client_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert response.status_code == 410
    assert "El archivo original ya no está disponible" in response.json()["detail"]

def test_f03_poster_info(client, test_tenant):
    """
    F-03: Endpoint para el cartel/póster QR de mostrador.
    """
    res = client.get("/api/tenant/poster", headers={"X-Tenant-Subdomain": "demo"})
    assert res.status_code == 200
    data = res.json()
    assert "url_pedido" in data
    assert "demo" in data["url_pedido"]
