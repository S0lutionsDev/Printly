import os
import sys
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.config import settings
from app.core.database import SessionLocal, engine
from app.models.base import Base
from app.models.tenant import Tenant
from app.models.sucursal import Sucursal
from app.models.precios import PreciosConfig
from app.models.usuario import Usuario
from app.models.contador import TenantContador
from app.core.security import get_password_hash
from app.core.limits import LimitarTamanoSubida
from app.core.host_guard import GuardaDeHost
from app.api import api_router

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("printly")

def seed_demo_data():
    """
    Asegura que el tenant demo y sus datos iniciales existan en la base de datos
    para que la plataforma no quede vacía ni devuelva 404 en el arranque inicial.
    """
    db = SessionLocal()
    try:
        tenant = db.query(Tenant).filter(Tenant.subdominio == "demo").first()
        if not tenant:
            logger.info("Inicializando tenant demo y datos base...")
            tenant = Tenant(
                subdominio="demo",
                nombre_negocio="Printly Demo",
            )
            db.add(tenant)
            db.commit()
            db.refresh(tenant)
            
            sucursal1 = Sucursal(
                tenant_id=tenant.id,
                nombre="Casa Central",
                direccion="Av. Siempre Viva 123"
            )
            sucursal2 = Sucursal(
                tenant_id=tenant.id,
                nombre="Sucursal Centro",
                direccion="Calle Falsa 456"
            )
            db.add_all([sucursal1, sucursal2])
            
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
            db.add(precios)

            contador = TenantContador(
                tenant_id=tenant.id,
                ultimo_codigo=0
            )
            db.add(contador)

            # Usuario operador inicial para pruebas en demo
            operador = Usuario(
                tenant_id=tenant.id,
                nombre="Operador",
                apellido="Demo",
                email="operador@printly.ar",
                password_hash=get_password_hash("operador123"),
                email_verificado=True,
                activo=True,
                rol="operador"
            )
            db.add(operador)
            
            db.commit()
            logger.info("Tenant demo inicial asegurado exitosamente.")
    except Exception as e:
        logger.error(f"Error sembrando datos iniciales del tenant demo: {e}", exc_info=True)
        if settings.ENVIRONMENT not in ("development", "testing"):
            sys.exit(1)
    finally:
        db.close()

@asynccontextmanager
async def lifespan(app: FastAPI):
    # BUG-23 & SEC-03: Validar seguridad al inicio
    settings.validate_security()
    os.makedirs(settings.STORAGE_PATH, exist_ok=True)
    # F0.4: El seed sólo corre en development
    if settings.ENVIRONMENT == "development":
        seed_demo_data()
    yield

# SEC-12: Ocultar documentación Swagger/OpenAPI interactiva en producción
docs_url = None if settings.ENVIRONMENT == "production" else "/docs"
redoc_url = None if settings.ENVIRONMENT == "production" else "/redoc"
openapi_url = None if settings.ENVIRONMENT == "production" else "/openapi.json"

app = FastAPI(
    title=settings.PROJECT_NAME,
    lifespan=lifespan,
    docs_url=docs_url,
    redoc_url=redoc_url,
    openapi_url=openapi_url
)

# Middleware de Cabeceras de Seguridad (SEC-01, SEC-07, SEC-12)
class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        return response

app.add_middleware(GuardaDeHost)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(LimitarTamanoSubida, max_bytes=(settings.MAX_MB_PEDIDO + 1) * 1024 * 1024)

# CORS con lista explícita de orígenes y métodos controlados
cors_regex = r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$" if settings.ENVIRONMENT == "development" else None

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=cors_regex,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Tenant-Subdomain", "X-CSRF-Token", "Accept", "Origin"],
)

app.include_router(api_router, prefix="/api")

@app.get("/")
def read_root():
    return {"message": "Welcome to Printly API"}

@app.get("/health")
@app.get("/api/health")
def health_check():
    return {"status": "ok"}
