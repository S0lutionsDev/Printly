# Printly — Benchmark Competitivo y Plan de Mejoras

**Fecha:** 9-nov-2026 · Complementa la sección 1 de `PRINTLY-V2-prompts-claude-code.md` (que ya cubría Staples AR, Kodak Moments y Click n' Print) con competidores nuevos y, sobre todo, con **lo que Printly realmente tiene hoy en el código**, no lo que el plan dice que tendrá.

> **Nota sobre las fuentes.** El benchmark se basa en páginas públicas de cada producto (listadas al final). Cuando algo no figura en la fuente, está marcado **n/d**, no asumido. La nota de lanzamiento de Staples Argentina es antigua y no verifiqué si el servicio sigue igual.

---

## 1. El mapa competitivo: contra quién se compara Printly

Printly no compite en un solo segmento. Hay tres familias, y conviene saber en cuál se juega cada decisión:

| Familia | Ejemplos analizados | Qué hace bien | Relevancia para Printly |
|---|---|---|---|
| **Cadenas con "imprimir online y retirar"** | FedEx Office Print Online, Staples Argentina, Copykrea (ES), theprintspace | Configurador guiado, precio en vivo, retiro con franja horaria, acabados, vista previa | **Es la vara de UX del cliente final.** Define qué espera quien sube un archivo |
| **SaaS web-to-print para imprentas** | PrintEngine, Ordant, DesignNBuy, PressCentric, Presswise, MarketDirect/Digital StoreFront | Preflight, proofing/aprobación, producción, reportes, branding por cliente, cuentas B2B | **Es la vara del dueño del local.** Define qué espera quien paga la suscripción |
| **WhatsApp + mail + mostrador** (el statu quo) | La competencia real en Argentina | Cero fricción, ya instalado, gratis | **El verdadero rival.** Printly debe ser ≥ igual de rápido o pierde |

### Una validación importante de la tesis de Printly

El plan (§0.1) sostiene que el comprador es el **dueño del local**, no el cliente final, y que el dolor es el desorden de pedidos por WhatsApp. Una gacetilla de PrintEngine (Sudáfrica) describe exactamente el mismo mercado: pequeñas imprentas que reciben el mismo trabajo por mail, WhatsApp, llamada y mostrador. La tesis es consistente con cómo se posiciona la competencia, y refuerza una conclusión: **el valor está en la operación del local, no en el self-service del cliente.** Eso condiciona las prioridades de abajo.

---

## 2. Matriz comparativa de funcionalidades

**Leyenda:** ✅ lo tiene · 🟡 parcial / con problemas · ❌ no lo tiene · n/d sin dato en la fuente

La columna **Printly** refleja el código auditado, no el plan.

### 2.1 Experiencia del cliente

| Funcionalidad | Printly (hoy) | FedEx Office | Staples AR | SaaS web-to-print |
|---|:---:|:---:|:---:|:---:|
| Subir PDF / imagen | 🟡 Acepta pero sin validar contenido (SEC-05) | ✅ | ✅ | ✅ |
| Subir DOCX | 🟡 Lo acepta pero **no se puede previsualizar ni imprimir** (BUG-15) | ✅ | n/d | ✅ |
| Varios archivos por pedido, cada uno con su config | ❌ 1 pedido = 1 archivo | ✅ (carrito) | ✅ (carrito) | ✅ |
| Detección automática de páginas | ❌ El cliente las tipea | n/d | n/d | 🟡 Preflight de tamaño/resolución/formato (el conteo de páginas no figura en la fuente) |
| Precio en vivo | 🟡 Existe pero **difiere del backend** (BUG-05) | ✅ | n/d | ✅ |
| Vista previa del trabajo terminado | ❌ Solo la ve el operador | n/d | ✅ | ✅ (proofing) |
| Acabados (anillado, abrochado, plastificado, tapas) | ❌ | ✅ | n/d | ✅ |
| Instrucciones para el impresor | 🟡 Un campo de texto global | n/d | ✅ (archivo con instrucciones) | ✅ (notas + versiones) |
| Elegir sucursal de retiro | ✅ | ✅ | ✅ | ✅ |
| Elegir **día/hora** de retiro y retirante alternativo | ❌ | ✅ | n/d | ✅ |
| Pago online / seña | ❌ (por diseño: se paga en el local) | ✅ | ✅ | ✅ (tarjeta / cuenta corriente) |
| Seguimiento por enlace | ✅ Muy bueno (stepper, código grande, campanita) | ✅ | n/d | ✅ |
| Aviso de "listo" al cliente | 🟡 Solo suena si **tiene la pestaña abierta**; no hay WhatsApp/mail/push (BUG-08) | n/d | n/d | ✅ Seguimiento de estado (theprintspace, otra fuente, avisa por mail cuando está listo para retirar) |
| Historial y reorden | ✅ "Repetir pedido" | ✅ | n/d | ✅ |
| Envío a domicilio | ❌ (fuera de alcance, correcto) | ✅ | ✅ | ✅ |

### 2.2 Operación del local

| Funcionalidad | Printly (hoy) | FedEx Office | Staples AR | SaaS web-to-print |
|---|:---:|:---:|:---:|:---:|
| Cola de pedidos con filtros por estado y sucursal | ✅ | n/d | n/d | ✅ |
| **Imprimir directo desde el panel** | ✅ **Diferencial** (solo PDF) | n/d | n/d | n/d |
| Pedidos de mostrador cargados en el mismo panel | ❌ | n/d | n/d | ✅ (DesignNBuy los junta con los online) |
| Prioridad, asignación a operador, notas internas | ❌ Las columnas existen (`nota_interna`, `operador_asignado`) pero **sin endpoint ni UI** | n/d | n/d | ✅ (ruteo de trabajos) |
| Contactar al cliente invitado | ❌ El contacto se guarda y **nunca se muestra** (BUG-08) | n/d | n/d | n/d |
| Configurar precios desde la UI | ❌ La API existe (`PUT /tenant/precios`), **no hay pantalla** | n/d | n/d | ✅ (reglas de precio) |
| Branding por comercio (logo, color) | ❌ Columnas `logo_url`/`color_marca` existen, **el front las ignora** | n/d | n/d | ✅ |
| Dashboard de métricas | 🟡 Básico, con bug de zona horaria (BUG-04) | n/d | n/d | ✅ |
| Aprobación / proofing de archivo | ❌ | n/d | n/d | ✅ (con firma de conformidad) |
| Preflight automático (tamaño, resolución, formato) | ❌ | n/d | n/d | ✅ |
| Registro de eventos por pedido (auditoría) | ❌ | n/d | n/d | n/d (el plan interno lo cita como práctica de otros SaaS; no lo verifiqué) |
| Cuenta corriente / B2B | ❌ | n/d | n/d | ✅ |
| QR para el mostrador | ❌ | n/d | n/d | n/d |

### 2.3 Lectura de la matriz

1. **Donde Printly ya compite bien:** seguimiento en vivo, flujo invitado sin registro, multi-sucursal, historial/reorden, impresión desde el panel.
2. **Donde hay una brecha *interna* (el código promete pero no entrega):** branding, configuración de precios, notas/asignación, contacto del invitado. Son los más baratos de cerrar porque el modelo de datos **ya existe**.
3. **Donde hay una brecha *competitiva* real:** multi-archivo, preview, acabados, pago/seña, horario de retiro.
4. **El único ✅ sin equivalente documentado en las fuentes** es imprimir directo desde el panel. Es el tipo de ventaja que el plan (§0.1) llama "la propuesta de valor central": conviene protegerla y extenderla (hoy solo funciona con PDF).

---

## 3. Mejoras funcionales priorizadas

**Esfuerzo:** S < ½ día · M 1–3 días · L > 3 días. **Impacto:** 🔥 alto · ◐ medio · ○ bajo.

### 3.1 Prioridad alta — cierran promesas del plan o brechas críticas

| ID | Mejora | Impacto | Esf. | Por qué / cómo |
|---|---|:---:|:---:|---|
| **F-01** | **Compartir seguimiento por WhatsApp (`wa.me`)** | 🔥 | S | El plan (§6.0, punto 8) lo marca como **MVP obligatorio** y no existe en el código. Un botón en `ClienteConfirm.jsx`: `https://wa.me/?text=` + mensaje + link. Sin API de Meta ni costo. Es lo que hace que el invitado reciba el aviso por *su* canal |
| **F-02** | **Mostrar el contacto del invitado al operador + botón "Avisar por WhatsApp"** | 🔥 | S | Hoy se guarda `contacto_invitado_mail_o_tel` y no se lee (BUG-08). Agregarlo a `listar_pedidos` y al `Ticket`; si es un teléfono, botón `wa.me/<numero>?text=Tu pedido PL-0123 está listo`. Cierra el circuito del "listo" sin infraestructura nueva |
| **F-03** | **Cartel QR imprimible para el mostrador** | 🔥 | S | Es el mecanismo de adopción que define el plan (§0.1): el local empuja el cambio de canal. Generar un PDF/HTML con QR → `https://<tenant>.printly.ar`, logo y la leyenda "Subí tu archivo acá". Se imprime en la propia fotocopiadora |
| **F-04** | **Pantalla de configuración del negocio** (precios, branding, sucursales) | 🔥 | M | La API de precios ya existe. Sumar formulario + subir logo + color de marca + activar/desactivar sucursales. Sin esto **el dueño no puede autogestionarse** y cada cambio te llega a vos |
| **F-05** | **Pedido multi-archivo con configuración por archivo** | 🔥 | L | Brecha competitiva #1 (todos los competidores tienen carrito). Modelo `Pedido` + `PedidoItem`; migración que convierta los existentes. Caso real: apunte B/N + tapa color |
| **F-06** | **Detección de páginas + preview del PDF** | 🔥 | M | `pypdf` en backend (cuenta páginas y tamaños) + `pdfjs-dist` en front. El cliente deja de tipear "páginas" (que hoy el backend acepta sin verificar: BUG-06) y el precio sale del archivo real |
| **F-07** | **Conversión DOCX/imagen → PDF** | 🔥 | M | LibreOffice headless en un worker con timeout, concurrencia 1–2 y `mem_limit`. Hoy el form acepta `.docx` pero el operador no puede verlo ni imprimirlo (BUG-15). "Lo que ves es lo que se imprime" |
| **F-08** | **Expiración y borrado automático de archivos** | 🔥 | M | Prometido en el plan (§3) y **inexistente** (BUG-09). Cron diario: borra archivos de `entregado`/`expirado` y todo lo de más de 7 días; marca `expirado`; avisa. Es también un requisito de privacidad (SEC-13) |

### 3.2 Prioridad media — diferenciación y fidelización

| ID | Mejora | Impacto | Esf. | Por qué / cómo |
|---|---|:---:|:---:|---|
| **F-09** | **Pedido de mostrador** (alta manual en el panel) | ◐ | M | Es lo que usa DesignNBuy: online y walk-in en una sola cola. Evita que el local use dos sistemas y hace que el panel sea *la* fuente de verdad |
| **F-10** | **Prioridad, asignación y nota interna por pedido** | ◐ | M | Las columnas ya están. Agregar `PATCH /pedidos/{id}` + campos en el `Ticket`. Marca "urgente" y ordena la cola |
| **F-11** | **Franja de retiro / "listo para las…"** | ◐ | M | FedEx permite elegir hora de retiro y retirante alternativo. Para Printly: selector simple ("hoy 17:00", "mañana a la mañana") que ordena la cola por vencimiento |
| **F-12** | **Pantalla de turnos para el local (TV/tablet)** | ◐ | S | Ruta `/pantalla` con los códigos en estado "Listo" en letra grande, refresco automático. Casi gratis (los datos existen) y es muy visible en el mostrador: marketing gratis para el SaaS |
| **F-13** | **Notificaciones push (PWA)** | ◐ | M | Reemplaza la campanita que solo funciona con la pestaña abierta (BUG-28). Aclaración técnica: en iPhone, el push web requiere instalar la PWA en la pantalla de inicio, así que no sustituye a F-01/F-02, los complementa |
| **F-14** | **Acabados configurables** (anillado, abrochado, plastificado) | ◐ | M | Tabla `extras_config` por tenant, con precio fijo o por hoja. Es lo que la competencia ofrece como upsell y el local cobra de todos modos |
| **F-15** | **Precios por tramos de volumen** | ◐ | M | "Más de 100 hojas: $X". Hoy hay un precio plano por página. Importante en apuntes de facultad, el cliente más rentable de una fotocopiadora |
| **F-16** | **Búsqueda por código/nombre y atajos de teclado en el panel** | ◐ | S | Con 40 pedidos en cola, el operador necesita encontrar "PL-0123" en un segundo. Hoy solo hay filtros por estado |
| **F-17** | **Registro de eventos por pedido (audit trail)** | ○ | S | Tabla `pedido_eventos(pedido_id, usuario_id, estado_anterior, nuevo, ts)`. Resuelve "¿quién lo marcó entregado?" y habilita métricas de tiempos |
| **F-18** | **Cancelación por el cliente** (mientras esté en "Recibido") | ○ | S | Hoy `cancelado` existe como estado pero ningún actor puede ponerlo con sentido |

### 3.3 Prioridad baja / fase posterior

| ID | Mejora | Esf. | Comentario |
|---|---|:---:|---|
| **F-19** | Seña/pago con Mercado Pago, opcional por tenant | L | Valioso para pedidos grandes y evitar "no vino a retirar"; no frena el MVP. Requiere conciliación y manejo de webhooks con cuidado (SEC) |
| **F-20** | Preflight liviano (resolución, tamaños mezclados, PDF protegido) | M | Avisos no bloqueantes; reduce reimpresiones |
| **F-21** | Cuenta corriente para empresas/estudios | L | Plan B2B; cambia el modelo de cobro |
| **F-22** | Importar desde Google Drive/Dropbox | L | FedEx lo ofreció desde hace años; baja prioridad en el celular |
| **F-23** | Proofing/aprobación formal | L | Importa en imprentas gráficas, **poco** en fotocopiadoras. No copiar sin validar con el primer local |
| **F-24** | Marketplace / directorio de locales | — | **No hacerlo.** Contradice la tesis (el local empuja el canal). Ya descartado en el plan |

### 3.4 Orden recomendado de ejecución

```
Semana 1   F-01 → F-02 → F-03          (los tres son S y cierran el circuito WhatsApp + QR)
Semana 2   F-04 → F-08                  (autogestión del dueño + expiración)
Semana 3-4 F-06 → F-07 → F-05           (archivo real: páginas, conversión, multi-archivo)
Después    F-09, F-10, F-12, F-11, F-14  (operación + upsell)
```

La lógica: primero lo que **cierra promesas ya hechas** y es barato (F-01 a F-04), después lo que hace que el archivo sea "de verdad" (F-05 a F-07), y recién después las diferenciaciones.

---

## 4. Mejoras visuales y de UX

### 4.1 Diagnóstico del estado visual actual

Hallazgos medidos sobre el código, no impresiones:

| Observación | Dato |
|---|---|
| **Sistema de diseño** | Existen tokens CSS (`--paper`, `--stamp`, `--ink`…) y una identidad coherente "papel + sello", **pero conviven con ~90 bloques `style={{…}}` inline** repartidos en 10 componentes, que esquivan esos tokens |
| **Tipografía** | Se declara `Inter` pero **no se carga ninguna fuente web** (no hay `@import` ni `<link>`): en la práctica se ve la fuente del sistema |
| **Accesibilidad** | **0** usos de `aria-*`, `role=` o `htmlFor` en todo el front. Los `<label>` son hermanos del `<input>`, no están asociados. Las pestañas son `<button>` sin `role="tab"` |
| **Idioma / título** | `<html lang="en">` y `<title>frontend</title>` (restos de la plantilla de Vite) |
| **Contraste de color** | ✅ Bien: 9 pares medidos, todos ≥ 4.73:1 (WCAG AA) |
| **Responsive** | **Un solo breakpoint** (640 px). No hay diseño intermedio para tablet, que es el dispositivo habitual del mostrador |
| **Feedback** | `alert()` nativo para errores; "Cargando..." de texto plano; sin skeletons ni toasts |
| **Iconografía** | Emojis (📥 ⏳ 🖨️ ✅ 📦 🔔) que se renderizan distinto en cada sistema operativo |
| **Rendimiento** | Un único bundle JS de **596 KB** (recharts incluido) que se descarga aunque el cliente nunca vea el dashboard |
| **Marca del comercio** | El header muestra el **host** (`demo.printly.ar`) y una "P" fija; ignora `nombre_negocio`, `logo_url` y `color_marca` |

### 4.2 Mejoras visuales priorizadas

| ID | Mejora | Impacto | Esf. | Detalle |
|---|---|:---:|:---:|---|
| **V-01** | **Configurador con resumen fijo** (patrón FedEx) | 🔥 | M | Mismas opciones, pero (a) *chips/segmented controls* para Color · Faz · Tamaño en lugar de checkbox + select, (b) un **resumen sticky** con total y desglose: en mobile, barra inferior fija con el precio y el botón "Confirmar pedido"; en desktop, columna derecha. El precio siempre a la vista es el cambio de mayor retorno en el flujo del cliente |
| **V-02** | **Drag & drop con confirmación del archivo** | 🔥 | S | Zona grande de arrastre; al elegir, mostrar nombre, tamaño, cantidad de páginas y miniatura de la primera página. Hoy no se ve *qué* se subió; una barra de progreso en archivos grandes |
| **V-03** | **Pantalla de confirmación con WhatsApp primero** | 🔥 | S | Jerarquía: 1) código gigante, 2) **"Enviarme el link por WhatsApp"** (F-01), 3) "Ver estado", 4) copiar enlace. Hoy el botón primario es "Ver estado" y no hay WhatsApp |
| **V-04** | **Panel del operador en columnas (kanban)** | 🔥 | M | `Recibido → En cola → Imprimiendo → Listo` con contador por columna y mover tarjeta con un clic (o arrastrar). Hoy es una lista vertical con filtros: obliga a filtrar para ver qué falta. Opción de vista compacta en tabla para alto volumen |
| **V-05** | **Señales de urgencia en la cola** | ◐ | S | "hace 12 min" en cada ticket, color ámbar/rojo según antigüedad, sonido/parpadeo al llegar un pedido nuevo (el panel ya hace polling cada 5 s, falta *avisar*) |
| **V-06** | **Branding del comercio** | ◐ | S | Header con logo y `nombre_negocio`; color de acento desde `color_marca`; "Powered by Printly" discreto. Es lo que convierte el SaaS en "el sitio de *mi* local" |
| **V-07** | **Accesibilidad básica** | ◐ | S | `lang="es"`, `<title>` real, `htmlFor`/`id` en todos los campos, `role="tablist/tab"`, `aria-live="polite"` en el estado del seguimiento (hoy un lector de pantalla no se entera del cambio a "Listo"), foco visible, objetivos táctiles ≥ 44 px |
| **V-08** | **Reemplazar `alert()` por toasts y errores en línea** | ◐ | S | El error genérico "Error al enviar el pedido" oculta el motivo real que devuelve el backend (BUG-26) |
| **V-09** | **Skeletons y estados vacíos con acción** | ○ | S | Reemplazan "Cargando…". El vacío de "Mis pedidos" puede ofrecer "Subí tu primer trabajo" |
| **V-10** | **Dashboard con tendencia temporal** | ◐ | M | Hoy: KPIs sueltos + torta de 7 categorías (difícil de leer) + barras por sucursal. Mejor: línea/barras de pedidos **por hora y por día**, horas pico, ticket promedio, comparación vs período anterior (▲▼), y barras horizontales para estados. Botón de exportar CSV |
| **V-11** | **Iconos SVG en lugar de emojis** | ○ | S | Un set liviano (por ejemplo, lucide) da consistencia entre sistemas y permite teñirlos con los tokens |
| **V-12** | **Sistema de componentes** | ◐ | M | Extraer `Button`, `Field`, `Card`, `Badge` y eliminar los ~90 inline styles. Reduce el riesgo de que cada pantalla diverja y habilita el branding por tenant (V-06) |
| **V-13** | **Cargar la fuente realmente** | ○ | S | Self-host de Inter (`font-display: swap`). Evita CLS y asegura el look que el CSS declara |
| **V-14** | **Code-splitting del dashboard** | ○ | S | `React.lazy` para `Dashboard`/`recharts`: el bundle del cliente baja de ~600 KB a una fracción |
| **V-15** | **PWA instalable** | ◐ | M | `manifest` + service worker: ícono en pantalla de inicio para clientes frecuentes y para el operador; base de F-13 |
| **V-16** | **Layout de tablet** | ○ | S | Segundo breakpoint (~900 px) con cola en 2 columnas: el mostrador suele usar tablet |

