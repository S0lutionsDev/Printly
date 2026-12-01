# Printly — Auditoría Senior: Resumen Ejecutivo

**Fecha:** 9-nov-2026 · **Snapshot analizado:** `Printly.zip` (archivos del 3-nov-2026) · **Alcance:** backend FastAPI, frontend React/Vite, Docker Compose, migraciones, tests y documentos de plan.

Esta auditoría tiene cuatro entregables:

| Archivo | Contenido |
|---|---|
| `00-RESUMEN-EJECUTIVO.md` | Este documento: veredicto, prioridades y hoja de ruta |
| `01-BENCHMARK-Y-MEJORAS.md` | Comparativa con software/servicios similares + mejoras funcionales y visuales priorizadas |
| `02-BUGS-Y-ERRORES.md` | 26 bugs con evidencia, ubicación (archivo:línea) y corrección |
| `03-SEGURIDAD.md` | 14 hallazgos de seguridad con PoC, impacto y remediación |

---

## 1. Cómo se hizo (y qué tan confiable es cada hallazgo)

No fue solo lectura de código. Se ejecutó el proyecto y se escribieron **pruebas de explotación propias** (11 PoC) sobre la suite existente, además de auditorías de dependencias.

| Etiqueta | Significado |
|---|---|
| ✅ **Verificado** | Reproducido con un PoC ejecutado o una herramienta (pytest, pip-audit, npm audit, medición) |
| 🔎 **Análisis estático** | Deducido leyendo el código; la lógica es clara pero no se ejecutó |
| ⚠️ **Depende del entorno** | Real, pero su impacto depende de cómo se despliegue |

**Limitación honesta:** en el entorno de análisis no se pudo correr PostgreSQL ni un navegador. Los hallazgos que dependen de Postgres (lock `FOR UPDATE` durante I/O, overflow de `Numeric(10,2)`) y los visuales (render real, comportamiento de audio) están marcados como 🔎. Los 19 tests existentes **pasan**, y las migraciones Alembic coinciden con los modelos (**0 diferencias** comparando metadata).

---

## 2. Veredicto

**Printly tiene una base de arquitectura sólida para ser un MVP:** multi-tenant con `tenant_id` en todas las queries, roles con chequeo cruzado de tenant, precios con `Decimal`, contador de códigos con `FOR UPDATE`, migraciones limpias, tests de autorización y de IDOR en archivos, y un `.gitignore` correcto. El trabajo de la "Fase 0" del documento `PRINTLY-V2-prompts` resolvió los bloqueantes graves de la versión anterior.

**Pero hoy no es desplegable de forma segura.** El problema central no es una línea de código: es que **la configuración por defecto elude las protecciones que el propio código tiene**. El `docker-compose.yml` fuerza `ENVIRONMENT=development` y una `SECRET_KEY` pública, así que la validación de producción (`validate_production`) nunca se activa. Quien siga el `NOTAS.md` (`docker compose up -d --build`) obtiene un sistema con JWT forjable.

| Dimensión | Nota | Por qué |
|---|:---:|---|
| Arquitectura / modelo de datos | **7.5 / 10** | Multi-tenant bien pensado, migraciones consistentes, servicios separados |
| Calidad de código | **6.5 / 10** | Limpio y legible; commits dobles, N+1, validación de entrada ausente |
| Seguridad | **3.5 / 10** | Buenas bases de autorización, pero defaults inseguros, XSS por archivos y sin límites |
| Operabilidad / producción | **3 / 10** | Compose solo-dev, sin expiración de archivos, sin proxy/TLS, sin observabilidad |
| Producto / UX | **6 / 10** | Flujo invitado ágil y buen seguimiento en vivo; faltan funciones del plan (WhatsApp, multi-archivo, preview) |

---

## 3. Los 10 problemas que hay que resolver primero

Ordenados por riesgo real. Los IDs apuntan a los documentos 02 y 03.

