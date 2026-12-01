# Printly — Plan de Ejecución: Multitenant + Panel `/superadmin`

**Fecha:** 12-nov-2026 · **Base:** `Proyecto.zip` (53 tests en verde, migraciones hasta `0003`) · **Requiere leer:** `05-ANALISIS-MULTITENANT-Y-SUPERADMIN.md` (justifica cada decisión de este plan).

**Objetivo.** Que puedas, como dueño de la plataforma: entrar a `/superadmin` con **cuenta + authenticator**; **crear, modificar, suspender y borrar tenants**; que cada tenant sea **independiente**; y **respaldar en forma masiva** los datos de cada uno.

> **Alcance del documento.** Es un plan de ingeniería con código de referencia y criterios de aceptación. El código es un esqueleto para orientar la implementación (no está ejecutado contra tu repo); cada fase indica qué probar. Nombres y rutas siguen tu estructura actual (`backend/app/...`, `frontend/src/...`).

---

## 1. Mapa de fases

| Fase | Nombre | Qué logra | Días* | Depende de |
|---|---|---|:---:|---|
| **F0** | Fundaciones de borde y tenant | El tenant se identifica de forma confiable; subdominios reservados; suspensión efectiva | 2–3 | — |
| **F1** | Modelo de tenant y aprovisionamiento | Estados de ciclo de vida, límites por plan, servicio único de alta, carpeta por tenant | 2–3 | F0 |
| **F2** | Identidad del superadmin + TOTP | Login seguro de dos pasos, sesión, *step-up*, auditoría, CLI de alta | 3–4 | F0 |
| **F3** | API de gestión de tenants | Crear, listar, editar, suspender, renombrar, borrar en dos pasos | 3–4 | F1, F2 |
| **F4** | Backups por tenant (masivos) | Exportador, cola, worker, cifrado, retención, restauración, copia externa | 5–6 | F1 |
| **F5** | Interfaz `/superadmin` | Pantallas de login, panel, tenants, backups y auditoría | 5–6 | F2 (+F3, F4) |
| **F6** | RLS en PostgreSQL | Aislamiento reforzado por la base | 3–4 | F1 |
| **F7** | Endurecimiento y operación | Proxy/TLS, runbooks, simulacro de restauración, alertas | 2 | todas |

\* Días de trabajo de **una persona**. Total ≈ **25–32 días**.

### Hitos (qué podés hacer al terminar cada uno)

| Hito | Fases | Resultado | Acumulado |
|---|---|---|:---:|
| **M1 — "Administro tenants"** | F0, F1, F2, F3, F5 (login + tenants) | Entrás con authenticator y creás/editás/suspendés tenants | ~3 semanas |
| **M2 — "Respaldo y borro con seguridad"** | F4, F5 (backups) | Backup masivo cifrado, descarga, restauración y baja con gracia | ~4,5 semanas |
| **M3 — "Listo para clientes reales"** | F6, F7 | RLS, TLS, runbooks y simulacro de restore | ~5,5 semanas |

### 🚦 Puerta de salida a producción (go-live gate)

**No incorporar el primer comercio real hasta cumplir todo esto:**

- [ ] F0 completa (tenant confiable)
- [ ] F2 completa (panel protegido con TOTP)
- [ ] Backup nocturno de **toda la base y los archivos** con copia externa funcionando (capa A de F4)
- [ ] **Una restauración probada** de punta a punta
- [ ] F6 (RLS) o, como mínimo, la prueba de fuga entre tenants en PostgreSQL real
- [ ] Proxy con TLS (F7) y puertos `8000`/`4050` **sin publicar**

### Orden recomendado
`F0 → F1 → F2 → F3 → F5 (login+tenants) → F4 → F5 (backups) → F6 → F7`. Las pantallas se construyen **a medida que existe la API** para poder probarlas, y el backup se hace antes de RLS porque protege los datos desde el primer día.

---

## 2. Nuevas variables de entorno

| Variable | Ejemplo | Para qué |
|---|---|---|
| `BASE_DOMAIN` | `printly.ar` | Dominio base; el tenant es el subdominio de primer nivel |
| `ADMIN_HOST` | `admin.printly.ar` | Único host que sirve `/superadmin` |
| `SUPERADMIN_TOTP_KEY` | clave Fernet (`Fernet.generate_key()`) | Cifra los secretos TOTP en la base |
| `SUPERADMIN_SESSION_IDLE_MIN` | `15` | Cierre por inactividad |
| `SUPERADMIN_SESSION_MAX_HOURS` | `8` | Duración absoluta de la sesión |
| `BACKUP_DIR` | `/backups` | Volumen de backups, **fuera** de `storage/` |
| `BACKUP_AGE_RECIPIENTS` | `age1…` (una o varias, separadas por coma) | Claves **públicas** para cifrar |
| `BACKUP_RETENTION_DAILY / WEEKLY / MONTHLY` | `7 / 4 / 6` | Retención |
| `TENANT_DELETE_GRACE_DAYS` | `30` | Gracia antes de la purga |

`validate_security()` debe exigir en producción: `BASE_DOMAIN`, `ADMIN_HOST`, `SUPERADMIN_TOTP_KEY` válida y, como advertencia fuerte, `BACKUP_AGE_RECIPIENTS`.

---

## 3. Fase F0 — Fundaciones de borde y tenant (2–3 días)

**Problema que resuelve** (probado en el análisis, ✅): en producción el tenant sale del header `X-Tenant-Subdomain`; el `Host` casi nunca se usa; `activo=False` no se aplica; `printly.ar` cae en `demo`; el *seed* crea `operador123` también en producción.

### F0.1 Resolución de tenant confiable — `api/dependencies.py`

```python
import re
from fastapi import HTTPException, Request

RESERVADOS = {"admin", "www", "api", "app", "superadmin", "mail", "status", "docs",
              "static", "assets", "cdn", "backup", "backups", "staging", "dev", "test"}
SUBDOMINIO_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$")   # 3–32 caracteres

def _host(request: Request) -> str:
    return request.headers.get("host", "").split(":")[0].strip().lower()

def get_tenant_subdomain(request: Request) -> str:
    host = _host(request)
    if settings.ENVIRONMENT == "production":
        base = settings.BASE_DOMAIN
        if not host.endswith("." + base):
            raise HTTPException(404, "Tenant no encontrado")          # adiós al fallback a "demo"
        sub = host[: -(len(base) + 1)]
        if "." in sub or sub in RESERVADOS or not SUBDOMINIO_RE.match(sub):
            raise HTTPException(404, "Tenant no encontrado")
        return sub
    # development / testing: se permite el header y el fallback a "demo"
    hdr = (request.headers.get("X-Tenant-Subdomain") or "").strip().lower()
    return hdr or "demo"
```

