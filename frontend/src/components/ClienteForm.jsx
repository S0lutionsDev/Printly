import { useState, useEffect, useRef } from 'react';
import { apiFetch, formatCargoRegla } from '../utils';
import { useAuth } from '../context/AuthContext';
import { Turnstile } from '@marsidev/react-turnstile';

function inferirTamanoDesdePuntos(wPt, hPt, precios) {
  const minPt = Math.min(wPt, hPt);
  const maxPt = Math.max(wPt, hPt);
  if (minPt < 100 || maxPt < 100) return null;

  // A3: 297 x 420 mm -> 841.89 x 1190.55 pt
  if (Math.abs(minPt - 842) <= 30 && Math.abs(maxPt - 1191) <= 35) {
    return precios?.ofrece_a3 !== false ? 'A3' : 'A4';
  }
  // Oficio / Legal: ~216 x 330..356 mm -> ~612 x 935..1008 pt
  if (Math.abs(minPt - 612) <= 25 && maxPt >= 910 && maxPt <= 1030) {
    return precios?.ofrece_oficio !== false ? 'Oficio' : 'A4';
  }
  // A4: 210 x 297 mm -> 595.28 x 841.89 pt (y Carta 612 x 792 pt -> A4)
  if ((Math.abs(minPt - 595) <= 30 && Math.abs(maxPt - 842) <= 35) ||
      (Math.abs(minPt - 612) <= 20 && Math.abs(maxPt - 792) <= 25)) {
    return 'A4';
  }
  return null;
}

async function detectarMetadataPdf(file, precios) {
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    return { paginas: 1, tamano: null, tamanoDetectado: false };
  }
  let paginas = 1;
  let tamano = null;
  let seguro = false;
  try {
    let headText = '';
    let tailText = '';
    if (file.size <= 400000) {
      const fullBuf = await file.arrayBuffer();
      headText = new TextDecoder('latin1').decode(fullBuf);
    } else {
      const headBuf = await file.slice(0, 200000).arrayBuffer();
      headText = new TextDecoder('latin1').decode(headBuf);
      const tailBuf = await file.slice(Math.max(0, file.size - 200000)).arrayBuffer();
      tailText = new TextDecoder('latin1').decode(tailBuf);
    }

    const combined = headText + '\n' + tailText;
    const countMatches = [...combined.matchAll(/\/Count\s+(\d+)/g)];
    let maxCount = 0;
    for (const m of countMatches) {
      const n = parseInt(m[1], 10);
      if (n > maxCount) maxCount = n;
    }
    if (maxCount > 0) {
      paginas = maxCount;
      seguro = true;
    } else {
      const pageMatches = combined.match(/\/Type\s*\/Page(?![a-zA-Z])/g);
      if (pageMatches && pageMatches.length > 0) {
        paginas = pageMatches.length;
        seguro = true;
      }
    }

    const boxRegex = /\/(?:CropBox|MediaBox)\s*\[\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\]/;
    const boxMatch = headText.match(boxRegex) || tailText.match(boxRegex);
    if (boxMatch) {
      const w = Math.abs(parseFloat(boxMatch[3]) - parseFloat(boxMatch[1]));
      const h = Math.abs(parseFloat(boxMatch[4]) - parseFloat(boxMatch[2]));
      tamano = inferirTamanoDesdePuntos(w, h, precios);
    }
  } catch {
    // fallback
  }

  // Si no se pudo leer con seguridad o dio 1 página (p. ej. PDF comprimido con ObjStm), consultar pypdf en el backend
  if (!seguro || paginas <= 1) {
    try {
      const fd = new FormData();
      fd.append('archivo', file);
      const res = await apiFetch('/api/pedidos/analizar-pdf', { method: 'POST', body: fd });
      if (res.ok) {
        const data = await res.json();
        if (data.paginas && data.paginas >= 1) paginas = data.paginas;
        if (data.tamano) {
          if (data.tamano === 'A3' && precios?.ofrece_a3 === false) tamano = 'A4';
          else if (data.tamano === 'Oficio' && precios?.ofrece_oficio === false) tamano = 'A4';
          else tamano = data.tamano;
        }
      }
    } catch {
      // mantener estimación local si falla
    }
  }

  return { paginas, tamano, tamanoDetectado: Boolean(tamano) };
}

