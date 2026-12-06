import type { Appointment } from '../api/appointments';
import { Modal } from './Modal';
import * as ui from './ui';

interface ConfirmarPagoCheckInModalProps {
  appointment: Appointment;
  busy?: boolean;
  onClose: () => void;
  onConfirmarPago: () => void;
  onCancelarCita: () => void;
}

// Se muestra al apretar "Check-in" en una cita sin pago registrado, en vez de dejar pasar
// el check-in en silencio: obliga a resolver el pago en ese momento — o ya pagó (se marca
// el pago y se continúa con el check-in) o no va a pagar (se cancela la cita, con la misma
// política de reprogramación que cualquier otra cancelación).
export function ConfirmarPagoCheckInModal({ appointment, busy, onClose, onConfirmarPago, onCancelarCita }: ConfirmarPagoCheckInModalProps) {
  const precioEspecialidad = appointment.doctor.specialty?.precioConsulta ?? null;

  return (
    <Modal title="Esta cita aún no tiene pago registrado" onClose={onClose} width={420}>
      <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', marginTop: 0, marginBottom: 14 }}>
        <strong>{appointment.patient.nombres} {appointment.patient.apellidos}</strong> no tiene marcado el pago de esta
        cita{precioEspecialidad != null ? ` (S/ ${precioEspecialidad})` : ''}. ¿Ya pagó o prefieres cancelar la cita?
      </p>

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          disabled={busy}
          style={{ ...ui.secondaryButton, flex: 1, color: 'var(--color-critical)', borderColor: 'var(--color-critical)' }}
          onClick={onCancelarCita}
        >
          Cancelar cita
        </button>
        <button
          type="button"
          disabled={busy}
          style={{ ...ui.primaryButton, flex: 1 }}
          onClick={onConfirmarPago}
        >
          Ya pagó, continuar
        </button>
      </div>
    </Modal>
  );
}
