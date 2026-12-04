import { useState, useEffect, useRef } from 'react';
import { apiFetch, formatOpcionElegida } from '../utils';
import PagoTransferenciaBox from './PagoTransferenciaBox';

const STEPS = [
  { key: 'recibido', label: 'Recibido', desc: 'Ingresó al sistema' },
  { key: 'en_cola', label: 'En cola', desc: 'En espera de impresión' },
  { key: 'imprimiendo', label: 'Imprimiendo', desc: 'En la máquina' },
  { key: 'listo', label: 'Listo', desc: 'Para retirar' }
];

const STATUS_DETAILS = {
  recibido: {
    title: 'Pedido recibido',
    msg: 'Tu pedido ingresó al local. En breve comenzaremos a procesarlo.',
    color: 'var(--text)',
    bg: 'var(--paper-dim)',
    icon: '📥',
    stepIdx: 0
  },
  en_cola: {
    title: 'En cola de impresión',
    msg: 'Tu pedido está preparado y esperando turno en la impresora.',
    color: '#185FA5',
    bg: '#E6F1FB',
    icon: '⏳',
    stepIdx: 1
  },
  imprimiendo: {
    title: 'Imprimiendo ahora',
    msg: 'Tus hojas se están imprimiendo en este momento.',
    color: '#854F0B',
    bg: '#FAEEDA',
    icon: '🖨️',
    stepIdx: 2
  },
  listo: {
    title: '¡Listo para retirar!',
    msg: 'Tus impresiones están listas. Ya podés pasar por el local con tu código.',
    color: '#25543E',
    bg: '#E4EEDA',
    icon: '✅',
    stepIdx: 3
  },
  entregado: {
    title: 'Pedido entregado',
    msg: 'Este trabajo ya fue retirado. ¡Muchas gracias!',
    color: '#4A1B0C',
    bg: '#FAECE7',
    icon: '📦',
    stepIdx: 4
  },
  cancelado: {
    title: 'Pedido cancelado',
    msg: 'Este pedido fue cancelado. Consultá en el local si necesitás asistencia.',
    color: '#991B1B',
    bg: '#FEE2E2',
    icon: '❌',
    stepIdx: -1
  },
  expirado: {
    title: 'Pedido expirado',
    msg: 'Este pedido superó el tiempo máximo de retención y fue archivado.',
    color: '#6B7280',
    bg: '#F3F4F6',
    icon: '⌛',
    stepIdx: -1
  }
};

/**
 * BUG-28: Singleton compartido de AudioContext para no exceder el límite de navegadores.
 */
let sharedAudioCtx = null;
function getAudioContext() {
  if (!sharedAudioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      sharedAudioCtx = new AudioContextClass();
    }
  }
  if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playBellChime() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    const playTone = (freq, start, duration, gainVal = 0.28) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(gainVal, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(start);
      osc.stop(start + duration);
    };

    // Tono 1 brillante: Mi6 (1318.5 Hz)
    playTone(1318.5, now, 0.6, 0.24);
    playTone(2637, now, 0.35, 0.08);

    // Tono 2 ("Ding-Dong"): Sol#6 (1661.2 Hz)
    playTone(1661.2, now + 0.22, 1.2, 0.3);
    playTone(3322.4, now + 0.22, 0.6, 0.08);

    if (navigator.vibrate) {
      navigator.vibrate([200, 100, 300]);
    }
  } catch (err) {
    console.warn('No se pudo reproducir la campanita:', err);
  }
}

function dispararNotificacionPedido(codigo) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    try {
      const n = new Notification('🔔 ¡Tu pedido está listo!', {
        body: codigo ? `El pedido #${codigo} ya está listo para retirar.` : 'Tu pedido de impresión ya está listo para retirar.',
        tag: `printly-listo-${codigo || 'pedido'}`
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Algunos navegadores móviles requieren ServiceWorker para new Notification()
    }
  }
}

export { dispararNotificacionPedido };

