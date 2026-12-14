import { mount, flushPromises, config } from '@vue/test-utils';
import { reactive } from 'vue';
import Index from '../Index.vue';
import API from 'dashboard/api/smsFluxReports';
import { exportExcel } from '../export';

const route = reactive({ params: { accountId: '2' } });
vi.mock('vue-router', () => ({ useRoute: () => route }));
vi.mock('dashboard/api/smsFluxReports', () => ({
  default: { metadata: vi.fn(), exportPage: vi.fn() },
}));
vi.mock('../export', async importOriginal => ({
  ...(await importOriginal()),
  exportExcel: vi.fn(),
}));
let wrapper;
beforeEach(() => {
  vi.clearAllMocks();
  config.global.plugins[0].global.locale.value = 'en';
  route.params.accountId = '2';
  API.metadata.mockResolvedValue({
    data: {
      account_id: 2,
      company: 'Synthetic account',
      inboxes: [{ id: 11, name: 'SMS_2' }],
    },
  });
});
afterEach(() => {
  wrapper?.unmount();
});
const mountReport = () =>
  mount(Index, {
    global: {
      stubs: {
        Button: {
          props: ['label', 'disabled', 'type'],
          template:
            '<button :type="type" :disabled="disabled">{{ label }}</button>',
        },
      },
    },
  });

it('shows only the simple Excel form without dashboards or settings', async () => {
  wrapper = mountReport();
  await flushPromises();
  expect(wrapper.text()).toContain('Synthetic account');
  expect(wrapper.text()).toContain('SMS_2');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual([
    'Download Excel',
  ]);
  expect(wrapper.find('canvas').exists()).toBe(false);
});

it('downloads all batches in chronological order with source phones and unchanged filters', async () => {
  API.exportPage
    .mockResolvedValueOnce({
      data: {
        rows: [
          {
            id: 2,
            date: '2026-12-02',
            direction: 'outgoing',
            phone: '5511999999999',
          },
        ],
        complete: false,
        snapshot_id: 9,
        next_id: 2,
      },
    })
    .mockResolvedValueOnce({
      data: {
        rows: [
          {
            id: 3,
            date: '2026-12-01',
            direction: 'incoming',
            phone: '5511888888888',
          },
        ],
        complete: true,
        snapshot_id: 9,
        next_id: 3,
      },
    });
  wrapper = mountReport();
  await flushPromises();
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  expect(API.exportPage).toHaveBeenCalledTimes(2);
  expect(API.exportPage.mock.calls[1][0]).toEqual(
    expect.objectContaining({ inbox_id: 11, snapshot_id: 9, after_id: 2 })
  );
  const rows = exportExcel.mock.calls[0][0];
  expect(rows.map(row => row.id)).toEqual([3, 2]);
  expect(rows[0]).toEqual(
    expect.objectContaining({ from: '5511888888888', to: '' })
  );
  expect(rows[1]).toEqual(
    expect.objectContaining({ from: '', to: '5511999999999' })
  );
  expect(wrapper.text()).toContain('1 outgoing and 1 incoming');
});

it('does not generate a partial workbook when a later batch fails', async () => {
  API.exportPage
    .mockResolvedValueOnce({
      data: {
        rows: [{ id: 1, date: '2026-12-01', direction: 'outgoing' }],
        complete: false,
        snapshot_id: 2,
        next_id: 1,
      },
    })
    .mockRejectedValueOnce(new Error('Disconnected'));
  wrapper = mountReport();
  await flushPromises();
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  expect(exportExcel).not.toHaveBeenCalled();
  expect(wrapper.get('[role="alert"]').text()).toContain('Disconnected');
});

it('does not retain account data or export permission when the next account request fails', async () => {
  wrapper = mountReport();
  await flushPromises();
  API.metadata.mockRejectedValueOnce(new Error('Forbidden'));
  route.params.accountId = '3';
  await flushPromises();
  expect(wrapper.text()).not.toContain('Synthetic account');
  expect(wrapper.find('form').exists()).toBe(false);
});

it('ignores metadata returned for an account after the user switched accounts', async () => {
  let finishOld;
  API.metadata.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finishOld = resolve;
      })
  );
  wrapper = mountReport();
  route.params.accountId = '3';
  API.metadata.mockResolvedValueOnce({
    data: { account_id: 3, company: 'New account', inboxes: [] },
  });
  await flushPromises();
  finishOld({ data: { account_id: 2, company: 'Old account', inboxes: [] } });
  await flushPromises();
  expect(wrapper.text()).toContain('New account');
  expect(wrapper.text()).not.toContain('Old account');
});
