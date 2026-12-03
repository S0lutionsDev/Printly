import argparse
import getpass
import sys
from datetime import datetime, timezone

from email_validator import EmailNotValidError, validate_email

from app.core.database import SessionLocal
from app.core.superadmin_security import (
    cifrar_totp_secret,
    generar_totp_secret,
    generar_y_guardar_recovery_codes,
    hash_superadmin_password,
    limpiar_intentos_fallidos,
    provisioning_uri_totp,
)
from app.models.superadmin import Superadmin, SuperadminSesion
from app.services.audit import auditar


def _validar_password(pwd: str) -> str:
    if len(pwd) < 12:
        raise ValueError("La contraseña del superadministrador debe tener al menos 12 caracteres.")
    return pwd


def _cmd_crear(args) -> int:
    try:
        email = validate_email(args.email, check_deliverability=False).normalized.lower()
    except EmailNotValidError as exc:
        print(f"Error de email: {exc}", file=sys.stderr)
        return 1

    password = args.password or getpass.getpass("Contraseña (mín. 12 caracteres): ")
    try:
        _validar_password(password)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    db = SessionLocal()
    try:
        existente = db.query(Superadmin).filter(Superadmin.email == email).first()
        if existente:
            print(f"Error: ya existe un superadministrador con email {email}.", file=sys.stderr)
            return 1

        secret = generar_totp_secret()
        admin = Superadmin(
            email=email,
            nombre=args.nombre.strip(),
            password_hash=hash_superadmin_password(password),
            totp_secret_enc=cifrar_totp_secret(secret),
            activo=True,
        )
        db.add(admin)
        db.flush()

        codes = generar_y_guardar_recovery_codes(db, admin)
        auditar(
            db,
            actor_id=admin.id,
            accion="cli.superadmin.creado",
            entidad_tipo="superadmin",
            entidad_id=admin.id,
            detalle={"email": email},
        )
        db.commit()

        print(f"\nSuperadministrador creado: {admin.nombre} <{admin.email}> (id={admin.id})")
        print(f"Secreto TOTP (Base32): {secret}")
        print(f"URI otpauth (para QR en app autenticadora):\n  {provisioning_uri_totp(secret, admin.email)}")
        print("\nCódigos de recuperación (guardalos en lugar seguro, no vuelven a mostrarse):")
        for c in codes:
            print(f"  - {c}")
        return 0
    finally:
        db.close()


def _cmd_reset_totp(args) -> int:
    email = args.email.strip().lower()
    db = SessionLocal()
    try:
        admin = db.query(Superadmin).filter(Superadmin.email == email).first()
        if not admin:
            print(f"Error: no existe superadministrador {email}.", file=sys.stderr)
            return 1

        secret = generar_totp_secret()
        admin.totp_secret_enc = cifrar_totp_secret(secret)
        admin.totp_ultimo_step = None
        ahora = datetime.now(timezone.utc)
        db.query(SuperadminSesion).filter(
            SuperadminSesion.superadmin_id == admin.id,
            SuperadminSesion.revocada_en.is_(None),
        ).update({"revocada_en": ahora}, synchronize_session=False)

        codes = generar_y_guardar_recovery_codes(db, admin)
        auditar(
            db,
            actor_id=admin.id,
            accion="cli.superadmin.reset_totp",
            entidad_tipo="superadmin",
            entidad_id=admin.id,
            detalle={"email": email},
        )
        db.commit()

        print(f"\nTOTP reseteado para {admin.email} (sesiones activas revocadas).")
        print(f"Nuevo secreto TOTP (Base32): {secret}")
        print(f"URI otpauth:\n  {provisioning_uri_totp(secret, admin.email)}")
        print("\nNuevos códigos de recuperación:")
        for c in codes:
            print(f"  - {c}")
        return 0
    finally:
        db.close()


def _cmd_desbloquear(args) -> int:
    email = args.email.strip().lower()
    db = SessionLocal()
    try:
        admin = db.query(Superadmin).filter(Superadmin.email == email).first()
        if not admin:
            print(f"Error: no existe superadministrador {email}.", file=sys.stderr)
            return 1
        limpiar_intentos_fallidos(admin)
        auditar(
            db,
            actor_id=admin.id,
            accion="cli.superadmin.desbloqueado",
            entidad_tipo="superadmin",
            entidad_id=admin.id,
        )
        db.commit()
        print(f"Superadministrador {admin.email} desbloqueado.")
        return 0
    finally:
        db.close()


def _cmd_desactivar(args) -> int:
    email = args.email.strip().lower()
    db = SessionLocal()
    try:
        admin = db.query(Superadmin).filter(Superadmin.email == email).first()
        if not admin:
            print(f"Error: no existe superadministrador {email}.", file=sys.stderr)
            return 1
        admin.activo = False
        ahora = datetime.now(timezone.utc)
        db.query(SuperadminSesion).filter(
            SuperadminSesion.superadmin_id == admin.id,
            SuperadminSesion.revocada_en.is_(None),
        ).update({"revocada_en": ahora}, synchronize_session=False)
        auditar(
            db,
            actor_id=admin.id,
            accion="cli.superadmin.desactivado",
            entidad_tipo="superadmin",
            entidad_id=admin.id,
        )
        db.commit()
        print(f"Superadministrador {admin.email} desactivado y sesiones revocadas.")
        return 0
    finally:
        db.close()


def _cmd_listar(_args) -> int:
    db = SessionLocal()
    try:
        rows = db.query(Superadmin).order_by(Superadmin.id).all()
        if not rows:
            print("No hay superadministradores registrados.")
            return 0
        for row in rows:
            estado = "activo" if row.activo else "inactivo"
            totp = "TOTP OK" if row.totp_secret_enc else "sin TOTP"
            print(f"[{row.id}] {row.email} ({row.nombre}) - {estado} - {totp}")
        return 0
    finally:
        db.close()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="CLI administrativo de Printly")
    subparsers = parser.add_subparsers(dest="grupo", required=True)

    sa_parser = subparsers.add_parser("superadmin", help="Gestión de operadores de plataforma")
    sa_sub = sa_parser.add_subparsers(dest="accion", required=True)

    p_crear = sa_sub.add_parser("crear", help="Crea un superadministrador con TOTP y recovery codes")
    p_crear.add_argument("--email", required=True)
    p_crear.add_argument("--nombre", required=True)
    p_crear.add_argument("--password", required=False, help="Opcional; si falta se solicita de forma oculta")
    p_crear.set_defaults(func=_cmd_crear)

    p_reset = sa_sub.add_parser("reset-totp", help="Regenera secreto TOTP y recovery codes")
    p_reset.add_argument("--email", required=True)
    p_reset.set_defaults(func=_cmd_reset_totp)

    p_unlock = sa_sub.add_parser("desbloquear", help="Limpia intentos fallidos y bloqueo temporal")
    p_unlock.add_argument("--email", required=True)
    p_unlock.set_defaults(func=_cmd_desbloquear)

    p_deact = sa_sub.add_parser("desactivar", help="Desactiva la cuenta y revoca sesiones")
    p_deact.add_argument("--email", required=True)
    p_deact.set_defaults(func=_cmd_desactivar)

    p_list = sa_sub.add_parser("listar", help="Lista superadministradores")
    p_list.set_defaults(func=_cmd_listar)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
