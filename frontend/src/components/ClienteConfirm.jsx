import { useState } from 'react';
import PagoTransferenciaBox from './PagoTransferenciaBox';

function ClienteConfirm({ pedidoData, onNew, onVerSeguimiento }) {
  const [copiado, setCopiado] = useState(false);
  const [pagoOverride, setPagoOverride] = useState(null);
  if (!pedidoData) return null;
  const datosVista = pagoOverride ? { ...pedidoData, ...pagoOverride } : pedidoData;

  const seguimientoUrl = `${window.location.protocol}//${window.location.host}/seguimiento/${pedidoData.token_seguimiento}`;
  const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  const handleCopiarEnlace = async () => {
    try {
      await navigator.clipboard.writeText(seguimientoUrl);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      const input = document.createElement('input');
      input.value = seguimientoUrl;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    }
  };

  const archivos = pedidoData.archivos || [];

  return (
    <div id="clienteConfirm" className="confirm">
      <div style={{ fontSize: 13, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--text-dim)', fontWeight: 600 }}>
        ¡Pedido enviado con éxito!
      </div>
      <div className="code">{pedidoData.codigo}</div>
      <p style={{ fontSize: 14, color: 'var(--text-dim)', maxWidth: 440, margin: '8px auto 16px', lineHeight: 1.5 }}>
        Guardá tu código para retirar en el mostrador o consultá el estado de tu pedido en tiempo real.
      </p>

      {/* Pago por Alias y Comprobante */}
      <div style={{ maxWidth: 460, margin: '0 auto 18px' }}>
        <PagoTransferenciaBox
          pedido={datosVista}
          token={datosVista.token_seguimiento}
          onUpdated={(actualizado) => setPagoOverride(actualizado)}
        />
      </div>

      {/* Alerta de omitidos en caso de reimpresión */}
      {pedidoData.omitidos && pedidoData.omitidos.length > 0 && (
        <div style={{
          padding: '10px 14px',
          background: '#FEF3C7',
          color: '#92400E',
          borderRadius: 8,
          fontSize: 13,
          marginBottom: 16,
          maxWidth: 420,
          margin: '0 auto 16px',
          textAlign: 'left',
          border: '1px solid #FCD34D'
        }}>
          ⚠️ <b>Atención:</b> Algunos archivos del pedido anterior ya fueron purgados por antigüedad y no se incluyeron: {pedidoData.omitidos.join(', ')}.
        </div>
      )}

      {/* Resumen de archivos */}
      {archivos.length > 0 && (
        <div style={{
          margin: '0 auto 20px',
          maxWidth: 420,
          textAlign: 'left',
          background: 'var(--paper, #f9fafb)',
          padding: '14px 18px',
          borderRadius: 8,
          border: '1px solid var(--line, #e5e7eb)'
        }}>
          <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{archivos.length} {archivos.length === 1 ? 'archivo' : 'archivos'}</span>
            <span style={{ color: 'var(--stamp, #b23a2e)', fontSize: 15, fontWeight: 700 }}>
              Total {fmt(pedidoData.precio_estimado)}
            </span>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text, #333)' }}>
            {archivos.map((a, i) => (
              <li key={i} style={{ marginBottom: 4 }}>
                <b>{a.nombre}</b> — {a.paginas} {a.paginas === 1 ? 'pág' : 'págs'} · {a.copias} {a.copias === 1 ? 'copia' : 'copias'}
              </li>
            ))}
          </ul>
        </div>
      )}
      
      <div className="confirm-actions">
        {onVerSeguimiento && pedidoData.token_seguimiento && (
          <button 
            className="btn primary" 
            style={{ width: '100%', maxWidth: 300, fontWeight: 600 }}
            onClick={() => onVerSeguimiento(pedidoData.token_seguimiento)}
          >
            📱 Seguir pedido en la app →
          </button>
        )}

        <button 
          className="btn" 
          style={{ width: '100%', maxWidth: 300 }}
          onClick={handleCopiarEnlace}
        >
          {copiado ? '✓ ¡Enlace copiado!' : '🔗 Copiar enlace de seguimiento'}
        </button>

        <button 
          className="btn" 
          style={{ width: '100%', maxWidth: 300 }}
          onClick={onNew}
        >
          Hacer otro pedido
        </button>
      </div>
    </div>
  );
}

export default ClienteConfirm;
