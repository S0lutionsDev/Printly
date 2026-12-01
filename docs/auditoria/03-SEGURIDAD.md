# Printly — Informe de Seguridad

**Fecha:** 9-nov-2026 · **14 hallazgos** (1 crítica · 5 altas · 6 medias · 2 bajas) · Metodología: revisión de código, 11 PoC ejecutados sobre la suite de tests, `pip-audit` y `npm audit`, medición de tiempos.

**Severidad:** 🔴 crítica · 🟠 alta · 🟡 media · 🔵 baja
**Evidencia:** ✅ verificado (PoC o herramienta) · 🔎 análisis estático · ⚠️ depende del despliegue
**OWASP:** referencia a OWASP Top 10 (2021).

> **Alcance y límites.** Se analizó el código del snapshot del 3-nov-2026 en un entorno de pruebas aislado. No se probó contra un servidor desplegado, ni con un navegador real, ni con PostgreSQL. Lo que depende de esos elementos está marcado 🔎/⚠️. Los PoC se ejecutaron **solo** sobre una copia local con base en memoria.

## Resumen de hallazgos

| ID | Hallazgo | Sev. | OWASP | Evid. |
|---|---|:---:|---|:---:|
| [SEC-03](#sec-03) | Defaults inseguros + compose en modo dev → JWT forjable; la guarda de producción nunca corre | 🔴 | A02, A05 | ✅ |
| [SEC-01](#sec-01) | HTML/SVG subido se ejecuta al previsualizar o imprimir (XSS almacenado → toma de cuenta del operador) | 🔴 | A03 | ✅/🔎 |
| [SEC-02](#sec-02) | Un usuario registrado puede operar en **otro** comercio | 🟠 | A01 | ✅ |
| [SEC-04](#sec-04) | Operador demo con credenciales públicas, sembrado en cualquier entorno | 🟠 | A04, A07 | ✅ |
| [SEC-05](#sec-05) | Subidas sin tope de tamaño ni validación de tipo | 🟠 | A04 | ✅/🔎 |
| [SEC-10](#sec-10) | Postgres y servicios de desarrollo expuestos en la compose | 🟠 | A05 | ✅ |
| [SEC-06](#sec-06) | Sin rate limiting, sin política de contraseñas, enumeración de usuarios | 🟡 | A07 | ✅ |
| [SEC-07](#sec-07) | Token de acceso a archivos en la URL; un único token para estado y descarga | 🟡 | A01, A09 | ✅ |
| [SEC-08](#sec-08) | JWT de 7 días en `localStorage`, sin revocación ni claim de tenant | 🟡 | A07 | 🔎 |
| [SEC-09](#sec-09) | Dependencias con vulnerabilidades conocidas y sin lockfile | 🟡 | A06 | ✅ |
| [SEC-11](#sec-11) | Cloudflare Turnstile mal integrado | 🟡 | A05, A07 | 🔎 |
| [SEC-13](#sec-13) | Retención y protección de datos personales | 🟡 | A04 | 🔎 |
| [SEC-12](#sec-12) | Hardening HTTP ausente (`/docs` público, sin headers) | 🔵 | A05 | ✅ |
| [SEC-14](#sec-14) | Verificación por GET sin reenvío; `int(sub)` sin proteger | 🔵 | A07 | 🔎 |

---

## 🔴 Críticas

<a id="sec-03"></a>
### SEC-03 · Defaults inseguros + compose en modo dev → JWT forjable
**OWASP:** A02 Fallas criptográficas · A05 Configuración insegura · ✅ Verificado por lectura de configuración

**Dónde:**
- `docker-compose.yml:30-32` — fija `ENVIRONMENT=development`, `ALLOW_SUBDOMAIN_HEADER=true` y `SECRET_KEY=${SECRET_KEY:-super_secret_jwt_key_for_mvp}`.
- `backend/app/core/config.py:10, 37-42` — default público de la clave y validación de producción.
- `.env.example:11` — placeholder `change_this_to_a_secure_random_key_in_production`.

**El problema, en tres capas:**

1. **La compose "apaga" las guardas.** `validate_production()` solo actúa si `ENVIRONMENT == "production"`. La compose lo **fuerza a `development`** (`docker-compose.yml:30`), así que esa validación **no se ejecuta jamás** con el flujo de despliegue documentado en `NOTAS.md` (`docker compose up -d --build`).
2. **La clave por defecto es pública.** Si falta `SECRET_KEY` en el `.env`, el sistema arranca con `super_secret_jwt_key_for_mvp`, que está en el repositorio. Cualquiera que la conozca puede **firmar un JWT con el `sub` de un operador**. Los ids son enteros pequeños y secuenciales, así que adivinarlos es trivial. El chequeo posterior (`require_operador_o_admin`) lee el rol de la base y compara tenant, pero la identidad ya fue falsificada.
3. **La validación es incompleta incluso en producción.** Solo rechaza el *string exacto* `super_secret_jwt_key_for_mvp`. El placeholder de `.env.example` (`change_this_to_a_secure_random_key…`) **pasa la validación**, de modo que quien copie `.env.example` a `.env` sin editarlo queda con una clave débil y conocida.

**Efectos colaterales en modo `development` (que es el que corre la compose):**
- `ALLOW_SUBDOMAIN_HEADER=true` → cualquier cliente elige el tenant con el header `X-Tenant-Subdomain`.
- Turnstile **no se valida** (`pedidos.py:45`): cualquier string no vacío pasa.
- CORS acepta orígenes `192.168.x.x` y `10.x.x.x` con credenciales (`main.py:24`).

**Impacto:** compromiso total de cualquier comercio (lectura de todos los pedidos y archivos, cambio de precios y estados).

**Remediación:**
```python
# config.py — seguro por defecto; el modo dev es opt-in
ENVIRONMENT: str = "production"
WEAK_KEYS = {"", "super_secret_jwt_key_for_mvp",
             "change_this_to_a_secure_random_key_in_production"}

def validate_security(self):
    if self.ENVIRONMENT == "testing":
        return
    if self.SECRET_KEY in WEAK_KEYS or len(self.SECRET_KEY) < 32:
        raise RuntimeError("SECRET_KEY débil o por defecto: generá una con `openssl rand -hex 32`")
    if self.ENVIRONMENT == "production" and self.ALLOW_SUBDOMAIN_HEADER:
        raise RuntimeError("ALLOW_SUBDOMAIN_HEADER no puede ser true en producción")
```
Y en la compose **no** definir valores por defecto para secretos (`SECRET_KEY: ${SECRET_KEY:?definí SECRET_KEY en .env}`), y separar `docker-compose.yml` (dev) de `docker-compose.prod.yml`. Rotar la clave invalida los tokens existentes: es lo esperado.

---

<a id="sec-01"></a>
### SEC-01 · HTML/SVG subido se ejecuta al previsualizar o imprimir
**OWASP:** A03 Inyección (XSS almacenado) · ✅ Servidor verificado · 🔎 Ejecución en navegador por análisis (estándar de blob URLs)

**Dónde:** `backend/app/api/pedidos.py:34` (conserva la extensión del cliente), `backend/app/api/archivos.py:68` (`FileResponse` con `inline`), `frontend/src/components/Ticket.jsx:11, 18-50` (vista previa e impresión).

**Hechos verificados (PoC):**

| Prueba | Resultado |
|---|---|
| Invitado sube `evil.html` con `<script>` | `200 OK`, guardado como `storage/<uuid>.html` |
| `GET /api/archivos/{id}?token=…` | `Content-Type: text/html; charset=utf-8` · `Content-Disposition: inline` |
| Cabecera `X-Content-Type-Options` | **ausente** · `Content-Security-Policy`: **ausente** |
| También se aceptan | `.svg`, `.php`, `.exe`, sin extensión, `../../etc/x.py` (este último se guardó como `<uuid>.py`: sin path traversal) |

**Cadena de ataque (dos caminos):**

**Camino A — "Vista previa".** `previewPedido()` hace `window.open(fileUrl)`: el navegador renderiza el HTML **inline en el origen de la API**. Si la API y el front comparten origen (patrón `/api` detrás de un proxy, que el plan propone), el script lee `localStorage.token` del operador.

**Camino B — "Imprimir" (independiente de cómo se despliegue).** `imprimirPedido()` descarga el archivo, crea `URL.createObjectURL(blob)` (el tipo del blob viene del `Content-Type` del servidor, es decir `text/html`) y lo carga en un `<iframe id="printFrame">` **sin atributo `sandbox`**. Los documentos de blob URL **heredan el origen de quien los creó**, o sea el del frontend. Un script ahí puede leer el `localStorage` del front y el JWT del operador. *(No pude confirmarlo en un navegador real; es el comportamiento estándar de blob URLs y conviene verificarlo en una prueba manual de 5 minutos con un `evil.html` inofensivo que haga `alert(localStorage.length)`.)*

**Flujo completo:** un anónimo sube el archivo (sin registro; Turnstile solo valida en producción) → el operador abre **su** pedido, lo cual es su flujo normal de trabajo → el atacante obtiene el JWT del operador (válido 7 días, ver SEC-08) → acceso completo al comercio.

**Impacto:** de anónimo a operador con una sola interacción esperada del operador. Por eso se califica 🔴.

**Remediación (defensa en capas):**
1. **No aceptar HTML/SVG nunca.** Whitelist por extensión **y** por *magic bytes*:
```python
ALLOWED = {".pdf": b"%PDF-", ".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff"}
ext = os.path.splitext(archivo.filename or "")[1].lower()
head = await archivo.read(8); await archivo.seek(0)
if ext not in ALLOWED or not head.startswith(ALLOWED[ext]):
    raise HTTPException(415, "Tipo de archivo no permitido")
```
2. **Guardar con extensión derivada del contenido validado**, no con la del cliente.
3. **Al servir:** forzar el tipo y evitar el sniffing.
```python
return FileResponse(path, media_type=MIME[ext], filename=nombre_original,
                    content_disposition_type="attachment",   # "inline" solo para PDF validado
                    headers={"X-Content-Type-Options": "nosniff",
                             "Content-Security-Policy": "sandbox; default-src 'none'"})
```
4. **En el front:** construir el blob con tipo explícito (`new Blob([buf], {type: 'application/pdf'})`), **nunca** confiar en el `Content-Type` del servidor, y no renderizar nada que no sea PDF/imagen validada.
5. **A mediano plazo:** servir los archivos de usuario desde un **dominio aparte** (`files.printly.ar` o R2 con URL prefirmada) para que un fallo no comparta origen con la sesión.

---

## 🟠 Altas

<a id="sec-02"></a>
### SEC-02 · Un usuario registrado puede operar en otro comercio
**OWASP:** A01 Control de acceso roto · ✅ Verificado

**Dónde:** `backend/app/api/pedidos.py:145` (`/registrado`) y `backend/app/api/dependencies.py` (`get_current_active_user`).

`get_current_active_user` valida la firma del JWT y que el usuario esté activo, pero **no compara `user.tenant_id` con el tenant resuelto** de la request. Solo `require_operador_o_admin` hace esa comparación. El JWT tampoco lleva un claim de tenant.

**PoC:** un cliente de `demo` (con su propio token) envió `POST /api/pedidos/registrado` con `X-Tenant-Subdomain: otro` → `200 OK`; el pedido quedó con `tenant_id = 2` y `usuario_id` de un usuario del tenant 1.

**Impacto:**
- Un usuario puede **llenar la cola de otro comercio** con pedidos (ruido/abuso).
- Cuando el operador del otro comercio cambie el estado, `send_status_update_email` le manda un mail al usuario **ajeno** con códigos y nombre del otro negocio (fuga de información).
- En producción la variante es igual: basta enviar el token propio con el `Host` de otro subdominio.

**Remediación:**
```python
def get_tenant_user(user: Usuario = Depends(get_current_active_user),
                    tenant: Tenant = Depends(get_current_tenant)) -> Usuario:
    if user.tenant_id != tenant.id:
        raise HTTPException(403, "Esta cuenta no pertenece a este comercio")
    return user
```
Usarla en `/registrado`, `/mis-pedidos`, `/repetir` y `/auth/me`, y además incluir `tid` (tenant id) en el JWT y validarlo.

---

<a id="sec-04"></a>
### SEC-04 · Operador demo con credenciales públicas, sembrado en cualquier entorno
**OWASP:** A04 Diseño inseguro · A07 Fallas de autenticación · ✅ Verificado por lectura

**Dónde:** `backend/app/main.py:35-95` (`seed_demo_data`), `:87` (contraseña `operador123`), `:95` (la **imprime en el log**), `:109` (se ejecuta siempre salvo `testing`); `backend/app/api/dependencies.py:33, 40` (fallback a `"demo"`).

**Problemas:**
1. `seed_demo_data()` corre en **cada arranque en cualquier entorno distinto de `testing`**, incluido producción. Si el tenant `demo` no existe, se crea con el operador `operador@printly.ar` / `operador123`.
2. La contraseña se escribe en el log (`logger.info(...)`), visible para quien tenga acceso a los logs.
3. `get_tenant_subdomain` **cae en `"demo"`** ante cualquier `Host` que no encaje (IP, dominio raíz `printly.ar`, `localhost`): un host mal configurado o un acceso por IP resuelve al tenant con credenciales conocidas.

**Impacto:** acceso de operador al tenant `demo` por cualquiera. Si ese tenant se usa para demostraciones a clientes reales (con archivos reales), expone datos. Combinado con SEC-03, es la puerta de entrada más fácil.

**Remediación:** sembrar solo si `ENVIRONMENT == "development"`; generar una contraseña aleatoria y mostrarla **una sola vez** por consola o variable de entorno; no loguearla; y en producción devolver `404` ante un `Host` desconocido en vez de caer en `"demo"`.

---

<a id="sec-05"></a>
### SEC-05 · Subidas sin tope de tamaño ni validación de tipo
**OWASP:** A04 Diseño inseguro · ✅ tipos / 🔎 tamaño

**Dónde:** `backend/app/api/pedidos.py:32-42, 61-131`.

- **Sin tope de tamaño:** no hay límite en la app, ni `client_max_body_size` (no hay proxy). `content = await archivo.read()` (`:38`) carga **el archivo entero en memoria**.
- **Sin validación de tipo:** ✅ PoC: `.html`, `.svg`, `.php`, `.exe` y archivos sin extensión se aceptan (ver SEC-01).
- **Endpoint anónimo:** `/invitado` no exige cuenta; Turnstile solo valida en producción (SEC-03/SEC-11).
- **Sin cuota ni limpieza:** no hay límite por IP/tenant ni expiración de archivos (BUG-09).

**Impacto:** un único cliente puede agotar la RAM del proceso (un solo upload grande) o llenar el disco del servidor, afectando a **todos los comercios** del mismo host (el plan prevé un servidor compartido con Deskly y otras apps). Además, mientras se lee el archivo se retiene un lock en la DB (BUG-02), así que la denegación se amplifica.

**Remediación:**
```python
MAX_BYTES = 25 * 1024 * 1024          # configurable por tenant (plan §3: tope_mb_pedido)
size = 0
async with aiofiles.open(file_path, "wb") as out:
    while chunk := await archivo.read(1024 * 1024):     # streaming, nunca todo en RAM
        size += len(chunk)
        if size > MAX_BYTES:
            await out.close(); os.remove(file_path)
            raise HTTPException(413, "El archivo supera el máximo permitido")
        await out.write(chunk)
```
Más: `client_max_body_size` en el proxy, rate limit por IP en `/invitado` (SEC-06), y el cron de expiración.

---

<a id="sec-10"></a>
### SEC-10 · Postgres y servicios de desarrollo expuestos en la compose
**OWASP:** A05 Configuración insegura · ✅ Verificado por lectura

**Dónde:** `docker-compose.yml`.

| Línea | Problema |
|---|---|
| `10` | `"5433:5432"` publica **PostgreSQL en todas las interfaces** del host |
| `6-8` | Credenciales por defecto `postgres` / `postgres` |
| `25` | `"8000:8000"` expone la API directamente, sin proxy ni TLS |
| `27` + `37` | `./backend:/app` (bind mount) y `uvicorn … --reload`: modo desarrollo |
| `44, 51` | El servicio del frontend es el **dev server de Vite** (`npm run dev`) en `0.0.0.0:4050` |
| — | Sin `USER` no-root en los Dockerfile, sin `mem_limit` (que el plan §3 exige), sin `healthcheck` de las apps |
| `./backend` | Los archivos de clientes (`storage/`) viven **dentro del árbol del código** montado |

**Impacto:** quien alcance el puerto 5433 con las credenciales por defecto lee/escribe toda la base (usuarios, hashes, pedidos). El dev server de Vite tiene además vulnerabilidades propias (SEC-09).

**Remediación:** `docker-compose.prod.yml` separado:
```yaml
services:
  db:
    image: postgres:15-alpine
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/db_password      # sin defaults
    # SIN "ports:" — solo red interna
    networks: [internal]
  backend:
    build: ./backend
    user: "10001:10001"
    read_only: true
    mem_limit: 512m
    command: uvicorn app.main:app --host 0.0.0.0 --port 8000   # sin --reload
    environment: { ENVIRONMENT: production }
    volumes: [ "printly_storage:/app/storage" ]                # volumen nombrado, fuera del código
    networks: [internal]
  proxy:                                                       # Caddy/Nginx: único servicio publicado
    image: caddy:2
    ports: ["80:80", "443:443"]
    # sirve el build estático del frontend + proxy a backend + TLS + headers de seguridad
    networks: [internal, public]
```
El frontend se **compila** (`npm run build`) y se sirve como estático; el dev server no va a producción.

---

## 🟡 Medias

<a id="sec-06"></a>
### SEC-06 · Sin rate limiting, sin política de contraseñas, enumeración de usuarios
**OWASP:** A07 Fallas de identificación y autenticación · ✅ Verificado

| Prueba | Resultado |
|---|---|
| 60 logins fallidos seguidos contra una cuenta | **60 × `400`, ningún `429`**: sin límite ni bloqueo |
| Registro con contraseña `"a"` | `200 OK` (sin longitud mínima) |
| Registro con un email existente | `400 "El email ya está registrado en este comercio"` → **enumera** cuentas |
| Tiempo de login con usuario existente vs inexistente (mediana de 8 intentos) | **319,8 ms vs 5,9 ms** → ~54× de diferencia |

La diferencia de tiempo se debe a que, si el usuario no existe, el código retorna **sin ejecutar bcrypt** (`auth.py:113-115`), de modo que un atacante distingue cuentas válidas por latencia aunque el mensaje sea idéntico.

**Otros puntos:** `/auth/registro` envía un email a cualquier dirección sin límite (con un SMTP real, sirve de vector de *mail bombing*); `/pedidos/invitado` y `/seguimiento/{token}` tampoco tienen límite.

**Remediación:**
- Rate limit por IP **y** por email (por ejemplo `slowapi`, y/o reglas de Cloudflare/Nginx `limit_req`). Sugerencia: 5 intentos fallidos → bloqueo creciente de 15 min.
- Contraseña ≥ 8–10 caracteres y rechazo de las más comunes.
- **Igualar el tiempo:** si el usuario no existe, verificar contra un hash ficticio.
```python
DUMMY = get_password_hash("dummy-password-for-timing")
ok = verify_password(form_data.password, usuario.password_hash if usuario else DUMMY)
if not usuario or not ok: raise HTTPException(401, "Email o contraseña incorrectos")
```
- Respuesta idéntica en el registro ("Si el email es válido, te enviamos un link") para no enumerar.

---

<a id="sec-07"></a>
### SEC-07 · Token de acceso a archivos en la URL; un único token para estado y descarga
**OWASP:** A01 Control de acceso roto · A09 Fallas de registro · ✅ Verificado por lectura

**Dónde:** `archivos.py:22` (`token` como *query param*), `Ticket.jsx:11` (usa `pedido.token` para la URL del operador), `pedidos.py:309-340` (docstring del seguimiento).

1. **Token en la URL.** Las URLs quedan en historial del navegador, logs del proxy/servidor y cabecera `Referer`. Quien vea un log obtiene acceso al documento.
2. **Un token, dos poderes.** El `token_seguimiento` que se comparte por WhatsApp para ver el *estado* **también autoriza descargar el archivo** (`/api/archivos/{id}?token=…`). El docstring del endpoint de seguimiento afirma "NO expone el archivo", pero quien reciba el link (por reenvío, captura de pantalla de un grupo) puede bajar el documento. Con un DNI o un contrato impreso, es un riesgo real.
3. **El operador usa el token de pedido** (no su JWT) para la vista previa, así que el token del cliente viaja en la URL en el flujo diario.

**Remediación:** separar `token_seguimiento` (solo estado) de un acceso de descarga que exija JWT o una **URL firmada de corta vida** (por ejemplo, 60 s) emitida por el backend; en el front, obtener el archivo con `Authorization` (como ya hace "Imprimir") y mostrarlo desde un blob, sin token en la URL.

---

<a id="sec-08"></a>
### SEC-08 · JWT de 7 días en `localStorage`, sin revocación ni claim de tenant
**OWASP:** A07 · 🔎 Análisis estático

**Dónde:** `config.py:11` (`ACCESS_TOKEN_EXPIRE_MINUTES = 60*24*7`), `AuthContext.jsx:13` (`localStorage.setItem('token', …)`), `security.py`.

- Un token robado (XSS de SEC-01, o dispositivo compartido en el mostrador) sirve **7 días** y no hay forma de revocarlo (no hay lista de revocación, ni `jti`, ni *logout* del lado servidor).
- `localStorage` es legible por cualquier script del origen.
- El token no lleva `tid`, lo que habilita SEC-02.
- Se mezclan roles de cliente y operador con la misma duración de sesión; un operador en un equipo compartido deja una sesión de una semana.

**Remediación:** token de acceso corto (15–30 min) + *refresh token* rotativo en cookie `HttpOnly; Secure; SameSite=Lax`, o directamente sesión por cookie; claims `tid`, `iat`, `jti`; duración menor para `operador/admin` y botón "cerrar sesión en todos los dispositivos".

---

<a id="sec-09"></a>
### SEC-09 · Dependencias con vulnerabilidades conocidas y sin lockfile
**OWASP:** A06 Componentes vulnerables · ✅ Verificado con `pip-audit` y `npm audit`

**Backend.** `requirements.txt` usa `>=` sin lockfile. Auditando las **versiones mínimas** que permite:

| Paquete | Versión mínima permitida | Hallazgos | Corregido en |
|---|---|:---:|---|
| `python-multipart` | 0.0.6 | 9 advisories (PYSEC-2024-38, PYSEC-2026-1850/1851/1852/3036–3040) | hasta 0.0.31 |
| `python-jose` | 3.3.0 | 4 (PYSEC-2024-232/233, PYSEC-2025-185, PYSEC-2026-4298) | 3.4.0 para los dos primeros; **sin versión corregida listada** para los otros dos |
| `fastapi` | 0.103.1 | PYSEC-2024-38 | 0.109.1 |
| `pydantic` | 2.3.0 | PYSEC-2026-1812 | 2.4.0 |

*Total: 25 hallazgos en 4 paquetes.*

**Matices importantes (para no sobredimensionar):**
- Como `requirements.txt` usa `>=`, un `pip install` nuevo trae **las últimas versiones**; la exposición real depende de **qué se instaló en la imagen**. El problema de fondo es la **falta de pinning/lockfile**: el build no es reproducible y puede resolver distinto mañana. Auditá la imagen construida con `pip-audit` dentro del contenedor.
- Para `python-jose`, Printly fija `algorithms=["HS256"]` y no usa JWE, lo que reduce el impacto práctico de los dos primeros advisories. Aun así, los otros dos **no tienen versión corregida listada**: conviene evaluar migrar a `PyJWT` (o `joserfc`/`authlib`), que tienen mantenimiento más activo.
- `passlib` está declarada y **no se usa** (BUG-23): quitarla.

**Frontend.** `npm audit` sobre `package-lock.json`: **3 vulnerabilidades altas**:
- `vite` 8.2.0–8.2.2 (6 advisories: ejecución cruzada de scripts vía middleware personalizado, lectura de archivos fuera de `server.fs.allow`, exposición de los primeros 4 bytes de archivos vía `?vite-wasm-instance`, y 3 en `launch-editor` incluyendo ejecución de comandos con ciertos editores).
- `source-map-js` (DoS del *event loop* por offsets de sección en source maps).
- Solución disponible: `npm audit fix`.

**Relevancia:** son vulnerabilidades del **servidor de desarrollo** de Vite, pero en este proyecto **ese es el servicio que se publica** (`docker-compose.yml:51`). Se agravan por SEC-10.

**Remediación:** generar lockfile con hashes (`pip-compile --generate-hashes` o `uv lock`), separar `requirements-dev.txt` (pytest) del de producción, `npm audit fix`, compilar el front a estático, y agregar `pip-audit` + `npm audit` al CI.

---

<a id="sec-11"></a>
### SEC-11 · Cloudflare Turnstile mal integrado
**OWASP:** A05 · A07 · 🔎 Análisis estático

**Dónde:** `frontend/src/components/ClienteForm.jsx:182`, `backend/app/api/pedidos.py:44-59`, `config.py:25-26`.

- **El front usa la sitekey de prueba hardcodeada** (`1x00000000000000000000AA`) y **ignora** `VITE_TURNSTILE_SITE_KEY`, que sí está definida en `.env.example`. Las sitekeys de prueba de Cloudflare producen tokens que solo valida el *secret* de prueba.
- **Consecuencia en producción:** si se configura el *secret* real, **todos los pedidos de invitado fallan** (cae el flujo principal); si se deja el secret de prueba, **no hay protección anti-bot** (lo valida todo).
- El backend valida **solo** en `ENVIRONMENT == "production"`; en cualquier otro entorno acepta cualquier token no vacío (y la compose fuerza `development`: SEC-03).
- No envía `remoteip`, y una caída de red hacia Cloudflare produce un `500` sin manejo (`httpx` sin `try/except`).
- `Settings.TURNSTILE_SITE_KEY` está definido pero no se usa.

**Remediación:** leer la sitekey de `import.meta.env.VITE_TURNSTILE_SITE_KEY`; fallar al arrancar en producción si el secret es el de prueba; manejar excepciones de red (decidir si se *falla cerrado*); enviar `remoteip`; y complementar con rate limit propio (Turnstile no reemplaza el control de abuso).

---

<a id="sec-13"></a>
### SEC-13 · Retención y protección de datos personales
**OWASP:** A04 Diseño inseguro · 🔎 Análisis estático

- **Documentos que nunca se borran** (BUG-09): `expira_en` no se usa y no hay job de limpieza. Los clientes suben material sensible; el propio test de acceso a archivos usa el nombre `dni_frente.pdf`, un caso de uso realista.
- Los archivos viven en `backend/storage/` dentro del árbol del código, sin cifrado en reposo ni volumen dedicado.
- `storage/emails_mock.log` escribe **emails y tokens de verificación** en texto plano en disco, con los datos personales (`to`, nombre).
- Se recolecta un contacto del invitado (`mail o teléfono`) que no se usa (BUG-08): principio de **minimización** de datos.
- Se guardan nombre, apellido, email y teléfono de usuarios sin aviso de privacidad ni política de retención.

**Consideración legal (no es asesoramiento jurídico):** en Argentina rige la Ley 25.326 de Protección de los Datos Personales. Conviene que un profesional revise si el servicio, que almacena documentos de terceros, requiere registro de la base, aviso de privacidad y política de retención.

**Remediación técnica:** job de expiración (F-08), borrado seguro tras `entregado`, retención máxima documentada, volumen cifrado, no loguear PII ni tokens, aviso de privacidad en el formulario y la opción de eliminar la cuenta/datos.

---

## 🔵 Bajas

<a id="sec-12"></a>
### SEC-12 · Hardening HTTP ausente
**OWASP:** A05 · ✅ Verificado

- **`/docs` y `/openapi.json` públicos** (`200` en ambos, PoC `[09]`): exponen el mapa completo de la API. Deshabilitar en producción: `FastAPI(docs_url=None, redoc_url=None, openapi_url=None)`.
- **Sin cabeceras de seguridad:** `Content-Security-Policy`, `X-Frame-Options`/`frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy` (importante por SEC-07), `Strict-Transport-Security`, `Permissions-Policy`.
- **Sin `TrustedHostMiddleware`:** el tenant se deriva del `Host` (`dependencies.py`), así que conviene restringirlo a `*.printly.ar` y rechazar el resto.
- **CORS:** `allow_methods=["*"]` y `allow_headers=["*"]` con `allow_credentials=True` (`main.py:29-32`); restringir a los métodos y cabeceras reales. Dos IPs de LAN privadas (`192.168.0.100`) están en el valor por defecto de `CORS_ORIGINS` (`config.py:21-22`).
- **Subdominio y cantidad de partes:** `parts = host.split("."); len(parts) >= 3` asume dominios de un solo nivel; con `printly.com.ar` (alternativa que el plan menciona) el primer label sería `printly`, no el tenant.

---

<a id="sec-14"></a>
### SEC-14 · Verificación por GET sin reenvío; `int(sub)` sin proteger
**OWASP:** A07 · 🔎 Análisis estático

- `GET /api/auth/verificar/{token}` **modifica estado**: los *prefetch* de clientes de correo y los escáneres de enlaces pueden "consumir" el token antes que el usuario. Mejor: la página del front hace un `POST`.
- El mensaje de token vencido dice "Solicitá uno nuevo" (`auth.py:90`), pero **no existe un endpoint de reenvío**: la cuenta queda inaccesible (ver BUG-03).
- `dependencies.py:65`: `int(user_id)` queda **fuera** del `try/except JWTError`; un `sub` no numérico (con un token firmado) causa un `500` en lugar de `401`. Impacto bajo (requiere firmar el token), pero es una fuga de excepciones sin manejar.

---

## ✅ Verificado como correcto

Controles que sí se probaron y funcionan:

| Control | Evidencia |
|---|---|
| Aislamiento por tenant en endpoints de operador | Test cross-tenant → `403`; 11 queries revisadas con `tenant_id` |
| IDOR en `/api/archivos/{id}` | Sin token ni JWT → `401`; con token ajeno no coincide → `401` |
| Path traversal en subidas | `../../etc/x.py` guardado como `storage/<uuid>.py` |
| XSS reflejado/DOM en React | Sin `dangerouslySetInnerHTML` ni `innerHTML`; el estado `<img onerror>` guardado en BUG-07 se renderiza como texto |
| Inyección SQL | Solo ORM con parámetros; sin SQL crudo en `app/` |
| CSRF | Autenticación por `Authorization: Bearer`, no por cookie |
| Hash de contraseñas | bcrypt con salt aleatorio (cost por defecto = 12) |
| Entropía del token de seguimiento | `secrets.token_urlsafe(12)` = 96 bits |
| Expiración y uso único del token de verificación | Tests `expirado` y `reuso` → `400` |
| Secretos en el repositorio | Solo `.env.example`; `.gitignore` cubre `.env`, `storage/`, `venv/` |
| Migraciones ↔ modelos | 0 diferencias entre `alembic upgrade head` y la metadata |

---

## Checklist de hardening previo a producción

- [ ] `docker-compose.prod.yml` separado; BD **sin** puerto publicado; usuario no-root; `mem_limit`; volumen nombrado para `storage/`
- [ ] `ENVIRONMENT=production` por defecto; arranque que **falla** con clave débil/por defecto/placeholder
- [ ] `SECRET_KEY` aleatoria de ≥ 32 bytes (`openssl rand -hex 32`); rotación documentada
- [ ] Seed del demo solo en desarrollo; sin credenciales conocidas en producción; sin contraseñas en logs
- [ ] `ALLOW_SUBDOMAIN_HEADER=false`; `TrustedHostMiddleware`; `404` en hosts desconocidos
- [ ] Whitelist de tipos con magic bytes; `attachment` + `nosniff` + CSP `sandbox`; tope de tamaño con streaming
- [ ] `get_tenant_user` en todos los endpoints de usuario; claim `tid` en el JWT
- [ ] Rate limiting (login, registro, `/invitado`, `/seguimiento`); política de contraseñas; anti-enumeración (hash ficticio)
- [ ] Turnstile con sitekey/secret reales por variable de entorno
- [ ] Proxy con **TLS** y cabeceras (CSP, HSTS, `nosniff`, `Referrer-Policy`, `frame-ancestors`); `/docs` deshabilitado
- [ ] JWT corto + refresh en cookie `HttpOnly`; revocación; menor duración para operador
- [ ] Lockfile con hashes; `pip-audit` y `npm audit` en CI; frontend **compilado**, no dev server
- [ ] Job de expiración/borrado de archivos; monitoreo de disco **real**; backups cifrados de la BD
- [ ] Aviso de privacidad y política de retención revisados por un profesional
- [ ] Logs sin PII ni tokens; alertas ante picos de `4xx/5xx`

## Tests de seguridad a agregar

```python
def test_html_upload_is_rejected(client, tenant, sucursal):
    r = post_invitado(client, name="evil.html", content=b"<script>1</script>")
    assert r.status_code == 415

def test_registered_user_cannot_order_in_other_tenant(client, client_token, tenant_otro):
    r = post_registrado(client, headers={"X-Tenant-Subdomain": "otro", "Authorization": f"Bearer {client_token}"})
    assert r.status_code == 403

def test_login_timing_does_not_leak_existence(client):
    t_real = median_time(login, "real@x.com"); t_fake = median_time(login, "nadie@x.com")
    assert abs(t_real - t_fake) / t_real < 0.5

def test_weak_secret_key_rejected_at_startup(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development"); monkeypatch.setenv("SECRET_KEY", "super_secret_jwt_key_for_mvp")
    with pytest.raises(RuntimeError): Settings().validate_security()

def test_upload_over_limit_returns_413(client, tenant, sucursal):
    assert post_invitado(client, content=b"%PDF-" + b"0" * (MAX_BYTES + 1)).status_code == 413

def test_login_is_rate_limited(client, user):
    codes = [login(client, user.email, f"mal{i}").status_code for i in range(20)]
    assert 429 in codes
```

---

## Apéndice — PoC ejecutados

Los siguientes fragmentos reproducen los hallazgos sobre los *fixtures* existentes de `tests/conftest.py`. Se ejecutaron en una copia local con SQLite en memoria; **no** contra ningún servidor.

```python
H = {"X-Tenant-Subdomain": "demo"}

def test_poc_html_inline(client, db_session, test_tenant):          # SEC-01
    suc = db_session.query(Sucursal).first()
    r = client.post("/api/pedidos/invitado", headers=H,
        data={"nombre": "A", "sucursal_id": suc.id, "turnstile_token": "t"},
        files={"archivo": ("evil.html", io.BytesIO(b"<script>alert(1)</script>"), "text/html")})
    tok = r.json()["token_seguimiento"]
    arch = db_session.query(Archivo).order_by(Archivo.id.desc()).first()
    g = client.get(f"/api/archivos/{arch.id}?token={tok}", headers=H)
    # → text/html; charset=utf-8 | inline; sin nosniff ni CSP

def test_poc_cross_tenant(client, db_session, client_token, tenant_otro, suc_otro):   # SEC-02
    r = client.post("/api/pedidos/registrado", data={"sucursal_id": suc_otro.id},
        files={"archivo": ("a.pdf", io.BytesIO(b"%PDF"), "application/pdf")},
        headers={"X-Tenant-Subdomain": "otro", "Authorization": f"Bearer {client_token}"})
    # → 200 ; pedido.tenant_id = otro, usuario.tenant_id = demo

def test_poc_sin_rate_limit(client, test_tenant, client_user):      # SEC-06
    codes = [client.post("/api/auth/login",
             data={"username": client_user.email, "password": f"mal{i}"}, headers=H).status_code
             for i in range(60)]
    # → {400}: ningún 429
```

**Mediciones:** `pip-audit -r <versiones-mínimas> --no-deps` → 25 hallazgos en 4 paquetes · `npm audit --package-lock-only` → 3 altas · login existente/inexistente → 319,8 ms / 5,9 ms · `GET /api/pedidos/` con 60 pedidos → 123 sentencias SQL.
