import { useState, useEffect } from 'react';
import { apiFetch, getApiUrl } from '../utils';
import { useAuth } from '../context/AuthContext';
import CobrosEditor from './shared/CobrosEditor';
import SucursalesEditor from './shared/SucursalesEditor';
import OperadoresEditor from './shared/OperadoresEditor';

function ConfiguracionNegocio() {
  const { user } = useAuth();
  const esAdmin = user?.rol === 'admin';
  const [subTab, setSubTab] = useState('cobros'); // cobros | tarifas | sucursales | equipo | marca
  const [loading, setLoading] = useState(true);
  const [savingPrecios, setSavingPrecios] = useState(false);
  const [preciosFeedback, setPreciosFeedback] = useState(null);
  const [savingBranding, setSavingBranding] = useState(false);
  const [savingCobros, setSavingCobros] = useState(false);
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

  // Branding y Perfil
  const [nombreNegocio, setNombreNegocio] = useState('');
  const [colorMarca, setColorMarca] = useState('#2563eb');
  const [logoUrl, setLogoUrl] = useState('');
  const [whatsappContacto, setWhatsappContacto] = useState('');
  const [horarioAtencion, setHorarioAtencion] = useState('');
  const [mensajeBienvenida, setMensajeBienvenida] = useState('');

  // Cobros y Alias
  const [cobrosConfig, setCobrosConfig] = useState(null);

  // Sucursales y Equipo
  const [sucursalesLista, setSucursalesLista] = useState([]);
  const [maxSucursales, setMaxSucursales] = useState(null);
  const [operadoresLista, setOperadoresLista] = useState([]);
  const [maxOperadores, setMaxOperadores] = useState(null);

  // Campos personalizados por documento
  const [camposPersonalizados, setCamposPersonalizados] = useState([]);
  const [savingCampos, setSavingCampos] = useState(false);

  // Póster QR
  const [posterInfo, setPosterInfo] = useState(null);

  const notifyOk = (texto) => {
    setMsg(texto);
    setTimeout(() => setMsg(null), 3500);
  };

  const fetchData = async () => {
    try {
      setLoading(true);
      const reqs = [
        apiFetch('/api/tenant/info'),
        apiFetch('/api/tenant/poster'),
        apiFetch('/api/tenant/cobros'),
        apiFetch('/api/tenant/sucursales'),
      ];
      if (esAdmin) {
        reqs.push(apiFetch('/api/tenant/operadores'));
      }
      const [resInfo, resPoster, resCobros, resSucs, resOps] = await Promise.all(reqs);

      const data = resInfo.ok ? await resInfo.json() : null;
      if (data) {
        setNombreNegocio(data.nombre_negocio || '');
        setColorMarca(data.color_marca || '#2563eb');
        setLogoUrl(data.logo_url || '');
        setWhatsappContacto(data.whatsapp_contacto || '');
        setHorarioAtencion(data.horario_atencion || '');
        setMensajeBienvenida(data.mensaje_bienvenida || '');
        setCamposPersonalizados(Array.isArray(data.campos_personalizados) ? data.campos_personalizados : []);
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

      if (resPoster.ok) setPosterInfo(await resPoster.json());
      if (resCobros.ok) setCobrosConfig(await resCobros.json());
      if (resSucs.ok) {
        const sd = await resSucs.json();
        setSucursalesLista(sd.sucursales || []);
        setMaxSucursales(sd.max_sucursales ?? null);
      }
      if (resOps?.ok) {
        const od = await resOps.json();
        setOperadoresLista(od.operadores || []);
        setMaxOperadores(od.max_operadores ?? null);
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
    setPreciosFeedback(null);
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let errTxt = 'Error al guardar precios';
        if (typeof data.detail === 'string') errTxt = data.detail;
        else if (Array.isArray(data.detail)) errTxt = data.detail.map(d => d.msg).join(', ');
        throw new Error(errTxt);
      }
      setMsg('Precios actualizados con éxito.');
      setPreciosFeedback({ ok: true, text: 'Tarifas guardadas con éxito.' });
      setTimeout(() => {
        setMsg(null);
        setPreciosFeedback(null);
      }, 3500);
    } catch (err) {
      setError(err.message);
      setPreciosFeedback({ ok: false, text: err.message });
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
          color_marca: colorMarca,
          logo_url: logoUrl,
          whatsapp_contacto: whatsappContacto,
          horario_atencion: horarioAtencion,
          mensaje_bienvenida: mensajeBienvenida,
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Error al guardar personalización');
      notifyOk('Perfil y diseño actualizados con éxito.');
      if (colorMarca) {
        document.documentElement.style.setProperty('--stamp', colorMarca);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingPrecios(false);
      setSavingBranding(false);
    }
  };

  const handleSaveCobros = async (payload) => {
    setSavingCobros(true);
    setMsg(null);
    setError(null);
    try {
      const res = await apiFetch('/api/tenant/cobros', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'No se pudo guardar la configuración de cobros.');
      setCobrosConfig(data);
      notifyOk('Modalidad de cobro y alias actualizados.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingCobros(false);
    }
  };

  const handleCreateSucursal = async (payload) => {
    setError(null);
    const res = await apiFetch('/api/tenant/sucursales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.detail || 'No se pudo crear la sucursal.');
      throw new Error(data.detail || 'Error');
    }
    setSucursalesLista((prev) => [...prev, data]);
    notifyOk('Sucursal creada.');
  };

  const handleUpdateSucursal = async (id, payload) => {
    setError(null);
    const res = await apiFetch(`/api/tenant/sucursales/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.detail || 'No se pudo actualizar la sucursal.');
      throw new Error(data.detail || 'Error');
    }
    setSucursalesLista((prev) => prev.map((s) => (s.id === id ? data : s)));
    notifyOk('Sucursal actualizada.');
  };

  const handleCreateOperador = async (payload) => {
    setError(null);
    const res = await apiFetch('/api/tenant/operadores', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.detail || 'No se pudo crear el integrante.');
      throw new Error(data.detail || 'Error');
    }
    if (data.operador) {
      setOperadoresLista((prev) => [...prev, data.operador]);
    }
    notifyOk('Integrante agregado.');
    return data;
  };

  const handleUpdateOperador = async (id, payload) => {
    setError(null);
    const res = await apiFetch(`/api/tenant/operadores/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.detail || 'No se pudo actualizar al integrante.');
      throw new Error(data.detail || 'Error');
    }
    setOperadoresLista((prev) => prev.map((o) => (o.id === id ? data : o)));
    notifyOk('Permisos actualizados.');
  };

  const handleResetLinkOperador = async (id) => {
    setError(null);
    const res = await apiFetch(`/api/tenant/operadores/${id}/enlace-reset`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.detail || 'No se pudo generar el enlace.');
      throw new Error(data.detail || 'Error');
    }
    notifyOk('Enlace de activación/recupero generado.');
    return data;
  };

  const agregarCampo = (plantilla = 'vacio') => {
    const uid = `campo_${Date.now().toString(36)}`;
    if (plantilla === 'papel') {
      setCamposPersonalizados(prev => [
        ...prev,
        {
          id: '',
          _uid: uid,
          nombre: 'Tipo de papel',
          tipo: 'select',
          modo_precio: 'por_pagina',
          precio: 0,
          obligatorio: false,
          obligatorio_si_color: true,
          activo: true,
          placeholder: '',
          opciones: [
            { valor: 'Común 75g', precio: 0 },
            { valor: 'Opalina 180g', precio: 80 },
            { valor: 'Papel Fotográfico', precio: 150 },
          ],
        },
      ]);
      return;
    }
    if (plantilla === 'foto') {
      setCamposPersonalizados(prev => [
        ...prev,
        {
          id: '',
          _uid: uid,
          nombre: 'Papel fotográfico',
          tipo: 'checkbox',
          modo_precio: 'por_pagina',
          precio: 150,
          obligatorio: false,
          obligatorio_si_color: true,
          activo: true,
          placeholder: '',
          opciones: [],
        },
      ]);
      return;
    }
    if (plantilla === 'anillado') {
      setCamposPersonalizados(prev => [
        ...prev,
        {
          id: '',
          _uid: uid,
          nombre: 'Anillado',
          tipo: 'checkbox',
          modo_precio: 'por_copia',
          precio: 800,
          obligatorio: false,
          obligatorio_si_color: true,
          activo: true,
          placeholder: '',
          opciones: [],
        },
      ]);
      return;
    }
    setCamposPersonalizados(prev => [
      ...prev,
      {
        id: '',
        _uid: uid,
        nombre: '',
        tipo: 'select',
        modo_precio: 'por_pagina',
        precio: 0,
        obligatorio: false,
        activo: true,
        placeholder: '',
        opciones: [{ valor: 'Estándar', precio: 0 }],
      },
    ]);
  };

  const updateCampo = (idx, patch) => {
    setCamposPersonalizados(prev => prev.map((c, i) => {
      if (i !== idx) return c;
      const updated = { ...c, ...patch };
      if (patch.tipo === 'select' && (!updated.opciones || updated.opciones.length === 0)) {
        updated.opciones = [{ valor: 'Opción 1', precio: 0 }];
      }
      if (patch.modo_precio === 'multiplicador') {
        if (updated.tipo !== 'select' && (!updated.precio || Number(updated.precio) === 0)) {
          updated.precio = 1.5;
        }
        if (updated.tipo === 'select') {
          updated.opciones = (updated.opciones || []).map(o => ({
            ...o,
            precio: Number(o.precio) >= 0.1 && Number(o.precio) <= 20 ? o.precio : 1.0,
          }));
        }
      }
      return updated;
    }));
  };

  const moverCampo = (idx, delta) => {
    setCamposPersonalizados(prev => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const eliminarCampo = (idx) => {
    setCamposPersonalizados(prev => prev.filter((_, i) => i !== idx));
  };

  const addOpcionCampo = (idx) => {
    setCamposPersonalizados(prev => prev.map((c, i) => {
      if (i !== idx) return c;
      const defPrecio = c.modo_precio === 'multiplicador' ? 1.0 : 0;
      return { ...c, opciones: [...(c.opciones || []), { valor: '', precio: defPrecio }] };
    }));
  };

  const updateOpcionCampo = (idx, opIdx, patch) => {
    setCamposPersonalizados(prev => prev.map((c, i) => {
      if (i !== idx) return c;
      return {
        ...c,
        opciones: (c.opciones || []).map((o, j) => (j === opIdx ? { ...o, ...patch } : o)),
      };
    }));
  };

  const removeOpcionCampo = (idx, opIdx) => {
    setCamposPersonalizados(prev => prev.map((c, i) => {
      if (i !== idx) return c;
      return { ...c, opciones: (c.opciones || []).filter((_, j) => j !== opIdx) };
    }));
  };

  const handleSaveCampos = async (e) => {
    e.preventDefault();
    setSavingCampos(true);
    setMsg(null);
    setError(null);
    try {
      const payloadCampos = camposPersonalizados.map(c => ({
        id: c.id || null,
        nombre: (c.nombre || '').trim(),
        tipo: c.tipo || 'select',
        modo_precio: c.modo_precio || 'por_pagina',
        precio: parseFloat(c.precio) || 0,
        obligatorio: Boolean(c.obligatorio),
        obligatorio_si_color: Boolean(c.obligatorio_si_color),
        activo: c.activo !== false,
        placeholder: c.placeholder || '',
        opciones: c.tipo === 'select'
          ? (c.opciones || []).map(o => ({
              valor: (o.valor || '').trim(),
              precio: parseFloat(o.precio) || 0,
            }))
          : [],
      }));

      const res = await apiFetch('/api/tenant/campos-personalizados', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campos: payloadCampos }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let errTxt = 'Error al guardar campos personalizados';
        if (typeof data.detail === 'string') errTxt = data.detail;
        else if (Array.isArray(data.detail)) errTxt = data.detail.map(d => d.msg).join(', ');
        throw new Error(errTxt);
      }
      setCamposPersonalizados(data.campos_personalizados || []);
      setMsg('Campos personalizados actualizados con éxito.');
      setTimeout(() => setMsg(null), 3500);
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingCampos(false);
    }
  };

  const imprimirPoster = () => {
    if (!posterInfo) return;
    const rawQr = getApiUrl('/api/tenant/poster-qr.svg');
    const qrUrl = rawQr.startsWith('http') ? rawQr : `${window.location.origin}${rawQr}`;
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
    <div style={{ maxWidth: 880, margin: '0 auto' }}>
      <h2 className="section" style={{ marginTop: 0 }}>Configuración del Negocio</h2>

      <div className="tabs" style={{ marginBottom: 18, overflowX: 'auto', display: 'flex', gap: 6 }}>
        <button type="button" className={subTab === 'cobros' ? 'active' : ''} onClick={() => setSubTab('cobros')}>
          💳 Cobros y Alias
        </button>
        <button type="button" className={subTab === 'tarifas' ? 'active' : ''} onClick={() => setSubTab('tarifas')}>
          💲 Tarifas y Campos
        </button>
        <button type="button" className={subTab === 'sucursales' ? 'active' : ''} onClick={() => setSubTab('sucursales')}>
          🏪 Sucursales ({sucursalesLista.length})
        </button>
        <button type="button" className={subTab === 'equipo' ? 'active' : ''} onClick={() => setSubTab('equipo')}>
          👥 Equipo {esAdmin ? `(${operadoresLista.length})` : ''}
        </button>
        <button type="button" className={subTab === 'marca' ? 'active' : ''} onClick={() => setSubTab('marca')}>
          🎨 Marca, Horarios y QR
        </button>
      </div>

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

      {subTab === 'cobros' && (
        <div className="form-card">
          <h3 style={{ margin: '0 0 8px' }}>Cobros por Transferencia y Alias</h3>
          <p className="hint" style={{ marginTop: 0, marginBottom: 16 }}>
            Configurá uno o varios alias / CBU / CVU que el cliente verá con el monto exacto apenas envíe su pedido.
          </p>
          <CobrosEditor
            cobros={cobrosConfig}
            sucursales={sucursalesLista}
            saving={savingCobros}
            onSave={handleSaveCobros}
          />
        </div>
      )}

      {subTab === 'sucursales' && (
        <div className="form-card">
          <SucursalesEditor
            sucursales={sucursalesLista}
            maxSucursales={maxSucursales}
            onCreate={handleCreateSucursal}
            onUpdate={handleUpdateSucursal}
          />
        </div>
      )}

      {subTab === 'equipo' && (
        <div className="form-card">
          <OperadoresEditor
            operadores={operadoresLista}
            maxOperadores={maxOperadores}
            canEdit={esAdmin}
            onCreate={handleCreateOperador}
            onUpdate={handleUpdateOperador}
            onResetLink={handleResetLinkOperador}
          />
        </div>
      )}

      {subTab === 'marca' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20 }}>
          <div className="form-card">
            <h3 style={{ margin: '0 0 14px' }}>Perfil Operativo e Identidad de Marca</h3>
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
              <div className="field">
                <label>URL de logo (opcional)</label>
                <input
                  type="url"
                  placeholder="https://..."
                  value={logoUrl}
                  onChange={e => setLogoUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label>WhatsApp de contacto (para consultas / comprobantes)</label>
                <input
                  type="text"
                  placeholder="+54 9 11 1234-5678"
                  value={whatsappContacto}
                  onChange={e => setWhatsappContacto(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Horario de atención</label>
                <input
                  type="text"
                  placeholder="Ej: Lun a Vie 9 a 19hs · Sáb 9 a 13hs"
                  value={horarioAtencion}
                  onChange={e => setHorarioAtencion(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Mensaje de bienvenida al cliente</label>
                <textarea
                  rows={2}
                  maxLength={280}
                  placeholder="Ej: Pedidos antes de las 17hs se retiran en el día."
                  value={mensajeBienvenida}
                  onChange={e => setMensajeBienvenida(e.target.value)}
                />
              </div>
              <button type="submit" className="btn primary" disabled={savingBranding} style={{ width: '100%', marginTop: 10 }}>
                {savingBranding ? 'Guardando perfil...' : 'Guardar Perfil y Marca'}
              </button>
            </form>
          </div>

          {posterInfo && (
            <div className="form-card" style={{ background: '#F8FAFC', border: '1px dashed var(--line)' }}>
              <h3 style={{ margin: '0 0 8px' }}>Cartel QR para Mostrador (local SVG)</h3>
              <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14 }}>
                Colocá este código QR en tu fila o mostrador para que los clientes escaneen y manden a imprimir desde su celular al instante.
              </p>
              <div style={{ textAlign: 'center', background: '#fff', padding: 16, borderRadius: 8, border: '1px solid var(--line)', marginBottom: 14 }}>
                <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>{posterInfo.nombre_negocio}</div>
                <img
                  src={getApiUrl('/api/tenant/poster-qr.svg')}
                  alt="QR Mostrador"
                  style={{ width: 170, height: 170, margin: '0 auto', display: 'block' }}
                />
                <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 8 }}>{posterInfo.url_pedido}</div>
              </div>
              <button type="button" className="btn stamp" onClick={imprimirPoster} style={{ width: '100%' }}>
                🖨️ Imprimir Cartel de Mostrador
              </button>
            </div>
          )}
        </div>
      )}

      {subTab === 'tarifas' && (
        <>
          <div className="form-card">
            <h3 style={{ margin: '0 0 14px' }}>Tarifas de Impresión</h3>
            <form onSubmit={handleSavePrecios}>
            <div className="grid2">
              <div className="field">
                <label>Pág. B/N ($)</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  required
                  value={precioBn}
                  onChange={e => setPrecioBn(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Pág. Color ($)</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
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
                  step="any"
                  min="0.5"
                  max="10"
                  required
                  value={recargoA3}
                  onChange={e => setRecargoA3(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Recargo Oficio (multiplicador)</label>
                <input
                  type="number"
                  step="any"
                  min="0.5"
                  max="10"
                  required
                  value={recargoOficio}
                  onChange={e => setRecargoOficio(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label>Descuento doble faz (multiplicador, ej: 0.90 = 10% dto, 1 = sin dto)</label>
              <input
                type="number"
                step="any"
                min="0.1"
                max="2"
                required
                value={descuentoDobleFaz}
                onChange={e => setDescuentoDobleFaz(e.target.value)}
              />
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

            {preciosFeedback && (
              <div style={{
                marginTop: 10,
                padding: '8px 12px',
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 600,
                background: preciosFeedback.ok ? '#DCFCE7' : '#FEE2E2',
                color: preciosFeedback.ok ? '#166534' : '#991B1B',
                border: `1px solid ${preciosFeedback.ok ? '#86EFAC' : '#FCA5A5'}`
              }}>
                {preciosFeedback.ok ? '✓ ' : '⚠️ '}{preciosFeedback.text}
              </div>
            )}

            <button type="submit" className="btn primary" disabled={savingPrecios} style={{ width: '100%', marginTop: 14 }}>
              {savingPrecios ? 'Guardando tarifas...' : 'Guardar Tarifas'}
            </button>
            </form>
          </div>

          {/* Campos personalizados para documentos */}
      <div className="form-card" style={{ marginTop: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
          <div>
            <h3 style={{ margin: '0 0 4px' }}>Campos personalizados para documentos</h3>
            <p className="hint" style={{ margin: 0 }}>
              Creá opciones propias (por ejemplo <b>Papel fotográfico</b>, <b>Tipo de papel</b> o <b>Anillado</b>) para que tus clientes las elijan por archivo con su precio automático.
            </p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn" style={{ fontSize: 12, padding: '6px 10px', minHeight: 32 }} onClick={() => agregarCampo('papel')}>
              + Tipo de papel
            </button>
            <button type="button" className="btn" style={{ fontSize: 12, padding: '6px 10px', minHeight: 32 }} onClick={() => agregarCampo('foto')}>
              + Papel fotográfico
            </button>
            <button type="button" className="btn" style={{ fontSize: 12, padding: '6px 10px', minHeight: 32 }} onClick={() => agregarCampo('anillado')}>
              + Anillado
            </button>
            <button type="button" className="btn primary" style={{ fontSize: 12, padding: '6px 12px', minHeight: 32 }} onClick={() => agregarCampo('vacio')}>
              + Nuevo campo
            </button>
          </div>
        </div>

        <form onSubmit={handleSaveCampos}>
          {camposPersonalizados.length === 0 ? (
            <div style={{ padding: 20, textAlign: 'center', background: 'var(--paper-dim)', borderRadius: 8, border: '1px dashed var(--line)', fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 14 }}>
              Todavía no creaste campos personalizados. Usá los botones de arriba para sumar uno en segundos.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 16 }}>
              {camposPersonalizados.map((campo, idx) => (
                <div
                  key={campo._uid || campo.id || idx}
                  style={{
                    background: '#fff',
                    border: '1px solid var(--line)',
                    borderRadius: 10,
                    padding: 16,
                    opacity: campo.activo === false ? 0.65 : 1,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                    <strong style={{ fontSize: 14 }}>
                      #{idx + 1} · {campo.nombre || 'Campo sin nombre'}
                    </strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, margin: 0, textTransform: 'none', fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={campo.activo !== false}
                          onChange={e => updateCampo(idx, { activo: e.target.checked })}
                        />
                        <span>Visible</span>
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, margin: 0, textTransform: 'none', fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(campo.obligatorio)}
                          onChange={e => updateCampo(idx, { obligatorio: e.target.checked })}
                        />
                        <span>Obligatorio</span>
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, margin: 0, textTransform: 'none', fontSize: 12.5, cursor: 'pointer' }} title="Exigir este campo únicamente cuando el cliente elige impresión a Color">
                        <input
                          type="checkbox"
                          checked={Boolean(campo.obligatorio_si_color)}
                          onChange={e => updateCampo(idx, { obligatorio_si_color: e.target.checked })}
                        />
                        <span>Obligatorio si es Color</span>
                      </label>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 8px', minHeight: 28, fontSize: 12 }}
                        onClick={() => moverCampo(idx, -1)}
                        disabled={idx === 0}
                        title="Subir"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 8px', minHeight: 28, fontSize: 12 }}
                        onClick={() => moverCampo(idx, 1)}
                        disabled={idx === camposPersonalizados.length - 1}
                        title="Bajar"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 9px', minHeight: 28, fontSize: 12, borderColor: '#FCA5A5', color: '#B91C1C' }}
                        onClick={() => eliminarCampo(idx)}
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>

                  <div className="grid2">
                    <div className="field" style={{ marginBottom: 10 }}>
                      <label>Nombre del campo</label>
                      <input
                        type="text"
                        required
                        maxLength={60}
                        placeholder="Ej: Papel fotográfico o Terminación"
                        value={campo.nombre || ''}
                        onChange={e => updateCampo(idx, { nombre: e.target.value })}
                      />
                    </div>
                    <div className="grid2" style={{ gap: 10 }}>
                      <div className="field" style={{ marginBottom: 10 }}>
                        <label>Tipo</label>
                        <select
                          value={campo.tipo || 'select'}
                          onChange={e => updateCampo(idx, { tipo: e.target.value })}
                        >
                          <option value="select">Lista de opciones</option>
                          <option value="checkbox">Casilla (Sí / No)</option>
                          <option value="text">Texto libre</option>
                        </select>
                      </div>
                      <div className="field" style={{ marginBottom: 10 }}>
                        <label>Regla de precio</label>
                        <select
                          value={campo.modo_precio || 'por_pagina'}
                          onChange={e => updateCampo(idx, { modo_precio: e.target.value })}
                        >
                          <option value="sin_cargo">Sin cargo extra</option>
                          <option value="por_pagina">+$ por página</option>
                          <option value="por_copia">+$ por copia</option>
                          <option value="por_archivo">+$ fijo por archivo</option>
                          <option value="multiplicador">Multiplicador (ej: 1.5x)</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {campo.tipo === 'select' ? (
                    <div style={{ marginTop: 6, padding: 12, background: 'var(--paper)', borderRadius: 8, border: '1px solid var(--line)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-dim)', textTransform: 'uppercase' }}>
                          Opciones y precio
                        </span>
                        <button
                          type="button"
                          className="btn"
                          style={{ fontSize: 12, padding: '4px 10px', minHeight: 28 }}
                          onClick={() => addOpcionCampo(idx)}
                        >
                          + Agregar opción
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {(campo.opciones || []).map((op, opIdx) => (
                          <div key={opIdx} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <input
                              type="text"
                              required
                              maxLength={60}
                              placeholder="Nombre de opción (ej: Papel Fotográfico)"
                              value={op.valor || ''}
                              onChange={e => updateOpcionCampo(idx, opIdx, { valor: e.target.value })}
                              style={{ flex: 2, padding: '8px 10px', fontSize: 13.5 }}
                            />
                            {campo.modo_precio !== 'sin_cargo' && (
                              <input
                                type="number"
                                step={campo.modo_precio === 'multiplicador' ? '0.05' : '1'}
                                min={campo.modo_precio === 'multiplicador' ? '0.1' : '0'}
                                max={campo.modo_precio === 'multiplicador' ? '20' : '1000000'}
                                required
                                placeholder={campo.modo_precio === 'multiplicador' ? '1.5' : '0'}
                                value={op.precio ?? 0}
                                onChange={e => updateOpcionCampo(idx, opIdx, { precio: e.target.value })}
                                style={{ flex: 1, maxWidth: 130, padding: '8px 10px', fontSize: 13.5 }}
                                title={campo.modo_precio === 'multiplicador' ? 'Multiplicador (1 = sin cambio)' : 'Recargo en pesos ($)'}
                              />
                            )}
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '4px 9px', minHeight: 34, fontSize: 12 }}
                              onClick={() => removeOpcionCampo(idx, opIdx)}
                              disabled={(campo.opciones || []).length <= 1}
                              title="Quitar opción"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="grid2" style={{ marginTop: 4 }}>
                      {campo.modo_precio !== 'sin_cargo' && (
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label>
                            {campo.modo_precio === 'multiplicador' ? 'Multiplicador (ej: 1.5)' : 'Recargo ($)'}
                          </label>
                          <input
                            type="number"
                            step={campo.modo_precio === 'multiplicador' ? '0.05' : '1'}
                            min={campo.modo_precio === 'multiplicador' ? '0.1' : '0'}
                            max={campo.modo_precio === 'multiplicador' ? '20' : '1000000'}
                            value={campo.precio ?? 0}
                            onChange={e => updateCampo(idx, { precio: e.target.value })}
                          />
                        </div>
                      )}
                      {campo.tipo === 'text' && (
                        <div className="field" style={{ marginBottom: 0 }}>
                          <label>Texto de ayuda (placeholder)</label>
                          <input
                            type="text"
                            maxLength={100}
                            placeholder="Ej: Indicá color de tapa o rango"
                            value={campo.placeholder || ''}
                            onChange={e => updateCampo(idx, { placeholder: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <button type="submit" className="btn primary" disabled={savingCampos} style={{ width: '100%' }}>
            {savingCampos ? 'Guardando campos personalizados...' : 'Guardar campos personalizados'}
          </button>
        </form>
      </div>
        </>
      )}
    </div>
  );
}

export default ConfiguracionNegocio;

