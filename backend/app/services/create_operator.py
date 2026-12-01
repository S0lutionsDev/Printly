import argparse
import getpass
import os
import sys
from app.core.config import settings
from app.core.database import SessionLocal
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.precios import PreciosConfig
from app.models.contador import TenantContador
from app.models.usuario import Usuario
from app.core.security import get_password_hash

def create_or_update_operator(email: str, password: str, subdominio: str = "demo", nombre: str = "Operador", apellido: str = "Admin", rol: str = "operador"):
    db = SessionLocal()
    try:
        # 1. Asegurar Tenant
        tenant = db.query(Tenant).filter(Tenant.subdominio == subdominio).first()
        if not tenant:
            print(f"[*] Creando tenant '{subdominio}'...")
            tenant = Tenant(
                subdominio=subdominio,
                nombre_negocio=f"Printly {subdominio.capitalize()}",
                estado="activo",
                plan="inicial",
                activo=True,
            )
            db.add(tenant)
            db.commit()
            db.refresh(tenant)

            # Sucursal inicial
            suc = Sucursal(
                tenant_id=tenant.id,
                nombre="Casa Central",
                direccion="Av. Principal 123"
            )
            # Configuración de precios inicial
            precios = PreciosConfig(
                tenant_id=tenant.id,
                precio_bn_pagina=25.00,
                precio_color_pagina=60.00,
                recargo_a3=1.60,
                recargo_oficio=1.15,
                descuento_doble_faz=1.00,
                ofrece_a3=True,
                ofrece_oficio=True
            )
            # Contador de pedidos
            contador = TenantContador(tenant_id=tenant.id, ultimo_codigo=0)
            db.add_all([suc, precios, contador])
            db.commit()
            storage_dir = getattr(settings, "STORAGE_DIR", getattr(settings, "STORAGE_PATH", "storage"))
            os.makedirs(os.path.join(storage_dir, f"t_{tenant.id}"), exist_ok=True)
            print(f"[+] Tenant y configuración inicial creados para '{subdominio}'.")

        # 2. Crear o actualizar Usuario
        email_clean = email.lower().strip()
        user = db.query(Usuario).filter(
            Usuario.email == email_clean,
            Usuario.tenant_id == tenant.id
        ).first()

        if user:
            print(f"[*] Actualizando usuario existente '{email_clean}'...")
            user.password_hash = get_password_hash(password)
            user.rol = rol
            user.email_verificado = True
            user.activo = True
            if nombre:
                user.nombre = nombre
            if apellido:
                user.apellido = apellido
            db.commit()
            print(f"[+] Usuario '{email_clean}' actualizado exitosamente con rol '{rol}'.")
        else:
            print(f"[*] Creando nuevo usuario '{email_clean}'...")
            user = Usuario(
                tenant_id=tenant.id,
                nombre=nombre,
                apellido=apellido,
                email=email_clean,
                password_hash=get_password_hash(password),
                email_verificado=True,
                activo=True,
                rol=rol
            )
            db.add(user)
            db.commit()
            print(f"[+] Usuario '{email_clean}' creado exitosamente con rol '{rol}'.")
    finally:
        db.close()

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Crear o actualizar usuario operador/admin en Printly")
    parser.add_argument("--email", required=True, help="Email del operador/admin")
    parser.add_argument("--password", default=None, help="Contraseña (si se omite, se solicita de forma segura)")
    parser.add_argument("--subdominio", default="demo", help="Subdominio del comercio (def: demo)")
    parser.add_argument("--nombre", default="Operador", help="Nombre")
    parser.add_argument("--apellido", default="Admin", help="Apellido")
    parser.add_argument("--rol", default="operador", choices=["operador", "admin"], help="Rol (operador o admin)")

    args = parser.parse_args()
    pwd = args.password
    if not pwd:
        pwd = getpass.getpass("Contraseña para el usuario (mínimo 8 caracteres): ")
    if len(pwd) < 8:
        print("Error: la contraseña debe tener al menos 8 caracteres.", file=sys.stderr)
        sys.exit(1)

    create_or_update_operator(
        email=args.email,
        password=pwd,
        subdominio=args.subdominio,
        nombre=args.nombre,
        apellido=args.apellido,
        rol=args.rol
    )

