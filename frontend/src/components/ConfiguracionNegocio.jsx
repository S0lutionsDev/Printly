import { useState, useEffect } from 'react';
import { apiFetch } from '../utils';

function ConfiguracionNegocio() {
  const [loading, setLoading] = useState(true);
  const [savingPrecios, setSavingPrecios] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  // Precios
  const [precioBn, setPrecioBn] = useState('');
  const [precioColor, setPrecioColor] = useState('');
  const [recargoA3, setRecargoA3] = useState('');
  const [recargoOficio, setRecargoOficio] = useState('');
  const [descuentoDobleFaz, setDescuentoDobleFaz] = useState('');
  const [ofreceA3, setOfreceA3] = useState(true);
  const [ofreceOficio, setOfreceOficio] = useState(true);

  // Branding
  const [nombreNegocio, setNombreNegocio] = useState('');
  const [colorMarca, setColorMarca] = useState('#2563eb');

  // Póster QR
  const [posterInfo, setPosterInfo] = useState(null);

  const fetchData = async () => {
    try {
      setLoading(true);
      const res = await apiFetch('/api/tenant/info');
      const data = await res.json();
      if (data) {
        setNombreNegocio(data.nombre_negocio || '');
        setColorMarca(data.color_marca || '#2563eb');
        if (data.precios) {
          setPrecioBn(String(data.precios.precio_bn_pagina || '25.00'));
          setPrecioColor(String(data.precios.precio_color_pagina || '60.00'));
          setRecargoA3(String(data.precios.recargo_a3 || '1.60'));
          setRecargoOficio(String(data.precios.recargo_oficio || '1.15'));
          setDescuentoDobleFaz(String(data.precios.descuento_doble_faz || '1.00'));
          setOfreceA3(data.precios.ofrece_a3 !== false);
          setOfreceOficio(data.precios.ofrece_oficio !== false);
        }
      }

      const resPoster = await apiFetch('/api/tenant/poster');
      if (resPoster.ok) {
        setPosterInfo(await resPoster.json());
      }
    } catch (err) {
      console.error(err);
      setError('Error al cargar la configuración');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleSavePrecios = async (e) => {
    e.preventDefault();
    setSavingPrecios(true);
    setMsg(null);
    setError(null);
    try {
      const res = await apiFetch('/api/tenant/precios', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precio_bn_pagina: parseFloat(precioBn),
          precio_color_pagina: parseFloat(precioColor),
          recargo_a3: parseFloat(recargoA3),
          recargo_oficio: parseFloat(recargoOficio),
          descuento_doble_faz: parseFloat(descuentoDobleFaz),
          ofrece_a3: ofreceA3,
          ofrece_oficio: ofreceOficio
        })
      });
      if (!res.ok) throw new Error('Error al guardar precios');
      setMsg('Precios actualizados con éxito.');
      setTimeout(() => setMsg(null), 3000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingPrecios(false);
    }
  };

  const handleSaveBranding = async (e) => {
    e.preventDefault();
    setSavingBranding(true);
    setMsg(null);
    setError(null);
    try {
      const res = await apiFetch('/api/tenant/configuracion', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre_negocio: nombreNegocio,
          color_marca: colorMarca
        })
      });
      if (!res.ok) throw new Error('Error al guardar personalización');
      setMsg('Marca y diseño actualizados con éxito.');
      setTimeout(() => setMsg(null), 3000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingPrecios(false);
      setSavingBranding(false);
    }
  };

  const imprimirPoster = () => {
    if (!posterInfo) return;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=350x350&data=${encodeURIComponent(posterInfo.url_pedido)}`;
    const brandColor = posterInfo.color_marca || colorMarca || '#2563eb';

    const printWin = window.open('', '_blank', 'width=800,height=900');
    if (!printWin) {
      alert('Por favor habilitá las ventanas emergentes (pop-ups) en tu navegador para imprimir el cartel.');
      return;
    }

    printWin.document.open();
    printWin.document.write(`
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="UTF-8">
        <title>Cartel de Mostrador - ${posterInfo.nombre_negocio}</title>
        <style>
          @page {
            size: A4 portrait;
            margin: 12mm;
          }
          * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
          }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            background: #ffffff;
            color: #1e293b;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            padding: 20px;
            text-align: center;
          }
          .poster-card {
            width: 100%;
            max-width: 540px;
            border: 3px solid ${brandColor};
            border-radius: 24px;
            padding: 44px 32px 36px;
            display: flex;
            flex-direction: column;
            align-items: center;
            position: relative;
          }
          .badge {
            background: ${brandColor};
            color: #ffffff;
            font-weight: 700;
            font-size: 13px;
            letter-spacing: 0.1em;
            text-transform: uppercase;
            padding: 6px 18px;
            border-radius: 50px;
            margin-bottom: 20px;
          }
          h1 {
            font-size: 32px;
            font-weight: 800;
            color: #0f172a;
            margin-bottom: 10px;
            line-height: 1.2;
          }
          .sub {
            font-size: 17px;
            color: #475569;
            margin-bottom: 28px;
            max-width: 440px;
            line-height: 1.4;
          }
          .qr-box {
            background: #ffffff;
            padding: 16px;
            border-radius: 20px;
            border: 2px dashed #cbd5e1;
            margin-bottom: 18px;
            display: inline-block;
          }
          .qr-box img {
            width: 260px;
            height: 260px;
            display: block;
          }
          .url-pill {
            font-size: 15px;
            font-weight: 600;
            color: ${brandColor};
            background: #f1f5f9;
            padding: 8px 20px;
            border-radius: 8px;
            margin-bottom: 30px;
            word-break: break-all;
          }
          .steps-grid {
            display: flex;
            justify-content: space-between;
            width: 100%;
            gap: 12px;
            margin-top: 6px;
          }
          .step-item {
            flex: 1;
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 12px;
            padding: 12px 8px;
            font-size: 12px;
            color: #334155;
            line-height: 1.3;
          }
          .step-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 24px;
            height: 24px;
            background: ${brandColor};
            color: #fff;
            font-weight: 700;
            font-size: 12px;
            border-radius: 50%;
            margin-bottom: 6px;
          }
          .poster-footer {
            margin-top: 28px;
            font-size: 11.5px;
            color: #94a3b8;
          }
          @media print {
            body {
              padding: 0;
              min-height: auto;
            }
            .poster-card {
              border-width: 4px;
              max-width: 100%;
            }
          }
        </style>
      </head>
      <body>
        <div class="poster-card">
          <div class="badge">Impresiones Express</div>
          <h1>${posterInfo.nombre_negocio}</h1>
          <div class="sub">¡Escaneá y enviá tus archivos a imprimir directamente desde tu celular!</div>
          
          <div class="qr-box">
            <img src="${qrUrl}" alt="QR Mostrador" onload="window.print();" />
          </div>
          
          <div class="url-pill">${posterInfo.url_pedido}</div>

          <div class="steps-grid">
            <div class="step-item">
              <div class="step-badge">1</div>
              <div><b>Escaneá</b><br>el código QR</div>
            </div>
            <div class="step-item">
              <div class="step-badge">2</div>
              <div><b>Subí</b><br>tus documentos</div>
            </div>
            <div class="step-item">
              <div class="step-badge">3</div>
              <div><b>Retirá</b><br>en mostrador</div>
            </div>
          </div>

          <div class="poster-footer">Powered by Printly</div>
        </div>
        <script>
          setTimeout(function() {
            window.focus();
          }, 800);
        </script>
      </body>
      </html>
    `);
    printWin.document.close();
  };

  if (loading) {
    return <div style={{ padding: 40, textAlign: 'center' }}>Cargando configuración...</div>;
  }

  return (
    <div style={{ maxWidth: 840, margin: '0 auto' }}>
      <h2 className="section" style={{ marginTop: 0 }}>Configuración del Negocio</h2>

      {msg && (
        <div style={{ padding: 12, marginBottom: 16, background: '#DCFCE7', color: '#166534', borderRadius: 6, fontSize: 13.5 }}>
          ✓ {msg}
        </div>
      )}
      {error && (
        <div style={{ padding: 12, marginBottom: 16, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13.5 }}>
          ⚠️ {error}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 20 }}>
        {/* Formulario de Precios */}
        <div className="form-card">
          <h3 style={{ margin: '0 0 14px' }}>Tarifas de Impresión</h3>
          <form onSubmit={handleSavePrecios}>
            <div className="grid2">
              <div className="field">
                <label>Pág. B/N ($)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.1"
                  required
                  value={precioBn}
                  onChange={e => setPrecioBn(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Pág. Color ($)</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.1"
                  required
                  value={precioColor}
                  onChange={e => setPrecioColor(e.target.value)}
                />
              </div>
            </div>

            <div className="grid2">
              <div className="field">
                <label>Recargo A3 (multiplicador)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.5"
                  required
                  value={recargoA3}
                  onChange={e => setRecargoA3(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Recargo Oficio (multiplicador)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0.5"
                  required
                  value={recargoOficio}
                  onChange={e => setRecargoOficio(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Disponibilidad de tamaños (BUG-18)</label>
              <div style={{ display: 'flex', gap: 20, marginTop: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={ofreceA3}
                    onChange={e => setOfreceA3(e.target.checked)}
                  />
                  <span>Ofrecer A3</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={ofreceOficio}
                    onChange={e => setOfreceOficio(e.target.checked)}
                  />
                  <span>Ofrecer Oficio</span>
                </label>
              </div>
            </div>

            <button type="submit" className="btn primary" disabled={savingPrecios} style={{ width: '100%', marginTop: 14 }}>
              {savingPrecios ? 'Guardando tarifas...' : 'Guardar Tarifas'}
            </button>
          </form>
        </div>

        {/* Branding y Póster */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div className="form-card">
            <h3 style={{ margin: '0 0 14px' }}>Identidad de Marca (F-04)</h3>
            <form onSubmit={handleSaveBranding}>
              <div className="field">
                <label>Nombre del comercio</label>
                <input
                  type="text"
                  required
                  value={nombreNegocio}
                  onChange={e => setNombreNegocio(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Color representativo (Hex)</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="color"
                    value={colorMarca}
                    onChange={e => setColorMarca(e.target.value)}
                    style={{ width: 44, height: 38, padding: 2, cursor: 'pointer', borderRadius: 4 }}
                  />
                  <input
                    type="text"
                    value={colorMarca}
                    onChange={e => setColorMarca(e.target.value)}
                    style={{ flex: 1 }}
                  />
                </div>
              </div>
              <button type="submit" className="btn" disabled={savingBranding} style={{ width: '100%', marginTop: 14 }}>
                {savingBranding ? 'Guardando marca...' : 'Actualizar Marca'}
              </button>
            </form>
          </div>

          {/* F-03: Cartel QR Mostrador */}
          {posterInfo && (
            <div className="form-card" style={{ background: '#F8FAFC', border: '1px dashed var(--line)' }}>
              <h3 style={{ margin: '0 0 8px' }}>Cartel QR para Mostrador (F-03)</h3>
              <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14 }}>
                Colocá este código QR en tu fila o mostrador para que los clientes escaneen y manden a imprimir desde su celular al instante.
              </p>
              <div style={{ textAlign: 'center', background: '#fff', padding: 16, borderRadius: 8, border: '1px solid var(--line)', marginBottom: 14 }}>
                <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>{posterInfo.nombre_negocio}</div>
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(posterInfo.url_pedido)}`}
                  alt="QR Mostrador"
                  style={{ width: 160, height: 160, margin: '0 auto', display: 'block' }}
                />
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 8 }}>{posterInfo.url_pedido}</div>
              </div>
              <button className="btn stamp" onClick={imprimirPoster} style={{ width: '100%' }}>
                🖨️ Imprimir Cartel de Mostrador
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default ConfiguracionNegocio;

