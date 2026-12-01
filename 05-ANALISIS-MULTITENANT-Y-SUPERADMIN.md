# Printly — Análisis Multitenant y Panel Superadmin

**Fecha:** 12-nov-2026 · **Base analizada:** `Proyecto.zip` (la última versión que enviaste) · **Complemento:** `06-PLAN-DE-EJECUCION-SUPERADMIN.md` (el plan paso a paso).

Este documento responde tres preguntas: **(1)** en qué estado está hoy el multitenant de Printly, **(2)** qué opciones ofrece el mercado para cada decisión y cuál conviene, y **(3)** cómo queda la arquitectura objetivo con el panel `/superadmin`, los backups por tenant y el alta/modificación/baja de tenants.

> **Cómo leer las etiquetas.** ✅ = verificado ejecutando el código · 🔎 = por lectura de código · 📚 = respaldado por fuentes públicas (listadas al final) · ⚠️ = mi criterio, no una verdad de mercado.

---

## 1. Resumen: qué recomiendo

| # | Decisión | Recomendación | Por qué, en una línea |
|---|---|---|---|
| D1 | Modelo de datos multitenant | **Seguir con base compartida y `tenant_id`** (modelo *pool*) | Es el default del mercado para SaaS B2B con muchos tenants chicos; DB/esquema por tenant multiplica la operación sin que lo necesites |
| D2 | Garantía de aislamiento | **Sumar PostgreSQL Row-Level Security (RLS)** como red de seguridad | Hoy el aislamiento depende de acordarse del `WHERE tenant_id` en cada query |
| D3 | Identificar al tenant | **Proxy (Caddy) con wildcard `*.printly.ar`** y el backend confiando **solo** en el `Host` | Hoy en producción el tenant sale de un header que controla el cliente (✅ verificado) |
| D4 | Acceso del superadmin | **Cuenta propia + contraseña + TOTP obligatorio** en un host aparte (`admin.…`), con *step-up* para acciones destructivas; **passkeys en una 2ª etapa** | Es lo que pediste (authenticator) y el mercado recomienda sumar passkeys para cuentas admin |
| D5 | Construcción del panel | **React a medida** dentro de tu repo (pocas pantallas, flujos propios) | Los frameworks de admin genéricos exponen tablas crudas y no traen 2FA ni *step-up* |
| D6 | Backups | **Dos capas:** (A) respaldo de toda la base + archivos para desastres, (B) **exportación lógica por tenant** cifrada | Con base compartida, `pg_dump` no filtra por tenant: necesitás un exportador propio |
| D7 | Baja de tenants | **Borrado en dos pasos:** programar (gracia de 30 días) y luego purgar, siempre con backup previo verificado | Evita el error irreversible; es el patrón de los paneles de mercado |
| D8 | Destino de backups | **Backblaze B2** (o Cloudflare R2) + cifrado con **`age`** | B2 es lo más barato por TB; con `age` el servidor no puede descifrar sus propios backups |

**Lo importante:** la arquitectura que ya tenés **sirve**. Lo que falta no es rehacerla, sino cerrar tres brechas de aislamiento (D2, D3 y el ciclo de vida del tenant), agregar el panel y construir el exportador de backups.

---

## 2. Estado actual del multitenant (versión que enviaste)

### 2.1 Lo que mejoró desde la auditoría

La nueva versión incorpora gran parte de lo que se había recomendado. Verifiqué que **los 53 tests pasan**, y confirmé en el código:

| Área | Estado |
|---|---|
| Clave y entorno | `validate_security()` exige `SECRET_KEY` ≥ 32 y rechaza valores por defecto en producción; el entorno por defecto es `production` |
| Compose de producción | Existe `docker-compose.prod.yml`: Postgres **sin puerto publicado**, red interna, `mem_limit`, volumen para `storage` |
| Token | El JWT lleva el claim `tid` y se valida contra el tenant del usuario; expira en 24 h |
| Documentación de la API | `/docs` y `/openapi.json` ocultos en producción |
| Cabeceras HTTP | `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` |
| Subidas | Whitelist, *magic bytes*, streaming, límites, middleware de tamaño |
| Pedidos multi-archivo | Implementado, con servicio `pedidos_service.py` y migración `0003` |
| Retención | `cleanup.py` borra archivos vencidos |
| Rendimiento | Índices por `tenant_id` y `(tenant_id, creado_en)` |

### 2.2 Brechas del multitenant (lo que hay que resolver)

Probé la resolución de tenant con la configuración **de producción** (`ALLOW_SUBDOMAIN_HEADER=False`). Resultados ✅:

