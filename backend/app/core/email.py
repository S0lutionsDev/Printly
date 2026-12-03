import html
import logging
import os
import re
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage
from typing import Any, Dict, List, Optional

from app.core.config import settings

logger = logging.getLogger("printly.email")

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def extraer_email(contacto: Optional[str]) -> Optional[str]:
    """Extrae la primera dirección de email válida de un texto de contacto."""
    if not contacto:
        return None
    m = EMAIL_RE.search(str(contacto))
    return m.group(0).strip().lower() if m else None


def _mask_email(email: str) -> str:
    parts = email.split("@")
    if len(parts) == 2 and len(parts[0]) > 2:
        return f"{parts[0][:2]}***@{parts[1]}"
    return email


def _fmt_money(val: Any) -> str:
    try:
        num = float(val or 0)
        s = f"{num:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
        if s.endswith(",00"):
            s = s[:-3]
        return f"${s}"
    except Exception:
        return "$0"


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

    logger.info(f"Email registrado (mock) para {_mask_email(to)}: {subject}")


def _dispatch_email(subject: str, to_email: str, text_body: str, html_body: Optional[str] = None):
    """Envía un email por SMTP si está configurado; caso contrario lo registra en emails_mock.log."""
    to_clean = extraer_email(to_email)
    if not to_clean:
        return

    smtp_host = (getattr(settings, "SMTP_HOST", "") or "").strip()
    if not smtp_host or getattr(settings, "ENVIRONMENT", "") == "testing":
        _log_email(subject, to_clean, text_body)
        return

    from_email = (getattr(settings, "SMTP_FROM_EMAIL", "") or getattr(settings, "SMTP_USER", "") or "").strip()
    if not from_email:
        logger.warning("SMTP_HOST configurado pero falta SMTP_FROM_EMAIL / SMTP_USER; usando mock log.")
        _log_email(subject, to_clean, text_body)
        return

    from_name = (getattr(settings, "SMTP_FROM_NAME", "") or "Print Go").strip()
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"{from_name} <{from_email}>" if from_name else from_email
    msg["To"] = to_clean
    msg.set_content(text_body)
    if html_body:
        msg.add_alternative(html_body, subtype="html")

    port = int(getattr(settings, "SMTP_PORT", 587) or 587)
    user = (getattr(settings, "SMTP_USER", "") or "").strip()
    password = getattr(settings, "SMTP_PASSWORD", "") or ""
    use_ssl = bool(getattr(settings, "SMTP_USE_SSL", False))
    use_tls = bool(getattr(settings, "SMTP_USE_TLS", True))

    try:
        if use_ssl:
            with smtplib.SMTP_SSL(smtp_host, port, timeout=15) as server:
                if user and password:
                    server.login(user, password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, port, timeout=15) as server:
                server.ehlo()
                if use_tls:
                    server.starttls()
                    server.ehlo()
                if user and password:
                    server.login(user, password)
                server.send_message(msg)
        logger.info(f"Email SMTP enviado a {_mask_email(to_clean)}: {subject}")
    except Exception as exc:
        logger.error(f"Error enviando email SMTP a {_mask_email(to_clean)}: {exc}")
        _log_email(f"[FALLO SMTP] {subject}", to_clean, text_body)


def send_verification_email(to_email: str, token: str, subdominio: str):
    link = settings.get_public_url(subdominio, f"/verificar/{token}")
    logger.info(f"[AUTH] Link de verificación para {_mask_email(to_email)}: {link}")
    body = (
        f"Hola,\n\n"
        f"Para verificar tu cuenta en Print Go ({subdominio}), hacé clic en este enlace:\n"
        f"{link}\n\n"
        f"Este enlace expira en 24 horas. Si no solicitaste este registro, podés ignorar este mensaje.\n"
    )
    _dispatch_email("Verificá tu cuenta de Print Go", to_email, body)


