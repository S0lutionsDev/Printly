import { useState, useEffect } from 'react';
import { getBaseDomain, getBrandName, getTenantUrl } from '../utils';
import './HomePage.css';

const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

const FAQS = [
  {
    q: '¿Mis clientes tienen que registrarse o bajar una app?',
    a: 'No. Entran al link de tu comercio (por ejemplo tulocal.printgo.com.ar), suben sus archivos PDF, PNG o JPG y reciben su código PL-xxxx y enlace de seguimiento al instante. Quienes vienen seguido también pueden crearse una cuenta para ver su historial y repetir pedidos.',
  },
  {
    q: '¿Cómo se cobra cada pedido?',
    a: 'El sistema calcula el presupuesto exacto en vivo según tus tarifas (B/N, Color, A4, A3, Oficio y descuento doble faz) y el cliente paga al retirar en tu local. No cobramos comisiones por venta ni retenemos tu dinero.',
  },
  {
    q: '¿Cómo imprime el operador desde el mostrador?',
    a: 'En la pestaña Negocio ves la cola de trabajos ordenada por sucursal. Desde cada ticket podés previsualizar el archivo, enviarlo directo a la impresora con un clic y marcar el pedido como Listo para que al cliente le suene el aviso en su pantalla de seguimiento.',
  },
  {
    q: '¿Puedo manejar más de una sucursal o varios operadores?',
    a: 'Sí. Cada comercio tiene su propio panel, configuración de precios por hoja, sucursales activas y operadores. Según el plan elegido podés habilitar desde 1 hasta 5 o más sucursales bajo el mismo subdominio.',
  },
  {
    q: '¿Qué pasa con los archivos viejos de los clientes?',
    a: 'Cada comercio tiene su propio almacenamiento aislado por tenant y políticas de retención automática para limpiar archivos ya entregados o vencidos, cuidando la privacidad de tus clientes y el espacio en disco.',
  },
];

const INITIAL_QUEUE = [
  { id: 'PL-0142', cliente: 'Sofía Martínez', detalle: 'Apunte_Fisiologia.pdf · 24 págs · Doble faz', estado: 'recibido' },
  { id: 'PL-0141', cliente: 'Tomás Pereyra', detalle: 'Lamina_A3_Color.pdf · 2 págs · A3 Color', estado: 'imprimiendo' },
  { id: 'PL-0140', cliente: 'Valentina Gómez', detalle: 'Contrato_Alquiler.pdf · 6 págs · 2 copias', estado: 'listo' },
];