| Prueba | Resultado | Lectura |
|---|---|---|
| `Host: backend:8000` + header `X-Tenant-Subdomain: otro` | Devuelve el tenant **`otro`** | El tenant lo decide el cliente |
| `Host: <IP>:8000` + header `otro` | Devuelve **`otro`** | Idem (y el puerto 8000 está publicado en la compose) |
| `Host: demo.printly.ar` + header `otro` | Devuelve `demo` | Con dominio real el `Host` gana: correcto |
| Tenant con `activo = False` | **Se sigue sirviendo (200)** | La suspensión no se aplica |
| `Host: printly.ar` (raíz) | Cae en **`demo`** | Un host inesperado termina en un tenant real |
| `admin.`, `www.`, `api.` | `404` hoy, pero **no están reservados** | Mañana alguien podría crear un tenant "admin" |

**La causa de fondo.** `frontend/vite.config.js` usa un proxy con `changeOrigin: true`, así que el backend recibe `Host: backend:8000`. Eso activa la rama "acceso directo o interno" de `get_tenant_subdomain`, que **confía en el header** `X-Tenant-Subdomain`. Y el frontend **siempre** lo envía (`utils.js:64`). Resultado: en la topología de producción actual, la resolución por `Host` casi nunca se ejecuta.

**Impacto real (sin exagerar):** con el arreglo de `tid`, un usuario ya no puede operar en otro tenant con su token. Pero cualquiera puede **elegir el tenant** en endpoints públicos (crear pedidos como invitado en cualquier comercio, consultar su información) y los pedidos de abuso se cuelan donde no corresponde. Y para un panel de superadmin que administra suspensiones y bajas, **la identidad del tenant tiene que ser confiable**.

Otras brechas relevantes:

| # | Brecha | Evidencia | Qué implica para el superadmin |
|---|---|---|---|
| G1 | No existe el concepto de superadmin; los roles son `cliente / operador / admin` y todos tienen `tenant_id NOT NULL` | `models/usuario.py` | Hay que crear una identidad **separada** |
| G2 | El tenant sólo tiene `activo` (bool) y `plan_suscripcion` (texto); no hay estados de ciclo de vida, límites ni fechas | `models/tenant.py` | Falta `estado`, límites por plan, borrado programado |
| G3 | `activo` **no se valida** al resolver el tenant | ✅ prueba T4 | La suspensión no tendría efecto |
| G4 | El *seed* del tenant `demo` con `operador@printly.ar / operador123` corre **siempre**, también en producción | `main.py:99` | Credenciales conocidas en producción |
| G5 | La lógica de alta de tenant está en `services/create_operator.py` (un script de CLI) y duplicada en el *seed* | 🔎 | Hay que extraerla a un servicio único de aprovisionamiento |
| G6 | Los archivos se guardan planos (`storage/<uuid>.ext`), sin carpeta por tenant | `uploads.py:67` | Complica el backup, la cuota y el borrado por tenant |
| G7 | La tabla `archivos` **no tiene `tenant_id`** (llega vía `pedidos`) | `models/archivo.py` | Necesario para RLS y para exportar rápido |
| G8 | No hay límite de intentos de login | 🔎 `auth.py` sin *rate limit* | Crítico para un login de superadmin |
| G9 | La compose de producción publica `8000` y `4050` directo y sirve el front con `vite preview`; **no hay proxy ni TLS** | `docker-compose.prod.yml` | Con subdominios por tenant necesitás wildcard DNS + TLS |
| G10 | `Suscripcion` existe como modelo pero **nada la usa** | 🔎 | Base para facturación futura, fuera de este alcance |
| G11 | Las pruebas corren en SQLite | `conftest.py` | RLS y *locks* sólo se pueden probar en PostgreSQL |

---

## 3. Decisiones y opciones de mercado

### D1 · Modelo de aislamiento de datos

La industria llama **silo / bridge / pool** a los tres patrones (📚 AWS SaaS Lens, citado por varias fuentes): base por tenant, esquema por tenant, o tablas compartidas con `tenant_id`.

| | **Pool** (tablas compartidas) | **Bridge** (esquema por tenant) | **Silo** (base por tenant) |
|---|---|---|---|
| Aislamiento | Lógico, por fila | Espacio de nombres | Físico |
| Techo práctico de tenants 📚 | Millones | ~cientos a 1.000 | decenas a bajos cientos |
| Alta de un tenant | Un `INSERT` | `CREATE SCHEMA` + replicar todas las migraciones | Provisionar una base |
| Migraciones | Una sola | **Una por esquema** | Una por base |
| Backup por tenant 📚 | **No es nativo** (todos juntos) | `pg_dump` por esquema | Por base |
| Borrado de un tenant 📚 | `DELETE`s por `tenant_id` | `DROP SCHEMA … CASCADE` | Borrar la base |
| Pool de conexiones | Uno compartido | Más complejo | Un pool por base |
| Costo operativo | **Mínimo** | Medio | Alto |

