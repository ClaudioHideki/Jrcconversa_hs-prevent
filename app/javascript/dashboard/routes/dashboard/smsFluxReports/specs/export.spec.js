import ExcelJS from 'exceljs';
import { exportExcel, exportCsv, safeCsv, reportValues } from '../export';

describe('SMS Flux downloads', () => {
  const row = {
    id: 1,
    date: '2026-12-02T02:59:59Z',
    from: '005511999999999',
    to: '5511888888888',
    content: '=SUM(1,1)\nOlá _x000D_',
    direction: 'outgoing',
    status: 'pending',
  };
  let blob;
  beforeEach(() => {
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL(value) {
          blob = value;
          return 'blob:isolated';
        }

        static revokeObjectURL() {}
      }
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['=CMD()', '+1', '-1', '@SUM(1)', '\t=1', '\u0001=1'])(
    'escapes formula-capable CSV values: %s',
    value => {
      expect(safeCsv(value)).toBe(`"'${value}"`);
    }
  );

  it('keeps dates in Brasilia and never labels pending as delivered', () => {
    expect(reportValues(row)[0]).toBe('2026-12-01T23:59:59-03:00');
    expect(reportValues(row)[4]).toBe('Sem confirmação de entrega');
  });

  it('creates two typed-text sheets with exact headers, full text and distinct records', async () => {
    await exportExcel(
      [
        row,
        { ...row, id: 2 },
        { ...row, direction: 'incoming', status: 'received' },
      ],
      'report'
    );
    const buffer = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsArrayBuffer(blob);
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual([
      'Enviado',
      'Recebido',
    ]);
    const sent = book.getWorksheet('Enviado');
    expect(sent.rowCount).toBe(3);
    expect(sent.getCell('B2').value).toBe(row.from);
    expect(sent.getCell('D2').type).toBe(ExcelJS.ValueType.String);
    expect(sent.getCell('D2').value).toBe(row.content);
    expect(sent.getCell('D1').value).toBe('Mensagem ');
    expect(sent.views[0].ySplit).toBe(1);
  });

  it('writes a downloadable CSV without changing original message content', () => {
    exportCsv([row], 'report');
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(row.content).toBe('=SUM(1,1)\nOlá _x000D_');
  });
});
