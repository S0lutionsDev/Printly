import os
from typing import List, Union, Set
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import field_validator

WEAK_KEYS: Set[str] = {
    "",
    "super_secret_jwt_key_for_mvp",
    "change_this_to_a_secure_random_key_in_production",
    "generate_a_random_32_byte_hex_string_using_openssl_rand_hex_32",
}

class Settings(BaseSettings):
    PROJECT_NAME: str = "Printly API"
    ENVIRONMENT: str = "production" # development | production | testing
    DATABASE_URL: str = "postgresql://postgres:postgres@db:5432/printly"
    SECRET_KEY: str = "super_secret_jwt_key_for_mvp"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 # 24 horas (reducido de 7 días, ver SEC-08)
    ALLOW_SUBDOMAIN_HEADER: bool = False
    
    PUBLIC_BASE_URL_TEMPLATE: str = "https://{subdominio}.printly.ar"
    STORAGE_PATH: str = "storage"
    STORAGE_DIR: str = "storage" # Alias para compatibilidad con F-05
    MAX_UPLOAD_SIZE_BYTES: int = 25 * 1024 * 1024 # 25 MB (SEC-05)
    DEFAULT_TIMEZONE: str = "America/Argentina/Buenos_Aires" # BUG-04

    # Multitenant y Superadmin (05 / 06)
    BASE_DOMAIN: str = "printly.ar"
    ADMIN_HOST: str = "admin.printly.ar"
    ALLOW_SUPERADMIN_LOCAL: bool = True
    SUPERADMIN_TOTP_KEY: str = ""
    SUPERADMIN_SESSION_IDLE_MIN: int = 15
    SUPERADMIN_SESSION_MAX_HOURS: int = 8
    BACKUP_DIR: str = "/backups"
    BACKUP_AGE_RECIPIENTS: str = ""
    BACKUP_RETENTION_DAILY: int = 7
    BACKUP_RETENTION_WEEKLY: int = 4
    BACKUP_RETENTION_MONTHLY: int = 6
    TENANT_DELETE_GRACE_DAYS: int = 30

    # Límites multi-archivo (F-05)
    MAX_ARCHIVOS_POR_PEDIDO: int = 10
    MAX_MB_ARCHIVO: int = 25
    MAX_MB_PEDIDO: int = 100
    MAX_PAGINAS_ARCHIVO: int = 500
    MAX_COPIAS_ITEM: int = 1000

    CORS_ORIGINS: Union[List[str], str] = [
        "http://localhost:4050",
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:4050",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:5173",
    ]

    TURNSTILE_SECRET_KEY: str = "1x0000000000000000000000000000000AA"
    TURNSTILE_SITE_KEY: str = "1x00000000000000000000AA"
    ALLOW_TEST_TURNSTILE: bool = False

    # Notificaciones por Email (SMTP)
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM_EMAIL: str = ""
    SMTP_FROM_NAME: str = "Print Go"
    SMTP_USE_TLS: bool = True
    SMTP_USE_SSL: bool = False

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def assemble_database_url(cls, v: str) -> str:
        if isinstance(v, str) and v.startswith("postgresql://"):
            return v.replace("postgresql://", "postgresql+psycopg2://", 1)
        return v

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> List[str]:
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",") if i.strip()]
        elif isinstance(v, (list, str)):
            return v
        raise ValueError(v)

    def validate_security(self):
        """
        Valida que la configuración de seguridad sea estricta (SEC-03).
        En testing se omiten estas comprobaciones.
        En development se advierte en log.
        En production se exige estrictamente clave segura >= 32 caracteres y sin valores por defecto.
        """
        if self.ENVIRONMENT == "testing":
            return

        if self.ENVIRONMENT == "development":
            if self.SECRET_KEY in WEAK_KEYS or len(self.SECRET_KEY) < 32:
                import logging
                logging.getLogger("printly").warning("Aviso: SECRET_KEY por defecto o débil detectada en desarrollo.")
            return

        if self.ENVIRONMENT == "production":
            if self.SECRET_KEY in WEAK_KEYS or len(self.SECRET_KEY) < 32:
                raise RuntimeError(
                    "SECRET_KEY débil o por defecto detectada. "
                    "Generá una clave segura de al menos 32 caracteres (ej: `openssl rand -hex 32`) y configurala en tu .env"
                )
            if self.ALLOW_SUBDOMAIN_HEADER:
                raise RuntimeError("ALLOW_SUBDOMAIN_HEADER no puede ser True en entorno de producción (SEC-03).")
            if not self.BASE_DOMAIN:
                raise RuntimeError("BASE_DOMAIN debe estar configurado en entorno de producción.")
            if not self.ADMIN_HOST:
                raise RuntimeError("ADMIN_HOST debe estar configurado en entorno de producción.")
            if self.TURNSTILE_SECRET_KEY == "1x0000000000000000000000000000000AA":
                if not self.ALLOW_TEST_TURNSTILE:
                    raise RuntimeError(
                        "TURNSTILE_SECRET_KEY de prueba detectada en producción (SEC-11). "
                        "Configurá tus claves de Cloudflare Turnstile en tu .env "
                        "o agregá ALLOW_TEST_TURNSTILE=true si estás testeando en VPS."
                    )
                else:
                    import logging
                    logging.getLogger("printly").warning("Aviso: Ejecutando en producción con Turnstile de prueba (ALLOW_TEST_TURNSTILE=true).")
            if self.SUPERADMIN_TOTP_KEY:
                try:
                    from cryptography.fernet import Fernet
                    Fernet(self.SUPERADMIN_TOTP_KEY.encode("utf-8"))
                except Exception as exc:
                    raise RuntimeError("SUPERADMIN_TOTP_KEY inválida: debe ser una clave Fernet base64 válida.") from exc
            else:
                import logging
                logging.getLogger("printly").warning("Aviso: SUPERADMIN_TOTP_KEY no configurada en producción; el módulo /superadmin no podrá operar TOTP.")

    def get_public_url(self, subdominio: str, path: str = "") -> str:
        clean_path = path if path.startswith("/") else f"/{path}"
        if "{subdominio}" in self.PUBLIC_BASE_URL_TEMPLATE:
            base = self.PUBLIC_BASE_URL_TEMPLATE.format(subdominio=subdominio).rstrip("/")
        else:
            base = self.PUBLIC_BASE_URL_TEMPLATE.rstrip("/")
        return f"{base}{clean_path}"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

settings = Settings()