**Lo que dice el mercado** 📚: el patrón por defecto para SaaS B2B es la base compartida con `tenant_id`, "salvo que el cumplimiento o la escala obliguen a aislar"; una de las guías es explícita: *"si empezás de cero, empezá con una sola base y `tenant_id`; subí de nivel si la escala o el cumplimiento lo exigen"*. El esquema por tenant es descrito como un "punto medio incómodo" (migraciones por esquema, como el silo, con aislamiento más débil), y su ergonomía de migración se complica a partir de unas decenas de tenants. En producción lo más común es un **híbrido**: *pool* para el plan estándar y *silo/bridge* para clientes enterprise que lo pagan.

**Aplicado a Printly:** tus tenants son locales de impresión chicos (miles de pedidos por año, no millones de filas por día). Pool es lo correcto. Tu pregunta de "independencia de cada tenant" se resuelve con **tres capas**, no con una base por tenant:

1. **Datos:** `tenant_id` en todas las tablas + **RLS** (D2).
2. **Archivos:** carpeta propia por tenant (`storage/t_<id>/`) y cuota.
3. **Operación:** backup, suspensión, borrado y restauración **por tenant** (D6, D7).

⚠️ **Camino de salida:** si un cliente grande exigiera base dedicada, el diseño con `tenant_id` + exportador por tenant (D6) permite **mudarlo a su propia base** después: exportás, restaurás en otra instancia, y apuntás ese tenant a otra `DATABASE_URL`. Conviene dejar eso anotado, no construirlo hoy.

**Descartado por ahora:** esquema por tenant (sumaría un bucle de migraciones por esquema a cada despliegue) y base por tenant (no se justifica sin un cliente que lo pague).

---

### D2 · Aislamiento defensivo con Row-Level Security

📚 El consenso técnico: aplicar el filtro de tenant en el código "funciona hasta el primer olvido"; **RLS lo mueve a la base**, de modo que una query sin `WHERE` devuelve cero filas en vez de datos ajenos. Las propias guías recomiendan tratarla como **red de seguridad**, no como la única barrera.

**Cómo se integra con FastAPI + SQLAlchemy (patrón recomendado):**
- Un rol de runtime (`printly_app`) **sin** `BYPASSRLS` y que **no sea dueño** de las tablas.
- `ENABLE` + **`FORCE ROW LEVEL SECURITY`** en cada tabla (sin `FORCE`, el dueño ignora las políticas 📚).
- La política compara `tenant_id` con `current_setting('app.tenant_id')`.
- El contexto se fija con `set_config('app.tenant_id', …, **true**)` (*transaction-local*) para que **no se filtre entre conexiones del pool** 📚.
- Si no hay contexto, las políticas no coinciden con nada: **falla cerrado**.

**Dos trampas que conviene conocer de antemano** 📚🔎:

1. **El `commit` borra el contexto.** Con `is_local=true`, el valor vive sólo dentro de la transacción. Tu código hace varios `commit()` por request; hay que **reaplicar el contexto al iniciar cada transacción** (evento `after_begin` de la sesión, leyendo `session.info`).
2. **El rol de la migración no puede ser el de runtime.** Alembic debe correr con un rol dueño; la app, con `printly_app`.

**Dos detalles específicos de tu esquema:**
- `archivos` no tiene `tenant_id` → agregarlo (con *backfill*) para que la política sea simple y rápida (G7).
- La tabla `tenants` **no** se protege con RLS: la consulta de resolución (`WHERE subdominio = …`) ocurre *antes* de conocer el tenant.

**El superadmin** necesita ver todos los tenants. Dos formas 📚:
- (a) Un valor de contexto `app.is_superadmin = 'on'` que las políticas aceptan, y que **sólo** fija el router `/api/superadmin`. **Recomendada.**
- (b) Un segundo rol con `BYPASSRLS` y un *engine* aparte. Más fuerte, pero duplica la configuración.

**Sinergia importante con los backups (D6):** el exportador por tenant puede correr **con el contexto de ese tenant fijado**. Así, aunque tuviera un bug, la base **no puede** incluir filas de otro tenant en el backup. Es una garantía de privacidad por construcción.

