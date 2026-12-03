import { useState, useEffect, useRef } from 'react';
import { apiFetch, formatCargoRegla } from '../utils';
import { useAuth } from '../context/AuthContext';
import { Turnstile } from '@marsidev/react-turnstile';

async function estimarPaginasPdf(file) {
  if (!file.name.toLowerCase().endsWith('.pdf')) return 1;
  try {
    const headBuf = await file.slice(0, 80000).arrayBuffer();
    const headText = new TextDecoder('latin1').decode(headBuf);
    const mHead = headText.match(/\/Count\s+(\d+)/);
    if (mHead && parseInt(mHead[1], 10) > 0) return parseInt(mHead[1], 10);

    if (file.size > 80000) {
      const tailBuf = await file.slice(Math.max(0, file.size - 40000)).arrayBuffer();
      const tailText = new TextDecoder('latin1').decode(tailBuf);
      const mTail = tailText.match(/\/Count\s+(\d+)/);
      if (mTail && parseInt(mTail[1], 10) > 0) return parseInt(mTail[1], 10);
    }
    const pageMatches = headText.match(/\/Type\s*\/Page[^s]/g);
    if (pageMatches && pageMatches.length > 0) return pageMatches.length;
  } catch {
    // fallback
  }
  return 1;
}

function ClienteForm({ onConfirm }) {
  const { user, token } = useAuth();

  const [nombre, setNombre] = useState('');
  const [desc, setDesc] = useState('');
  
  // Archivos e ítems
  const [items, setItems] = useState([]); // [{ id, file, paginas, custom: false, cfg: { color, dobleFaz, tamano, copias, opciones }, subtotal: 0 }]
  const [globalCfg, setGlobalCfg] = useState({ color: false, dobleFaz: false, tamano: 'A4', copias: '1', opciones: {} });
  const [configIndividual, setConfigIndividual] = useState(false);
  const [camposExtra, setCamposExtra] = useState([]);
  const [limites, setLimites] = useState({
    max_archivos: 10,
    max_mb_archivo: 25,
    max_mb_pedido: 100,
    tipos: ['.pdf', '.png', '.jpg', '.jpeg']
  });

  const [sucursales, setSucursales] = useState([]);
  const [sucursalId, setSucursalId] = useState('');
  const [precios, setPrecios] = useState(null);
  const [tenantMeta, setTenantMeta] = useState(null);
  const [precioEstimado, setPrecioEstimado] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [tenantSuspendido, setTenantSuspendido] = useState(null);

  const fileInputRef = useRef(null);

  const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || '1x00000000000000000000AA';

  useEffect(() => {
    async function fetchTenantInfo() {
      try {
        const res = await apiFetch('/api/tenant/info');
        if (res.status === 503) {
          const errData = await res.json().catch(() => ({}));
          setTenantSuspendido(errData.detail?.mensaje || 'Este servicio está temporalmente suspendido.');
          return;
        }
        const data = await res.json();
        setTenantMeta(data);
        setSucursales(data.sucursales || []);
        if (data.sucursales && data.sucursales.length > 0) {
          setSucursalId(data.sucursales[0].id);
        }
        setPrecios(data.precios);
        if (data.limites) {
          setLimites(data.limites);
        }
        const activos = Array.isArray(data.campos_personalizados)
          ? data.campos_personalizados.filter(c => c.activo !== false)
          : [];
        setCamposExtra(activos);
        if (activos.length > 0) {
          const defaultsOp = {};
          activos.forEach(c => {
            if (c.tipo === 'select' && c.obligatorio && Array.isArray(c.opciones) && c.opciones.length > 0) {
              defaultsOp[c.id] = c.opciones[0].valor;
            }
          });
          if (Object.keys(defaultsOp).length > 0) {
            setGlobalCfg(prev => ({ ...prev, opciones: { ...defaultsOp, ...(prev.opciones || {}) } }));
          }
        }
      } catch (err) {
        console.error("Error fetching tenant info:", err);
      }
    }
    fetchTenantInfo();
  }, []);

  const cfgEfectiva = (it) => (configIndividual && it.custom ? it.cfg : globalCfg);

  const cotizarKey = JSON.stringify({
    items: items.map(it => ({ id: it.id, p: it.paginas, c: it.cfg, custom: it.custom })),
    g: globalCfg,
    ci: configIndividual
  });

  // Cotización en vivo debounced
  useEffect(() => {
    if (items.length === 0) {
      setPrecioEstimado(0);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const cotizarItems = items.map(it => {
          const c = configIndividual && it.custom ? it.cfg : globalCfg;
          const copiasNum = parseInt(c.copias, 10) || 1;
          return {
            color: Boolean(c.color),
            doble_faz: Boolean(c.dobleFaz),
            tamano: c.tamano || 'A4',
            copias: copiasNum,
            paginas: it.paginas || 1,
            opciones: c.opciones || {}
          };
        });

        const res = await apiFetch('/api/pedidos/cotizar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: cotizarItems })
        });

        if (res.ok) {
          const data = await res.json();
          setPrecioEstimado(data.total ?? data.precio_estimado ?? 0);
          if (data.items && Array.isArray(data.items)) {
            setItems(prev => prev.map((it, idx) => ({
              ...it,
              subtotal: data.items[idx]?.subtotal || 0
            })));
          }
        }
      } catch (err) {
        console.warn('Error al cotizar pedido:', err);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [cotizarKey, items.length]);

  const agregarArchivos = async (archivosNuevos) => {
    setErrorMessage(null);
    if (!archivosNuevos || archivosNuevos.length === 0) return;

    const lista = Array.from(archivosNuevos);
    const maxArchivos = limites.max_archivos || 10;
    const maxMbArchivo = limites.max_mb_archivo || 25;
    const maxMbPedido = limites.max_mb_pedido || 100;
    const tiposPermitidos = limites.tipos || ['.pdf', '.png', '.jpg', '.jpeg'];

    if (items.length + lista.length > maxArchivos) {
      setErrorMessage(`Máximo ${maxArchivos} archivos por pedido. Ya tenías ${items.length}.`);
      return;
    }

    let totalMbActual = items.reduce((acc, it) => acc + (it.file.size / (1024 * 1024)), 0);

    const paraAgregar = [];
    for (const f of lista) {
      const ext = '.' + f.name.split('.').pop().toLowerCase();
      if (ext === '.docx' || ext === '.doc') {
        setErrorMessage(`«${f.name}»: Por ahora convertilo a PDF antes de subirlo.`);
        return;
      }
      if (!tiposPermitidos.includes(ext)) {
        setErrorMessage(`«${f.name}» no es un tipo permitido. Subí PDF, PNG o JPG.`);
        return;
      }

      const mb = f.size / (1024 * 1024);
      if (mb > maxMbArchivo) {
        setErrorMessage(`«${f.name}» supera el máximo de ${maxMbArchivo} MB.`);
        return;
      }
      if (totalMbActual + mb > maxMbPedido) {
        setErrorMessage(`El pedido supera el máximo de ${maxMbPedido} MB en total. Dividilo en dos.`);
        return;
      }

      // Chequeo duplicados (mismo nombre y tamaño)
      const yaExiste = items.some(it => it.file.name === f.name && it.file.size === f.size);
      if (yaExiste) {
        continue;
      }

      totalMbActual += mb;
      const pags = await estimarPaginasPdf(f);

      paraAgregar.push({
        id: Math.random().toString(36).substring(2, 9),
        file: f,
        paginas: pags,
        custom: false,
        cfg: { ...globalCfg, opciones: { ...(globalCfg.opciones || {}) } },
        subtotal: 0
      });
    }

    if (paraAgregar.length > 0) {
      setItems(prev => [...prev, ...paraAgregar]);
    }
  };

  const eliminarArchivo = (id) => {
    setItems(prev => prev.filter(it => it.id !== id));
  };

  const updateItemCfg = (id, campo, valor) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it;
      const base = it.custom ? it.cfg : globalCfg;
      const nuevaCfg = { ...base, opciones: { ...(base.opciones || {}) }, [campo]: valor };
      return {
        ...it,
        custom: true,
        cfg: nuevaCfg
      };
    }));
  };

  const updateItemOpcion = (id, campoId, valor) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it;
      const base = it.custom ? it.cfg : globalCfg;
      return {
        ...it,
        custom: true,
        cfg: {
          ...base,
          opciones: { ...(base.opciones || {}), [campoId]: valor }
        }
      };
    }));
  };

  const updateGlobalCfg = (campo, valor) => {
    setGlobalCfg(prev => ({ ...prev, [campo]: valor }));
  };

  const updateGlobalOpcion = (campoId, valor) => {
    setGlobalCfg(prev => ({
      ...prev,
      opciones: { ...(prev.opciones || {}), [campoId]: valor }
    }));
  };

  const renderCamposExtra = (opcionesMap, onChangeOp, compact = false) => {
    if (!camposExtra || camposExtra.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: compact ? 8 : 10, alignItems: 'center', width: '100%', marginTop: compact ? 4 : 10 }}>
        {camposExtra.map(campo => {
          const valActual = opcionesMap?.[campo.id];
          if (campo.tipo === 'checkbox') {
            const badge = formatCargoRegla(campo.modo_precio, campo.precio);
            return (
              <label
                key={campo.id}
                className="chip-option"
                style={compact ? { fontSize: 12, padding: '4px 8px' } : undefined}
              >
                <input
                  type="checkbox"
                  checked={Boolean(valActual)}
                  onChange={e => onChangeOp(campo.id, e.target.checked)}
                />
                <span>
                  {campo.nombre}{campo.obligatorio ? ' *' : ''}
                  {badge ? ` (${badge})` : ''}
                </span>
              </label>
            );
          }

          if (campo.tipo === 'select') {
            return (
              <div key={campo.id} className="select-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: compact ? 11.5 : 12.5, color: 'var(--text-dim)', fontWeight: 600 }}>
                  {campo.nombre}{campo.obligatorio ? ' *' : ''}:
                </span>
                <select
                  aria-label={campo.nombre}
                  value={valActual ?? ''}
                  onChange={e => onChangeOp(campo.id, e.target.value)}
                  style={compact ? { fontSize: 12, padding: '4px 8px' } : undefined}
                >
                  {!campo.obligatorio && <option value="">Estándar / Ninguno</option>}
                  {(campo.opciones || []).map(op => {
                    const badge = formatCargoRegla(campo.modo_precio, op.precio);
                    return (
                      <option key={op.valor} value={op.valor}>
                        {op.valor}{badge ? ` (${badge})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            );
          }

          const badgeTxt = formatCargoRegla(campo.modo_precio, campo.precio);
          return (
            <div key={campo.id} style={{ display: 'flex', alignItems: 'center', gap: 6, flex: compact ? '1 1 180px' : '1 1 220px' }}>
              <span style={{ fontSize: compact ? 11.5 : 12.5, color: 'var(--text-dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {campo.nombre}{campo.obligatorio ? ' *' : ''}{badgeTxt ? ` (${badgeTxt})` : ''}:
              </span>
              <input
                type="text"
                maxLength={120}
                placeholder={campo.placeholder || 'Ingresá detalle...'}
                value={valActual ?? ''}
                onChange={e => onChangeOp(campo.id, e.target.value)}
                style={compact ? { fontSize: 12, padding: '4px 8px' } : { fontSize: 13.5, padding: '7px 10px' }}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const totalMb = items.reduce((acc, it) => acc + (it.file.size / (1024 * 1024)), 0);
  const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  const handleSubmit = async () => {
    setErrorMessage(null);

    if (items.length === 0) {
      setErrorMessage('Por favor seleccioná al menos un archivo (PDF, JPG o PNG) para continuar.');
      return;
    }
    if (!sucursalId) {
      setErrorMessage('Seleccioná una sucursal para el retiro.');
      return;
    }
    if (!user && !turnstileToken) {
      setErrorMessage('Por favor completá la verificación de seguridad anti-bot.');
      return;
    }

    for (const it of items) {
      const c = cfgEfectiva(it);
      const ops = c.opciones || {};
      for (const campo of camposExtra) {
        if (!campo.obligatorio) continue;
        const val = ops[campo.id];
        const vacio = campo.tipo === 'checkbox' ? !val : !String(val || '').trim();
        if (vacio) {
          setErrorMessage(`Completá el campo obligatorio «${campo.nombre}»${configIndividual ? ` en ${it.file.name}` : ''}.`);
          return;
        }
      }
    }

    setIsSubmitting(true);

    const formData = new FormData();
    items.forEach(it => {
      formData.append('archivos', it.file);
    });

    const itemsPayload = items.map(it => {
      const c = cfgEfectiva(it);
      return {
        color: Boolean(c.color),
        doble_faz: Boolean(c.dobleFaz),
        tamano: c.tamano || 'A4',
        copias: parseInt(c.copias, 10) || 1,
        opciones: c.opciones || {}
      };
    });
    formData.append('items', JSON.stringify(itemsPayload));

    formData.append('sucursal_id', sucursalId);
    formData.append('desc', desc);

    // Campos globales de compatibilidad
    formData.append('color', globalCfg.color);
    formData.append('doble_faz', globalCfg.dobleFaz);
    formData.append('tamano', globalCfg.tamano);
    formData.append('copias', parseInt(globalCfg.copias, 10) || 1);

    if (!user) {
      formData.append('nombre', nombre.trim() || 'Cliente');
      formData.append('contacto', '');
      formData.append('turnstile_token', turnstileToken);
    }

    const endpoint = user ? '/api/pedidos/registrado' : '/api/pedidos/invitado';
    const headers = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers,
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let msg = 'Error al enviar el pedido.';
        if (typeof data.detail === 'string') msg = data.detail;
        else if (Array.isArray(data.detail)) msg = data.detail.map(d => d.msg).join(', ');
        throw new Error(msg);
      }
      onConfirm(data);
    } catch (err) {
      setErrorMessage(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (tenantSuspendido) {
    return (
      <div className="card" style={{ maxWidth: 500, margin: '40px auto', textAlign: 'center', padding: 32 }}>
        <div style={{ fontSize: 40, marginBottom: 16 }}>⚠️</div>
        <h2>Servicio temporalmente suspendido</h2>
        <p style={{ color: 'var(--text-dim)', lineHeight: 1.5, margin: '16px 0' }}>
          {tenantSuspendido}
        </p>
        <p style={{ fontSize: 13, color: 'var(--text-dim)' }}>
          Si sos el responsable de este comercio, por favor contactate con soporte.
        </p>
      </div>
    );
  }

  return (
    <div id="clienteForm">
      <h2 className="section">{user ? 'Subir nuevo trabajo' : 'Subí tu trabajo — sin registro'}</h2>
      
      {errorMessage && (
        <div style={{
          padding: '12px 16px',
          marginBottom: 16,
          background: '#FEE2E2',
          color: '#991B1B',
          borderRadius: 8,
          fontSize: 13.5,
          lineHeight: 1.4,
          border: '1px solid #FCA5A5'
        }}>
          ⚠️ {errorMessage}
        </div>
      )}

      <div className="form-card">
        {(tenantMeta?.mensaje_bienvenida || tenantMeta?.horario_atencion) && (
          <div style={{
            padding: '10px 14px',
            marginBottom: 16,
            background: 'var(--paper, #FBF9F4)',
            borderLeft: '3px solid var(--stamp, #B23A2E)',
            borderRadius: 6,
            fontSize: 13,
            color: 'var(--text)',
          }}>
            {tenantMeta.mensaje_bienvenida && <div style={{ fontWeight: 500 }}>{tenantMeta.mensaje_bienvenida}</div>}
            {tenantMeta.horario_atencion && (
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: tenantMeta.mensaje_bienvenida ? 4 : 0 }}>
                🕒 Horario de atención: {tenantMeta.horario_atencion}
              </div>
            )}
          </div>
        )}

        {sucursales.length > 1 && (
          <div className="field">
            <label htmlFor="select-sucursal">Sucursal de retiro</label>
            <select id="select-sucursal" value={sucursalId} onChange={e => setSucursalId(e.target.value)}>
              {sucursales.map(s => (
                <option key={s.id} value={s.id}>{s.nombre} - {s.direccion}</option>
              ))}
            </select>
          </div>
        )}

        {!user && (
          <div className="field">
            <label htmlFor="input-nombre">Tu nombre (para retirar en mostrador)</label>
            <input 
              id="input-nombre" 
              type="text" 
              placeholder="Ej: Juan Pérez" 
              value={nombre} 
              onChange={e => setNombre(e.target.value)} 
            />
          </div>
        )}

        {/* Zona de Dropzone */}
        <div className="field">
          <label>Archivos a imprimir (PDF, PNG o JPG)</label>
          <div
            className={`dropzone-box ${isDragging ? 'dragging' : ''}`}
            onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={e => {
              e.preventDefault();
              setIsDragging(false);
              agregarArchivos(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            style={{
              border: `2px dashed ${isDragging ? 'var(--primary, #2563eb)' : 'var(--line, #ccc)'}`,
              background: isDragging ? 'rgba(37, 99, 235, 0.05)' : 'var(--paper-dim, #f8f9fa)',
              borderRadius: 10,
              padding: '24px 16px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
          >
            <div style={{ fontSize: 28, marginBottom: 8 }}>⬆️</div>
            <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text)' }}>
              Arrastrá tus archivos o tocá para elegir
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>
              PDF, PNG o JPG · hasta {limites.max_archivos} archivos · {limites.max_mb_archivo} MB por archivo
            </div>
            <input 
              ref={fileInputRef}
              type="file" 
              accept=".pdf,.jpg,.jpeg,.png" 
              multiple 
              style={{ display: 'none' }}
              onChange={e => {
                agregarArchivos(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Lista de archivos subidos */}
        {items.length > 0 && (
          <div style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-dim)', marginBottom: 8, padding: '0 4px' }}>
              <span>{items.length} de {limites.max_archivos} archivos</span>
              <span>{totalMb.toFixed(1)} MB de {limites.max_mb_pedido} MB</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map(it => {
                const c = cfgEfectiva(it);
                return (
                  <div 
                    key={it.id}
                    style={{
                      border: '1px solid var(--line, #e5e7eb)',
                      borderRadius: 8,
                      padding: '10px 14px',
                      background: '#fff'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
                        <span style={{ fontSize: 16 }}>📄</span>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 13.5 }}>{it.file.name}</span>
                          <span style={{ fontSize: 12, color: 'var(--text-dim)', marginLeft: 8 }}>
                            {it.paginas} {it.paginas === 1 ? 'pág' : 'págs'} · {(it.file.size / (1024 * 1024)).toFixed(1)} MB
                          </span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {configIndividual && (
                          <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--stamp, #b23a2e)' }}>
                            {fmt(it.subtotal || 0)}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => eliminarArchivo(it.id)}
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#9CA3AF',
                            fontSize: 16,
                            padding: '2px 6px',
                            borderRadius: 4
                          }}
                          title="Quitar archivo"
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    {/* Opciones individuales si está activo */}
                    {configIndividual && (
                      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--line, #e5e7eb)', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                        <label className="chip-option" style={{ fontSize: 12, padding: '4px 8px' }}>
                          <input 
                            type="checkbox" 
                            checked={c.color} 
                            onChange={e => updateItemCfg(it.id, 'color', e.target.checked)} 
                          /> 
                          <span>Color</span>
                        </label>
                        <label className="chip-option" style={{ fontSize: 12, padding: '4px 8px' }}>
                          <input 
                            type="checkbox" 
                            checked={c.dobleFaz} 
                            onChange={e => updateItemCfg(it.id, 'dobleFaz', e.target.checked)} 
                          /> 
                          <span>Doble faz</span>
                        </label>
                        <select 
                          style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--line, #ccc)' }}
                          value={c.tamano} 
                          onChange={e => updateItemCfg(it.id, 'tamano', e.target.value)}
                        >
                          <option value="A4">A4</option>
                          {precios?.ofrece_a3 !== false && <option value="A3">A3</option>}
                          {precios?.ofrece_oficio !== false && <option value="Oficio">Oficio</option>}
                        </select>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                          <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>Copias:</span>
                          <input 
                            type="number" 
                            min="1" 
                            max="1000" 
                            value={c.copias}
                            onChange={e => updateItemCfg(it.id, 'copias', e.target.value)}
                            onBlur={() => {
                              if (!c.copias || parseInt(c.copias, 10) < 1) updateItemCfg(it.id, 'copias', '1');
                            }}
                            style={{ width: 50, fontSize: 12, padding: '3px 6px', textAlign: 'center' }}
                          />
                        </div>
                        {renderCamposExtra(c.opciones, (cid, val) => updateItemOpcion(it.id, cid, val), true)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Opciones globales */}
        <div className="field">
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Opciones de impresión {items.length > 1 && !configIndividual ? 'para todos los archivos' : ''}</span>
          </label>

          {!configIndividual && (
            <div className="toggle-row" style={{ marginTop: 6 }}>
              <label className="chip-option">
                <input 
                  type="checkbox" 
                  checked={globalCfg.color} 
                  onChange={e => updateGlobalCfg('color', e.target.checked)} 
                /> 
                <span>Color</span>
              </label>
              <label className="chip-option">
                <input 
                  type="checkbox" 
                  checked={globalCfg.dobleFaz} 
                  onChange={e => updateGlobalCfg('dobleFaz', e.target.checked)} 
                /> 
                <span>Doble faz</span>
              </label>
              <div className="select-chip">
                <select 
                  aria-label="Tamaño de papel"
                  value={globalCfg.tamano} 
                  onChange={e => updateGlobalCfg('tamano', e.target.value)}
                >
                  <option value="A4">Tamaño A4</option>
                  {precios?.ofrece_a3 !== false && <option value="A3">Tamaño A3</option>}
                  {precios?.ofrece_oficio !== false && <option value="Oficio">Tamaño Oficio</option>}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>Copias:</span>
                <input 
                  type="number" 
                  min="1" 
                  max="1000" 
                  value={globalCfg.copias} 
                  onChange={e => updateGlobalCfg('copias', e.target.value)}
                  onBlur={() => {
                    if (!globalCfg.copias || parseInt(globalCfg.copias, 10) < 1) updateGlobalCfg('copias', '1');
                  }}
                  style={{ width: 60, textAlign: 'center', padding: '6px 8px' }}
                />
              </div>
              {renderCamposExtra(globalCfg.opciones, updateGlobalOpcion, false)}
            </div>
          )}

          {items.length > 1 && (
            <div style={{ marginTop: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13.5, color: 'var(--text)' }}>
                <input 
                  type="checkbox" 
                  checked={configIndividual} 
                  onChange={e => setConfigIndividual(e.target.checked)} 
                />
                <span>Configurar cada archivo por separado</span>
              </label>
            </div>
          )}
        </div>

        <div className="field">
          <label htmlFor="input-desc">Instrucciones o detalles de impresión</label>
          <textarea 
            id="input-desc" 
            placeholder="Ej: Anillado azul, tapas transparentes, papel común" 
            value={desc} 
            onChange={e => setDesc(e.target.value)} 
          />
        </div>

        <div className="price-line">
          <span>Precio estimado</span>
          <span className="amt">{items.length > 0 ? `≈ ${fmt(precioEstimado)}` : fmt(0)}</span>
        </div>
        <p className="hint">
          {tenantMeta?.politica_pago === 'transferencia_obligatoria'
            ? `Al confirmar te mostraremos el monto (${tenantMeta.porcentaje_sena || 100}%) y los alias para transferir y adjuntar el comprobante.`
            : tenantMeta?.politica_pago === 'transferencia_opcional'
            ? 'Podés pagar por transferencia (te daremos los alias al confirmar) o presencialmente al retirar.'
            : 'Se abona al retirar en el local. El cálculo es exacto y automático.'}
        </p>

        {!user && (
          <div style={{ marginTop: 16 }}>
            <Turnstile siteKey={turnstileSiteKey} onSuccess={(t) => setTurnstileToken(t)} />
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          <button 
            className="btn stamp submit-btn" 
            onClick={handleSubmit} 
            disabled={isSubmitting || items.length === 0 || (!user && !turnstileToken)}
            style={{ width: '100%', padding: '12px 18px', fontSize: 16 }}
          >
            {isSubmitting ? 'Enviando pedido...' : `Confirmar pedido · ${fmt(precioEstimado)} →`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ClienteForm;
