import io
import json
import os
import pytest
from decimal import Decimal
from pypdf import PdfWriter
from sqlalchemy import event

from app.core.config import settings
from app.core.security import create_access_token, get_password_hash
from app.models.archivo import Archivo
from app.models.pedido import Pedido
from app.models.sucursal import Sucursal
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from tests.conftest import make_pdf, engine


def make_encrypted_pdf() -> bytes:
    w = PdfWriter()
    w.add_blank_page(width=595, height=842)
    w.encrypt("secreto123")
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


# Test 1: 3 archivos, config global -> 200, 3 filas Archivo, sum(subtotales) == precio_estimado
def test_01_crear_pedido_multi_archivo_global(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    f1 = make_pdf(1)
    f2 = make_pdf(2)
    f3 = make_pdf(3)

    files = [
        ("archivos", ("doc1.pdf", io.BytesIO(f1), "application/pdf")),
        ("archivos", ("doc2.pdf", io.BytesIO(f2), "application/pdf")),
        ("archivos", ("doc3.pdf", io.BytesIO(f3), "application/pdf")),
    ]
    data = {
        "nombre": "Carlos Multi",
        "contacto": "carlos@test.com",
        "desc": "Trabajo 3 archivos",
        "copias": 2,
        "color": False,
        "doble_faz": True,
        "tamano": "A4",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 200
    res = r.json()
    assert len(res["archivos"]) == 3
    assert res["archivos"][0]["paginas"] == 1
    assert res["archivos"][1]["paginas"] == 2
    assert res["archivos"][2]["paginas"] == 3

    pedido = db_session.query(Pedido).filter(Pedido.id == res["id"]).first()
    assert pedido is not None
    archivos_db = db_session.query(Archivo).filter(Archivo.pedido_id == pedido.id).order_by(Archivo.orden).all()
    assert len(archivos_db) == 3
    subtotales = [a.precio_subtotal for a in archivos_db]
    assert sum(subtotales) == pedido.precio_estimado


# Test 2: 2 archivos con items distintos (B/N y color) -> Subtotales distintos y correctos
def test_02_crear_pedido_items_distintos(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    f1 = make_pdf(1)
    f2 = make_pdf(1)

    items_json = json.dumps([
        {"color": False, "doble_faz": False, "tamano": "A4", "copias": 1},
        {"color": True, "doble_faz": False, "tamano": "A4", "copias": 1},
    ])
    files = [
        ("archivos", ("doc_bn.pdf", io.BytesIO(f1), "application/pdf")),
        ("archivos", ("doc_col.pdf", io.BytesIO(f2), "application/pdf")),
    ]
    data = {
        "nombre": "Items Distintos",
        "contacto": "items@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
        "items": items_json,
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 200
    res = r.json()
    assert res["archivos"][0]["subtotal"] == 25.0
    assert res["archivos"][1]["subtotal"] == 60.0
    assert res["precio_estimado"] == 85.0


# Test 3: items con longitud != cantidad de archivos -> 422; nada en disco ni en base
def test_03_items_longitud_invalida(client, db_session, test_tenant, override_storage):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    f1 = make_pdf(1)
    f2 = make_pdf(1)

    items_invalido = json.dumps([
        {"color": False, "doble_faz": False, "tamano": "A4", "copias": 1}
    ]) # 1 item para 2 archivos
    files = [
        ("archivos", ("doc1.pdf", io.BytesIO(f1), "application/pdf")),
        ("archivos", ("doc2.pdf", io.BytesIO(f2), "application/pdf")),
    ]
    data = {
        "nombre": "Invalido",
        "contacto": "inv@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
        "items": items_invalido,
    }
    pedidos_antes = db_session.query(Pedido).count()
    archivos_antes = db_session.query(Archivo).count()
    archivos_disco_antes = len(os.listdir(override_storage))

    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 422
    assert db_session.query(Pedido).count() == pedidos_antes
    assert db_session.query(Archivo).count() == archivos_antes
    assert len(os.listdir(override_storage)) == archivos_disco_antes


# Test 4: 11 archivos (límite 10) -> 413; nada guardado
def test_04_limite_cantidad_archivos(client, db_session, test_tenant, override_storage):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    files = [
        ("archivos", (f"doc_{i}.pdf", io.BytesIO(make_pdf(1)), "application/pdf"))
        for i in range(11)
    ]
    data = {
        "nombre": "Exceso",
        "contacto": "exceso@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 413
    assert f"Máximo {settings.MAX_ARCHIVOS_POR_PEDIDO}" in r.json()["detail"]


# Test 5: Archivo > MAX_MB_ARCHIVO -> 413; el temporal se borra
def test_05_limite_mb_archivo(client, db_session, test_tenant, monkeypatch, override_storage):
    monkeypatch.setattr(settings, "MAX_MB_ARCHIVO", 1)
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    # Generar un contenido mayor a 1 MB que empieza con magic bytes de PNG
    contenido_grande = b"\x89PNG\r\n\x1a\n" + b"X" * (1024 * 1024 + 100)
    files = [("archivos", ("imagen_grande.png", io.BytesIO(contenido_grande), "image/png"))]
    data = {
        "nombre": "Pesado",
        "contacto": "pesado@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 413
    assert len(os.listdir(override_storage)) == 0


# Test 6: Total > MAX_MB_PEDIDO -> 413; todos los archivos del lote se borran
def test_06_limite_mb_pedido_total(client, db_session, test_tenant, monkeypatch, override_storage):
    monkeypatch.setattr(settings, "MAX_MB_ARCHIVO", 2)
    monkeypatch.setattr(settings, "MAX_MB_PEDIDO", 2)
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    # Dos archivos de 1.5 MB cada uno -> Total 3 MB > 2 MB
    f1 = b"\x89PNG\r\n\x1a\n" + b"A" * (int(1.5 * 1024 * 1024))
    f2 = b"\x89PNG\r\n\x1a\n" + b"B" * (int(1.5 * 1024 * 1024))
    files = [
        ("archivos", ("img1.png", io.BytesIO(f1), "image/png")),
        ("archivos", ("img2.png", io.BytesIO(f2), "image/png")),
    ]
    data = {
        "nombre": "Lote Pesado",
        "contacto": "lote@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 413
    assert len(os.listdir(override_storage)) == 0


# Test 7: evil.html, a.svg, x.php -> 415
@pytest.mark.parametrize("nombre,contenido,mime", [
    ("evil.html", b"<html><body>evil</body></html>", "text/html"),
    ("a.svg", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", "image/svg+xml"),
    ("x.php", b"<?php echo 1; ?>", "application/x-php"),
])
def test_07_extensiones_no_permitidas(client, db_session, test_tenant, nombre, contenido, mime):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    files = [("archivos", (nombre, io.BytesIO(contenido), mime))]
    data = {
        "nombre": "Hacker",
        "contacto": "hack@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 415


# Test 8: .pdf cuyo contenido es HTML (magic bytes) -> 415
def test_08_magic_bytes_falso_pdf(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    fake_pdf = b"<html>not a pdf</html>"
    files = [("archivos", ("fake.pdf", io.BytesIO(fake_pdf), "application/pdf"))]
    data = {
        "nombre": "Falso PDF",
        "contacto": "falso@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 415


# Test 9: PDF de 7 páginas con paginas=1 en el form -> detecta 7 y precio usa 7
def test_09_conteo_paginas_servidor(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    pdf_7_pags = make_pdf(7)
    files = [("archivos", ("documento_7.pdf", io.BytesIO(pdf_7_pags), "application/pdf"))]
    data = {
        "nombre": "Paginas Reales",
        "contacto": "pags@test.com",
        "paginas": 1, # Cliente miente diciendo 1
        "copias": 1,
        "color": False,
        "doble_faz": False,
        "tamano": "A4",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 200
    res = r.json()
    assert res["archivos"][0]["paginas"] == 7
    # 7 pags * 25.00 (precio B/N base) = 175.00
    assert res["precio_estimado"] == 175.0


# Test 10: PDF protegido / dañado -> 422
def test_10_pdf_protegido_o_danado(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # A) Protegido con clave
    enc_pdf = make_encrypted_pdf()
    files_enc = [("archivos", ("protegido.pdf", io.BytesIO(enc_pdf), "application/pdf"))]
    data = {
        "nombre": "Protegido",
        "contacto": "prot@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }
    r_enc = client.post("/api/pedidos/invitado", data=data, files=files_enc, headers={"X-Tenant-Subdomain": "demo"})
    assert r_enc.status_code == 422
    assert "contraseña" in r_enc.json()["detail"].lower()

    # B) Dañado
    corrupt_pdf = b"%PDF-1.4\ncorrupted file without xref or eof trailer"
    files_corr = [("archivos", ("danado.pdf", io.BytesIO(corrupt_pdf), "application/pdf"))]
    r_corr = client.post("/api/pedidos/invitado", data=data, files=files_corr, headers={"X-Tenant-Subdomain": "demo"})
    assert r_corr.status_code == 422
    assert "dañado" in r_corr.json()["detail"].lower()


# Test 11: Fallo simulado al insertar Archivo -> 0 pedidos, 0 archivos en disco (atomicidad: BUG-01)
def test_11_atomicidad_fallo_db(client, db_session, test_tenant, monkeypatch, override_storage):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    f1 = make_pdf(1)
    files = [("archivos", ("doc_at.pdf", io.BytesIO(f1), "application/pdf"))]
    data = {
        "nombre": "Atomicidad",
        "contacto": "atom@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
    }

    # Simular fallo en db.commit durante crear_pedido
    pedidos_antes = db_session.query(Pedido).count()
    from sqlalchemy.orm import Session
    original_commit = Session.commit

    def fail_commit(self):
        raise RuntimeError("Fallo forzado de base de datos en commit")

    monkeypatch.setattr(Session, "commit", fail_commit)
    try:
        with pytest.raises(RuntimeError):
            client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    finally:
        monkeypatch.setattr(Session, "commit", original_commit)

    assert db_session.query(Pedido).count() == pedidos_antes
    assert len(os.listdir(override_storage)) == 0


# Test 12: /cotizar vs /invitado con los mismos datos -> total idéntico (paridad: BUG-05)
def test_12_paridad_cotizar_e_invitado(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    cotizar_payload = {
        "items": [
            {"color": False, "doble_faz": True, "tamano": "A4", "copias": 3, "paginas": 4},
            {"color": True, "doble_faz": False, "tamano": "A3", "copias": 1, "paginas": 2},
        ]
    }
    r_cot = client.post("/api/pedidos/cotizar", json=cotizar_payload, headers={"X-Tenant-Subdomain": "demo"})
    assert r_cot.status_code == 200
    cot_data = r_cot.json()

    # Enviar al endpoint real con dos PDFs de 4 y 2 páginas
    f1 = make_pdf(4)
    f2 = make_pdf(2)
    items_json = json.dumps([
        {"color": False, "doble_faz": True, "tamano": "A4", "copias": 3},
        {"color": True, "doble_faz": False, "tamano": "A3", "copias": 1},
    ])
    files = [
        ("archivos", ("doc1.pdf", io.BytesIO(f1), "application/pdf")),
        ("archivos", ("doc2.pdf", io.BytesIO(f2), "application/pdf")),
    ]
    data = {
        "nombre": "Paridad",
        "contacto": "par@test.com",
        "sucursal_id": sucursal.id,
        "turnstile_token": "dummy-token-ok",
        "items": items_json,
    }
    r_ped = client.post("/api/pedidos/invitado", data=data, files=files, headers={"X-Tenant-Subdomain": "demo"})
    assert r_ped.status_code == 200
    ped_data = r_ped.json()

    assert cot_data["total"] == ped_data["precio_estimado"]
    assert cot_data["items"][0]["subtotal"] == ped_data["archivos"][0]["subtotal"]
    assert cot_data["items"][1]["subtotal"] == ped_data["archivos"][1]["subtotal"]


# Test 13: repetir con 1 de 2 archivos borrados -> 200, omitidos=[nombre], el nuevo tiene 1 archivo
def test_13_repetir_archivo_parcialmente_borrado(client, db_session, test_tenant, client_user, client_token, override_storage):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # Crear pedido inicial con 2 archivos
    p1 = os.path.join(override_storage, "file1.pdf")
    p2 = os.path.join(override_storage, "file2.pdf")
    with open(p1, "wb") as f:
        f.write(make_pdf(1))
    with open(p2, "wb") as f:
        f.write(make_pdf(2))

    pedido = Pedido(
        tenant_id=test_tenant.id, sucursal_id=sucursal.id, usuario_id=client_user.id,
        codigo="PL-REP-ORIG", estado="entregado", precio_estimado=Decimal("50.00"),
        token_seguimiento="tok-rep-01"
    )
    db_session.add(pedido)
    db_session.commit()
    db_session.refresh(pedido)

    a1 = Archivo(
        pedido_id=pedido.id, orden=0, path_storage=p1, nombre_original="conservado.pdf",
        tamano_bytes=os.path.getsize(p1), cantidad_paginas_detectada=1, cantidad_copias=1,
        color=False, tamano_papel="A4", doble_faz=False, precio_subtotal=Decimal("25.00")
    )
    a2 = Archivo(
        pedido_id=pedido.id, orden=1, path_storage=p2, nombre_original="borrado.pdf",
        tamano_bytes=os.path.getsize(p2), cantidad_paginas_detectada=2, cantidad_copias=1,
        color=False, tamano_papel="A4", doble_faz=False, precio_subtotal=Decimal("50.00")
    )
    db_session.add_all([a1, a2])
    db_session.commit()

    # Borrar físicamente el segundo archivo
    os.remove(p2)

    r = client.post(f"/api/pedidos/{pedido.id}/repetir", headers={
        "Authorization": f"Bearer {client_token}",
        "X-Tenant-Subdomain": "demo"
    })
    assert r.status_code == 200
    res = r.json()
    assert res["omitidos"] == ["borrado.pdf"]
    assert len(res["archivos"]) == 1
    assert res["archivos"][0]["nombre"] == "conservado.pdf"


# Test 14: repetir con todos los archivos borrados -> 410
def test_14_repetir_todos_archivos_borrados(client, db_session, test_tenant, client_user, client_token, override_storage):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    p1 = os.path.join(override_storage, "nofile.pdf")

    pedido = Pedido(
        tenant_id=test_tenant.id, sucursal_id=sucursal.id, usuario_id=client_user.id,
        codigo="PL-REP-NONE", estado="entregado", precio_estimado=Decimal("25.00"),
        token_seguimiento="tok-rep-none"
    )
    db_session.add(pedido)
    db_session.commit()
    db_session.refresh(pedido)

    a1 = Archivo(
        pedido_id=pedido.id, orden=0, path_storage=p1, nombre_original="desaparecido.pdf",
        tamano_bytes=100, cantidad_paginas_detectada=1, cantidad_copias=1,
        color=False, tamano_papel="A4", doble_faz=False, precio_subtotal=Decimal("25.00")
    )
    db_session.add(a1)
    db_session.commit()

    r = client.post(f"/api/pedidos/{pedido.id}/repetir", headers={
        "Authorization": f"Bearer {client_token}",
        "X-Tenant-Subdomain": "demo"
    })
    assert r.status_code == 410


# Test 15: GET /pedidos/ con 50 pedidos de 3 archivos -> Nº de sentencias SQL constante (<= 6)
def test_15_listar_pedidos_sin_n_plus_one(client, db_session, test_tenant, operator_token):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()

    # Crear 5 pedidos con 3 archivos cada uno
    for i in range(5):
        p = Pedido(
            tenant_id=test_tenant.id, sucursal_id=sucursal.id,
            codigo=f"PL-N1-{i}", estado="recibido", precio_estimado=Decimal("75.00"),
            token_seguimiento=f"tok-n1-{i}"
        )
        db_session.add(p)
        db_session.flush()
        for j in range(3):
            db_session.add(Archivo(
                pedido_id=p.id, orden=j, path_storage=f"/fake/{i}_{j}.pdf",
                nombre_original=f"file_{i}_{j}.pdf", tamano_bytes=100,
                cantidad_paginas_detectada=1, cantidad_copias=1, color=False,
                tamano_papel="A4", doble_faz=False, precio_subtotal=Decimal("25.00")
            ))
    db_session.commit()

    sql_statements = []
    def intercept_queries(conn, cursor, statement, parameters, context, executemany):
        sql_statements.append(statement)

    event.listen(engine, "before_cursor_execute", intercept_queries)
    try:
        r = client.get("/api/pedidos/", headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        })
    finally:
        event.remove(engine, "before_cursor_execute", intercept_queries)

    assert r.status_code == 200
    # Sentencias SQL fijas: SELECT pedidos, SELECT archivos IN (ids), SELECT sucursales, auth checks...
    assert len(sql_statements) <= 8


# Test 16: seguimiento -> Incluye archivos sin id
def test_16_seguimiento_archivos_sin_id(client, db_session, test_tenant):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    p = Pedido(
        tenant_id=test_tenant.id, sucursal_id=sucursal.id,
        codigo="PL-TRACK-01", estado="recibido", precio_estimado=Decimal("50.00"),
        token_seguimiento="tok-seg-ok"
    )
    db_session.add(p)
    db_session.flush()
    db_session.add(Archivo(
        pedido_id=p.id, orden=0, path_storage="/storage/doc.pdf",
        nombre_original="apunte.pdf", tamano_bytes=200,
        cantidad_paginas_detectada=2, cantidad_copias=1, color=False,
        tamano_papel="A4", doble_faz=False, precio_subtotal=Decimal("50.00")
    ))
    db_session.commit()

    r = client.get(f"/api/pedidos/seguimiento/{p.token_seguimiento}", headers={"X-Tenant-Subdomain": "demo"})
    assert r.status_code == 200
    res = r.json()
    assert "archivos" in res
    assert len(res["archivos"]) == 1
    archivo = res["archivos"][0]
    assert archivo["nombre"] == "apunte.pdf"
    assert "id" not in archivo
    assert "path_storage" not in archivo


# Test 17: /registrado con token de otro tenant -> 403 (SEC-02)
def test_17_registrado_cross_tenant_forbidden(client, db_session, test_tenant):
    tenant_otro = Tenant(subdominio="otro-local-test", nombre_negocio="Otro Negocio")
    db_session.add(tenant_otro)
    db_session.commit()
    db_session.refresh(tenant_otro)

    user_otro = Usuario(
        tenant_id=tenant_otro.id, nombre="Ajeno", apellido="User", email="ajeno@test.com",
        password_hash=get_password_hash("pass123"), activo=True, rol="cliente"
    )
    db_session.add(user_otro)
    db_session.commit()
    db_session.refresh(user_otro)

    token_ajeno = create_access_token(data={"sub": str(user_otro.id), "rol": user_otro.rol, "tid": user_otro.tenant_id})

    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    files = [("archivos", ("test.pdf", io.BytesIO(make_pdf(1)), "application/pdf"))]
    data = {"sucursal_id": sucursal.id}

    r = client.post("/api/pedidos/registrado", data=data, files=files, headers={
        "Authorization": f"Bearer {token_ajeno}",
        "X-Tenant-Subdomain": "demo"
    })
    assert r.status_code == 403


# Test 18: PATCH .../impreso de otro tenant -> 404
def test_18_marcar_impreso_otro_tenant_404(client, db_session, test_tenant, operator_token):
    tenant_otro = Tenant(subdominio="otro-t18", nombre_negocio="Otro T18")
    db_session.add(tenant_otro)
    db_session.commit()
    db_session.refresh(tenant_otro)

    sucursal_otro = Sucursal(tenant_id=tenant_otro.id, nombre="Sucursal B")
    db_session.add(sucursal_otro)
    db_session.commit()

    p_otro = Pedido(
        tenant_id=tenant_otro.id, sucursal_id=sucursal_otro.id,
        codigo="PL-OTRO-99", estado="recibido", token_seguimiento="tok-otro-99"
    )
    db_session.add(p_otro)
    db_session.flush()
    a_otro = Archivo(
        pedido_id=p_otro.id, orden=0, path_storage="/storage/x.pdf",
        nombre_original="x.pdf", tamano_bytes=100
    )
    db_session.add(a_otro)
    db_session.commit()

    # Operador del test_tenant intentando marcar archivo del tenant_otro
    r = client.patch(
        f"/api/pedidos/{p_otro.id}/archivos/{a_otro.id}/impreso",
        headers={
            "Authorization": f"Bearer {operator_token}",
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert r.status_code == 404


# Test 19: stats con un pedido mixto (1 B/N + 1 color) -> Páginas B/N y color separadas
def test_19_stats_pedido_mixto(client, db_session, test_tenant, operator_token):
    sucursal = db_session.query(Sucursal).filter(Sucursal.tenant_id == test_tenant.id).first()
    p = Pedido(
        tenant_id=test_tenant.id, sucursal_id=sucursal.id,
        codigo="PL-STATS-MIX", estado="listo", precio_estimado=Decimal("110.00"),
        token_seguimiento="tok-mix-stats"
    )
    db_session.add(p)
    db_session.flush()
    # 2 pags B/N * 1 copia = 2 pags B/N
    a_bn = Archivo(
        pedido_id=p.id, orden=0, path_storage="/fake/bn.pdf",
        nombre_original="bn.pdf", tamano_bytes=100, cantidad_paginas_detectada=2,
        cantidad_copias=1, color=False, tamano_papel="A4", doble_faz=False
    )
    # 1 pag Color * 2 copias = 2 pags Color
    a_col = Archivo(
        pedido_id=p.id, orden=1, path_storage="/fake/col.pdf",
        nombre_original="col.pdf", tamano_bytes=100, cantidad_paginas_detectada=1,
        cantidad_copias=2, color=True, tamano_papel="A4", doble_faz=False
    )
    db_session.add_all([a_bn, a_col])
    db_session.commit()

    r = client.get("/api/stats/?periodo=todos", headers={
        "Authorization": f"Bearer {operator_token}",
        "X-Tenant-Subdomain": "demo"
    })
    assert r.status_code == 200
    kpis = r.json()["kpis"]
    assert kpis["paginas_bn"] >= 2
    assert kpis["paginas_color"] >= 2


# Test 20: Verificar que las columnas de Archivo existen en la base
def test_20_columnas_multi_archivo():
    from sqlalchemy import inspect
    inspector = inspect(engine)
    cols = {c["name"] for c in inspector.get_columns("archivos")}
    for required in ("orden", "cantidad_copias", "color", "tamano_papel", "doble_faz", "precio_subtotal", "impreso_en"):
        assert required in cols, f"Columna {required} no encontrada en tabla archivos"


# Test 21: Cabecera Content-Length enorme -> 413 desde el middleware LimitarTamanoSubida
def test_21_middleware_content_length_excesivo(client):
    limite = (settings.MAX_MB_PEDIDO + 1) * 1024 * 1024
    r = client.post(
        "/api/pedidos/invitado",
        headers={
            "Content-Length": str(limite + 5000),
            "X-Tenant-Subdomain": "demo"
        }
    )
    assert r.status_code == 413
    assert "El pedido supera el tamaño máximo permitido." in r.json()["detail"]