El proxy (F7) **no debe reenviar** `X-Tenant-Subdomain`; en producción el backend lo ignora de todos modos. Con esto desaparece la dependencia de `is_direct_or_internal` y del `Host: backend`.

### F0.2 Suspensión y bajas efectivas — `get_current_tenant`

```python
def get_current_tenant(db=Depends(get_db), subdomain=Depends(get_tenant_subdomain)) -> Tenant:
    tenant = db.query(Tenant).filter(Tenant.subdominio == subdomain).first()
    if not tenant or tenant.estado in ("pendiente_borrado", "eliminado"):
        raise HTTPException(404, "Tenant no encontrado")
    if tenant.estado == "suspendido":
        raise HTTPException(503, {"codigo": "tenant_suspendido",
                                  "mensaje": "Este servicio está temporalmente suspendido."})
    return tenant
```
`get_current_user` debe además rechazar tokens cuyo tenant no esté `activo` (la validación `tid` ya existe). El **frontend** debe mostrar una pantalla amable ante `503 tenant_suspendido`.

*(El campo `estado` lo crea F1; en F0 usá temporalmente `if not tenant.activo` y migrá a `estado` en F1.)*

### F0.3 Guarda de host para el panel — nuevo `core/host_guard.py`

```python
class GuardaDeHost:
    """/api/superadmin sólo existe en ADMIN_HOST; el host de admin no sirve rutas de tenant."""
    def __init__(self, app): self.app = app
    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            host = dict(scope["headers"]).get(b"host", b"").decode().split(":")[0].lower()
            path = scope["path"]
            es_admin_host = (host == settings.ADMIN_HOST) or settings.ENVIRONMENT != "production" and host in ("localhost", "127.0.0.1") and settings.ALLOW_SUPERADMIN_LOCAL
            es_ruta_admin = path.startswith("/api/superadmin")
            if es_ruta_admin != es_admin_host and path != "/api/health":
                return await JSONResponse({"detail": "No encontrado"}, 404)(scope, receive, send)
        await self.app(scope, receive, send)
```
En desarrollo se permite `localhost` con `ALLOW_SUPERADMIN_LOCAL=true` (sólo fuera de producción).

### F0.4 Seed del `demo` sólo en desarrollo — `main.py`
`seed_demo_data()` se ejecuta **sólo** si `ENVIRONMENT == "development"`. En producción, el `demo` (si querés uno) se crea desde el panel como cualquier otro tenant. Quitar la contraseña fija `operador123` de cualquier ruta que no sea desarrollo.

### F0.5 Tests de F0
- Con `ENVIRONMENT=production`: `Host: backend:8000` + `X-Tenant-Subdomain: otro` → **404**.
- `Host: demo.printly.ar` + header `otro` → tenant `demo`.
- `Host: printly.ar`, `admin.printly.ar`, `www.printly.ar` → 404 en rutas de tenant.
- Tenant `suspendido` → 503; `pendiente_borrado` → 404.
- `/api/superadmin/*` en un host de tenant → 404.
- El seed no corre en producción.

**Criterio de aceptación:** las pruebas T1, T2, T4, T5 y T6 del análisis (sección 2.2 de `05`) pasan a "bloqueado".

---

## 4. Fase F1 — Modelo de tenant y aprovisionamiento (2–3 días)

### F1.1 Migración `0004_tenant_lifecycle`

**`tenants` — columnas nuevas**

| Columna | Tipo | Notas |
|---|---|---|
| `estado` | `String(20)` NOT NULL, default `'activo'` | `provisionando · activo · suspendido · pendiente_borrado · eliminado`. *Backfill:* `activo=true → 'activo'`, `false → 'suspendido'` |
| `plan` | `String(30)` NOT NULL, default `'inicial'` | Reemplaza a `plan_suscripcion` (conservarlo por compatibilidad) |
| `max_archivos_pedido`, `max_mb_archivo`, `max_mb_pedido`, `max_sucursales`, `max_operadores`, `cuota_storage_mb` | `Integer` NULL | `NULL` = usar el valor del plan |
| `notas_internas` | `Text` NULL | Sólo visible en el panel |
| `suspendido_en`, `motivo_suspension` | `DateTime` / `Text` NULL | |
| `borrado_programado_en` | `DateTime` NULL | Fin de la gracia |
| `subdominio_anterior`, `subdominio_anterior_hasta` | `String` / `DateTime` NULL | Redirección tras renombrar |
| `creado_por_superadmin_id` | `Integer` NULL | |

**`archivos` — `tenant_id`** `Integer` NOT NULL (con *backfill* desde `pedidos.tenant_id` y FK + índice `ix_archivos_tenant_id`). Es requisito de RLS (F6) y acelera el backup.

**`subdominios_reservados_historicos`** (opcional, pequeña): `subdominio`, `liberado_en`. Retiene un subdominio ~90 días tras la baja para que nadie lo tome.

### F1.2 Planes y límites (en código) — `core/planes.py`