| # | ID | Problema | Sev. | Esfuerzo |
|---|---|---|:---:|:---:|
| 1 | **SEC-03** | La compose fuerza modo desarrollo + `SECRET_KEY` pública → **cualquiera puede forjar un token de operador**. La guarda de producción nunca corre | 🔴 | S |
| 2 | **SEC-10** | Postgres expuesto en `:5433` con `postgres/postgres`, dev server de Vite y `--reload` como "producción" | 🟠 | S |
| 3 | **SEC-04** | Operador demo `operador@printly.ar / operador123` se siembra en *cualquier* entorno y la clave se imprime en el log | 🟠 | S |
| 4 | **SEC-01** | Un invitado sube `evil.html`; el operador hace clic en "Vista previa" y el HTML se ejecuta **inline** desde la API (✅ PoC) | 🟠 | S |
| 5 | **SEC-02** | Un cliente de un comercio puede crear pedidos en **otro comercio** cambiando el tenant (✅ PoC) | 🟠 | S |
| 6 | **SEC-05 / BUG-02** | Subidas sin límite de tamaño ni tipo, leídas enteras en RAM, **mientras se retiene el lock del contador** de pedidos | 🟠 | M |
| 7 | **BUG-01** | Pedido y archivo se guardan en dos commits: si falla el segundo queda un **pedido huérfano sin archivo** (✅ PoC) | 🟠 | S |
| 8 | **BUG-03** | El link de verificación de email apunta a `localhost:5173` y el front llama a `localhost:8000`: **nadie puede registrarse fuera de tu PC** | 🟠 | S |
| 9 | **BUG-05** | El precio que ve el cliente **no coincide** con el que cobra el backend (ignora doble faz, redondea distinto) (✅ medido) | 🟠 | S |
| 10 | **BUG-04** | "Hoy" en estadísticas usa UTC: **de 21:00 a 24:00 hora argentina el dashboard muestra el día siguiente vacío** (✅ simulado) | 🟡 | S |

*S = menos de medio día · M = 1–3 días · L = más de 3 días.*

Los items 1–5 y 7–9 son correcciones **chicas** con alto retorno. Se pueden cerrar en una semana de trabajo.

---

## 4. Estado de la auditoría anterior (Fase 0 de `PRINTLY-V2-prompts`)

Se contrastó cada hallazgo de la auditoría previa contra el código actual:

| # | Hallazgo previo | Estado hoy |
|---|---|---|
| 1–2 | Import roto y nombres de campos inconsistentes | ✅ Resuelto |
| 3 | Sin migraciones | ✅ Resuelto (0 drift con los modelos) |
| 4 | Ruta `/seguimiento/{token}` inexistente | ✅ Resuelto (front + back, con tests) |
| 5 | Endpoints del negocio y archivos sin autenticación (IDOR) | ✅ Resuelto (roles + token por pedido) |
| 6 | `X-Tenant-Subdomain` con prioridad sobre `Host` | 🟡 Parcial: ahora es opcional, **pero la compose lo habilita** (SEC-03) |
| 7 | `SECRET_KEY` hardcodeada / CORS `*` | 🟡 Parcial: viene de env, pero **mantiene un default público** (SEC-03). CORS ya es lista explícita |
| 8 | Turnstile con secret de prueba | ❌ **Pendiente**: sitekey de prueba hardcodeada en el front (SEC-11) |
| 9 | Subida sin validar tipo/tamaño | ❌ **Pendiente** (SEC-05) |
| 10 | `repetir` reutiliza el mismo archivo | ✅ Resuelto (copia física), salvo si el original ya no existe (BUG-20) |
| 11 | `.env` y `venv/` dentro del zip | ✅ Resuelto |
| 12 | Código de pedido por `count+1` | ✅ Resuelto (contador por tenant) |
| 13 | Precio ignora `descuento_doble_faz`, usa `float` | 🟡 Backend resuelto; **el frontend sigue con la lógica vieja** (BUG-05) |
| 14 | `KeyError` en stats con estado `expirado` | ✅ Resuelto |
| 15 | Un pedido = un archivo con una sola config | ❌ **Pendiente** (Fase 1 del plan) |
| 16 | `localhost:8000` hardcodeado | 🟡 Parcial: quedan 2 ocurrencias (BUG-03) |
| 17 | Emails mockeados a archivo | ❌ **Pendiente** |