### 4.3 Referencia de patrón: el configurador

```
MÓVIL (sticky inferior)                  DESKTOP (resumen lateral)
┌───────────────────────────┐            ┌──────────────────────┬─────────────────┐
│ 1  Archivo  ✓ apunte.pdf  │            │ 1  Archivo           │  RESUMEN        │
│    42 págs · 1.2 MB       │            │ 2  Opciones          │  apunte.pdf     │
│ 2  Opciones               │            │    [B/N][Color]      │  42 págs × 2    │
│    [B/N] [Color]          │            │    [Simple][Doble]   │  B/N · A4 · DF  │
│    [A4] [Oficio] [A3]     │            │    [A4][Oficio][A3]  │ ──────────────  │
│    Copias  − 2 +          │            │ 3  Retiro            │  Total  $1.680  │
│ 3  Retiro  Casa Central   │            │    Casa Central ▾    │  [Confirmar →]  │
├───────────────────────────┤            └──────────────────────┴─────────────────┘
│ Total $1.680 [Confirmar →]│
└───────────────────────────┘
```

---

## 5. Diferenciadores a proteger

Frente a las cadenas y los SaaS, Printly tiene ángulos propios que no conviene diluir:

1. **Impresión directa desde el panel** (hoy solo PDF; F-07 la extiende a DOCX/imágenes).
2. **Cero fricción para el invitado:** sin registro, sin verificar mail. Cada paso extra se paga en abandono frente a WhatsApp.
3. **Pensado para el local chico argentino:** pago en el mostrador, WhatsApp como canal, QR en el cartel. Las cadenas grandes y los SaaS de Sudáfrica/EE.UU. no resuelven este caso.
4. **Costo operativo bajo:** un solo servidor, sin dependencias de terceros caras.