**Costo:** ~3–4 días. **Prerrequisito:** un PostgreSQL real en los tests (G11). **Cuándo:** antes de incorporar clientes reales (ver el plan).

---

### D3 · Identificar al tenant: borde, DNS y TLS

**Problema** (sección 2.2): el tenant sale de un header controlable por el cliente.

**Solución de fondo:** un **proxy inverso** delante de todo que (a) termine TLS, (b) pase el `Host` original, y (c) **elimine** cualquier `X-Tenant-Subdomain` entrante. El backend, en producción, deriva el tenant **sólo** del `Host` contra un `BASE_DOMAIN` configurado, y devuelve `404` ante cualquier host desconocido (adiós al *fallback* a `demo`).

| Opción de borde | Wildcard `*.printly.ar` | Dominio propio por tenant | Costo 📚 | Comentario |
|---|---|---|---|---|
| **Caddy** (certificado wildcard por DNS-01) | Sí | Sí, con *on-demand TLS* (endpoint `ask` que valida el dominio) | Gratis | Una sola pieza; fácil en tu VPS. **Recomendada para empezar** |
| **Cloudflare (proxy)** + Caddy/Nginx en origen | Sí (Universal SSL cubre el apex y subdominios de primer nivel en el plan gratis) | Con *Cloudflare for SaaS* | Free; *for SaaS* incluye **100 hostnames gratis**, luego ~US$0,10/mes cada uno | Suma WAF y protección DDoS. Muy buena como **capa 0** |
| Nginx + certbot | Sí (DNS-01) | Manual | Gratis | Más configuración manual |

**Subdominios reservados** 📚: `admin`, `www`, `api`, `app`, `superadmin`, `mail`, `status`, `docs`, `static`, `assets`, `cdn`. Un tenant llamado `api` que "secuestre" una ruta del sistema es un error clásico.

**Dominio propio de cada comercio** (`impresiones-lopez.com.ar`): no hace falta ahora. El diseño debe **dejar la puerta abierta** (una tabla `tenant_dominios` futura y Caddy `on_demand_tls` con endpoint `ask`, o Cloudflare for SaaS hasta 100 hostnames gratis). ⚠️ Es un diferencial vendible para un plan superior.

**Para el panel de superadmin:** un host aparte (`admin.printly.ar`). Las rutas `/superadmin` y `/api/superadmin` **sólo existen en ese host**; en cualquier host de tenant devuelven `404`. Así la superficie de ataque del panel no es descubrible desde el sitio de un comercio.

---

### D4 · Identidad del superadmin y segundo factor

**Regla de diseño:** el superadmin **no es un `Usuario`** de ningún tenant. Es una identidad separada, en tabla propia, con **firma de token y audiencia distintas**. Un token de operador jamás debe servir en `/superadmin`, ni al revés.

**Opciones de mercado para el segundo factor:**

| Opción | Resistente a phishing | Costo | Complejidad | Veredicto |
|---|:---:|---|:---:|---|
| **TOTP** (Google Authenticator, Authy, 1Password…) | No 📚 | $0 | Baja (`pyotp`) | **Lo que pediste. Fase 1** |
| **WebAuthn / passkeys** (Touch ID, Windows Hello, YubiKey) | **Sí** 📚 | $0 (biometría del equipo) o ~50–120 € por llaves | Media (`py_webauthn`) | **Fase 2** |
| Push (Duo, Okta Verify) | Parcial | Licencia | Media | No justifica la dependencia |
| SMS | No (SIM-swap) | Costo por mensaje | Baja | **Descartado** |

📚 La literatura reciente es consistente: TOTP es práctico pero **phisheable** (kits de *adversary-in-the-middle* como Evilginx proxean el login en tiempo real); para cuentas administrativas se recomienda **FIDO2/passkeys**, y una de las fuentes llega a calificar el TOTP puro para roles admin como "ya no defendible en 2026". ⚠️ Es una postura exigente; para un único dueño con TOTP bien implementado más las defensas de abajo, el riesgo es razonable **y** conviene planificar passkeys como mejora.

**Cómo hacer que TOTP sea sólido** (todo esto va en el plan):

