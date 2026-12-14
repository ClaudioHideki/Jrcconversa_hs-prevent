<script setup>
import {
  ref,
  reactive,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
} from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import API from 'dashboard/api/smsFluxReports';
import Button from 'dashboard/components-next/button/Button.vue';
import ReportChart from './ReportChart.vue';
import { exportExcel, exportPdf, exportCsv, STATUS_LABELS } from './export';

const route = useRoute();
const { t, tm } = useI18n();
const labels = computed(() => tm('SMS_FLUX'));
const section = computed(() => route.params.section || 'overview');
const isSuperAdminView = computed(() =>
  route.path?.startsWith('/super_admin/accounts')
);
const reportRouteName = computed(() =>
  isSuperAdminView.value ? 'super_admin_sms_flux_reports' : 'sms_flux_reports'
);
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    new Date()
  );
const draft = reactive({
  start_date: today(),
  end_date: today(),
  inbox_id: '',
  direction: '',
  status: '',
  from: '',
  to: '',
  content: '',
  sort: 'date',
  order: 'desc',
});
const presetName = ref('today');
const applied = ref({ ...draft });
const metadata = ref(null);
const result = ref(null);
const loading = ref(false);
const exporting = ref(false);
const progress = ref(0);
const page = ref(1);
const error = ref('');
const online = ref(false);
const selectedMessage = ref(null);
const settings = reactive({
  inbox_id: '',
  name: '',
  sender: '',
  interval: 30,
  enabled: true,
  user_ids: [],
});
let timer;
let request;
let exportRequest;
let revision = 0;
let stopped = false;
const integrations = computed(() => metadata.value?.integrations || []);
const interval = computed(() => {
  const enabled = integrations.value.filter(
    item =>
      item.enabled &&
      (!applied.value.inbox_id ||
        item.inbox_id === Number(applied.value.inbox_id))
  );
  return enabled.length ? Math.min(...enabled.map(item => item.interval)) : 30;
});
const checkedAt = computed(() =>
  result.value?.checked_at
    ? new Date(result.value.checked_at).toLocaleString('pt-BR', {
        timeZone: 'America/Sao_Paulo',
      })
    : '—'
);
const totalPages = computed(() =>
  Math.max(1, Math.ceil((result.value?.total || 0) / 50))
);
const metrics = [
  'sent',
  'received',
  'total',
  'failed',
  'pending',
  'failure_rate',
  'unique_contacts',
  'average_characters',
];
const statuses = ['received', 'pending', 'delivered', 'read', 'failed'];
const classInput =
  'rounded-lg border border-n-weak bg-n-solid-1 p-2 text-sm text-n-slate-12';

const load = async (refreshMetadata = false) => {
  clearTimeout(timer);
  revision += 1;
  const current = revision;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = '';
  try {
    if (!metadata.value || refreshMetadata) {
      const response = await API.metadata(controller.signal);
      if (current !== revision) return;
      metadata.value = response.data;
    }
    const response = await API.messages(
      { ...applied.value, page: page.value },
      controller.signal
    );
    if (current !== revision) return;
    result.value = response.data;
    online.value = true;
  } catch (failure) {
    if (current !== revision || controller.signal.aborted) return;
    online.value = false;
    result.value = null;
    error.value = failure.response?.data?.error || t('SMS_FLUX.ERROR');
  } finally {
    if (current === revision) {
      loading.value = false;
      const poll = () => {
        if (stopped) return;
        if (document.hidden || exporting.value)
          timer = setTimeout(poll, interval.value * 1000);
        else load();
      };
      if (!stopped) timer = setTimeout(poll, interval.value * 1000);
    }
  }
};

const apply = () => {
  applied.value = { ...draft };
  page.value = 1;
  load();
};
const changePage = delta => {
  page.value += delta;
  load();
};
const preset = name => {
  if (name === 'custom') return;
  const end = new Date(`${today()}T12:00:00Z`);
  const start = new Date(end);
  if (name === 'yesterday') {
    start.setUTCDate(start.getUTCDate() - 1);
    end.setUTCDate(end.getUTCDate() - 1);
  }
  if (name === '7' || name === '30')
    start.setUTCDate(start.getUTCDate() - Number(name) + 1);
  if (name === 'month') start.setUTCDate(1);
  if (name === 'previous_month') {
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 1);
    end.setUTCDate(0);
  }
  draft.start_date = start.toISOString().slice(0, 10);
  draft.end_date = end.toISOString().slice(0, 10);
};