def send_order_confirmation_email(
    to_email: str,
    *,
    nombre: str,
    codigo_pedido: str,
    token_seguimiento: str,
    subdominio: str,
    nombre_negocio: str,
    sucursal_nombre: str,
    sucursal_direccion: str = "",
    precio_estimado: float = 0.0,
    archivos: Optional[List[Dict[str, Any]]] = None,
    descripcion: str = "",
):
    """Envía al cliente el comprobante y detalle completo del pedido recién creado."""
    tracking_url = settings.get_public_url(subdominio, f"/?seguimiento={token_seguimiento}")
    items = archivos or []
    comercio = nombre_negocio or subdominio

    lineas_txt = []
    filas_html = []
    for a in items:
        nom = a.get("nombre", "Archivo")
        pags = a.get("paginas", 1)
        copias = a.get("copias", 1)
        color_txt = "Color" if a.get("color") else "B/N"
        faz_txt = "Doble faz" if a.get("dobleFaz") else "Simple"
        tam_txt = a.get("tamano", "A4")
        sub_txt = _fmt_money(a.get("subtotal", 0))
        extras = [op.get("nombre") + (f": {op.get('valor')}" if op.get("tipo") != "checkbox" and op.get("valor") else "")
                  for op in (a.get("opciones") or []) if op.get("nombre")]
        extra_str = f" · {', '.join(extras)}" if extras else ""
        lineas_txt.append(f"- {nom} ({pags} pág, {copias} copia/s, {color_txt}, {faz_txt}, {tam_txt}{extra_str}) -> {sub_txt}")
        filas_html.append(
            f"<tr>"
            f"<td style='padding:8px 10px;border-bottom:1px solid #e5e7eb;'>"
            f"<strong>{html.escape(str(nom))}</strong><br>"
            f"<span style='font-size:12px;color:#6b7280;'>{pags} pág · {copias} copia(s) · {color_txt} · {faz_txt} · {html.escape(str(tam_txt))}{html.escape(extra_str)}</span>"
            f"</td>"
            f"<td style='padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600;white-space:nowrap;'>{sub_txt}</td>"
            f"</tr>"
        )

    sucursal_full = f"{sucursal_nombre} ({sucursal_direccion})" if sucursal_direccion else sucursal_nombre
    text_body = (
        f"Hola {nombre or 'Cliente'},\n\n"
        f"¡Recibimos tu pedido #{codigo_pedido} en {comercio}!\n\n"
        f"Sucursal de retiro: {sucursal_full}\n"
        f"Total estimado: {_fmt_money(precio_estimado)}\n\n"
        f"Detalle de archivos:\n"
        + "\n".join(lineas_txt)
        + (f"\n\nNotas: {descripcion}" if descripcion else "")
        + f"\n\nSeguí el estado de tu pedido en:\n{tracking_url}\n\n"
        f"Te avisaremos por este medio cuando esté listo para retirar.\n"
    )

    notas_html = (
        f"<p style='margin:12px 0;padding:10px 12px;background:#f9fafb;border-radius:6px;font-size:13px;color:#374151;'>"
        f"<strong>Notas:</strong> {html.escape(descripcion)}</p>"
        if descripcion else ""
    )

    html_body = f"""
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#111827;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <div style="background:#b23a2e;color:#ffffff;padding:18px 22px;">
        <h2 style="margin:0;font-size:18px;">Pedido #{html.escape(codigo_pedido)} recibido</h2>
        <p style="margin:4px 0 0;font-size:13px;opacity:0.9;">{html.escape(comercio)}</p>
      </div>
      <div style="padding:20px 22px;">
        <p style="margin-top:0;">Hola <strong>{html.escape(nombre or 'Cliente')}</strong>, recibimos tu trabajo correctamente.</p>
        <p style="font-size:14px;color:#374151;margin:8px 0;">
          <strong>Sucursal de retiro:</strong> {html.escape(sucursal_full)}
        </p>
        <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:14px;">
          {''.join(filas_html)}
          <tr>
            <td style="padding:10px;font-weight:700;">Total estimado</td>
            <td style="padding:10px;text-align:right;font-weight:700;color:#b23a2e;font-size:16px;">{_fmt_money(precio_estimado)}</td>
          </tr>
        </table>
        {notas_html}
        <div style="margin:20px 0;text-align:center;">
          <a href="{html.escape(tracking_url)}" style="display:inline-block;background:#b23a2e;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px;">
            Ver estado del pedido
          </a>
        </div>
        <p style="font-size:12px;color:#6b7280;margin-bottom:0;">
          Te enviaremos otro correo apenas tu pedido esté listo para retirar.
        </p>
      </div>
    </div>
    """

    _dispatch_email(f"Detalle de tu pedido #{codigo_pedido} — {comercio}", to_email, text_body, html_body)


def send_status_update_email(
    to_email: str,
    nombre: str,
    codigo_pedido: str,
    nuevo_estado: str,
    subdominio: str,
    *,
    nombre_negocio: str = "",
    sucursal_nombre: str = "",
    sucursal_direccion: str = "",
    token_seguimiento: str = "",
):
    estados_print = {
        "en_cola": "ha sido ingresado a la cola de impresión",
        "imprimiendo": "se está imprimiendo",
        "listo": "ya está LISTO para retirar",
        "entregado": "fue entregado con éxito",
    }

    estado_texto = estados_print.get(nuevo_estado)
    if not estado_texto:
        return

    comercio = nombre_negocio or subdominio
    sucursal_full = f"{sucursal_nombre} ({sucursal_direccion})" if sucursal_direccion else sucursal_nombre
    tracking_url = settings.get_public_url(subdominio, f"/?seguimiento={token_seguimiento}") if token_seguimiento else settings.get_public_url(subdominio, "/")

    text_body = (
        f"Hola {nombre or 'Cliente'},\n\n"
        f"Tu pedido #{codigo_pedido} en {comercio} {estado_texto}.\n"
        + (f"Sucursal de retiro: {sucursal_full}\n" if sucursal_full else "")
        + f"\nPodés ver el detalle acá:\n{tracking_url}\n\n"
        f"¡Gracias por elegir {comercio}!"
    )

    html_body = f"""
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
      <div style="background:#166534;color:#ffffff;padding:18px 22px;">
        <h2 style="margin:0;font-size:18px;">Tu pedido #{html.escape(codigo_pedido)} está listo</h2>
        <p style="margin:4px 0 0;font-size:13px;opacity:0.9;">{html.escape(comercio)}</p>
      </div>
      <div style="padding:20px 22px;">
        <p style="margin-top:0;">Hola <strong>{html.escape(nombre or 'Cliente')}</strong>,</p>
        <p style="font-size:15px;">Tu pedido <strong>#{html.escape(codigo_pedido)}</strong> {html.escape(estado_texto)}.</p>
        {f'<p style="font-size:14px;color:#374151;"><strong>Retirar en:</strong> {html.escape(sucursal_full)}</p>' if sucursal_full else ''}
        <div style="margin:20px 0;text-align:center;">
          <a href="{html.escape(tracking_url)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px;">
            Ver mi pedido
          </a>
        </div>
      </div>
    </div>
    """

    subject = (
        f"¡Tu pedido #{codigo_pedido} está listo para retirar! — {comercio}"
        if nuevo_estado == "listo"
        else f"Actualización de Pedido #{codigo_pedido} — {comercio}"
    )
    _dispatch_email(subject, to_email, text_body, html_body)