| Medida | Qué protege |
|---|---|
| Secreto TOTP **cifrado en la base** (no en texto plano) | Un volcado de la DB no entrega los 2º factores |
| **Anti-replay:** guardar el último intervalo usado y rechazarlo | Reutilización de un código capturado |
| Ventana de tolerancia ±1 intervalo (30 s) | Desfase de reloj |
| **Códigos de recuperación** (10, de un solo uso, hasheados) | Pérdida del teléfono |
| **Login en dos pasos** con token intermedio de 5 min (`scope=mfa`) | Nunca se emite sesión sin el segundo factor |
| **Bloqueo progresivo** y límite de intentos por cuenta e IP | Fuerza bruta |
| **Cookie `__Host-` HttpOnly + SameSite=Strict** con **sesión opaca del lado servidor** (revocable; 15 min de inactividad y 8 h absolutas) y token **CSRF** | Robo de token por XSS (no vive en `localStorage`) y sesiones imposibles de revocar |
| **Step-up:** volver a pedir TOTP para borrar, restaurar, descargar backups o cambiar el subdominio | Una sesión robada no alcanza para acciones destructivas |
| **Sin alta pública ni recuperación por email**: la cuenta se crea por **CLI en el servidor** | 📚 Un panel de este nivel "es demasiado de confianza para recuperación self-service" |
| **Registro de auditoría** inmutable de cada acción | Trazabilidad y forense |

**Capa 0 opcional (muy recomendable):** poner `admin.printly.ar` detrás de **Cloudflare Access** o una VPN privada (Tailscale/WireGuard) para que ni siquiera se vea la pantalla de login desde Internet. Es defensa en profundidad, no reemplaza a TOTP. (⚠️ Verificar vigencia del plan gratuito de Cloudflare Access antes de depender de él.)

**Descartado:** un proveedor de identidad externo (Keycloak, Authentik, Auth0, Clerk…). Para 1–2 administradores sumaría infraestructura y dependencia sin beneficio proporcional.

---

### D5 · Cómo construir la interfaz del panel

📚 El mercado ofrece tres caminos: **desde cero**, **frameworks/plantillas** (react-admin, Refine) y **plataformas low-code** (Retool, Jet Admin, Appsmith…).

| Opción | Ventajas | Problemas para Printly |
|---|---|---|
| **React a medida** (en tu repo) | Reutiliza tus tokens de diseño y tu stack; control total del flujo de seguridad | Escribís las pantallas |
| Frameworks (react-admin, Refine) | Muy buenos para CRUD masivo | Tus flujos clave no son CRUD (baja en dos pasos, backup, *step-up*); suman una dependencia pesada |
| Admin auto-generado (SQLAdmin, starlette-admin) | Cero código | **Exponen tablas crudas** (incluidos hashes y secretos), no traen 2FA ni *step-up*, y rompen tu regla de "el superadmin es una identidad aparte" |
| Low-code (Retool, etc.) | Rápido | Necesita credenciales directas a la base; es lo opuesto a lo que querés |

**Recomendación:** **React a medida**, ~6 pantallas, como un *chunk* separado (no lo descargan los clientes). Si el panel creciera a más de ~15 pantallas de CRUD, reconsiderar Refine.

---

### D6 · Estrategia de backups

**El hecho técnico clave** 📚: con base compartida, el backup por tenant **no es nativo**. Un `pg_dump` saca todo junto; las tablas se filtran por tabla o esquema, **no por fila**. Con esquema por tenant sí sería trivial. Por eso la solución es de dos capas:

#### Capa A — Recuperación ante desastres (todo el sistema)

| Qué | Herramienta | Frecuencia |
|---|---|---|
| Base completa | `pg_dump -Fc` (formato custom) | Diaria |
| Archivos de clientes | `restic` o `rclone` cifrado | Diaria, incremental |
| Destino | Almacenamiento externo (ver abajo) | — |

📚 **Aclaración sobre PITR:** `pg_dump` sólo recupera al momento del respaldo. Si algún día necesitás recuperar "a las 14:37 de ayer", las herramientas físicas (pgBackRest, WAL-G, Barman) lo permiten. ⚠️ Con tu volumen **no hace falta hoy**. Nota de estado: hubo reportes de que **pgBackRest perdió a su único patrocinador en abril de 2026** y las fuentes difieren sobre si fue rescatado o archivado; si algún día lo necesitás, evaluá **WAL-G o Barman** y verificá el estado vigente.

#### Capa B — Exportación lógica por tenant (lo que pediste)

Es lo que usa el panel: un **archivo autocontenido por tenant**, restaurable, portable y cifrado. Sirve para: respaldo individual, **baja de un tenant** (backup final), **entrega de datos al cliente** (portabilidad), migración a otra base y soporte.