function ClienteForm({ onConfirm }) {
  const { user, token, login } = useAuth();

  const [nombre, setNombre] = useState('');
  const [emailContacto, setEmailContacto] = useState('');
  const [telefonoContacto, setTelefonoContacto] = useState('');
  const [showInlineLogin, setShowInlineLogin] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [previewItem, setPreviewItem] = useState(null);
  const [usarLinkExterno, setUsarLinkExterno] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkPaginas, setLinkPaginas] = useState('1');
  const [linkCfg, setLinkCfg] = useState({ color: false, dobleFaz: false, tamano: 'A4', copias: '1', opciones: {} });
  const [linkSubtotal, setLinkSubtotal] = useState(0);
  const [desc, setDesc] = useState('');
  
  // Archivos e ítems
  const [items, setItems] = useState([]); // [{ id, file, paginas, cfg: { color, dobleFaz, tamano, copias, opciones }, subtotal: 0 }]
  const [expandedFileIds, setExpandedFileIds] = useState(() => new Set());
  const [defaultCfg, setDefaultCfg] = useState({ color: false, dobleFaz: false, tamano: 'A4', copias: '1', opciones: {} });
  const [appliedFlashId, setAppliedFlashId] = useState(null);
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
            setDefaultCfg(prev => ({ ...prev, opciones: { ...defaultsOp, ...(prev.opciones || {}) } }));
          }
        }
      } catch (err) {
        console.error("Error fetching tenant info:", err);
      }
    }
    fetchTenantInfo();
  }, []);

  const cfgEfectiva = (it) => it.cfg || defaultCfg;

  const hasLinkExterno = usarLinkExterno && linkUrl.trim().length > 0;

  const cotizarKey = JSON.stringify({
    items: items.map(it => ({ id: it.id, p: it.paginas, c: it.cfg })),
    link: hasLinkExterno ? { u: linkUrl.trim(), p: linkPaginas, c: linkCfg } : null
  });

  // Cotización en vivo debounced
  useEffect(() => {
    if (items.length === 0 && !hasLinkExterno) {
      setPrecioEstimado(0);
      setLinkSubtotal(0);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const cotizarItems = items.map(it => {
          const c = cfgEfectiva(it);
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

        if (hasLinkExterno) {
          cotizarItems.push({
            color: Boolean(linkCfg.color),
            doble_faz: Boolean(linkCfg.dobleFaz),
            tamano: linkCfg.tamano || 'A4',
            copias: parseInt(linkCfg.copias, 10) || 1,
            paginas: Math.max(1, parseInt(linkPaginas, 10) || 1),
            opciones: linkCfg.opciones || {}
          });
        }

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
            if (hasLinkExterno) {
              setLinkSubtotal(data.items[items.length]?.subtotal || 0);
            }
          }
        }
      } catch (err) {
        console.warn('Error al cotizar pedido:', err);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [cotizarKey, items.length, hasLinkExterno]);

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
        setErrorMessage(`«${f.name}» supera el máximo de ${maxMbArchivo} MB. Podés usar "Pegar link de Drive / WeTransfer" de abajo.`);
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
      const meta = await detectarMetadataPdf(f, precios);

      const baseCfg = items.length > 0 ? cfgEfectiva(items[items.length - 1]) : defaultCfg;
      const esImagen = f.type.startsWith('image/') || /\.(png|jpe?g)$/i.test(f.name);
      const previewUrl = URL.createObjectURL(f);
      paraAgregar.push({
        id: Math.random().toString(36).substring(2, 9),
        file: f,
        esImagen,
        previewUrl,
        paginas: meta.paginas,
        tamanoDetectado: meta.tamanoDetectado,
        cfg: {
          ...baseCfg,
          tamano: meta.tamano || baseCfg.tamano,
          opciones: { ...(baseCfg.opciones || {}) }
        },
        subtotal: 0
      });
    }

    if (paraAgregar.length > 0) {
      if (items.length === 0 && paraAgregar.length === 1) {
        setExpandedFileIds(new Set([paraAgregar[0].id]));
      }
      setItems(prev => [...prev, ...paraAgregar]);
    }
  };

  const eliminarArchivo = (id) => {
    setItems(prev => {
      const target = prev.find(it => it.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(it => it.id !== id);
    });
    setExpandedFileIds(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (previewItem?.id === id) setPreviewItem(null);
  };

  const toggleFileExpanded = (id) => {
    setExpandedFileIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resumenArchivoChips = (c) => {
    const chips = [
      c.color ? 'Color' : 'B/N',
      c.dobleFaz ? 'Doble faz' : 'Simple',
      c.tamano || 'A4',
      `${parseInt(c.copias, 10) || 1} ${(parseInt(c.copias, 10) || 1) === 1 ? 'copia' : 'copias'}`
    ];
    for (const campo of camposExtra) {
      const val = c.opciones?.[campo.id];
      if (campo.tipo === 'checkbox' && val === true) {
        chips.push(campo.etiqueta);
      } else if (campo.tipo === 'select' && val) {
        chips.push(`${campo.etiqueta}: ${val}`);
      } else if (campo.tipo === 'numero' && Number(val) > 0) {
        chips.push(`${campo.etiqueta}: ${val}`);
      }
    }
    return chips;
  };

  const handleInlineLogin = async (e) => {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const fd = new URLSearchParams();
      fd.append('username', loginEmail.trim());
      fd.append('password', loginPass);
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: fd
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let msg = 'Credenciales inválidas.';
        if (typeof data.detail === 'string') msg = data.detail;
        throw new Error(msg);
      }
      login(data.access_token);
      setShowInlineLogin(false);
      setLoginPass('');
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setLoggingIn(false);
    }
  };

  const updateItemCfg = (id, campo, valor) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it;
      const base = cfgEfectiva(it);
      return {
        ...it,
        cfg: { ...base, opciones: { ...(base.opciones || {}) }, [campo]: valor }
      };
    }));
  };

  const adjustItemCopias = (id, delta) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it;
      const base = cfgEfectiva(it);
      const actual = parseInt(base.copias, 10) || 1;
      const siguiente = Math.min(1000, Math.max(1, actual + delta));
      return {
        ...it,
        cfg: { ...base, opciones: { ...(base.opciones || {}) }, copias: String(siguiente) }
      };
    }));
  };

  const updateItemOpcion = (id, campoId, valor) => {
    setItems(prev => prev.map(it => {
      if (it.id !== id) return it;
      const base = cfgEfectiva(it);
      return {
        ...it,
        cfg: {
          ...base,
          opciones: { ...(base.opciones || {}), [campoId]: valor }
        }
      };
    }));
  };

  const aplicarATodos = (sourceId) => {
    const origen = items.find(it => it.id === sourceId);
    if (!origen) return;
    const base = cfgEfectiva(origen);
    setItems(prev => prev.map(it => ({
      ...it,
      cfg: { ...base, opciones: { ...(base.opciones || {}) } }
    })));
    setAppliedFlashId(sourceId);
    setTimeout(() => {
      setAppliedFlashId(curr => (curr === sourceId ? null : curr));
    }, 1500);
  };

  const renderCamposExtra = (opcionesMap, onChangeOp, compact = false, esColor = false) => {
    if (!camposExtra || camposExtra.length === 0) return null;
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: compact ? 8 : 10, alignItems: 'center', width: '100%', marginTop: compact ? 4 : 10 }}>
        {camposExtra.map(campo => {
          const valActual = opcionesMap?.[campo.id];
          const esOblig = Boolean(campo.obligatorio) || (esColor && Boolean(campo.obligatorio_si_color));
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
                  {campo.nombre}{esOblig ? ' *' : ''}
                  {badge ? ` (${badge})` : ''}
                </span>
              </label>
            );
          }

          if (campo.tipo === 'select') {
            const ops = campo.opciones || [];
            if (ops.length <= 5) {
              return (
                <div key={campo.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: compact ? 11.5 : 12.5, color: 'var(--text-dim)', fontWeight: 600 }}>
                    {campo.nombre}{esOblig ? ' *' : ''}:
                  </span>
                  {!esOblig && (
                    <button
                      type="button"
                      onClick={() => onChangeOp(campo.id, '')}
                      style={{
                        border: '1px solid var(--line, #d1d5db)',
                        borderRadius: 8,
                        padding: compact ? '4px 9px' : '5px 11px',
                        fontSize: compact ? 12 : 12.5,
                        fontWeight: !valActual ? 700 : 500,
                        cursor: 'pointer',
                        background: !valActual ? 'var(--stamp, #b23a2e)' : 'var(--paper, #f9fafb)',
                        color: !valActual ? '#fff' : 'var(--text-dim)'
                      }}
                    >
                      Estándar
                    </button>
                  )}
                  {ops.map(op => {
                    const activo = valActual === op.valor;
                    const badge = formatCargoRegla(campo.modo_precio, op.precio);
                    return (
                      <button
                        key={op.valor}
                        type="button"
                        onClick={() => onChangeOp(campo.id, activo && !esOblig ? '' : op.valor)}
                        style={{
                          border: `1px solid ${activo ? 'var(--stamp, #b23a2e)' : 'var(--line, #d1d5db)'}`,
                          borderRadius: 8,
                          padding: compact ? '4px 9px' : '5px 11px',
                          fontSize: compact ? 12 : 12.5,
                          fontWeight: activo ? 700 : 500,
                          cursor: 'pointer',
                          background: activo ? 'var(--stamp, #b23a2e)' : 'var(--paper, #f9fafb)',
                          color: activo ? '#fff' : 'var(--text)'
                        }}
                      >
                        {op.valor}{badge ? ` (${badge})` : ''}
                      </button>
                    );
                  })}
                </div>
              );
            }

            return (
              <div key={campo.id} className="select-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: compact ? 11.5 : 12.5, color: 'var(--text-dim)', fontWeight: 600 }}>
                  {campo.nombre}{esOblig ? ' *' : ''}:
                </span>
                <select
                  aria-label={campo.nombre}
                  value={valActual ?? ''}
                  onChange={e => onChangeOp(campo.id, e.target.value)}
                  style={compact ? { fontSize: 12, padding: '4px 8px', width: 'auto' } : { width: 'auto' }}
                >
                  {!esOblig && <option value="">Estándar / Ninguno</option>}
                  {esOblig && <option value="">Elegí una opción...</option>}
                  {ops.map(op => {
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
                {campo.nombre}{esOblig ? ' *' : ''}{badgeTxt ? ` (${badgeTxt})` : ''}:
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

  const tieneAnillado = (cfg) => {
    const ops = cfg?.opciones || {};
    return camposExtra.some(campo => {
      const val = ops[campo.id];
      if (!val) return false;
      const nom = (campo.nombre || '').toLowerCase();
      const valStr = String(val).toLowerCase();
      return nom.includes('anillad') || nom.includes('encuadern') || valStr.includes('anillad') || valStr.includes('encuadern');
    });
  };

  const calcularHojas = (paginas, cfg) => {
    const p = Math.max(1, parseInt(paginas, 10) || 1);
    const cop = Math.max(1, parseInt(cfg?.copias, 10) || 1);
    const porCopia = cfg?.dobleFaz ? Math.ceil(p / 2) : p;
    return porCopia * cop;
  };

  const handleSubmit = async () => {
    setErrorMessage(null);

    if (items.length === 0 && !hasLinkExterno) {
      setErrorMessage('Por favor seleccioná al menos un archivo o pegá un link de Drive / WeTransfer.');
      return;
    }
    if (hasLinkExterno && !/^https?:\/\//i.test(linkUrl.trim())) {
      setErrorMessage('El enlace externo debe comenzar con https:// o http://');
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
        const esOblig = Boolean(campo.obligatorio) || (Boolean(c.color) && Boolean(campo.obligatorio_si_color));
        if (!esOblig) continue;
        const val = ops[campo.id];
        const vacio = campo.tipo === 'checkbox' ? !val : !String(val || '').trim();
        if (vacio) {
          setErrorMessage(`Completá el campo obligatorio «${campo.nombre}»${items.length > 1 ? ` en ${it.file.name}` : ''}.`);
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

    // Campos globales de compatibilidad (toman la config del primer archivo o del link externo)
    const firstCfg = items.length > 0 ? cfgEfectiva(items[0]) : linkCfg;
    formData.append('color', firstCfg.color);
    formData.append('doble_faz', firstCfg.dobleFaz);
    formData.append('tamano', firstCfg.tamano);
    formData.append('copias', parseInt(firstCfg.copias, 10) || 1);

    if (hasLinkExterno) {
      formData.append('link_externo', linkUrl.trim());
      formData.append('link_paginas', String(Math.max(1, parseInt(linkPaginas, 10) || 1)));
      formData.append('link_cfg', JSON.stringify([{
        color: Boolean(linkCfg.color),
        doble_faz: Boolean(linkCfg.dobleFaz),
        tamano: linkCfg.tamano || 'A4',
        copias: parseInt(linkCfg.copias, 10) || 1,
        opciones: linkCfg.opciones || {}
      }]));
    }

    if (!user) {
      const contactoStr = [emailContacto.trim(), telefonoContacto.trim()].filter(Boolean).join(' · ').slice(0, 120);
      formData.append('nombre', nombre.trim() || 'Cliente');
      formData.append('contacto', contactoStr);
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

      <div className="order-workspace">
        {/* COLUMNA IZQUIERDA: Subida y configuración de archivos */}
        <div className="form-card" style={{ padding: 22 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#0f172a' }}>1. Cargá y configurá tus archivos</h3>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#64748b' }}>
                Elegí B/N o Color, Simple o Doble faz, tamaño y copias por archivo.
              </p>
            </div>
            {(items.length > 0 || hasLinkExterno) && (
              <span style={{ fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 999, background: '#eff6ff', color: '#1d4ed8' }}>
                {items.length + (hasLinkExterno ? 1 : 0)} {items.length + (hasLinkExterno ? 1 : 0) === 1 ? 'trabajo' : 'trabajos'}
              </span>
            )}
          </div>

          {/* Barra dividida: Dropzone + Google Drive */}
          <div className="field">
            <div className="upload-split">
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
                  border: `2px dashed ${isDragging ? 'var(--stamp, #2563eb)' : '#cbd5e1'}`,
                  background: isDragging ? 'rgba(37, 99, 235, 0.06)' : 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
                  borderRadius: 14,
                  padding: '22px 16px',
                  textAlign: 'center',
                  cursor: 'pointer',
                  transition: 'all 0.18s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  alignItems: 'center'
                }}
              >
                <div style={{
                  width: 44,
                  height: 44,
                  marginBottom: 10,
                  borderRadius: 12,
                  background: 'rgba(37, 99, 235, 0.1)',
                  color: 'var(--stamp, #2563eb)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="17 8 12 3 7 8"/>
                    <line x1="12" y1="3" x2="12" y2="15"/>
                  </svg>
                </div>
                <div style={{ fontWeight: 700, fontSize: 14.5, color: '#0f172a' }}>
                  Arrastrá tus archivos o tocá acá
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
                  {['PDF', 'PNG', 'JPG'].map(ext => (
                    <span key={ext} style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: '#e2e8f0', color: '#334155' }}>
                      {ext}
                    </span>
                  ))}
                  <span style={{ fontSize: 11.5, color: '#64748b' }}>· Máx {limites.max_mb_archivo} MB</span>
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

              <button
                type="button"
                onClick={() => setUsarLinkExterno(v => !v)}
                style={{
                  background: usarLinkExterno ? '#eff6ff' : 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
                  border: `1.5px solid ${usarLinkExterno ? 'var(--stamp, #2563eb)' : '#cbd5e1'}`,
                  borderRadius: 14,
                  padding: '18px 14px',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 8,
                  transition: 'all 0.15s ease'
                }}
              >
                <svg width="32" height="29" viewBox="0 0 87.3 78" aria-hidden="true">
                  <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da"/>
                  <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47"/>
                  <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335"/>
                  <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d"/>
                  <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc"/>
                  <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00"/>
                </svg>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: '#0f172a' }}>
                  Google Drive / WeTransfer
                </div>
                <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.3 }}>
                  {usarLinkExterno ? 'Panel abierto abajo ▾' : `Para archivos de +${limites.max_mb_archivo} MB`}
                </div>
              </button>
            </div>

            {usarLinkExterno && (
              <div style={{
                marginTop: 8,
                padding: '14px 16px',
                borderRadius: 12,
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                boxShadow: '0 4px 12px rgba(15,23,42,0.05)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: '#0f172a' }}>
                    <span>Pegá el enlace compartido (asegurate de que tenga acceso público)</span>
                  </span>
                  {hasLinkExterno && (
                    <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--stamp, #2563eb)' }}>
                      {fmt(linkSubtotal)}
                    </span>
                  )}
                </div>
                <div className="grid2" style={{ marginBottom: 8 }}>
                  <input
                    type="url"
                    placeholder="https://drive.google.com/... o https://we.tl/..."
                    value={linkUrl}
                    onChange={e => setLinkUrl(e.target.value)}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>Págs. aprox.:</span>
                    <input
                      type="number"
                      min="1"
                      max="2000"
                      value={linkPaginas}
                      onChange={e => setLinkPaginas(e.target.value)}
                      onBlur={() => {
                        if (!linkPaginas || parseInt(linkPaginas, 10) < 1) setLinkPaginas('1');
                      }}
                      style={{ width: 80, textAlign: 'center' }}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <div style={{ display: 'inline-flex', borderRadius: 8, border: '1px solid var(--line, #d1d5db)', overflow: 'hidden', background: 'var(--paper, #f9fafb)' }}>
                    <button
                      type="button"
                      onClick={() => setLinkCfg(p => ({ ...p, color: false }))}
                      style={{ border: 'none', padding: '5px 10px', fontSize: 12, fontWeight: !linkCfg.color ? 700 : 500, cursor: 'pointer', background: !linkCfg.color ? 'var(--stamp, #b23a2e)' : 'transparent', color: !linkCfg.color ? '#fff' : 'var(--text-dim)' }}
                    >B/N</button>
                    <button
                      type="button"
                      onClick={() => setLinkCfg(p => ({ ...p, color: true }))}
                      style={{ border: 'none', borderLeft: '1px solid var(--line, #d1d5db)', padding: '5px 10px', fontSize: 12, fontWeight: linkCfg.color ? 700 : 500, cursor: 'pointer', background: linkCfg.color ? 'var(--stamp, #b23a2e)' : 'transparent', color: linkCfg.color ? '#fff' : 'var(--text-dim)' }}
                    >Color</button>
                  </div>
                  <div style={{ display: 'inline-flex', borderRadius: 8, border: '1px solid var(--line, #d1d5db)', overflow: 'hidden', background: 'var(--paper, #f9fafb)' }}>
                    <button
                      type="button"
                      onClick={() => setLinkCfg(p => ({ ...p, dobleFaz: false }))}
                      style={{ border: 'none', padding: '5px 9px', fontSize: 12, fontWeight: !linkCfg.dobleFaz ? 700 : 500, cursor: 'pointer', background: !linkCfg.dobleFaz ? 'var(--stamp, #b23a2e)' : 'transparent', color: !linkCfg.dobleFaz ? '#fff' : 'var(--text-dim)' }}
                    >Simple</button>
                    <button
                      type="button"
                      onClick={() => setLinkCfg(p => ({ ...p, dobleFaz: true }))}
                      style={{ border: 'none', borderLeft: '1px solid var(--line, #d1d5db)', padding: '5px 9px', fontSize: 12, fontWeight: linkCfg.dobleFaz ? 700 : 500, cursor: 'pointer', background: linkCfg.dobleFaz ? 'var(--stamp, #b23a2e)' : 'transparent', color: linkCfg.dobleFaz ? '#fff' : 'var(--text-dim)' }}
                    >Doble faz</button>
                  </div>
                  <div style={{ display: 'inline-flex', borderRadius: 8, border: '1px solid var(--line, #d1d5db)', overflow: 'hidden', background: 'var(--paper, #f9fafb)' }}>
                    {[
                      { val: 'A4', label: 'A4' },
                      ...(precios?.ofrece_a3 !== false ? [{ val: 'A3', label: 'A3' }] : []),
                      ...(precios?.ofrece_oficio !== false ? [{ val: 'Oficio', label: 'Oficio' }] : [])
                    ].map((opt, idxOpt) => {
                      const act = linkCfg.tamano === opt.val;
                      return (
                        <button
                          key={opt.val}
                          type="button"
                          onClick={() => setLinkCfg(p => ({ ...p, tamano: opt.val }))}
                          style={{ border: 'none', borderLeft: idxOpt > 0 ? '1px solid var(--line, #d1d5db)' : 'none', padding: '5px 9px', fontSize: 12, fontWeight: act ? 700 : 500, cursor: 'pointer', background: act ? 'var(--stamp, #b23a2e)' : 'transparent', color: act ? '#fff' : 'var(--text-dim)' }}
                        >{opt.label}</button>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                    <span style={{ fontSize: 12.5, color: 'var(--text-dim)' }}>Copias:</span>
                    <input
                      type="number"
                      min="1"
                      max="1000"
                      value={linkCfg.copias}
                      onChange={e => setLinkCfg(p => ({ ...p, copias: e.target.value }))}
                      onBlur={() => {
                        if (!linkCfg.copias || parseInt(linkCfg.copias, 10) < 1) setLinkCfg(p => ({ ...p, copias: '1' }));
                      }}
                      style={{ width: 52, fontSize: 12.5, padding: '4px', textAlign: 'center' }}
                    />
                  </div>
                </div>
                {camposExtra.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    {renderCamposExtra(linkCfg.opciones, (cid, val) => setLinkCfg(p => ({ ...p, opciones: { ...(p.opciones || {}), [cid]: val } })), true, Boolean(linkCfg.color))}
                  </div>
                )}
              </div>
            )}
          </div>

        {/* Lista de archivos subidos */}
        {items.length > 0 && (
          <div style={{ marginBottom: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-dim)', marginBottom: 8, padding: '0 4px' }}>
              <span>{items.length} de {limites.max_archivos} archivos</span>
              <span>{totalMb.toFixed(1)} MB de {limites.max_mb_pedido} MB</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {items.map(it => {
                const c = cfgEfectiva(it);
                const conAnillado = tieneAnillado(c);
                const hojasTotales = calcularHojas(it.paginas, c);
                const isExpanded = expandedFileIds.has(it.id);
                const chips = resumenArchivoChips(c);
                return (
                  <div
                    key={it.id}
                    style={{
                      border: `1px solid ${isExpanded ? '#5FB0C9' : 'var(--line, #A7E0DB)'}`,
                      borderRadius: 12,
                      padding: '12px 14px',
                      background: '#fff',
                      boxShadow: isExpanded ? '0 4px 14px rgba(42, 47, 99, 0.06)' : 'none',
                      transition: 'border-color 0.15s ease, box-shadow 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, overflow: 'hidden', flex: '1 1 220px', minWidth: 0 }}>
                        {it.esImagen && it.previewUrl ? (
                          <button
                            type="button"
                            onClick={() => setPreviewItem(it)}
                            title="Ampliar vista previa"
                            style={{ position: 'relative', padding: 0, border: '1px solid var(--line, #A7E0DB)', borderRadius: 8, overflow: 'hidden', width: 44, height: 44, flexShrink: 0, cursor: 'pointer', background: 'var(--paper-dim, #E3F6F5)' }}
                          >
                            <img
                              src={it.previewUrl}
                              alt={it.file.name}
                              style={{
                                width: '100%',
                                height: '100%',
                                objectFit: 'cover',
                                display: 'block',
                                filter: c.color ? 'none' : 'grayscale(100%)',
                                transition: 'filter 0.15s ease'
                              }}
                            />
                            {conAnillado && (
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  left: 0,
                                  top: 0,
                                  bottom: 0,
                                  width: 7,
                                  background: 'repeating-linear-gradient(to bottom, #2A2F63 0px, #2A2F63 2px, transparent 2px, transparent 5px)',
                                  borderRight: '1px solid rgba(42,47,99,0.25)'
                                }}
                              />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => it.previewUrl && setPreviewItem(it)}
                            title="Ver vista previa del PDF"
                            style={{ position: 'relative', padding: '7px 10px', border: '1px solid var(--line, #A7E0DB)', borderRadius: 8, cursor: 'pointer', background: 'var(--paper-dim, #E3F6F5)', fontSize: 15, flexShrink: 0, overflow: 'hidden' }}
                          >
                            📄
                            {conAnillado && (
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  left: 0,
                                  top: 0,
                                  bottom: 0,
                                  width: 5,
                                  background: 'repeating-linear-gradient(to bottom, #2A2F63 0px, #2A2F63 2px, transparent 2px, transparent 5px)'
                                }}
                              />
                            )}
                          </button>
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text, #1B2142)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {it.file.name}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-dim, #3E6D9C)', marginTop: 2 }}>
                            {it.paginas} {it.paginas === 1 ? 'pág' : 'págs'} · {hojasTotales} {hojasTotales === 1 ? 'hoja' : 'hojas'} · {(it.file.size / (1024 * 1024)).toFixed(1)} MB
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                            {chips.map((chip, chipIdx) => (
                              <span
                                key={`${it.id}-chip-${chipIdx}`}
                                style={{
                                  fontSize: 11,
                                  fontWeight: 500,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: chipIdx < 4 ? 'var(--paper-dim, #E3F6F5)' : 'rgba(95, 176, 201, 0.16)',
                                  color: 'var(--ink, #2A2F63)',
                                  border: '1px solid var(--line, #A7E0DB)'
                                }}
                              >
                                {chip}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <span style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--ink, #2A2F63)' }}>
                          {fmt(it.subtotal || 0)}
                        </span>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => toggleFileExpanded(it.id)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '5px 11px',
                            borderRadius: 999,
                            border: `1px solid ${isExpanded ? '#5FB0C9' : 'var(--line, #A7E0DB)'}`,
                            background: isExpanded ? 'var(--paper-dim, #E3F6F5)' : '#fff',
                            color: 'var(--ink, #2A2F63)',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          {isExpanded ? 'Listo ⌃' : 'Personalizar ⌄'}
                        </button>
                        <button
                          type="button"
                          onClick={() => eliminarArchivo(it.id)}
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            color: '#94A3B8',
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

                    {isExpanded && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--paper-dim, #E3F6F5)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                          <div
                            role="group"
                            aria-label={`Modo de color para ${it.file.name}`}
                            style={{
                              display: 'inline-flex',
                              borderRadius: 8,
                              border: '1px solid var(--line, #A7E0DB)',
                              overflow: 'hidden',
                              background: 'var(--paper, #fff)'
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => updateItemCfg(it.id, 'color', false)}
                              style={{
                                border: 'none',
                                padding: '5px 10px',
                                fontSize: 12,
                                fontWeight: !c.color ? 700 : 500,
                                cursor: 'pointer',
                                background: !c.color ? 'var(--stamp, #3E6D9C)' : 'transparent',
                                color: !c.color ? '#fff' : 'var(--text-dim, #3E6D9C)'
                              }}
                            >
                              B/N
                            </button>
                            <button
                              type="button"
                              onClick={() => updateItemCfg(it.id, 'color', true)}
                              style={{
                                border: 'none',
                                borderLeft: '1px solid var(--line, #A7E0DB)',
                                padding: '5px 10px',
                                fontSize: 12,
                                fontWeight: c.color ? 700 : 500,
                                cursor: 'pointer',
                                background: c.color ? 'var(--stamp, #3E6D9C)' : 'transparent',
                                color: c.color ? '#fff' : 'var(--text-dim, #3E6D9C)'
                              }}
                            >
                              Color
                            </button>
                          </div>
                          <div
                            role="group"
                            aria-label={`Faz de impresión para ${it.file.name}`}
                            style={{
                              display: 'inline-flex',
                              borderRadius: 8,
                              border: '1px solid var(--line, #A7E0DB)',
                              overflow: 'hidden',
                              background: 'var(--paper, #fff)'
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => updateItemCfg(it.id, 'dobleFaz', false)}
                              style={{
                                border: 'none',
                                padding: '5px 9px',
                                fontSize: 12,
                                fontWeight: !c.dobleFaz ? 700 : 500,
                                cursor: 'pointer',
                                background: !c.dobleFaz ? 'var(--stamp, #3E6D9C)' : 'transparent',
                                color: !c.dobleFaz ? '#fff' : 'var(--text-dim, #3E6D9C)'
                              }}
                            >
                              Simple
                            </button>
                            <button
                              type="button"
                              onClick={() => updateItemCfg(it.id, 'dobleFaz', true)}
                              style={{
                                border: 'none',
                                borderLeft: '1px solid var(--line, #A7E0DB)',
                                padding: '5px 9px',
                                fontSize: 12,
                                fontWeight: c.dobleFaz ? 700 : 500,
                                cursor: 'pointer',
                                background: c.dobleFaz ? 'var(--stamp, #3E6D9C)' : 'transparent',
                                color: c.dobleFaz ? '#fff' : 'var(--text-dim, #3E6D9C)'
                              }}
                            >
                              Doble faz
                            </button>
                          </div>
                          <div
                            role="group"
                            aria-label={`Tamaño de papel para ${it.file.name}`}
                            title={it.tamanoDetectado ? 'Tamaño detectado automáticamente del PDF' : 'Tamaño de papel'}
                            style={{
                              display: 'inline-flex',
                              borderRadius: 8,
                              border: '1px solid var(--line, #A7E0DB)',
                              overflow: 'hidden',
                              background: 'var(--paper, #fff)'
                            }}
                          >
                            {[
                              { val: 'A4', label: 'A4' },
                              ...(precios?.ofrece_a3 !== false ? [{ val: 'A3', label: 'A3' }] : []),
                              ...(precios?.ofrece_oficio !== false ? [{ val: 'Oficio', label: 'Oficio' }] : [])
                            ].map((opt, idxOpt) => {
                              const activo = c.tamano === opt.val;
                              return (
                                <button
                                  key={opt.val}
                                  type="button"
                                  onClick={() => updateItemCfg(it.id, 'tamano', opt.val)}
                                  style={{
                                    border: 'none',
                                    borderLeft: idxOpt > 0 ? '1px solid var(--line, #A7E0DB)' : 'none',
                                    padding: '5px 9px',
                                    fontSize: 12,
                                    fontWeight: activo ? 700 : 500,
                                    cursor: 'pointer',
                                    background: activo ? 'var(--stamp, #3E6D9C)' : 'transparent',
                                    color: activo ? '#fff' : 'var(--text-dim, #3E6D9C)'
                                  }}
                                >
                                  {opt.label}{it.tamanoDetectado && activo ? ' (auto)' : ''}
                                </button>
                              );
                            })}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                            <span style={{ fontSize: 12.5, color: 'var(--text-dim, #3E6D9C)', marginRight: 2 }}>Copias:</span>
                            <button
                              type="button"
                              aria-label={`Restar copia de ${it.file.name}`}
                              onClick={() => adjustItemCopias(it.id, -1)}
                              disabled={(parseInt(c.copias, 10) || 1) <= 1}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 6,
                                border: '1px solid var(--line, #A7E0DB)',
                                background: 'var(--paper, #fff)',
                                cursor: (parseInt(c.copias, 10) || 1) <= 1 ? 'not-allowed' : 'pointer',
                                fontWeight: 700,
                                fontSize: 14,
                                lineHeight: 1,
                                color: 'var(--ink, #2A2F63)'
                              }}
                            >
                              −
                            </button>
                            <input
                              type="number"
                              min="1"
                              max="1000"
                              aria-label={`Copias de ${it.file.name}`}
                              value={c.copias}
                              onChange={e => updateItemCfg(it.id, 'copias', e.target.value)}
                              onBlur={() => {
                                if (!c.copias || parseInt(c.copias, 10) < 1) updateItemCfg(it.id, 'copias', '1');
                              }}
                              style={{ width: 48, fontSize: 12.5, padding: '4px 4px', textAlign: 'center', borderRadius: 6, border: '1px solid var(--line, #A7E0DB)' }}
                            />
                            <button
                              type="button"
                              aria-label={`Sumar copia de ${it.file.name}`}
                              onClick={() => adjustItemCopias(it.id, 1)}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 6,
                                border: '1px solid var(--line, #A7E0DB)',
                                background: 'var(--paper, #fff)',
                                cursor: 'pointer',
                                fontWeight: 700,
                                fontSize: 14,
                                lineHeight: 1,
                                color: 'var(--ink, #2A2F63)'
                              }}
                            >
                              +
                            </button>
                          </div>
                        </div>

                        {camposExtra.length > 0 && (
                          <div
                            style={{
                              padding: '10px 12px',
                              borderRadius: 10,
                              background: 'rgba(227, 246, 245, 0.55)',
                              border: '1px solid var(--line, #A7E0DB)'
                            }}
                          >
                            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-dim, #3E6D9C)', marginBottom: 6 }}>
                              Personalización adicional
                            </div>
                            {renderCamposExtra(c.opciones, (cid, val) => updateItemOpcion(it.id, cid, val), true, Boolean(c.color))}
                          </div>
                        )}

                        {items.length > 1 && (
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              onClick={() => aplicarATodos(it.id)}
                              style={{
                                background: appliedFlashId === it.id ? '#DCFCE7' : 'var(--paper-dim, #E3F6F5)',
                                border: `1px solid ${appliedFlashId === it.id ? '#86EFAC' : 'var(--line, #A7E0DB)'}`,
                                borderRadius: 8,
                                padding: '5px 12px',
                                fontSize: 12,
                                fontWeight: 600,
                                color: appliedFlashId === it.id ? '#166534' : 'var(--ink, #2A2F63)',
                                cursor: 'pointer'
                              }}
                            >
                              {appliedFlashId === it.id ? '✓ Aplicado a todos' : 'Aplicar esta configuración a todos'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        </div>

        {/* COLUMNA DERECHA: Resumen sticky + Datos y confirmación */}
        <div className="form-card order-summary-sticky" style={{ padding: 22 }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 17, fontWeight: 700, color: '#0f172a' }}>
            2. Resumen y retiro
          </h3>

          {(tenantMeta?.mensaje_bienvenida || tenantMeta?.horario_atencion) && (
            <div style={{
              padding: '10px 12px',
              marginBottom: 14,
              background: '#f8fafc',
              borderLeft: '3px solid var(--stamp, #2563eb)',
              borderRadius: 8,
              fontSize: 12.5,
              color: '#334155',
              display: 'flex',
              flexDirection: 'column',
              gap: 3
            }}>
              {tenantMeta.mensaje_bienvenida && <div style={{ fontWeight: 600, color: '#0f172a' }}>{tenantMeta.mensaje_bienvenida}</div>}
              {tenantMeta.horario_atencion && (
                <div style={{ color: '#64748b', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                  </svg>
                  <span>{tenantMeta.horario_atencion}</span>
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
            <>
              <div style={{
                marginBottom: 12,
                padding: '9px 11px',
                borderRadius: 8,
                background: '#f8fafc',
                border: '1px solid #e2e8f0'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, color: '#475569' }}>
                    ¿Ya tenés cuenta?
                  </span>
                  <button
                    type="button"
                    onClick={() => { setShowInlineLogin(v => !v); setLoginError(null); }}
                    style={{
                      background: '#fff',
                      border: '1px solid #cbd5e1',
                      borderRadius: 6,
                      padding: '3px 9px',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      color: '#0f172a'
                    }}
                  >
                    {showInlineLogin ? 'Cerrar' : 'Iniciar sesión'}
                  </button>
                </div>
                {showInlineLogin && (
                  <form onSubmit={handleInlineLogin} style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {loginError && (
                      <div style={{ fontSize: 12, color: '#991B1B', background: '#FEE2E2', padding: '6px 10px', borderRadius: 6 }}>
                        {loginError}
                      </div>
                    )}
                    <input type="email" required placeholder="Email" value={loginEmail} onChange={e => setLoginEmail(e.target.value)} />
                    <input type="password" required placeholder="Contraseña" value={loginPass} onChange={e => setLoginPass(e.target.value)} />
                    <button type="submit" className="btn primary" disabled={loggingIn} style={{ width: '100%', padding: '7px 14px', fontSize: 13 }}>
                      {loggingIn ? 'Ingresando...' : 'Ingresar a mi cuenta'}
                    </button>
                  </form>
                )}
              </div>

              <div className="field" style={{ marginBottom: 10 }}>
                <label htmlFor="input-nombre">Tu nombre (para retirar)</label>
                <input id="input-nombre" type="text" placeholder="Ej: Juan Pérez" value={nombre} onChange={e => setNombre(e.target.value)} />
              </div>

              <div className="grid2" style={{ gap: 8 }}>
                <div className="field" style={{ marginBottom: 10 }}>
                  <label htmlFor="input-email-contacto">Email (opcional)</label>
                  <input id="input-email-contacto" type="email" placeholder="tu@email.com" value={emailContacto} onChange={e => setEmailContacto(e.target.value)} />
                </div>
                <div className="field" style={{ marginBottom: 10 }}>
                  <label htmlFor="input-tel-contacto">WhatsApp (opcional)</label>
                  <input id="input-tel-contacto" type="tel" placeholder="11 1234-5678" value={telefonoContacto} onChange={e => setTelefonoContacto(e.target.value)} />
                </div>
              </div>
            </>
          )}

          <div className="field" style={{ marginBottom: 12 }}>
            <label htmlFor="input-desc">Instrucciones o detalles</label>
            <textarea
              id="input-desc"
              rows={2}
              placeholder="Ej: Anillado azul, tapas transparentes..."
              value={desc}
              onChange={e => setDesc(e.target.value)}
              style={{ minHeight: 62 }}
            />
          </div>

          {(items.length > 0 || hasLinkExterno) && (
            <div style={{ marginBottom: 12, padding: '10px 12px', background: '#f8fafc', borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12.5 }}>
              <div style={{ fontWeight: 700, color: '#475569', marginBottom: 6, fontSize: 11.5, textTransform: 'uppercase' }}>Desglose</div>
              {items.map(it => {
                const c = cfgEfectiva(it);
                return (
                  <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4, color: '#334155' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.file.name} ({calcularHojas(it.paginas, c)}h)
                    </span>
                    <strong style={{ whiteSpace: 'nowrap' }}>{fmt(it.subtotal || 0)}</strong>
                  </div>
                );
              })}
              {hasLinkExterno && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4, color: '#334155' }}>
                  <span>Enlace externo ({calcularHojas(linkPaginas, linkCfg)}h)</span>
                  <strong style={{ whiteSpace: 'nowrap' }}>{fmt(linkSubtotal)}</strong>
                </div>
              )}
            </div>
          )}

          <div style={{
            background: '#0f172a',
            color: '#ffffff',
            borderRadius: 12,
            padding: '14px 16px',
            marginTop: 4
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span style={{ fontSize: 13, color: '#cbd5e1', fontWeight: 500 }}>Total estimado</span>
              <span style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.02em' }}>
                {(items.length > 0 || hasLinkExterno) ? fmt(precioEstimado) : fmt(0)}
              </span>
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 11.5, color: '#94a3b8', lineHeight: 1.4 }}>
              {tenantMeta?.politica_pago === 'transferencia_obligatoria'
                ? `Al confirmar verás el monto (${tenantMeta.porcentaje_sena || 100}%) y los alias para transferir.`
                : tenantMeta?.politica_pago === 'transferencia_opcional'
                ? 'Podés pagar por transferencia o al retirar.'
                : 'Se abona al retirar en el local.'}
            </p>
          </div>

          {!user && (
            <div style={{ marginTop: 14 }}>
              <Turnstile siteKey={turnstileSiteKey} onSuccess={(t) => setTurnstileToken(t)} />
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <button 
              className="btn stamp submit-btn" 
              onClick={handleSubmit} 
              disabled={isSubmitting || (items.length === 0 && !hasLinkExterno) || (!user && !turnstileToken)}
              style={{ width: '100%', padding: '13px 18px', fontSize: 15.5, fontWeight: 700, borderRadius: 10 }}
            >
              {isSubmitting ? 'Enviando pedido...' : `Confirmar pedido · ${fmt(precioEstimado)} →`}
            </button>
          </div>
        </div>
      </div>

      {previewItem && previewItem.previewUrl && (
        <div
          onClick={() => setPreviewItem(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.65)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#fff',
              borderRadius: 12,
              maxWidth: 760,
              width: '100%',
              maxHeight: '88vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div style={{ padding: '10px 14px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{previewItem.file.name}</strong>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', padding: '2px 6px' }}
              >
                ✕
              </button>
            </div>
            <div style={{ flex: 1, overflow: 'auto', padding: 12, background: '#f3f4f6', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
              {(() => {
                const liveItem = items.find(x => x.id === previewItem.id) || previewItem;
                const liveCfg = cfgEfectiva(liveItem);
                const conAnillado = tieneAnillado(liveCfg);
                if (previewItem.esImagen) {
                  return (
                    <div style={{ position: 'relative', display: 'inline-block', borderRadius: 6, overflow: 'hidden', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }}>
                      <img
                        src={previewItem.previewUrl}
                        alt={previewItem.file.name}
                        style={{
                          maxWidth: '100%',
                          maxHeight: '72vh',
                          objectFit: 'contain',
                          display: 'block',
                          filter: liveCfg.color ? 'none' : 'grayscale(100%)'
                        }}
                      />
                      {conAnillado && (
                        <div
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: 14,
                            background: 'repeating-linear-gradient(to bottom, #1f2937 0px, #1f2937 4px, rgba(255,255,255,0.4) 4px, rgba(255,255,255,0.4) 10px)',
                            borderRight: '2px solid rgba(0,0,0,0.3)'
                          }}
                        />
                      )}
                    </div>
                  );
                }
                return (
                  <iframe src={previewItem.previewUrl} title={previewItem.file.name} style={{ width: '100%', height: '72vh', border: 'none', borderRadius: 6, background: '#fff' }} />
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ClienteForm;