```python
PLANES = {
  "inicial": dict(max_archivos_pedido=10, max_mb_archivo=25, max_mb_pedido=100,
                  max_sucursales=1, max_operadores=2, cuota_storage_mb=2048),
  "pro":     dict(max_archivos_pedido=20, max_mb_archivo=50, max_mb_pedido=200,
                  max_sucursales=5, max_operadores=10, cuota_storage_mb=10240),
}
def limite(tenant, campo):                       # sobrescritura por tenant > plan > default global
    v = getattr(tenant, campo, None)
    return v if v is not None else PLANES.get(tenant.plan, PLANES["inicial"])[campo]
```
Los valores son un punto de partida; **definilos con vos** (decisión #7 de `05`). Conectar `tenant/info`, `uploads.py` y `pedidos_service.py` para usar `limite(tenant, …)` en lugar de las constantes globales (que quedan como **techo duro**).

### F1.3 Servicio único de aprovisionamiento — `services/tenants_service.py`

Extrae la lógica duplicada en `main.py::seed_demo_data` y `create_operator.py`.

```python
def validar_subdominio(db, sub: str) -> str:
    sub = sub.strip().lower()
    if not SUBDOMINIO_RE.match(sub):       raise ValueError("Formato inválido (3–32; letras, números y guiones)")
    if sub in RESERVADOS:                  raise ValueError("Subdominio reservado")
    if db.query(Tenant).filter(Tenant.subdominio == sub).first():   raise ValueError("Ya existe")
    if _en_retencion(db, sub):             raise ValueError("Subdominio retenido temporalmente")
    return sub

def provisionar_tenant(db, *, subdominio, nombre_negocio, plan, admin_email, admin_nombre, actor_id):
    sub = validar_subdominio(db, subdominio)
    try:
        t = Tenant(subdominio=sub, nombre_negocio=nombre_negocio.strip(), plan=plan,
                   estado="provisionando", creado_por_superadmin_id=actor_id)
        db.add(t); db.flush()
        suc = Sucursal(tenant_id=t.id, nombre="Casa Central")
        db.add_all([suc, TenantContador(tenant_id=t.id, ultimo_codigo=0),
                    PreciosConfig(tenant_id=t.id, **PRECIOS_INICIALES)])
        admin = Usuario(tenant_id=t.id, nombre=admin_nombre, email=admin_email.lower().strip(),
                        rol="admin", password_hash=None, email_verificado=True, activo=True)
        db.add(admin); db.flush()
        token = secrets.token_urlsafe(32)                 # se muestra UNA vez; en la base va su SHA-256
        db.add(SesionVerificacion(tenant_id=t.id, usuario_id=admin.id, tipo="activacion_admin",
                                  token=sha256(token), expira_en=ahora() + timedelta(days=7)))
        t.estado = "activo"
        db.commit()
    except Exception:
        db.rollback(); raise
    os.makedirs(os.path.join(settings.STORAGE_DIR, f"t_{t.id}"), exist_ok=True)
    return t, settings.get_public_url(sub, f"/activar/{token}")
```

**Pieza que falta en el flujo de tenant:** `POST /api/auth/activar {token, password}` (valida el token por hash, uso único, aplica la política de contraseñas, activa la cuenta) y la pantalla `/activar/:token` en el frontend. Es lo que permite que el dueño del comercio entre por primera vez **sin que vos conozcas su contraseña**.

### F1.4 Almacenamiento por tenant
- `uploads.py`: guardar en `storage/t_<tenant_id>/<uuid>.<ext>` (recibir `tenant_id`).
- **Script de migración** `scripts/mover_storage_por_tenant.py`: para cada `archivos` existente, mover el archivo físico a su carpeta de tenant y actualizar `path_storage`. Idempotente y con modo `--dry-run`.
- `cleanup.py` y el exportador usan estas rutas.

### F1.5 Tests de F1
- Migración `0004` sobre una base con datos: `estado` correcto, `archivos.tenant_id` completo, **0 drift** con los modelos.
- Alta atómica: si falla a la mitad (por ejemplo, el admin), **no queda nada** del tenant.
- Subdominio inválido / reservado / duplicado → error claro.
- `activar`: token de un solo uso, vencido, reutilizado.
- Los límites se leen de `limite(tenant, …)`.

---

## 5. Fase F2 — Identidad del superadmin + TOTP (3–4 días)

### F2.1 Migración `0004b_superadmin` (tablas nuevas)

| Tabla | Columnas principales |
|---|---|
| **`superadmins`** | `id`, `email` (único, minúsculas), `password_hash` (**argon2id**), `totp_secret_enc`, `totp_activado_en`, `totp_ultimo_step` (anti-replay), `activo`, `intentos_fallidos`, `bloqueado_hasta`, `ultimo_login_en`, `creado_en` |
| **`superadmin_recovery_codes`** | `id`, `superadmin_id`, `codigo_hash`, `usado_en` |
| **`superadmin_sesiones`** | `id`, `superadmin_id`, `token_hash` (SHA-256), `csrf_hash`, `creado_en`, `ultimo_uso_en`, `expira_absoluta`, `stepup_hasta`, `ip`, `user_agent`, `revocada_en` |
| **`superadmin_audit`** | `id`, `ts`, `superadmin_id`, `accion`, `tenant_id` NULL, `objetivo`, `resultado` (`ok`/`error`), `ip`, `user_agent`, `detalle` (JSON) |

Dependencias: `argon2-cffi`, `pyotp`, `cryptography` (ya presente), `qrcode` (sólo CLI).

### F2.2 Alta por CLI (no hay registro público) — `app/cli.py`

```
python -m app.cli superadmin crear --email vos@dominio.com
```
Flujo: pide contraseña (`getpass`, mínimo 14 caracteres) → genera secreto TOTP → imprime la URI `otpauth://` y un **QR en la terminal** → pide el **primer código** para confirmar → recién entonces guarda el superadmin con TOTP activo → imprime **10 códigos de recuperación (una sola vez)**. Otros comandos: `reset-totp`, `desbloquear`, `desactivar`, `listar`. La cuenta **nace con segundo factor**: no existe un estado "sin TOTP".

### F2.3 Flujo de login (dos pasos)

```
POST /api/superadmin/auth/login      {email, password}        → {mfa_token}  (JWT aud=sa-mfa, 5 min, sin cookies)
POST /api/superadmin/auth/totp       {mfa_token, codigo}      → Set-Cookie sesión + CSRF
POST /api/superadmin/auth/recovery   {mfa_token, codigo}      → ídem, consume un código de recuperación
POST /api/superadmin/auth/stepup     {codigo}                 → habilita acciones destructivas 5 min
POST /api/superadmin/auth/logout     → revoca la sesión
GET  /api/superadmin/auth/me
```

**Reglas:**
- `login` compara contra un **hash ficticio** si el email no existe (mismo tiempo de respuesta) y devuelve siempre el mismo mensaje.
- **Nunca** se emite sesión sin TOTP válido.
- **Sesión opaca del lado servidor** (revocable): cookie `__Host-sa_session` (`HttpOnly; Secure; SameSite=Strict; Path=/`); en la base sólo el hash. Inactividad 15 min, duración absoluta 8 h. *(Equivale al esquema "sesión corta + renovación" del análisis, con revocación inmediata y sin JWT.)*
- **CSRF:** cookie `__Host-sa_csrf` legible + cabecera `X-CSRF-Token` obligatoria en todo método no-GET (doble envío).
- Al iniciar sesión se fija `stepup_hasta = ahora + 5 min` (así no se pide el código dos veces seguidas).
- **Bloqueo progresivo:** 5 fallos → 15 min; 10 → 1 h; 15 → 24 h, por cuenta. Además, límite por IP en el proxy (F7).

### F2.4 Verificación TOTP con anti-replay

```python
import hmac, time, pyotp
from cryptography.fernet import Fernet

def _fernet(): return Fernet(settings.SUPERADMIN_TOTP_KEY.encode())

def verificar_totp(db, sa, codigo: str, ahora: float | None = None) -> bool:
    ahora = ahora or time.time()
    secreto = _fernet().decrypt(sa.totp_secret_enc.encode()).decode()
    totp = pyotp.TOTP(secreto)                          # 6 dígitos, 30 s, SHA-1 (estándar de las apps)
    for desfase in (-1, 0, 1):                          # tolera ±30 s de reloj
        t = ahora + desfase * 30
        if hmac.compare_digest(totp.at(t), codigo.strip()):
            step = int(t // 30)
            # UPDATE atómico: sólo avanza si el step es mayor al último usado
            ok = db.execute(update(Superadmin)
                 .where(Superadmin.id == sa.id,
                        or_(Superadmin.totp_ultimo_step.is_(None), Superadmin.totp_ultimo_step < step))
                 .values(totp_ultimo_step=step)).rowcount == 1
            db.commit()
            return ok                                   # False = código ya usado (replay)
    return False
```
*UX:* si se reutiliza el código del mismo intervalo, el panel debe decir "esperá al siguiente código".

### F2.5 Dependencia de autorización

```python
def get_superadmin(request, db=Depends(get_db)) -> Superadmin:
    # valida cookie → hash → sesión vigente (idle + absoluta) → superadmin activo
    # si el método no es GET: valida CSRF (cabecera == cookie, comparados con compare_digest)
    # actualiza ultimo_uso_en (ventana deslizante)
def requiere_stepup(sesion=Depends(get_sesion)):
    if not sesion.stepup_hasta or sesion.stepup_hasta < ahora():
        raise HTTPException(403, {"codigo": "stepup_requerido"})
```
El token de un `Usuario` de tenant **no es válido** acá (otra tabla, otra cookie, otra audiencia): hay un test explícito.

### F2.6 Auditoría — `services/audit.py`
`auditar(db, request, sa, accion, *, tenant_id=None, objetivo=None, detalle=None, resultado="ok")` se llama **en cada** login (ok y fallido), TOTP fallido, creación, edición, suspensión, borrado, backup, descarga y *step-up*. La tabla es **sólo de inserción**: al implementar F6, `REVOKE UPDATE, DELETE` sobre ella para el rol de la app. (Opcional: encadenar hashes `hash_prev → hash` para detectar manipulación.)

### F2.7 Tests de F2
- Login sin TOTP **no** entrega sesión; TOTP incorrecto; código repetido (replay); desfase ±1 aceptado, ±2 rechazado.
- Bloqueo tras N fallos y desbloqueo por CLI; respuestas **idénticas** para email inexistente y contraseña errónea; tiempos similares.
- Código de recuperación: sirve **una** vez.
- Cookie con `HttpOnly`, `Secure`, `SameSite=Strict`, prefijo `__Host-`.
- POST sin `X-CSRF-Token` → 403.
- Sesión expira por inactividad y por duración absoluta.
- Token de operador/cliente de un tenant → **401** en `/api/superadmin`.
- Acción destructiva sin *step-up* → 403 `stepup_requerido`.
- Cada acción deja registro en `superadmin_audit`.

---

## 6. Fase F3 — API de gestión de tenants (3–4 días)

Todos los endpoints viven en `app/api/superadmin/` (`auth.py`, `tenants.py`, `backups.py`, `dashboard.py`, `auditoria.py`) y se registran **sólo** en el *router* de superadmin. Todos usan `get_superadmin`.

### F3.1 Referencia de endpoints

| Método y ruta | Acción | Protección extra |
|---|---|---|
| `GET /tenants?q=&estado=&plan=&page=` | Lista con métricas (pedidos, almacenamiento, último pedido, último backup) | — |
| `POST /tenants` | Crear (devuelve el **enlace de activación** una sola vez) | — |
| `GET /tenants/{id}` | Detalle, límites efectivos, uso, últimos backups | — |
| `PATCH /tenants/{id}` | Nombre, color, plan, límites, notas | — |
| `POST /tenants/{id}/suspender` `{motivo}` | Suspende | — |
| `POST /tenants/{id}/reactivar` | Reactiva | — |
| `POST /tenants/{id}/renombrar` `{nuevo}` | Cambia el subdominio y deja redirección | **step-up** |
| `POST /tenants/{id}/enlace-reset-admin` | Genera un enlace de un solo uso para que el admin del comercio fije contraseña | — |
| `DELETE /tenants/{id}` | **Programa** el borrado | **step-up** + confirmación escrita + backup previo verificado |
| `POST /tenants/{id}/cancelar-borrado` | Cancela dentro de la gracia | — |
| `DELETE /tenants/{id}/purga` | Purga inmediata (opcional) | **step-up** + confirmación escrita + 2º confirmación + gracia vencida u omisión explícita |
| `GET /dashboard` | Totales, almacenamiento, estado del último backup, errores | — |
| `GET /auditoria` | Registro, con filtros | — |

(Los endpoints de backups están en F4.)

### F3.2 Baja en dos pasos

**Paso 1 — programar** (`DELETE /tenants/{id}`):
1. Exige *step-up* y que el cuerpo incluya `{"confirmar": "<subdominio>"}` idéntico al del tenant.
2. Crea un backup `origen=pre_borrado` y **espera a que termine y verifique** (si falla, la baja se rechaza).
3. `estado = 'pendiente_borrado'`, `borrado_programado_en = ahora + TENANT_DELETE_GRACE_DAYS`.
4. Auditoría. El tenant ya responde 404 al público.

**Paso 2 — purga** (job del `worker` o manual): en **una transacción**, borrar en este orden y luego eliminar la carpeta:

```
archivos → pedidos → sesiones_verificacion → suscripciones → precios_config
        → tenant_contadores → sucursales → usuarios → (tenant: estado='eliminado' o DELETE)
```
Retener el subdominio ~90 días. Guardar el backup `pre_borrado` 90 días y registrar la purga en la auditoría.

### F3.3 Renombrar subdominio
Valida el nuevo nombre igual que en el alta; guarda `subdominio_anterior` + `subdominio_anterior_hasta = +90 días`; `get_current_tenant` responde con **redirección 301** al nuevo host mientras dure. Avisar en la pantalla: *"los QR impresos con el nombre anterior seguirán funcionando 90 días"*.

### F3.4 Tests de F3
- Crear: caso feliz, reservado, duplicado, formato inválido; el enlace de activación funciona **una** vez.
- Suspender → el tenant da 503 y sus tokens dejan de servir; reactivar → vuelve.
- Programar borrado: sin *step-up* → 403; con confirmación errónea → 400; con backup fallido → rechazado.
- Purga: **no queda ninguna fila del tenant** en ninguna tabla, **otros tenants intactos**, la carpeta desaparece, el subdominio queda retenido.
- Cancelar borrado dentro de la gracia → el tenant vuelve a `activo`.
- Renombrar: redirección vigente y luego expirada.

---

## 7. Fase F4 — Backups por tenant (5–6 días)

### F4.1 Tabla `backup_jobs`

| Columna | Notas |
|---|---|
| `id`, `tenant_id` (NULL = base completa), `tipo` (`tenant` · `full_db`), `origen` (`manual` · `programado` · `pre_borrado` · `pre_restore`) | |
| `estado` (`en_cola` · `corriendo` · `ok` · `error`), `error` | |
| `creado_por`, `creado_en`, `iniciado_en`, `terminado_en` | |
| `ruta`, `tamano_bytes`, `sha256`, `cifrado` (bool), `destino` (`local` · `externo`) | |
| `resumen` (JSON: filas por tabla, archivos copiados y faltantes) | |
| `expira_en` | Para la retención |

### F4.2 Formato del archivo de backup (versión 1)

```
printly-backup_<subdominio>_t<id>_<YYYYMMDDTHHMMSSZ>.zip   (→ .zip.age cifrado)
├─ manifest.json
├─ data/
│   ├─ tenant.json            sucursales.ndjson    usuarios.ndjson
│   ├─ precios_config.ndjson  tenant_contadores.ndjson
│   ├─ pedidos.ndjson         archivos.ndjson      suscripciones.ndjson
└─ files/<archivo_id>__<nombre_saneado>
```
`manifest.json`:
```json
{ "formato": 1, "app_version": "…", "alembic": "0004b_superadmin",
  "creado_en": "2026-11-12T03:00:00Z", "tenant": {"id": 7, "subdominio": "copiasur"},
  "snapshot_consistente": true,
  "tablas": {"pedidos": {"filas": 1240, "sha256": "…"}, "…": {}},
  "archivos": {"cantidad": 310, "bytes": 90234112, "faltantes": ["…"]} }
```
**Se excluye** `sesiones_verificacion` (tokens efímeros) y todo lo de superadmin. **Se incluye** `password_hash` de los usuarios del tenant (necesario para restaurar), por eso el backup **debe** ir cifrado.

### F4.3 Exportador — `services/backup_tenant.py` (esqueleto)

```python
TABLAS = [("sucursales", Sucursal), ("usuarios", Usuario), ("precios_config", PreciosConfig),
          ("tenant_contadores", TenantContador), ("pedidos", Pedido),
          ("archivos", Archivo), ("suscripciones", Suscripcion)]

def exportar_tenant(tenant_id: int, destino_zip: str) -> dict:
    with SessionLocal() as db:
        if db.bind.dialect.name == "postgresql":
            db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"))   # 1ª sentencia
            fijar_contexto_rls(db, tenant_id)                                               # F6: no puede ver otros tenants
        tenant = db.get(Tenant, tenant_id)
        resumen, faltantes = {}, []
        with zipfile.ZipFile(destino_zip, "w", zipfile.ZIP_DEFLATED) as zf:
            for nombre, Modelo in TABLAS:
                filas, h = 0, hashlib.sha256()
                with zf.open(f"data/{nombre}.ndjson", "w") as out:
                    q = select(Modelo).where(Modelo.tenant_id == tenant_id)\
                          .execution_options(yield_per=1000)              # cursor del lado del servidor
                    for fila in db.scalars(q):
                        linea = (json.dumps(a_dict(fila), default=str) + "\n").encode()
                        out.write(linea); h.update(linea); filas += 1
                resumen[nombre] = {"filas": filas, "sha256": h.hexdigest()}
            for a in db.scalars(select(Archivo).where(Archivo.tenant_id == tenant_id)):
                if a.path_storage and os.path.exists(a.path_storage):
                    zf.write(a.path_storage, f"files/{a.id}__{saneado(a.nombre_original)}")
                else:
                    faltantes.append(a.id)                              # p. ej. ya expirado por cleanup
            zf.writestr("manifest.json", json.dumps(armar_manifest(tenant, resumen, faltantes), indent=2))
    return verificar_backup(destino_zip)                                  # reabre y compara hashes
```

**Reglas que importan:**
- **Streaming**: `yield_per` + escritura directa al zip; nunca cargar todo en memoria.
- **Instantánea coherente**: `REPEATABLE READ READ ONLY` (los archivos se copian después; son inmutables salvo por `cleanup`, y lo que falte queda en `faltantes`).
- **Verificación obligatoria** al terminar (`verificar_backup`): reabrir el zip, recalcular hashes y conteos; si no coincide, el job queda en `error`.
- Una vez en F6, **el contexto RLS del tenant está fijado**: el backup no puede incluir filas ajenas.

### F4.4 Cifrado con `age`
Instalar el binario `age` en la imagen del backend/worker y cifrar por *subprocess* (simple y robusto; la alternativa es la librería `pyrage`):

```python
def cifrar(origen: str, destino: str):
    args = ["age", "-o", destino] + sum((["-r", r] for r in settings.BACKUP_AGE_RECIPIENTS), []) + [origen]
    subprocess.run(args, check=True)
    os.remove(origen)                       # no dejar el zip en claro
```
La **clave privada** (`age-keygen`) se genera **en tu equipo**, nunca en el servidor: guardala en un gestor de contraseñas y en una copia offline. Si la perdés, los backups cifrados no se pueden recuperar.

### F4.5 Cola y worker

- **Cola en PostgreSQL**: `SELECT … FROM backup_jobs WHERE estado='en_cola' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`. Sin Redis.
- **Servicio `worker`** (misma imagen, `python -m app.worker`) en la compose de producción, con `mem_limit` propio. Procesa de a 1–2 jobs.
- **Backup masivo**: `POST /api/superadmin/backups {"tenants": [1,2,3] | "todos", "cifrar": true}` crea **un job por tenant**; el panel muestra el avance.
- **Programación** (con *advisory lock* para que haya un único planificador): 02:30 (hora de Argentina) backup de cada tenant activo + base completa; 03:30 `cleanup` de archivos; 04:00 purgas vencidas; 04:30 purga de backups según retención.

### F4.6 Retención (GFS)
Por tenant: **7 diarios, 4 semanales, 6 mensuales**. Los `pre_borrado` y `pre_restore` se conservan **90 días**. Un job `purgar_backups` aplica la política y borra local y externo.

### F4.7 Copia externa (regla 3-2-1)
1. Copia viva (base y `storage/`).
2. Copia local en `BACKUP_DIR` (volumen aparte).
3. Copia externa en **Backblaze B2** (o R2) con `rclone`/API S3, siempre sobre archivos **ya cifrados**.

**Capa A (desastres)** — script `scripts/dr_backup.sh` ejecutado por el `worker` o por *cron* del host: `pg_dump -Fc` → `age` → `rclone copy`; y `restic`/`rclone` para el volumen `storage`. Verificar el estado y alertar si falla (F7).

### F4.8 Descarga
`GET /api/superadmin/backups/{id}/descargar`: exige **step-up**, hace *streaming* con `Content-Disposition: attachment`, registra la descarga en auditoría y nunca sirve desde una carpeta estática. Para archivos externos: URL prefirmada de vida corta (60 s).

### F4.9 Restauración — `python -m app.cli backup restaurar <archivo> --como <subdominio> [--dry-run]`

1. Descifra (con la clave privada que aportás en ese momento), valida `formato` y compatibilidad de `alembic`.
2. **Crea un tenant nuevo** y *remapea* los IDs (sucursales → usuarios → pedidos → archivos) con diccionarios `viejo → nuevo`.
3. Reconstruye `tenant_contadores` con el máximo código; copia los archivos a `storage/t_<nuevo>/` con nombres nuevos y actualiza `path_storage`.
4. Verifica conteos contra el manifest; todo en **una transacción**.
5. `--dry-run` informa qué haría sin escribir.

Restaurar **sobre un tenant existente** sólo se permite con el tenant suspendido y tras un backup `pre_restore` automático (v1.1; en v1 se restaura siempre a un tenant nuevo).

### F4.10 Tests de F4
- **Aislamiento (el más importante):** con dos tenants poblados, el backup del A **no contiene ninguna fila ni archivo del B** (probar tabla por tabla).
- **Ida y vuelta:** exportar → restaurar como tenant nuevo → comparar conteos, totales de precios y hashes de archivos.
- `verificar_backup` **detecta corrupción** (alterar un byte y esperar fallo).
- Backup masivo de N tenants: N jobs, un fallo no frena a los demás y queda visible.
- Archivo `.age`: no contiene texto en claro (buscar un nombre de cliente conocido) y **no se puede abrir sin la clave**.
- Descarga sin *step-up* → 403; con *step-up* queda en auditoría.
- Retención: se borran sólo los que corresponden.
- Un archivo faltante (expirado por `cleanup`) aparece en `faltantes` y **no** rompe el backup.

---

## 8. Fase F5 — Interfaz `/superadmin` (5–6 días)

### F5.1 Estructura
- **Entrada separada** de Vite: `admin.html` + `src/admin/` (se sirve sólo en `ADMIN_HOST`; los clientes de los comercios **no la descargan**). En `vite.config.js`: `build.rollupOptions.input = { main: 'index.html', admin: 'admin.html' }`.
- **Router**: adoptar `react-router` (también resuelve BUG-12 del informe anterior). En `admin.printly.ar`, `/` redirige a `/superadmin`.
- Misma identidad visual (tokens de `index.css`), con un acento distinto para que **nunca se confunda** con el panel de un comercio.
- Las llamadas van al **mismo origen** (`/api/superadmin/...`) con `credentials: 'same-origin'` y la cabecera `X-CSRF-Token`; no hay CORS ni tokens en `localStorage`.

### F5.2 Pantallas

| Ruta | Contenido |
|---|---|
| `/superadmin/login` | Paso 1: email + contraseña. Paso 2: código de 6 dígitos (con opción "usar código de recuperación") |
| `/superadmin` | Tarjetas: tenants activos/suspendidos/pendientes de borrado, almacenamiento total, **estado del último backup** (alerta roja si falló o tiene > 26 h), actividad reciente |
| `/superadmin/tenants` | Tabla con búsqueda y filtros (estado, plan); columnas: nombre, subdominio, estado, plan, pedidos del mes, almacenamiento, último backup; botón **Nuevo tenant** |
| `/superadmin/tenants/nuevo` | Subdominio (con validación en vivo y vista previa de la URL), nombre, plan, email y nombre del admin → muestra el **enlace de activación para copiar** (una vez) |
| `/superadmin/tenants/:id` | Pestañas: **Resumen** (uso vs. límites), **Configuración** (editar), **Backups** (lista + "Respaldar ahora"), **Zona de riesgo** (suspender, renombrar, borrar) |
| `/superadmin/backups` | Lista global con estado/tamaño/origen/cifrado; **Respaldo masivo** (seleccionar tenants o "todos"); descargar; verificar |
| `/superadmin/auditoria` | Registro con filtros por acción, tenant y fecha |

### F5.3 Patrones de UX críticos

**Confirmación de borrado** (sin atajos):
```
┌─────────────────────────────────────────────────────────┐
│  ⚠ Programar borrado de «copiasur»                      │
│  Se creará un backup y el tenant quedará inaccesible.   │
│  Se eliminará definitivamente el 12/12/2026.            │
│  Podés cancelarlo hasta esa fecha.                      │
│                                                         │
│  Escribí el subdominio para confirmar:  [ __________ ]  │
│  Código del authenticator:              [ ______ ]      │
│                                  [Cancelar] [Programar] │
└─────────────────────────────────────────────────────────┘
```
Otros: botón destructivo sólo habilitado con la confirmación completa; estados con color **y** texto (accesible); *toasts* en lugar de `alert()`; cierre de sesión automático con aviso 1 minuto antes; el enlace de activación se muestra **una sola vez** con botón "Copiar".

### F5.4 Tests de F5
- Prueba manual guiada de los flujos críticos (alta, suspensión, backup, baja).
- Pruebas automáticas de componentes para el modal de borrado y el flujo de dos pasos del login.
- Accesibilidad básica: foco, `label` asociados, `aria-live` para estados de jobs.

---

## 9. Fase F6 — RLS en PostgreSQL (3–4 días)

### F6.1 Roles y configuración
- `printly_owner`: dueño de las tablas; **sólo** Alembic (`ALEMBIC_DATABASE_URL`).
- `printly_app`: runtime, `NOSUPERUSER NOBYPASSRLS`, con `GRANT SELECT, INSERT, UPDATE, DELETE` y **sin** `UPDATE/DELETE` sobre `superadmin_audit`.
- Se crean con un script de inicialización (`db/init-roles.sql`) en la compose de producción.

### F6.2 Migración `0005_rls`

Para cada tabla con `tenant_id` (`usuarios`, `sucursales`, `precios_config`, `tenant_contadores`, `pedidos`, `archivos`, `suscripciones`, `sesiones_verificacion`):

```sql
ALTER TABLE pedidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE pedidos FORCE  ROW LEVEL SECURITY;
CREATE POLICY aislamiento_tenant ON pedidos
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::int
              OR current_setting('app.is_superadmin', true) = 'on')
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::int
              OR current_setting('app.is_superadmin', true) = 'on');
```
Sin contexto, `NULLIF(…)` es `NULL` y la política no coincide con nada: **falla cerrado**. La tabla `tenants` queda **sin** RLS (la resolución del tenant ocurre antes de conocerlo).

### F6.3 Contexto por transacción — `core/database.py`

```python
@event.listens_for(Session, "after_begin")
def _fijar_contexto(session, transaction, connection):
    if connection.dialect.name != "postgresql":
        return
    tid = session.info.get("tenant_id")
    sa = "on" if session.info.get("superadmin") else "off"
    connection.exec_driver_sql(
        "SELECT set_config('app.tenant_id', %s, true), set_config('app.is_superadmin', %s, true)",
        (str(tid) if tid is not None else "", sa))
```
- En la dependencia de tenant: `db.info["tenant_id"] = tenant.id`.
- En `get_superadmin`: `db.info["superadmin"] = True`. **Sólo** ahí.
- El evento se dispara en **cada** transacción nueva, por lo que sobrevive a los `commit()` intermedios (la trampa principal de RLS con `set_config` local).
- Los *jobs* (`cleanup`, backups, purgas) **iteran por tenant y fijan el contexto de cada uno**; ninguno corre "para todos" sin contexto.

### F6.4 Tests (requieren PostgreSQL real)
Agregar un servicio `postgres:16` al CI y marcar estos tests con `@pytest.mark.pg`:
- Con el contexto del tenant A, `SELECT * FROM pedidos` (sin `WHERE`) devuelve **sólo** filas de A.
- Sin contexto → **0 filas**; con `is_superadmin` → todas.
- `INSERT` de una fila con `tenant_id` ajeno → **rechazado** (`WITH CHECK`).
- El contexto sobrevive a un `commit()` y a una segunda transacción de la misma sesión.
- Una conexión reutilizada del pool **no hereda** el tenant anterior.
- El rol `printly_app` no es dueño ni tiene `BYPASSRLS`; `FORCE` activo en todas las tablas.
- Los endpoints de tenant **nunca** fijan `is_superadmin`.

**Cuándo:** antes de sumar el segundo cliente real; el costo de agregarlo después con datos crece.

---

## 10. Fase F7 — Endurecimiento y operación (2 días)

### F7.1 Proxy y TLS (Caddy)
Reemplaza a `vite preview` y a la publicación directa de `4050`/`8000`. **Sólo Caddy publica puertos** (80/443).

```caddyfile
{
  email tu@correo
}

*.printly.ar {
  tls { dns cloudflare {env.CF_API_TOKEN} }        # certificado wildcard (desafío DNS-01)
  @admin host admin.printly.ar
  handle @admin {
    header { X-Robots-Tag "noindex"  Strict-Transport-Security "max-age=31536000" }
    # ... SPA de admin + /api/superadmin  → backend (con límite de intentos por IP en /auth)
    handle /api/* { reverse_proxy backend:8000 { header_up Host {host} } }
    handle        { root * /srv/admin ; try_files {path} /admin.html ; file_server }
  }
  handle {
    request_header -X-Tenant-Subdomain              # nunca confiar en este header del cliente
    handle /api/* { reverse_proxy backend:8000 { header_up Host {host} } }
    handle        { root * /srv/app ; try_files {path} /index.html ; file_server }
  }
}
```
*(Ajustá el bloque a la sintaxis exacta de tu versión de Caddy y al plugin DNS de tu proveedor; es un punto de partida.)* El front se **compila** (`npm run build`) y se sirve como estático.

### F7.2 Cabeceras y límites
Agregar `Content-Security-Policy` (sin `unsafe-inline` si es posible), `Strict-Transport-Security`, `frame-ancestors 'none'` en el host de admin, y `client_max_body_size`/límite de cuerpo equivalente (`MAX_MB_PEDIDO + 1`). `TrustedHost` en el backend (`*.printly.ar` y `ADMIN_HOST`).

### F7.3 Capa 0 (recomendada)
`admin.printly.ar` detrás de **Cloudflare Access** o de una VPN privada (Tailscale/WireGuard). Validar antes el alcance del plan gratuito.

### F7.4 Observabilidad y alertas
- Alerta (email o WhatsApp) si: un backup falla, no hay backup en 26 h, el disco supera 80 %, hay > N logins de superadmin fallidos.
- *Healthcheck* de `backend` y `worker`; log estructurado **sin** contraseñas, tokens ni enlaces de activación.

### F7.5 Runbooks (documentos cortos en `docs/runbooks/`)
1. **Restaurar un tenant** desde un backup (paso a paso, con la clave `age`).
2. **Recuperación total** del servidor (base + archivos).
3. **Perdí el authenticator** (códigos de recuperación → CLI `reset-totp`).
4. **Rotar `SECRET_KEY` y `SUPERADMIN_TOTP_KEY`** (impacto en sesiones y en los secretos TOTP).
5. **Dar de baja un tenant** y qué hacer si se programó por error.
6. **Custodia de la clave `age`** (dónde está cada copia y quién la tiene).

### F7.6 Simulacro mensual de restauración
Una vez al mes: elegir un backup al azar, restaurarlo como tenant temporal, comparar conteos, borrarlo y anotar el resultado y el tiempo. **Es la única forma de saber que los backups sirven.**

---

## 11. Matriz de pruebas (resumen)

| Capa | Qué se prueba | Dónde corre |
|---|---|---|
| Unitarias | TOTP (ventana, replay), hashing, validación de subdominio, límites por plan | SQLite / memoria |
| Integración API | Autenticación del panel, ciclo de vida, auditoría, CSRF, guarda de host | SQLite |
| **PostgreSQL real** | **RLS**, `SKIP LOCKED`, `REPEATABLE READ`, roles | Servicio `postgres:16` en CI |
| Backup | Aislamiento, ida y vuelta, corrupción, cifrado, retención | Con archivos en `tmp_path` |
| Manual guiado | Alta → uso → suspensión → backup → baja → restauración | Entorno de staging |

---

## 12. Riesgos y mitigaciones

| Riesgo | Prob. | Impacto | Mitigación |
|---|:---:|:---:|---|
| Perder el authenticator y quedar fuera | Media | Alto | 10 códigos de recuperación + **2 superadmins** + CLI en el servidor |
| Perder la clave privada `age` | Baja | **Crítico** | Gestor de contraseñas + copia offline; documentado en el runbook; simulacro mensual |
| Borrar un tenant por error | Media | Alto | Dos pasos, confirmación escrita, *step-up*, backup previo verificado y 30 días de gracia |
| Fuga de datos entre tenants | Baja | **Crítico** | Resolución por `Host` + `tid` en JWT + **RLS** + tests de aislamiento en PostgreSQL |
| Backups corruptos que nadie probó | Media | Alto | `verificar_backup` automático + simulacro mensual de restore |
| Disco lleno por backups/archivos | Media | Medio | Retención GFS, volumen aparte, alerta al 80 % |
| Contexto RLS perdido por un `commit` | Media | Alto (falla cerrada → datos "desaparecen") | Evento `after_begin` + test específico de `commit` |
| Servidor único (punto único de falla) | Alta | Alto | Capa A de backups externos + runbook de recuperación total |
| Cuenta de superadmin comprometida | Baja | **Crítico** | TOTP + bloqueo + *step-up* + auditoría + capa 0 (Access/VPN) + passkeys en v1.1 |
| Cambios de migración con datos reales | Media | Medio | Migraciones reversibles, ensayo sobre una copia, backup previo al despliegue |

---

## 13. Definición de terminado (por hito)

### M1 — "Administro tenants"
- [ ] Entro a `admin.…/superadmin` sólo con contraseña **y** código TOTP; un token de comercio no sirve
- [ ] Puedo crear un tenant y el dueño del comercio activa su cuenta con un enlace de un solo uso
- [ ] Puedo editar, suspender y reactivar; el tenant suspendido responde "servicio suspendido"
- [ ] El tenant se resuelve **sólo** por `Host` en producción
- [ ] Cada acción queda en la auditoría

### M2 — "Respaldo y borro con seguridad"
- [ ] Backup masivo de N tenants desde el panel, cifrado con `age`
- [ ] El backup de un tenant **no contiene datos de otro** (prueba automática)
- [ ] Restauré un backup como tenant nuevo y los conteos coinciden
- [ ] Baja en dos pasos con backup previo, gracia de 30 días y purga que deja **0 filas** del tenant
- [ ] Backup nocturno con copia externa funcionando

### M3 — "Listo para clientes reales"
- [ ] RLS activo con `FORCE`, probado en PostgreSQL real
- [ ] Caddy con TLS wildcard; puertos `8000`/`4050` sin publicar
- [ ] Runbooks escritos y simulacro de restore realizado
- [ ] Alertas de backup y de disco funcionando

---

## 14. Estructura de archivos nuevos (referencia)

```
backend/app/
├─ api/superadmin/        __init__.py  auth.py  tenants.py  backups.py  dashboard.py  auditoria.py
├─ core/                  host_guard.py  planes.py  superadmin_security.py
├─ models/                superadmin.py  backup_job.py
├─ services/              tenants_service.py  backup_tenant.py  restore_tenant.py  audit.py  retencion.py
├─ cli.py                 (superadmin crear|reset-totp|desbloquear · backup restaurar)
├─ worker.py              (cola, planificador, purgas, retención)
└─ alembic/versions/      0004_tenant_lifecycle.py  0004b_superadmin.py  0005_rls.py
backend/scripts/          mover_storage_por_tenant.py  dr_backup.sh
db/                       init-roles.sql
frontend/                 admin.html  src/admin/ (pages, components, api.js)
docs/runbooks/            restaurar-tenant.md  recuperacion-total.md  perdi-el-authenticator.md  rotar-claves.md  baja-de-tenant.md  custodia-age.md
```

---

## 15. Prompt listo para Claude Code

Pegalo en la raíz del repo y ejecutá **una fase por vez** (reemplazando `[F0 … F7]`).

```text
Contexto: Printly (FastAPI + SQLAlchemy + Alembic + React/Vite), SaaS multitenant.
Leé completos 05-ANALISIS-MULTITENANT-Y-SUPERADMIN.md y 06-PLAN-DE-EJECUCION-SUPERADMIN.md.
El plan es la fuente de verdad: nombres de tablas, endpoints, estados y reglas.

Tarea: implementar la fase [F0 | F1 | F2 | F3 | F4 | F5 | F6 | F7].

Reglas:
1. No cambies decisiones de diseño sin avisarme. Si algo del repo no coincide con el
   plan, detenete y preguntame antes de improvisar.
2. Escribí primero los tests de la fase (secciones "Tests de Fx"). Los 53 tests
   existentes deben seguir pasando.
3. Migraciones reversibles: probá upgrade y downgrade sobre una base con datos y
   verificá con compare_metadata que no haya drift.
4. Seguridad: nunca confiar en headers del cliente para el tenant; nunca guardar
   secretos ni tokens en claro (usar hash o cifrado); nunca loguear contraseñas,
   códigos TOTP, tokens ni enlaces de activación.
5. El superadmin es una identidad SEPARADA de Usuario (otra tabla, otra cookie,
   otra audiencia). Un token de tenant jamás debe servir en /api/superadmin.
6. Toda acción del panel llama a auditar(). Las destructivas exigen step-up.
7. No agregues dependencias fuera de las listadas sin consultarme.
8. Al terminar mostrá: resumen del diff, resultado de pytest, y una lista de lo
   que quedó pendiente o de las decisiones que necesitás de mí.

Entregable: código + tests + migraciones + notas de lo pendiente.
```

---

*Documentos relacionados: `05-ANALISIS-MULTITENANT-Y-SUPERADMIN.md` (justificación y mercado) · `04-ESPECIFICACION-MULTI-ARCHIVO.md` (límites por pedido, ya implementados) · `docs/auditoria/` (hallazgos previos).*