| Aspecto | Decisión |
|---|---|
| Formato | `.zip` con `manifest.json` (versión de formato, revisión de Alembic, conteos y SHA-256), `data/*.ndjson` (una línea por fila) y `files/…` |
| Consistencia | Lectura de la DB dentro de una transacción `REPEATABLE READ READ ONLY` (instantánea coherente) |
| Aislamiento | Se ejecuta **con el contexto RLS del tenant** (garantía por construcción) |
| Memoria | *Streaming* con cursores del lado del servidor: nunca se carga todo en RAM |
| Verificación | Al terminar, se **reabre** el zip y se verifican los hashes; si falla, el job queda en error |
| Cifrado | **`age`** con clave pública: el servidor sólo guarda la pública, **no puede descifrar** sus propios backups |
| Qué incluye | Datos del tenant + archivos + hashes de contraseña de sus usuarios (necesarios para restaurar) |
| Qué excluye | Tokens temporales, tablas de superadmin, datos de otros tenants |
| Ejecución | Cola en la propia base (`SKIP LOCKED`) y un proceso `worker` aparte; sin Redis |
| "Masivo" | `POST /backups` con una lista de tenants o `"todos"`: encola N trabajos, procesados con concurrencia 1–2 |
| Retención | Diario ×7, semanal ×4, mensual ×6; el backup previo a un borrado se conserva 90 días |
| Restauración | **Siempre a un tenant nuevo** (con *remapeo* de IDs) o, sobre uno existente, sólo suspendido y con backup previo |

⚠️ **Un backup que nunca se restauró no es un backup.** El plan incluye un test automático de ida y vuelta (exportar → restaurar → comparar) y un simulacro mensual.

**Cifrado: `age` vs clave simétrica**

| | **`age`** (clave pública) | Clave simétrica (Fernet/AES) |
|---|---|---|
| ¿El servidor puede descifrar? | **No** | Sí |
| Si roban el servidor | Los backups siguen cifrados | La clave está en el mismo lugar |
| Complejidad | Hay que custodiar la clave privada **fuera** del servidor | Más simple |

Recomiendo `age` y custodiar la clave privada en un gestor de contraseñas **más una copia offline**. ⚠️ Perder esa clave = perder los backups: documentarlo en el *runbook*.

#### Dónde guardar los backups externos 📚

| Proveedor | Almacenamiento | Egress (descarga) | Notas |
|---|---|---|---|
| **Backblaze B2** | ~US$6,95/TB/mes | Gratis hasta 3× lo almacenado | **Más barato**; ideal para backups que casi no se leen |
| **Cloudflare R2** | US$0,015/GB/mes (~US$15/TB) | **Siempre gratis** | Mejor si descargás seguido |
| Wasabi | ~US$7,99/TB/mes | Gratis hasta el volumen almacenado | Mínimo 1 TB y 90 días de retención por objeto |
| Hetzner Object Storage | ~€6,49/mes con 1 TB + 1 TB de egress | Incluido | Buena opción europea |

Con decenas de GB, el costo mensual es de **centavos a unos pocos dólares** en cualquiera. Recomiendo **B2** (o R2 si ya usás Cloudflare para DNS). Siguiendo la regla **3-2-1**: la copia viva, una copia local en un volumen aparte y una copia externa.

---

### D7 · Ciclo de vida del tenant

📚 Los paneles de mercado coinciden en las acciones: **crear, suspender, reactivar, borrar (irreversible, sólo rol máximo), exportar datos, transferir**, además de planes, límites y trials.

```
                 ┌──────────── reactivar ────────────┐
                 ▼                                   │
  provisionando ──► ACTIVO ──── suspender ────► SUSPENDIDO
                      │                              │
                      └───────── programar borrado ──┤
                                        ▼
                              PENDIENTE_BORRADO  (30 días de gracia)
                                │            │
                       restaurar│            │ purgar (cron o manual)
                                ▼            ▼
                             ACTIVO       ELIMINADO (backup final 90 días)
```

| Acción | Reglas |
|---|---|
| **Crear** | Valida el subdominio (formato + reservados + único). **Una sola transacción:** tenant, sucursal inicial, precios, contador, admin del comercio y enlace de activación de un solo uso. Genera la carpeta de archivos |
| **Modificar** | Nombre, color, plan, límites, notas internas. **Renombrar subdominio** es una acción aparte: rompe QR impresos, así que exige *step-up*, mantiene el nombre anterior como redirección ~90 días y lo reserva |
| **Suspender** | El tenant responde "servicio suspendido" (HTTP 503/403), los tokens de sus usuarios dejan de servir; **no se borra nada** |
| **Borrar** | Paso 1 "programar": exige escribir el subdominio, *step-up* TOTP y **un backup previo verificado**; el tenant queda inaccesible. Paso 2 "purgar": luego de la gracia, borra en orden de dependencias y elimina su carpeta. El subdominio queda reservado ~90 días para que nadie lo tome |
| **Restaurar un borrado** | Dentro de la gracia, con un clic |

