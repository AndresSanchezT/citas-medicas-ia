function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fechaLarga(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const texto = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-PE', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

export interface CitaConfirmadaData {
  paciente: string;
  medico: string;
  especialidad: string;
  fecha: string; // YYYY-MM-DD
  hora: string; // HH:mm
  motivo?: string | null;
  monto?: number | null;
}

export function citaConfirmadaHtml(d: CitaConfirmadaData): string {
  const logoUrl = process.env.MAIL_LOGO_URL;
  const logo = logoUrl
    ? `<img src="${esc(logoUrl)}" alt="Clínica Amazonas" width="72" style="display:block;margin:0 auto 12px;border:0;">`
    : '';

  const filas: [string, string][] = [
    ['Fecha', fechaLarga(d.fecha)],
    ['Hora', d.hora],
    ['Médico', d.medico],
    ['Especialidad', d.especialidad],
  ];
  if (d.motivo) filas.push(['Motivo', d.motivo]);
  if (d.monto != null)
    filas.push(['Pago registrado', `S/ ${d.monto.toFixed(2)}`]);

  const filasHtml = filas
    .map(
      ([k, v]) => `
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #e5edf0;color:#64748b;font-size:13px;width:36%;vertical-align:top;">${esc(k)}</td>
            <td style="padding:10px 0;border-bottom:1px solid #e5edf0;color:#0f172a;font-size:15px;font-weight:600;vertical-align:top;">${esc(v)}</td>
          </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Confirmación de tu cita</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
    Tu cita quedó agendada para el ${esc(fechaLarga(d.fecha))} a las ${esc(d.hora)}.
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
          <tr>
            <td align="center" style="background:#0b4f6c;padding:28px 24px;">
              ${logo}
              <div style="color:#ffffff;font-size:22px;font-weight:700;letter-spacing:0.3px;">Clínica Amazonas</div>
              <div style="color:#a7d8cf;font-size:12px;letter-spacing:1.5px;margin-top:6px;">SISTEMA DE GESTIÓN DE CITAS MÉDICAS</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 8px;">
              <div style="display:inline-block;background:#e6f6f1;color:#0f8b6d;font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px;">CITA AGENDADA</div>
              <h1 style="margin:14px 0 6px;font-size:22px;color:#0f172a;">Hola ${esc(d.paciente)},</h1>
              <p style="margin:0;font-size:15px;line-height:1.6;color:#334155;">Tu cita quedó registrada con los siguientes datos:</p>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 28px 4px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${filasHtml}
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 28px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff7ed;border-left:4px solid #f59e0b;border-radius:6px;">
                <tr>
                  <td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#7c2d12;">
                    <strong>Importante:</strong> si faltas o cancelas esta cita, tienes un máximo de 24 horas desde ese momento para reprogramarla sin perder tu pago. Pasado ese plazo (o si vuelve a ocurrir una segunda vez), el pago ya no se puede recuperar.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 28px 28px;font-size:14px;line-height:1.6;color:#334155;">
              Si necesitas cancelarla o reprogramarla, comunícate con recepción.
            </td>
          </tr>
          <tr>
            <td align="center" style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 24px;font-size:12px;color:#94a3b8;line-height:1.5;">
              Clínica Amazonas · Este es un mensaje automático, por favor no respondas a este correo.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
