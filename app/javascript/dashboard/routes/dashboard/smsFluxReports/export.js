export const HEADERS = ['Data de Envio', 'De', 'Para', 'Mensagem ', 'Status'];
export const STATUS_LABELS = {
  received: 'Recebido',
  pending: 'Sem confirmação de entrega',
  failed: 'Falha registrada',
  delivered: 'Entrega confirmada no JRC',
  read: 'Leitura registrada no JRC',
};

export const reportDate = value => {
  const date = new Date(value);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    })
      .formatToParts(date)
      .map(part => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${parts.timeZoneName.replace('GMT', '').replace('\u2212', '-')}`;
};

export const reportValues = row => [
  reportDate(row.date),
  row.from,
  row.to,
  row.content,
  STATUS_LABELS[row.status] || row.status,
];

export const downloadBlob = (name, blob) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export async function exportExcel(rows, name, signal) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  ['outgoing', 'incoming'].forEach(direction => {
    const sheet = workbook.addWorksheet(
      direction === 'outgoing' ? 'Enviado' : 'Recebido',
      { views: [{ state: 'frozen', ySplit: 1 }] }
    );
    sheet.columns = HEADERS.map((header, index) => ({
      header,
      width: [30, 21, 21, 85, 39][index],
    }));
    rows
      .filter(row => row.direction === direction)
      .forEach(row => {
        // Assign primitive strings, never formula objects. Escape OOXML literal escapes.
        if (row.content.length > 32767)
          throw new Error(
            'A mensagem excede o limite de uma célula Excel. O Excel não foi gerado.'
          );
        const added = sheet.addRow(
          reportValues(row).map(value =>
            String(value ?? '').replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_')
          )
        );
        added.height = Math.min(
          409,
          Math.max(
            30,
            Math.ceil(row.content.length / 75) * 15 +
              (row.content.match(/\n/g) || []).length * 15
          )
        );
      });
    sheet.eachRow((row, index) => {
      row.eachCell(cell => {
        cell.numFmt = '@';
        cell.font = {
          name: 'Segoe UI',
          size: 11,
          bold: index === 1,
          ...(index === 1 ? { color: { indexed: 63 } } : {}),
        };
        cell.alignment = {
          horizontal: 'left',
          vertical: 'middle',
          wrapText: true,
        };
      });
    });
    sheet.autoFilter = `A1:E${sheet.rowCount}`;
    sheet.getRow(1).height = 17.25;
  });
  const buffer = await workbook.xlsx.writeBuffer();
  if (signal?.aborted) return;
  downloadBlob(
    `${name}.xlsx`,
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  );
}
