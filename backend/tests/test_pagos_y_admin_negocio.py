import io
import os
import zlib

from app.core.security import create_access_token, get_password_hash
from app.models.sucursal import Sucursal
from app.models.usuario import Usuario


PNG_VALIDO = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00"
    b"\x00\x01\x01\x00\x05\x18\xd4n\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _crear_pdf_con_texto(texto: str, num_paginas: int = 1) -> bytes:
    """Genera un PDF válido simple con una cadena de texto legible por pypdf."""
    escapado = texto.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 50 700 Td ({escapado}) Tj ET".encode("latin-1")
    comp = zlib.compress(stream)

    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        f"2 0 obj << /Type /Pages /Kids [ {' '.join(f'{3+i} 0 R' for i in range(num_paginas))} ] /Count {num_paginas} >> endobj\n".encode(),
    ]
    font_id = 3 + num_paginas
    content_id = font_id + 1
    for i in range(num_paginas):
        objs.append(
            f"{3+i} 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> /MediaBox [0 0 612 792] /Contents {content_id} 0 R >> endobj\n".encode()
        )
    objs.append(
        f"{font_id} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n".encode()
    )
    objs.append(
        f"{content_id} 0 obj << /Length {len(comp)} /Filter /FlateDecode >>\nstream\n".encode()
        + comp
        + b"\nendstream\nendobj\n"
    )

    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for o in objs:
        offsets.append(len(out))
        out.extend(o)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode())
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(
        f"trailer << /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode()
    )
    return bytes(out)


def _crear_admin_demo(db_session, tenant):
    admin = Usuario(
        tenant_id=tenant.id,
        nombre="Admin",
        apellido="Demo",
        email="admin.demo@test.com",
        password_hash=get_password_hash("ClaveSegura123"),
        email_verificado=True,
        activo=True,
        rol="admin",
    )
    db_session.add(admin)
    db_session.commit()
    db_session.refresh(admin)
    token = create_access_token({"sub": str(admin.id), "tid": tenant.id, "rol": "admin"})
    return admin, token


