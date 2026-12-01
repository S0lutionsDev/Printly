# Printly — Catálogo de Bugs y Errores

**Fecha:** 9-nov-2026 · **28 hallazgos** · Los problemas de seguridad están en `03-SEGURIDAD.md`; acá van los de **corrección funcional, consistencia de datos, rendimiento y calidad**.

**Severidad:** 🔴 crítica · 🟠 alta · 🟡 media · 🔵 baja
**Evidencia:** ✅ verificado con PoC/medición · 🔎 análisis estático (lógica clara, no ejecutado) · ⚠️ depende del entorno

> Las rutas son relativas a `Proyecto/`. Los números de línea corresponden al snapshot del 3-nov-2026.

## Índice

| ID | Título | Sev. | Evid. |
|---|---|:---:|:---:|
| [BUG-01](#bug-01) | Pedido y archivo en commits separados → pedidos huérfanos | 🟠 | ✅ |
| [BUG-02](#bug-02) | Lock del contador retenido durante la subida del archivo | 🟠 | 🔎⚠️ |
| [BUG-03](#bug-03) | Verificación de email rota fuera de `localhost` | 🟠 | 🔎 |
| [BUG-04](#bug-04) | Estadísticas "Hoy/Semana/Mes" calculadas en UTC | 🟠 | ✅ |
| [BUG-05](#bug-05) | Precio del front ≠ precio del backend | 🟠 | ✅ |
| [BUG-06](#bug-06) | Sin validación de rangos numéricos ni de campos de texto | 🟠 | ✅ |
| [BUG-07](#bug-07) | Estados sin validar ni máquina de transiciones | 🟡 | ✅ |
| [BUG-08](#bug-08) | El contacto del invitado se guarda pero nunca se usa | 🟠 | ✅ |
| [BUG-09](#bug-09) | Los archivos nunca expiran; el monitor de disco no avisa | 🟠 | 🔎 |
| [BUG-10](#bug-10) | N+1, sin paginación ni índices; stats en memoria | 🟠 | ✅ |
| [BUG-11](#bug-11) | Cualquier error de red cierra la sesión | 🟡 | 🔎 |
| [BUG-12](#bug-12) | Botón "Atrás" no restaura la vista | 🟡 | 🔎 |
| [BUG-13](#bug-13) | Cambio de estado optimista sin rollback | 🟡 | 🔎 |
| [BUG-14](#bug-14) | Campos numéricos no se pueden borrar (`parseInt \|\| 1`) | 🟡 | 🔎 |
| [BUG-15](#bug-15) | DOCX aceptado pero no previsualizable ni imprimible | 🟡 | 🔎 |
| [BUG-16](#bug-16) | Ticket sin archivo genera `/api/archivos/null` | 🟡 | 🔎 |
| [BUG-17](#bug-17) | Métricas: "Archivos impresos" cuenta pedidos | 🔵 | 🔎 |
| [BUG-18](#bug-18) | Las opciones A3/Oficio desaparecen si el recargo es ≤ 1 | 🟡 | 🔎 |
| [BUG-19](#bug-19) | Fechas naive/aware mezcladas y `utcnow()` obsoleto | 🔵 | ✅ |
| [BUG-20](#bug-20) | "Repetir pedido" informa éxito si el archivo ya no existe | 🟡 | 🔎 |
| [BUG-21](#bug-21) | `PreciosConfig.first()` no determinista | 🔵 | 🔎 |
| [BUG-22](#bug-22) | `lang="en"`, `<title>frontend`, fuente sin cargar, labels sin asociar | 🔵 | ✅ |
| [BUG-23](#bug-23) | Higiene del proyecto (zip, tests, dependencias muertas) | 🔵 | ✅ |
| [BUG-24](#bug-24) | Registro acepta nombre vacío y contraseñas triviales | 🟡 | ✅ |
| [BUG-25](#bug-25) | Login: códigos HTTP y mensajes de error del front | 🔵 | 🔎 |
| [BUG-26](#bug-26) | `alert()` y error genérico oculta el motivo real | 🔵 | 🔎 |
| [BUG-27](#bug-27) | Emails de estado enviados de forma síncrona | 🟡 | 🔎 |
| [BUG-28](#bug-28) | Seguimiento: polling sin pausa y audio bloqueado por el navegador | 🔵 | 🔎 |

---

## 🟠 Severidad alta

<a id="bug-01"></a>
### BUG-01 · Pedido y archivo en commits separados → pedidos huérfanos
**Dónde:** `backend/app/api/pedidos.py` líneas 115 y 124 (`/invitado`); 183 y 192 (`/registrado`); 251 y 270 (`/repetir`). · ✅ Verificado

El pedido se confirma (`db.commit()`) y **recién después** se inserta el `Archivo` en un segundo commit. Si ese segundo paso falla (error de DB, proceso reiniciado, `OOM`), queda un pedido válido **sin archivo**.

**PoC:** simulé un fallo al crear `Archivo`. Resultado: el cliente recibe `500`, pero el pedido ya está commiteado, consumió un código `PL-xxxx` y tiene **0 archivos asociados**.

**Consecuencias:** el operador ve "Sin archivo" en la cola (`fileId: null`, ver BUG-16); el cliente cree que falló y reintenta, duplicando; la secuencia de códigos queda con huecos que el local no entiende.

**Corrección:** una sola transacción.
```python
nuevo_pedido = Pedido(...)
db.add(nuevo_pedido)
db.flush()                       # obtiene el id sin commitear
db.add(Archivo(pedido_id=nuevo_pedido.id, ...))
db.commit()                      # un único commit atómico
```
Y si el commit falla, borrar el archivo físico recién escrito (`try/except` con `os.remove`) para no dejar basura.

---

<a id="bug-02"></a>
### BUG-02 · Lock del contador retenido durante la subida del archivo
**Dónde:** `backend/app/api/pedidos.py:93` → `:96` y `backend/app/services/counter.py`. · 🔎 Análisis estático · ⚠️ Requiere PostgreSQL

`generar_codigo_pedido` hace `SELECT … FOR UPDATE` sobre la fila del contador del tenant (en PostgreSQL). Ese lock **se mantiene hasta el commit** (línea 115). Entre medio, el handler ejecuta `await procesar_archivo_upload(...)`: leer el archivo completo y escribirlo a disco.

**Efecto:** una subida lenta (celular con mala señal, archivo grande) **bloquea a todos los demás pedidos del mismo comercio**, que quedan esperando el lock. Además retiene una conexión del pool durante todo el I/O. En un local con varios clientes subiendo a la vez, la cola de pedidos se serializa por la velocidad del cliente más lento.

> No pude ejecutarlo contra PostgreSQL en el entorno de análisis. En SQLite el código omite `FOR UPDATE`, por eso los tests no lo detectan.

**Corrección:** invertir el orden.
```python
# 1. Guardar el archivo (streaming a disco, con tope de tamaño) — sin tocar la DB
file_path, original_name, size = await procesar_archivo_upload(archivo)
# 2. Transacción corta: código + pedido + archivo + commit
codigo = generar_codigo_pedido(db, tenant.id)
...
db.commit()
```

---

<a id="bug-03"></a>
### BUG-03 · Verificación de email rota fuera de `localhost`
**Dónde:** `backend/app/core/email.py:20` y `frontend/src/components/auth/VerificarEmail.jsx:11`. · 🔎 Análisis estático

Dos defectos que se suman:

1. El link del mail es `http://localhost:5173/verificar/{token}`: puerto **5173**, pero el frontend de la compose escucha en **4050** (`docker-compose.yml:44`), y en producción el host no es `localhost`.
2. `VerificarEmail.jsx` llama a `http://localhost:8000/api/auth/verificar/${token}` **hardcodeado**, ignorando `VITE_API_URL` y la función `getApiUrl()` que usan todos los demás componentes. (Es el resto del ítem #16 de la auditoría anterior.)

**Consecuencia:** ningún usuario puede verificar su cuenta fuera de la máquina del desarrollador. Como el login exige email verificado, **todo el flujo de "usuario registrado" (panel, historial, repetir pedido, emails) es inaccesible en cualquier despliegue real**.

**Corrección:**
```python
# config.py
PUBLIC_BASE_URL_TEMPLATE: str = "https://{subdominio}.printly.ar"   # o http://localhost:4050 en dev
# email.py
link = f"{settings.PUBLIC_BASE_URL_TEMPLATE.format(subdominio=subdominio)}/verificar/{token}"
```
```jsx
// VerificarEmail.jsx
const res = await apiFetch(`/api/auth/verificar/${token}`);
```

---

<a id="bug-04"></a>
### BUG-04 · Estadísticas "Hoy/Semana/Mes" calculadas en UTC
**Dónde:** `backend/app/api/stats.py:27`. · ✅ Verificado (simulación)

`now = datetime.utcnow()` define el inicio de "hoy" a las 00:00 **UTC**. Argentina es UTC−3, así que a las 21:00 locales ya es "mañana" en UTC.

**Simulación:** a las 21:30 ART del 9/11 (= 00:30 UTC del 10/11) el inicio de "hoy" calculado es el 10/11 00:00 UTC; un pedido de las **20:45 ART** queda **fuera** de "Hoy". Resultado: **de 21:00 a 24:00 el dashboard muestra el día vacío**, y lo mismo ocurre con "Esta semana" los domingos y "Este mes" el último día. Para un local que cierra a las 20:00–21:00 puede pasar desapercibido; para uno que cierra más tarde, el KPI diario es incorrecto justo cuando el dueño hace el cierre de caja.

**Corrección:**
```python
from zoneinfo import ZoneInfo
TZ = ZoneInfo("America/Argentina/Buenos_Aires")     # idealmente configurable por tenant
now = datetime.now(TZ)
start_date = now.replace(hour=0, minute=0, second=0, microsecond=0)
```
Y comparar contra columnas `timezone=True` (que ya lo son en el modelo).

---

<a id="bug-05"></a>
### BUG-05 · Precio del frontend ≠ precio del backend
**Dónde:** `frontend/src/components/ClienteForm.jsx:42-47` vs `backend/app/services/pricing.py`. · ✅ Verificado (cálculo replicado)

El cliente ve un precio y el backend guarda **otro**. Dos causas:

**(a) El front ignora doble faz.** `calcPrecio()` no usa `dobleFaz` ni `descuento_doble_faz`. El backend sí (multiplica por ese factor).

**(b) Redondeo distinto.** El front usa `Math.round` a entero; el backend usa `Decimal` con 2 decimales.

| Caso | Front muestra | Backend cobra |
|---|---:|---:|
| Oficio, 3 págs, 1 copia (25 × 1,15 × 3) | **$86** | **$86,25** |
| A4 B/N, 10 págs, doble faz con descuento 0,80 | **$250** | **$200,00** |

**Consecuencia:** la pantalla de seguimiento y el ticket muestran un total distinto del que vio el cliente al confirmar. Es una fuente directa de discusiones en el mostrador. Además, `pricing.py` ya tiene tests: el front reimplementa la lógica sin ninguno.

**Corrección (recomendada):** una **única fuente de verdad**. Exponer `POST /api/pedidos/cotizar` que reciba `{color, tamano, paginas, copias, doble_faz}` y devuelva el precio calculado por `calcular_precio_con_config`. El front lo llama (con *debounce* de ~300 ms) y solo muestra el resultado. Se elimina la duplicación y el desfase para siempre. Alternativa mínima: exponer en `/tenant/info` el esquema y replicar la fórmula completa con `toFixed(2)`.

---

<a id="bug-06"></a>
### BUG-06 · Sin validación de rangos numéricos ni de campos de texto
**Dónde:** `backend/app/api/pedidos.py:66-70, 136-140` (`Form(...)` sin restricciones). · ✅ Verificado

Las rutas `/invitado` y `/registrado` aceptan lo que llegue. PoC (todas respondieron `200`):

| Entrada | Resultado guardado |
|---|---|
| `copias=0` | Pedido con precio `$0,00` |
| `copias=-5, paginas=-2` | Pedido con copias **negativas** y precio `$0,00` |
| `copias=10¹⁵, paginas=10⁶` | Precio `24.999.999.999.999.997.902.848,00` en SQLite |
| `tamano="ZZZ<b>"` | Guardado tal cual y cobrado como A4 |
| `desc` de 200.000 caracteres | Aceptado |

**Consecuencias:** las páginas negativas **restan** de las métricas (`stats.py`); un tamaño inventado se factura como A4; en **PostgreSQL** el valor gigante excede `Numeric(10,2)` y debería producir un error de base de datos sin manejar → `500` (🔎 no verificado contra Postgres real); un campo de 200 KB infla la base y la UI.

**Corrección:**
```python
from typing import Literal
from pydantic import Field
copias: int = Form(1, ge=1, le=1000)
paginas: int = Form(1, ge=1, le=5000)
tamano: Literal["A4", "A3", "Oficio"] = Form("A4")
desc: str = Form("", max_length=500)
nombre: str = Form(..., min_length=1, max_length=80)
contacto: str = Form("", max_length=120)
```
Mejor aún (con F-06 del benchmark): **ignorar `paginas` del cliente** y detectar el valor real del PDF en el servidor.

---

<a id="bug-08"></a>
### BUG-08 · El contacto del invitado se guarda pero nunca se usa
**Dónde:** `backend/app/api/pedidos.py:103` (se guarda) · `listar_pedidos` (no lo devuelve) · `Ticket.jsx` (no lo muestra). · ✅ Verificado

El formulario pide "Mail o teléfono" y el backend lo almacena en `contacto_invitado_mail_o_tel`, pero **ninguna línea del proyecto lo lee**. PoC: los campos que ve el operador son `codigo, color, copias, creado, desc, dobleFaz, estado, fileId, fileName, id, nombre, paginas, precio, sucursal_id, sucursal_nombre, tamano, tipo, token`: **ni rastro del contacto**.

**Consecuencia:** el local no puede avisarle a un invitado que su pedido está listo. Y como el aviso sonoro de `SeguimientoPedido.jsx` solo funciona con la pestaña abierta (BUG-28) y no existe el `wa.me` que el plan marca como MVP, **el invitado —el flujo principal del producto— no recibe ningún aviso proactivo**. Se pide un dato personal y no se aprovecha (además de ser un tema de minimización de datos).

**Corrección:** devolver el campo en `listar_pedidos`, mostrarlo en el `Ticket` y, si parece un teléfono, ofrecer un botón `wa.me/<número>?text=…`. Ver F-01 y F-02 en `01-BENCHMARK-Y-MEJORAS.md`.

---

<a id="bug-09"></a>
### BUG-09 · Los archivos nunca expiran; el monitor de disco no avisa
**Dónde:** `backend/app/models/pedido.py` (`expira_en`), `backend/scripts/monitor_disco.py`. · 🔎 Análisis estático

- La columna `expira_en` existe pero **nunca se asigna ni se lee** (en todo `app/`, `expira_en` solo aparece en `auth.py` para tokens de verificación).
- No hay cron, tarea ni endpoint que borre archivos ni que mueva pedidos a `expirado`.
- `monitor_disco.py` **no envía mails**: escribe en `storage/emails_mock.log`. Además mide `/` (el disco del sistema), no el volumen de `storage/`.

**Consecuencia:** el plan (§3) promete borrado a 24–48 h; en la práctica los documentos de los clientes se acumulan **para siempre** y el disco se llena sin aviso. También es un problema de privacidad (ver SEC-13).

**Corrección:** job diario (cron o `APScheduler`) que: (1) borra archivos de pedidos `entregado`/`expirado`, (2) borra todo lo de más de 7 días, (3) marca `expirado` y setea `borrado_en`, (4) loguea cuánto liberó. Reemplazar el mock del monitor por un envío real o por una alerta de infraestructura.

---

<a id="bug-10"></a>
### BUG-10 · N+1, sin paginación ni índices; estadísticas en memoria
**Dónde:** `pedidos.py:350-372` (`listar_pedidos`), `stats.py:41, 96`, migración inicial. · ✅ Verificado

**N+1 medido:** `GET /api/pedidos/` con **60 pedidos ejecutó 123 sentencias SQL** (2 consultas por pedido: archivo y sucursal, más las fijas). El panel lo pide **cada 5 segundos** (`NegocioPanel.jsx:86`) y por cada pestaña abierta.

**Proyección:** con 2.000 pedidos históricos, cada refresco son ~4.000 queries; con 3 pestañas, ~2.400 queries/minuto solo del polling.

**Otros puntos:**
- Sin paginación ni límite: devuelve **todos** los pedidos históricos del tenant.
- **Faltan índices** en `pedidos.tenant_id`, `pedidos.creado_en`, `pedidos.usuario_id` y `archivos.pedido_id` (la migración solo indexa `id`, `codigo`, `token_seguimiento`). Cada filtro por tenant es un *seq scan*.
- `stats.py:41` hace `query.all()` y procesa todo en Python; `:96` busca la sucursal con `next(... for s in sucursales ...)` (O(n·m)).

**Corrección:**
```python
# listar_pedidos: un solo query con joins + límite
q = (db.query(Pedido, Archivo, Sucursal)
       .outerjoin(Archivo, Archivo.pedido_id == Pedido.id)
       .join(Sucursal, Sucursal.id == Pedido.sucursal_id)
       .filter(Pedido.tenant_id == tenant.id)
       .order_by(desc(Pedido.creado_en)).limit(200))
```
Agregar índice compuesto `(tenant_id, creado_en DESC)` y `(tenant_id, estado)`; por defecto mostrar solo pedidos activos; calcular stats con `GROUP BY` en SQL. Para el panel, usar `ETag`/`If-None-Match` o `Server-Sent Events` en lugar de polling ciego.

---

## 🟡 Severidad media

<a id="bug-07"></a>
### BUG-07 · Estados sin validar ni máquina de transiciones
**Dónde:** `backend/app/api/pedidos.py:375-391`; `frontend/.../Ticket.jsx:71`; `NegocioPanel.jsx` (lista de filtros). · ✅ Verificado

`EstadoUpdate.estado` es un `str` libre. PoC: `PATCH /pedidos/1/estado` con `"<img src=x onerror=alert(1)>"` → `200 OK` y queda guardado.

**Efectos:**
- No hay validación contra el catálogo (`recibido … cancelado`) ni transiciones permitidas: se puede pasar de `entregado` a `recibido`.
- El front muestra `ESTADO_LABEL[pedido.estado]`, que es `undefined` para `cancelado`/`expirado`/cualquier valor extra → **badge vacío**.
- Los filtros del panel (`todos, recibido, en_cola, imprimiendo, listo, entregado`) **omiten** `cancelado` y `expirado`: esos pedidos solo aparecen en "Todos" y no hay botón para gestionarlos.
- Cada vez que se alterna `listo ↔ imprimiendo` se vuelve a mandar un email al cliente registrado (spam).

**Corrección:** `Enum`/`Literal` en el schema + tabla de transiciones válidas en el backend; en el front, label con fallback (`ESTADO_LABEL[e] ?? e`) y agregar los estados faltantes; enviar mail solo en el **primer** paso a `listo`.

---

<a id="bug-11"></a>
### BUG-11 · Cualquier error de red cierra la sesión
**Dónde:** `frontend/src/context/AuthContext.jsx:24`. · 🔎

```js
.catch(() => { logout(); })
```
El `catch` atrapa **todo**: backend reiniciándose, corte de red, un `500` o un timeout. En todos esos casos se ejecuta `logout()` y se **borra el token de `localStorage`**. Un operador que pierde el wifi 2 segundos durante un refresco termina deslogueado y debe volver a ingresar.

**Corrección:** distinguir. Solo cerrar sesión ante `401`; ante errores de red o `5xx`, conservar el token y mostrar un aviso de reconexión.

---

<a id="bug-12"></a>
### BUG-12 · Botón "Atrás" no restaura la vista
**Dónde:** `frontend/src/App.jsx:22-35`. · 🔎

El listener de `popstate` solo contempla `/verificar/` y `/seguimiento/`. Al volver a `/` (por ejemplo, desde el seguimiento) **no cambia `view`**: la pantalla se queda en "Seguimiento" aunque la URL diga `/`. Además no hay router: los deep links requieren que el servidor devuelva `index.html` para cualquier ruta (en producción, con Nginx/Caddy hay que configurar `try_files`), y `PanelCliente.jsx` usa `window.location.href` (recarga completa).

**Corrección:** adoptar `react-router` (o una función `routeFromPath()` completa que cubra `/`) y documentar el *fallback* SPA del servidor.

---

<a id="bug-13"></a>
### BUG-13 · Cambio de estado optimista sin rollback
**Dónde:** `frontend/src/components/NegocioPanel.jsx:91-103`. · 🔎

`updateEstado` actualiza la UI **antes** de confirmar y solo revierte si `fetch` **lanza**. Pero `fetch` no lanza en respuestas `4xx/5xx`: si el backend rechaza (`403`, `404`, `500`) la tarjeta queda en el estado nuevo hasta el siguiente polling (hasta 5 s). Además:
- Usa `pedidos` del cierre de la función (valor viejo) → puede pisar actualizaciones que llegaron del polling entre medio.
- Un `401` (token vencido a los 7 días) solo muestra "No autorizado", no cierra la sesión ni redirige al login.

**Corrección:** `if (!res.ok) { rollback + toast }`, `setPedidos(prev => …)` con función updater, y tratar `401` como cierre de sesión.

---

<a id="bug-14"></a>
### BUG-14 · Campos numéricos no se pueden borrar
**Dónde:** `frontend/src/components/ClienteForm.jsx:145, 149`. · 🔎

`onChange={e => setCopias(parseInt(e.target.value) || 1)}`. Al borrar el contenido, `parseInt("")` es `NaN`, que se transforma en `1`; el campo vuelve a mostrar "1". Si el usuario quiere escribir "5", ve `15`. Es un bug clásico que genera frustración en la pantalla más importante del producto.

**Corrección:** guardar el valor como **string** en el estado, validar al enviar y normalizar en `onBlur`.

---

<a id="bug-15"></a>
### BUG-15 · DOCX aceptado pero no previsualizable ni imprimible
**Dónde:** `ClienteForm.jsx` (`accept=".pdf,.jpg,.jpeg,.png,.docx"`) y `Ticket.jsx:28-50`. · 🔎

El formulario anuncia que acepta Word, pero el backend no convierte nada y el operador abre/imprime el archivo crudo: el iframe de impresión recibe un `.docx` que el navegador no renderiza (descarga o pantalla en blanco). "Vista previa" abre una pestaña con el `docx` como descarga. Para el cliente el flujo parece funcionar; **el problema aparece recién en el mostrador**.

**Corrección corta:** quitar `.docx` del `accept` hasta tener conversión. **Corrección real:** F-07 (conversión a PDF con LibreOffice headless en un worker).

---

<a id="bug-16"></a>
### BUG-16 · Ticket sin archivo genera `/api/archivos/null`
**Dónde:** `frontend/src/components/Ticket.jsx:11`. · 🔎

Si un pedido no tiene archivo (consecuencia directa de BUG-01), `pedido.fileId` es `null` y la URL queda `…/api/archivos/null?token=…` → el backend responde `422`. El botón "Imprimir" falla en silencio (`console.error`) y **igual avanza el estado** a `en_cola`/`imprimiendo`, aunque no se imprimió nada.

**Corrección:** deshabilitar "Vista previa" e "Imprimir" cuando `fileId == null` y mostrar el motivo; no avanzar el estado si la obtención del archivo falló.

---

<a id="bug-18"></a>
### BUG-18 · Las opciones A3/Oficio desaparecen si el recargo es ≤ 1
**Dónde:** `frontend/src/components/ClienteForm.jsx:166-168`. · 🔎

```jsx
{precios?.recargo_a3 > 1 && <option value="A3">…}
{precios?.recargo_oficio > 1 && <option value="Oficio">…}
```
Se usa "recargo > 1" como proxy de "el local ofrece este tamaño". Un comercio que **no cobra recargo** por Oficio (valor `1.00`) —o que lo deja en `0`— **pierde la opción** sin entender por qué. Mezcla "disponibilidad" con "precio".

**Corrección:** campos explícitos `ofrece_a3`/`ofrece_oficio` (booleanos) en `precios_config` y su toggle en la pantalla de configuración (F-04).

---

<a id="bug-20"></a>
### BUG-20 · "Repetir pedido" informa éxito si el archivo ya no existe
**Dónde:** `backend/app/api/pedidos.py:254-262`. · 🔎

Si el archivo original ya no está en disco, el código hace `nuevo_path = orig_path` (apunta al **mismo path inexistente**) y responde `200` con un pedido nuevo. El operador recibirá un pedido sin archivo físico. Cuando exista el cron de borrado (BUG-09), esto será **el caso habitual**: un cliente repite un pedido de hace 3 días cuyo archivo ya se borró.

**Corrección:** responder `410 Gone` con un mensaje claro ("El archivo ya no está disponible, subilo de nuevo") y no crear el pedido.

---

<a id="bug-24"></a>
### BUG-24 · Registro acepta nombre vacío y contraseñas triviales
**Dónde:** `backend/app/api/auth.py:19-25, 47`. · ✅ Verificado

`RegistroSchema` no restringe nada. PoC: `password="a"` → `200 OK`. `nombre: str` admite `""`, y `telefono` se guarda sin validar. Un usuario con nombre vacío rompe el saludo "Hola {nombre}" del panel y el campo `contacto_invitado_nombre`.

**Corrección:** `Field(min_length=1, max_length=60)` para nombres; contraseña ≥ 8 caracteres (y bloqueo de las más comunes); teléfono con patrón. Ver también SEC-06.

---

<a id="bug-27"></a>
### BUG-27 · Emails de estado enviados de forma síncrona
**Dónde:** `backend/app/api/pedidos.py:396`. · 🔎

`send_status_update_email` se llama **dentro** de la request del operador, después del `commit`. Hoy escribe a un archivo (instantáneo), pero con un SMTP/API real: (a) bloquea la respuesta mientras el proveedor contesta; (b) si falla, el operador recibe un `500` **aunque el estado sí cambió**, y reintenta.

**Corrección:** `BackgroundTasks` de FastAPI o una cola (RQ/Celery/APScheduler), con reintentos y registro de fallos.

---

## 🔵 Severidad baja

<a id="bug-17"></a>
### BUG-17 · Métricas: "Archivos impresos" cuenta pedidos
**Dónde:** `backend/app/api/stats.py:54, 89-91, 117`. · 🔎
`total_archivos_impresos` suma `1` por **pedido** en `listo`/`entregado`, no por archivo ni por hoja. Con multi-archivo (F-05) divergirá. Además `rango_paginas` almacena en realidad "páginas a imprimir" y las métricas de páginas no consideran doble faz (¿hojas o carillas?). Definir y rotular la métrica ("Pedidos listos", "Carillas B/N", "Hojas").

<a id="bug-19"></a>
### BUG-19 · Fechas naive/aware mezcladas y `utcnow()` obsoleto
**Dónde:** `auth.py:62, 89`, `security.py:24-26`, `stats.py:27`. · ✅ pytest emite `DeprecationWarning` en esos tres archivos
`datetime.utcnow()` está deprecado y produce fechas *naive*, mientras las columnas son `DateTime(timezone=True)`. En `auth.py:89` se compensa con `.replace(tzinfo=None)`, un parche que funciona hoy y rompe si la columna llega con otro offset. Usar `datetime.now(timezone.utc)` en todo el backend.

<a id="bug-21"></a>
### BUG-21 · `PreciosConfig.first()` no determinista
**Dónde:** `backend/app/api/tenant.py:21, 61` y `pedidos.py` (varios). · 🔎
`PreciosConfig` tiene `sucursal_id` nullable (precios por sucursal) pero no hay `UniqueConstraint(tenant_id, sucursal_id)` ni `order_by`. Si por error existen dos filas, `.first()` devuelve una **arbitraria** y los precios mostrados y los cobrados pueden divergir. Agregar la restricción única y filtrar `sucursal_id IS NULL` para el precio general.

<a id="bug-22"></a>
### BUG-22 · `lang="en"`, `<title>frontend`, fuente sin cargar, labels sin asociar
**Dónde:** `frontend/index.html:2, 7`; `index.css`; todos los formularios. · ✅
Restos de la plantilla de Vite: `<html lang="en">` en un producto en español rioplatense (afecta lectores de pantalla y la traducción automática del navegador) y `<title>frontend</title>` en la pestaña. `Inter` se declara pero no se carga. Los `<label>` no están asociados a sus `<input>` (0 usos de `htmlFor`). Ver V-07 y V-13.

<a id="bug-23"></a>
### BUG-23 · Higiene del proyecto
· ✅ Verificado
- El zip incluye `__pycache__/`, `.pytest_cache/`, `frontend/dist/`, `storage/*.pdf` y `emails_mock.log` (con tokens de verificación). Aunque `.gitignore` los excluye de git, conviene empaquetar con `git archive`.
- `tests/conftest.py` escribe en el `storage/` real (no usa `tmp_path`): por eso hay 7 PDFs de prueba en el directorio de datos.
- `passlib[bcrypt]` está en `requirements.txt` pero **no se importa en ningún lado** (se usa `bcrypt` directo). Está además sin mantenimiento y es conocida por incompatibilidades con `bcrypt ≥ 4.1`.
- `psycopg2-binary` **y** `psycopg[binary]` (v3) a la vez; `DATABASE_URL` usa `postgresql://` (psycopg2).
- `pytest` y `pytest-asyncio` están en el `requirements.txt` de producción; todas las versiones con `>=` y sin lockfile (ver SEC-09).
- `@app.on_event("startup")` está deprecado (usar `lifespan`).
- Sin CI, sin linter Python (ruff), 0 tests de frontend ni E2E.

<a id="bug-25"></a>
### BUG-25 · Login: códigos HTTP y mensajes de error del front
**Dónde:** `auth.py:115, 121`; `Login.jsx:24`. · 🔎
Credenciales inválidas responden `400` (corresponde `401`). En el front, `new Error(data.detail)` con un error de validación `422` recibe `detail` como **array de objetos** → el usuario ve `[object Object]`.

<a id="bug-26"></a>
### BUG-26 · `alert()` y error genérico oculta el motivo real
**Dónde:** `ClienteForm.jsx:53-61, 93`. · 🔎
Los errores usan `alert()` (bloquea la UI, no accesible). Y ante cualquier `!res.ok` se muestra "Error al enviar el pedido", descartando el `detail` del backend ("Sucursal inválida", "Validación anti-bot fallida"…). El cliente no sabe qué corregir.

<a id="bug-28"></a>
### BUG-28 · Seguimiento: polling sin pausa y audio bloqueado por el navegador
**Dónde:** `frontend/src/components/SeguimientoPedido.jsx` (`setInterval(…, 8000)` y `playBellChime`). · 🔎
- Consulta cada 8 s **por cliente**, también con la pestaña oculta y sin *backoff*. Con 100 clientes mirando su pedido son ~750 requests/min al mismo endpoint.
- `playBellChime()` crea un `AudioContext` **nuevo en cada llamada** y nunca lo cierra. Los navegadores limitan los contextos y **bloquean el audio sin un gesto previo del usuario**: el primer "ding" automático probablemente no suene (por eso existe el botón de prueba, pero el texto promete "Te avisaremos con sonido").
- El aviso con la pestaña en segundo plano solo cambia el `title`.

**Corrección:** pausar el polling con `document.hidden`, reutilizar un único `AudioContext`, y complementar con `wa.me` (F-01) y Web Push (F-13).

---

## Apéndice: reproducción de los PoC

Los PoC están escritos como tests de `pytest` sobre los *fixtures* existentes (`client`, `db_session`, `operator_token`…). Para reproducirlos, crear `backend/tests/test_poc_audit.py` y correr:

```bash
cd Proyecto/backend
ENVIRONMENT=testing pytest tests/test_poc_audit.py -q -s -p no:warnings
```

Resultados clave obtenidos: `[04]` validación numérica, `[08]` 123 sentencias SQL para 60 pedidos, `[10]` campos visibles al operador sin contacto, `[11]` pedido huérfano tras fallo simulado. El código de los PoC de seguridad está en el Apéndice de `03-SEGURIDAD.md`.