function CheckIcon({ color = '#2E7D32' }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }}>
      <circle cx="10" cy="10" r="9" fill={color} fillOpacity="0.14" />
      <path d="M6.2 10.3L8.7 12.8L13.8 7.5" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FeatureIcon({ kind }) {
  const props = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  if (kind === 'print') {
    return (
      <svg {...props}>
        <polyline points="6 9 6 2 18 2 18 9" />
        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
        <rect x="6" y="14" width="12" height="8" />
      </svg>
    );
  }
  if (kind === 'layers') {
    return (
      <svg {...props}>
        <polygon points="12 2 2 7 12 12 22 7 12 2" />
        <polyline points="2 17 12 22 22 17" />
        <polyline points="2 12 12 17 22 12" />
      </svg>
    );
  }
  if (kind === 'tag') {
    return (
      <svg {...props}>
        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
        <line x1="7" y1="7" x2="7.01" y2="7" />
      </svg>
    );
  }
  if (kind === 'zap') {
    return (
      <svg {...props}>
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    );
  }
  if (kind === 'chart') {
    return (
      <svg {...props}>
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function HomePage() {
  const baseDomain = getBaseDomain();
  const brandName = getBrandName();
  const demoUrl = getTenantUrl('demo');
  const contactEmail = import.meta.env.VITE_CONTACT_EMAIL || `contacto@${baseDomain}`;

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Interactive Hero Preview State
  const [previewTab, setPreviewTab] = useState('cliente'); // cliente | mostrador
  const [mockColor, setMockColor] = useState(false);
  const [mockDobleFaz, setMockDobleFaz] = useState(true);
  const [mockTamano, setMockTamano] = useState('A4');
  const [mockCopias, setMockCopias] = useState(2);
  const [mockQueue, setMockQueue] = useState(INITIAL_QUEUE);

  // Shop Finder State
  const [shopSlug, setShopSlug] = useState('');
  const [shopError, setShopError] = useState('');

  // FAQ State
  const [openFaq, setOpenFaq] = useState(0);

  // Onboarding Request Modal State
  const [modalPlan, setModalPlan] = useState(null); // null | 'Inicial' | 'Pro'
  const [reqNegocio, setReqNegocio] = useState('');
  const [reqSubdominio, setReqSubdominio] = useState('');
  const [reqContacto, setReqContacto] = useState('');
  const [copiedMsg, setCopiedMsg] = useState(false);

  useEffect(() => {
    document.title = `${brandName} — Impresiones online para tu imprenta`;
  }, [brandName]);

  // Live price calculation mirroring backend pricing logic
  const paginas = 24;
  const basePagina = mockColor ? 60 : 25;
  const multTamano = mockTamano === 'A3' ? 1.6 : 1;
  const multDobleFaz = mockDobleFaz ? 0.9 : 1;
  const precioPreview = Math.round(paginas * basePagina * multTamano * multDobleFaz * mockCopias);

  const handleFindShop = (e) => {
    e.preventDefault();
    const clean = shopSlug.trim().toLowerCase();
    if (!clean) {
      setShopError('Ingresá el subdominio de tu comercio (por ej. demo).');
      return;
    }
    if (!SUBDOMAIN_RE.test(clean)) {
      setShopError('Usá de 3 a 32 letras minúsculas, números o guiones.');
      return;
    }
    setShopError('');
    window.location.href = getTenantUrl(clean);
  };

  const toggleMockOrderStatus = (id) => {
    setMockQueue((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const next = item.estado === 'listo' ? 'imprimiendo' : 'listo';
        return { ...item, estado: next };
      })
    );
  };

  const slugSanitized = reqSubdominio
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+/, '')
    .slice(0, 32);

  const solicitudTexto = [
    `Hola equipo ${brandName}, quiero dar de alta mi local:`,
    `- Plan elegido: ${modalPlan || 'Inicial'}`,
    `- Nombre del local: ${reqNegocio || '(a definir)'}`,
    `- Subdominio deseado: https://${slugSanitized || 'mi-local'}.${baseDomain}`,
    `- Contacto: ${reqContacto || '(a definir)'}`,
  ].join('\n');

  const handleCopySolicitud = async () => {
    try {
      await navigator.clipboard.writeText(solicitudTexto);
      setCopiedMsg(true);
      setTimeout(() => setCopiedMsg(false), 2500);
    } catch {
      setCopiedMsg(false);
    }
  };

  return (
    <div className="hp-page">
      {/* Navbar */}
      <div className="hp-nav-wrap">
        <nav className="hp-nav" aria-label="Navegación principal">
          <a href="#top" className="hp-logo">
            <div className="hp-logo-mark">{brandName === 'PrintGo' ? 'PG' : 'P'}</div>
            <div className="hp-logo-text">
              <strong>{brandName}</strong>
              <span>{baseDomain}</span>
            </div>
          </a>

          <div className="hp-links">
            <a href="#como-funciona">Cómo funciona</a>
            <a href="#capacidades">Capacidades</a>
            <a href="#planes">Planes</a>
            <a href="#faq">Preguntas</a>
          </div>

          <div className="hp-nav-actions">
            <button type="button" className="hp-btn hp-btn-ghost" onClick={() => setModalPlan('Inicial')}>
              Sumar mi local
            </button>
            <a href={demoUrl} className="hp-btn hp-btn-primary">
              Probar Demo →
            </a>
          </div>

          <button
            type="button"
            className="hp-menu-toggle"
            aria-label="Abrir menú"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((v) => !v)}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>
        </nav>

        <div className={`hp-mobile-drawer ${mobileMenuOpen ? 'open' : ''}`}>
          <a href="#como-funciona" onClick={() => setMobileMenuOpen(false)}>Cómo funciona</a>
          <a href="#capacidades" onClick={() => setMobileMenuOpen(false)}>Capacidades</a>
          <a href="#planes" onClick={() => setMobileMenuOpen(false)}>Planes</a>
          <a href="#faq" onClick={() => setMobileMenuOpen(false)}>Preguntas</a>
          <button
            type="button"
            className="hp-btn hp-btn-ghost"
            onClick={() => {
              setMobileMenuOpen(false);
              setModalPlan('Inicial');
            }}
          >
            Sumar mi local
          </button>
          <a href={demoUrl} className="hp-btn hp-btn-primary">
            Probar Demo en vivo →
          </a>
        </div>
      </div>

      {/* Hero */}
      <header id="top" className="hp-hero">
        <div className="hp-container hp-hero-grid">
          <div>
            <div className="hp-eyebrow">
              <span className="hp-eyebrow-dot" />
              Plataforma web-to-print para copisterías e imprentas
            </div>
            <h1>
              Dejá atrás el caos de <span>WhatsApp</span> en tu mostrador.
            </h1>
            <p className="hp-hero-sub">
              Con {brandName}, tus clientes suben sus PDFs e imágenes desde el celular sin registrarse,
              el sistema cotiza al instante según tus tarifas y tu local imprime directo desde una cola ordenada.
            </p>

            <div className="hp-hero-ctas">
              <a href={demoUrl} className="hp-btn hp-btn-primary hp-btn-lg">
                Probar Demo en vivo →
              </a>
              <a href="#como-funciona" className="hp-btn hp-btn-ghost hp-btn-lg">
                Ver cómo funciona
              </a>
            </div>

            <div className="hp-hero-trust">
              <span><CheckIcon color="#4CAF50" /> Sin instalar apps</span>
              <span><CheckIcon color="#4CAF50" /> 0% comisiones por pedido</span>
              <span><CheckIcon color="#4CAF50" /> Subdominio propio</span>
            </div>

            <form className="hp-finder" onSubmit={handleFindShop}>
              <label htmlFor="hp-shop-slug" className="hp-finder-label">
                ¿Ya tenés tu comercio activo? Ingresá directo:
              </label>
              <div className="hp-finder-row">
                <div className="hp-finder-input-wrap">
                  <input
                    id="hp-shop-slug"
                    type="text"
                    value={shopSlug}
                    onChange={(e) => {
                      setShopSlug(e.target.value);
                      if (shopError) setShopError('');
                    }}
                    placeholder="demo"
                    autoComplete="off"
                    aria-label="Subdominio de tu comercio"
                  />
                  <span className="hp-finder-suffix">.{baseDomain}</span>
                </div>
                <button type="submit" className="hp-btn hp-btn-paper">
                  Entrar
                </button>
              </div>
              {shopError && <p className="hp-finder-error">{shopError}</p>}
            </form>
          </div>

          {/* Interactive Product Preview */}
          <div className="hp-demo-card" aria-label="Vista interactiva del sistema">
            <div className="hp-demo-topbar">
              <span className="hp-demo-url">demo.{baseDomain}</span>
              <div className="hp-demo-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewTab === 'cliente'}
                  className={`hp-demo-tab ${previewTab === 'cliente' ? 'active' : ''}`}
                  onClick={() => setPreviewTab('cliente')}
                >
                  Vista Cliente
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewTab === 'mostrador'}
                  className={`hp-demo-tab ${previewTab === 'mostrador' ? 'active' : ''}`}
                  onClick={() => setPreviewTab('mostrador')}
                >
                  Vista Mostrador
                </button>
              </div>
            </div>

            {previewTab === 'cliente' ? (
              <div className="hp-demo-body">
                <div className="hp-mock-file">
                  <div>
                    <div className="hp-mock-file-name">Apunte_Anatomia_2026.pdf</div>
                    <div className="hp-mock-file-meta">24 páginas detectadas automáticamente · 3.4 MB</div>
                  </div>
                  <span className="hp-mock-badge">PDF listo</span>
                </div>

                <div className="hp-mock-controls">
                  <button
                    type="button"
                    className={`hp-mock-chip ${mockColor ? 'on' : ''}`}
                    onClick={() => setMockColor((v) => !v)}
                  >
                    <span>Impresión</span>
                    <strong>{mockColor ? 'Color' : 'Blanco y Negro'}</strong>
                  </button>

                  <button
                    type="button"
                    className={`hp-mock-chip ${mockDobleFaz ? 'on' : ''}`}
                    onClick={() => setMockDobleFaz((v) => !v)}
                  >
                    <span>Caras</span>
                    <strong>{mockDobleFaz ? 'Doble faz' : 'Simple faz'}</strong>
                  </button>

                  <button
                    type="button"
                    className={`hp-mock-chip ${mockTamano === 'A3' ? 'on' : ''}`}
                    onClick={() => setMockTamano((t) => (t === 'A4' ? 'A3' : 'A4'))}
                  >
                    <span>Papel</span>
                    <strong>{mockTamano}</strong>
                  </button>

                  <div className="hp-mock-chip" style={{ cursor: 'default' }}>
                    <span>Copias</span>
                    <div className="hp-mock-copies">
                      <button
                        type="button"
                        aria-label="Restar copia"
                        onClick={() => setMockCopias((c) => Math.max(1, c - 1))}
                      >
                        -
                      </button>
                      <span>{mockCopias}</span>
                      <button
                        type="button"
                        aria-label="Sumar copia"
                        onClick={() => setMockCopias((c) => Math.min(20, c + 1))}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>

                <div className="hp-mock-total">
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600 }}>PRECIO EN VIVO</div>
                    <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Abona al retirar en Casa Central</div>
                  </div>
                  <div className="hp-mock-price">${precioPreview.toLocaleString('es-AR')}</div>
                </div>

                <div className="hp-mock-ticket">
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', fontWeight: 700 }}>
                      Código generado al confirmar
                    </div>
                    <div className="hp-mock-code">PL-0142</div>
                  </div>
                  <a href={demoUrl} className="hp-btn hp-btn-primary" style={{ padding: '8px 12px', fontSize: 12.5 }}>
                    Probar real →
                  </a>
                </div>
              </div>
            ) : (
              <div className="hp-demo-body">
                <div style={{ fontSize: 12.5, color: 'var(--text-dim)', marginBottom: 10 }}>
                  Cola de pedidos en tiempo real · Tocá <strong>Marcar Listo</strong> para simular el flujo:
                </div>
                <div className="hp-queue-list">
                  {mockQueue.map((item) => (
                    <div key={item.id} className="hp-queue-item">
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                          <strong style={{ fontFamily: "'Courier New', monospace", fontSize: 14 }}>{item.id}</strong>
                          <span className={`hp-queue-status ${item.estado}`}>{item.estado}</span>
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{item.cliente}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{item.detalle}</div>
                      </div>
                      <button
                        type="button"
                        className={`hp-queue-btn ${item.estado === 'listo' ? 'done' : ''}`}
                        onClick={() => toggleMockOrderStatus(item.id)}
                      >
                        {item.estado === 'listo' ? '✓ Listo' : 'Marcar Listo'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 'none', padding: 0, margin: 0 }}>
        {/* Before vs After */}
        <section className="hp-section hp-section-paper">
          <div className="hp-container">
            <div className="hp-section-head">
              <div className="hp-kicker">Por qué cambiar la forma de recibir trabajos</div>
              <h2>Menos mensajes perdidos, más hojas impresas</h2>
              <p>
                Pensado para locales de copiado reales: eliminá el cuello de botella de descargar archivos a mano
                y responder "¿cuánto sale?" veinte veces por hora.
              </p>
            </div>

            <div className="hp-compare-grid">
              <div className="hp-compare-card">
                <h3>
                  <span style={{ color: 'var(--stamp)' }}>✕</span> Antes: WhatsApp, mail y pendrive
                </h3>
                <ul className="hp-compare-list">
                  <li><span>•</span><span>Chats mezclados entre preguntas personales, audios y archivos sueltos sin nombre.</span></li>
                  <li><span>•</span><span>Tener que abrir cada PDF para contar páginas y calcular el precio a mano.</span></li>
                  <li><span>•</span><span>Carpetas de Descargas llenas de archivos viejos ocupando el disco de la PC.</span></li>
                  <li><span>•</span><span>Clientes escribiendo cada 10 minutos para preguntar si su trabajo ya está listo.</span></li>
                </ul>
              </div>

              <div className="hp-compare-card after">
                <h3>
                  <span style={{ color: 'var(--ok)' }}>✓</span> Ahora: con {brandName}
                </h3>
                <ul className="hp-compare-list">
                  <li><CheckIcon /><span>Un enlace propio <strong>tulocal.{baseDomain}</strong> listo para QR de mostrador y redes.</span></li>
                  <li><CheckIcon /><span>Conteo automático de páginas y presupuesto exacto calculado en el servidor.</span></li>
                  <li><CheckIcon /><span>Impresión directa desde el panel del negocio con cada archivo configurado.</span></li>
                  <li><CheckIcon /><span>Seguimiento en vivo con código <strong>PL-xxxx</strong> y alerta automática al marcar Listo.</span></li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="como-funciona" className="hp-section hp-section-dim">
          <div className="hp-container">
            <div className="hp-section-head">
              <div className="hp-kicker">Flujo en 3 pasos</div>
              <h2>Tan simple que tus clientes lo usan sin explicación</h2>
              <p>Desde que escanean el QR en tu mostrador o entran desde su casa hasta que retiran el trabajo.</p>
            </div>

            <div className="hp-steps-grid">
              <article className="hp-step-card">
                <span className="hp-step-num">PASO 01</span>
                <h3>Suben sus archivos</h3>
                <p>
                  El cliente entra a <strong>tulocal.{baseDomain}</strong>, arrastra uno o varios PDFs o imágenes
                  y elige copias, color, doble faz y tamaño de papel para cada archivo o en bloque.
                </p>
              </article>

              <article className="hp-step-card">
                <span className="hp-step-num">PASO 02</span>
                <h3>Reciben código y seguimiento</h3>
                <p>
                  El sistema detecta las páginas, muestra el total en pesos y entrega un ticket con código único
                  (ej. <strong>PL-0142</strong>) y link de seguimiento en tiempo real.
                </p>
              </article>

              <article className="hp-step-card">
                <span className="hp-step-num">PASO 03</span>
                <h3>Tu local imprime y entrega</h3>
                <p>
                  Tu equipo ve el trabajo en la cola de la sucursal correspondiente, lo imprime directo desde
                  el navegador y lo marca como <strong>Listo</strong> con un solo clic.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Capabilities */}
        <section id="capacidades" className="hp-section hp-section-dark">
          <div className="hp-container">
            <div className="hp-section-head">
              <div className="hp-kicker">Todo lo que incluye</div>
              <h2>Herramientas reales para operar tu imprenta</h2>
              <p>Diseñado sobre una arquitectura rápida, multi-sucursal y segura desde el primer día.</p>
            </div>

            <div className="hp-features-grid">
              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="print" /></div>
                <h3>Impresión directa desde el panel</h3>
                <p>Abrí e imprimí el trabajo directo desde la cola de pedidos sin perder tiempo buscando descargas.</p>
              </div>

              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="layers" /></div>
                <h3>Pedidos multi-archivo</h3>
                <p>Un mismo pedido puede incluir apuntes en blanco y negro más tapas o láminas a color, cada uno con su configuración.</p>
              </div>

              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="tag" /></div>
                <h3>Lista de precios autogestionable</h3>
                <p>Actualizá al instante valor B/N, Color, recargos A3/Oficio, descuento doble faz y tus sucursales activas.</p>
              </div>

              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="zap" /></div>
                <h3>Flujo invitado sin fricción</h3>
                <p>Tus clientes no necesitan recordar contraseñas para mandar a imprimir, protegidos contra bots con Turnstile.</p>
              </div>

              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="chart" /></div>
                <h3>Métricas de tu local</h3>
                <p>Controlá cantidad de pedidos, hojas totales y estado de la producción por hoy, semana o mes en hora local.</p>
              </div>

              <div className="hp-feature-card">
                <div className="hp-feature-icon"><FeatureIcon kind="shield" /></div>
                <h3>Espacio aislado por comercio</h3>
                <p>Cada imprenta opera en su propio subdominio con archivos separados, validación estricta de PDF/imágenes y limpieza automática.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Plans */}
        <section id="planes" className="hp-section hp-section-paper">
          <div className="hp-container">
            <div className="hp-section-head">
              <div className="hp-kicker">Planes flexibles</div>
              <h2>Empezá con un local y escalá cuando sumes sucursales</h2>
              <p>Sin comisiones por pedido ni sorpresas. Elegí la capacidad que necesita tu equipo hoy.</p>
            </div>

            <div className="hp-plans-grid">
              <div className="hp-plan-card">
                <h3 className="hp-plan-name">Plan Inicial</h3>
                <p className="hp-plan-desc">Ideal para copisterías e imprentas de un local que quieren ordenar su mostrador.</p>
                <ul className="hp-plan-list">
                  <li><CheckIcon /><span>Subdominio propio <strong>tulocal.{baseDomain}</strong></span></li>
                  <li><CheckIcon /><span><strong>1 sucursal</strong> y hasta <strong>2 operadores</strong></span></li>
                  <li><CheckIcon /><span>Hasta <strong>10 archivos</strong> por pedido (25 MB c/u · 100 MB total)</span></li>
                  <li><CheckIcon /><span><strong>2 GB</strong> de almacenamiento activo</span></li>
                  <li><CheckIcon /><span>Panel de pedidos, métricas y configuración de precios</span></li>
                </ul>
                <button type="button" className="hp-btn hp-btn-ink hp-btn-lg" onClick={() => setModalPlan('Inicial')}>
                  Solicitar Plan Inicial
                </button>
              </div>

              <div className="hp-plan-card featured">
                <span className="hp-plan-tag">Más elegido</span>
                <h3 className="hp-plan-name">Plan Pro</h3>
                <p className="hp-plan-desc">Pensado para imprentas con alto volumen, archivos pesados o varias sucursales.</p>
                <ul className="hp-plan-list">
                  <li><CheckIcon /><span>Subdominio propio <strong>tulocal.{baseDomain}</strong></span></li>
                  <li><CheckIcon /><span>Hasta <strong>5 sucursales</strong> y <strong>10 operadores</strong></span></li>
                  <li><CheckIcon /><span>Hasta <strong>20 archivos</strong> por pedido (50 MB c/u · 200 MB total)</span></li>
                  <li><CheckIcon /><span><strong>10 GB</strong> de almacenamiento activo</span></li>
                  <li><CheckIcon /><span>Puesta en marcha asistida y soporte prioritario</span></li>
                </ul>
                <button type="button" className="hp-btn hp-btn-primary hp-btn-lg" onClick={() => setModalPlan('Pro')}>
                  Solicitar Plan Pro →
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="hp-section hp-section-dim">
          <div className="hp-container">
            <div className="hp-section-head">
              <div className="hp-kicker">Preguntas frecuentes</div>
              <h2>Respuestas rápidas antes de empezar</h2>
            </div>

            <div className="hp-faq-list">
              {FAQS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="hp-faq-item">
                    <button
                      type="button"
                      className="hp-faq-q"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    >
                      <span>{item.q}</span>
                      <span aria-hidden="true" style={{ fontSize: 18, color: 'var(--stamp)' }}>
                        {isOpen ? '−' : '+'}
                      </span>
                    </button>
                    {isOpen && <div className="hp-faq-a">{item.a}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="hp-section hp-section-dark">
          <div className="hp-container">
            <div className="hp-cta-box">
              <h2>Probalo hoy mismo en menos de un minuto</h2>
              <p>
                Ingresá a nuestra demo interactiva, subí un PDF como si fueras un cliente y después mirá
                cómo aparece instantáneamente en el mostrador.
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 12 }}>
                <a href={demoUrl} className="hp-btn hp-btn-primary hp-btn-lg">
                  Abrir demo.{baseDomain} →
                </a>
                <button type="button" className="hp-btn hp-btn-ghost hp-btn-lg" onClick={() => setModalPlan('Inicial')}>
                  Quiero activar mi imprenta
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="hp-footer">
        <div className="hp-container hp-footer-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="hp-logo-mark" style={{ width: 28, height: 28, fontSize: 12 }}>
              {brandName === 'PrintGo' ? 'PG' : 'P'}
            </div>
            <span>
              <strong style={{ color: '#fff' }}>{brandName}</strong> · Sistema web de gestión de impresiones ({baseDomain})
            </span>
          </div>

          <div className="hp-footer-links">
            <a href={demoUrl}>Demo en vivo</a>
            <a href="#como-funciona">Cómo funciona</a>
            <a href="#planes">Planes</a>
            <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
          </div>
        </div>
      </footer>

      {/* Onboarding / Contact Modal */}
      {modalPlan && (
        <div
          className="hp-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hp-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalPlan(null);
          }}
        >
          <div className="hp-modal">
            <button type="button" className="hp-modal-close" aria-label="Cerrar" onClick={() => setModalPlan(null)}>
              ×
            </button>
            <h3 id="hp-modal-title" style={{ marginTop: 0, marginBottom: 6, fontSize: 20 }}>
              Solicitar alta — Plan {modalPlan}
            </h3>
            <p style={{ marginTop: 0, marginBottom: 16, fontSize: 13.5, color: 'var(--text-dim)' }}>
              Elegí cómo se va a ver la dirección web de tu imprenta y envianos tus datos para activarla.
            </p>

            <div className="field">
              <label htmlFor="req-negocio">Nombre de tu imprenta</label>
              <input
                id="req-negocio"
                type="text"
                placeholder="Ej. Copias Sur"
                value={reqNegocio}
                onChange={(e) => setReqNegocio(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="req-subdominio">Subdominio deseado</label>
              <input
                id="req-subdominio"
                type="text"
                placeholder="ej. copiassur"
                value={reqSubdominio}
                onChange={(e) => setReqSubdominio(e.target.value)}
              />
            </div>

            <div className="hp-url-preview">
              Tu enlace será: <strong>https://{slugSanitized || 'mi-local'}.{baseDomain}</strong>
            </div>

            <div className="field">
              <label htmlFor="req-contacto">Tu WhatsApp o Email</label>
              <input
                id="req-contacto"
                type="text"
                placeholder="Ej. +54 9 11 ... o dueño@local.com"
                value={reqContacto}
                onChange={(e) => setReqContacto(e.target.value)}
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 18 }}>
              <a
                className="hp-btn hp-btn-primary"
                style={{ flex: 1 }}
                href={`mailto:${contactEmail}?subject=${encodeURIComponent(`Alta ${brandName} (${modalPlan}) - ${reqNegocio || slugSanitized || 'Nuevo local'}`)}&body=${encodeURIComponent(solicitudTexto)}`}
              >
                Enviar por Email
              </a>
              <button type="button" className="hp-btn hp-btn-ink" onClick={handleCopySolicitud}>
                {copiedMsg ? '✓ Copiado' : 'Copiar resumen'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default HomePage;