**Orden de borrado por claves foráneas** (de hoja a raíz): `archivos → pedidos → sesiones_verificacion → suscripciones → precios_config → tenant_contadores → sucursales → usuarios → tenants`.

**Límites por plan** (ya pensados para el multi-archivo): máximo de archivos por pedido, MB por archivo y por pedido, cantidad de sucursales y operadores, y cuota de almacenamiento. ⚠️ Propongo planes definidos **en código** y **sobrescrituras por tenant** en columnas anulables; una tabla `planes` es excesiva por ahora.

---

### D8 · Qué funciones incluye el panel (según el mercado)

📚 Funciones que repiten los paneles de plataformas multitenant, con mi recomendación de cuándo:

| Función | Mercado | Recomendación para Printly |
|---|:---:|---|
| Listar/buscar/filtrar tenants con métricas (pedidos, almacenamiento, último acceso) | ✅ | **v1** |
| Crear, editar, suspender, reactivar, borrar | ✅ | **v1** |
| MFA obligatorio para el superadmin | ✅ | **v1** |
| Registro de auditoría de cada acción | ✅ | **v1** |
| Exportar datos de un tenant | ✅ | **v1** (es el backup) |
| Backup masivo y programado, con retención | — | **v1** |
| Planes y límites por tenant | ✅ | **v1** (mínimo) |
| Generar enlace de reseteo de contraseña para el admin de un comercio | ✅ | **v1** |
| Pruebas gratuitas (*trial*) con vencimiento | ✅ | v1.1 |
| Suspensión automática por falta de pago | ✅ | v1.1 (requiere facturación) |
| Dominios propios por tenant | — | v1.1 |
| **Impersonación** ("ver como" un usuario, con auditoría) | ✅ | **v2** (⚠️ riesgo alto: si se implementa, sólo lectura y siempre auditada) |
| Facturación (Mercado Pago / suscripciones) | ✅ | v2; el modelo `Suscripcion` ya existe como base |
| Feature flags por tenant | ✅ | v2 |
| Passkeys | ✅ | **v1.1** |

---

## 4. Arquitectura objetivo

```
                              Internet
                                 │
                    ┌────────────┴─────────────┐
                    │ Cloudflare (DNS, WAF)    │   ← capa 0 opcional: Access/VPN para admin.
                    └────────────┬─────────────┘
                                 │  *.printly.ar  /  admin.printly.ar
                    ┌────────────▼─────────────┐
                    │  Caddy (TLS wildcard)    │   Host original intacto
                    │  - borra X-Tenant-*      │   - sirve el front estático (build)
                    │  - límites de tamaño     │   - proxy /api → backend (red interna)
                    └───┬──────────────────┬───┘
         <tenant>.printly.ar         admin.printly.ar
                    │                      │
        ┌───────────▼──────────┐ ┌─────────▼──────────────┐
        │  SPA de clientes     │ │  SPA /superadmin       │  (chunk separado)
        └───────────┬──────────┘ └─────────┬──────────────┘
                    └───────────┬──────────┘
                      ┌─────────▼──────────┐
                      │  Backend FastAPI   │
                      │  /api/*            │  tenant = f(Host)  → contexto RLS
                      │  /api/superadmin/* │  sólo si Host == admin.…  → is_superadmin
                      └───┬───────────┬────┘
                          │           │
              ┌───────────▼──┐   ┌────▼───────────────┐
              │ PostgreSQL   │   │ storage/t_<id>/…   │  (volumen)
              │ RLS + FORCE  │   └────────────────────┘
              │ roles:       │
              │  owner / app │        ┌──────────────────────────┐
              └───────▲──────┘        │ worker (misma imagen)    │
                      │               │ - cola backup_jobs       │
                      └───────────────┤ - backup nocturno        │
                                      │ - limpieza de archivos   │
                                      │ - purga de tenants       │
                                      └───────────┬──────────────┘
                                                  │ cifra con age (clave pública)
                                       ┌──────────▼───────────┐
                                       │ /backups (volumen)   │──► B2 / R2 (copia externa)
                                       └──────────────────────┘
```

---

## 5. Decisiones que necesito de vos