const seriesChart = (series, directions = ['outgoing', 'incoming']) => {
  const periods = [...new Set((series || []).map(item => item.period))].sort();
  return {
    labels: periods,
    datasets: directions.map((direction, index) => ({
      label: labels.value[direction.toUpperCase()],
      backgroundColor: ['#2563eb', '#14b8a6'][index],
      borderColor: ['#2563eb', '#14b8a6'][index],
      data: periods.map(label =>
        (series || [])
          .filter(item => item.period === label && item.direction === direction)
          .reduce((sum, item) => sum + item.count, 0)
      ),
    })),
  };
};
const charts = computed(() => {
  const summary = result.value?.summary;
  if (!summary) return [];
  return [
    { key: 'daily', data: seriesChart(summary.daily) },
    { key: 'hourly', data: seriesChart(summary.hourly) },
    {
      key: 'failures',
      data: seriesChart(summary.failures, ['outgoing']),
      type: 'line',
    },
    {
      key: 'volume',
      data: {
        labels: [...new Set(summary.daily.map(item => item.period))].sort(),
        datasets: [
          {
            label: t('SMS_FLUX.TOTAL'),
            data: [...new Set(summary.daily.map(item => item.period))]
              .sort()
              .map(period =>
                summary.daily
                  .filter(item => item.period === period)
                  .reduce((sum, item) => sum + item.count, 0)
              ),
            borderColor: '#2563eb',
          },
        ],
      },
      type: 'line',
    },
    {
      key: 'directions',
      data: {
        labels: [t('SMS_FLUX.OUTGOING'), t('SMS_FLUX.INCOMING')],
        datasets: [
          {
            data: [summary.sent, summary.received],
            backgroundColor: ['#2563eb', '#14b8a6'],
          },
        ],
      },
      type: 'doughnut',
    },
    {
      key: 'statuses',
      data: {
        labels: summary.statuses.map(item =>
          item.direction === 'incoming'
            ? STATUS_LABELS.received
            : STATUS_LABELS[item.status] || item.status
        ),
        datasets: [
          {
            label: t('SMS_FLUX.TOTAL'),
            data: summary.statuses.map(item => item.count),
            backgroundColor: '#2563eb',
          },
        ],
      },
    },
  ];
});

const download = async format => {
  if (exporting.value || loading.value) return;
  exporting.value = true;
  error.value = '';
  progress.value = 0;
  exportRequest = new AbortController();
  const rows = [];
  const ids = new Set();
  const params = { ...applied.value };
  try {
    let done = false;
    while (!done) {
      // eslint-disable-next-line no-await-in-loop -- Each cursor depends on the preceding response.
      const response = await API.exportPage(
        { ...params },
        exportRequest.signal
      );
      const batch = response.data;
      batch.rows.forEach(row => {
        if (ids.has(row.id)) throw new Error(t('SMS_FLUX.DUPLICATE'));
        ids.add(row.id);
        rows.push(row);
      });
      progress.value = rows.length;
      done = batch.complete;
      if (!done && (!batch.next_id || batch.next_id <= (params.after_id || 0)))
        throw new Error(t('SMS_FLUX.ERROR'));
      params.snapshot_id = batch.snapshot_id;
      params.after_id = batch.next_id;
    }
    rows.sort((a, b) => new Date(a.date) - new Date(b.date) || a.id - b.id);
    const name = `SMS_Flux_${params.start_date}_${params.end_date}`;
    if (format === 'xlsx') await exportExcel(rows, name);
    if (format === 'csv') exportCsv(rows, name);
    if (format === 'pdf')
      await exportPdf(rows, name, {
        company: metadata.value.company,
        period: `${params.start_date} — ${params.end_date}`,
      });
  } catch (failure) {
    if (!exportRequest.signal.aborted)
      error.value =
        failure.response?.data?.error || failure.message || t('SMS_FLUX.ERROR');
  } finally {
    exporting.value = false;
  }
};

const selectIntegration = () => {
  const value = integrations.value.find(
    item => item.inbox_id === Number(settings.inbox_id)
  );
  if (value) Object.assign(settings, value, { user_ids: [...value.user_ids] });
};
const save = async () => {
  loading.value = true;
  try {
    metadata.value = (
      await API.save({
        inbox_id: settings.inbox_id,
        integration: {
          ...settings,
          user_ids: settings.user_ids,
        },
      })
    ).data;
    await load();
  } catch (failure) {
    error.value = failure.response?.data?.error || t('SMS_FLUX.ERROR');
    loading.value = false;
  }
};
onMounted(() => load());
watch(
  () => route.params.accountId,
  () => {
    metadata.value = null;
    result.value = null;
    exportRequest?.abort();
    page.value = 1;
    load();
  }
);
onBeforeUnmount(() => {
  stopped = true;
  revision += 1;
  clearTimeout(timer);
  request?.abort();
  exportRequest?.abort();
});
</script>

