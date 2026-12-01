import io
import os
import json
import pytest
from decimal import Decimal
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.archivo import Archivo
from tests.conftest import make_pdf


def test_campos_personalizados_permisos_y_aislamiento(client, db_session, test_tenant, client_token, operator_token):
    """
    Solo operador/admin del tenant puede editar campos personalizados; clientes reciben 403.
    Los campos quedan aislados por comercio.
    """
    payload = {
        "campos": [
            {
                "nombre": "Tipo de papel",
                "tipo": "select",
                "modo_precio": "por_pagina",
                "obligatorio": False,
                "activo": True,
                "opciones": [
                    {"valor": "Común 75g", "precio": 0},
                    {"valor": "Papel Fotográfico", "precio": 150},
                ],
            }
        ]
    }

    # Sin auth -> 401
    r_noauth = client.put("/api/tenant/campos-personalizados", json=payload, headers={"X-Tenant-Subdomain": "demo"})
    assert r_noauth.status_code == 401

    # Cliente -> 403
    r_cli = client.put(
        "/api/tenant/campos-personalizados",
        json=payload,
        headers={"Authorization": f"Bearer {client_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_cli.status_code == 403

    # Operador -> 200
    r_op = client.put(
        "/api/tenant/campos-personalizados",
        json=payload,
        headers={"Authorization": f"Bearer {operator_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_op.status_code == 200
    campos = r_op.json()["campos_personalizados"]
    assert len(campos) == 1
    assert campos[0]["id"] == "tipo_de_papel"
    assert campos[0]["opciones"][1]["valor"] == "Papel Fotográfico"

    # GET /info expone los campos en 'demo'
    r_info = client.get("/api/tenant/info", headers={"X-Tenant-Subdomain": "demo"})
    assert r_info.status_code == 200
    assert len(r_info.json()["campos_personalizados"]) == 1

    # Otro comercio no hereda los campos de 'demo'
    otro = Tenant(subdominio="otro-campo", nombre_negocio="Otro")
    db_session.add(otro)
    db_session.commit()
    r_otro = client.get("/api/tenant/info", headers={"X-Tenant-Subdomain": "otro-campo"})
    assert r_otro.status_code == 200
    assert r_otro.json()["campos_personalizados"] == []


def test_campos_personalizados_cotizar_y_modos_precio(client, db_session, test_tenant, operator_token):
    """
    Valida el cálculo exacto en Decimal para modos por_pagina, por_copia, por_archivo, multiplicador y sin_cargo.
    """
    payload = {
        "campos": [
            {
                "id": "papel",
                "nombre": "Tipo de papel",
                "tipo": "select",
                "modo_precio": "por_pagina",
                "opciones": [
                    {"valor": "Común", "precio": 0},
                    {"valor": "Fotográfico", "precio": 150},
                ],
            },
            {
                "id": "anillado",
                "nombre": "Anillado",
                "tipo": "checkbox",
                "modo_precio": "por_copia",
                "precio": 800,
            },
            {
                "id": "ajuste",
                "nombre": "Ajuste de diseño",
                "tipo": "checkbox",
                "modo_precio": "por_archivo",
                "precio": 500,
            },
            {
                "id": "calidad",
                "nombre": "Alta calidad",
                "tipo": "checkbox",
                "modo_precio": "multiplicador",
                "precio": 1.5,
            },
            {
                "id": "nota_tapa",
                "nombre": "Color de tapa",
                "tipo": "text",
                "modo_precio": "sin_cargo",
            },
        ]
    }
    res_put = client.put(
        "/api/tenant/campos-personalizados",
        json=payload,
        headers={"Authorization": f"Bearer {operator_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert res_put.status_code == 200

    # Base: 2 páginas, 3 copias, B/N ($25), A4 -> 2 * 3 * 25 = 150.00
    # Multiplicador 1.5 ("calidad") -> 150 * 1.5 = 225.00
    # Papel Fotográfico por_pagina ($150) -> 150 * 2 * 3 = +900.00
    # Anillado por_copia ($800) -> 800 * 3 = +2400.00
    # Ajuste por_archivo ($500) -> +500.00
    # Total esperado = 225 + 900 + 2400 + 500 = 4025.00
    res_cot = client.post(
        "/api/pedidos/cotizar",
        json={
            "items": [
                {
                    "paginas": 2,
                    "copias": 3,
                    "color": False,
                    "doble_faz": False,
                    "tamano": "A4",
                    "opciones": {
                        "papel": "Fotográfico",
                        "anillado": True,
                        "ajuste": True,
                        "calidad": True,
                        "nota_tapa": "Azul",
                    },
                }
            ]
        },
        headers={"X-Tenant-Subdomain": "demo"},
    )
    assert res_cot.status_code == 200
    data = res_cot.json()
    assert data["total"] == 4025.0
    assert len(data["items"][0]["opciones"]) == 5


def test_pedido_con_campos_personalizados_flujo_completo(
    client, db_session, test_tenant, operator_token, client_token, override_storage
):
    """
    Flujo end-to-end:
    - Configurar campo obligatorio + checkbox con cargo
    - Validar rechazo 422 si falta obligatorio o si opción es inválida (sin dejar archivos en disco)
    - Crear pedido registrado, verificar respuesta, listado operador, seguimiento y repetir pedido
    """
    res_cfg = client.put(
        "/api/tenant/campos-personalizados",
        json={
            "campos": [
                {
                    "id": "tipo_papel",
                    "nombre": "Tipo de papel",
                    "tipo": "select",
                    "modo_precio": "por_pagina",
                    "obligatorio": True,
                    "opciones": [
                        {"valor": "Obra 80g", "precio": 0},
                        {"valor": "Papel Fotográfico", "precio": 200},
                    ],
                },
                {
                    "id": "anillado",
                    "nombre": "Anillado",
                    "tipo": "checkbox",
                    "modo_precio": "por_copia",
                    "precio": 600,
                },
            ]
        },
        headers={"Authorization": f"Bearer {operator_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert res_cfg.status_code == 200

    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # 1. Falta campo obligatorio -> 422 y limpieza de disco
    pdf1 = io.BytesIO(make_pdf(2))
    r_missing = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Ana",
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok",
            "items": json.dumps([{"color": False, "doble_faz": False, "tamano": "A4", "copias": 1, "opciones": {}}]),
        },
        files={"archivos": ("foto.pdf", pdf1, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"},
    )
    assert r_missing.status_code == 422
    assert "Tipo de papel" in r_missing.json()["detail"]
    assert os.listdir(override_storage) == []

    # 2. Opción inexistente -> 422
    pdf2 = io.BytesIO(make_pdf(2))
    r_bad_opt = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Ana",
            "sucursal_id": sucursal.id,
            "turnstile_token": "dummy-token-ok",
            "items": json.dumps([
                {
                    "color": False,
                    "doble_faz": False,
                    "tamano": "A4",
                    "copias": 1,
                    "opciones": {"tipo_papel": "Oro 24k"},
                }
            ]),
        },
        files={"archivos": ("foto.pdf", pdf2, "application/pdf")},
        headers={"X-Tenant-Subdomain": "demo"},
    )
    assert r_bad_opt.status_code == 422
    assert os.listdir(override_storage) == []

    # 3. Pedido válido como usuario registrado (2 págs * $25 + 2*200 papel foto + 600 anillado = $1050)
    pdf3 = io.BytesIO(make_pdf(2))
    r_ok = client.post(
        "/api/pedidos/registrado",
        data={
            "sucursal_id": sucursal.id,
            "items": json.dumps([
                {
                    "color": False,
                    "doble_faz": False,
                    "tamano": "A4",
                    "copias": 1,
                    "opciones": {"tipo_papel": "Papel Fotográfico", "anillado": True},
                }
            ]),
        },
        files={"archivos": ("lamina.pdf", pdf3, "application/pdf")},
        headers={"Authorization": f"Bearer {client_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_ok.status_code == 200
    created = r_ok.json()
    assert created["precio_estimado"] == 1050.0
    assert len(created["archivos"][0]["opciones"]) == 2

    # 4. Panel del operador ve las opciones personalizadas
    r_list = client.get(
        "/api/pedidos/",
        headers={"Authorization": f"Bearer {operator_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_list.status_code == 200
    ops_en_ticket = r_list.json()[0]["archivos"][0]["opciones"]
    assert {o["nombre"]: o["valor"] for o in ops_en_ticket} == {
        "Tipo de papel": "Papel Fotográfico",
        "Anillado": True,
    }

    # 5. Seguimiento público y Mis pedidos muestran las opciones
    r_seg = client.get(
        f"/api/pedidos/seguimiento/{created['token_seguimiento']}",
        headers={"X-Tenant-Subdomain": "demo"},
    )
    assert r_seg.status_code == 200
    assert len(r_seg.json()["archivos"][0]["opciones"]) == 2

    r_mis = client.get(
        "/api/pedidos/mis-pedidos",
        headers={"Authorization": f"Bearer {client_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_mis.status_code == 200
    assert len(r_mis.json()[0]["archivos"][0]["opciones"]) == 2

    # 6. Repetir pedido conserva las opciones e incluso si el comercio luego elimina un campo no falla
    r_clear = client.put(
        "/api/tenant/campos-personalizados",
        json={"campos": []},
        headers={"Authorization": f"Bearer {operator_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_clear.status_code == 200

    r_rep = client.post(
        f"/api/pedidos/{created['id']}/repetir",
        headers={"Authorization": f"Bearer {client_token}", "X-Tenant-Subdomain": "demo"},
    )
    assert r_rep.status_code == 200
    # Ahora sin el campo extra vuelve al precio base ($50)
    assert r_rep.json()["precio_estimado"] == 50.0
