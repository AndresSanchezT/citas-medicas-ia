import { useState } from 'react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { cancelAppointment, checkIn, completeAppointment, markNoShow, startConsultation, updatePago, type Appointment } from '../api/appointments';

function mensajeDeError(error: unknown, fallback: string): string {
  if (isAxiosError(error) && typeof error.response?.data?.message === 'string') {
    return error.response.data.message;
  }
  return fallback;
}

export function useAppointmentMutations(invalidateKey: QueryKey) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: invalidateKey });
    // Estas mutaciones cambian el estado de la cita, así que los cuadros de métricas de
    // Citas (que cuentan por estado, independiente de invalidateKey) también deben refrescar.
    queryClient.invalidateQueries({ queryKey: ['appointments-estado-counts'] });
  };

  // El resultado de la política (reembolso/pérdida del pago si estaba pagada, o el plazo
  // de reprogramación si no) se muestra en un modal (ResultadoPoliticaModal) en vez de un
  // window.alert() — toda cita marcada como no-asistida tiene algo que informar.
  const [resultadoPolitica, setResultadoPolitica] = useState<Appointment | null>(null);

  // El check-in solo se permite el día de la cita, y el no-asistió solo desde la fecha y
  // hora programadas en adelante (ver AppointmentsService.checkIn/markNoShow); ese rechazo
  // se muestra en una alerta propia en vez de fallar en silencio.
  const [accionError, setAccionError] = useState<string | null>(null);

  const checkInMutation = useMutation({
    mutationFn: checkIn,
    onSuccess: invalidate,
    onError: (error) => setAccionError(mensajeDeError(error, 'No se pudo hacer el check-in de esta cita.')),
  });
  const startMutation = useMutation({
    mutationFn: (vars: { id: number; hora?: string }) => startConsultation(vars.id, vars.hora),
    onSuccess: invalidate,
  });
  const completeMutation = useMutation({
    mutationFn: (vars: { id: number; hora?: string }) => completeAppointment(vars.id, vars.hora),
    onSuccess: invalidate,
  });
  const cancelMutation = useMutation({ mutationFn: cancelAppointment, onSuccess: invalidate });
  // Se usa cuando el check-in se intenta sobre una cita sin pago registrado y recepción
  // confirma que el paciente sí pagó (ver ConfirmarPagoCheckInModal): registra el pago y
  // recién ahí hace el check-in, en vez de dejarlo pasar sin cobrar.
  const confirmarPagoYCheckInMutation = useMutation({
    mutationFn: async (vars: { id: number; monto?: number }) => {
      await updatePago(vars.id, { pagado: true, monto: vars.monto });
      return checkIn(vars.id);
    },
    onSuccess: invalidate,
    onError: (error) => setAccionError(mensajeDeError(error, 'No se pudo registrar el pago y hacer el check-in.')),
  });
  const noShowMutation = useMutation({
    mutationFn: markNoShow,
    onSuccess: (appointment) => {
      invalidate();
      setResultadoPolitica(appointment);
    },
    onError: (error) => setAccionError(mensajeDeError(error, 'No se pudo marcar la cita como no-asistida.')),
  });

  const busy =
    checkInMutation.isPending ||
    startMutation.isPending ||
    completeMutation.isPending ||
    cancelMutation.isPending ||
    noShowMutation.isPending ||
    confirmarPagoYCheckInMutation.isPending;

  return {
    busy,
    onCheckIn: (id: number) => checkInMutation.mutate(id),
    onStart: (id: number, hora?: string) => startMutation.mutate({ id, hora }),
    onComplete: (id: number, hora?: string) => completeMutation.mutate({ id, hora }),
    onCancel: (id: number) => cancelMutation.mutate(id),
    onNoShow: (id: number) => noShowMutation.mutate(id),
    onConfirmarPagoYCheckIn: (id: number, monto?: number) => confirmarPagoYCheckInMutation.mutate({ id, monto }),
    resultadoPolitica,
    limpiarResultadoPolitica: () => setResultadoPolitica(null),
    accionError,
    limpiarAccionError: () => setAccionError(null),
  };
}
