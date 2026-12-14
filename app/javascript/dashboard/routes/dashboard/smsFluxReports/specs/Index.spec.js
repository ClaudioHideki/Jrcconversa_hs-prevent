import { mount, flushPromises, config } from '@vue/test-utils';
import { reactive } from 'vue';
import Index from '../Index.vue';
import API from 'dashboard/api/smsFluxReports';
import { exportExcel } from '../export';

const route = reactive({ params: { accountId: '2', section: 'reports' } });
vi.mock('vue-router', () => ({ useRoute: () => route }));
vi.mock('dashboard/api/smsFluxReports', () => ({
  default: {
    metadata: vi.fn(),
    messages: vi.fn(),
    exportPage: vi.fn(),
    save: vi.fn(),
  },
}));
vi.mock('../export', async importOriginal => ({
  ...(await importOriginal()),
  exportExcel: vi.fn(),
}));
const summary = {
  sent: 2,
  received: 0,
  total: 2,
  failed: 0,
  pending: 2,
  daily: [],
  hourly: [],
  failures: [],
  statuses: [],
};
let wrapper;

beforeEach(() => {
  vi.clearAllMocks();
  config.global.plugins[0].global.locale.value = 'en';
  route.params.accountId = '2';
  route.params.section = 'reports';
  API.metadata.mockResolvedValue({
    data: {
      account_id: 2,
      company: 'Synthetic test',
      can_configure: false,
      integrations: [],
    },
  });
  API.messages.mockResolvedValue({
    data: {
      rows: [],
      page: 1,
      total: 2,
      summary,
      checked_at: '2026-12-14T12:00:00Z',
    },
  });
});
afterEach(() => {
  wrapper?.unmount();
  config.global.plugins[0].global.locale.value = 'en';
});
const mountReport = () =>
  mount(Index, {
    global: {
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
        ReportChart: true,
        Button: {
          props: ['label', 'disabled'],
          template: '<button :disabled="disabled">{{ label }}</button>',
        },
      },
    },
  });

it('loads authorized metrics and displays offline errors without stale zero indicators', async () => {
  wrapper = mountReport();
  await flushPromises();
  expect(wrapper.text()).toContain('Synthetic test');
  expect(wrapper.text()).toContain('Online');
  API.messages.mockRejectedValueOnce({
    response: { data: { error: 'Disconnected' } },
  });
  await wrapper
    .findAll('button')
    .find(button => button.text() === 'Refresh now')
    .trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('Offline');
  expect(wrapper.get('[role="alert"]').text()).toBe('Disconnected');
});

it('downloads every export batch, preserving filters, snapshot and chronological order', async () => {
  API.exportPage
    .mockResolvedValueOnce({
      data: {
        rows: [{ id: 2, date: '2026-12-02' }],
        next_id: 2,
        snapshot_id: 9,
        complete: false,
      },
    })
    .mockResolvedValueOnce({
      data: {
        rows: [{ id: 3, date: '2026-12-01' }],
        next_id: 3,
        snapshot_id: 9,
        complete: true,
      },
    });
  wrapper = mountReport();
  await flushPromises();
  await wrapper
    .findAll('button')
    .find(button => button.text() === 'XLSX')
    .trigger('click');
  await flushPromises();
  expect(API.exportPage).toHaveBeenCalledTimes(2);
  expect(API.exportPage.mock.calls[1][0]).toEqual(
    expect.objectContaining({ snapshot_id: 9, after_id: 2 })
  );
  expect(exportExcel.mock.calls[0][0].map(row => row.id)).toEqual([3, 2]);
});

it('does not resurrect metadata from a previous account after navigation', async () => {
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
    data: { account_id: 3, company: 'New account', integrations: [] },
  });
  await flushPromises();
  finishOld({
    data: { account_id: 2, company: 'Old account', integrations: [] },
  });
  await flushPromises();
  expect(wrapper.text()).toContain('New account');
  expect(wrapper.text()).not.toContain('Old account');
});

it('lets the Super Admin choose permitted users by name and submits their IDs', async () => {
  route.params.section = 'settings';
  const data = {
    account_id: 2,
    company: 'Synthetic test',
    can_configure: true,
    integrations: [
      {
        inbox_id: 11,
        name: 'Native SMS',
        sender: '5511000000000',
        interval: 30,
        enabled: true,
        user_ids: [],
      },
    ],
    users: [{ id: 7, name: 'Synthetic Agent' }],
  };
  API.metadata.mockResolvedValue({ data });
  API.save.mockResolvedValue({ data });
  wrapper = mountReport();
  await flushPromises();
  await wrapper.find('select').setValue('11');
  await wrapper.find('input[type="checkbox"]').setValue(true);
  await wrapper.find('form').trigger('submit');
  await flushPromises();
  expect(API.save).toHaveBeenCalledWith(
    expect.objectContaining({
      inbox_id: 11,
      integration: expect.objectContaining({ user_ids: [7] }),
    })
  );
});