function SeguimientoPedido({ token, onVolver }) {
  const [pedido, setPedido] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [copiado, setCopiado] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [soundTested, setSoundTested] = useState(false);
  const [notifPerm, setNotifPerm] = useState(() => (typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'));

  const hasRungRef = useRef(false);

  const fetchSeguimiento = async (isManual = false) => {
    if (!token) {
      setError('No se especificó un código o enlace de seguimiento');
      setLoading(false);
      return;
    }
    try {
      if (isManual) setRefreshing(true);
      else setLoading(true);

      const res = await apiFetch(`/api/pedidos/seguimiento/${token}`);
      if (!res.ok) {
        if (res.status === 404) throw new Error('Pedido no encontrado o enlace incorrecto');
        throw new Error('Error al consultar el estado del pedido');
      }
      const data = await res.json();

      if (data.estado === 'listo') {
        if (!hasRungRef.current) {
          hasRungRef.current = true;
          playBellChime();
          dispararNotificacionPedido(data.codigo);
          if (document.hidden) {
            document.title = '🔔 ¡Tu pedido está listo! - Printly';
          }
        }
      } else {
        hasRungRef.current = false;
        document.title = 'Printly - Seguimiento en vivo';
      }

      setPedido(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Mantener polling activo incluso si el usuario cambia de pestaña para que suene la notificación
  useEffect(() => {
    if (token) {
      try {
        localStorage.setItem('printly_watch_tracking', token);
      } catch {}
    }
    fetchSeguimiento();
    const timer = setInterval(() => {
      fetchSeguimiento(true);
    }, 8000);

    const handleVisibility = () => {
      if (!document.hidden) {
        fetchSeguimiento(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      document.title = 'Printly';
    };
  }, [token]);

  const handleCopiarEnlace = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      const input = document.createElement('input');
      input.value = window.location.href;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    }
  };

  const handleTestSound = async () => {
    playBellChime();
    setSoundTested(true);
    setTimeout(() => setSoundTested(false), 2500);
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        const perm = await Notification.requestPermission();
        setNotifPerm(perm);
      } catch {}
    }
  };

  if (loading) {
    return (
      <div className="form-card tracking-card text-center">
        <div style={{ padding: '32px 16px' }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>⏳</div>
          <div style={{ fontSize: 16, fontWeight: 600 }}>Cargando estado del pedido...</div>
          <p style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 6 }}>Buscando información en tiempo real</p>
        </div>
      </div>
    );
  }

  if (error || !pedido) {
    return (
      <div className="form-card tracking-card text-center">
        <div style={{ padding: '24px 16px' }}>
          <div style={{ fontSize: 32, marginBottom: 10 }}>❌</div>
          <h2 style={{ color: 'var(--stamp)', margin: '0 0 8px', fontSize: 20 }}>Pedido no encontrado</h2>
          <p style={{ color: 'var(--text-dim)', fontSize: 14, margin: '0 0 20px' }}>
            {error || 'No pudimos encontrar el pedido con este enlace.'}
          </p>
          <button className="btn primary" onClick={onVolver} style={{ minWidth: 160 }}>
            Volver al inicio
          </button>
        </div>
      </div>
    );
  }

  const currentInfo = STATUS_DETAILS[pedido.estado] || STATUS_DETAILS.recibido;
  const currentStep = currentInfo.stepIdx;
  const isListo = pedido.estado === 'listo';
  const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  return (
    <div className="form-card tracking-card">
      {/* Alerta animada y sonora cuando está listo */}
      {isListo && (
        <div className="ready-bell-banner">
          <span className="bell-wiggle">🔔</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>¡Ding! Tu pedido ya está listo</div>
            <div style={{ fontSize: 12.5, opacity: 0.9 }}>Acercate al mostrador con tu código de retiro.</div>
          </div>
          <button 
            className="btn" 
            style={{ padding: '6px 10px', fontSize: 12, background: '#fff', border: '1px solid #81C784', color: '#1B5E20' }}
            onClick={playBellChime}
            title="Hacer sonar campanita de nuevo"
          >
            🔔 Sonar
          </button>
        </div>
      )}

      {/* Cabecera de estado principal */}
      <div 
        className="tracking-status-banner"
        style={{
          background: currentInfo.bg,
          color: currentInfo.color,
          border: `1px solid ${currentInfo.color}30`
        }}
      >
        <div className="tracking-icon">{currentInfo.icon}</div>
        <div className="tracking-status-text" style={{ flex: 1 }}>
          <div className="tracking-status-title">{currentInfo.title}</div>
          <div className="tracking-status-sub">{currentInfo.msg}</div>

          {!isListo && pedido.estado !== 'entregado' && (
            <div
              className="sound-indicator"
              onClick={handleTestSound}
              title="Tocar para probar sonido y activar notificaciones en segundo plano"
            >
              <span>
                {soundTested
                  ? '✓ ¡Campanita y notificaciones activas!'
                  : notifPerm === 'granted'
                    ? '🔔 Notificaciones activas (suena aunque cambies de pestaña)'
                    : '🔔 Tocá acá para activar sonido y notificación en segundo plano'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Stepper simplificado y adaptable */}
      {pedido.estado !== 'entregado' && pedido.estado !== 'cancelado' && pedido.estado !== 'expirado' ? (
        <div className="tracking-progress-container">
          <div className="tracking-step-bar">
            {STEPS.map((step, idx) => {
              const isCompleted = currentStep >= idx;
              const isCurrent = currentStep === idx;
              return (
                <div key={step.key} className={`tracking-step-col ${isCompleted ? 'completed' : ''} ${isCurrent ? 'active' : ''}`}>
                  <div className="tracking-step-dot">
                    {isCompleted ? '✓' : idx + 1}
                  </div>
                  <div className="tracking-step-label">{step.label}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div style={{ textAlign: 'center', margin: '14px 0', fontSize: 13, color: 'var(--text-dim)' }}>
          {pedido.estado === 'entregado' && 'Este pedido fue completado y entregado.'}
          {pedido.estado === 'cancelado' && 'Este pedido fue cancelado.'}
          {pedido.estado === 'expirado' && 'Este pedido ha expirado.'}
        </div>
      )}

      {/* Código de retiro grande y legible para mostrador */}
      <div className={`tracking-pickup-box ${isListo ? 'ready-pulse' : ''}`}>
        <div className="tracking-pickup-tag">Código para retirar</div>
        <div className="tracking-pickup-code">{pedido.codigo}</div>
        <div className="tracking-pickup-hint">
          {isListo ? 'Mostrá este código en el mostrador para retirar' : 'Guardá este código para retirarlo cuando esté listo'}
        </div>
      </div>

      {/* Detalles claros y directos */}
      <div className="tracking-info-grid">
        <div className="tracking-info-item">
          <span className="tracking-label">📍 Sucursal de retiro</span>
          <div className="tracking-val-highlight">{pedido.sucursal_nombre}</div>
          {pedido.sucursal_direccion && (
            <div className="tracking-subval">{pedido.sucursal_direccion}</div>
          )}
        </div>

        <div className="tracking-info-item">
          <span className="tracking-label">💰 Total del trabajo</span>
          <div className="tracking-val-highlight" style={{ color: 'var(--stamp)' }}>
            {fmt(pedido.precio_estimado)}
          </div>
          <div className="tracking-subval">
            {pedido.politica_pago === 'transferencia_obligatoria'
              ? 'Transferencia requerida'
              : pedido.politica_pago === 'transferencia_opcional'
              ? 'Transferencia o pago al retirar'
              : 'Se abona al retirar'}
          </div>
        </div>

        <div className="tracking-info-item tracking-full-col" style={{ padding: 0, background: 'transparent', border: 'none' }}>
          <PagoTransferenciaBox
            pedido={pedido}
            token={token}
            onUpdated={(data) => setPedido((prev) => ({ ...(prev || {}), ...data }))}
          />
        </div>

        <div className="tracking-info-item tracking-full-col">
          <span className="tracking-label">📄 Resumen de impresión</span>
          <div className="tracking-val">
            <b>{pedido.cantidad_copias} {pedido.cantidad_copias === 1 ? 'copia' : 'copias'}</b> · {pedido.tamano_papel} · {pedido.color ? 'A color' : 'Blanco y negro'} · {pedido.doble_faz ? 'Doble faz' : 'Simple faz'}
          </div>
          {pedido.descripcion_trabajo && (
            <div className="tracking-note">
              <i>Nota: "{pedido.descripcion_trabajo}"</i>
            </div>
          )}
        </div>

        {pedido.archivos && pedido.archivos.length > 0 && (
          <div className="tracking-info-item tracking-full-col">
            <span className="tracking-label">📂 Archivos del trabajo ({pedido.archivos.length})</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
              {pedido.archivos.map((a, idx) => (
                <div 
                  key={idx} 
                  style={{ 
                    background: 'var(--paper-dim, #f9fafb)', 
                    padding: '8px 12px', 
                    borderRadius: 6, 
                    fontSize: 13, 
                    display: 'flex', 
                    justifyContent: 'space-between', 
                    alignItems: 'center' 
                  }}
                >
                  <div>
                    <span style={{ fontWeight: 600 }}>📄 {a.nombre}</span>
                    <div style={{ fontSize: 12, color: 'var(--text-dim, #666)', marginTop: 2 }}>
                      {a.paginas} {a.paginas === 1 ? 'pág' : 'págs'} · {a.copias} {a.copias === 1 ? 'copia' : 'copias'} · {a.color ? 'Color' : 'B/N'} · {a.tamano} {a.dobleFaz ? '· Doble faz' : ''}
                    </div>
                    {Array.isArray(a.opciones) && a.opciones.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 5 }}>
                        {a.opciones.map((op, opIdx) => (
                          <span
                            key={op.id || opIdx}
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '2px 7px',
                              borderRadius: 999,
                              background: '#fff',
                              border: '1px solid var(--line, #D8D2C2)',
                              color: 'var(--ink, #14181F)'
                            }}
                          >
                            {formatOpcionElegida(op)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Acciones */}
      <div className="tracking-actions">
        <button 
          className="btn" 
          onClick={handleCopiarEnlace}
          style={{ width: '100%' }}
        >
          {copiado ? '✓ ¡Enlace copiado al portapapeles!' : '🔗 Copiar enlace de seguimiento'}
        </button>

        <div style={{ display: 'flex', gap: 8, width: '100%' }}>
          <button 
            className="btn" 
            onClick={() => fetchSeguimiento(true)} 
            disabled={refreshing}
            style={{ flex: 1 }}
          >
            {refreshing ? 'Actualizando...' : '↻ Actualizar'}
          </button>
          
          <button 
            className="btn primary" 
            onClick={onVolver}
            style={{ flex: 1 }}
          >
            Hacer otro pedido
          </button>
        </div>
      </div>
    </div>
  );
}

export default SeguimientoPedido;