| # | Pregunta | Mi sugerencia por defecto |
|---|---|---|
| 1 | ¿Cuál es el **dominio base** y dónde está su DNS? | `printly.ar` con DNS en Cloudflare |
| 2 | ¿Cómo querés llamar al host del panel? | `admin.printly.ar` |
| 3 | ¿Cuántos superadmins habrá? | 2 (vos + uno de respaldo), cada uno con su TOTP |
| 4 | ¿Destino de los backups externos? | Backblaze B2 (o R2 si usás Cloudflare) |
| 5 | ¿Período de gracia para borrar un tenant? | 30 días |
| 6 | ¿Se permite renombrar el subdominio de un tenant? | Sí, con *step-up* y redirección de 90 días |
| 7 | ¿Qué planes y límites iniciales? | `inicial` (1 sucursal, 10 archivos), `pro` (varias sucursales), valores a definir |
| 8 | ¿Cómo se envían las invitaciones a los comercios? | Enlace de un solo uso que copiás y mandás por WhatsApp (sin depender de un proveedor de email); email transaccional en v1.1 |
| 9 | ¿PostgreSQL corre en el mismo VPS o administrado? | Mismo VPS por ahora; condiciona los roles de RLS y los backups |
| 10 | ¿Querés passkeys desde el inicio o en una segunda etapa? | Segunda etapa (v1.1) |

---

## 6. Qué NO hacer ahora

- **No** migrar a base o esquema por tenant: no hay un cliente que lo justifique y sumaría un bucle de migraciones.
- **No** agregar Redis, Celery ni Kubernetes: una cola en PostgreSQL y un `worker` alcanzan.
- **No** implementar impersonación en la primera versión.
- **No** exponer un panel de administración auto-generado sobre las tablas.
- **No** permitir un borrado definitivo inmediato: siempre por etapas y con backup previo.
- **No** poner el panel en el mismo host que los comercios.

---

## 7. Fuentes consultadas (12-nov-2026)

**Modelos de aislamiento:** idealogic.io (*Multi-Tenant SaaS Architecture: Models, RLS & Isolation*); back4app.com (*Multi-tenant database architecture*); draxlr.com (*Row-Level vs Schema vs Database Multi-Tenant Isolation*); xgenious.com (*Multi-Tenant SaaS Architecture: 3 Proven Patterns*); ebnsina.vercel.app (*Multi-tenancy*, incluye granularidad de backup y borrado); kanerika.com; educative.io.

**RLS con PostgreSQL / FastAPI / SQLAlchemy:** pypi.org/project/fastapi-rls y flask-rls (`FORCE`, `set_config(…, true)`, falla cerrado); dev.to (*Postgres RLS multi-tenancy: two traps*; *Building Multi-Tenant SaaS with SQLAlchemy RLS*); irbr.ru (*PostgreSQL RLS: defence-in-depth*, patrón de `SET ROLE` y *admin-bypass* sin `BYPASSRLS`); clickhouse.com (*How to architect multi-tenant SaaS on Postgres*: contexto con *poolers*, jobs entre tenants, exportación y restauración por tenant).

**Backups por tenant y herramientas:** folio-org.atlassian.net (backup/restore de esquemas por tenant); simplebackups.com y netdata.cloud (límites de `pg_dump`, sin PITR); kunalganglani.com, wikidocs.net y dev.to (estado 2026 de pgBackRest, WAL-G y Barman).

**Autenticación de administradores:** datazone.de (*MFA: TOTP, FIDO2, Push*); mojoauth.com (*WebAuthn vs OTP*); dev.to/johalputt (TOTP + backup codes + límite de intentos); ecommus-docs.pages.dev (consola superadmin: 2FA, sin recuperación por email, auditoría).

**Funciones de paneles superadmin:** olympuscloud-docs-dev.pages.dev; docs.tadabase.io; penguinmails.github.io; github.com/Innovgeist/digidukan.

**Opciones de UI de administración:** jetadmin.io (plantillas vs frameworks vs plataformas); pypi.org/project/veloiq-framework; dev.to (comparativa de paneles para FastAPI).

**Subdominios y TLS:** pandastack.io (*Wildcard Subdomains for Multi-Tenant Apps*, subdominios reservados); caddy.community (*on-demand TLS*); blog.cloudflare.com (*Cloudflare for SaaS*: 100 hostnames gratis); blazingcdn.com (Universal SSL).

**Almacenamiento de backups (precios):** hackceleration.com, freetier.co, mecanik.dev, activepieces.com, sliplane.io (julio de 2026).

> **Nota de rigor:** los precios y el estado de herramientas cambian rápido; las cifras de proveedores provienen de comparativas de terceros fechadas en 2026 y conviene **confirmarlas en la página oficial** antes de contratar. Las afirmaciones sobre el estado actual de pgBackRest tienen fuentes contradictorias, por eso se señalan como tales.