<template>
  <main
    class="flex h-full w-full flex-col overflow-y-auto bg-n-background p-6 text-n-slate-12"
  >
    <a
      v-if="isSuperAdminView"
      :href="`/super_admin/accounts/${route.params.accountId}`"
      class="mb-4 text-sm text-n-blue-11"
    >
      {{ $t('SMS_FLUX.BACK') }}
    </a>
    <header class="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 class="text-xl font-semibold">
          {{ $t('SMS_FLUX.TITLE') }}
        </h1>
        <p class="text-sm text-n-slate-11">
          {{ metadata?.company }}
        </p>
      </div>
      <div class="flex items-center gap-3 text-sm">
        <span :class="online ? 'text-emerald-600' : 'text-rose-600'">
          {{ online ? $t('SMS_FLUX.ONLINE') : $t('SMS_FLUX.OFFLINE') }}
        </span>
        <span>
          {{ checkedAt }}
        </span>
        <Button
          :label="$t('SMS_FLUX.REFRESH')"
          :disabled="loading || exporting"
          @click="load(true)"
        />
      </div>
    </header>
    <nav class="mb-5 flex flex-wrap gap-2">
      <RouterLink
        v-for="tab in ['overview', 'history', 'reports', 'settings']"
        :key="tab"
        :to="{ name: reportRouteName, params: { section: tab } }"
        class="rounded-lg px-4 py-2 text-sm"
        :class="section === tab ? 'bg-n-brand text-white' : 'bg-n-solid-1'"
      >
        {{ labels.TABS[tab] }}
      </RouterLink>
    </nav>
    <p
      v-if="error"
      role="alert"
      class="mb-4 rounded-lg bg-rose-50 p-4 text-rose-800"
    >
      {{ error }}
    </p>
    <p class="mb-4 text-sm text-n-slate-11">
      {{ $t('SMS_FLUX.SCOPE_NOTICE') }}
    </p>
    <p
      v-if="integrations.some(item => item.enabled && !item.sender)"
      class="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
    >
      {{ $t('SMS_FLUX.MISSING_SENDER') }}
    </p>
    <template v-if="section === 'settings'">
      <p class="mb-4 text-sm">
        {{ $t('SMS_FLUX.NATIVE') }}
      </p>
      <p class="mb-4 break-all text-sm">
        {{ metadata?.api_url }}
      </p>
      <p v-if="!metadata?.can_configure">
        {{ $t('SMS_FLUX.SUPER_ADMIN_ONLY') }}
      </p>
      <form v-else class="grid max-w-2xl gap-4" @submit.prevent="save">
        <label>
          {{ $t('SMS_FLUX.INTEGRATION') }}
          <select
            v-model="settings.inbox_id"
            :class="classInput"
            class="ml-3"
            required
            @change="selectIntegration"
          >
            <option value="">
              {{ $t('SMS_FLUX.SELECT') }}
            </option>
            <option
              v-for="item in integrations"
              :key="item.inbox_id"
              :value="item.inbox_id"
            >
              {{
                $t('SMS_FLUX.INBOX_OPTION', {
                  name: item.name,
                  id: item.inbox_id,
                })
              }}
            </option>
          </select>
        </label>
        <label>
          {{ $t('SMS_FLUX.NAME') }}
          <input
            v-model="settings.name"
            :class="classInput"
            class="mt-1 w-full"
            required
            maxlength="100"
          />
        </label>
        <label>
          {{ $t('SMS_FLUX.SENDER') }}
          <input
            v-model="settings.sender"
            :class="classInput"
            class="mt-1 w-full"
            required
            pattern="[0-9]{10,15}"
          />
        </label>
        <label>
          {{ $t('SMS_FLUX.INTERVAL') }}
          <input
            v-model.number="settings.interval"
            type="number"
            min="30"
            max="3600"
            :class="classInput"
            class="mt-1 w-full"
            required
          />
        </label>
        <fieldset>
          <legend class="mb-2">{{ $t('SMS_FLUX.USERS') }}</legend>
          <div
            class="grid max-h-48 gap-2 overflow-y-auto rounded-lg border border-n-weak p-3"
          >
            <label
              v-for="user in metadata.users"
              :key="user.id"
              class="flex items-center gap-2"
            >
              <input
                v-model="settings.user_ids"
                type="checkbox"
                :value="user.id"
              />
              {{ user.name }}
            </label>
          </div>
        </fieldset>
        <label>
          <input v-model="settings.enabled" type="checkbox" />
          {{ $t('SMS_FLUX.ENABLED') }}
        </label>
        <Button
          type="submit"
          :label="$t('SMS_FLUX.SAVE')"
          :disabled="loading || !settings.inbox_id"
        />
      </form>
    </template>
    <template v-else>
      <form
        class="mb-5 rounded-xl border border-n-weak bg-n-solid-1 p-4"
        @submit.prevent="apply"
      >
        <fieldset
          :disabled="exporting"
          class="grid gap-3 md:grid-cols-3 xl:grid-cols-4"
        >
          <label class="text-sm">
            {{ $t('SMS_FLUX.PERIOD') }}
            <select
              v-model="presetName"
              :class="classInput"
              class="mt-1 w-full"
              @change="preset(presetName)"
            >
              <option
                v-for="item in [
                  'today',
                  'yesterday',
                  '7',
                  '30',
                  'month',
                  'previous_month',
                  'custom',
                ]"
                :key="item"
                :value="item"
              >
                {{ labels.PRESETS[item] }}
              </option>
            </select>
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.START') }}
            <input
              v-model="draft.start_date"
              type="date"
              required
              :class="classInput"
              class="mt-1 w-full"
              @input="presetName = 'custom'"
            />
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.END') }}
            <input
              v-model="draft.end_date"
              type="date"
              required
              :min="draft.start_date"
              :class="classInput"
              class="mt-1 w-full"
              @input="presetName = 'custom'"
            />
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.INTEGRATION') }}
            <select
              v-model="draft.inbox_id"
              :class="classInput"
              class="mt-1 w-full"
            >
              <option value="">
                {{ $t('SMS_FLUX.ALL') }}
              </option>
              <option
                v-for="item in integrations"
                :key="item.inbox_id"
                :value="item.inbox_id"
              >
                {{ item.name }}
              </option>
            </select>
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.DIRECTION') }}
            <select
              v-model="draft.direction"
              :class="classInput"
              class="mt-1 w-full"
            >
              <option value="">
                {{ $t('SMS_FLUX.ALL') }}
              </option>
              <option value="outgoing">
                {{ $t('SMS_FLUX.OUTGOING') }}
              </option>
              <option value="incoming">
                {{ $t('SMS_FLUX.INCOMING') }}
              </option>
            </select>
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.STATUS') }}
            <select
              v-model="draft.status"
              :class="classInput"
              class="mt-1 w-full"
            >
              <option value="">
                {{ $t('SMS_FLUX.ALL') }}
              </option>
              <option v-for="status in statuses" :key="status" :value="status">
                {{ STATUS_LABELS[status] }}
              </option>
            </select>
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.FROM') }}
            <input
              v-model="draft.from"
              :class="classInput"
              class="mt-1 w-full"
            />
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.TO') }}
            <input v-model="draft.to" :class="classInput" class="mt-1 w-full" />
          </label>
          <label class="text-sm md:col-span-2">
            {{ $t('SMS_FLUX.CONTENT') }}
            <input
              v-model="draft.content"
              :class="classInput"
              class="mt-1 w-full"
            />
          </label>
          <label class="text-sm">
            {{ $t('SMS_FLUX.SORT') }}
            <select
              v-model="draft.sort"
              :class="classInput"
              class="mt-1 w-full"
            >
              <option
                v-for="sort in ['date', 'status', 'direction', 'characters']"
                :key="sort"
                :value="sort"
              >
                {{ labels.SORTS[sort] }}
              </option>
            </select>
          </label>
          <div class="flex items-end gap-2">
            <select
              v-model="draft.order"
              class="min-w-0 flex-1"
              :class="classInput"
              :aria-label="$t('SMS_FLUX.ORDER')"
            >
              <option value="desc">
                {{ $t('SMS_FLUX.DESC') }}
              </option>
              <option value="asc">
                {{ $t('SMS_FLUX.ASC') }}
              </option>
            </select>
            <Button
              type="submit"
              :label="$t('SMS_FLUX.APPLY')"
              class="mb-4 shrink-0"
              :disabled="loading"
            />
          </div>
        </fieldset>
      </form>
      <p v-if="loading" role="status" class="mb-3">
        {{ $t('SMS_FLUX.LOADING') }}
      </p>
      <template v-if="result">
        <div
          v-if="section !== 'history'"
          class="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
        >
          <section
            v-for="metric in metrics"
            :key="metric"
            class="rounded-xl border border-n-weak bg-n-solid-1 p-4"
          >
            <p class="text-sm text-n-slate-11">
              {{ labels.METRICS[metric] }}
            </p>
            <strong class="text-2xl">
              {{ result.summary[metric] ?? '—' }}
            </strong>
          </section>
        </div>
        <div
          v-if="section !== 'history'"
          class="mb-5 grid gap-4 lg:grid-cols-2"
        >
          <ReportChart
            v-for="chart in charts"
            :key="chart.key"
            :title="labels.CHARTS[chart.key]"
            :data="chart.data"
            :type="chart.type || 'bar'"
          />
        </div>
        <div
          v-if="section === 'reports'"
          class="mb-5 flex flex-wrap items-center gap-3"
        >
          <Button
            v-for="format in ['xlsx', 'pdf', 'csv']"
            :key="format"
            :label="format.toUpperCase()"
            :disabled="loading || exporting"
            @click="download(format)"
          />
          <span v-if="exporting" role="status">
            {{ $t('SMS_FLUX.EXPORTING', { count: progress }) }}
          </span>
          <p class="text-sm text-n-slate-11">
            {{ $t('SMS_FLUX.EXPORT_HINT') }}
          </p>
        </div>
        <div
          v-if="section !== 'overview'"
          class="overflow-x-auto rounded-xl border border-n-weak bg-n-solid-1"
        >
          <table class="w-full text-left text-sm">
            <thead>
              <tr>
                <th
                  v-for="column in [
                    'DATE',
                    'FROM',
                    'TO',
                    'CONTENT',
                    'CHARACTERS',
                    'DIRECTION',
                    'STATUS',
                  ]"
                  :key="column"
                  class="border-b border-n-weak p-3"
                >
                  {{ labels[column] }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in result.rows"
                :key="row.id"
                class="border-b border-n-weak"
              >
                <td class="whitespace-nowrap p-3">
                  {{
                    new Date(row.date).toLocaleString('pt-BR', {
                      timeZone: 'America/Sao_Paulo',
                    })
                  }}
                </td>
                <td class="p-3">
                  {{ row.from || '—' }}
                </td>
                <td class="p-3">
                  {{ row.to || '—' }}
                </td>
                <td class="max-w-xs p-3">
                  <button
                    class="line-clamp-2 whitespace-pre-wrap text-left text-n-blue-11"
                    @click="selectedMessage = row"
                  >
                    {{ row.content }}
                  </button>
                </td>
                <td class="p-3">
                  {{ row.characters }}
                </td>
                <td class="p-3">
                  {{ labels[row.direction.toUpperCase()] }}
                </td>
                <td class="p-3">
                  {{ STATUS_LABELS[row.status] || row.status }}
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!result.total" class="p-5">
            {{ $t('SMS_FLUX.EMPTY') }}
          </p>
          <div class="flex items-center justify-between p-3">
            <Button
              :label="$t('SMS_FLUX.PREVIOUS')"
              :disabled="page <= 1 || loading || exporting"
              @click="changePage(-1)"
            />
            <span>
              {{
                $t('SMS_FLUX.PAGINATION', {
                  page,
                  pages: totalPages,
                  total: result.total,
                })
              }}
            </span>
            <Button
              :label="$t('SMS_FLUX.NEXT')"
              :disabled="page >= totalPages || loading || exporting"
              @click="changePage(1)"
            />
          </div>
        </div>
      </template>
    </template>
    <dialog
      :open="!!selectedMessage"
      class="fixed inset-0 z-50 m-auto max-h-[80vh] w-[90vw] max-w-2xl overflow-auto rounded-xl border border-n-weak bg-n-solid-1 p-6 text-n-slate-12"
    >
      <div class="whitespace-pre-wrap break-words font-sans">
        {{ selectedMessage?.content }}
      </div>
      <Button
        class="mt-4"
        :label="$t('SMS_FLUX.CLOSE')"
        @click="selectedMessage = null"
      />
    </dialog>
  </main>
</template>
