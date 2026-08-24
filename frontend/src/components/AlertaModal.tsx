import { Modal } from './Modal';
import * as ui from './ui';

interface AlertaModalProps {
  titulo: string;
  mensaje: string;
  onClose: () => void;
}

// Alerta genérica para errores de validación (ej. check-in fuera de fecha) con el mismo
// lenguaje visual que ResultadoPoliticaModal/ConfirmarFallaModal, en vez de un
// window.alert() sin estilo.
export function AlertaModal({ titulo, mensaje, onClose }: AlertaModalProps) {
  return (
    <Modal title={titulo} onClose={onClose} width={380}>
      <div
        style={{
          display: 'flex', gap: 12, alignItems: 'flex-start', background: 'var(--color-critical-tint)',
          borderRadius: 'var(--radius-md)', padding: '0.9rem 1rem', marginBottom: 16,
        }}
      >
        <div
          style={{
            width: 34, height: 34, borderRadius: '50%', flexShrink: 0, background: 'var(--color-critical)',
            color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 17, fontWeight: 700,
          }}
        >
          !
        </div>
        <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{mensaje}</div>
      </div>
      <button style={{ ...ui.primaryButton, width: '100%' }} onClick={onClose}>
        Entendido
      </button>
    </Modal>
  );
}