**Balance: 8 resueltos, 4 parciales, 4 pendientes.** Buen avance, pero lo parcial es justo lo que bloquea el despliegue.

---

## 5. Lo que está bien hecho (conservar)

Un buen informe también dice qué **no** tocar:

- **Aislamiento multi-tenant:** todas las queries filtran por `tenant_id`; los endpoints de operador verifican `user.tenant_id == tenant.id` y hay un test cross-tenant.
- **Control de acceso a archivos:** `/api/archivos/{id}` exige token del pedido, o JWT de operador del mismo tenant, o dueño del pedido. Probado con IDOR.
- **Sin path traversal:** los archivos se guardan con `uuid4().hex`; probé `../../etc/x.py` y se guardó como `storage/<uuid>.py` (✅ PoC).
- **Sin XSS en React:** no hay `dangerouslySetInnerHTML` ni `innerHTML` en todo el front.
- **Dinero con `Decimal`** y `ROUND_HALF_UP` en el backend, con tests de pricing.
- **Tokens de seguimiento** de 96 bits (`token_urlsafe(12)`): no adivinables.
- **Accesibilidad de color:** los 9 pares texto/fondo medidos cumplen WCAG AA (mínimo 4.73:1).
- **Impresión directa desde el panel** (iframe + blob): es un diferencial real frente a la competencia.

---

## 6. Hoja de ruta sugerida

### Sprint 0 — "Desplegable" (≈ 1 semana)
Cierra los bloqueantes. No agrega funciones.
1. `docker-compose.prod.yml` separado; `ENVIRONMENT=production` por defecto; falla al arrancar con clave débil (SEC-03, SEC-10).
2. Seed del demo solo en desarrollo; contraseña aleatoria; no loguearla (SEC-04).
3. Whitelist de extensión + magic bytes, tope de tamaño, `Content-Disposition: attachment`, `nosniff` (SEC-01, SEC-05).
4. Dependencia `get_tenant_user` para `/registrado` (SEC-02).
5. Un solo `commit` por pedido; mover el lock del contador al final (BUG-01, BUG-02).
6. URL de verificación y `VerificarEmail.jsx` con `VITE_API_URL` / `PUBLIC_BASE_URL` (BUG-03).
7. Paridad de precio front/back: que el front consulte el cálculo al backend (BUG-05).
8. Zona horaria `America/Argentina/Buenos_Aires` en stats (BUG-04).

### Sprint 1 — "Confiable" (≈ 1–2 semanas)
Rate limiting + política de contraseñas + anti-enumeración (SEC-06) · validación de entrada con Pydantic (`ge`, `le`, `Literal`) · máquina de estados (BUG-07) · job de expiración y borrado (BUG-09) · índices + paginación + eliminar N+1 (BUG-10) · actualizar dependencias y generar lockfile (SEC-09) · Turnstile bien integrado (SEC-11).

### Sprint 2 — "Competitivo" (≈ 2–4 semanas)
WhatsApp `wa.me` + QR de mostrador · pantalla de configuración de precios/branding · multi-archivo con config por archivo · detección de páginas y preview · conversión DOCX→PDF · pedido de mostrador. Detalle y estimaciones en `01-BENCHMARK-Y-MEJORAS.md`.

---

## 7. Cobertura de tests: lo que falta

La suite actual (19 tests) cubre auth, roles, cross-tenant, IDOR de archivos, pricing, contador y repetir pedido. **No cubre** y debería:

- Subida de archivos maliciosos (extensión, tamaño, contenido).
- Usuario registrado de tenant A operando en tenant B.
- Valores numéricos fuera de rango y estados inválidos.
- Producción: `validate_production` rechaza claves débiles y el placeholder de `.env.example`.
- Turnstile en modo producción.
- Rate limiting y bloqueo de cuenta.
- Stats con zona horaria argentina.
- Frontend (0 tests) y E2E del flujo invitado → seguimiento.

Además, `conftest.py` escribe en el `storage/` real (por eso el zip trae 7 PDFs de prueba): usar `tmp_path`.
