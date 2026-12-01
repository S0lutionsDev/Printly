import os
import logging
from datetime import datetime, timezone
from app.core.config import settings

logger = logging.getLogger("printly.email")

def _mask_email(email: str) -> str:
    parts = email.split("@")
    if len(parts) == 2 and len(parts[0]) > 2:
        return f"{parts[0][:2]}***@{parts[1]}"
    return email

def _log_email(subject: str, to: str, body: str):
    storage_base = getattr(settings, "STORAGE_PATH", "storage")
    mock_file = os.path.join(storage_base, "emails_mock.log")
    try:
        os.makedirs(storage_base, exist_ok=True)
        with open(mock_file, "a", encoding="utf-8") as f:
            f.write("-" * 50 + "\n")
            f.write(f"Date: {datetime.now(timezone.utc).isoformat()}\n")
            f.write(f"To: {to}\n")
            f.write(f"Subject: {subject}\n")
            f.write("Body:\n")
            f.write(body + "\n")
            f.write("-" * 50 + "\n\n")
    except Exception as e:
        logger.warning(f"No se pudo escribir en mock log de emails: {e}")

    logger.info(f"Email despachado a {_mask_email(to)}: {subject}")

def send_verification_email(to_email: str, token: str, subdominio: str):
    # Genera la URL pública adecuada según configuración (BUG-03)
    link = settings.get_public_url(subdominio, f"/verificar/{token}")
    logger.info(f"[AUTH] Link de verificación para {_mask_email(to_email)}: {link}")
    body = (
        f"Hola,\n\n"
        f"Para verificar tu cuenta en Printly ({subdominio}), hacé clic en este enlace:\n"
        f"{link}\n\n"
        f"Este enlace expira en 24 horas. Si no solicitaste este registro, podés ignorar este mensaje.\n"
    )
    _log_email("Verificá tu cuenta de Printly", to_email, body)

def send_status_update_email(to_email: str, nombre: str, codigo_pedido: str, nuevo_estado: str, subdominio: str):
    estados_print = {
        'en_cola': 'ha sido ingresado a la cola de impresión',
        'imprimiendo': 'se está imprimiendo',
        'listo': 'ya está LISTO para retirar',
        'entregado': 'fue entregado con éxito'
    }
    
    estado_texto = estados_print.get(nuevo_estado)
    if not estado_texto:
        return
        
    body = (
        f"Hola {nombre},\n\n"
        f"Tu pedido {codigo_pedido} en {subdominio} {estado_texto}.\n\n"
        f"¡Gracias por confiar en Printly!"
    )
    _log_email(f"Actualización de Pedido: {codigo_pedido}", to_email, body)