---

## 6. Fuentes consultadas

Información pública de cada producto (consultada el 9-nov-2026):

- FedEx Office, *Copies & custom documents* y *Copy and print services* — office.fedex.com (opciones de impresión, acabados, retiro el mismo día)
- FedEx Office, *Print on Demand* — fedex.com/en-us/office/psg (precio en tiempo real); guías de retiro con elección de horario y retirante alternativo
- Reseña de FedEx Print on Demand — ecomposer.io (carrito, órdenes, retiro o envío)
- Staples Argentina, nota de lanzamiento — mercado.com.ar y infonegocios.info (vista previa del trabajo terminado, archivo de instrucciones, envío o retiro)
- PrintEngine (gacetilla) — mypr.co.za (storefront, preflight, proofing, seguimiento, mercado que aún recibe pedidos por mail y WhatsApp)
- Ordant — getapp.com (estimación, historial, subida de archivos, proofing por email)
- DesignNBuy — designnbuy.com (pedidos de mostrador y online en un solo panel, preflight, seguimiento)
- Presswise — presswise.com (aprobaciones multinivel, "Mi cuenta": pruebas, estado, facturación, reorden)
- Digital StoreFront / Accura Online — screenprintingmag.com (ruteo de trabajos, proofing, producción)
- Copykrea (ES) — apps.apple.com (conversor a PDF, ajustes de papel/acabado, costo final visible)
- theprintspace — theprintspace.com (confirmación por mail y aviso cuando el pedido está listo para retirar)

> **Cómo usar este benchmark:** las funciones de la matriz marcadas ✅ en competidores son *hipótesis de valor*, no mandatos. Antes de construir una de prioridad media/baja, validarla con el primer local usuario real: en una fotocopiadora de barrio, algunas funciones de imprenta gráfica (proofing, preflight avanzado) pueden ser ruido.
