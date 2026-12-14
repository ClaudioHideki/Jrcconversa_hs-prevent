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

// CSV text has no cell types. Prefix formula-capable values before quoting.
export const safeCsv = value => {
  const text = String(value ?? '');
  const significant = Array.from(text).find(
    character => character.trim() && character.charCodeAt(0) >= 32
  );
  return `"${('=+-@'.includes(significant || '\uffff') ? `'${text}` : text).replace(/"/g, '""')}"`;
};

export const downloadBlob = (name, blob) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const summarizeRows = rows => {
  const sent = rows.filter(row => row.direction === 'outgoing');
  const failed = sent.filter(row => row.status === 'failed').length;
  return {
    sent: sent.length,
    received: rows.length - sent.length,
    total: rows.length,
    failed,
    pending: sent.filter(row => row.status === 'pending').length,
    failure_rate: sent.length
      ? Number(((100 * failed) / sent.length).toFixed(2))
      : null,
    unique_contacts: new Set(
      rows
        .map(row => (row.direction === 'outgoing' ? row.to : row.from))
        .filter(Boolean)
    ).size,
    average_characters: rows.length
      ? Number(
          (
            rows.reduce((sum, row) => sum + Array.from(row.content).length, 0) /
            rows.length
          ).toFixed(1)
        )
      : 0,
  };
};

const exportedCharts = async rows => {
  const { Chart, registerables } = await import('chart.js');
  Chart.register(...registerables);
  const counts = {
    daily: {},
    hourly: {},
    direction: {},
    status: {},
    failures: {},
  };
  rows.forEach(row => {
    const date = reportDate(row.date);
    const day = date.slice(0, 10);
    const hour = date.slice(11, 13);
    [
      ['daily', day],
      ['hourly', hour],
      ['direction', row.direction === 'outgoing' ? 'Enviado' : 'Recebido'],
      ['status', STATUS_LABELS[row.status] || row.status],
    ].forEach(([key, label]) => {
      counts[key][label] = (counts[key][label] || 0) + 1;
    });
    counts.failures[day] =
      (counts.failures[day] || 0) + Number(row.status === 'failed');
  });
  return Object.entries(counts).map(([key, grouped]) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 350;
    const labels = Object.keys(grouped).sort();
    const title = {
      daily: 'Volume por dia',
      hourly: 'Mensagens por hora',
      direction: 'Enviados e recebidos',
      status: 'Status registrados',
      failures: 'Evolução das falhas',
    }[key];
    const chart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: title,
            data: labels.map(label => grouped[label]),
            backgroundColor: '#2563eb',
          },
        ],
      },
      options: { animation: false, responsive: false },
    });
    const image = chart.toBase64Image();
    chart.destroy();
    return image;
  });
};

export async function exportExcel(rows, name) {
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
            'A mensagem excede o limite de uma célula Excel. Exporte em CSV ou PDF.'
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
  downloadBlob(
    `${name}.xlsx`,
    new Blob([await workbook.xlsx.writeBuffer()], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
  );
}

export async function exportPdf(rows, name, { company, period }) {
  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ]);
  pdfMake.addVirtualFileSystem(fonts);
  const summary = summarizeRows(rows);
  const charts = await exportedCharts(rows);
  const metricLabels = {
    sent: 'Registros enviados',
    received: 'Recebidos',
    total: 'Total',
    failed: 'Falhas',
    pending: 'Sem confirmação',
    failure_rate: 'Falhas (%)',
    unique_contacts: 'Contatos únicos',
    average_characters: 'Média de caracteres',
  };
  const indicators = Object.keys(metricLabels)
    .map(key => `${metricLabels[key]}: ${summary[key] ?? '—'}`)
    .join(' | ');
  pdfMake
    .createPdf({
      pageSize: 'A4',
      pageOrientation: 'landscape',
      pageMargins: [30, 30, 30, 30],
      defaultStyle: { font: 'Roboto', fontSize: 9 },
      footer: (page, pages) => ({
        text: `${page} / ${pages}`,
        alignment: 'center',
      }),
      content: [
        { text: `SMS Flux — ${company}`, fontSize: 18, bold: true },
        { text: `${period} · America/Sao_Paulo`, margin: [0, 8] },
        { text: indicators, margin: [0, 8] },
        {
          text: 'Fonte: registros do JRC da caixa selecionada, inclusive encaminhamentos técnicos e notas de tipo 0/1. Não é comprovante de cobrança ou de entrega independente da operadora.',
          margin: [0, 8],
        },
        ...charts.map(image => ({ image, width: 500, margin: [0, 8] })),
        {
          table: {
            headerRows: 1,
            widths: [125, 80, 80, '*', 110],
            dontBreakRows: rows.every(
              row =>
                row.content.length <= 2000 &&
                (row.content.match(/\n/g) || []).length < 30
            ),
            body: [
              HEADERS.map(text => ({ text, bold: true })),
              ...rows.map(reportValues),
            ],
          },
          layout: 'lightHorizontalLines',
        },
      ],
    })
    .download(`${name}.pdf`);
}

export const exportCsv = (rows, name) =>
  downloadBlob(
    `${name}.csv`,
    new Blob(
      [
        '\uFEFF',
        [HEADERS, ...rows.map(reportValues)]
          .map(row => row.map(safeCsv).join(';'))
          .join('\r\n'),
      ],
      { type: 'text/csv;charset=utf-8' }
    )
  );