def test_cobros_alias_pedido_comprobante_y_verificacion(client, db_session, test_tenant, operator_token):
    suc = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # No permitir transferencia_obligatoria sin cuentas activas
    bad = client.put(
        "/api/tenant/cobros",
        json={"politica_pago": "transferencia_obligatoria", "porcentaje_sena": 100, "cuentas_cobro": []},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert bad.status_code == 400

    # Configurar 2 alias (uno global y uno para Casa Central) + seña 50%
    r_cfg = client.put(
        "/api/tenant/cobros",
        json={
            "politica_pago": "transferencia_obligatoria",
            "porcentaje_sena": 50,
            "cuentas_cobro": [
                {
                    "etiqueta": "Mercado Pago Global",
                    "alias": "printly.global.mp",
                    "titular": "Imprenta Global SRL",
                    "activo": True,
                    "principal": True,
                },
                {
                    "etiqueta": "Banco Casa Central",
                    "alias": "printly.central.bna",
                    "cbu_cvu": "0110599520000001234567",
                    "titular": "Casa Central Printly",
                    "sucursal_id": suc.id,
                    "activo": True,
                },
            ],
        },
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_cfg.status_code == 200, r_cfg.text
    assert len(r_cfg.json()["cuentas_cobro"]) == 2

    info = client.get("/api/tenant/info").json()
    assert info["politica_pago"] == "transferencia_obligatoria"
    assert info["porcentaje_sena"] == 50
    assert len(info["cuentas_cobro"]) == 2

    # Crear pedido invitado: PDF 2 páginas BN = $50.00 -> seña 50% = $25.00
    pdf_doc = _crear_pdf_con_texto("Documento de prueba", num_paginas=2)
    r_ord = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Juan Perez",
            "contacto": "1155550000",
            "sucursal_id": str(suc.id),
            "desc": "Imprimir doble",
            "turnstile_token": "dev-bypass",
        },
        files={"archivos": ("apunte.pdf", io.BytesIO(pdf_doc), "application/pdf")},
    )
    assert r_ord.status_code == 200, r_ord.text
    d = r_ord.json()
    assert d["precio_estimado"] == 50.0
    assert d["monto_a_transferir"] == 25.0
    assert d["estado_pago"] == "pendiente"
    assert d["cuentas_cobro"][0]["alias"] == "printly.central.bna"  # prioriza alias de la sucursal
    token = d["token_seguimiento"]

    # Rechazar archivo falso disfrazado de PNG
    r_fake = client.post(
        f"/api/pedidos/seguimiento/{token}/comprobante",
        data={"alias_usado": "printly.central.bna"},
        files={"comprobante": ("fake.png", io.BytesIO(b"NO_ES_PNG"), "image/png")},
    )
    assert r_fake.status_code == 415

    # Subir comprobante PDF con texto verificable
    pdf_comp = _crear_pdf_con_texto("Transferencia exitosa por $25,00 hacia printly.central.bna Operacion 99887766")
    r_up = client.post(
        f"/api/pedidos/seguimiento/{token}/comprobante",
        data={"alias_usado": "printly.central.bna"},
        files={"comprobante": ("comprobante.pdf", io.BytesIO(pdf_comp), "application/pdf")},
    )
    assert r_up.status_code == 200, r_up.text
    assert r_up.json()["estado_pago"] == "comprobante_enviado"
    assert r_up.json()["referencia_pago"] == "99887766"
    assert r_up.json()["comprobante_metadata"]["monto_detectado_coincide"] is True
    assert r_up.json()["comprobante_metadata"]["alias_o_titular_detectado"] == "printly.central.bna"

    # Crear segundo pedido y subir EXACTAMENTE el mismo comprobante -> detectar duplicado solo para operador
    r_ord2 = client.post(
        "/api/pedidos/invitado",
        data={
            "nombre": "Ana",
            "contacto": "1144440000",
            "sucursal_id": str(suc.id),
            "turnstile_token": "dev-bypass",
        },
        files={"archivos": ("apunte2.pdf", io.BytesIO(pdf_doc), "application/pdf")},
    )
    token2 = r_ord2.json()["token_seguimiento"]
    r_up2 = client.post(
        f"/api/pedidos/seguimiento/{token2}/comprobante",
        files={"comprobante": ("comprobante.pdf", io.BytesIO(pdf_comp), "application/pdf")},
    )
    assert r_up2.status_code == 200
    assert "duplicado_de_codigo" not in r_up2.json()["comprobante_metadata"]

    lista = client.get("/api/pedidos/", headers={"Authorization": f"Bearer {operator_token}"}).json()
    p2 = next(item for item in lista if item["id"] == r_ord2.json()["id"])
    assert p2["comprobante_metadata"]["duplicado_de_codigo"] == d["codigo"]

    # Descarga segura por operador con cabeceras sandbox
    dl = client.get(
        f"/api/pedidos/{d['id']}/comprobante",
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert dl.status_code == 200
    assert dl.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in dl.headers["content-security-policy"]

    # Rechazar requiere motivo; aprobar actualiza estado_pago y KPI stats
    r_rej_bad = client.patch(
        f"/api/pedidos/{d['id']}/pago",
        json={"estado_pago": "rechazado", "motivo_rechazo": "  "},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_rej_bad.status_code == 400

    r_rej = client.patch(
        f"/api/pedidos/{d['id']}/pago",
        json={"estado_pago": "rechazado", "motivo_rechazo": "Monto incorrecto"},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_rej.status_code == 200
    assert r_rej.json()["motivo_rechazo_pago"] == "Monto incorrecto"

    # Reenviar con PNG válido y aprobar
    r_reup = client.post(
        f"/api/pedidos/seguimiento/{token}/comprobante",
        data={"alias_usado": "printly.global.mp", "referencia_pago": "MP-12345"},
        files={"comprobante": ("ticket.png", io.BytesIO(PNG_VALIDO), "image/png")},
    )
    assert r_reup.status_code == 200
    assert r_reup.json()["motivo_rechazo_pago"] is None

    r_ok = client.patch(
        f"/api/pedidos/{d['id']}/pago",
        json={"estado_pago": "aprobado"},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["estado_pago"] == "aprobado"

    stats = client.get("/api/stats", headers={"Authorization": f"Bearer {operator_token}"}).json()
    assert stats["kpis"]["pagos_aprobados"] == 1
    assert stats["kpis"]["pagos_por_verificar"] == 1
    assert stats["kpis"]["facturacion_aprobada"] == 25.0


def test_admin_negocio_config_qr_sucursales_y_operadores(client, db_session, test_tenant, operator_token):
    # Perfil extendido + validación XSS en logo_url + QR local SVG
    bad_logo = client.put(
        "/api/tenant/configuracion",
        json={"logo_url": "javascript:alert(1)"},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert bad_logo.status_code == 400

    r_cfg = client.put(
        "/api/tenant/configuracion",
        json={
            "nombre_negocio": "Grafica Norte",
            "color_marca": "#0f766e",
            "logo_url": "https://cdn.ejemplo.com/logo.png",
            "whatsapp_contacto": "+54 9 11 4000-1000",
            "horario_atencion": "Lun a Vie 9 a 19hs",
            "mensaje_bienvenida": "Traé tus apuntes antes de las 17hs y retirá en el día.",
        },
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_cfg.status_code == 200

    qr_res = client.get("/api/tenant/poster-qr.svg")
    assert qr_res.status_code == 200
    assert qr_res.headers["content-type"].startswith("image/svg+xml")
    assert b"<svg" in qr_res.content

    # Sucursales: plan inicial (max 1) ya tiene Casa Central -> no permite 2da
    r_suc_lim = client.post(
        "/api/tenant/sucursales",
        json={"nombre": "Sucursal 2", "direccion": "Mitre 100"},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_suc_lim.status_code == 403

    # Plan Pro permite crear sucursales y desactivar mientras quede al menos 1 activa
    test_tenant.plan = "pro"
    db_session.commit()

    r_suc = client.post(
        "/api/tenant/sucursales",
        json={"nombre": "Sucursal Universidad", "direccion": "Campus 50", "horario": "8 a 20hs", "whatsapp": "11999"},
        headers={"Authorization": f"Bearer {operator_token}"},
    )
    assert r_suc.status_code == 201
    suc2_id = r_suc.json()["id"]

    # Desactivar nueva sucursal OK, luego intentar desactivar la última activa falla
    assert client.patch(
        f"/api/tenant/sucursales/{suc2_id}",
        json={"activa": False},
        headers={"Authorization": f"Bearer {operator_token}"},
    ).status_code == 200
    suc1 = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id, Sucursal.activa == True).first()
    assert client.patch(
        f"/api/tenant/sucursales/{suc1.id}",
        json={"activa": False},
        headers={"Authorization": f"Bearer {operator_token}"},
    ).status_code == 400

    # Operadores CRUD requiere rol="admin"
    assert client.get("/api/tenant/operadores", headers={"Authorization": f"Bearer {operator_token}"}).status_code == 403

    admin, admin_token = _crear_admin_demo(db_session, test_tenant)
    r_ops = client.get("/api/tenant/operadores", headers={"Authorization": f"Bearer {admin_token}"})
    assert r_ops.status_code == 200
    assert len(r_ops.json()["operadores"]) == 2  # operator_user + admin

    # No puede desactivar ni degradar al único admin activo
    assert client.patch(
        f"/api/tenant/operadores/{admin.id}",
        json={"activo": False},
        headers={"Authorization": f"Bearer {admin_token}"},
    ).status_code == 400
    assert client.patch(
        f"/api/tenant/operadores/{admin.id}",
        json={"rol": "operador"},
        headers={"Authorization": f"Bearer {admin_token}"},
    ).status_code == 400

    # Crear operador con enlace de activación de un solo uso y activarlo
    r_new_op = client.post(
        "/api/tenant/operadores",
        json={"nombre": "Sofia", "apellido": "Turnos", "email": "sofia@imprenta.com", "rol": "operador"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert r_new_op.status_code == 201, r_new_op.text
    enlace = r_new_op.json()["enlace_activacion"]
    assert "/activar/" in enlace
    raw_token = enlace.rsplit("/activar/", 1)[1]

    act = client.post("/api/auth/activar", json={"token": raw_token, "password": "MiClaveUnica2026"})
    assert act.status_code == 200
    assert client.post("/api/auth/activar", json={"token": raw_token, "password": "OtraClave2026"}).status_code == 400
